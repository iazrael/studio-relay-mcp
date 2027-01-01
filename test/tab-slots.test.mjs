import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobQueue } from '../src/queue.mjs';
import { tabIdentity } from '../src/tab-slots.mjs';
import { verifySavedOptions } from '../src/options.mjs';
import { Store } from '../src/store.mjs';
import { resolveJobPlan } from '../src/config.mjs';
import { config, png } from './fixture.mjs';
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

test('匿名音频仅在受管自动退休后可重新开始，人工关闭不能伪装成正常退休',async t=>{
  const {run,browser,db,clicks}=await fixture(t);
  assert.equal((await run('tts','a')).status,'complete');
  const [first]=browser.pages();
  assert.equal((await run('tts','b','named')).status,'complete');
  assert.equal(first.isClosed(),true);
  assert.equal(JSON.parse(db.get('a').result).browserResult.retired,true);
  assert.equal((await run('tts','a')).status,'complete'); // replay, not a new generation
  assert.equal((await run('tts','c')).status,'complete');
  const current=browser.pages().find(page=>page.pageId===JSON.parse(db.get('c').result).browserResult.tabId);
  assert.notEqual(current.pageId,first.pageId);
  current.close();
  assert.equal((await run('tts','d')).status,'blocked');
  const [named]=browser.pages();
  named.close();
  assert.equal((await run('tts','e','named')).status,'blocked');
  assert.deepEqual((await clicks()).map(r=>r.input),['a','b','c']);
});

test('按 URL 补下载导航失败只回收新空白页；同号重试可实际取回图片，零次生成',async t=>{
  const home=await mkdtemp(join(tmpdir(),'relay-recovery-'));
  const url='https://aistudio.google.com/images/s-saved';
  await writeFile(join(home,'fixture-turns.json'),JSON.stringify({[url]:[['saved prompt','saved reply']]}));
  const browser=await launchDouble(home);
  const cfg={...config,draw:{...config.draw,sessionPath:'^/images/s-[a-z]+$'}};
  const queue=new JobQueue(home,cfg,async()=>browser);
  t.after(async()=>{await queue.close();await rm(home,{recursive:true,force:true});});
  const args={request_id:'retry',session:'saved',prompt:'saved prompt'};
  const proof={url,tabId:'gone',epoch:'old',resumable:true,resultIndex:0,
    imageKey:createHash('sha256').update(Buffer.from(png,'base64')).digest('hex')};
  queue.db.submit('draw',args,()=>resolveJobPlan(cfg,'draw',args));
  queue.db.set('retry','uncertain',{browserResult:proof});
  const create=browser.newPage;
  browser.newPage=()=>{
    const page=create();
    page.goto=()=>{throw new Error('模拟首次导航失败');};
    return page;
  };
  queue.retryDownload('retry');await queue.worker;
  assert.equal(queue.status('retry').status,'uncertain');
  assert.deepEqual(JSON.parse(queue.db.get('retry').result).browserResult,proof);
  assert.equal(browser.pages().length,0);
  assert.equal(queue.db.tabs().length,0);
  browser.newPage=create;
  queue.retryDownload('retry');await queue.worker;
  const status=queue.status('retry');
  assert.equal(status.status,'complete',status.error);
  assert.equal(await readFile(status.result.path,'base64'),png);
  await assert.rejects(readFile(join(home,'clicks.jsonl')),{code:'ENOENT'});
});

test('人工修改 system 草稿后，换会话及整窗关闭都不能丢掉原文',async t=>{
  const options={system_instructions:{type:'text',control:'#system',default:''}};
  const {queue,run,browser}=await fixture(t,{...config,discuss:{...config.discuss,options}});
  assert.equal((await run('discuss','a','a')).status,'complete');
  const [page]=browser.pages();
  await page.locator('#system').fill('manual text');
  await assert.rejects(queue.closeBrowser(),/网页选项/);
  assert.equal((await run('discuss','b','b')).status,'complete');
  assert.equal(page.isClosed(),false);
  assert.equal(await page.locator('#system').evaluate(node=>node.value),'manual text');
  assert.equal((await run('discuss','c','c')).status,'paused');
  await assert.rejects(queue.closeBrowser(),/受保护/);
});

test('退休只读检查：无基线或需打开面板时不能操作任何控件',async()=>{
  let touched=false;
  const page={locator(){touched=true;throw new Error('不能打开面板');}};
  const def={type:'text',control:'#system'};
  await assert.rejects(verifySavedOptions(page,{system:def},{}),/只读核对/);
  await assert.rejects(verifySavedOptions(page,{system:{...def,open:'#open'}},{system:''}),/只读核对/);
  assert.equal(touched,false);
});

test('只迁移升级前未决无回执任务，已释放的新任务不能变成历史阻塞',async t=>{
  const home=await mkdtemp(join(tmpdir(),'relay-tab-legacy-'));
  const db=new Store(home);
  const seed=id=>{
    const args={request_id:id,prompt:id};
    db.submit('tts',args,()=>resolveJobPlan(config,'tts',args));
    db.set(id,'submitted');
  };
  seed('old');
  db.db.exec('DROP TABLE legacy_tab_holds');
  db.close();
  const browser=await launchDouble(home);
  const manual=browser.newPage();
  let closed=false;
  browser.closeExternal=()=>{closed=true;};
  const q=new JobQueue(home,config,async()=>browser);
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  assert.equal(q.status('old').status,'uncertain');
  assert.deepEqual(q.db.tabDiagnostics().legacy.map(x=>x.request_id),['old']);
  q.submit('discuss',{request_id:'safe',session:'safe',prompt:'safe'});
  await q.worker;
  assert.equal(q.status('safe').status,'complete');
  await assert.rejects(q.closeBrowser(true),/历史任务/);
  assert.equal(closed,false);
  assert.equal(manual.isClosed(),false);
  const args={request_id:'new',prompt:'new'};
  q.db.submit('tts',args,()=>resolveJobPlan(config,'tts',args));
  q.db.set('new','preparing');
  const row=q.db.bindTab(q.db.reserveTab(browser.epoch,'tts',JSON.parse(q.db.get('new').plan).sessionKey,'new'),'target');
  q.db.submitTab(row,'new');
  q.db.releaseGone(row);
  await q.close();
  const reopened=new Store(home);
  try {
    assert.equal(reopened.get('new').state,'uncertain');
    assert.deepEqual(reopened.tabDiagnostics().legacy.map(x=>x.request_id),['old']);
  } finally { reopened.close(); }
});

test('半开 CDP：目标查询和 detach 卡住均有截止时间', {timeout:2000},async()=>{
  const pending=()=>new Promise(()=>{});
  const ctx={pages:()=>[],browser:()=>({isConnected:()=>true,newBrowserCDPSession:async()=>({send:pending,detach:async()=>{}})}),
    newCDPSession:async()=>({send:async()=>({targetInfo:{targetId:'t'}}),detach:pending})};
  const api=tabIdentity(ctx,'/devtools/browser/test',30);
  await assert.rejects(api.targetPage('gone'),/及时核实/);
  await assert.rejects(api.pageId({}),/及时核实/);
});

test('未配置 default 的可读选项：匿名→具名→匿名正常换页；未请求的值被改也不误关',async t=>{
  const draw={...config.draw,options:{aspect_ratio:{type:'select',control:'#ratio',read:'#ratio'},
    background:{type:'select',control:'#background',read:'#background'}}};
  const tts={...config.tts,options:{voice:{type:'picker',open:'#open',control:'#hidden-search',read:'.voice-current'}}};
  const {run,db,browser}=await fixture(t,{...config,draw,tts});
  for(const kind of ['draw','tts']) {
    for(const key of ['a','b','c']) {
      const status=await run(kind,kind+key,key==='b'?'named':undefined);
      assert.equal(status.status,'complete',status.error);
      assert.equal(status.result.optionSnapshot,undefined);
    }
    const proof=JSON.parse(db.get(kind+'a').result).browserResult;
    assert.equal(proof.retired,true);
    assert.deepEqual(proof.optionSnapshot.unreadable,[]);
    assert.ok(Object.keys(proof.optionSnapshot.hashes).length>0);
  }
  const current=browser.pages().find(page=>page.pageId===JSON.parse(db.get('drawc').result).browserResult.tabId);
  const named=browser.pages().find(page=>page.pageId===JSON.parse(db.get('drawb').result).browserResult.tabId);
  named.close();
  await current.locator('#ratio').click();
  await current.getByRole('option',{name:/9:16/}).click();
  assert.equal((await run('draw','d','other')).status,'complete');
  assert.equal(current.isClosed(),false);
  assert.equal((await run('draw','e','third')).status,'paused');
});

test('面板关闭不能证明未编辑；无法只读核对的隐藏文本须说明具体原因',async t=>{
  const options={system_instructions:{type:'text',control:'#not-visible',open:'#open',dismiss:'#close'}};
  const {run,browser,db}=await fixture(t,{...config,discuss:{...config.discuss,options}});
  assert.equal((await run('discuss','a','a')).status,'complete');
  const [original]=browser.pages();
  assert.equal((await run('discuss','b','b')).status,'complete');
  assert.equal(original.isClosed(),false);
  assert.match(db.tabDiagnostics().tabs[0].reason,/system_instructions/);
});

test('候选页在最后一次 target 核对时跳转，保留新页面',async t=>{
  const {browser,run,db}=await fixture(t);
  const create=browser.newPage;
  browser.newPage=()=>{
    const page=create(),goto=page.goto;
    page.goto=()=>{throw new Error('导航失败');};
    let reads=0;
    browser.pageId=p=>{
      if(++reads===2) goto('https://aistudio.google.com/prompts/manual');
      return p.pageId;
    };
    return page;
  };
  assert.equal((await run('discuss','manual','shop','为社区咖啡店写一份周末营业公告')).status,'blocked');
  assert.equal(browser.pages().length,1);
  assert.equal(db.tabs()[0].phase,'unknown');
});

test('确认关闭实例后清除本实例登记，保留其他实例及任务',async t=>{
  const {queue,db,run}=await fixture(t);
  db.reserveTab('other','tts','tts:named:keep','other');
  assert.equal((await run('discuss','menu','shop','给桂花拿铁写一行菜单介绍')).status,'complete');
  await queue.closeBrowser();
  assert.deepEqual(db.tabs().map(r=>r.epoch),['other']);
  assert.equal(db.get('menu').state,'complete');
});

test('独立连接同时争抢最后一槽，只有一个预留成功',{timeout:8000},async t=>{
  const { Worker }=await import('node:worker_threads');
  const { once }=await import('node:events');
  const home=await mkdtemp(join(tmpdir(),'relay-contend-'));
  const db=new Store(home);
  const workers=[];
  t.after(async()=>{
    await Promise.all(workers.map(w=>w.terminate()));
    db.close();
    await rm(home,{recursive:true,force:true});
  });
  db.bindTab(db.reserveTab('epoch','tts','a','a'),'first');
  for(const id of ['b','c']) {
    const worker=new Worker(`
      const {parentPort,workerData}=require('node:worker_threads');
      import(workerData.url).then(({Store})=>{
        const db=new Store(workerData.home);
        parentPort.once('message',()=>{
          const row=db.reserveTab('epoch','tts',workerData.id,workerData.id);
          db.close();
          parentPort.postMessage(row?.slot);
        });
        parentPort.postMessage('ready');
      });
    `,{eval:true,workerData:{home,id,url:new URL('../src/store.mjs',import.meta.url).href}});
    workers.push(worker);
    await once(worker,'message');
  }
  const responses=workers.map(worker=>once(worker,'message'));
  for(const worker of workers) worker.postMessage('start');
  assert.deepEqual((await Promise.all(responses)).flat().sort(),[2,undefined]);
  assert.equal(db.tabs().length,2);
});

test('关页超时后迟到的完成事件不释放新租约',{timeout:9000},async t=>{
  const {queue,db,browser}=await fixture(t);
  const page=browser.newPage(),epoch=browser.epoch;
  const row=db.bindTab(db.reserveTab(epoch,'tts','old','old'),page.pageId);
  const pending=Promise.withResolvers();
  const close=page.close;
  page.close=()=>pending.promise;
  assert.equal(await queue.studio.slots.retire(browser,row,page,page.url()),false);
  assert.equal(db.tabs()[0].phase,'unknown');
  close();
  await queue.studio.slots.reconcile(browser,'tts');
  const next=db.reserveTab(epoch,'tts','next','next');
  pending.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(db.tabs()[0].lease,next.lease);
});

test('临时会话旧正文卸载后接力十轮，上一张图片变化时禁止提交',{skip:process.env.TEST_BROWSER!=='1',timeout:120000},async t=>{
  const {launchFixture}=await import('./fixture.mjs');
  const home=await mkdtemp(join(tmpdir(),'relay-history-'));
  const ctx=await launchFixture(home);
  const draw={...config.draw,temporaryChat:true,users:'ms-chat-turn.user-turn .turn-content ms-text-chunk'};
  const queue=new JobQueue(home,{...config,draw},async()=>ctx);
  t.after(async()=>{await queue.close();await rm(home,{recursive:true,force:true});});
  await ctx.addInitScript(()=>document.addEventListener('DOMContentLoaded',()=>{
    const history=document.querySelector('#history');
    new MutationObserver(()=>{
      for(const user of history.querySelectorAll('.user')) {
        const shell=document.createElement('ms-chat-turn');
        shell.className='user-turn text-chunk-host';
        shell.style.cssText='display:block;min-height:20px';
        shell.innerHTML='<div class="turn-content"><ms-text-chunk></ms-text-chunk></div>';
        shell.querySelector('ms-text-chunk').textContent=user.textContent;
        user.replaceWith(shell);
      }
    }).observe(history,{childList:true});
    const attachment=document.createElement('ms-chat-turn');
    attachment.className='user-turn';
    attachment.textContent='ref.png';
    history.append(attachment);
  }));
  const send=async i=>{
    const id='draw'+i;
    queue.submit('draw',{request_id:id,session:'series',prompt:'shot '+i});
    await queue.worker;
    return queue.status(id);
  };
  for(let i=1;i<=10;i++){
    const result=await send(i);
    assert.equal(result.status,'complete','第 '+i+' 轮 '+result.error);
    if(i>=4) await ctx.pages().at(-1).evaluate(()=>{
      document.querySelector('.text-chunk-host ms-text-chunk').remove();
    });
  }
  const page=ctx.pages().at(-1);
  await page.evaluate(()=>document.querySelectorAll('.result img')[9].src='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
  assert.equal((await send(11)).status,'blocked');
  assert.equal((await readFile(join(home,'clicks.jsonl'),'utf8')).trim().split('\n').length,10);
});

test('显式释放仅关闭指纹一致、无依赖的非活动旧生图页',async t=>{
  const {run,queue,browser,db}=await fixture(t);
  const first=await run('draw','old','old-chat');
  await run('draw','new','new-chat');
  assert.equal(browser.pages().length,2);
  await assert.rejects(queue.releaseDraw('new'),/活动/);
  const bytes=await readFile(first.result.path);
  await writeFile(first.result.path,Buffer.alloc(bytes.length));
  await assert.rejects(queue.releaseDraw('old'),/指纹/);
  assert.equal(browser.pages().length,2);
  await writeFile(first.result.path,bytes);
  const args={request_id:'pending',session:'old-chat',prompt:'next'};
  db.submit('draw',args,()=>resolveJobPlan(config,'draw',args));
  db.set('pending','held');
  await assert.rejects(queue.releaseDraw('old'),/依赖/);
  db.set('pending','blocked');
  assert.equal((await queue.releaseDraw('old')).status,'released');
  assert.deepEqual(db.tabs().map(t=>t.job_id),['new']);
  assert.equal(queue.status('old').status,'complete');
  assert.equal(browser.pages().length,1);
});

test('旧生图页较早的提示词被修改也不能释放',async t=>{
  const {run,queue,browser}=await fixture(t);
  await run('draw','first','keep');
  await run('draw','second','keep');
  await run('draw','third','other');
  const page=browser.pages()[0],locate=page.locator.bind(page);
  page.locator=selector=>{
    const loc=locate(selector);
    if(selector==='.user') {
      const nth=loc.nth.bind(loc);
      loc.nth=i=>i===0 ? {count:()=>1,innerText:()=>'changed'} : nth(i);
    }
    return loc;
  };
  await assert.rejects(queue.releaseDraw('second'),/无法安全/);
  assert.equal(page.isClosed(),false);
});

for(const timing of ['打开前','填稿后']) test('生图新页'+timing+'转为独立地址，锁定首个地址后拒绝再跳转',async t=>{
  const origin='https://aistudio.google.com/prompts/';
  const draw={...config.draw,newUrl:origin+'new_chat?model=gemini-nano-banana-3',temporaryChat:true};
  const {run,browser,clicks}=await fixture(t,{...config,draw});
  assert.equal((await run('draw','card','cast')).status,'complete');
  const [page]=browser.pages();
  const saved=origin+'a'.repeat(33);
  if(timing==='打开前') page.url=()=>saved;
  else {
    const locator=page.locator.bind(page);
    page.locator=selector=>{
      const el=locator(selector);
      if(selector===draw.prompt) {
        const fill=el.fill.bind(el);
        el.fill=async value=>{await fill(value);page.url=()=>saved;};
      }
      return el;
    };
  }
  const next=await run('draw','scene','cast');
  assert.equal(next.status,'complete',next.error);
  page.url=()=>origin+'b'.repeat(33);
  assert.equal((await run('draw','wrong','cast')).status,'blocked');
  assert.equal((await clicks()).length,2);
});

test('生图新页转为独立地址但上一张图已变，不填稿也不提交',async t=>{
  const origin='https://aistudio.google.com/prompts/';
  const draw={...config.draw,newUrl:origin+'new_chat?model=gemini-nano-banana-3',temporaryChat:true};
  const {run,browser,clicks}=await fixture(t,{...config,draw});
  assert.equal((await run('draw','card','cast')).status,'complete');
  const [page]=browser.pages();
  page.url=()=>origin+'a'.repeat(33);
  page.imageData=png.slice(0,-8);
  const next=await run('draw','scene','cast');
  assert.equal(next.status,'blocked');
  assert.match(next.error,/原对话图片/);
  assert.equal((await clicks()).length,1);
});

test('生图提交后延迟保存，仅在原页和历史一致时按原号补下载',async t=>{
  const origin='https://aistudio.google.com/prompts/';
  const draw={...config.draw,newUrl:origin+'new_chat?model=gemini-nano-banana-3',temporaryChat:true};
  const {run,browser,queue,clicks}=await fixture(t,{...config,draw});
  await run('draw','card','cast');
  const [page]=browser.pages();
  const url=page.url;
  page.url=()=>page.locator(draw.users).count()>1 ? origin+'unknown' : url();
  assert.equal((await run('draw','scene','cast')).status,'uncertain');
  await new Promise(resolve=>setTimeout(resolve,100));
  await assert.rejects(queue.reconcileStudio('scene'),/原页面/);
  page.url=()=>origin+'a'.repeat(33);
  const {fingerprint}=await queue.reconcileStudio('scene');
  page.imageData=png.slice(0,-8);
  await assert.rejects(queue.reconcileStudio('scene',fingerprint),/变化|不一致/);
  delete page.imageData;
  await queue.reconcileStudio('scene',fingerprint);
  await queue.worker;
  assert.equal(queue.status('scene').status,'complete');
  assert.equal((await clicks()).length,2);
});

for(const redirect of [false,true]) test('生图生成期间保存'+(redirect?'后确认时再次跳转须拦截':'后直接下载'),async t=>{
  const origin='https://aistudio.google.com/prompts/';
  const draw={...config.draw,newUrl:origin+'new_chat?model=gemini-nano-banana-3',temporaryChat:true};
  const {run,browser,clicks}=await fixture(t,{...config,draw});
  await run('draw','card','cast');
  const [page]=browser.pages();
  const url=page.url;
  page.url=()=>page.locator(draw.users).count()>1 ? origin+'a'.repeat(33) : url();
  if(redirect) page.onImageRead=index=>{
    if(index===1) page.url=()=>origin+'b'.repeat(33);
  };
  const next=await run('draw','scene','cast');
  assert.equal(next.status,redirect?'uncertain':'complete');
  assert.equal((await clicks()).length,2);
});

// 首图下载完成后网页转为独立地址：此时切到别的生图会话，原页会进入关闭前核验。
const savedDrawConfig=()=>{
  const origin='https://aistudio.google.com/prompts/';
  return {draw:{...config.draw,newUrl:origin+'new_chat?model=gemini-nano-banana-3',temporaryChat:true},origin};
};

test('生图延迟保存后切走，匿名页正常退休且原会话仍可续单',async t=>{
  const {draw,origin}=savedDrawConfig();
  const {run,browser,db,clicks}=await fixture(t,{...config,draw});
  assert.equal((await run('draw','card')).status,'complete');
  const page=browser.pages().find(p=>p.url().includes('new_chat'));
  page.url=()=>origin+'a'.repeat(33);
  assert.equal((await run('draw','scene','other')).status,'complete');
  assert.equal(db.tabs().some(row=>row.phase==='unknown'),false);
  assert.equal(browser.pages().includes(page),false);
  assert.equal((await run('draw','next')).status,'complete');
  assert.equal((await clicks()).length,3);
});

test('生图延迟保存后 browser_close 可关闭匿名页',async t=>{
  const {draw,origin}=savedDrawConfig();
  const {run,queue,browser}=await fixture(t,{...config,draw});
  assert.equal((await run('draw','card')).status,'complete');
  browser.pages().find(p=>p.url().includes('new_chat')).url=()=>origin+'a'.repeat(33);
  assert.equal((await queue.closeBrowser()).status,'closed');
});

test('生图延迟保存后具名页可显式释放',async t=>{
  const {draw,origin}=savedDrawConfig();
  const {run,queue,browser,db}=await fixture(t,{...config,draw});
  await run('draw','card','cast');
  browser.pages().find(p=>p.url().includes('new_chat')).url=()=>origin+'a'.repeat(33);
  await run('draw','scene','other');
  assert.equal((await queue.releaseDraw('card')).status,'released');
  assert.deepEqual(db.tabs().map(row=>row.job_id),['scene']);
});

test('生图页跳到非保存地址仍不退休，原会话保持暂停',async t=>{
  const {draw,origin}=savedDrawConfig();
  const {run,browser,db,queue}=await fixture(t,{...config,draw});
  await run('draw','card');
  const page=browser.pages().find(p=>p.url().includes('new_chat'));
  page.url=()=>origin+'elsewhere';
  await run('draw','scene','other');
  assert.equal(db.tabs().find(row=>row.job_id==='card').phase,'unknown');
  assert.equal((await run('draw','next')).pause_reason,'tab_capacity');
  await assert.rejects(queue.closeBrowser(),/受保护/);
});

test('生图延迟保存但上一张图已变，具名页不能释放',async t=>{
  const {draw,origin}=savedDrawConfig();
  const {run,queue,browser,db}=await fixture(t,{...config,draw});
  await run('draw','card','cast');
  const page=browser.pages().find(p=>p.url().includes('new_chat'));
  page.url=()=>origin+'a'.repeat(33);
  await run('draw','scene','other');
  page.imageData=png.slice(0,-8);
  await assert.rejects(queue.releaseDraw('card'),/无法安全/);
  assert.equal(db.tabs().find(row=>row.job_id==='card').phase,'unknown');
  assert.equal(browser.pages().includes(page),true);
});

test('多轮生图自动保存时上一轮被虚拟滚动卸载，verifyDrawSave 自动滚入视口挂载后正常生成与恢复',async t=>{
  const {draw,origin}=savedDrawConfig();
  const selector='ms-chat-turn.user-turn .turn-content ms-text-chunk';
  let mountedFirst=true;
  let secondSaved=false;
  let stallSecond=false;
  const {run,queue,browser}=await fixture(t,{...config,draw:{...draw,users:selector,timeoutMs:400}});
  const origNewPage=browser.newPage.bind(browser);
  browser.newPage=()=>{
    const page=origNewPage();
    const origLocator=page.locator.bind(page);
    page.locator=sel=>{
      if(sel===config.draw.run) {
        const btn=origLocator(sel);
        const origClick=btn.click.bind(btn);
        btn.click=async opts=>{
          const res=await origClick(opts);
          if(origLocator(config.draw.users).count()>=2) {
            secondSaved=true;
            mountedFirst=false;
          }
          return res;
        };
        return btn;
      }
      if(sel===config.draw.results && stallSecond) {
        const base=origLocator(sel);
        return {
          filter(){return this;},
          count:async()=>Math.min(1,await base.count()),
          nth:i=>base.nth(i),
        };
      }
      if(sel==='ms-chat-turn.user-turn:is(.text-chunk-host,:has(.turn-content ms-text-chunk))') {
        const base=origLocator(config.draw.users);
        return {
          count:()=>base.count(),
          nth:idx=>{
            const turn=base.nth(idx);
            return {
              scrollIntoViewIfNeeded:async()=>{ if(idx===0) mountedFirst=true; },
              locator:()=>({
                filter:()=>({
                  count:async()=>await turn.count(),
                  innerText:async opts=>(idx===0 && !mountedFirst) ? '' : await turn.innerText(opts),
                  evaluate:(fn,arg)=>turn.evaluate(fn,arg),
                }),
              }),
            };
          },
        };
      }
      return origLocator(sel);
    };
    const origUrl=page.url.bind(page);
    page.url=()=>secondSaved ? origin+'b'.repeat(33) : origUrl();
    return page;
  };
  assert.equal((await run('draw','turn1','multi')).status,'complete');
  stallSecond=true;
  assert.equal((await run('draw','turn2','multi')).status,'uncertain');
  stallSecond=false;
  mountedFirst=false;
  const rec=await queue.reconcileStudio('turn2');
  assert.equal(mountedFirst,true,'应自动滚动挂载首轮再核对提示词');
  assert.match(rec.fingerprint,/^[0-9a-f]{64}$/);
  await queue.reconcileStudio('turn2',rec.fingerprint);
  await queue.worker;
  assert.equal(queue.status('turn2').status,'complete',queue.status('turn2').error);
});
