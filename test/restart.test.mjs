import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobQueue } from '../src/queue.mjs';
import { resolveJobPlan } from '../src/config.mjs';
import { Store } from '../src/store.mjs';
import { config } from './fixture.mjs';

const cfg={...config,flow_video:{calibrated:true,ui:'google-flow',projectUrl:'https://flow.google.com/project/demo'}};
const video=request_id=>({request_id,prompt:'rain',model:'Lite',aspect_ratio:'9:16',duration_seconds:8,track_result:true});
const discuss=request_id=>({request_id,prompt:request_id,session:'story'});

async function restart(t,seed) {
  const home=await mkdtemp(join(tmpdir(),'relay-restart-'));
  let q;
  t.after(async()=>{try { await q?.close(); } finally { await rm(home,{recursive:true,force:true}); }});
  const db=new Store(home);
  try { seed(db,(kind,args)=>db.submit(kind,args,()=>resolveJobPlan(cfg,kind,args))); }
  finally { db.close(); }
  q=new JobQueue(home,cfg,()=>assert.fail('unexpected browser'));
  return q;
}

test('重启后查询和检查网页不能顺带生成，只有明确同号、同参数才恢复',async t=>{
  const q=await restart(t,(_,add)=>{ add('flow_video',video('a')); add('flow_video',video('b')); });
  const calls=[];
  q.studio.run=async(job,args,plan,db,submit)=>{ submit(); calls.push(job.id); return {}; };
  q.studio.inspectFlow=async()=>({draft:false});
  assert.throws(()=>q.status('missing'),/没有找到/);
  const result=q.status('a',video('a'));
  await q.worker;
  assert.deepEqual(calls,[]);
  assert.equal(result.status,'paused');
  assert.equal(result.resume_action,'submit_same_request');
  assert.deepEqual(await q.inspectFlow('flow_preflight',{}),{draft:false});
  assert.throws(()=>q.submit('flow_video',{...video('a'),prompt:'changed'}),/不同参数/);
  for(const id of ['b','b','fresh']) q.submit('flow_video',video(id));
  await q.worker;
  assert.deepEqual(calls,['b','fresh']);
  assert.equal(q.status('a').status,'paused');
});

test('重启后只补指定下载，不能触发旧生成或另一次下载',async t=>{
  const q=await restart(t,(db,add)=>{
    add('flow_video',video('unrelated'));
    for(const id of ['x','y']) {
      add('flow_video',video(id));
      db.set(id,'download_queued',{browserResult:{clip_id:'clip-'+id}});
    }
    add('flow_video',video('submitted'));
    db.set('submitted','submitted',{browserResult:{tag:'reference'}});
  });
  const calls=[];
  q.studio.run=async job=>calls.push('generate:'+job.id);
  q.studio.runFlowJob=async(job,args,plan,mark,stage,confirm,proof)=>{
    calls.push(proof.clip_id);
    assert.equal(mark,undefined);
    return {clip_id:proof.clip_id};
  };
  q.recoverFlow('x',true);
  await q.worker;
  assert.deepEqual(calls,['clip-x']);
  assert.equal(q.status('x').status,'complete');
  assert.equal(q.status('y').resume_action,'job_retry_download');
  assert.equal(q.submit('flow_video',video('submitted')).status,'uncertain');
  assert.equal(q.status('submitted').download_retryable,true);
  assert.equal(q.status('unrelated').status,'paused');
});

test('同一会话不能绕过更早的暂停任务，不同会话可继续',async t=>{
  const q=await restart(t,(_,add)=>{ for(const id of ['a','b']) add('discuss',discuss(id)); });
  const calls=[];
  q.studio.run=async(job,args,plan,db,submit)=>{ submit(); calls.push(job.id); return {}; };
  assert.throws(()=>q.submit('discuss',discuss('b')),/先恢复/);
  assert.throws(()=>q.submit('discuss',discuss('c')),/先恢复/);
  assert.equal(q.db.get('c'),undefined);
  q.submit('discuss',{...discuss('new'),session:'other'});
  await q.worker;
  assert.deepEqual(calls,['new']);
  for(const id of ['a','b','c']) q.submit('discuss',discuss(id));
  await q.worker;
  assert.deepEqual(calls,['new','a','b','c']);
});

test('Flow 开页不能关闭其他会话待补下载的标签页',async t=>{
  const q=await restart(t,()=>{});
  const closed=[];
  for(let i=0;i<5;i++) q.studio.pages.set('tts:named:'+i,{close:async()=>closed.push(i)});
  q.studio.browserContext=async()=>({newPage:async()=>{ throw new Error('模拟打开失败'); }});
  const args=video('x'), plan=resolveJobPlan(cfg,'flow_video',args);
  await assert.rejects(q.studio.runFlowJob({kind:'flow_video',id:'x'},args,plan,undefined,()=>{}),/模拟打开失败/);
  assert.deepEqual(closed,[]);
});
