import {testFor} from './suite-profile.mjs';
const test=testFor('workbench');
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';

test('渲染历史真实轮询不折叠质检详情、不抢焦点，新任务也可见',async t=>{
  const root=await mkdtemp(join(tmpdir(),'wb-render-dialog-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const wb=createWorkbench({projectsRoot:root,port:0});await wb.start();t.after(()=>wb.close());
  const origin='http://127.0.0.1:'+wb.server.address().port;
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
  await page.goto(origin);
  await page.evaluate(async()=>{
    const {openRenderJobs}=await import('/timeline-editor.mjs');
    window.renderPolls=0;
    window.renderRows=[{id:'old',revision:1,preset:'standard',status:'completed',stage:'done',createdAt:new Date().toISOString(),
      result:{width:1080,height:1920,fps:30,frames:30,duration:1,mediaUrl:'/media/formal-receipt',sha256:'a'.repeat(64),report:{reviewFrames:1,loudness:'-24',peak:'-1.5',review:[]}}}];
    openRenderJobs({list:async()=>{window.renderPolls++;return {jobs:structuredClone(window.renderRows),defaultPreset:'enhanced'};}},false);
  });
  const card=page.locator('article[data-render-id="old"]');
  const detail=card.locator('details'),summary=detail.locator('summary');
  await summary.click();await summary.focus();
  const preset=page.getByRole('combobox',{name:'输出规格'});
  assert.equal(await preset.inputValue(),'enhanced','新建工程继承的预设是导出默认项');
  await preset.selectOption('standard');
  const polls=await page.evaluate(()=>renderPolls);
  await page.waitForFunction(p=>window.renderPolls>p,polls);
  assert.equal(await preset.inputValue(),'standard','轮询不覆盖用户的临时选择');
  assert.equal(await detail.evaluate(d=>d.open),true);
  assert.equal(await summary.evaluate(s=>document.activeElement===s),true);
  await page.evaluate(()=>window.renderRows.unshift({id:'new',revision:2,preset:'preview',status:'running',stage:'rendering',createdAt:new Date().toISOString()}));
  await page.locator('article[data-render-id="new"] progress').waitFor();
  assert.equal(await detail.evaluate(d=>d.open),true);
  assert.equal(await summary.evaluate(s=>document.activeElement===s),true);
  assert.ok(await detail.getByText('完整解码',{exact:false}).isVisible());
  await page.evaluate(()=>Object.assign(window.renderRows[0],{status:'completed',stage:'done',
    result:{width:720,height:1280,fps:24,frames:24,duration:1,mediaUrl:'/media/proof-receipt'}}));
  const proof=page.locator('article[data-render-id="new"]');
  await proof.getByRole('link',{name:'打开校样',exact:true}).waitFor();
  assert.equal(await proof.getByRole('link',{name:'打开校样',exact:true}).getAttribute('href'),'/media/proof-receipt');
  assert.equal(await proof.getByRole('link',{name:'打开成片',exact:true}).count(),0);
  assert.ok(await proof.getByText('校样完成',{exact:true}).isVisible());
  assert.ok(await card.getByText('成片完成',{exact:true}).isVisible());
  assert.equal(await card.getByRole('link',{name:'打开成片',exact:true}).getAttribute('href'),'/media/formal-receipt');
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  await page.locator('#timeline-render-jobs').waitFor({state:'detached'});
});

test('取消渲染进入明确安全选择，焦点不丢失',async t=>{
  const root=await mkdtemp(join(tmpdir(),'wb-render-cancel-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const wb=createWorkbench({projectsRoot:root,port:0});await wb.start();t.after(()=>wb.close());
  const origin='http://127.0.0.1:'+wb.server.address().port;
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:393,height:852}});
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  await p.goto(origin);
  await p.evaluate(async()=>{
    const {openRenderJobs}=await import('/timeline-editor.mjs');
    openRenderJobs({list:async()=>({jobs:[{id:'active',revision:1,preset:'standard',status:'running',stage:'rendering',createdAt:new Date().toISOString()}]})},true);
  });
  await p.getByRole('button',{name:'取消渲染',exact:true}).click();
  const safe=p.getByRole('button',{name:'继续渲染',exact:true});
  assert.equal(await safe.evaluate(el=>el===document.activeElement),true);
  await p.keyboard.press('Enter');
  assert.equal(await p.getByRole('button',{name:'取消渲染',exact:true}).evaluate(el=>el===document.activeElement),true);
});
