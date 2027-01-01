import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync,readFileSync,writeFileSync } from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactFingerprint, publishArtifact } from '../src/artifact.mjs';
import { JobQueue } from '../src/queue.mjs';

function box(kind,data) {
  const head=Buffer.alloc(8);
  head.writeUInt32BE(data.length+8);
  head.write(kind,4);
  return Buffer.concat([head,data]);
}
const sample=Buffer.concat([box('ftyp',Buffer.from('isom0000')),box('moov',Buffer.from([1])),box('mdat',Buffer.from([2,3,4]))]);
const altered=Buffer.from(sample);
altered[altered.length-1]^=0xff;
const dataPath=async t=>{
  const dir=await mkdtemp(join(tmpdir(),'relay-artifacts-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
};

test('文件指纹识别同长度篡改，不接受截断 MP4 和软链接',async t=>{
  const dir=await dataPath(t);
  const raw=join(dir,'movie.mp4'), linked=join(dir,'link.mp4');
  await writeFile(raw,sample);
  const expected=await artifactFingerprint(raw,{mp4:true});
  assert.equal(expected.bytes,sample.length);
  assert.match(expected.sha256,/^[a-f0-9]{64}$/);
  await symlink(raw,linked);
  assert.equal(await artifactFingerprint(linked,{mp4:true}),null);
  await writeFile(raw,altered);
  assert.notEqual((await artifactFingerprint(raw,{mp4:true})).sha256,expected.sha256);
  await writeFile(raw,sample.subarray(0,-1));
  assert.equal(await artifactFingerprint(raw,{mp4:true}),null);
  await writeFile(raw,box('ftyp',Buffer.from('isom0000')));
  assert.equal(await artifactFingerprint(raw,{mp4:true}),null);
});

test('补取输出事件重放时复用同名指纹文件，绝不覆盖原文件',async t=>{
  const dir=await dataPath(t);
  const fresh=join(dir,'tmp'), raw=join(dir,'movie.mp4');
  await writeFile(fresh,sample);
  const fingerprint=await artifactFingerprint(fresh);
  await writeFile(raw,altered);
  await assert.rejects(publishArtifact(fresh,raw,{mp4:true}),/未覆盖/);
  await assert.rejects(publishArtifact(fresh,raw,{mp4:true,recovery:{...fingerprint,sha256:'bad'}}),/指纹不一致/);
  const recovered=await publishArtifact(fresh,raw,{mp4:true,recovery:fingerprint});
  assert.notEqual(raw,recovered.path);
  assert.deepEqual(await readFile(raw),altered);
  assert.deepEqual(await readFile(recovered.path),sample);
  assert.deepEqual(await publishArtifact(fresh,raw,{mp4:true,recovery:fingerprint}),recovered);
  // Simulate a new browser download after the first hard link was damaged.
  await writeFile(recovered.path,'damaged');
  const next=join(dir,'next');
  await writeFile(next,sample);
  const again=await publishArtifact(next,raw,{mp4:true,recovery:fingerprint});
  assert.deepEqual(await readFile(raw),altered);
  assert.equal(await readFile(recovered.path,'utf8'),'damaged');
  assert.deepEqual(await readFile(again.path),sample);
  assert.deepEqual(await publishArtifact(next,raw,{mp4:true,recovery:fingerprint}),again);
});

test('同一任务同时补取只排一次，恢复后再次查询不打开浏览器',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'relay-artifacts-'));
  const q=new JobQueue(dir,{flow_video:{ui:'google-flow',calibrated:true,projectUrl:'https://flow.google.com/project/verified'}});
  t.after(async()=>{ try { await q.close(); } finally { await rm(dir,{recursive:true,force:true}); } });
  q.studio.run=()=>assert.fail('恢复产物不许生成');
  const args={request_id:'cut',prompt:'original',model:'Lite',duration_seconds:8,aspect_ratio:'9:16'};
  const output=join(dir,'outputs');
  await mkdir(output);
  const path=join(output,'cut.mp4'), good=join(dir,'fixture.mp4');
  await writeFile(good,sample);
  const receipt=await artifactFingerprint(good);
  await writeFile(path,altered);
  const proof={clip_id:'expected-id'};
  q.submit('flow_video',args);
  q.db.set('cut','complete',{path,format:'mp4',...receipt,browserResult:proof});
  let calls=0;
  q.studio.runFlowJob=async(job,input,plan,submit,stage,confirm,browserResult,recovery)=>{
    calls++;
    assert.equal(job.id,'cut'); assert.deepEqual(input,args);
    assert.equal(submit,undefined);
    assert.deepEqual(browserResult,proof);
    assert.deepEqual(recovery,receipt);
    return {...await publishArtifact(good,path,{mp4:true,recovery}),format:'mp4',clip_id:'expected-id'};
  };
  await Promise.all([q.recoverFlow('cut',true),q.retryDownload('cut')]);
  await q.worker;
  const job=q.status('cut');
  assert.equal(job.status,'complete',job.error);
  assert.deepEqual(await readFile(path),altered);
  assert.deepEqual(await readFile(job.result.path),sample);
  assert.equal(job.result.sha256,receipt.sha256);
  assert.equal(job.result.browserResult,undefined);
  assert.equal(job.result.recoveryFile,undefined);
  assert.equal((await q.recoverFlow('cut',true)).status,'complete');
  assert.equal(calls,1);
});

test('未确认的 Flow 图片和旧裁剪不能借补取工具打开页面',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'relay-artifacts-'));
  const cfg={flow_video:{ui:'google-flow',calibrated:true,projectUrl:'https://flow.google.com/project/verified'},
    flow_trim:{ui:'google-flow',calibrated:true,projectUrl:'https://flow.google.com/project/verified'}};
  const q=new JobQueue(dir,cfg);
  t.after(async()=>{ try { await q.close(); } finally { await rm(dir,{recursive:true,force:true}); } });
  q.studio.run=()=>assert.fail('不许再生成');
  q.studio.runFlowJob=()=>assert.fail('证据不足不应打开浏览器');
  q.submit('flow_image',{request_id:'image',prompt:'cat',aspect_ratio:'1:1'});
  q.submit('flow_trim',{request_id:'trim',clip_id:'a',start_seconds:0,end_seconds:1});
  q.db.set('image','uncertain',{browserResult:{clip_id:'bad'}});
  q.db.set('trim','uncertain',{browserResult:{kind:'flow_trim',scene_id:'missing-revision'}});
  for(const name of ['image','trim']){
    assert.throws(()=>q.recoverFlow(name,true),/证据/);
    assert.throws(()=>q.retryDownload(name),/没有已确认/);
    assert.equal(q.status(name).download_retryable,undefined);
  }
});

test('补下载指纹不一致后，重启仍保留原指纹和原身份',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'relay-artifacts-'));
  const config={flow_video:{ui:'google-flow',calibrated:true,projectUrl:'https://flow.google.com/project/verified'}};
  let q=new JobQueue(dir,config);
  t.after(async()=>{ try { await q.close(); } finally { await rm(dir,{recursive:true,force:true}); } });
  const args={request_id:'original',prompt:'verified',model:'Lite',duration_seconds:8,aspect_ratio:'9:16'};
  const path=join(dir,'original.mp4'), tmp=join(dir,'transfer'), fixture=join(dir,'original-fixture');
  await writeFile(fixture,sample);
  await writeFile(tmp,altered);
  const original=await artifactFingerprint(fixture);
  const proof={clip_id:'clip',tag:'original-mark'};
  q.submit('flow_video',args);
  q.db.set(args.request_id,'complete',{path,...original,browserResult:proof});
  const install=queue=>{
    queue.studio.run=()=>assert.fail('只补下载，不生成');
    queue.studio.runFlowJob=async(job,args,plan,mark,stage,confirm,saved,recovery)=>{
      assert.equal(mark,undefined);
      assert.deepEqual(saved,proof);
      assert.deepEqual(recovery,original);
      confirm(proof);
      return publishArtifact(tmp,path,{mp4:true,recovery});
    };
  };
  install(q);
  await q.recoverFlow(args.request_id,true);
  await q.worker;
  assert.equal(q.status(args.request_id).status,'uncertain');
  assert.match(q.status(args.request_id).error,/指纹不一致/);
  await assert.rejects(readFile(path),{code:'ENOENT'});
  await q.close();
  q=new JobQueue(dir,config);
  install(q);
  await writeFile(tmp,sample);
  await q.retryDownload(args.request_id);
  await q.worker;
  assert.equal(q.status(args.request_id).status,'complete');
  assert.deepEqual(await readFile(path),sample);
});

test('图片和裁剪下载故障后均从 SQLite 取回原证据，不进入提交分支',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'relay-artifacts-'));
  const flow={ui:'google-flow',calibrated:true,projectUrl:'https://flow.google.com/project/verified'};
  const config={flow_video:flow,flow_trim:flow};
  const inputs=[
    ['flow_image',{request_id:'image',prompt:'cat',aspect_ratio:'1:1'},
      {kind:'flow_image',image_id:'original-picture',receipt:'image-task'}],
    ['flow_trim',{request_id:'trim',clip_id:'source',start_seconds:0,end_seconds:1},
      {kind:'flow_trim',scene_id:'original-scene',revision:'original-version',receipt:'trim-task'}],
  ];
  let q=new JobQueue(dir,config);
  t.after(async()=>{try {await q.close();} finally {await rm(dir,{recursive:true,force:true});}});
  const inputMap=new Map(inputs.map(([kind,args,proof])=>[kind,{args,proof}]));
  q.studio.run=async(job,args,plan,db,mark,stage,confirm)=>{
    mark(); confirm(inputMap.get(job.kind).proof); stage('download');
    throw new Error('测试断开下载。');
  };
  for(const [kind,args] of inputs) q.submit(kind,args);
  await q.worker;
  await q.close();
  q=new JobQueue(dir,config);
  q.studio.run=()=>assert.fail('禁止重新提交');
  const downloaded=[];
  q.studio.runFlowJob=async(job,args,plan,mark,stage,confirm,proof)=>{
    assert.equal(mark,undefined);
    assert.deepEqual(args,inputMap.get(job.kind).args);
    assert.deepEqual(proof,inputMap.get(job.kind).proof);
    downloaded.push(job.id);
    return {path:join(dir,job.id),...proof};
  };
  for(const [,args] of inputs) {
    assert.equal(q.status(args.request_id).download_retryable,true);
    assert.throws(()=>q.recoverFlow(args.request_id,false),/原 Flow 视频/);
    await q.recoverFlow(args.request_id,true);
    await q.worker;
    assert.equal(q.status(args.request_id).status,'complete');
    assert.deepEqual(JSON.parse(q.db.get(args.request_id).result).browserResult,
      inputMap.get(q.db.get(args.request_id).kind).proof);
  }
  assert.deepEqual(downloaded,['image','trim']);
});

const ff=process.env.FFMPEG || (existsSync('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg')?'/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg':'ffmpeg');
const filters=spawnSync(ff,['-hide_banner','-filters'],{encoding:'utf8'}).stdout??'';
test('真实 MP4 补取落盘另存，指纹相同且可完整解码',{skip:!filters},async t=>{
  const dir=await dataPath(t), original=join(dir,'original.mp4'),damaged=join(dir,'delivery.mp4');
  execFileSync(ff,['-v','error','-f','lavfi','-i','testsrc2=s=180x320:r=24:d=1','-c:v','libx264',original]);
  const expected=await artifactFingerprint(original,{mp4:true});
  const data=readFileSync(original),partial=data.subarray(0,-16);
  writeFileSync(damaged,partial);
  assert.equal(await artifactFingerprint(damaged,{mp4:true}),null);
  const restored=await publishArtifact(original,damaged,{mp4:true,recovery:expected});
  assert.deepEqual(await artifactFingerprint(restored.path,{mp4:true}),expected);
  assert.deepEqual(readFileSync(damaged),partial);
  execFileSync(ff,['-v','error','-xerror','-i',restored.path,'-f','null','-']);
});
