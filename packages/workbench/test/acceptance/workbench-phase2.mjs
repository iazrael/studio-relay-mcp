// New authoring journey: start empty, use real local UI for all positive writes.
// Only the paid Provider is a fake; no server accesses Google or a real account.
import {mockMcp} from '../mcp-fixture.mjs';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
 renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { chromium } from 'playwright';
import { createWorkbench as realWorkbench } from '../../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from '../mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});
import { inputMedia, sha, fileSha, filmMetrics, samples, rms } from './phase2-fixture.mjs';
import { issue as oldIssue, makeFixture, hashes } from './workbench-fixture.mjs';

const scratch=realpathSync(mkdtempSync(join(tmpdir(),'studio-phase2-')));
const evidence=mkdtempSync(join(process.env.WORKBENCH_EVIDENCE_ROOT||tmpdir(),'studio-phase2-report-'));
const projects=join(scratch,'projects'),studio=join(scratch,'fake-executor');
for (const d of [projects,join(studio,'inputs'),join(studio,'outputs')])mkdirSync(d,{recursive:true});
const report={outcome:'FAIL',steps:[],screenshots:[],externalRequests:[],
  limitations:['Provider uses a mock queue and locally generated test video. No live account or paid generation.',
    'Touch Chromium viewport is not iOS hardware. New projects do not yet author an independent caption or voiceover track. Existing-project formal render separately verifies these tracks.']};
const media=inputMedia(join(scratch,'input-media'));
const rows=new Map(),submissions=[];let submitCalls=0;
const fakeQueue={
  config:{flow_video:{calibrated:true,ui:'google-flow',projectUrl:'https://flow.google.com/project/fixture'}},
  studio:{root:studio},rows,db:{get:id=>rows.get(id)},paused:new Map(),
  submit(kind,args){
    submitCalls++;
    assert.equal(kind,'flow_video');assert.ok(!rows.has(args.request_id),'fake queue was called twice for the same request');
    submissions.push(structuredClone(args));rows.set(args.request_id,{id:args.request_id,kind,args:JSON.stringify(args),state:'submitted',result:'{}'});
  },
};
let server,browser,page,origin,id,projectDir,revision,apiBase,firstShot,generatedSource;
const message=(err)=>String(err.stack||err);
async function step(name,fn){console.log(name);await fn();report.steps.push(name);}
async function snap(name){await page.screenshot({path:join(evidence,name+'.png'),animations:'disabled'});report.screenshots.push(name+'.png');}
async function start(){
 process.env.STUDIO_WORKBENCH_WRITE='1';
 server=createWorkbench({projectsRoot:projects,dbPath:join(scratch,'no-real-task-db.sqlite'),host:'127.0.0.1',port:0,mcp:mockMcp(()=>fakeQueue)});
 await server.start();origin='http://127.0.0.1:'+server.server.address().port;apiBase=id?'/api/projects/'+encodeURIComponent(id):null;
}
async function newPage(mobile=false){
 const context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:1000},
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
 const saved=await uiResponse(apiBase+'/storyboard-draft',()=>page.locator('#save').click(),'PUT');
 revision=saved.body.version;return saved.body.draft;
}
async function openEditor(){
 await page.goto(origin+'/');
 await page.getByRole('button',{name:id,exact:true}).click();
 await page.locator('#storyboard-link').click();
 await page.locator('#add-shot').waitFor();
}
async function appendShot(filename){
 await page.locator('#add-shot').click();
 const select=page.locator('#shot-source');await select.waitFor();
 const options=await select.locator('option').evaluateAll(o=>o.map(x=>({value:x.value,text:x.textContent})));
 const chosen=options.find(o=>o.text.includes(filename));assert.ok(chosen,'UI does not list imported source '+filename);
 await select.selectOption(chosen.value);
 await page.locator('#shot-duration').fill('4');
 await page.locator('#confirm-add-shot').click();
}
async function openTimeline(){
 if(!await page.locator('.timeline-clock').isVisible())await page.locator('#timeline-open').click();
 await page.getByRole('button',{name:'草稿预排',exact:true}).click();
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
function verifyFilm(path,seconds){
 const info=filmMetrics(path,seconds);
 assert.deepEqual(info.size,[1080,1920]);assert.equal(info.fps,'30/1');
 assert.equal(info.frames,seconds*30);assert.equal(info.continuous,true);assert.ok(info.audio);
 assert.ok(Math.abs(info.seconds-seconds)<.001);assert.ok(Math.abs(info.containerSeconds-seconds)<.05);
 return info;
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
 row.result=JSON.stringify({...JSON.parse(row.result),sha256:fileSha(output)});
 const got=await get(path);assert.equal(got.status,200);
 await page.getByRole('button',{name:'刷新任务',exact:true}).click();
 const collected=await uiResponse(path,()=>page.getByRole('button',{name:'收录为候选',exact:true}).click());
 assert.equal(collected.body.requestId,requestId);
 return collected.body.candidate;
}
try{
 console.log('Evidence: '+evidence);
 report.node=process.version;report.platform=process.platform+'-'+process.arch;
 await start();
 browser=await chromium.launch({headless:true,channel:process.env.WORKBENCH_CHROME_CHANNEL||(!existsSync(chromium.executablePath())?'chrome':undefined)});
 report.browser=browser.version();await newPage();
 await step('Create a new project from the empty home, reject duplicate and traversal',async()=>{
   await page.goto(origin+'/');assert.equal(readdirSync(projects).length,0);
   await page.locator('#create-project').click();await page.locator('#project-number').fill('93');await page.locator('#project-name').fill('三镜验收');
   const created=await uiResponse('/api/projects',()=>page.getByRole('button',{name:'创建项目',exact:true}).click());
   assert.equal(created.status,201);id=created.body.id;apiBase='/api/projects/'+encodeURIComponent(id);projectDir=join(projects,id,'制作');
   assert.ok(id.includes('三镜验收'));assert.deepEqual(JSON.parse(readFileSync(join(projectDir,'draft.json'))).shots,[]);
   assert.equal((await request('/api/projects',{number:93,name:'三镜验收'})).status,409);
   assert.ok((await request('/api/projects',{number:94,name:'../非法'})).status>=400);
   assert.equal(readdirSync(projects).length,1);await snap('desktop-new-project');
 });
 const originals=new Map(['draft.json','project.json','production.json'].map(n=>[n,fileSha(join(projectDir,n))]));
 await step('Import actual PNG, MP4 and PNG through desktop file picker',async()=>{
   const paths=[media.red,media.blue,media.green];
   const picked=page.waitForEvent('filechooser');await page.locator('#import-assets').click();
   await (await picked).setFiles(paths);
   for(const p of paths){
     const name=basename(p);await page.locator('.card').filter({hasText:name}).waitFor();
     const source=join(projectDir,'assets',name);assert.equal(fileSha(source),fileSha(p));originals.set('assets/'+name,fileSha(p));
   }
   const duplicate=await page.request.post(origin+apiBase+'/assets/import?name=first-red.png',{headers:{origin,'content-type':'application/octet-stream'},data:readFileSync(media.green)});
   assert.equal(duplicate.status(),409);assert.equal(fileSha(join(projectDir,'assets','first-red.png')),fileSha(media.red));
   await snap('desktop-imported-assets');
 });
 await step('Add three new stable-ID shots and save an actual 12s draft',async()=>{
   await page.locator('#storyboard-link').click();
   for(const key of ['red','blue','green'])await appendShot(basename(media[key]));
   assert.equal(await page.locator('#shot-list button[data-id]').count(),3);
   const draft=await save();
   assert.equal(new Set(draft.shots.map(s=>s.id)).size,3);assert.deepEqual(draft.shots.map(s=>s.source),
      [media.red,media.blue,media.green].map(p=>'assets/'+basename(p)));
   assert.deepEqual(draft.shots.map(s=>s.duration),[4,4,4]);firstShot=draft.shots[0].id;
   await page.locator('#shot-list button[data-id]').first().click();
   await snap('desktop-three-shots');
 });
 await step('Preview the 12 second draft and decode a moving import',async()=>{
   if(!await page.locator('.timeline-clock').isVisible())await page.locator('#timeline-open').click();
   assert.equal(await page.getByRole('button',{name:'草稿预排',exact:true}).getAttribute('aria-pressed'),'true','new authored shots default to playable draft');
   assert.equal(await page.getByRole('slider',{name:'播放头'}).getAttribute('aria-valuemax'),'12');
   await page.getByRole('button',{name:'原稿',exact:true}).click();
   assert.equal(await page.getByRole('slider',{name:'播放头'}).getAttribute('aria-valuemax'),'0','explicit comparison remains available for a new project');
   await page.getByRole('button',{name:'草稿预排',exact:true}).click();
   await page.locator('.timeline-picture .timeline-clip').nth(1).click();await page.locator('.timeline-play').click();
   await page.waitForFunction(()=>[...document.querySelectorAll('video')].some(v=>!v.paused&&v.currentTime>.1&&v.videoWidth));
   await page.locator('.timeline-play').click();await page.getByRole('button',{name:'收起',exact:true}).click();
 });
 await step('Explicitly confirm one Flow request; verify digest, reject false receipt, collect and adopt',async()=>{
   await page.locator('#shot-list button[data-id]').first().click();
   await page.locator('#f-prompt').fill('红色测试图向明黄色变化，单次离线夹具');
   await save();
   const path=apiBase+'/shots/'+encodeURIComponent(firstShot)+'/generation';
   const panel=page.locator('#shot-generation');await panel.locator('summary').click();
   await panel.getByLabel('模型',{exact:true}).fill('Veo 3.1 - Lite');
   await panel.locator('label').filter({has:page.getByText('画幅',{exact:true})}).locator('select').selectOption('9:16');
   const frame=panel.locator('label').filter({has:page.getByText('首帧（必选）',{exact:true})}).locator('select');
   const first=await frame.locator('option').evaluateAll(options=>options.find(o=>o.value.endsWith('/first-red.png'))?.value);
   assert.ok(first,'explicit imported first-frame selection missing');await frame.selectOption(first);
   const [checked]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()==='GET'),
     panel.getByRole('button',{name:'核对生成',exact:true}).click()]);
   const preview=(await checked.json()).preview;assert.ok(preview?.digest,'saved new shot must support explicit Flow setup');
   assert.equal(submissions.length,0);assert.equal(submitCalls,0);
   const invalid=await request(path,{action:'submit',confirmed:true,digest:'0'.repeat(64),settings:{model:'Veo 3.1 - Lite',aspectRatio:'9:16',startFrame:first,endFrame:''}});assert.ok(invalid.status>=400);
   const confirmation=panel.getByRole('checkbox');assert.ok(await panel.getByRole('button',{name:'确认生成一次',exact:true}).isDisabled());
   await confirmation.check();
   const sent=await uiResponse(path,()=>page.getByRole('button',{name:'确认生成一次',exact:true}).click());
   assert.equal(submissions.length,1);assert.equal(submitCalls,1);const requestId=submissions[0].request_id;assert.equal(requestId,preview.requestId);
   assert.equal(submissions[0].duration_seconds,4);
   const duplicate=await request(path,sent.request);assert.ok(duplicate.status===200||duplicate.status===409);assert.equal(submissions.length,1);assert.equal(submitCalls,1);
   const candidate=await collectOnce(path,requestId);
   if(!await page.locator('#versions').evaluate(d=>d.open))await page.locator('#versions summary').click();
   await page.locator('.sb-version').filter({hasText:candidate.id}).getByRole('button',{name:'采用此版本'}).click();
   const saved=await save();const used=saved.shots.find(s=>s.id===firstShot).adoptedCandidate;
   assert.equal(used.id,candidate.id);generatedSource=used.source;
   assert.equal(fileSha(join(projectDir,generatedSource)),fileSha(media.generated));
   report.generation={requestId,submits:submissions.length,submitCalls,candidate:generatedSource};await snap('desktop-adopted');
 });
 let published,previous;
 await step('Start standard formal render from the actual timeline UI, verify 12s/360 frames and cuts',async()=>{
   await openTimeline();
   await page.getByRole('button',{name:'导出成片',exact:true}).click();
   await page.getByLabel('输出规格',{exact:true}).selectOption('standard');
   const requests=[];const track=req=>{if(new URL(req.url()).pathname.startsWith(apiBase+'/renders')&&req.method()==='POST')requests.push(new URL(req.url()).pathname);};page.on('request',track);
   const result=await uiResponse(apiBase+'/renders',()=>page.getByRole('button',{name:'开始本地导出',exact:true}).click());
   page.off('request',track);assert.deepEqual(requests,[apiBase+'/renders/preflight',apiBase+'/renders'],'one explicit export intent preflights before submission');
   assert.equal(result.status,202);const job=result.body;assert.ok(job.id);assert.equal(job.preset,'standard');
   const re=await request(apiBase+'/renders',{baseRevision:revision,preset:'standard'});assert.equal(re.status,409,'while in flight only one render');
   const done=await waitRender(job.id);assert.equal(done.status,'completed',JSON.stringify(done));
   published=done.result;assert.equal(published.frames,360);assert.equal(published.fps,30);
   const link=page.locator('article[data-render-id="'+job.id+'"]').getByRole('link',{name:'打开成片',exact:true});
   await link.waitFor();assert.equal(await link.getAttribute('href'),published.mediaUrl);
   const [opened]=await Promise.all([page.waitForEvent('popup'),link.click()]);
   try{await opened.waitForFunction(()=>[...document.querySelectorAll('video')].some(v=>v.videoWidth===1080&&v.duration>=11.99));}
   finally{await opened.close();}
   const film=join(scratch,'phase2-output.mp4');previous=await served(published);writeFileSync(film,previous);
   report.newFilm=verifyFilm(film,12);
   const rgb=samples(film,[0,30,119,120,239,240,330]);report.newCuts=rgb;
   const color=([r,g,b])=>r>120&&g>120&&b<80?'yellow':b>r*2&&b>g*1.5?'blue':g>r*1.7&&g>b*1.5?'green':'other';
   assert.deepEqual(rgb.map(color),['yellow','yellow','yellow','blue','blue','green','green']);
   const tone=rms(film,4.5,2),quiet=rms(film,1,2);assert.ok(tone.energy>.001&&quiet.energy<.0005);report.newAudio={tone,quiet};
   await snap('desktop-formal-output');
 });
 await step('Explicit cancel and stale input cannot replace the published film',async()=>{
   const start=await request(apiBase+'/renders',{baseRevision:revision,preset:'preview'});assert.equal(start.status,202);
   assert.equal((await request(apiBase+'/renders/'+start.body.id+'/cancel',{confirmed:false})).status,400);
   const cancelled=await request(apiBase+'/renders/'+start.body.id+'/cancel',{confirmed:true});assert.ok(cancelled.status===200||cancelled.status===202);
   const terminal=await waitRender(start.body.id);assert.equal(terminal.status,'cancelled');
   const old=await request(apiBase+'/renders',{baseRevision:revision-1,preset:'standard'});assert.ok(old.status>=400);
   const path=join(projectDir,generatedSource),parked=join(scratch,'missing-selected.mp4');
   renameSync(path,parked);try{
     const failed=await request(apiBase+'/renders',{baseRevision:revision,preset:'standard'});
     if(failed.status===202)assert.equal((await waitRender(failed.body.id)).status,'failed');else assert.ok(failed.status>=400);
     assert.equal(sha(await served(published)),sha(previous));
   }finally{renameSync(parked,path);}
   report.cancelled=start.body.id;
 });
 await step('Restart server; mobile opens unchanged project and persisted render history without resubmission',async()=>{
   await page.context().close();await server.close();server=null;
   await start();await newPage(true);await openEditor();const doc=await readDraft();
   assert.equal(doc.version,revision);assert.equal(doc.draft.shots[0].adoptedCandidate.source,generatedSource);
   assert.equal(submissions.length,1);assert.equal(submitCalls,1);await openTimeline();
   await page.getByRole('button',{name:'导出成片',exact:true}).click();
   await page.getByRole('link',{name:'打开成片',exact:true}).first().waitFor();
   assert.equal(await page.locator('.timeline-render-history article').first().getAttribute('data-status'),'completed','success pinned above cancelled attempts');
   assert.ok(await page.locator('.timeline-render-latest video').isVisible());
   for(const w of [320,375,393,430]){
     await page.setViewportSize({width:w,height:w===320?640:852});
     const bounds=await page.evaluate(()=>{
       const sel=document.querySelector('.timeline-render-form select').getBoundingClientRect();
       const check=document.querySelector('.timeline-render-form button').getBoundingClientRect();
       const start=document.querySelector('.timeline-render-form .timeline-render-primary').getBoundingClientRect();
       const form=document.querySelector('.timeline-render-form').getBoundingClientRect();
       return {sel:sel.y,check:check.y,start:start.y,next:sel.bottom,wide:Math.abs(start.width-form.width),touch:start.height,overflow:document.documentElement.scrollWidth>innerWidth};
     });
     assert.ok(Math.abs(bounds.sel-bounds.check)<1&&bounds.start>=bounds.next&&bounds.wide<1&&bounds.touch>=44&&!bounds.overflow,JSON.stringify({width:w,bounds}));
   }
   await page.setViewportSize({width:390,height:844});
   const listing=await get(apiBase+'/renders');assert.ok(listing.body.jobs.some(j=>j.result?.sha256===published.sha256));
   assert.equal(sha(await served(published)),sha(previous));await snap('mobile-history');
 });
 for(const [name,before] of originals)assert.equal(fileSha(join(projectDir,name)),before,'original file changed: '+name);
 assert.equal(submissions.length,1);assert.equal(submitCalls,1);
 report.originals=Object.fromEntries(originals);
 // Independent old-project fixture legitimately has a saved caption and voice track.
 // It is not used to bypass new project authoring limitations.
 await step('Existing project: standard render keeps explicit caption anchors, voice audio and old inputs',async()=>{
   const dir=makeFixture(projects),before=hashes(dir);
   await page.context().close();await newPage();await page.goto(origin+'/');
   await page.getByRole('button',{name:oldIssue,exact:true}).click();await page.locator('#storyboard-link').click();
   await page.locator('#shot-list button[data-id]').nth(2).click();await page.locator('#f-duration').fill('5');
   const oldBase='/api/projects/'+encodeURIComponent(oldIssue);
   const saved=await uiResponse(oldBase+'/storyboard-draft',()=>page.locator('#save').click(),'PUT');
   const oldStart=await request(oldBase+'/renders',{baseRevision:saved.body.version,preset:'standard'});assert.equal(oldStart.status,202);
   apiBase=oldBase;const done=await waitRender(oldStart.body.id);assert.equal(done.status,'completed',JSON.stringify(done));
   const path=join(scratch,'old-standard.mp4');writeFileSync(path,await served(done.result));report.oldFilm=verifyFilm(path,41);
   const voice=rms(path,.2,3),quiet=rms(path,30,3);assert.ok(voice.energy>.01&&quiet.energy<.0005);
   const srt=readFileSync(join(projects,oldIssue,done.result.directory,'film.srt'),'utf8');
   assert.match(srt,/00:00:08,000 --> 00:00:13,000\r?\n雨巷镜头 3/);
   assert.deepEqual(hashes(dir),before);report.oldAudio={voice,quiet};
 });
 assert.deepEqual(report.externalRequests,[]);
 report.outcome='PASS';
}catch(err){
 report.error=message(err);console.error(report.error);process.exitCode=1;
 if(page&&!page.isClosed()){
   await snap('failure').catch(()=>{});report.pageAtFailure=await page.locator('body').innerText({timeout:2000}).catch(()=>null);
 }
}finally{
 await browser?.close();await server?.close();writeFileSync(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n');
 rmSync(scratch,{recursive:true,force:true});console.log(report.outcome+' '+evidence);
}
