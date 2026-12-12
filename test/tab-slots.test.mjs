import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobQueue } from '../src/queue.mjs';
import { Store } from '../src/store.mjs';
import { resolveJobPlan } from '../src/config.mjs';
import { config } from './fixture.mjs';
import { launchDouble } from './double.mjs';

async function fixture(t,cfg=config) {
  const home=await mkdtemp(join(tmpdir(),'relay-tab-'));
  const browser=await launchDouble(home);
  const queue=new JobQueue(home,cfg,async()=>browser);
  t.after(async()=>{await queue.close();await rm(home,{recursive:true,force:true});});
  async function run(kind,id,session,prompt=id) {
    queue.submit(kind,{request_id:id,session,prompt});
    await queue.worker;
    return queue.status(id);
  }
  const clicks=async()=> (await readFile(join(home,'clicks.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  return {queue,browser,run,clicks,db:queue.db};
}

test('同会话只用一个 target；先开后关，保留手动同 URL 页和另一工具',async t=>{
  const {run,browser,db,clicks}=await fixture(t);
  await run('discuss','one','chat');
  const [first]=browser.pages();
  const manual=browser.newPage();
  manual.goto(first.url());
  await run('discuss','two','chat');
  const [a,b]=await clicks();
  assert.equal(a.page,b.page);
  assert.equal((await run('tts','audio','voice')).status,'complete');
  const create=browser.newPage;
  browser.newPage=()=>{assert.equal(first.isClosed(),false);return create();};
  assert.equal((await run('discuss','other','next')).status,'complete');
  assert.equal(first.isClosed(),true);
  assert.equal(manual.isClosed(),false);
  assert.equal(browser.pages().length,3);
  assert.deepEqual(db.tabs().map(row=>row.job_id),['other','audio']);
});

test('两笔已点击无回执：第三笔只暂停；手动结束原页后同号才可继续',async t=>{
  const {run,queue,browser,clicks}=await fixture(t,{...config,discuss:{...config.discuss,timeoutMs:100}});
  for(const id of ['a','b']) assert.equal((await run('discuss',id,id,'CUT_AFTER_CLICK')).status,'uncertain');
  const paused=await run('discuss','c','c');
  assert.equal(paused.status,'paused');
  assert.equal(paused.pause_reason,'tab_capacity');
  assert.deepEqual(paused.blocking_request_ids,['a','b']);
  assert.equal(paused.resume_action,'submit_same_request');
  assert.equal(browser.pages().length,2);
  await assert.rejects(queue.closeBrowser(),/受保护/);
  assert.equal((await run('tts','free','independent')).status,'complete');
  assert.throws(()=>queue.submit('discuss',{request_id:'c',session:'c',prompt:'changed'}),/不同参数/);
  browser.pages()[0].close();
  assert.equal((await run('discuss','a','a','CUT_AFTER_CLICK')).status,'uncertain');
  assert.equal((await clicks()).length,3);
  // The original 100 ms plan remains pinned; generation may time out again,
  // but it must cross the click boundary once and only once.
  await run('discuss','c','c');
  await run('discuss','c','c');
  assert.equal((await clicks()).filter(row=>row.input==='c').length,1);
});

test('预留先于 newPage；创建回执丢失仍占槽，不允许第三次创建',async t=>{
  const {browser,db,run}=await fixture(t);
  let count=0;
  const create=browser.newPage;
  browser.newPage=()=>{
    assert.equal(db.tabs().at(-1).phase,'reserved');
    count++; create(); throw new Error('创建后断连');
  };
  for(const id of ['a','b']) assert.equal((await run('tts',id,id)).status,'blocked');
  assert.equal((await run('tts','c','c')).status,'paused');
  assert.equal(count,2);
  assert.deepEqual(db.tabDiagnostics().tabs.map(row=>row.phase),['unknown','unknown']);
});

test('导航失败只清理新建空白页；已有人为草稿的候选页不能自动关闭',async t=>{
  const {browser,db,run}=await fixture(t);
  await run('discuss','a','a');
  const [old]=browser.pages();
  const create=browser.newPage;
  browser.newPage=()=>{
    const page=create();
    page.goto=()=>{throw new Error('导航失败');};
    return page;
  };
  assert.equal((await run('discuss','b','b')).status,'blocked');
  assert.deepEqual(browser.pages(),[old]);
  browser.newPage=()=>{
    const page=create(),goto=page.goto;
    page.goto=async url=>{goto(url);await page.locator('#prompt').fill('manual');};
    return page;
  };
  assert.equal((await run('discuss','c','c')).status,'blocked');
  assert.equal(browser.pages().length,2);
  assert.equal(old.isClosed(),false);
  assert.equal(db.tabs()[1].phase,'unknown');
});

test('补下载后解除匿名旧页保护；满槽暂停的会话按原参数恢复，不再生成旧产物',async t=>{
  const {queue,browser,run,clicks}=await fixture(t);
  assert.equal((await run('draw','a',undefined,'RETRY_VIEWER')).status,'uncertain');
  assert.equal((await run('draw','b','b')).status,'complete');
  assert.equal((await run('draw','c','c')).status,'paused');
  queue.retryDownload('a');await queue.worker;
  assert.equal(queue.status('a').status,'complete');
  assert.equal(browser.pages().length,1);
  assert.equal((await run('draw','c','c')).status,'complete');
  assert.equal(browser.pages().length,2,'具名临时绘图会话不会自动结束');
  assert.deepEqual((await clicks()).map(r=>r.input),['RETRY_VIEWER','b','c']);
});

test('升级前 TTS 原页只补下载，不认领、不关闭、不再点 Run',async t=>{
  const {queue,db,browser,run,clicks}=await fixture(t);
  assert.equal((await run('tts','audio','voice','RETRY_VIEWER')).status,'uncertain');
  const result=JSON.parse(db.get('audio').result);
  delete result.browserResult.epoch;
  db.set('audio','uncertain',result);
  db.db.exec('DELETE FROM studio_tabs');
  const [original]=browser.pages();
  browser.newPage().goto(original.url());
  await assert.rejects(queue.closeBrowser(),/历史任务/);
  queue.retryDownload('audio');await queue.worker;
  assert.equal(queue.status('audio').status,'complete');
  assert.equal(db.tabs().length,0);
  assert.equal(browser.pages().length,2);
  assert.equal((await clicks()).length,1);
});

test('可从 URL 重开的补下载也受容量约束，暂停不丢凭证',async t=>{
  const {queue,db,browser,run,clicks}=await fixture(t);
  for(const id of ['a','b']) await run('draw',id,id);
  const args={request_id:'retry',session:'retry',prompt:'old'};
  db.submit('draw',args,()=>resolveJobPlan(config,'draw',args));
  const browserResult={url:'https://aistudio.google.com/prompts/old',tabId:'gone',resumable:true};
  db.set('retry','uncertain',{browserResult});
  queue.retryDownload('retry');await queue.worker;
  assert.equal(db.get('retry').state,'download_held');
  assert.deepEqual(JSON.parse(db.get('retry').result).browserResult,browserResult);
  assert.equal(queue.status('retry').resume_action,'job_retry_download');
  assert.equal(queue.status('retry').pause_reason,'tab_capacity');
  assert.equal(browser.pages().length,2);
  assert.equal((await clicks()).length,2);
});

test('预留中断、过期 lease 和点击边界写入失败不能释放或提交新槽',async t=>{
  const home=await mkdtemp(join(tmpdir(),'relay-slot-db-'));
  let db=new Store(home);
  t.after(async()=>{db.close();await rm(home,{recursive:true,force:true});});
  const key='tts:named:a';
  const a=db.reserveTab('epoch','tts',key,'a');
  db.close();db=new Store(home);
  assert.equal(db.tabs()[0].phase,'unknown');
  assert.throws(()=>db.bindTab(a,'late'),/预留失效/);
  const [b,c]=await Promise.all(['b','c'].map(async id=>db.reserveTab('epoch','tts','tts:named:'+id,id)));
  assert.ok(b);assert.equal(c,undefined);
  const old=db.bindTab(b,'target');
  assert.equal(db.releaseGone(old),true);
  const fresh=db.bindTab(db.reserveTab('epoch','tts',b.session_key,'b'),'replacement');
  assert.equal(db.releaseGone(old),false);
  db.submit('tts',{request_id:'b'},()=>({sessionKey:b.session_key}));
  db.set('b','preparing');
  assert.throws(()=>db.submitTab(old,'b'),/绑定失效/);
  assert.equal(db.get('b').state,'preparing');
  db.submitTab(fresh,'b');
  db.close();db=new Store(home);
  assert.equal(db.get('b').state,'uncertain');
  assert.equal(db.tabs()[1].active,1);
  assert.match(db.tabHold(db.tabs()[1]),/原任务未完成/);
  assert.ok(db.reserveTab('new-epoch','tts',key,'different'));
});
