import {testFor} from './suite-profile.mjs';
const test=testFor('media'), ui=testFor('workbench');
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'relay-reviews-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const project='第01期-审片',dir=join(root,project,'制作');await mkdir(join(dir,'assets'),{recursive:true});
  for(const [name,color] of [['a','red'],['b','blue']]){
    execFileSync(process.env.FFMPEG??'ffmpeg',['-v','error','-f','lavfi','-i','color='+color+':s='+(name==='b'?'54x96':'96x54')+':r=24:d=2','-c:v','libx264','-pix_fmt','yuv420p',join(dir,'assets/'+name+'.mp4')]);
  }
  const shots=[{id:'s1',source:'assets/a.mp4',start:0,end:2},{id:'s2',source:'assets/a.mp4',start:2,end:4}];
  await writeFile(join(dir,'project.json'),JSON.stringify({shots}));
  await writeFile(join(dir,'draft.json'),JSON.stringify({shots}));
  await writeFile(join(dir,'production.json'),JSON.stringify({videos:[{id:'B',shot:'s1',source:'assets/b.mp4'},{id:'other',shot:'s2',source:'assets/b.mp4'},{id:'bad',shot:'s1',source:'assets/link.mp4'}]}));
  await symlink(join(dir,'assets/b.mp4'),join(dir,'assets/link.mp4'));
  const prior=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_WRITE='1';
  let app;try{app=createWorkbench({projectsRoot:root,port:0});}
  finally{if(prior===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=prior;}
  await app.start();t.after(()=>app.close());const origin='http://127.0.0.1:'+app.server.address().port;
  const base=origin+'/api/projects/'+encodeURIComponent(project);
  const get=async(path)=>await(await fetch(base+path)).json();
  const send=(path,method,body,headers={origin,'Content-Type':'application/json'})=>fetch(base+path,{method,headers,body:JSON.stringify(body)});
  const initial=await get('/storyboard-draft');
  const doc={projectId:project,shots:initial.storyboard.shots,warnings:[]};
  assert.equal((await send('/storyboard-draft','PUT',{baseRevision:0,sources:initial.sources,doc})).status,200);
  return {dir,project,origin,get,send,doc};
}
test('review CAS binds same-project real media, persists separately and remains valid when adopted',async t=>{
  const {dir,get,send,doc}=await fixture(t);
  const view=await get('/reviews'),b=view.shots[0].media.find(m=>m.candidateId==='B');
  assert.deepEqual(view.shots[0].media.map(m=>m.candidateId),[null,'B']);
  const body={baseRevision:1,head:view.head,shotId:'s1',candidateId:'B',stageDigest:b.stageDigest,status:'approved',note:'看过',time:1};
  for(const bad of [{...body,candidateId:'other'},{...body,stageDigest:'a'.repeat(64)},{...body,baseRevision:2}])assert.equal((await send('/reviews','POST',bad)).status,409);
  assert.equal((await send('/reviews','POST',body,{'Content-Type':'application/json'})).status,403);
  assert.equal((await send('/reviews','POST',{...body,status:'changes',note:'  '})).status,400);
  const before=await readFile(join(dir,'workbench-draft.json'));
  const replies=await Promise.all([send('/reviews','POST',body),send('/reviews','POST',body)]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[201,409]);
  assert.deepEqual(await readFile(join(dir,'workbench-draft.json')),before);
  let review=await get('/reviews');assert.equal(review.history.length,1);assert.equal(review.shots[0].effectiveReview,null);
  doc.shots[0].adoptedCandidate={id:'B',source:'assets/b.mp4'};
  assert.equal((await send('/storyboard-draft','PUT',{baseRevision:1,doc})).status,200);
  review=await get('/reviews');assert.equal(review.shots[0].effectiveReview.status,'approved');assert.equal(review.history[0].stale,false);
  doc.shots[0].prompt='新输入';assert.equal((await send('/storyboard-draft','PUT',{baseRevision:2,doc})).status,200);
  review=await get('/reviews');assert.equal(review.history[0].stale,true);assert.equal(review.shots[0].effectiveReview,null);
});
test('same-size byte replacement and source-window edits invalidate accepted review',async t=>{
  const {dir,get,send,doc}=await fixture(t);
  let view=await get('/reviews'),m=view.shots[0].media[0];
  const make=(view,m,version)=>({baseRevision:version,head:view.head,shotId:'s1',candidateId:null,stageDigest:m.stageDigest,status:'changes',note:'问题',time:0});
  assert.equal((await send('/reviews','POST',make(view,m,1))).status,201);
  const file=join(dir,'assets/a.mp4'),bytes=await readFile(file);bytes[bytes.length-1]^=1;await writeFile(file,bytes);
  view=await get('/reviews');assert.equal(view.history[0].stale,true);
  m=view.shots[0].media[0];assert.ok(m);assert.equal((await send('/reviews','POST',make(view,m,1))).status,201);
  doc.timeline={clips:{s1:[{in:0,out:1}]}};
  assert.equal((await send('/storyboard-draft','PUT',{baseRevision:1,doc})).status,200);
  view=await get('/reviews');assert.ok(view.history.every(r=>r.stale));
});
ui('mobile Chromium compares real clips at one time and records review without adoption',async t=>{
  const {origin,project,get,send,doc}=await fixture(t);
  const browser=await chromium.launch(process.env.STUDIO_CHROMIUM?{executablePath:process.env.STUDIO_CHROMIUM}:{});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.goto(origin+'/index.html');
  // workspace-entry imports app.js asynchronously; loadProjects then loads and renders assets.
  // Do not replace the page while these actual bootstrap operations are still using its DOM.
  await page.locator('html[data-workspace-ready=true]').waitFor({state:'attached'});
  await page.locator('#project-list button[data-id]').waitFor({state:'attached'});
  await page.locator('#stage .card').first().waitFor({state:'attached'});
  await page.evaluate(async(project)=>{
    const {createShotReview}=await import('/storyboard-review.mjs');
    const css=document.createElement('link');css.rel='stylesheet';css.href='/storyboard-review.css';document.head.append(css);
    const host=document.createElement('section');host.id='qa-review';document.body.replaceChildren(host);
    const context={shotId:'s1',revision:1,canWrite:true};
    const api=async(url,opts)=>{const r=await fetch(url,opts),b=await r.json();if(!r.ok)throw Error(b.error);return b;};
    window.reviewChanged=0;
    window.qaReview=createShotReview(host,{projectId:project,api,getContext:()=>context,onChanged:()=>{window.reviewChanged++;}});
    window.qaReview.update(context);
  },project);
  await page.locator('#qa-review summary').first().click();
  await page.getByLabel('A 候选',{exact:true}).waitFor();
  const a=page.locator('[data-side=A] video'),b=page.locator('[data-side=B] video');
  await a.evaluate(v=>v.readyState?null:new Promise(r=>v.addEventListener('loadedmetadata',r,{once:true})));
  const slider=page.getByLabel('共同播放时间');
  await slider.evaluate(n=>{n.value='.8';n.dispatchEvent(new Event('input'));});
  await page.getByLabel('查看候选 B').click();
  assert.equal(await a.isVisible(),false);assert.equal(await b.isVisible(),true);
  await b.evaluate(v=>v.readyState?null:new Promise(r=>v.addEventListener('loadedmetadata',r,{once:true})));
  assert.ok(Math.abs(await b.evaluate(v=>v.currentTime)-.8)<.05);
  assert.match(await page.locator('.sb-review__target').textContent(),/^B ·/);assert.equal(await page.locator('select[aria-label=审片对象]').count(),0);
  assert.equal(await page.locator('.sb-review__pair').getAttribute('data-review-side'),'B');
  // Only the visible side plays on phone; A/B is intentionally muted. One click
  // is one diagnostic attempt (desktop can start two elements in the same run).
  await page.getByRole('button',{name:'播放',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-side=B] video').currentTime > .85);
  await page.getByRole('button',{name:'暂停',exact:true}).click();
  const report = await page.evaluate(async ()=>(await import('/playback-diagnostics.mjs')).snapshot());
  assert.equal(report.events.filter(e=>e.type==='intent.play'&&e.surface==='review').length,1);
  assert.ok(report.events.some(e=>e.type==='media.playing'&&e.role==='muted-review-b'&&e.muted));
  assert.ok(!report.events.some(e=>e.type==='media.playing'&&e.role==='muted-review-a'));
  await slider.evaluate(n=>{n.value='.8';n.dispatchEvent(new Event('input'));});

  await page.evaluate(()=>window.scrollTo(0,0));
  const monitor=await b.boundingBox(),controls=await page.locator('.sb-review__controls').boundingBox();
  assert.ok(monitor.height<=844*.42+1,JSON.stringify(monitor));
  assert.ok(controls.y>=0&&controls.y+controls.height<=844,JSON.stringify(controls));
  const mediaFit=await b.evaluate(v=>({fit:getComputedStyle(v).objectFit,width:v.videoWidth,height:v.videoHeight,layout:document.documentElement.scrollWidth,viewport:innerWidth}));
  assert.equal(mediaFit.fit,'contain');assert.ok(mediaFit.height/mediaFit.width>1.7);
  assert.equal(mediaFit.layout,mediaFit.viewport);
  if(process.env.STUDIO_REVIEW_SCREENSHOT)await page.screenshot({path:process.env.STUDIO_REVIEW_SCREENSHOT});
  await page.setViewportSize({width:320,height:640});
  await page.evaluate(()=>window.scrollTo(0,0));
  const compactMonitor=await b.boundingBox(),compactTransport=await page.locator('.sb-review__controls').boundingBox();
  const compactPanel=await page.locator('.sb-review').boundingBox();
  assert.ok((await page.locator('.sb-review>summary').boundingBox()).height>=44);
  assert.ok(compactMonitor.height>=200&&compactMonitor.height<=201,JSON.stringify(compactMonitor));
  assert.ok(compactTransport.y+compactTransport.height-compactPanel.y<=427,JSON.stringify({compactTransport,compactPanel}));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  if(process.env.STUDIO_REVIEW_SCREENSHOT)await page.screenshot({path:process.env.STUDIO_REVIEW_SCREENSHOT.replace(/\.png$/,'-compact.png')});
  await page.setViewportSize({width:390,height:844});


  await page.setViewportSize({width:852,height:393});
  assert.ok(await b.isVisible());assert.equal(await a.isVisible(),false);
  assert.match(await page.locator('.sb-review__target').textContent(),/^B ·/);
  assert.ok(Math.abs(await b.evaluate(v=>v.currentTime)-.8)<.05);
  const landscapeControls=await page.locator('.sb-review__controls').boundingBox();
  const landscapeForm=await page.locator('.sb-review__form').boundingBox();
  assert.ok(landscapeControls.x+landscapeControls.width<=landscapeForm.x);
  const landscapePlay=await page.getByRole('button',{name:'播放',exact:true}).boundingBox();
  assert.ok(landscapePlay.width>=44&&landscapePlay.height>=44);
  await page.setViewportSize({width:1440,height:844});
  assert.equal(await a.isVisible(),true);assert.equal(await b.isVisible(),true);
  await page.locator('select[aria-label=审片对象]').waitFor();
  await page.locator('select[aria-label=审片对象]').selectOption('A');
  assert.equal(await page.locator('.sb-review__pair').getAttribute('data-review-side'),'A');
  await page.locator('select[aria-label=审片对象]').selectOption('B');
  await page.setViewportSize({width:390,height:844});
  await page.locator('.sb-review__target').waitFor();
  assert.equal(await b.isVisible(),true);assert.equal(await a.isVisible(),false);
  await page.getByRole('button',{name:'需修改',exact:true}).click();
  assert.match(await page.locator('.sb-review__message').innerText(),/请填写/);
  assert.equal((await get('/reviews')).history.length,0);
  assert.equal(await page.evaluate(()=>window.reviewChanged),0);
  await page.getByLabel('审片备注').fill('左边太暗');
  await page.getByLabel('记录当前时间点').check();
  await slider.evaluate(n=>{n.value='1.4';n.dispatchEvent(new Event('input'));});
  assert.match(await page.locator('.sb-review__form label').filter({hasText:'已记录'}).innerText(),/0.80/);
  await page.setViewportSize({width:852,height:393});
  assert.match(await page.locator('.sb-review__target').textContent(),/^B ·/);
  assert.match(await page.locator('.sb-review__form label').filter({hasText:'已记录'}).innerText(),/0.80/);
  await page.setViewportSize({width:390,height:844});
  if(process.env.STUDIO_REVIEW_SCREENSHOT)await page.screenshot({path:process.env.STUDIO_REVIEW_SCREENSHOT.replace(/\.png$/,'-review.png'),fullPage:true});
  let releaseRequest;
  const delayed=new Promise(r=>{releaseRequest=r;});
  let arrive;
  const requested=new Promise(r=>{arrive=r;});
  await page.route('**/reviews',async route=>{
    if(route.request().method()==='POST'){arrive();await delayed;}
    await route.continue();
  });
  await page.getByRole('button',{name:'需修改',exact:true}).click();
  await requested;
  try{
    assert.equal(await page.getByLabel('查看候选 A').isDisabled(),true);
    assert.equal(await page.locator('select[aria-label=审片对象]').count(),0);
    assert.equal(await page.getByLabel('B 候选',{exact:true}).isDisabled(),true);
  }finally{releaseRequest();}

  await page.locator('.sb-review__history summary').waitFor();
  await page.locator('.sb-review__history summary').click();
  assert.match(await page.locator('.sb-review__entry').innerText(),/左边太暗/);
  const record=(await get('/reviews')).history[0];
  assert.equal(record.candidateId,'B');assert.equal(record.time,.8);
  await page.waitForFunction(()=>window.reviewChanged===1);
  assert.equal((await get('/storyboard-draft')).draft.shots[0].adoptedCandidate,undefined);
  // Another tab saved a different shot input while this panel was open.
  doc.shots[0].prompt='另一个页面更改';
  assert.equal((await send('/storyboard-draft','PUT',{baseRevision:1,doc})).status,200);
  await page.getByLabel('审片备注').fill('旧页面尚有备注');
  await page.getByRole('button',{name:'通过',exact:true}).click();
  await page.locator('.sb-review__message').filter({hasText:'草稿版本或来源已改变'}).waitFor();
  assert.equal(await page.getByLabel('审片备注').inputValue(),'旧页面尚有备注');
  assert.equal((await get('/reviews')).history.length,1);
  assert.equal(await page.evaluate(()=>window.reviewChanged),1);
  await page.evaluate(()=>window.qaReview.update({shotId:'s2',revision:2,canWrite:true}));
  assert.equal(await page.locator('#qa-review details.sb-review').evaluate(n=>n.open),false);
  assert.equal(await page.locator('#qa-review video').count(),0);
  const landscapePage=await browser.newPage({viewport:{width:852,height:393},hasTouch:true});
  await landscapePage.goto(origin+'/storyboard.html?project='+encodeURIComponent(project));
  await landscapePage.locator('#shot-list button[data-id="s1"]').tap();
  assert.equal(await landscapePage.locator('.sb-list').isVisible(),false);
  await landscapePage.locator('#shot-review summary').first().tap();
  await landscapePage.getByRole('button',{name:'查看候选 B'}).tap();
  assert.equal(await landscapePage.locator('.sb-monitor').isVisible(),false);
  assert.equal(await landscapePage.locator('#shot-review [data-side=A] video').isVisible(),false);
  assert.equal(await landscapePage.locator('#shot-review [data-side=B] video').isVisible(),true);
  assert.match(await landscapePage.locator('.sb-review__target').textContent(),/^B ·/);
  await landscapePage.locator('#back-to-list').tap();
  assert.equal(await landscapePage.locator('.sb-list').isVisible(),true);
  assert.equal(await landscapePage.locator('#shot-list button[data-id="s1"]').getAttribute('aria-current'),'true');
  await landscapePage.locator('#shot-list button[data-id="s1"]').tap();
  assert.equal(await landscapePage.locator('#shot-review details.sb-review').evaluate(n=>n.open),false);
  assert.equal(await landscapePage.locator('.sb-monitor').isVisible(),true);


});
