import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {basename} from 'node:path';
import {startNextStepsFixture} from './independent/next-steps-fixture.mjs';

test('built SPA retains one document and project across real links, back and forward', {timeout:90000}, async t=>{
  const f=await startNextStepsFixture({spa:true});
  let browser;
  t.after(async()=>{await browser?.close();await f.close();});
  browser=await chromium.launch(process.env.TEST_CHROMIUM?{executablePath:process.env.TEST_CHROMIUM}:{});
  const context=await browser.newContext({viewport:{width:393,height:852},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const page=await context.newPage(),docs=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.isNavigationRequest()&&r.frame()===page.mainFrame())docs.push(r.url());});
  await page.addInitScript(()=>{window.__documentIdentity=crypto.randomUUID();});
  await page.goto(f.origin+'/?project='+encodeURIComponent(f.complete));
  await page.locator('html[data-workspace-ready=true]').waitFor({state:'attached'});
  const boot=await page.evaluate(()=>window.__documentIdentity);
  const actions=[];
  const check=async name=>{
    assert.equal(await page.evaluate(()=>window.__documentIdentity),boot,name+' remounted the document');
    assert.equal(docs.length,1,name+' issued a document request');
    assert.equal(new URL(page.url()).searchParams.get('project'),f.complete,name+' lost project scope');
    const shape=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,iframes:document.querySelectorAll('iframe').length}));
    assert.ok(shape.scroll<=shape.width,JSON.stringify(shape));assert.equal(shape.iframes,0);
    actions.push(name);
  };
  await page.locator('#storyboard-link').click();await page.locator('#shot-list button[data-id]').first().waitFor();await check('素材→分镜');
  await page.locator('#back-to-library').click();await page.locator('#current-project').waitFor();await check('分镜→素材');
  await page.locator('#project-tasks').click();await page.getByText('待办已清空',{exact:true}).waitFor();await check('素材→任务');
  await page.locator('#return-to-project').click();await page.locator('#current-project').waitFor();await check('任务→素材');
  await page.goBack();await page.getByText('待办已清空',{exact:true}).waitFor();await check('浏览器后退');
  await page.goForward();await page.locator('#current-project').waitFor();await check('浏览器前进');
  // Use real rendered thumbnails, and ensure the editor does not stay mounted
  // behind the library where it could retain decoders or subscriptions.
  await page.waitForFunction(()=>[...document.querySelectorAll('.grid img')].some(n=>n.naturalWidth>0));
  assert.equal(await page.locator('.editor-surface').count(),0);
  assert.deepEqual(errors,[]);
  assert.equal(f.submissions.length,0);
  t.diagnostic(JSON.stringify({actions,documentRequests:docs.length-1,totalIncludingInitial:docs.length,bootUnchanged:true}));
});


test('new project opens without a document reload after successful write',async t=>{
  const f=await startNextStepsFixture({spa:true});
  let browser;t.after(async()=>{await browser?.close();await f.close();});
  browser=await chromium.launch(process.env.TEST_CHROMIUM?{executablePath:process.env.TEST_CHROMIUM}:{});
  const page=await browser.newPage({viewport:{width:393,height:852}}),docs=[];
  page.on('request',r=>{if(r.isNavigationRequest()&&r.frame()===page.mainFrame())docs.push(r.url());});
  await page.goto(f.origin+'/');
  await page.locator('#create-project').click();
  await page.locator('#project-number').fill('99');
  await page.locator('#project-name').fill('导航验证');
  const response=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/projects');
  await page.locator('#project-create-dialog').getByRole('button',{name:'创建项目',exact:true}).click();
  const created=await response;assert.equal(created.status(),201);
  await page.locator('#current-project').filter({hasText:'第99期-导航验证'}).waitFor({timeout:5000});
  assert.equal(new URL(page.url()).searchParams.get('project'),'第99期-导航验证');
  assert.equal(docs.length,1);
  await page.locator('#asset-files').setInputFiles([f.media.red,f.media.blue]);
  await page.getByRole('status').filter({hasText:'已导入 2 个素材'}).waitFor();
  await page.locator('.card').filter({hasText:basename(f.media.red)}).waitFor();
  await page.locator('.card').filter({hasText:basename(f.media.blue)}).waitFor();
  await page.setViewportSize({width:1440,height:900});
  await page.locator('.card').filter({hasText:basename(f.media.red)}).click();
  await page.locator('.preview__title').filter({hasText:basename(f.media.red)}).waitFor();
  await page.locator('#kind-filter').getByRole('button',{name:'音频',exact:true}).click();
  await page.locator('.preview__title').waitFor({state:'hidden'});
  assert.equal(await page.locator('#preview video').count(),0);
  assert.equal(docs.length,1);
});
