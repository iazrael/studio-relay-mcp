// Real SQLite/queue, simulated AI Studio controls, real locally decoded audio. No upstream calls.
import {mockMcp} from './mcp-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,realpath,readFile,writeFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {config} from './mcp-fixture.mjs';
import {resolveJobPlan} from './mcp-fixture.mjs';
import {makeRecord} from './mcp-fixture.mjs';
import {createDraftStore} from '../server/workbench-draft.mjs';
import {handleNarrations,narrationPin} from '../server/workbench-narration.mjs';
import {sha} from '../server/workbench-generation-ledger.mjs';
import {createWorkbench as realWorkbench} from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});

async function setup(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'wb-narration-')));
  const projectId='第01期-旁白',studio=join(root,'studio'),dir=join(root,projectId,'制作');
  await mkdir(join(dir,'assets'),{recursive:true});await mkdir(join(studio,'outputs'),{recursive:true});
  const store=createDraftStore({projectsRoot:root,writeEnabled:true}),snapshot={version:1,sources:{project:null},writable:{enabled:true},draft:{shots:[],timeline:{authored:{narrationText:'清晨雾起。'}}}};
  const options={rootReal:root,projectId,draftStore:store,readDraft:async()=>({body:snapshot})};
  t.after(async()=>{await store.releaseAll();await rm(root,{recursive:true,force:true});});
  return {root,studio,dir,projectId,snapshot,options,request:(method='GET',body)=>handleNarrations({...options,mcp:mockMcp(()=>options.queue),method,body})};
}
test('原编号仅提交一次，真实下载字节封存；拒收同长替换或外链，重启仍可显式收录而不采用',async t=>{
  const {studio,root,dir,projectId,snapshot,request,options}=await setup(t);
  let opens=0;const rows=new Map();
  const q={rows,config,studio:{root:studio},async submit(kind,args){
    opens++;
    const path=join(studio,'outputs',args.request_id+'.wav');
    const bytes=Buffer.alloc(44+1600,128);bytes.write('RIFF',0);bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(8000,24);bytes.writeUInt32LE(8000,28);bytes.writeUInt16LE(1,32);bytes.writeUInt16LE(8,34);bytes.write('data',36);bytes.writeUInt32LE(bytes.length-44,40);
    await writeFile(path,bytes);rows.set(args.request_id,makeRecord(args.request_id,kind,args,'complete',{path,sha256:sha(bytes),format:'wav',bytes:bytes.length,browserResult:{audioKey:sha(bytes)}},resolveJobPlan(config,kind,args)));
  }};options.queue=q;
  {
    const {preview}= (await request()).body;
    assert.equal(preview.text,'清晨雾起。');assert.equal(opens,0);
    snapshot.version++;assert.equal((await request('POST',{action:'submit',confirmed:true,digest:preview.digest})).status,409);
    snapshot.version--;
    const submit={action:'submit',confirmed:true,digest:preview.digest};
    assert.deepEqual((await Promise.all([request('POST',submit),request('POST',submit)])).map(x=>x.status),[200,200]);
    const id=preview.requestId;
    const row=rows.get(id),out=JSON.parse(row.result);
    assert.equal(row.state,'complete',row.error);assert.equal(opens,1);
    assert.equal(JSON.parse(row.args).prompt,preview.text);
    const bytes=await readFile(out.path);
    assert.equal(out.sha256,sha(bytes));assert.equal(out.format,'wav');
    assert.equal(rows.size,1);
    options.queue={...q}; // a replacement connection retains the immutable job
    snapshot.version++;snapshot.draft.timeline.authored.narrationText='另一个版本；旧结果不替换新稿';
    const collect={action:'collect',confirmed:true,requestId:id};
    const history=(await request()).body.records[0];assert.equal(history.collect,true);assert.equal(history.revision,1);assert.equal(opens,1);
    const other='第02期-其他';await mkdir(join(root,other,'制作'),{recursive:true});
    assert.equal((await handleNarrations({...options,mcp:mockMcp(()=>options.queue),projectId:other,method:'POST',body:collect})).status,409);
    const swapped=Buffer.from(bytes);swapped[swapped.length-1]^=1;await writeFile(out.path,swapped);
    assert.equal((await request('POST',collect)).status,409);
    await writeFile(out.path,bytes);
    rows.get(id).result=JSON.stringify({...out,sha256:undefined});assert.equal((await request('POST',collect)).status,409);
    const outside=join(root,'elsewhere.wav');await writeFile(outside,bytes);
    rows.get(id).result=JSON.stringify({...out,path:outside});assert.equal((await request('POST',collect)).status,409);
    rows.get(id).result=JSON.stringify(out);
    await rm(out.path);await symlink(outside,out.path);
    assert.equal((await request('POST',collect)).status,409);
    await rm(out.path);await writeFile(out.path,bytes);
    const saved=await request('POST',collect);assert.equal(saved.status,200,JSON.stringify(saved.body));
    const {asset}=saved.body;assert.ok(asset.duration>0);assert.equal(asset.sha256,sha(bytes));assert.equal(asset.id,Buffer.from(projectId+'/'+asset.path).toString('base64url'));
    assert.deepEqual(await readFile(join(root,projectId,asset.path)),bytes);
    assert.deepEqual(await narrationPin(dir,projectId,asset.name),{sha256:sha(bytes),bytes:bytes.length,duration:asset.duration});
    assert.equal((await request('POST',collect)).body.asset.id,asset.id);
    assert.equal(snapshot.draft.timeline.authored.audioClips,undefined);assert.equal(opens,1);
    await writeFile(join(root,projectId,asset.path),swapped);
    assert.equal((await request()).body.records[0].asset,null);
    assert.equal((await request('POST',collect)).status,409);assert.deepEqual(await readFile(join(root,projectId,asset.path)),swapped);
  }
});
test('执行未连接、锁竞争、提交结果不明及重复确认不会再次调度',async t=>{
  const {root,projectId,options,request,snapshot}=await setup(t);
  assert.match((await request()).body.reason,/未连接/);
  let submits=0;options.queue={config,db:{get:()=>null},submit:()=>{submits++;throw Error('ack lost');}};
  const {digest}= (await request()).body.preview, submit={action:'submit',confirmed:true,digest};
  const other=createDraftStore({projectsRoot:root,writeEnabled:true});
  const {verifyLockOwnership}=await import('../server/workbench-draft.mjs');
  assert.equal(await verifyLockOwnership(other,root,projectId),true);
  assert.equal((await request('POST',submit)).status,403);assert.equal(submits,0);
  await other.releaseAll();assert.equal((await request('POST',submit)).status,409);assert.equal(submits,1);
  assert.equal((await request('POST',submit)).body.record.state,'unverified');
  snapshot.version++;snapshot.draft.timeline.authored.narrationText='另一个任务';
  const next=(await request()).body;
  // A different text / revision must not charge again while an earlier send is ambiguous.
  assert.ok(next.preview);assert.equal((await request('POST',{...submit,digest:next.preview.digest})).status,409);
  assert.equal(submits,1);
  const unresolved=next.records[0];assert.equal(unresolved.canAbandon,true);
  const ack=await request('POST',{action:'abandon',confirmed:true,requestId:unresolved.requestId});
  assert.equal(ack.body.record.state,'abandoned');assert.equal(submits,1);
  // Neither a GET nor abandonment retries the original ID. Only a distinct,
  // explicitly confirmed draft can reach the queue again.
  assert.equal((await request()).body.records[0].canAbandon,false);
  assert.equal((await request('POST',{...submit,digest:next.preview.digest})).status,409);
  assert.equal(submits,2);
});
test('HTTP 写入仅同源 JSON、已知项目和精确确认参数',async t=>{
  const {root,projectId}=await setup(t);let submissions=0;
  const old=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_WRITE='1';
  let server;try{server=createWorkbench({projectsRoot:root,port:0,mcp:mockMcp(()=>({config,db:{get:()=>null},submit(){submissions++;}}))});}
  finally{if(old===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=old;}
  await server.start();try{
    const origin='http://127.0.0.1:'+server.server.address().port;
    const url=origin+'/api/projects/'+encodeURIComponent(projectId)+'/narrations';
    const post=(body,o=origin,u=url)=>fetch(u,{method:'POST',headers:{origin:o,'content-type':'application/json'},body:JSON.stringify(body)});
    const confirm={action:'submit',confirmed:true,digest:'a'.repeat(64)};
    assert.equal((await post(confirm,'https://other.example')).status,403);
    assert.equal((await post({...confirm,confirmed:false})).status,400);
    assert.equal((await post({...confirm,path:'/tmp/a.wav'})).status,400);
    assert.equal((await post(confirm,origin,origin+'/api/projects/absent/narrations')).status,404);
    assert.equal((await fetch(url+'?text=untrusted')).status,400);
    assert.equal(submissions,0);
  }finally{await server.close();}
});
