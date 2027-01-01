import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import { createDemo } from '../tools/workbench-ai-demo.mjs';

test('模拟建议：确认上下文后展示三条差异并选择偏好', async t => {
  const demo = createDemo();
  await demo.start();
  t.after(() => demo.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${demo.server.address().port}/ai.html`);
  await page.fill('#intent', '调整镜头');
  await page.click('#prepare');
  assert.match(await page.locator('#context').innerText(), /保留奶牛造型/);
  await page.check('#confirmed');
  await page.click('#send');
  await page.waitForSelector('.suggestion:nth-child(3)', { timeout: 10000 });
  assert.equal(await page.locator('.suggestion').count(), 3);
  for (const width of [851, 390, 1440]) {
    await page.setViewportSize({width, height: 800});
    assert.ok(await page.locator('.suggestion button').first().evaluate(button => {
      const range = document.createRange();
      range.selectNodeContents(button);
      return range.getClientRects().length === 1 && document.documentElement.scrollWidth <= innerWidth;
    }), width + 'px 下偏好按钮不折行，页面无横向溢出');
  }
  assert.match(await page.locator('.suggestion').first().innerText(), /保留奶牛造型/);
  await page.locator('.suggestion button').first().click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('偏好'));
  assert.match(await page.locator('#status').innerText(), /偏好/);
  assert.equal(await page.locator('.suggestion button').first().getAttribute('aria-pressed'), 'true');
  await page.click('#refresh');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.suggestion button').first().getAttribute('aria-pressed'), 'true');
  await page.locator('.suggestion button').nth(1).click();
  await page.waitForFunction(() => document.querySelectorAll('.suggestion button')[1]?.getAttribute('aria-pressed') === 'true');
  assert.equal(await page.locator('.suggestion button').first().getAttribute('aria-pressed'), 'false');
});

test('模拟异常：拒绝、中止、过期、额度暂停和断线后手动核对', async t => {
  const demo = createDemo(); await demo.start(); t.after(() => demo.close());
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  const url = `http://127.0.0.1:${demo.server.address().port}/ai.html`;
  async function send() {
    await page.goto(url); await page.fill('#intent', '调整镜头'); await page.click('#prepare');
    await page.check('#confirmed'); await page.click('#send');
    await page.waitForFunction(() => /模拟处理中|三条建议已就绪/.test(document.querySelector('#status').textContent));
  }
  await send();
  await page.click('#abort');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('已确认中止'));
  await send();
  await page.waitForSelector('.suggestion:nth-child(3)');
  await page.click('#reject');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('已拒绝'));
  assert.equal(await page.locator('.suggestion').count(), 0);
  await send(); await page.waitForSelector('.suggestion:nth-child(3)');
  demo.shot.prompt = '模拟镜头已修改';
  await page.locator('.suggestion button').first().click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('过期'));
  assert.equal(await page.locator('.suggestion').count(), 0);
  demo.shot.prompt = '保留奶牛造型';
  await send();
  await page.locator('summary').click();
  await page.click('#simulate-quota');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('额度暂停'));
  assert.equal(demo.upstream.calls.submit.length, 4);
  await page.route('**/api/ai/suggestions/*', route => route.abort());
  await page.click('#refresh');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('连接中断'));
  await page.unroute('**/api/ai/suggestions/*');
  await page.click('#refresh');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('额度暂停'));
  assert.equal(demo.upstream.calls.submit.length, 4);
});

test('默认工作台不挂接 AI 路由，拒绝跨域模拟请求', async t => {
  const { createWorkbench } = await import('../tools/workbench.mjs');
  const normal = createWorkbench({ port: 0 }); await normal.start(); t.after(() => normal.close());
  const base = `http://127.0.0.1:${normal.server.address().port}`;
  assert.equal((await fetch(base + '/api/ai/capabilities')).status, 404);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:393,height:852}});
  let posts=0;page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/api/ai/'))posts++;});
  await page.goto(base+'/ai.html?project='+encodeURIComponent('第01期-项目'));
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('未启用'));
  assert.ok(await page.locator('#prepare').isDisabled());
  assert.ok(await page.locator('#intent').isDisabled());
  assert.ok(await page.locator('#send').isDisabled());
  assert.doesNotMatch(await page.locator('#status').textContent(),/额度暂停/);
  assert.equal(new URL(await page.getByRole('link',{name:'返回素材库'}).getAttribute('href'),base).searchParams.get('project'),'第01期-项目');
  assert.equal(posts,0);
  for(const [width,height] of [[393,852],[320,640],[852,393],[1440,900]]){
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.equal(await page.locator('#ai-composer').isVisible(),false);
    const out=process.env.WORKBENCH_AI_CAPTURE;
    if(out){await mkdir(out,{recursive:true});await page.screenshot({path:join(out,'unavailable-'+width+'.png')});}
  }
  const demo = createDemo(); await demo.start(); t.after(() => demo.close());
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  assert.equal((await fetch(origin + '/api/ai/capabilities', {headers:{origin:'http://evil.example'}})).status, 403);
  const { get } = await import('node:http');
  const badHost = await new Promise((resolve, reject) => { get(origin + '/api/ai/capabilities', {headers:{host:'evil.example'}}, res => { res.resume(); resolve(res.statusCode); }).on('error', reject); });
  assert.equal(badHost, 403);
});


test('旧版本明确拒绝后重读镜头，重新确认才能发送新单', async t => {
  const demo = createDemo(); await demo.start(); t.after(() => demo.close());
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${demo.server.address().port}/ai.html`);
  await page.fill('#intent', '调整镜头'); await page.click('#prepare'); await page.check('#confirmed');
  demo.shot.prompt = '新版模拟镜头';
  await page.click('#send');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('过期'));
  assert.equal(await page.locator('#confirmed').isChecked(), false);
  await page.click('#prepare');
  assert.match(await page.locator('#context').innerText(), /新版模拟镜头/);
  assert.equal(await page.locator('#send').isDisabled(), true);
  await page.check('#confirmed'); await page.click('#send');
  await page.waitForSelector('.suggestion:nth-child(3)');
  assert.equal(demo.upstream.calls.submit.length, 1);
});

test('迟到的偏好核对不能覆盖拒绝状态', async t => {
  const demo = createDemo(); await demo.start(); t.after(() => demo.close());
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${demo.server.address().port}/ai.html`);
  await page.fill('#intent', '调整镜头'); await page.click('#prepare'); await page.check('#confirmed'); await page.click('#send');
  await page.waitForSelector('.suggestion:nth-child(3)');
  let release, captured;
  const held = new Promise(resolve => { release = resolve; });
  const seen = new Promise(resolve => { captured = resolve; });
  let intercepted = false;
  await page.route('**/api/ai/suggestions/*', async route => {
    if (!intercepted && route.request().method() === 'GET') {
      intercepted = true; const response = await route.fetch(); captured(); await held; await route.fulfill({ response });
    } else await route.continue();
  });
  await page.locator('.suggestion button').first().click(); await seen;
  await page.click('#reject');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('已拒绝'));
  release(); await page.waitForTimeout(300);
  assert.equal(await page.locator('.suggestion').count(), 0);
  assert.match(await page.locator('#status').innerText(), /已拒绝/);
});

test('发送断线结果不明时清空确认并阻止新请求', async t => {
  const demo = createDemo(); await demo.start(); t.after(() => demo.close());
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${demo.server.address().port}/ai.html`);
  await page.fill('#intent', '调整镜头'); await page.click('#prepare'); await page.check('#confirmed'); await page.click('#send');
  await page.waitForSelector('.suggestion:nth-child(3)');
  await page.click('#prepare'); await page.check('#confirmed');
  await page.route('**/api/ai/suggestions', route => route.abort());
  await page.click('#send');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('结果未确认'));
  assert.equal(await page.locator('#confirmed').isChecked(), false);
  await page.click('#refresh');
  assert.match(await page.locator('#status').innerText(), /重启/);
  assert.equal(await page.locator('.suggestion').count(), 0);
  await page.click('#prepare');
  assert.equal(await page.locator('#send').isDisabled(), true);
  assert.match(await page.locator('#status').innerText(), /重启/);
  assert.equal(demo.upstream.calls.submit.length, 1);
});


test('新单不继承偏好，也不被旧单迟到的刷新覆盖', async t => {
  const demo = createDemo(); await demo.start();
  let browser;
  t.after(async()=>{await browser?.close();await demo.close();});
  browser = await chromium.launch();
  const page = await browser.newPage();page.setDefaultTimeout(10000);
  // Mark the held GET only after its JSON has been read and the application's
  // response microtasks have run. This avoids asserting before the late
  // response is actually consumed.
  await page.addInitScript(()=>{
    const json=Response.prototype.json;
    Response.prototype.json=async function(...args){
      const value=await json.apply(this,args);
      if(this.headers.get('x-test-late-refresh')==='1')
        setTimeout(()=>{window.lateRefreshRead=value.id;},0);
      return value;
    };
  });
  await page.goto(`http://127.0.0.1:${demo.server.address().port}/ai.html`);
  const waitSubmit=()=>page.waitForResponse(r=>new URL(r.url()).pathname==='/api/ai/suggestions'&&r.request().method()==='POST');
  await page.fill('#intent', '调整镜头'); await page.click('#prepare'); await page.check('#confirmed');
  const oldSent=waitSubmit();await page.click('#send');const oldJob=await(await oldSent).json();
  await page.waitForSelector('.suggestion:nth-child(3)');
  await page.locator('.suggestion button').first().click();
  await page.waitForFunction(() => document.querySelector('.suggestion button')?.getAttribute('aria-pressed') === 'true');

  let release,captured,timer;
  const held=new Promise(resolve=>{release=resolve;});
  const seen=new Promise(resolve=>{captured=resolve;});
  let intercepted=false;
  await page.route('**/api/ai/suggestions/*',async route=>{
    if(intercepted||route.request().method()!=='GET'||!new URL(route.request().url()).pathname.endsWith('/'+oldJob.id))return route.continue();
    intercepted=true;
    try{
      const response=await route.fetch({timeout:5000});
      captured({snapshot:await response.json()});
      await held;
      await route.fulfill({response,headers:{...response.headers(),'x-test-late-refresh':'1'}});
    }catch(error){
      captured({error});
      await route.abort().catch(()=>{});
    }
  });
  try{
    await page.click('#refresh');
    const read=await Promise.race([seen,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('旧单刷新未进入延迟闸门')),10000);})]);
    clearTimeout(timer);
    assert.ifError(read.error);assert.equal(read.snapshot.id,oldJob.id);assert.equal(read.snapshot.state,'ready');

    // Deterministically reproduce a fast second run: it finishes before the
    // submit response reaches the browser, so “模拟处理中” need never appear.
    const submit=demo.upstream.submit;
    demo.upstream.submit=async input=>{
      const ref=await submit(input);
      demo.upstream.runs.find(run=>run.runId===ref.runId).finish([1,2,3].map(i=>({
        id:String(i),reason:'第二单专属',generationCount:1,changes:{prompt:'第二单新镜头 '+i}
      })));
      return ref;
    };
    await page.click('#prepare');await page.check('#confirmed');
    const newSent=waitSubmit();await page.click('#send');const newJob=await(await newSent).json();
    assert.notEqual(newJob.id,oldJob.id);
    await page.waitForFunction(()=>[...document.querySelectorAll('.suggestion strong')].filter(n=>n.textContent.includes('第二单专属')).length===3);
    assert.equal(await page.locator('.suggestion button[aria-pressed="true"]').count(),0);
    release();
    await page.waitForFunction(id=>window.lateRefreshRead===id,oldJob.id);
    // The late old ready payload actually arrived. The second job's distinct
    // content and unselected state must survive it.
    assert.equal(await page.locator('.suggestion').count(),3);
    assert.equal(await page.locator('.suggestion strong').filter({hasText:'第二单专属'}).count(),3);
    assert.equal(await page.locator('.suggestion button[aria-pressed="true"]').count(),0);
    assert.equal(demo.upstream.calls.submit.length,2);
  }finally{
    clearTimeout(timer);release();
    await page.unrouteAll({behavior:'wait'});
  }
});

test('旧单后新请求明确过期，刷新不会回到旧单', async t => {
  const demo = createDemo(); await demo.start(); t.after(() => demo.close());
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${demo.server.address().port}/ai.html`);
  await page.fill('#intent', '调整镜头'); await page.click('#prepare'); await page.check('#confirmed'); await page.click('#send');
  await page.waitForSelector('.suggestion:nth-child(3)');
  await page.click('#prepare'); await page.check('#confirmed'); demo.shot.prompt = '新的模拟镜头'; await page.click('#send');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('过期'));
  await page.click('#refresh'); assert.match(await page.locator('#status').innerText(), /暂无请求/);
  assert.equal(await page.locator('.suggestion').count(), 0);
  await page.click('#prepare'); assert.match(await page.locator('#context').innerText(), /新的模拟镜头/);
});
