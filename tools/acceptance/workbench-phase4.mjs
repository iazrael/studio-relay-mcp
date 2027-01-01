// New authoring journey: start empty, use real local UI for all positive writes.
// Only the paid Provider is a fake; no server accesses Google or a real account.
import {workbenchExecutor} from '@studio-relay/mcp/workbench-port';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
 renameSync, rmSync, statSync, writeFileSync, symlinkSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { chromium } from 'playwright';
import { Store } from '../../packages/mcp/src/store.mjs';
import { createWorkbench } from '../../packages/workbench/server/workbench.mjs';
import { inputMedia, sha, fileSha, filmMetrics, samples } from '../../packages/mcp/tools/acceptance/phase2-fixture.mjs';
import { issue as oldIssue, makeFixture, hashes } from '../../packages/mcp/tools/acceptance/workbench-fixture.mjs';

const scratch=realpathSync(mkdtempSync(join(tmpdir(),'studio-phase4-')));
const evidence=mkdtempSync(join(process.env.WORKBENCH_EVIDENCE_ROOT||tmpdir(),'studio-phase4-report-'));
const projects=join(scratch,'projects'),studio=join(scratch,'fake-executor');
for (const d of [projects,join(studio,'inputs'),join(studio,'outputs')])mkdirSync(d,{recursive:true});
const report={outcome:'FAIL',steps:[],screenshots:[],externalRequests:[],
  visualFindings:[],limitations:['Provider uses a mock queue and locally generated test video. No live account or paid generation.',
    'Touch Chromium viewport is not iOS hardware; review conclusions are human inputs, not claims of semantic video quality.']};
const media=inputMedia(join(scratch,'input-media'));
const rows=new Map(),submissions=[];let submitCalls=0;
const taskStore=new Store(studio);
const persistRow=row=>taskStore.db.prepare('INSERT OR REPLACE INTO jobs(id,kind,args,plan,state,result,created) VALUES (?,?,?,?,?,?,?)').run(row.id,row.kind,row.args,'{}',row.state,row.result,new Date().toISOString());
const fakeQueue={
  config:{flow_video:{calibrated:true,ui:'google-flow',projectUrl:'https://flow.google.com/project/fixture'}},
  studio:{root:studio},db:{get:id=>rows.get(id)},paused:new Map(),
  submit(kind,args){
    submitCalls++;
    assert.equal(kind,'flow_video');assert.ok(!rows.has(args.request_id),'fake queue was called twice for the same request');
    submissions.push(structuredClone(args));const row={id:args.request_id,kind,args:JSON.stringify(args),state:'submitted',result:'{}'};rows.set(args.request_id,row);persistRow(row);
  },
};
let server,browser,page,origin,id,projectDir,revision,apiBase,generatedSource;
let shots=[],candidate,genPath,savedMovie,reviewInput,oldReview;const originals=new Map();
const message=(err)=>String(err.stack||err);
async function step(name,fn){console.log(name);await fn();report.steps.push(name);}
async function snap(name){await page.screenshot({path:join(evidence,name+'.png'),animations:'disabled'});report.screenshots.push(name+'.png');}
async function start(){
 process.env.STUDIO_WORKBENCH_WRITE='1';
 server=createWorkbench({projectsRoot:projects,dbPath:join(studio,'relay.sqlite'),host:'127.0.0.1',port:0,executor:workbenchExecutor(()=>fakeQueue)});
 await server.start();origin='http://127.0.0.1:'+server.server.address().port;apiBase=id?'/api/projects/'+encodeURIComponent(id):null;
}
async function newPage(mobile=false){
 const context=await browser.newContext({viewport:mobile?{width:393,height:852}:{width:1440,height:1000},
   isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
 await context.route('**/*',route=>{
  if(new URL(route.request().url()).origin===origin)return route.continue();
  report.externalRequests.push(route.request().url());return route.abort();
 });
 page=await context.newPage();page.setDefaultTimeout(15_000);
}
async function request(path,body,method='POST'){
 const res=await page.request.fetch(origin+path,{method,headers:{origin},data:body,timeout:90_000});
 return {status:res.status(),body:await res.json()};
}
async function get(path){return request(path,undefined,'GET');}
async function uiResponse(path,click,method='POST'){
 const [res]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()===method,
   {timeout:90_000}),click()]);
 const body=await res.json();assert.ok(res.ok(),JSON.stringify(body));
 return {body,request:res.request().postDataJSON(),status:res.status()};
}
const readDraft=async()=>{const got=await get(apiBase+'/storyboard-draft');assert.equal(got.status,200);return got.body;};
async function save(){
 const control=page.getByRole('button',{name:'保存草稿',exact:true});
 assert.equal(await control.count(),1);assert.equal(await control.getAttribute('id'),'save');assert.ok(await control.isVisible());
 const saved=await uiResponse(apiBase+'/storyboard-draft',()=>control.click(),'PUT');
 revision=saved.body.version;return saved.body.draft;
}
async function openEditor(){
 await page.goto(origin+'/');
 await page.getByRole('button',{name:id,exact:true}).click();
 await page.locator('#storyboard-link').click();
 await page.locator('#add-shot').waitFor();
}
async function openTimeline(){
 const toggle=page.locator('#timeline-open');await toggle.waitFor();
 if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
 await page.locator('.timeline-clock').waitFor();
 const draft=page.getByRole('button',{name:'草稿预排',exact:true});if(await draft.getAttribute('aria-pressed')!=='true')await draft.click();
}
async function waitRender(renderId){
 const endpoint=apiBase+'/renders/'+renderId;
 for(let i=0;i<240;i++){
   const job=await get(endpoint);assert.equal(job.status,200);
   if(['completed','failed','cancelled','interrupted'].includes(job.body.status))return job.body;
   await delay(500);
 }
 throw Error('render did not reach a terminal state');
}
async function served(result){
 const r=await page.request.get(origin+result.mediaUrl);assert.equal(r.status(),200);
 const bytes=await r.body();assert.equal(sha(bytes),result.sha256);return bytes;
}
async function collectOnce(path,requestId){
 const row=rows.get(requestId);assert.ok(row);
 const output=join(studio,'outputs',requestId+'.mp4');copyFileSync(media.generated,output);
 row.state='complete';row.result=JSON.stringify({path:output,sha256:'0'.repeat(64),bytes:statSync(output).size,
   clip_id:'clip-fixture',browserResult:{clip_id:'clip-fixture'}});
 // A false success receipt may never appear as a usable candidate.
 const invalid=await request(path,{action:'collect',confirmed:true,requestId});assert.ok(invalid.status>=400);
 assert.equal(submissions.length,1);assert.equal(submitCalls,1);
 row.result=JSON.stringify({...JSON.parse(row.result),sha256:fileSha(output)});persistRow(row);
 const got=await get(path);assert.equal(got.status,200);
 await page.getByRole('button',{name:'刷新任务',exact:true}).click();
 const collected=await uiResponse(path,()=>page.getByRole('button',{name:'收录为候选',exact:true}).click());
 assert.equal(collected.body.requestId,requestId);
 return collected.body.candidate;
}
async function stable(){await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));await delay(120);}
async function matrix(label,selector){
 const original=page.viewportSize();
 for(const width of [320,393,430,1440]){
  await page.setViewportSize({width,height:width===320?640:width===1440?1000:852});await stable();
  const r=await page.evaluate(selector=>{
   const controls=[...document.querySelectorAll(selector)].filter(el=>{let p=el.closest('details:not([open])');return !p||el===p.querySelector(':scope > summary');}).map(el=>{const b=el.getBoundingClientRect();const s=getComputedStyle(el);return {name:el.getAttribute('aria-label')||el.innerText||el.title,rect:[b.x,b.y,b.width,b.height],disabled:el.disabled??false,visible:s.visibility!=='hidden'&&s.display!=='none'&&b.width>0&&b.height>0};}).filter(e=>e.visible);
   const dialog=document.querySelector('dialog[open]'),b=dialog?.getBoundingClientRect();
   return {page:document.documentElement.scrollWidth,viewport:document.documentElement.clientWidth,controls,dialog:b?[b.left,b.top,b.right,b.bottom]:null};
  },selector);
  const issues=[];
  if(r.page>r.viewport+1){
   issues.push('page overflow');
   // Diagnostic only, on an already failing layout; preserve all acceptance gates.
   const overflow=await page.evaluate(()=>{
    const root=document.documentElement,limit=root.clientWidth,box=e=>{const b=e.getBoundingClientRect();return [b.left+scrollX,b.top+scrollY,b.right+scrollX,b.bottom+scrollY];};
    const describe=e=>{
     const s=getComputedStyle(e),b=box(e);
     return {tag:e.tagName,id:e.id,classes:e.className?.baseVal??e.className,box:b,scrollWidth:e.scrollWidth,offsetWidth:e.offsetWidth,clientWidth:e.clientWidth,position:s.position,display:s.display,overflow:s.overflowX,boxSizing:s.boxSizing,width:s.width,minWidth:s.minWidth,maxWidth:s.maxWidth,margin:[s.marginLeft,s.marginRight],padding:[s.paddingLeft,s.paddingRight],font:s.font,clip:s.clipPath,contain:s.contain,visibility:s.visibility};
    };
    const offenders=[...document.querySelectorAll('*')].filter(e=>{const [x,y,right,bottom]=box(e);if(right===x&&bottom===y)return false;return right>limit+1||x<-1||e.scrollWidth>e.clientWidth+1;}).map(e=>({...describe(e),ancestors:[...function*(p){while(p){yield p;p=p.parentElement;}}(e.parentElement)].map(describe).map(({tag,id,classes,box,position,overflow,clip,contain})=>({tag,id,classes,box,position,overflow,clip,contain}))}));
    return {viewport:{innerWidth,innerHeight,scrollX,scrollY,rootWidth:limit,rootScroll:root.scrollWidth,vv:visualViewport?{width:visualViewport.width,height:visualViewport.height,scale:visualViewport.scale,offsetLeft:visualViewport.offsetLeft,offsetTop:visualViewport.offsetTop}:null},root:describe(root),body:describe(document.body),children:[...document.body.children].map(describe),offenders};
   });
   console.error('LAYOUT_OVERFLOW '+label+' '+width+' '+JSON.stringify(overflow));
  }
  if(!r.controls.length)issues.push('no visible controls');
  if(r.controls.some(c=>!c.name))issues.push('unlabeled controls');
  if(width<1440&&r.controls.some(c=>c.rect[2]<43.5||c.rect[3]<43.5))issues.push('touch target <44px: '+JSON.stringify(r.controls.filter(c=>c.rect[2]<43.5||c.rect[3]<43.5)));
  if(r.dialog&&!(r.dialog[0]>=-1&&r.dialog[2]<=width+1&&r.dialog[1]>=-1&&r.dialog[3]<=page.viewportSize().height+1))issues.push('dialog outside viewport');
  if(issues.length)report.visualFindings.push({label,width,issues});
  writeFileSync(join(evidence,label+'-'+width+'.json'),JSON.stringify(r,null,2));await snap(label+'-'+width);
 }
 await page.setViewportSize(original);await stable();
}
function tree(dir,prefix=''){
 return Object.fromEntries(readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)).flatMap(e=>{
  const n=prefix+e.name,p=join(dir,e.name);return e.isDirectory()?[[n+'/',null],...Object.entries(tree(p,n+'/'))]:[[n,e.isFile()?fileSha(p):'nonregular']];
 }));
}
async function cleanRead(){
 const before=tree(projectDir),spent=submitCalls;const a=await get(apiBase+'/readiness'),b=await get(apiBase+'/reviews');assert.equal(a.status,200);assert.equal(b.status,200);
 assert.deepEqual(tree(projectDir),before,'GET must not create or mutate a project record');assert.equal(submitCalls,spent);return {readiness:a.body,reviews:b.body};
}
async function backToShots(){
 // The initial HTML contains a return button before the responsive stylesheet
 // or project snapshot is loaded. Wait for the rendered list (empty or filled)
 // before deciding which navigation action a user would actually see.
 await page.locator('#shot-list > li').first().waitFor({state:'attached'});
 const timeline=page.locator('#timeline');
 if(await timeline.isVisible()){
  await page.locator('.timeline-close').click();
  await timeline.waitFor({state:'hidden'});
 }
 const {compact,view}=await page.evaluate(()=>({compact:matchMedia('(max-width:767px),(max-height:500px) and (orientation:landscape)').matches,view:document.body.dataset.view}));
 if(compact){
  assert.ok(view==='list'||view==='detail','unexpected mobile workspace state: '+view);
  if(view==='detail'){
   await page.locator('#back-to-list').click();
   await page.waitForFunction(()=>document.body.dataset.view==='list');
  }
  assert.equal(await page.locator('.sb-detail').isVisible(),false,'mobile return must hide the detail');
 }
 await page.locator('.sb-list').waitFor({state:'visible'});
}
async function selectShot(shot){await backToShots();await page.locator('#shot-list button[data-id="'+shot+'"]').click();}
async function preparePlan(){
 await page.locator('#plan-shots').click();const d=page.locator('#planning-dialog');
 await d.getByText('粘贴多行剧本',{exact:true}).click();
 await d.locator('#planning-text').fill('4｜红色画面开始｜红色校准镜头\n4｜蓝色画面继续｜蓝色运动镜头\n4｜绿色画面收尾｜绿色校准镜头');
 await d.getByRole('button',{name:'读取到分镜',exact:true}).click();
 assert.equal(await d.locator('.planning-shot').count(),3);
 await matrix('script-input','#planning-dialog button, #planning-dialog summary');
 await d.getByRole('button',{name:'预览分镜',exact:true}).click();await stable();
 assert.match(await d.innerText(),/12\s*秒/);assert.match(await d.innerText(),/3\s*(?:个)?镜/);
 await matrix('script-preview','#planning-dialog button');
 await d.getByRole('button',{name:'加入草稿',exact:true}).click();await d.waitFor({state:'hidden'});
 assert.equal(await page.locator('#shot-list button[data-id]').count(),3);
}
async function bind(shot,name,viaPlan=false){
 if(viaPlan){await backToShots();await page.getByRole('button',{name:'准备画面',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#detail-title')?.textContent.trim()==='镜头 1');}
 else {await selectShot(shot);await page.locator('#bind-source').click();}
 const d=page.locator('#bind-source-dialog');await d.getByRole('button',{name,exact:true}).click();
 await matrix('binding-'+name.replace(/[^a-zA-Z0-9]+/g,'-'),'#bind-source-dialog button,#bind-source-dialog summary');
 await d.getByRole('button',{name:'应用画面',exact:true}).click();await d.waitFor({state:'hidden'});
}
function verifyCuts(file,seconds,preset='standard'){
 const m=filmMetrics(file,seconds,preset);assert.deepEqual(m.size,m.expected.size);assert.equal(m.frames,seconds*m.expected.fps);assert.ok(m.continuous&&m.audio);assert.ok(Math.abs(m.seconds-seconds)<.01);
 const fps=m.expected.fps,colors=samples(file,[fps,4*fps-1,4*fps,8*fps-1,8*fps,10*fps],m.size[0],m.size[1]);
 const kind=([r,g,b])=>r>120&&g>120&&b<80?'yellow':r>g*2&&r>b*2?'red':g>r*1.7&&g>b*1.5?'green':'other';
 assert.deepEqual(colors.map(kind),['red','red','yellow','yellow','green','green']);return {m,colors};
}
async function waitGenStatus(){
 const p=page.locator('#shot-generation');if(!await p.evaluate(d=>d.open))await p.locator('summary').click();
 return p;
}
async function generation(){
 const panel=await waitGenStatus();
 for(const name of ['模型','画幅','首帧（必选）','尾帧（可选）']){
  const field=panel.getByLabel(name,{exact:true});await field.scrollIntoViewIfNeeded();
  assert.ok(await field.evaluate(el=>{
   const r=el.getBoundingClientRect();
   return r.height>=44&&r.width>=44&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }),'video generation field must be touchable: '+name);
 }
 await panel.getByLabel('模型',{exact:true}).fill('Veo 3.1 - Lite');
 await panel.getByLabel('画幅',{exact:true}).selectOption('9:16');
 const frame=panel.getByLabel('首帧（必选）',{exact:true});
 await frame.locator('option').filter({hasText:'first-red.png'}).waitFor({state:'attached'});
 const first=await frame.locator('option').evaluateAll(o=>o.find(x=>x.value.endsWith('/first-red.png'))?.value);
 assert.ok(first);await frame.selectOption(first);
 const [res]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===genPath&&r.request().method()==='GET'),panel.getByRole('button',{name:'核对生成',exact:true}).click()]);
 const preview=(await res.json()).preview;assert.ok(preview?.digest);assert.equal(submitCalls,0);
 await panel.getByRole('checkbox').check();
 const sent=await uiResponse(genPath,()=>panel.getByRole('button',{name:'确认生成一次',exact:true}).click());
 assert.equal(submitCalls,1);const requestId=submissions[0].request_id;
 assert.equal(requestId,preview.requestId);await request(genPath,sent.request);assert.equal(submitCalls,1);
 const row=rows.get(requestId);rows.delete(requestId);taskStore.db.prepare('DELETE FROM jobs WHERE id=?').run(requestId);
 try {const unknown=(await cleanRead()).readiness.shots.find(s=>s.shotId===shots[1]);assert.ok(['needs_check','unknown'].includes(unknown.generation)||unknown.state==='reconcile',JSON.stringify(unknown));assert.equal(submitCalls,1);}finally{rows.set(requestId,row);persistRow(row);}
 candidate=await collectOnce(genPath,requestId);assert.ok(candidate?.id);assert.equal(submitCalls,1);report.generation={id:requestId,candidate};
}
try{
 console.log('Evidence: '+evidence);await start();browser=await chromium.launch({headless:true,channel:process.env.WORKBENCH_CHROME_CHANNEL||(!existsSync(chromium.executablePath())?'chrome':undefined)});
 report.browser=browser.version();await newPage(true);
 await step('Empty project → real write-plan dialog → three-shot preview → atomic undo and save',async()=>{
  await page.goto(origin+'/');assert.deepEqual(readdirSync(projects),[]);
  await page.locator('#create-project').click();await page.locator('#project-number').fill('99');await page.locator('#project-name').fill('开拍审片验收');
  const created=await uiResponse('/api/projects',()=>page.getByRole('button',{name:'创建项目',exact:true}).click());id=created.body.id;projectDir=join(projects,id,'制作');apiBase='/api/projects/'+encodeURIComponent(id);
  for(const n of ['draft.json','project.json','production.json'])originals.set(n,fileSha(join(projectDir,n)));
  await page.locator('#storyboard-link').click();await page.locator('#plan-shots').waitFor();await backToShots();await matrix('empty-plan','#plan-shots,#add-shot');
  await preparePlan();await page.locator('#undo').click();assert.equal(await page.locator('#shot-list button[data-id]').count(),0,'one undo removes all three');
  await preparePlan();const d=await save();shots=d.shots.map(s=>s.id);assert.equal(new Set(shots).size,3);
  assert.deepEqual(d.shots.map(s=>s.duration),[4,4,4]);assert.ok(d.shots.every(s=>s.draftAdded&&s.source===null));
  await page.reload();await page.locator('#shot-list button[data-id]').first().waitFor();assert.deepEqual((await readDraft()).draft.shots.map(s=>s.id),shots);
  let saved=await cleanRead();assert.equal(saved.readiness.revision,revision);assert.equal(saved.readiness.counts.prepare,3);
  await backToShots();await matrix('planned-shots','#plan-shots,#add-shot,#prepare-next,#save,#bind-source,#production-readiness button');
  await openTimeline();assert.equal(await page.getByRole('slider',{name:'播放头'}).getAttribute('aria-valuemax'),'12');
  assert.ok(await page.locator('.timeline-play').isDisabled());
  assert.equal(await page.getByRole('button',{name:'导出成片',exact:true}).count(),0,'missing picture must not offer export action');
  await page.getByRole('button',{name:'成片记录',exact:true}).click();
  assert.ok(await page.getByRole('button',{name:'预检',exact:true}).isDisabled());
  assert.ok(await page.getByRole('button',{name:'开始本地导出',exact:true}).isDisabled());
  await page.locator('#timeline-render-jobs').getByRole('button',{name:'关闭',exact:true}).click();await backToShots();
 });
 await step('Real media import, partial binding, placeholder blocking and saved 12-second timing',async()=>{
  await page.goto(origin+'/');await page.getByRole('button',{name:id,exact:true}).click();
  const chooser=page.waitForEvent('filechooser');await page.locator('#import-assets').click();await(await chooser).setFiles([media.red,media.blue,media.green]);
  for(const p of [media.red,media.blue,media.green]){const n='assets/'+basename(p);await page.locator('.card').filter({hasText:basename(p)}).waitFor();originals.set(n,fileSha(join(projectDir,n)));assert.equal(originals.get(n),fileSha(p));}
  await page.locator('#storyboard-link').click();
  await page.locator('#shot-list button[data-id]').first().waitFor();
  assert.equal(await page.locator('body').getAttribute('data-view'),'list','fresh project navigation starts on the shot list');
  assert.equal(await page.locator('#back-to-list').isVisible(),false,'fresh project list needs no return action');
  await bind(shots[0],basename(media.red),true);await bind(shots[2],basename(media.green));let d=await save();
  assert.equal(d.shots[1].source,null);assert.equal(d.shots[2].source,'assets/'+basename(media.green));
  await openTimeline();assert.equal(await page.getByRole('slider',{name:'播放头'}).getAttribute('aria-valuemax'),'12');
  for(const path of ['/renders/preflight','/renders','/export']){const r=await request(apiBase+path,{baseRevision:revision,preset:'standard'});assert.ok(r.status>=400,'missing source accepted: '+path);}
  genPath=apiBase+'/shots/'+encodeURIComponent(shots[1])+'/generation';const g=await get(genPath);assert.equal(g.status,200);assert.equal(g.body.preview,null);assert.ok((await request(genPath,{action:'submit',confirmed:true,digest:'0'.repeat(64),settings:{model:'Veo 3.1 - Lite',aspectRatio:'9:16',startFrame:'assets/'+basename(media.red)}})).status>=400);assert.equal(submitCalls,0);
  const projected=(await cleanRead()).readiness;assert.equal(projected.counts.prepare,1);assert.equal(projected.export.blocked,true);
  await bind(shots[1],basename(media.blue));d=await save();assert.equal(d.shots[1].source,'assets/'+basename(media.blue));
  assert.ok(!(await cleanRead()).readiness.export.blocked);
 });
 await step('Confirm one Flow generation, duplicate/unknown status safe, SHA receipt checked',async()=>{
  await selectShot(shots[1]);await page.locator('#f-ref').fill('assets/'+basename(media.red));await page.locator('#ref-add').click();await save();await generation();await cleanRead();await matrix('candidate-review-entry','#versions button,#shot-generation button');
 });
 await step('Mobile A/B plays actual original and candidate at shared phase; record timed changes, then pass without adoption',async()=>{
  await page.context().close();await newPage(true);await openEditor();await selectShot(shots[1]);
  const panel=page.locator('#shot-review .sb-review');await panel.locator('summary').first().click();
  const row=(await cleanRead()).reviews.shots.find(r=>r.shotId===shots[1]);assert.equal(row.media.length,2);
  assert.equal(row.media.find(m=>m.candidateId===candidate.id).sha256,fileSha(media.generated));
  const slider=panel.getByLabel('共同播放时间',{exact:true});await slider.waitFor();
  await panel.locator('video').first().waitFor();
  await page.waitForFunction(()=>[...document.querySelectorAll('#shot-review video')].every(v=>v.readyState>=1));
  await panel.getByRole('button',{name:/^(同时)?播放$/}).click();
  await page.waitForFunction(()=>{const a=document.querySelector('#shot-review [data-side="A"] video');const b=document.querySelector('#shot-review [data-side="B"] video');return a&&!a.paused&&a.currentTime>.15&&b?.paused;});
  await panel.getByRole('button',{name:/^(同时)?暂停$/}).click();
  await stable();await snap('review-A');
  const b=await slider.boundingBox();assert.ok(b);
  await slider.click({position:{x:b.width*.4,y:b.height/2}});const t=Number(await slider.inputValue());assert.ok(t>.5&&t<3);
  await page.waitForFunction(t=>{const v=document.querySelector('#shot-review [data-side="A"] video');return v&&Math.abs(v.currentTime-t)<.15;},t);
  await panel.getByRole('button',{name:'查看候选 B',exact:true}).click();
  await page.waitForFunction(t=>{const v=document.querySelector('#shot-review [data-side="B"] video');return v&&Math.abs(v.currentTime-t)<.15;},t);
  assert.ok(!(await panel.locator('[data-side="A"]').isVisible())&&await panel.locator('[data-side="B"]').isVisible(),'mobile must not show two tiny videos');
  // Switching visible footage must switch the actual target, not let a user
  // who just watched B inadvertently judge hidden A.
  if(await panel.locator('.sb-review__target').count())assert.match(await panel.locator('.sb-review__target').textContent(),/^B ·/);else assert.equal(await panel.getByLabel('审片对象',{exact:true}).inputValue(),'B');
  // On the primary phone view, the review decisions must be tappable without
  // scrolling past the monitor and the unrelated document-save action.
  for(const name of ['通过','需修改']){
    const button=panel.getByRole('button',{name,exact:true});
    assert.ok(await button.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.height>=44&&r.bottom<=innerHeight&&el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }),'review decision must be reachable after the shared transport: '+name);
  }
  assert.equal(await page.locator('#save').isVisible(),false,'clean review must not promote unrelated draft save');
  await snap('review-B');
  await matrix('review-ab','#shot-review button,#shot-review select,#shot-review summary');
  await page.setViewportSize({width:852,height:393});await stable();
  const landscapeAction=panel.getByRole('button',{name:'通过',exact:true});
  await landscapeAction.scrollIntoViewIfNeeded();
  assert.ok(await landscapeAction.evaluate(button=>{
    const r=button.getBoundingClientRect();
    return r.height>=44&&r.width>=44&&button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  assert.equal(await panel.getByRole('button',{name:'查看候选 B'}).getAttribute('aria-pressed'),'true');
  assert.equal(Number(await slider.inputValue()),t);
  await snap('review-B-landscape');
  await page.setViewportSize({width:393,height:852});
  await panel.getByLabel('审片备注',{exact:true}).fill('蓝色原稿到金黄候选的节奏需要核对');
  await panel.getByLabel('记录当前时间点',{exact:true}).check();
  const rejected=await uiResponse(apiBase+'/reviews',()=>panel.getByRole('button',{name:'需修改',exact:true}).click());
  reviewInput=rejected.request;assert.equal(reviewInput.candidateId,candidate.id);assert.ok(Math.abs(reviewInput.time-t)<.15);assert.equal(reviewInput.status,'changes');
  let review=(await cleanRead()).reviews;assert.equal(review.history.length,1);assert.equal(review.history[0].status,'changes');assert.equal((await readDraft()).draft.shots[1].adoptedCandidate??null,null);assert.equal((await readDraft()).version,revision);
  assert.equal((await request(apiBase+'/reviews',reviewInput)).status,409,'same head replay must not append');
  await panel.locator('.sb-review__pair').waitFor();if(await panel.getByRole('button',{name:'查看候选 B'}).isVisible())await panel.getByRole('button',{name:'查看候选 B'}).click();else await panel.getByLabel('审片对象',{exact:true}).selectOption('B');
  const readinessRefresh=page.waitForResponse(r=>new URL(r.url()).pathname===apiBase+'/readiness'&&r.request().method()==='GET');
  const approved=await uiResponse(apiBase+'/reviews',()=>panel.getByRole('button',{name:'通过',exact:true}).click());
  const refreshed=await readinessRefresh;assert.ok(refreshed.ok(),'review recording must automatically refresh readiness');
  oldReview=approved.request;review=(await cleanRead()).reviews;assert.equal(review.history.length,2);assert.equal(review.history.at(-1).status,'approved');
  assert.equal((await readDraft()).draft.shots[1].adoptedCandidate??null,null,'passed is not adoption');
  await snap('review-approved');
 });
 await step('Unrelated save retains review; same-shot input edit makes it stale; stale and foreign writes rejected, then explicit re-approval',async()=>{
  await selectShot(shots[0]);await page.locator('#f-prompt').fill('首镜保留红色构图');await save();
  let review=(await cleanRead()).reviews;
  const current=()=>review.shots.find(s=>s.shotId===shots[1]).media.find(m=>m.candidateId===candidate.id).currentReview;
  assert.equal(current().status,'approved','unrelated revision must preserve current review');
  await selectShot(shots[1]);await page.locator('#f-prompt').fill('候选改为从蓝色推向明黄，重新核对');await save();
  review=(await cleanRead()).reviews;assert.equal(current(),null);assert.ok(review.history.every(h=>h.stale));
  const snapshot=review.shots.find(s=>s.shotId===shots[1]).media.find(m=>m.candidateId===candidate.id);
  const valid={...oldReview,baseRevision:revision,head:review.head,stageDigest:snapshot.stageDigest};
  for(const invalid of [{...valid,baseRevision:revision-1},{...valid,head:oldReview.head},{...valid,stageDigest:oldReview.stageDigest},{...valid,candidateId:'unknown-candidate'},{...valid,shotId:shots[0]}]){
   const res=await request(apiBase+'/reviews',invalid);assert.ok(res.status>=400);
  }
  assert.equal((await cleanRead()).reviews.history.length,2);
  const panel=page.locator('#shot-review .sb-review');if(!await panel.evaluate(d=>d.open))await panel.locator('summary').first().click();
  await panel.locator('.sb-review__pair').waitFor();if(await panel.getByRole('button',{name:'查看候选 B'}).isVisible())await panel.getByRole('button',{name:'查看候选 B'}).click();else await panel.getByLabel('审片对象',{exact:true}).selectOption('B');
  await uiResponse(apiBase+'/reviews',()=>panel.getByRole('button',{name:'通过',exact:true}).click());
  review=(await cleanRead()).reviews;assert.equal(review.history.length,3);assert.equal(current().status,'approved');
  await snap('review-history');
  if(!await page.locator('#versions').evaluate(d=>d.open))await page.locator('#versions summary').click();
  await page.locator('.sb-version').filter({hasText:candidate.id}).getByRole('button',{name:'采用此版本'}).click();
  const adopted=await save();assert.equal(adopted.shots[1].adoptedCandidate.id,candidate.id);generatedSource=adopted.shots[1].adoptedCandidate.source;
  review=(await cleanRead()).reviews;assert.equal(current().status,'approved','adoption alone cannot invalidate approval');
  assert.equal(review.shots.find(s=>s.shotId===shots[1]).effectiveReview.status,'approved');
 });
 await step('Actual progress filter locates matching shot; export 12s proof and standard, keep old media unchanged',async()=>{
  await backToShots();const read=await cleanRead(),progress=read.readiness;
  assert.equal(Object.values(progress.counts).reduce((n,v)=>n+v,0),3);
  assert.equal(progress.shots.find(s=>s.shotId===shots[1]).adopted,true);
  assert.ok(!progress.export.blocked,JSON.stringify(progress));
  const ready=page.locator('#production-readiness');if(!await ready.isVisible()){await page.locator('#storyboard-more summary').click();await page.getByRole('button',{name:'制作进度',exact:true}).click();}await ready.getByRole('button',{name:'刷新制作进度',exact:true}).click();
  const adoptedBtn=ready.getByRole('button',{name:/采用 [1-3]/});await adoptedBtn.click();
  await matrix('readiness-filter','#production-readiness button');
  if(!await ready.isVisible()){await page.locator('#storyboard-more summary').click();await page.getByRole('button',{name:'制作进度',exact:true}).click();}
  const target=ready.getByRole('button',{name:/镜头 2/});await target.click();
  await page.waitForFunction(()=>document.querySelector('#detail-title')?.textContent.trim()==='镜头 2');
  await openTimeline();
  const quick=await uiResponse(apiBase+'/export',()=>page.getByRole('button',{name:'快速预览',exact:true}).click());
  const proof=join(scratch,'phase4-proof.mp4'),pv=await page.request.get(origin+quick.body.mediaUrl);assert.equal(pv.status(),200);writeFileSync(proof,await pv.body());report.proof=verifyCuts(proof,12,'preview');
  await page.getByRole('button',{name:'导出成片',exact:true}).click();await page.getByLabel('输出规格',{exact:true}).selectOption('standard');
  const job=await uiResponse(apiBase+'/renders',()=>page.getByRole('button',{name:'开始本地导出',exact:true}).click());
  const done=await waitRender(job.body.id);assert.equal(done.status,'completed',JSON.stringify(done));savedMovie=done.result;
  const formal=join(scratch,'phase4-formal.mp4');writeFileSync(formal,await served(savedMovie));report.formal=verifyCuts(formal,12);
  assert.equal((await cleanRead()).readiness.delivery.state,'current');assert.equal(submitCalls,1);
  for(const [n,h] of originals)assert.equal(fileSha(join(projectDir,n)),h,'source changed '+n);
 });
 await step('Restart keeps adopted review, old movie, task identity; stale render and source forgery cannot alter it',async()=>{
  await page.context().close();await server.close();server=null;await start();await newPage(true);await openEditor();
  let {reviews,readiness}=await cleanRead();assert.equal(reviews.history.length,3);assert.equal(reviews.shots.find(s=>s.shotId===shots[1]).effectiveReview.status,'approved');assert.equal(readiness.delivery.state,'current');
  const saved=await readDraft();assert.equal(saved.draft.shots[1].adoptedCandidate.id,candidate.id);
  const forged=structuredClone(saved.draft);forged.shots[1].source='assets/'+basename(media.red);assert.ok((await request(apiBase+'/storyboard-draft',{baseRevision:revision,doc:forged},'PUT')).status>=400);
  assert.equal((await request(apiBase+'/storyboard-draft',{baseRevision:revision-1,doc:saved.draft},'PUT')).status,409);
  // An actual different regular file under the same name cannot inherit a
  // candidate's accepted bytes, a review, or a current movie's identity.
  const selected=join(projectDir,generatedSource),parked=join(scratch,'candidate-original.mp4');
  renameSync(selected,parked);try{
   copyFileSync(media.blue,selected);
   const invalid=await cleanRead(),r=invalid.reviews.shots.find(s=>s.shotId===shots[1]);assert.equal(r.effectiveReview,null);
   assert.notEqual(invalid.readiness.delivery.state,'current');assert.equal(invalid.readiness.export.blocked,true);
   assert.ok((await served(savedMovie)).length);
  }finally{rmSync(selected,{force:true});renameSync(parked,selected);}
  // Symlink points only to our fixture, never to a user document. It is still
  // outside the project and must not become valid source media.
  const link=join(projectDir,'assets','foreign.png');symlinkSync(media.red,link);
  try{const cross=structuredClone(saved.draft);cross.shots[0].source='assets/foreign.png';assert.ok((await request(apiBase+'/storyboard-draft',{baseRevision:revision,doc:cross},'PUT')).status>=400);}
  finally{rmSync(link);}
  await selectShot(shots[1]);await page.locator('#toggle-lock').click();const locked=await save();
  const overLock=structuredClone(locked);overLock.shots[1].locked=false;overLock.shots[1].prompt='跨锁不应更新';
  assert.ok((await request(apiBase+'/storyboard-draft',{baseRevision:revision,doc:overLock},'PUT')).status>=400);
  assert.equal((await cleanRead()).readiness.delivery.state,'historical');assert.ok((await served(savedMovie)).length);assert.equal(submitCalls,1);
  const old=makeFixture(projects),before=hashes(old);
  const oldApi='/api/projects/'+encodeURIComponent(oldIssue);
  const rb=await get(oldApi+'/readiness'),rr=await get(oldApi+'/reviews');
  assert.equal(rb.status,200);assert.equal(rr.status,200);assert.deepEqual(hashes(old),before,'old engine untouched');
  assert.ok((await get('/api/projects/nonexistent/reviews')).status>=400);
 });
 assert.deepEqual(report.externalRequests,[]);assert.deepEqual(report.visualFindings,[],'visual quality acceptance findings');report.outcome='PASS';
}catch(err){report.error=message(err);console.error(report.error);process.exitCode=1;
 if(page&&!page.isClosed()){await snap('failure').catch(()=>{});report.pageAtFailure=await page.locator('body').innerText({timeout:2000}).catch(()=>null);}
}finally{await browser?.close();await server?.close();taskStore.close();writeFileSync(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n');rmSync(scratch,{recursive:true,force:true});console.log(report.outcome+' '+evidence);}
