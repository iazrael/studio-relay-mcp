import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderError } from '../src/errors.mjs';
import { JobQueue } from '../src/queue.mjs';
import { checkNative } from '../src/flow-native.mjs';
import { config } from './fixture.mjs';

test('Flow 异常活动提示优先于提交控件检查',async()=>{
  const r={url:'https://labs.google/project/abc'};
  const page={url:()=>r.url,locator:()=>({
    filter({hasText}) { return hasText ? {count:async()=>Number(hasText.test('We noticed some unusual activity'))} : this; },
  })};
  await assert.rejects(checkNative(page,r,'flow_video'),{code:'UNUSUAL_ACTIVITY',message:/异常活动/});
});

test('限流后保留原号，暂停后续生成，普通错误不影响下一单',async()=>{
  for(const [reason,limited] of [
    [new Error('配额检查控件定位超时。'),false],
    [new Error('网页超时。'),false],
    [new ProviderError('RATE_LIMITED','请求过于频繁。'),true],
    [new ProviderError('RATE_LIMITED','Too many requests'),true],
    [new ProviderError('MODEL_ACCESS_DENIED','模型请求被拒绝。'),true],
    [new ProviderError('QUOTA_EXCEEDED','用量已满。'),true],
    [new ProviderError('QUOTA_OR_RATE_LIMIT','服务受限。'),true],
    [new ProviderError('CREDITS_INSUFFICIENT','余额不足。'),true],
    [new ProviderError('PROVIDER_RESTRICTED','请检查账号。'),true],
    [new TypeError('内部配额检查失败。'),false],
  ]) {
    const home=await mkdtemp(join(tmpdir(),'relay-pause-'));
    const queue=new JobQueue(home,config);
    try {
      let attempts=0;
      queue.studio.run=async(job,args,plan,db,submit)=>{
        submit();
        if(++attempts===1) throw reason;
        return {};
      };
      const args=request_id=>({request_id,prompt:'demo',session:request_id});
      queue.submit('discuss',args('first'));
      queue.submit('discuss',args('second'));
      await queue.worker;
      assert.equal(queue.submit('discuss',args('first')).status,'uncertain');
      if(reason instanceof TypeError) assert.doesNotMatch(queue.status('first').error,/内部配额/);
      assert.equal(queue.status('second').status,limited?'blocked':'complete');
      assert.equal(attempts,limited?1:2);
      if(limited) assert.throws(()=>queue.submit('discuss',args('next')),/暂停/);
    } finally { await queue.close(); await rm(home,{recursive:true,force:true}); }
  }
});

test('Flow 项目检查忽略历史失败卡',async()=>{
  const r={url:'https://labs.google/project/abc'};
  const page={url:()=>r.url,locator:selector=>({
    filter({hasText}) {
      return hasText ? {count:async()=>Number(selector.endsWith(', flow-video-tile') && hasText.test('unusual activity'))} : this;
    },
    first() { return this; }, waitFor:async()=>{}, count:async()=>1,
  })};
  await checkNative(page,r,'flow_video');
});

test('视频补下载只等素材卡，仍拒绝空列表和错误项目',async()=>{
  const {runNativeVideo}=await import('../src/flow-native.mjs');
  const r={url:'https://flow.google.com/project/abc'};
  const page={url:()=>r.url,locator:selector=>({
    filter({hasText}) { return hasText ? {count:async()=>0} : this; },
    first() { return this; },
    async waitFor() { assert.match(selector,/flow-video-tile/); },
    async evaluateAll() { return []; },
    async count() { return 1; },
  })};
  const recover=()=>runNativeVideo({page,r,args:{prompt:'demo'},recovery:{tag:'one',before:[]}});
  await assert.rejects(recover(),/尚未出现可核对的结果/);
  page.url=()=>r.url+'-other';
  await assert.rejects(recover(),/离开指定项目/);
});
