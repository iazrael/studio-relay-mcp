import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { waitForRun } from '../src/studio.mjs';
import { JobQueue } from '../src/queue.mjs';
import { launchDouble } from './double.mjs';
import { config } from './fixture.mjs';

for(const kind of ['draw','tts','lyria']) test(kind+' 迟到的产物须重新核实，原号只补下载',async t=>{
  const home=await mkdtemp(join(tmpdir(),'claim-'));
  const q=new JobQueue(home,{...config,[kind]:{...config[kind],timeoutMs:1}},launchDouble);
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  q.submit(kind,{request_id:'late',prompt:'late',session:'episode'});
  await q.worker;
  assert.equal(q.status('late').status,'uncertain');
  await sleep(2050);
  const before=q.db.get('late');
  const {fingerprint}=await q.reconcileStudio('late');
  assert.match(fingerprint,/^[a-f0-9]{64}$/);
  assert.deepEqual(q.db.get('late'),before);
  await assert.rejects(q.reconcileStudio('late','0'.repeat(64)),/变化/);
  assert.deepEqual(q.db.get('late'),before);
  await q.reconcileStudio('late',fingerprint);
  await q.worker;
  assert.equal(q.status('late').status,'complete',q.status('late').error);
  assert.equal((await readFile(join(home,'clicks.jsonl'),'utf8')).trim().split('\n').length,1);
  await assert.rejects(q.reconcileStudio('late'),/未确认/);
});

for(const stuck of [false,true]) test('准备阶段关闭 Drive 提示，附件等待'+(stuck?'超过 90s 停止':'超过 7s 可提交'),async t=>{
  let now=0,dialog=true;
  t.mock.method(Date,'now',()=>now);
  const page={url:()=>config.draw.newUrl,locator(selector){
    return {filter(){return this;},first(){return this;},locator:page.locator,waitFor(){},
      click(){assert.match(selector,/Cancel and use Temporary chat/);dialog=false;},
      count(){
        if(selector.includes('Save your conversations')) return Number(dialog);
        if(selector.includes('Cancel and use') || selector==='#run') return 1;
        if(selector==='.attachment-loading') {
          assert.equal(dialog,false);
          now+=stuck?91000:8000;
          return Number(stuck || now===8000);
        }
        return 0;
      },
      isEnabled(){return true;}};
  }};
  const ready=waitForRun(page,{...config.draw,temporaryChat:true});
  if(stuck) await assert.rejects(ready,/长时间/);
  else assert.ok(await ready);
});
