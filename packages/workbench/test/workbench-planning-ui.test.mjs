import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';

test('393px 从空工程开始写分镜、预览确认和整批撤回、保存待拍镜头及绑定画面',async t=>{
  const project='第01期-剧本',dir=await mkdtemp(join(tmpdir(),'planning-ui-')),projects=join(dir,'projects'),base=join(projects,project,'制作');await mkdir(join(base,'assets'),{recursive:true});
  for(const name of ['draft','project','production'])await writeFile(join(base,name+'.json'),JSON.stringify({shots:[],captions:[]}));
  const old=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_WRITE='1';
  const wb=createWorkbench({projectsRoot:projects,port:0,host:'127.0.0.1'});
  let browser,p;
  t.after(async()=>{
    // Page routes may still be buffering media after the last UI assertion.
    // Drain them before their Request context is destroyed; the context route
    // below blocks any newly issued requests instead of falling through to DNS.
    try {await p?.unrouteAll({behavior:'wait'});}
    finally {
      await browser?.close();
      await wb.close();
      await rm(dir,{recursive:true,force:true});
      if(old===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=old;
    }
  });
  await wb.start();const origin='http://127.0.0.1:'+wb.server.address().port;
  browser=await chromium.launch();p=await browser.newPage({viewport:{width:393,height:852},hasTouch:true});p.setDefaultTimeout(5000);
  // A real insecure HTTP browser origin, backed only by the loopback fixture.
  // LAN access control has separate server tests; don't open a LAN listener here.
  const lanOrigin='http://workbench-http.test';
  await p.context().route('**/*',r=>r.abort());
  await p.route('**/*',async r=>{
    const url=r.request().url();
    if(!url.startsWith(lanOrigin+'/'))return r.abort();
    const headers={...r.request().headers()};
    delete headers.host;
    if(headers.origin===lanOrigin)headers.origin=origin;
    if(headers.referer?.startsWith(lanOrigin+'/'))headers.referer=origin+headers.referer.slice(lanOrigin.length);
    const response=await r.fetch({url:origin+url.slice(lanOrigin.length),headers});
    try {await r.fulfill({response});}
    finally {await response.dispose();}
  });
  const btn=(parent,name)=>parent.getByRole('button',{name,exact:true});
  const snap=async name=>{const out=process.env.WORKBENCH_PLANNING_CAPTURE;if(out){await mkdir(out,{recursive:true});await p.screenshot({path:join(out,name+'.png'),animations:'disabled'});}};
  await p.goto(lanOrigin+'/storyboard.html?project='+encodeURIComponent(project));
  assert.deepEqual(await p.evaluate(()=>({secure:isSecureContext,uuid:typeof crypto.randomUUID,random:typeof crypto.getRandomValues})),{secure:false,uuid:'undefined',random:'function'});
  await p.locator('#plan-shots').waitFor();await snap('empty');
  // Manual planning's displayed default is usable without typing the number.
  // An untouched default is not a dirty row (paste still replaces it).
  await p.locator('#plan-shots').click();
  let manual=p.locator('#planning-dialog');
  assert.equal(await manual.getByLabel('镜头 1 时长（秒）',{exact:true}).inputValue(),'4');
  await manual.getByLabel('镜头 1 旁白',{exact:true}).fill('开场');
  await btn(manual,'预览分镜').click();
  assert.ok(await manual.getByText('1 个镜头 · 4 秒',{exact:true}).isVisible());
  await btn(manual,'返回修改').click();
  await manual.getByLabel('镜头 1 时长（秒）',{exact:true}).fill('6.5');
  await manual.getByRole('button',{name:'＋ 添加一镜',exact:true}).click();
  assert.equal(await manual.getByLabel('镜头 2 时长（秒）',{exact:true}).inputValue(),'4');
  await manual.getByLabel('镜头 2 旁白',{exact:true}).fill('结束');
  await btn(manual,'预览分镜').click();
  assert.ok(await manual.getByText('2 个镜头 · 10.5 秒',{exact:true}).isVisible());
  await btn(manual,'加入草稿').click();
  assert.equal(await p.locator('#shot-list button[data-id]').count(),2);
  assert.match(await p.locator('#shot-list button[data-id]').first().innerText(),/6.5 秒/);
  await p.locator('#undo').click();
  assert.equal(await p.locator('#shot-list button[data-id]').count(),0);
  const open=async()=>{await p.locator('#plan-shots').click();const d=p.locator('#planning-dialog');await d.waitFor();await d.getByText('粘贴多行剧本',{exact:true}).click();await d.locator('#planning-text').fill('4｜欢迎｜晨雾\n4｜进去｜近景\n4｜再见｜远景');await btn(d,'读取到分镜').click();await snap('script-cards');await btn(d,'预览分镜').click();await snap('preview-confirm');assert.match(await d.innerText(),/3 个镜头/);assert.match(await d.innerText(),/12 秒/);assert.equal(await p.locator('#shot-list button[data-id]').count(),0);await btn(d,'加入草稿').click();};
  await open();assert.equal(await p.locator('#shot-list button[data-id]').count(),3);await p.locator('#undo').click();assert.equal(await p.locator('#shot-list button[data-id]').count(),0);
  if(await p.locator('#back-to-list').isVisible())await p.locator('#back-to-list').click();await open();
  await p.setViewportSize({width:1440,height:900});
  const saveControl=p.getByRole('button',{name:/^保存(草稿|修改)$/});
  assert.equal(await saveControl.count(),1,'桌面同时只存在一个草稿保存入口');
  assert.equal(await saveControl.getAttribute('id'),'save');
  await snap('desktop-planned');
  await p.setViewportSize({width:393,height:852});
  await snap('planned-list');await saveControl.click();await p.waitForFunction(()=>document.body.textContent.includes('已落盘版本 1'));
  await p.reload();await p.getByText('3 个镜头',{exact:true}).first().waitFor();assert.equal(await p.locator('#shot-list .sb-shot:has-text("待准备")').count(),3);
  await btn(p,'准备画面').click();await p.locator('#bind-source-dialog').waitFor();
  assert.equal(await p.locator('#plan-shots').evaluate(b=>b.classList.contains('btn--primary')),false);
  await btn(p.locator('#bind-source-dialog'),'关闭').click();
  await p.locator('#timeline-open').click();await p.getByRole('button',{name:'草稿预排',exact:true}).click();
  assert.equal(await p.locator('.timeline-play').isDisabled(),true);assert.match(await p.locator('.timeline-note--alert').innerText(),/未绑定画面/);
  assert.equal(await p.locator('.timeline-picture .timeline-clip').count(),3);await snap('timeline-blocked');
  assert.equal(await p.getByRole('button',{name:'导出成片',exact:true}).count(),0);
  await p.getByRole('button',{name:'成片记录',exact:true}).click();
  const jobs=p.locator('#timeline-render-jobs');assert.equal(await jobs.getByRole('button',{name:'预检',exact:true}).isDisabled(),true);
  assert.equal(await jobs.getByRole('button',{name:'开始本地导出',exact:true}).isDisabled(),true);
  await jobs.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await btn(p,'收起').click();
  const file=fileURLToPath(new URL('../../../examples/demo/jiangnan-portrait.jpg',import.meta.url));
  const r=await p.request.post(origin+'/api/projects/'+encodeURIComponent(project)+'/assets/import?name=picture.jpg',{headers:{origin,'content-type':'application/octet-stream'},data:await import('node:fs/promises').then(f=>f.readFile(file))});assert.ok(r.ok());
  await p.reload();await p.locator('#shot-list button[data-id]').first().click();
  await p.locator('#bind-source').click();await p.locator('#bind-source-dialog').getByRole('button',{name:'picture.jpg',exact:true}).click();await p.locator('.planning-binding-preview img').waitFor();await p.locator('.planning-binding-preview img').evaluate(img=>img.decode());await snap('binding');
  await p.setViewportSize({width:320,height:640});
  const visible=await p.locator('.planning-asset-grid').evaluate(grid=>{
    const rect=grid.getBoundingClientRect(),card=grid.querySelector('button[data-path="制作/assets/picture.jpg"]').getBoundingClientRect();
    return card.top>=rect.top&&card.bottom<=rect.bottom+1&&card.bottom<=innerHeight;
  });
  assert.equal(visible,true,'320px 至少完整呈现第一行选择卡和文件名');
  await snap('binding-320');await p.setViewportSize({width:393,height:852});await p.locator('#bind-source-dialog').getByRole('button',{name:'应用画面',exact:true}).click();
  await p.locator('#media img').waitFor();await p.locator('#media img').evaluate(img=>img.decode());assert.equal(await p.locator('#shot-list .sb-shot:has-text("待准备")').count(),2);
  await p.locator('#save').click();await p.waitForFunction(()=>document.body.textContent.includes('已落盘版本 2'));
  const saved=await p.request.get(origin+'/api/projects/'+encodeURIComponent(project)+'/storyboard-draft').then(r=>r.json());assert.equal(saved.draft.shots[0].source,'assets/picture.jpg');assert.equal(saved.draft.shots[1].source,null);
  await p.locator('#shot-review summary').click();await p.locator('#shot-review details[open]').waitFor();
  assert.equal(await p.locator('.sb-monitor').isVisible(),false,'手机审片时仅保留一个监看区域');
  await p.setViewportSize({width:1440,height:900});assert.equal(await p.locator('.sb-monitor').isVisible(),true,'桌面保留原监看');
  await p.setViewportSize({width:393,height:852});await p.locator('#shot-review summary').click();assert.equal(await p.locator('.sb-monitor').isVisible(),true);
  await p.locator('#shot-review summary').click();await p.locator('#back-to-list').click();
  await p.locator('#shot-list button[data-id]').nth(1).click();assert.equal(await p.locator('.sb-monitor').isVisible(),true,'返回列表/切镜不继承上镜审片布局');

});
