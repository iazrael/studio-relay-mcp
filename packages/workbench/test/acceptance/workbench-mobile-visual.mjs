// Mobile-first visual gate. Runs only an isolated localhost workbench and
// local ffmpeg; no paid Provider, real project, user Chrome profile or network.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { chromium } from 'playwright';
import {createWorkbench} from '../workbench-fixture.mjs';
import { inputMedia, fileSha } from './phase2-fixture.mjs';

const root=mkdtempSync(join(tmpdir(),'workbench-ui-matrix-'));
const evidence=mkdtempSync(join(process.env.WORKBENCH_EVIDENCE_ROOT||tmpdir(),'workbench-visual-report-'));
const projects=join(root,'projects');mkdirSync(projects);
const inputs=inputMedia(join(root,'inputs'));
const widths=[320,375,393,430,1440];
const report={outcome:'FAIL',checks:[],screenshots:[],blockedRequests:[],limitations:[
 'Touch viewport is Chromium, not physical iPhone or Safari. Device safe-area override is reported separately when supported.',
 'Auto-preflight rejection is injected in the browser to isolate the UI contract; completed/cancelled history comes from actual local renders.',
]};
let wb,browser,page,base,id,api,rev,successId,cancelId;
function check(ok,priority,name,details={}){
 report.checks.push({ok:Boolean(ok),priority,name,details});
 if(!ok)console.log('FAIL '+priority+' '+name+' '+JSON.stringify(details));
}
const dimensions=width=>({width,height:width===320?640:width===1440?1000:852});
async function saveImage(name,width){const file=name+'-'+width+'.png';await page.screenshot({path:join(evidence,file),animations:'disabled'});report.screenshots.push(file);}
async function call(path,body,method='POST'){
 const res=await page.request.fetch(base+path,{method,headers:{origin:base},data:body,timeout:90_000});
 return {status:res.status(),body:await res.json()};
}
async function ui(path,action,method='POST'){
 const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()===method),action()]);
 const body=await response.json();assert.ok(response.ok(),JSON.stringify(body));return body;
}
async function newPage(width=393){
 const context=await browser.newContext({viewport:dimensions(width),isMobile:width!==1440,hasTouch:width!==1440,serviceWorkers:'block'});
 await context.route('**/*',route=>{
  if(new URL(route.request().url()).origin===base)return route.continue();
  report.blockedRequests.push(route.request().url());return route.abort();
 });
 page=await context.newPage();page.setDefaultTimeout(12_000);
}
async function terminal(job){
 for(let i=0;i<200;i++){
  const response=await call(api+'/renders/'+job,undefined,'GET');assert.equal(response.status,200);
  if(['completed','cancelled','failed','interrupted'].includes(response.body.status))return response.body;
  await wait(350);
 }
 throw Error('Render fixture did not reach terminal state');
}
async function titleControls(state,width,selectors){
 const measurements=await page.evaluate(({selectors,state})=>{
  const visible=e=>e&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
  const dialog=document.querySelector('dialog[open]');
  const controls=[];
  for(const selector of selectors){
   for(const e of document.querySelectorAll(selector)){
    if(!visible(e)||dialog&&!dialog.contains(e))continue;
    const b=e.getBoundingClientRect();
    const label=e.getAttribute('aria-label')||e.innerText?.trim()||e.getAttribute('title')||e.getAttribute('alt')||'';
    let lines=0;const tops=new Set();const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);
    while(walker.nextNode()){
      const n=walker.currentNode;if(!n.textContent.trim())continue;
      const r=document.createRange();r.selectNodeContents(n);
      for(const box of r.getClientRects()){
       if(box.width>0&&box.height>0)tops.add(Math.round(box.top/4)*4);
      }
    }
    lines=tops.size;
    controls.push({selector,label,tag:e.tagName,id:e.id,classes:String(e.className),rect:[b.left,b.top,b.width,b.height],
      clip:e.scrollWidth>e.clientWidth+2,lines});
   }
  }
  const pageWidth=document.documentElement.clientWidth;
  const bar=document.querySelector('.timeline-bar');
  const rowPositions=bar&&visible(bar)?[...bar.children].filter(visible).map(e=>({name:e.className||e.tagName,y:Math.round(e.getBoundingClientRect().y),h:Math.round(e.getBoundingClientRect().height)})):[];
  const clockEl=document.querySelector('.timeline-clock');
  let clock=null;
  if(visible(clockEl)){
   const b=clockEl.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(clockEl);
   const boxes=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0);
   clock={text:clockEl.textContent,bounds:[b.left,b.right,b.top,b.bottom],clientWidth:clockEl.clientWidth,scrollWidth:clockEl.scrollWidth,allTextInside:boxes.every(r=>r.left>=b.left-1&&r.right<=b.right+1&&r.top>=b.top-1&&r.bottom<=b.bottom+1)};
  }
  const bottom=document.querySelector('dialog[open]')??document.querySelector('.timeline:not([hidden])');
  const limit=bottom?.getBoundingClientRect();
  return {state,viewport:[innerWidth,innerHeight],pageWidth,scrollWidth:document.documentElement.scrollWidth,
   controls,rowPositions,clock,visibleBottom:limit?.bottom??null};
 },{selectors,state});
 writeFileSync(join(evidence,state+'-'+width+'.json'),JSON.stringify(measurements,null,2));
 check(measurements.scrollWidth<=measurements.pageWidth+1,'P1',state+'/'+width+' no document horizontal overflow',measurements);
 const missing=measurements.controls.filter(c=>!c.label);
 check(missing.length===0,'P1',state+'/'+width+' visible controls have names',{missing});
 if(width!==1440){
  if(state==='timeline'){
   check(measurements.clock?.allTextInside&&measurements.clock.scrollWidth<=measurements.clock.clientWidth+1,'P2',state+'/'+width+' full current/total timecode visible without overlap',measurements.clock);
   const rows=measurements.rowPositions.map(b=>b.y+b.h/2).sort((a,b)=>a-b)
      .reduce((a,y)=>{if(!a.length||Math.abs(y-a.at(-1))>12)a.push(y);return a;},[]);
   check(rows.length<=2,'P2',state+'/'+width+' intentional two-row toolbar rather than opportunistic wrapping',{rows,positions:measurements.rowPositions});
  }
  const small=measurements.controls.filter(c=>c.rect[2]<43.5||c.rect[3]<43.5);
  check(small.length===0,'P2',state+'/'+width+' primary touch targets ≥44px',{small});
  const wrapped=measurements.controls.filter(c=>c.lines>1||c.clip);
  check(wrapped.length===0,'P2',state+'/'+width+' primary controls do not clip/wrap unpredictably',{wrapped});
 }
 await saveImage(state,width);
 return measurements;
}
async function matrix(state,selectors){
 const initial=page.viewportSize();
 for(const width of widths){await page.setViewportSize(dimensions(width));await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await titleControls(state,width,selectors);}
 await page.setViewportSize(initial);
}
const timelineOpen=()=>page.locator('.timeline-clock').isVisible();
const formal=()=>page.getByRole('button',{name:'导出成片',exact:true});
async function openOutput(){
 const entry=formal();
 if(await entry.isVisible())await entry.click();
 else{
  check(false,'P1','one explicit formal entry named 导出成片');
  const old=page.getByRole('button',{name:'成片规格与历史',exact:true});assert.equal(await old.isVisible(),true,'No output entry even for baseline evidence');
  await old.click();
 }
 await page.locator('#timeline-render-jobs[open]').waitFor();
}
async function closeOutput(){
 await page.locator('#timeline-render-jobs').getByRole('button',{name:'关闭',exact:true}).click();
}
async function makeProject(){
 await page.goto(base+'/');assert.deepEqual(readdirSync(projects),[]);
 await matrix('home-empty',['#create-project']);
 await page.locator('#create-project').click();await page.locator('#project-number').fill('93');await page.locator('#project-name').fill('手机视觉验收');
 id=(await ui('/api/projects',()=>page.getByRole('button',{name:'创建项目',exact:true}).click())).id;api='/api/projects/'+encodeURIComponent(id);
 const choose=page.waitForEvent('filechooser');await page.locator('#import-assets').click();await (await choose).setFiles([inputs.red,inputs.blue,inputs.green]);
 for(const path of [inputs.red,inputs.blue,inputs.green])await page.locator('.card').filter({hasText:basename(path)}).waitFor();
 await matrix('library',['#storyboard-link','#project-edit','#import-assets','#asset-tabs button']);
 await page.locator('#storyboard-link').click();
 await page.locator('#add-shot').waitFor({state:'visible'});
 for(const path of [inputs.red,inputs.blue,inputs.green]){
  // On mobile a successful add navigates to the detail; return to the list.
  await page.locator('#add-shot:visible,#back-to-list:visible').first().waitFor();
  if(!await page.locator('#add-shot').isVisible())await page.locator('#back-to-list').click();
  await page.locator('#add-shot').click();const select=page.locator('#shot-source');
  const v=await select.locator('option').evaluateAll((nodes,name)=>nodes.find(e=>e.text.includes(name))?.value,basename(path));assert.ok(v);
  await select.selectOption(v);await page.locator('#shot-duration').fill('4');await page.locator('#confirm-add-shot').click();
 }
 const saved=await ui(api+'/storyboard-draft',()=>page.locator('#save').click(),'PUT');
 rev=saved.version;assert.equal(saved.draft.shots.length,3);assert.deepEqual(saved.draft.shots.map(s=>s.duration),[4,4,4]);
 for(const path of [inputs.red,inputs.blue,inputs.green])assert.equal(fileSha(path),fileSha(join(projects,id,'制作','assets',basename(path))));
 await matrix('shot-editor',['#timeline-open','#save','#toggle-lock','#prev-shot','#next-shot','#back-to-list']);
 if(!await timelineOpen())await page.locator('#timeline-open').click();
 const max=await page.getByRole('slider',{name:'播放头'}).getAttribute('aria-valuemax').catch(()=>null);
 const mode=await page.getByRole('button',{name:'草稿预排',exact:true}).getAttribute('aria-pressed').catch(()=>null);
 check(max==='12'&&mode==='true','P1','new authored three shots open as visible 12s draft',{max,mode});
 if(mode!=='true')await page.getByRole('button',{name:'草稿预排',exact:true}).click(); // retain red evidence, continue baseline walk
 assert.equal(await page.getByRole('slider',{name:'播放头'}).getAttribute('aria-valuemax'),'12');
 await matrix('timeline',['#timeline-open','.timeline-play','.timeline-close','.timeline-modes button','.timeline-mute button','.timeline-zoom button','.timeline-render-open','.timeline-export-action .timeline-export-button','#prev-shot','#next-shot']);
 check(await formal().count()===1&&await formal().isVisible(),'P1','exactly one visible formal render entry');
 check(await page.getByRole('button',{name:'导出已保存草稿',exact:true}).count()===0,'P2','legacy duplicate export action absent');
 check(!await page.locator('.timeline-note--alert').isVisible(),'P2','ordinary draft timeline has no warning-colored placeholder');
 if(await formal().isVisible()){
  await formal().focus();await page.keyboard.press('Enter');
  const dialog=page.locator('#timeline-render-jobs[open]');await dialog.waitFor();
  const named=await dialog.getAttribute('aria-label')||await dialog.getAttribute('aria-labelledby');
  check(Boolean(named),'P2','formal dialog has an accessible name');
  await page.keyboard.press('Escape');await page.locator('#timeline-render-jobs').waitFor({state:'detached'});
  const focused=await formal().evaluate(e=>document.activeElement===e);
  check(focused,'P2','keyboard Escape returns focus to formal export entry');
  // Reflow while the modal owns focus. Native close would target the original,
  // now disconnected button instead of the current mobile navigation action.
  const initial=page.viewportSize();
  await formal().focus();await page.keyboard.press('Enter');await dialog.waitFor();
  const previous=await formal().elementHandle();
  await page.setViewportSize(dimensions(1440));
  await page.waitForFunction(el=>!el.isConnected,previous);await previous.dispose();
  await page.setViewportSize(initial);
  await page.keyboard.press('Escape');await page.locator('#timeline-render-jobs').waitFor({state:'detached'});
  check(await formal().evaluate(e=>document.activeElement===e),'P2','keyboard Escape restores focus after timeline reflow');
 }
}
async function rejectPreflight(){
 let preflights=0,starts=0;
 await page.route('**/renders/preflight',route=>{
   preflights++;return route.fulfill({status:422,json:{error:'验收模拟：已采用素材丢失，请先核对'}});
 });
 await page.route('**/renders',route=>{
   if(route.request().method()==='POST'){starts++;return route.abort();}
   return route.continue();
 });
 await openOutput();
 const start=page.locator('#timeline-render-jobs').getByRole('button',{name:'开始本地导出',exact:true});
 const manual=page.locator('#timeline-render-jobs').getByRole('button',{name:'预检',exact:true});
 // Initial render history loading intentionally disables submit. Give that
 // asynchronous read a bounded settling window before testing the action.
 let enabled=false;
 for(let i=0;i<25;i++){if(await start.isEnabled()){enabled=true;break;}await wait(100);}
 check(enabled,'P1','formal export does not require a redundant manual preflight tap');
 if(enabled)await start.click();else if(await manual.isVisible())await manual.click();
 const dialog=page.locator('#timeline-render-jobs');
 await dialog.getByText(/验收模拟：已采用素材丢失/).waitFor();
 // Let the asynchronous preflight completion settle. A POST cannot follow
 // a failed response; a second explicit click must still fail safely.
 await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 check(preflights===1&&starts===0,'P0','failed preflight visible and no render POST',{preflights,starts});
 await matrix('preflight-failure',['#timeline-render-jobs button','#timeline-render-jobs select']);
 await closeOutput();await page.unroute('**/renders/preflight');await page.unroute('**/renders');
}
async function seedHistory(){
 const job=await call(api+'/renders',{baseRevision:rev,preset:'standard'});assert.equal(job.status,202);
 const ok=await terminal(job.body.id);assert.equal(ok.status,'completed',JSON.stringify(ok));successId=ok.id;
 const cancel=await call(api+'/renders',{baseRevision:rev,preset:'preview'});assert.equal(cancel.status,202);cancelId=cancel.body.id;
 const res=await call(api+'/renders/'+cancelId+'/cancel',{confirmed:true});assert.ok(res.status===200||res.status===202);
 assert.equal((await terminal(cancelId)).status,'cancelled');
 const before=await page.request.get(base+ok.result.mediaUrl);assert.equal(before.status(),200);
 await openOutput();
 const yes=page.locator('article[data-render-id="'+successId+'"]'),no=page.locator('article[data-render-id="'+cancelId+'"]');
 await yes.waitFor();await no.waitFor();
 const placement=await yes.evaluate((e,c)=>{const other=document.querySelector('article[data-render-id="'+c+'"]');return {successTop:e.getBoundingClientRect().top,cancelTop:other.getBoundingClientRect().top,latest:e.classList.contains('timeline-render-latest'),mediaCount:e.querySelectorAll('video,img').length};},cancelId);
 check(placement.successTop<placement.cancelTop,'P1','latest successful version displayed before newer cancelled attempt',placement);
 check(placement.latest&&placement.mediaCount>0,'P2','latest successful version has a visual cover or player',placement);
 const preview=yes.locator('video');
 if(await preview.count()){
   await preview.first().evaluate(v=>{v.preload='metadata';v.load();});
   await page.waitForFunction(sel=>{const v=document.querySelector(sel);return v&&v.videoWidth===1080&&Math.abs(v.duration-12)<.1;},'article[data-render-id="'+successId+'"] video');
   check(true,'P1','latest cover/player decodes actual 1080p result');
 }else check(false,'P2','latest successful version has inline real film preview');
 const link=yes.getByRole('link',{name:'打开成片',exact:true});
 check(await link.isVisible(),'P1','latest output has a clearly accessible play link');
 if(await link.isVisible()){
  const [opened]=await Promise.all([page.waitForEvent('popup'),link.click()]);
  try{await opened.waitForFunction(()=>[...document.querySelectorAll('video')].some(v=>v.videoWidth===1080&&v.duration>=11.99));}
  finally{await opened.close();}
 }
 check(await no.getByText(/取消/).count()>0,'P1','cancel history still present and distinguished');
 await matrix('output-history',['#timeline-render-jobs button','#timeline-render-jobs select','#timeline-render-jobs a']);
 await closeOutput();
}
async function checkSafeArea(){
 const html=await page.locator('meta[name=viewport]').getAttribute('content');
 check(html.includes('viewport-fit=cover'),'P2','mobile viewport opts into safe-area support');
 const source=['style.css','storyboard.css','timeline.css'].map(f=>readFileSync(fileURLToPath(new URL('../fixtures/legacy-web/'+f,import.meta.url)),'utf8')).join('\n');
 check(source.includes('safe-area-inset-bottom')&&source.includes('safe-area-inset-top'),'P2','layout explicitly accounts for safe-area insets');
 // Chromium often reports 0 insets in mobile emulation. Use supported CDP
 // emulation if available, do not mistake a zero-valued inset for iOS proof.
 const cdp=await page.context().newCDPSession(page);
 try{
  await cdp.send('Emulation.setSafeAreaInsetsOverride',{insets:{top:44,bottom:34,left:0,right:0}});
  report.safeAreaOverride='requested; check computed env values';
  const inset=await page.evaluate(()=>{const e=document.createElement('div');e.style.padding='env(safe-area-inset-top) 0 env(safe-area-inset-bottom)';document.body.append(e);const c=getComputedStyle(e),values=[parseFloat(c.paddingTop),parseFloat(c.paddingBottom)];e.remove();return values;});
  report.emulatedInsets=inset;
  if(inset[0]===44&&inset[1]===34){
   await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
   const position=await page.evaluate(()=>{
    const visible=e=>e&&e.getBoundingClientRect().height>0&&e.getBoundingClientRect().width>0&&getComputedStyle(e).visibility!=='hidden';
    const header=[...document.querySelectorAll('.topbar button,.topbar a')].filter(visible).map(e=>({name:e.id||e.innerText,top:e.getBoundingClientRect().top}));
    const footer=[...document.querySelectorAll('.sb-statusbar button,.sb-statusbar p')].filter(visible).map(e=>({name:e.id,bottom:e.getBoundingClientRect().bottom}));
    return {header,footer,height:innerHeight};
   });
   check(position.header.length>0&&position.header.every(e=>e.top>=43.5),'P1','nonzero top safe-area must not overlap header actions',position);
   check(position.footer.length>0&&position.footer.every(e=>e.bottom<=position.height-33.5),'P1','nonzero bottom safe-area must not cover status/actions',position);
   await titleControls('safe-area',393,['#timeline-open','#back-to-library','.timeline-play','.timeline-close','.timeline-render-open']);
  }
  else report.limitations.push('Chromium did not expose requested nonzero insets; safe-area check is static + zero-inset viewport only.');
 }catch{report.limitations.push('This Chromium does not expose the safe-area override CDP command.');}
 finally{await cdp.detach();}
}
try{
 console.log('Evidence: '+evidence);process.env.STUDIO_WORKBENCH_WRITE='1';
 wb=createWorkbench({projectsRoot:projects,port:0,host:'127.0.0.1'});await wb.start();base='http://127.0.0.1:'+wb.server.address().port;
 browser=await chromium.launch({headless:true,channel:process.env.WORKBENCH_CHROME_CHANNEL||(!existsSync(chromium.executablePath())?'chrome':undefined)});
 report.browser=browser.version();await newPage(393);
 await makeProject();await rejectPreflight();await seedHistory();await checkSafeArea();
 assert.deepEqual(report.blockedRequests,[]);
 report.outcome=report.checks.every(c=>c.ok)?'PASS':'FAIL';
 if(report.outcome==='FAIL')process.exitCode=1;
}catch(err){report.error=String(err.stack||err);console.error(report.error);process.exitCode=1;if(page&&!page.isClosed())await saveImage('unexpected-error',page.viewportSize().width).catch(()=>{});}
finally{
 await browser?.close();await wb?.close();writeFileSync(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n');
 rmSync(root,{recursive:true,force:true});console.log(report.outcome+' '+evidence);
}
