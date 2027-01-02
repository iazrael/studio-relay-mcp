import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { createDemo } from '../backend/workbench-ai-demo.mjs';

async function openDemo(t,options){
  const demo=createDemo(options);await demo.start();
  let browser;
  // Browser routes must be released/closed before waiting for server shutdown.
  t.after(async()=>{try{await browser?.close();}finally{await demo.close();}});
  browser=await chromium.launch(process.env.TEST_CHROMIUM?{executablePath:process.env.TEST_CHROMIUM}:{});
  const page=await browser.newPage();page.setDefaultTimeout(15000);
  return {demo,page,origin:`http://127.0.0.1:${demo.server.address().port}`};
}
// Registry resolution and SPA mounting are asynchronous. An absent status
// element means "not ready yet", not a failed assertion or failed operation.
const waitStatus=(page, expected)=>page.waitForFunction(
  text=>document.querySelector('#status')?.textContent?.includes(text)===true,expected);
const waitContext=(page, expected)=>page.waitForFunction(text=>{
  const context=document.querySelector('#context');
  return Boolean(context&&!context.hidden&&context.textContent?.includes(text));
},expected);
const waitSubmit=page=>page.waitForResponse(r=>new URL(r.url()).pathname==='/api/ai/suggestions'&&r.request().method()==='POST');
async function clickSend(page){
  const [response]=await Promise.all([waitSubmit(page),page.click('#send')]);
  return response.json();
}
async function holdReadyResponse(page,origin,id){
  // Capture genuine server state *before* the operator's subsequent action.
  // No route.fetch() in the interception callback: a stalled second HTTP call
  // would otherwise mean that the capture promise can never be fulfilled.
  const url=origin+'/api/ai/suggestions/'+id;
  const response=await page.request.get(url,{timeout:5000});
  assert.equal(response.status(),200);
  const snapshot=await response.json();
  assert.equal(snapshot.id,id);assert.equal(snapshot.state,'ready');assert.equal(snapshot.suggestions.length,3);
  await page.evaluate(()=>{
    const json=Response.prototype.json;
    Response.prototype.json=async function(...args){
      const value=await json.apply(this,args);
      // A macrotask after parsing ensures the application's response
      // microtasks have run before the test examines the DOM.
      if(this.headers.get('x-test-late-ready')==='1')setTimeout(()=>{window.lateReadyRead=value.id;},0);
      return value;
    };
  });
  let release,captured,intercepted=false;
  const held=new Promise(resolve=>{release=resolve;});
  const seen=new Promise(resolve=>{captured=resolve;});
  await page.route(url,async route=>{
    if(intercepted||route.request().method()!=='GET')return route.continue();
    intercepted=true;captured();
    await held;
    await route.fulfill({json:snapshot,headers:{'x-test-late-ready':'1'}});
  });
  return {
    async waitCaptured(){
      let timer;
      try{await Promise.race([seen,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('旧单GET未进入延迟闸门')),10000);})]);}
      finally{clearTimeout(timer);}
    },
    release,
    waitConsumed:()=>page.waitForFunction(jobId=>window.lateReadyRead===jobId,id),
    async close(){release();await page.unrouteAll({behavior:'wait'});}
  };
}

test('模拟建议：确认上下文后展示三条差异并选择偏好', async t => {
  const {demo,page,origin}=await openDemo(t);
  await page.goto(origin+'/ai.html');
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
  await waitStatus(page,'偏好');
  assert.match(await page.locator('#status').innerText(), /偏好/);
  assert.equal(await page.locator('.suggestion button').first().getAttribute('aria-pressed'), 'true');
  await page.click('#refresh');
  await waitStatus(page,'三条建议已就绪');
  assert.equal(await page.locator('.suggestion button').first().getAttribute('aria-pressed'), 'true');
  await page.locator('.suggestion button').nth(1).click();
  await page.waitForFunction(() => document.querySelectorAll('.suggestion button')[1]?.getAttribute('aria-pressed') === 'true');
  assert.equal(await page.locator('.suggestion button').first().getAttribute('aria-pressed'), 'false');
});

test('模拟异常：拒绝、中止、过期、额度暂停和断线后手动核对', async t => {
  const {demo,page,origin}=await openDemo(t,{autoFinish:false});
  async function send(finish=true) {
    await page.goto(origin+'/ai.html'); await page.fill('#intent', '调整镜头'); await page.click('#prepare');
    await page.check('#confirmed');await clickSend(page);
    // Leave the abort/quota tests running until their explicit action.
    // A 500ms mock timer can finish before a slow CI browser even sees them.
    if(finish)demo.upstream.runs.at(-1).finish();
    else await waitStatus(page,'模拟处理中');
  }
  await send(false);
  await page.click('#abort');
  await waitStatus(page,'已确认中止');
  await send();
  await page.waitForSelector('.suggestion:nth-child(3)');
  await page.click('#reject');
  await waitStatus(page,'已拒绝');
  assert.equal(await page.locator('.suggestion').count(), 0);
  await send(); await page.waitForSelector('.suggestion:nth-child(3)');
  demo.shot.prompt = '模拟镜头已修改';
  await page.locator('.suggestion button').first().click();
  await waitStatus(page,'过期');
  assert.equal(await page.locator('.suggestion').count(), 0);
  demo.shot.prompt = '保留奶牛造型';
  await send(false);
  await page.locator('summary').click();
  await page.click('#simulate-quota');
  await waitStatus(page,'额度暂停');
  assert.equal(demo.upstream.calls.submit.length, 4);
  await page.route('**/api/ai/suggestions/*', route => route.abort());
  await page.click('#refresh');
  await waitStatus(page,'连接中断');
  await page.unroute('**/api/ai/suggestions/*');
  await page.click('#refresh');
  await waitStatus(page,'额度暂停');
  assert.equal(demo.upstream.calls.submit.length, 4);
});

test('默认工作台不挂接 AI 路由，拒绝跨域模拟请求', async t => {
  const { createWorkbench } = await import('../backend/workbench.mjs');
  const collection=await mkdtemp(join(tmpdir(),'studio-no-ai-')),root=join(collection,'test');t.after(()=>rm(collection,{recursive:true,force:true}));await mkdir(root);
  await writeFile(join(root,'workspace.json'),JSON.stringify({schemaVersion:1,id:'test',name:'测试'}));
  await writeFile(join(root,'AGENTS.md'),'# 测试');
  const normal=createWorkbench({port:0,workspacesRoot:collection});await normal.start();
  let browser,demo;
  t.after(async()=>{try{await browser?.close();}finally{await normal.close();await demo?.close();}});
  const base = `http://127.0.0.1:${normal.server.address().port}`;
  assert.equal((await fetch(base + '/api/ai/capabilities?workspace=test')).status, 404);
  browser=await chromium.launch(process.env.TEST_CHROMIUM?{executablePath:process.env.TEST_CHROMIUM}:{});
  const page=await browser.newPage({viewport:{width:393,height:852}});
  let posts=0;page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/api/ai/'))posts++;});
  // Exercise the real initial workspace gate rather than assume React has
  // mounted by the time the HTML document's load event resolves. Hold just
  // this read, then let the real server response complete normally.
  let releaseRegistry;
  const registryGate=new Promise(resolve=>{releaseRegistry=resolve;});
  const registryPattern='**/api/workspaces';
  await page.route(registryPattern,async route=>{
    await registryGate;await route.continue();
  });
  try{
    await page.goto(base+'/ai.html?workspace=test&project='+encodeURIComponent('第01期-项目'));
    await page.locator('.workspace-gate').waitFor();
    assert.equal(await page.locator('#status').count(),0,'AI 尚未挂载，工作区正在读取');
    const mounted=waitStatus(page,'未启用');
    releaseRegistry();
    await mounted;
  }finally{
    releaseRegistry();
    await page.unroute(registryPattern);
  }
  assert.ok(await page.locator('#prepare').isDisabled());
  assert.ok(await page.locator('#intent').isDisabled());
  assert.ok(await page.locator('#send').isDisabled());
  assert.doesNotMatch(await page.locator('#status').textContent(),/额度暂停/);
  assert.equal(new URL(await page.getByRole('link',{name:'素材库',exact:true}).getAttribute('href'),base).searchParams.get('project'),'第01期-项目');
  assert.equal(posts,0);
  for(const [width,height] of [[393,852],[320,640],[852,393],[1440,900]]){
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.equal(await page.locator('#ai-composer').isVisible(),false);
    const out=process.env.WORKBENCH_AI_CAPTURE;
    if(out){await mkdir(out,{recursive:true});await page.screenshot({path:join(out,'unavailable-'+width+'.png')});}
  }
  demo=createDemo();await demo.start();
  const origin=`http://127.0.0.1:${demo.server.address().port}`;
  assert.equal((await fetch(origin + '/api/ai/capabilities', {headers:{origin:'http://evil.example'}})).status, 403);
  const { get } = await import('node:http');
  const badHost = await new Promise((resolve, reject) => { get(origin + '/api/ai/capabilities', {headers:{host:'evil.example'}}, res => { res.resume(); resolve(res.statusCode); }).on('error', reject); });
  assert.equal(badHost, 403);
});


test('旧版本明确拒绝后重读镜头，重新确认才能发送新单', async t => {
  const {demo,page,origin}=await openDemo(t);
  await page.goto(origin+'/ai.html');
  await page.fill('#intent', '调整镜头'); await page.click('#prepare'); await page.check('#confirmed');
  demo.shot.prompt = '新版模拟镜头';
  await page.click('#send');
  await waitStatus(page,'过期');
  assert.equal(await page.locator('#confirmed').isChecked(), false);
  await page.click('#prepare');
  await waitContext(page,'新版模拟镜头');
  assert.match(await page.locator('#context').innerText(), /新版模拟镜头/);
  assert.equal(await page.locator('#send').isDisabled(), true);
  await page.check('#confirmed'); await page.click('#send');
  await page.waitForSelector('.suggestion:nth-child(3)');
  assert.equal(demo.upstream.calls.submit.length, 1);
});

test('迟到的偏好核对不能覆盖拒绝状态', async t => {
  const {demo,page,origin}=await openDemo(t);
  await page.goto(origin+'/ai.html');
  await page.fill('#intent','调整镜头');await page.click('#prepare');await page.check('#confirmed');
  const job=await clickSend(page);await page.waitForSelector('.suggestion:nth-child(3)');
  const late=await holdReadyResponse(page,origin,job.id);
  try{
    await page.locator('.suggestion button').first().click();await late.waitCaptured();
    const [rejection]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/api/ai/suggestions/'+job.id+'/reject'&&r.request().method()==='POST'),
      page.click('#reject')
    ]);
    assert.equal(rejection.status(),200);
    const rejected=await rejection.json();assert.equal(rejected.id,job.id);assert.equal(rejected.state,'rejected');
    await waitStatus(page,'已拒绝');
    late.release();await late.waitConsumed();
    assert.equal(await page.locator('.suggestion').count(),0);
    assert.match(await page.locator('#status').innerText(),/已拒绝/);
    assert.equal(demo.upstream.calls.submit.length,1);
  }finally{await late.close();}
});

test('发送断线结果不明时清空确认并阻止新请求', async t => {
  const {demo,page,origin}=await openDemo(t);
  await page.goto(origin+'/ai.html');
  await page.fill('#intent', '调整镜头'); await page.click('#prepare'); await page.check('#confirmed'); await page.click('#send');
  await page.waitForSelector('.suggestion:nth-child(3)');
  await page.click('#prepare'); await page.check('#confirmed');
  await page.route('**/api/ai/suggestions', route => route.abort());
  await page.click('#send');
  await waitStatus(page,'结果未确认');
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
  const {demo,page,origin}=await openDemo(t);
  await page.goto(origin+'/ai.html');
  await page.fill('#intent','调整镜头');await page.click('#prepare');await page.check('#confirmed');
  const oldJob=await clickSend(page);await page.waitForSelector('.suggestion:nth-child(3)');
  await page.locator('.suggestion button').first().click();
  await page.waitForFunction(()=>document.querySelector('.suggestion button')?.getAttribute('aria-pressed')==='true');
  const late=await holdReadyResponse(page,origin,oldJob.id);
  try{
    await page.click('#refresh');await late.waitCaptured();
    // A fast second run can finish before the submit response reaches the browser.
    const submit=demo.upstream.submit;
    demo.upstream.submit=async input=>{
      const ref=await submit(input);
      demo.upstream.runs.find(run=>run.runId===ref.runId).finish([1,2,3].map(i=>({
        id:String(i),reason:'第二单专属',generationCount:1,changes:{prompt:'第二单新镜头 '+i}
      })));
      return ref;
    };
    await page.click('#prepare');await page.check('#confirmed');
    const newJob=await clickSend(page);assert.notEqual(newJob.id,oldJob.id);
    await page.waitForFunction(()=>[...document.querySelectorAll('.suggestion strong')].filter(n=>n.textContent.includes('第二单专属')).length===3);
    assert.equal(await page.locator('.suggestion button[aria-pressed="true"]').count(),0);
    late.release();await late.waitConsumed();
    assert.equal(await page.locator('.suggestion').count(),3);
    assert.equal(await page.locator('.suggestion strong').filter({hasText:'第二单专属'}).count(),3);
    assert.equal(await page.locator('.suggestion button[aria-pressed="true"]').count(),0);
    assert.equal(demo.upstream.calls.submit.length,2);
  }finally{await late.close();}
});

test('旧单后新请求明确过期，刷新不会回到旧单', async t => {
  const {demo,page,origin}=await openDemo(t);
  await page.goto(origin+'/ai.html');
  await page.fill('#intent', '调整镜头'); await page.click('#prepare'); await page.check('#confirmed'); await page.click('#send');
  await page.waitForSelector('.suggestion:nth-child(3)');
  await page.click('#prepare'); await page.check('#confirmed'); demo.shot.prompt = '新的模拟镜头'; await page.click('#send');
  await waitStatus(page,'过期');
  await page.click('#refresh'); assert.match(await page.locator('#status').innerText(), /暂无请求/);
  assert.equal(await page.locator('.suggestion').count(), 0);
  await page.click('#prepare');
  await waitContext(page,'新的模拟镜头');
  assert.match(await page.locator('#context').innerText(), /新的模拟镜头/);
});
