import test from 'node:test';
import assert from 'node:assert/strict';
import { runBatchJob } from '../tools/flow-job.mjs';

const args={request_id:'shot1',prompt:'rain'};
const reply=(status,extra={})=>({job_id:'shot1',kind:'flow_video',status,...extra});

test('批次只恢复已核对的待提交或待下载记录，调用一次',async()=>{
  for(const [action,tool] of [['submit_same_request','flow_video'],['job_retry_download','job_retry_download']]) {
    const calls=[];
    const job=await runBatchJob(args,{args},async(name,input)=>{
      calls.push(name);
      assert.equal(input.request_id,args.request_id);
      if(name==='job_status') {
        assert.deepEqual(input.expected_flow,args);
        return reply('paused',{resume_action:action});
      }
      if(name==='flow_video') assert.deepEqual(input,args);
      return reply('complete',{result:{clip_id:'same'}});
    });
    assert.equal(job.status,'complete');
    assert.deepEqual(calls,['job_status',tool]);
  }
});

test('批次遇到未知、错号、已提交不确定或与旧回执矛盾即停，不重发',async()=>{
  for(const result of [null,reply('paused',{job_id:'other',resume_action:'submit_same_request'}),
    reply('uncertain'),reply('paused',{resume_action:'submit_same_request'})]) {
    const calls=[];
    await assert.rejects(runBatchJob(args,{args,clip_id:'confirmed'},async name=>{
      calls.push(name);
      if(!result) throw new Error('没有找到这个任务。');
      return result;
    }),/没有找到|身份不匹配|uncertain|证据矛盾/);
    assert.deepEqual(calls,['job_status']);
  }
});

test('批次遇到卡住的 submitted，有总等待上限且后续只查询',async()=>{
  let clock=0;
  const calls=[];
  const run=runBatchJob(args,null,async name=>{
    calls.push(name);
    return reply('submitted',{effective:{timeoutMs:1000,downloadTimeoutMs:500}});
  },{now:()=>clock,wait:async ms=>{clock+=ms;}});
  await assert.rejects(run,/等待超时.*未重发/);
  assert.equal(clock,182000);
  assert.equal(calls.shift(),'flow_video');
  assert.ok(calls.length>0 && calls.every(x=>x==='job_status'));
});

test('原视频本地丢失或损坏，仅定向补下载一次，不重发生成',async()=>{
  const args={request_id:'old'};
  const calls=[];
  const result=path=>({job_id:'old',kind:'flow_video',status:'complete',result:{path,clip_id:'same'}});
  const restored=await runBatchJob(args,{clip_id:'same'},async(name,input)=>{
    calls.push([name,input]);
    return name==='job_status'?result('bad'):result('good');
  },{checkOutput:r=>r.path==='good'});
  assert.equal(restored.result.path,'good');
  assert.deepEqual(calls,[['job_status',{request_id:'old',expected_flow:args}],['flow_download',{request_id:'old'}]]);
  calls.length=0;
  await assert.rejects(runBatchJob(args,{clip_id:'same'},async(name)=>{
    calls.push(name);
    return result('bad');
  },{checkOutput:()=>false}),/仍不可用/);
  assert.deepEqual(calls,['job_status','flow_download']);
  await assert.rejects(runBatchJob(args,{clip_id:'other'},async()=>result('bad'),{checkOutput:()=>assert.fail()}),/素材 ID 不符/);
});

test('批次拒绝缺少素材 ID 的完成结果',async()=>{
  await assert.rejects(runBatchJob(args,null,async()=>reply('complete',{result:{}})),/素材 ID 不符/);
});

// 2026-12-17 第六期 I11：生成完成但传输失败的任务（uncertain 且带产物证据）
// 在批次续跑时也应只补下载一次，而不是停在 uncertain。
test('uncertain 但有产物证据时只补下载一次，不重新生成',async()=>{
  const calls=[];
  const job=await runBatchJob(args,{args},async(name,input)=>{
    calls.push(name);
    if(name==='job_status') return reply('uncertain',{download_retryable:true});
    return reply('complete',{result:{clip_id:'same'}});
  });
  assert.equal(job.status,'complete');
  assert.deepEqual(calls,['job_status','job_retry_download']);
});
