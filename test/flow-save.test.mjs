import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobQueue } from '../src/queue.mjs';
import { settlePosts } from '../src/flow-native.mjs';

const origin='https://flow.google.com';
const hang=page=>page.emit('request',{method:()=>'POST',url:()=>origin+'/test'});

test('裁剪保存的同源 POST 永不结束时，在上限停止，未重复操作并释放监听器',{timeout:3000},async()=>{
  const page=new EventEmitter();
  let actions=0;
  const {signal}=new AbortController();
  await assert.rejects(settlePosts(page,origin,async()=>{ actions++; hang(page); },{timeoutMs:20,signal}),/保存.*超时/);
  assert.equal(getEventListeners(signal,'abort').length,0);
  assert.equal(actions,1);
  assert.deepEqual(page.eventNames(),[]);
});

test('保存时页面关闭或崩溃，及时退出；正常完成仅执行一次动作',{timeout:3000},async()=>{
  for(const event of ['close','crash','requestfinished']) {
    const page=new EventEmitter();
    const action=async()=>{
      const req={method:()=>'POST',url:()=>origin+'/test'};
      page.emit('request',req);
      setImmediate(()=>page.emit(event,req));
      return 42;
    };
    const result=settlePosts(page,origin,action,{quietMs:2,timeoutMs:1000});
    if(event==='requestfinished') assert.equal(await result,42);
    else await assert.rejects(result,/保存.*中断/);
    assert.deepEqual(page.eventNames(),[]);
  }
});

test('延迟的保存请求必须正常结束后才能继续，不提前释放操作权',{timeout:3000},async()=>{
  const page=new EventEmitter(), events=[];
  const req={method:()=>'POST',url:()=>origin+'/delayed'};
  const result=await settlePosts(page,origin,async()=>{
    events.push('action');
    setTimeout(()=>{
      events.push('request');
      page.emit('request',req);
      setTimeout(()=>{
        events.push('finish');
        page.emit('requestfinished',req);
      },30);
    },10);
    return 'scene';
  },{initialMs:25,quietMs:3,timeoutMs:1500});
  events.push('next');
  assert.equal(result,'scene');
  assert.deepEqual(events,['action','request','finish','next']);
  assert.deepEqual(page.eventNames(),[]);
});

test('裁剪已提交但保存挂起，此时退出 MCP，保留 uncertain 且下一进程可取得锁',{timeout:3000},async t=>{
  const home=await mkdtemp(join(tmpdir(),'relay-save-'));
  const config={flow_trim:{ui:'google-flow',calibrated:true,projectUrl:origin+'/project/demo'}};
  let q;
  t.after(async()=>{ try { await q?.close(); } finally { await rm(home,{recursive:true,force:true}); } });
  q=new JobQueue(home,config);
  const page=new EventEmitter();
  let start;
  const started=new Promise(resolve=>{start=resolve;});
  q.studio.run=async(job,args,plan,db,submit)=>{
    submit();
    return settlePosts(page,origin,async()=>{hang(page); setImmediate(start);},{signal:q.studio.stop.signal});
  };
  const args={request_id:'cut',clip_id:'v',start_seconds:0,end_seconds:1};
  q.submit('flow_trim',args);
  await started;
  await q.close();
  assert.equal(getEventListeners(q.studio.stop.signal,'abort').length,0);
  assert.deepEqual(page.eventNames(),[]);
  q=new JobQueue(home,config);
  assert.equal(q.submit('flow_trim',args).status,'uncertain');
  assert.match(q.status('cut').error,/保存.*中断/);
});
