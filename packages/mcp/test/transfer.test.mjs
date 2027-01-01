import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,readFile,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createTransfers,digest,stageIdleMs} from '../src/transfer.mjs';
import {JobQueue} from '../src/queue.mjs';
import {png,wav} from './fixture.mjs';
test('partial staging expires on idle, bounded map allows continuation, a sealed input survives',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'stage-idle-'));
  const q=new JobQueue(dir,{});
  let now=0;
  const tr=createTransfers(q,{now:()=>now});
  t.after(async()=>{tr.close();await q.close();await rm(dir,{recursive:true,force:true});});
  const bytes=Buffer.from(png,'base64'),sha256=digest(bytes),total_bytes=bytes.length,format='png';
  const call=(name,offset,data)=>tr.stage({name,sha256,total_bytes,format,offset,data:data.toString('base64')});
  const half=Math.floor(bytes.length/2),first=bytes.subarray(0,half),last=bytes.subarray(half);
  call('sealed.png',0,bytes);
  for(let i=0;i<16;i++)assert.equal(call('partial-'+i+'.png',0,first).complete,false);
  assert.throws(()=>call('blocked.png',0,first),/容量/);
  now=stageIdleMs-1;
  // Continuing or re-sending an identical accepted part refreshes only that upload.
  assert.equal(call('partial-0.png',0,first).next_offset,half);
  now=stageIdleMs+1;
  assert.equal(call('new.png',0,first).complete,false);
  assert.deepEqual(call('partial-0.png',half,last),{name:'partial-0.png',complete:true,next_offset:total_bytes});
  assert.throws(()=>call('partial-1.png',half,last),/从头上传/);
  assert.equal(call('partial-1.png',0,first).complete,false);
  assert.equal((await readFile(join(dir,'inputs','sealed.png'))).equals(bytes),true);
});

test('original download SHA wins; only sound legacy with no download hash gets explicitly observed digest',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'stage-proof-')),q=new JobQueue(dir,{});
  const tr=createTransfers(q);
  t.after(async()=>{tr.close();await q.close();await rm(dir,{recursive:true,force:true});});
  const audio=Buffer.from(wav,'base64'),picture=Buffer.from(png,'base64');
  await mkdir(join(dir,'outputs'));
  const record=(id,kind,bytes,format,proof={})=>{
    const path=join(dir,'outputs',id+'.'+format);
    q.db.db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)').run(id,kind,'{}','{}','complete',JSON.stringify({path,format,bytes:bytes.length,...proof}),null,'fixture');
    return path;
  };
  const oldAudio=record('old-audio','tts',audio,'wav',{browserResult:{audioKey:'a'.repeat(64)}});
  await writeFile(oldAudio,audio);
  assert.deepEqual(tr.outputHash('old-audio'),{sha256:digest(audio),bytes:audio.length,legacy_fingerprint:true});
  assert.equal(tr.read({request_id:'old-audio',sha256:digest(audio),offset:0}).data,audio.toString('base64'));
  await writeFile(oldAudio,Buffer.alloc(audio.length));assert.equal(tr.outputHash('old-audio'),null);
  const oldDraw=record('old-draw','draw',picture,'png',{browserResult:{imageKey:digest(picture)}});
  await writeFile(oldDraw,picture);
  assert.deepEqual(tr.outputHash('old-draw'),{sha256:digest(picture),bytes:picture.length});
  const pinned=record('pinned','tts',audio,'wav',{sha256:digest(audio)});
  const altered=Buffer.from(audio);altered[altered.length-1]^=1;
  await writeFile(pinned,altered);
  assert.equal(tr.outputHash('pinned'),null);
  assert.throws(()=>tr.read({request_id:'pinned',sha256:digest(altered),offset:0}),/凭据/);
  assert.throws(()=>tr.read({request_id:'pinned',sha256:digest(audio),offset:0}),/凭据/);
});
