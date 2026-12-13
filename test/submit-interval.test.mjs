import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobQueue } from '../src/queue.mjs';
import { ProviderError } from '../src/errors.mjs';

const flow={calibrated:true,ui:'google-flow',projectUrl:'https://flow.google.com/project/demo'};
const config={flow_video:flow,flow_trim:flow,discuss:{
  calibrated:true,newUrl:'https://aistudio.google.com/prompts/new_chat',sessionPath:'^/prompts/s-[a-z0-9]+$',
  model:'#model',prompt:'#prompt',run:'#run',users:'.user',results:'.result',done:'.done',output:'.output',
}};
async function fixture(t) {
  const home=await mkdtemp(join(tmpdir(),'relay-interval-'));
  const queue=new JobQueue(home,config);
  t.after(async()=>{await queue.close(); await rm(home,{recursive:true,force:true});});
  return queue;
}
const args=request_id=>({request_id,prompt:'demo',session:request_id});

test('同平台按提交边界计时 20 秒，另一平台与裁剪不消耗该间隔',async t=>{
  const q=await fixture(t);
  const visits=[];
  q.studio.run=async(job,args,plan,db,submit)=>{
    submit();
    visits.push([job.id,performance.now()]);
    return {};
  };
  q.submit('discuss',args('first'));
  q.submit('flow_image',{request_id:'image',aspect_ratio:'1:1',prompt:'demo'});
  q.submit('flow_trim',{request_id:'trim',clip_id:'clip',start_seconds:0,end_seconds:1});
  q.submit('discuss',args('second'));
  await q.worker;
  assert.deepEqual(visits.map(([id])=>id),['first','image','trim','second']);
  assert.ok(visits[2][1]-visits[0][1]<20000);
  assert.ok(visits[3][1]-visits[0][1]>=20000);
});

test('提交前拒绝只暂停本平台，不占用提交间隔',async t=>{
  const q=await fixture(t);
  q.studio.run=async(job,args,plan,db,submit)=>{
    if(job.kind==='flow_image') throw new ProviderError('UNUSUAL_ACTIVITY','请核对账号。');
    submit();
    return {};
  };
  q.submit('flow_image',{request_id:'image',aspect_ratio:'1:1',prompt:'demo'});
  q.submit('discuss',args('other'));
  await q.worker;
  assert.equal(q.status('image').status,'blocked');
  assert.equal(q.studio.nextSubmit.has('Flow'),false);
  assert.throws(()=>q.submit('flow_image',{request_id:'another',aspect_ratio:'1:1',prompt:'demo'}),/暂停/);
  assert.equal(q.status('other').status,'complete');
});

test('重跑不能突破截止时间，关闭可打断等待且不提交',async t=>{
  const q=await fixture(t);
  q.studio.recordSubmit('AI Studio');
  assert.equal(await q.studio.waitForSubmit('AI Studio',Date.now()+1000),false);
  let called=false;
  q.studio.run=async()=>{called=true;};
  q.submit('discuss',args('waiting'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(q.status('waiting').status,'preparing');
  await q.close();
  assert.equal(called,false);
});

test('确认产物后补下载跳过等待，保留上次 Flow 提交时间',async t=>{
  const q=await fixture(t);
  q.studio.run=async(job,args,plan,db,submit,stage,confirm)=>{
    submit();
    confirm({kind:'flow_image',image_id:'saved'});
    throw new Error('下载失败。');
  };
  q.submit('flow_image',{request_id:'image',aspect_ratio:'1:1',prompt:'demo'});
  await q.worker;
  const next=q.studio.nextSubmit.get('Flow');
  assert.ok(next>performance.now());
  q.studio.waitForSubmit=()=>assert.fail('补下载不等待生成间隔');
  q.studio.runFlowJob=async()=>({image_id:'saved'});
  q.retryDownload('image');
  await q.worker;
  assert.equal(q.status('image').status,'complete');
  assert.equal(q.studio.nextSubmit.get('Flow'),next);
});
