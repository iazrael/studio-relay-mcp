import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobQueue } from '../src/queue.mjs';
import { checkNative } from '../src/flow-native.mjs';
import { config } from './fixture.mjs';

test('Flow 异常活动提示优先于提交控件检查',async()=>{
  const r={url:'https://labs.google/project/abc'};
  const page={url:()=>r.url,locator:()=>({
    filter({hasText}) { return hasText ? {count:async()=>Number(hasText.test('We noticed some unusual activity'))} : this; },
  })};
  await assert.rejects(checkNative(page,r,'flow_video'),/异常活动/);
});

test('限流后保留原号，暂停后续生成，普通错误不影响下一单',async()=>{
  for(const reason of ['网页超时。','AI Studio 显示配额或速率限制。','模型请求被拒绝，请检查当前账号和项目权限。','当前账号无法使用指定模型，请检查套餐或模型权限。']) {
    const limited=reason!=='网页超时。';
    const home=await mkdtemp(join(tmpdir(),'relay-pause-'));
    const queue=new JobQueue(home,config);
    try {
      let attempts=0;
      queue.studio.run=async(job,args,plan,db,submit)=>{
        submit();
        if(++attempts===1) throw new Error(reason);
        return {};
      };
      const args=request_id=>({request_id,prompt:'demo',session:request_id});
      queue.submit('discuss',args('first'));
      queue.submit('discuss',args('second'));
      await queue.worker;
      assert.equal(queue.submit('discuss',args('first')).status,'uncertain');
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
