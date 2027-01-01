import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {createWorkbench as realWorkbench} from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});

const digest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
test('首帧绑定弹层：请求级描述、明确核对、原任务、收录再绑定和统一保存',async t=>{
  const base=await realpath(await mkdtemp(join(tmpdir(),'first-frame-ui-')));
  const project='第21期-首帧',projects=join(base,'projects'),dir=join(projects,project,'制作');
  await mkdir(join(dir,'assets'),{recursive:true});
  const original=Buffer.from(JSON.stringify({shots:[],captions:[]}));
  for(const file of ['project','draft','production'])await writeFile(join(dir,file+'.json'),original);
  const jpg=await readFile(new URL('../../../examples/demo/jiangnan-portrait.jpg',import.meta.url));
  await writeFile(join(dir,'assets/reference.jpg'),jpg);
  const otherJpg=Buffer.concat([jpg,Buffer.from('another image fixture')]);
  await writeFile(join(dir,'assets/reference2.jpg'),otherJpg);
  const before=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_WRITE='1';
  const workbench=createWorkbench({projectsRoot:projects,dbPath:join(base,'empty.sqlite'),host:'127.0.0.1',port:0});
  if(before===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=before;
  let browser,page;
  t.after(async()=>{await page?.unrouteAll({behavior:'wait'});await browser?.close();await workbench.close();await rm(base,{recursive:true,force:true});});
  await workbench.start();const origin='http://127.0.0.1:'+workbench.server.address().port,api=origin+'/api/projects/'+encodeURIComponent(project),draft=api+'/storyboard-draft';
  const json=async path=>await(await fetch(path)).json();
  const references=(await json(api+'/assets')).assets.filter(a=>a.name.startsWith('reference'));
  const reference=references.find(a=>a.name==='reference.jpg');
  let record=null,submits=0,previews=0,attached=true,putCount=0,heldResponse=null;
  function holdResponse(action){
    let started,release,finished;
    const arrived=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>release=resolve),done=new Promise(resolve=>finished=resolve);
    const held={action,started,gate,finished};heldResponse=held;
    return {arrived,release:()=>{release();if(heldResponse===held){heldResponse=null;finished();}},done};
  }
  async function delayResponse(action,reply){
    const held=heldResponse?.action===action?heldResponse:null;
    if(held){heldResponse=null;held.started();await held.gate;}
    try{return await reply();}finally{held?.finished();}
  }
  async function makeData(settings){
    const saved=await json(draft),shot=saved.draft?.shots?.[0];
    const reason=!attached?'未连接生成队列':!shot?'请先保存草稿':record&&!record.asset?'请核对原任务':null;
    const request=record?'frame-second-request':'frame-first-request';
    const input=settings??{prompt:shot?.prompt??'',referenceIds:[]};
    const preview=reason?null:{requestId:request,digest:digest({request,input,revision:saved.version}),revision:saved.version,prompt:input.prompt,
      model:'校准模型',options:{aspect_ratio:'9:16'},references:input.referenceIds.map(id=>{
        const selected=references.find(a=>a.id===id);
        return {source:selected.path.slice('制作/'.length),sha256:createHash('sha256').update(selected===reference?jpg:otherJpg).digest('hex')};
      })};
    return {preview,reason,records:record?[{...record,current:record.revision===saved.version}]:[],referenceOptions:references,modelOptions:settings?[{id:'fixture-draw',label:'校准模型'}]:[]};
  }
  browser=await chromium.launch();page=await browser.newPage({viewport:{width:393,height:852},deviceScaleFactor:3,isMobile:true,hasTouch:true});
  page.setDefaultTimeout(6000);
  // Provider boundary is a deterministic route fixture. The actual project
  // draft, returned image, asset index and PUT are all the real local server.
  await page.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url());if(url.origin!==origin)return route.abort();
    if(url.pathname.endsWith('/storyboard-draft')&&r.method()==='PUT')putCount++;
    if(url.pathname.endsWith('/assets')&&r.method()==='GET'){
      const data=await json(api+'/assets');
      if(record?.asset)for(const asset of data.assets)if(asset.path===record.asset.path)asset.firstFrame=record.asset.firstFrame;
      return route.fulfill({json:data});
    }
    if(!url.pathname.endsWith('/first-frame'))return route.continue();
    if(r.method()==='GET')return delayResponse('get',async()=>route.fulfill({json:await makeData()}));
    const body=r.postDataJSON();
    if(body.action==='preview'){previews++;return delayResponse('preview',async()=>route.fulfill({json:await makeData(body.settings)}));}
    if(body.action==='submit'){
      const actual=(await makeData(body.settings)).preview;
      assert.equal(body.confirmed,true);assert.equal(body.digest,actual?.digest);
      submits++;record={requestId:actual.requestId,revision:actual.revision,state:'submitted',collect:false,canAbandon:false,asset:null};
      return delayResponse('submit',()=>route.fulfill({json:{record}}));
    }
    if(body.action==='collect'){
      assert.equal(body.requestId,record.requestId);assert.equal(body.confirmed,true);assert.equal(record.collect,true);
      const response=await fetch(api+'/assets/import?name=collected.jpg',{method:'POST',headers:{origin,'Content-Type':'application/octet-stream'},body:jpg});
      assert.equal(response.status,201);
      const asset=(await json(api+'/assets')).assets.find(a=>a.name==='collected.jpg');
      record={...record,collect:false,asset:{...asset,firstFrame:{shotId:(await json(draft)).draft.shots[0].id,requestId:record.requestId},source:'assets/collected.jpg',sha256:createHash('sha256').update(jpg).digest('hex'),bytes:jpg.length,width:576,height:1024}};
      return route.fulfill({json:{asset:record.asset,requestId:record.requestId}});
    }
    return route.fulfill({status:400,json:{error:'unexpected request'}});
  });
  const btn=(parent,name)=>parent.getByRole('button',{name,exact:true});
  const dialog=page.locator('#bind-source-dialog');
  const capture=async name=>{const out=process.env.WORKBENCH_FIRST_FRAME_CAPTURE;if(out){await mkdir(out,{recursive:true});await page.screenshot({path:join(out,name+'.png'),animations:'disabled'});}};
  await page.goto(origin+'/storyboard.html?project='+encodeURIComponent(project));await page.locator('#plan-shots').click();
  const plan=page.locator('#planning-dialog');await plan.getByText('粘贴多行剧本',{exact:true}).click();
  await plan.locator('#planning-text').fill('4｜旁白｜保存的视频提示词');await btn(plan,'读取到分镜').click();await btn(plan,'预览分镜').click();await btn(plan,'加入草稿').click();
  await page.locator('#save').click();await page.waitForFunction(()=>document.body.textContent.includes('已落盘版本 1'));assert.equal(putCount,1);
  await btn(page,'准备画面').click();await dialog.waitFor();assert.equal(await page.locator('.sb-list').isVisible(),false);
  // Delayed reads are not side effects: the user can leave without waiting
  // for the network, and the response cannot repaint a closed or newer panel.
  const delayedGet=holdResponse('get');
  try{
    await btn(dialog,'生成首帧').click();await delayedGet.arrived;
    assert.ok(await btn(dialog,'关闭').isEnabled(),'GET must not lock the close button');
    await btn(dialog,'关闭').click();await dialog.waitFor({state:'hidden'});
    await page.locator('#bind-source').click();await btn(dialog,'生成首帧').click();
    await dialog.getByLabel('首帧图像描述').waitFor();
  }finally{delayedGet.release();await delayedGet.done;}
  await dialog.getByLabel('首帧图像描述').fill('核对在途的描述');
  const delayedPreview=holdResponse('preview');
  try{
    await btn(dialog,'核对生成').click();await delayedPreview.arrived;
    assert.ok(await btn(dialog,'选择素材').isEnabled(),'read-only preview must not lock material tab');
    assert.ok(await btn(dialog,'关闭').isEnabled(),'read-only preview must not lock close');
    await btn(dialog,'选择素材').click();await btn(dialog,'生成首帧').click();
    await dialog.getByLabel('首帧图像描述').fill('重开后保留并修订');
  }finally{delayedPreview.release();await delayedPreview.done;}
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  assert.equal(await btn(dialog,'确认生成一次').count(),0);
  assert.equal(await dialog.getByLabel('首帧图像描述').inputValue(),'重开后保留并修订');
  assert.equal(submits,0);assert.equal(putCount,1);
  const closingPreview=holdResponse('preview');
  try{
    await btn(dialog,'核对生成').click();await closingPreview.arrived;
    let cancelled=0;page.once('dialog',async d=>{cancelled++;await d.dismiss();});
    await page.keyboard.press('Escape');assert.equal(cancelled,1);assert.ok(await dialog.isVisible());
    page.once('dialog',d=>d.accept());await btn(dialog,'关闭').click();await dialog.waitFor({state:'hidden'});
    await page.locator('#bind-source').click();await btn(dialog,'生成首帧').click();
    await dialog.getByLabel('首帧图像描述').waitFor();
    assert.equal(await dialog.getByLabel('首帧图像描述').inputValue(),'保存的视频提示词');
  }finally{closingPreview.release();await closingPreview.done;}
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  assert.equal(submits,0);assert.equal(putCount,1);assert.equal(await btn(dialog,'确认生成一次').count(),0);
  const previewsBefore=previews;
  await dialog.getByLabel('首帧图像描述').fill('首帧独立描述');
  await dialog.getByText('参考图（可选）',{exact:true}).click();
  await btn(dialog,'reference.jpg').click();
  await btn(dialog,'核对生成').click();await btn(dialog,'确认生成一次').waitFor();
  // The exact reference used by the frozen confirmation is visually identifiable.
  const confirmedReference=dialog.locator('.first-frame-confirm-refs img');
  assert.equal(await confirmedReference.count(),1);
  await confirmedReference.evaluate(img=>img.decode());
  const pin=new URL(await confirmedReference.getAttribute('src'),origin);
  assert.equal(pin.pathname,new URL(reference.url,origin).pathname);
  assert.equal(pin.searchParams.get('sha256'),createHash('sha256').update(jpg).digest('hex'));
  const pinned=await fetch(pin);assert.equal(pinned.status,200);assert.deepEqual(Buffer.from(await pinned.arrayBuffer()),jpg);
  // The confirmation must not silently show replacement bytes under an identical file name.
  const refFile=join(dir,'assets/reference.jpg');
  await writeFile(refFile,Buffer.concat([jpg,Buffer.from('changed')]));
  try{
    assert.equal((await fetch(pin)).status,409);
    assert.deepEqual(Buffer.from(await (await fetch(origin+reference.url)).arrayBuffer()),Buffer.concat([jpg,Buffer.from('changed')]));
  }finally{await writeFile(refFile,jpg);}
  assert.equal((await fetch(pin)).status,200);
  assert.equal(await dialog.locator('.first-frame-confirm-refs').getByText('reference.jpg',{exact:true}).count(),1);
  await capture('confirm-393');
  for(const [width,height] of [[320,640],[852,393],[1440,900]]){
    await page.setViewportSize({width,height});
    await btn(dialog,'确认生成一次').scrollIntoViewIfNeeded();
    assert.ok(await btn(dialog,'确认生成一次').evaluate(button=>{
      const r=button.getBoundingClientRect();
      return r.width>=44&&r.height>=44&&button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }),'pinned confirmation action remains reachable at '+width);
    assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    await capture('confirm-'+width);
  }
  await page.setViewportSize({width:393,height:852});
  assert.equal(submits,0);assert.equal(previews,previewsBefore+1);assert.equal((await json(draft)).draft.shots[0].prompt,'保存的视频提示词');
  await btn(dialog,'返回修改').click();
  // Escape and closing the local-material view must protect the unsent
  // request, without saving or sending it. Choosing to discard resets it.
  let confirmations=0;
  page.once('dialog',async d=>{confirmations++;await d.dismiss();});
  await page.keyboard.press('Escape');
  assert.equal(await dialog.isVisible(),true);
  assert.equal(confirmations,1);
  assert.equal(await dialog.getByLabel('首帧图像描述').inputValue(),'首帧独立描述');
  assert.equal(await btn(dialog,'reference.jpg').getAttribute('aria-pressed'),'true');
  await btn(dialog,'选择素材').click();
  page.once('dialog',async d=>{confirmations++;await d.accept();});
  await btn(dialog,'关闭').click();await dialog.waitFor({state:'hidden'});
  assert.equal(confirmations,2);
  assert.equal(submits,0);assert.equal(putCount,1);
  await page.locator('#bind-source').click();await btn(dialog,'生成首帧').click();
  await dialog.getByLabel('首帧图像描述').waitFor();
  assert.equal(await dialog.getByLabel('首帧图像描述').inputValue(),'保存的视频提示词');
  await dialog.getByText('参考图（可选）',{exact:true}).click();
  assert.equal(await btn(dialog,'reference.jpg').getAttribute('aria-pressed'),'false');
  await dialog.getByLabel('首帧图像描述').fill('修改后必须重新核对');
  assert.equal(await btn(dialog,'确认生成一次').count(),0);
  await btn(dialog,'核对生成').click();
  // Once the operator explicitly commits a generation, keep the context
  // locked until that side effect's response is received.
  const delayedSubmit=holdResponse('submit');
  try{
    await btn(dialog,'确认生成一次').click();await delayedSubmit.arrived;
    assert.ok(await btn(dialog,'关闭').isDisabled());
    assert.ok(await btn(dialog,'关闭').evaluate(b=>Number(getComputedStyle(b).opacity)<1&&getComputedStyle(b).cursor==='not-allowed'));
    await capture('submit-close-disabled-393');
    assert.ok(await btn(dialog,'选择素材').isDisabled());
    await page.keyboard.press('Escape');assert.ok(await dialog.isVisible());
    assert.equal(submits,1);assert.equal(putCount,1);
  }finally{delayedSubmit.release();await delayedSubmit.done;}
  await dialog.getByText('生成/下载中',{exact:true}).waitFor();assert.equal(submits,1);assert.equal(putCount,1);
  await capture('submitted-393');await btn(dialog,'关闭').click();await dialog.waitFor({state:'hidden'});
  await page.locator('#bind-source').click();await btn(dialog,'生成首帧').click();await dialog.getByText('生成/下载中',{exact:true}).waitFor();
  assert.equal(await btn(dialog,'确认生成一次').count(),0);
  record={...record,state:'complete',collect:true};await btn(dialog,'刷新原任务').click();await btn(dialog,'收录图片').click();
  const image=dialog.locator('.first-frame-result img');await image.waitFor();await image.evaluate(e=>e.decode());
  await capture('collected-393');
  // Generated candidates are still visible in the project asset index but may
  // never enter the draft through the ordinary source selector.
  await btn(dialog,'选择素材').click();
  assert.equal(await btn(dialog,'collected.jpg').count(),0);
  await btn(dialog,'生成首帧').click();await image.waitFor();
  assert.equal((await json(draft)).draft.shots[0].source,null);assert.equal(putCount,1);
  await page.setViewportSize({width:320,height:640});await capture('collected-320');
  // A saved version can change after the preview is displayed; recheck the
  // original record on the use click, and never bring a stale image into draft.
  record.revision=0;await btn(dialog,'用作首帧').click();
  await btn(dialog,'历史候选 · 不可绑定').waitFor();assert.ok(await btn(dialog,'历史候选 · 不可绑定').isDisabled());
  assert.equal((await json(draft)).draft.shots[0].source,null);assert.equal(putCount,1);
  record.revision=1;await btn(dialog,'刷新原任务').click();await btn(dialog,'用作首帧').waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await btn(dialog,'用作首帧').click();await dialog.waitFor({state:'hidden'});
  await page.locator('#media img').waitFor();assert.equal(putCount,1);assert.equal((await json(draft)).draft.shots[0].source,null);
  await page.locator('#save').click();await page.waitForFunction(()=>document.body.textContent.includes('已落盘版本 2'));
  assert.equal((await json(draft)).draft.shots[0].source,'assets/collected.jpg');assert.equal((await json(draft)).draft.shots[0].prompt,'保存的视频提示词');assert.equal(putCount,2);
  await page.setViewportSize({width:852,height:393});await page.locator('#bind-source').click();
  assert.equal(await btn(dialog,'collected.jpg').count(),1); // retain previously adopted source
  await btn(dialog,'生成首帧').click();
  await dialog.getByText(/历史候选 · 原版本/).waitFor();assert.ok(await btn(dialog,'历史候选 · 不可绑定').isDisabled());await capture('history-landscape');assert.equal(submits,1);
  await btn(dialog,'再生成一张').click();assert.equal(await dialog.getByLabel('首帧图像描述').inputValue(),'保存的视频提示词');
  await dialog.getByLabel('首帧图像描述').fill('已有画面时另做首帧');
  await dialog.getByText('参考图（可选）',{exact:true}).click();await btn(dialog,'reference2.jpg').click();
  const pinRequest=url=>url.pathname.startsWith('/media/')&&url.searchParams.has('sha256');
  const pinnedImage=route=>route.fulfill({status:409,json:{error:'参考图已变化，请重新核对。'}});
  await page.route(pinRequest,pinnedImage);
  await btn(dialog,'核对生成').click();
  await dialog.getByText('图片已变化或不可用，请返回核对',{exact:true}).waitFor();
  assert.ok(await btn(dialog,'确认生成一次').isDisabled());
  assert.equal(submits,1);
  await page.unroute(pinRequest,pinnedImage);
  await btn(dialog,'返回修改').click();await btn(dialog,'核对生成').click();await btn(dialog,'确认生成一次').waitFor();
  await dialog.locator('.first-frame-confirm-refs img').evaluate(img=>img.decode());
  assert.ok(await btn(dialog,'确认生成一次').isEnabled());
  assert.equal((await json(draft)).draft.shots[0].source,'assets/collected.jpg');assert.equal(submits,1);
  attached=false;await btn(dialog,'刷新原任务').click();await btn(dialog,'再生成一张').waitFor();assert.equal(await btn(dialog,'确认生成一次').count(),0);await btn(dialog,'再生成一张').click();await dialog.getByText('未连接生成队列',{exact:true}).waitFor();
  assert.deepEqual(await readFile(join(dir,'project.json')),original);
});
