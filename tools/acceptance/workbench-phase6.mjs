// Real local browser and native media; only provider submissions are mocked.
// All pictures are synthetic calibration colours. No user project, real account,
// Google request or copyrighted music is accessed.
import {workbenchExecutor} from '@studio-relay/mcp/workbench-port';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
import {PNG} from 'pngjs';
import {config as drawConfig} from '../../packages/mcp/test/fixture.mjs';
import {resolveJobPlan} from '../../packages/mcp/src/config.mjs';
import {Store} from '../../packages/mcp/src/store.mjs';
import {createWorkbench} from '../../packages/workbench/server/workbench.mjs';
import {inputMedia,sha,fileSha,filmMetrics,samples} from '../../packages/mcp/tools/acceptance/phase2-fixture.mjs';

const root=realpathSync(mkdtempSync(join(tmpdir(),'studio-phase6-'))),
 evidence=mkdtempSync(join(process.env.WORKBENCH_EVIDENCE_ROOT||tmpdir(),'studio-phase6-report-')),
 projects=join(root,'projects'),studio=join(root,'fake-studio'),fixtures=join(root,'fixtures');
for(const p of [projects,fixtures,join(studio,'inputs'),join(studio,'outputs')])mkdirSync(p,{recursive:true});
const media=inputMedia(fixtures),pic=(name,rgb)=>{
 const image=new PNG({width:270,height:480});for(let i=0;i<image.data.length;i+=4)image.data.set([...rgb,255],i);
 const path=join(fixtures,name);writeFileSync(path,PNG.sync.write(image));return path;
};
const ff=(...args)=>execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-nostdin',...args],{timeout:90_000});
const previousEnd=join(fixtures,'previous-tail-frame.png');
ff('-ss','3.9','-i',media.blue,'-frames:v','1',previousEnd);
const independentTail=join(fixtures,'independent-tail.jpg');ff('-i',media.green,'-frames:v','1',independentTail);
const refImage=pic('reference-orange.png',[235,89,15]),drawA=pic('generated-gold.png',[225,195,25]),drawB=join(fixtures,'generated-magenta.jpg');
const magenta=pic('magenta-source.png',[205,30,170]);ff('-i',magenta,'-frames:v','1',drawB);
const configuration={...drawConfig,flow_video:{calibrated:true,ui:'google-flow',projectUrl:'https://flow.google.com/project/fixture'}};
const report={outcome:'FAIL',build:process.env.WORKBENCH_TEST_BUILD??'not supplied',steps:[],visual:[],externalRequests:[],screenshots:[],limitations:['Chromium touch simulation; iOS device and live Google/quality not verified.','Synthetic test colors and deterministic local queue, not original video production.']};
const rows=new Map(),calls=[];let ambiguous=false,connected=true,writable=true;
const store=new Store(studio),persist=row=>store.db.prepare('INSERT OR REPLACE INTO jobs(id,kind,args,plan,state,result,created) VALUES (?,?,?,?,?,?,?)')
 .run(row.id,row.kind,row.args,row.plan,row.state,row.result??'{}',new Date().toISOString());
const queue={config:configuration,studio:{root:studio},db:{get:id=>rows.get(id)},paused:new Map(),
 submit(kind,args){calls.push({kind,args:structuredClone(args)});assert.ok(!rows.has(args.request_id),'same request submitted twice');
  if(ambiguous){ambiguous=false;throw Error('synthetic lost acknowledgment');}
  const row={id:args.request_id,kind,args:JSON.stringify(args),plan:JSON.stringify(resolveJobPlan(configuration,kind,args)),state:'submitted',result:'{}'};
  rows.set(row.id,row);persist(row);
 }};
let app,browser,ctx,page,origin,projectId,dir,apiBase,shots=[],rev,firstFrame,oldFrame,oldFlow,priorFilm;
const originals=new Map(),snapshot=path=>readFileSync(path);
const firstPath=shot=>apiBase+'/shots/'+encodeURIComponent(shot)+'/first-frame';
const flowPath=shot=>apiBase+'/shots/'+encodeURIComponent(shot)+'/generation';
const drawCalls=()=>calls.filter(c=>c.kind==='draw');
const flowCalls=()=>calls.filter(c=>c.kind==='flow_video');
const b=(name,container=page)=>container.getByRole('button',{name,exact:true});
const tap=async(name,container=page)=>b(name,container).tap();
const step=async(name,fn)=>{console.log(name);await fn();report.steps.push(name);};
async function snap(name){await page.screenshot({path:join(evidence,name+'.png'),animations:'disabled',scale:'device'});report.screenshots.push(name+'.png');}
async function start(){
 process.env.STUDIO_WORKBENCH_WRITE=writable?'1':'0';
 app=createWorkbench({projectsRoot:projects,dbPath:join(studio,'relay.sqlite'),host:'127.0.0.1',port:0,executor:workbenchExecutor(()=>connected?queue:null)});
 await app.start();origin='http://127.0.0.1:'+app.server.address().port;
}
async function newPage(){ctx=await browser.newContext({viewport:{width:393,height:852},deviceScaleFactor:3,isMobile:true,hasTouch:true,serviceWorkers:'block'});
 await ctx.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();report.externalRequests.push(route.request().url());return route.abort();});
 page=await ctx.newPage();page.setDefaultTimeout(15_000);
}
async function restart(){await ctx.close();await app.close();await start();await newPage();}
async function request(path,body,method=body===undefined?'GET':'POST'){
 const res=await page.request.fetch(origin+path,{method,headers:{origin},data:body,timeout:90_000});
 return {status:res.status(),body:await res.json()};
}
const get=path=>request(path,undefined);
async function uiResponse(path,act,method='POST'){
 const [res]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()===method,{timeout:90_000}),act()]);
 const body=await res.json();assert.ok(res.ok(),JSON.stringify(body));return {body,request:res.request().postDataJSON(),status:res.status()};
}
const readDraft=async()=>{const r=await get(apiBase+'/storyboard-draft');assert.equal(r.status,200);return r.body;};
async function save(){
 const save=page.getByRole('button',{name:'保存草稿',exact:true});assert.equal(await save.count(),1);assert.equal(await save.getAttribute('id'),'save');
 const s=await uiResponse(apiBase+'/storyboard-draft',()=>save.tap(),'PUT');rev=s.body.version;return s.body.draft;
}
async function openStoryboard(){await page.goto(origin+'/storyboard.html?project='+encodeURIComponent(projectId));await page.locator('#shot-list button[data-id]').first().waitFor();}
async function back(){
 // Wait for the actual loaded storyboard, not a stale native button on a
 // transitional page. Verify a genuine detail-return when one is needed.
 if(await page.locator('.timeline-clock').isVisible())await page.locator('.timeline-close').tap();
 await page.waitForFunction(()=>document.body.classList.contains('sb-page')&&document.querySelector('#shot-list button[data-id]'));
 if(await page.evaluate(()=>document.body.dataset.view)==='detail'){await page.locator('#back-to-list').tap();await page.waitForFunction(()=>document.body.dataset.view==='list');}
 await page.locator('.sb-list').waitFor({state:'visible'});
}
async function select(shot){await back();await page.locator('#shot-list button[data-id="'+shot+'"]').tap();await page.waitForFunction(()=>document.body.dataset.view==='detail');}
async function bindExisting(shot,file){await select(shot);await page.locator('#bind-source').tap();const d=page.locator('#bind-source-dialog');await tap(basename(file),d);await tap('应用画面',d);await d.waitFor({state:'hidden'});}
async function addSavedRef(file){await page.locator('#pick-ref').tap();const d=page.locator('#ref-dialog');await d.locator('.sb-asset-choice').filter({hasText:basename(file)}).tap();await d.waitFor({state:'hidden'});}
function completeDraw(id,file,{hash=fileSha(file),format=file.endsWith('.jpg')?'jpg':'png'}={}){
 const output=join(studio,'outputs',id+'.'+format);copyFileSync(file,output);
 const row=rows.get(id);assert.equal(row.kind,'draw');row.state='complete';
 row.result=JSON.stringify({path:output,format,bytes:statSync(output).size,sha256:hash,browserResult:{imageKey:fileSha(file)}});
 persist(row);return output;
}
async function completeFlow(id){
 const output=join(studio,'outputs',id+'.mp4');copyFileSync(media.generated,output);
 const row=rows.get(id);row.state='complete';row.result=JSON.stringify({path:output,bytes:statSync(output).size,sha256:fileSha(output),clip_id:'fixture-'+id,browserResult:{clip_id:'fixture-'+id}});persist(row);
}
async function pausedPreview(path,settings){const r=await request(path,{action:'preview',settings});assert.equal(r.status,200);return r.body;}
const invalid=async(path,body,method='POST')=>{const r=await request(path,body,method);assert.ok(r.status>=400,JSON.stringify(r));return r;};
async function matrix(label,container){
 const original=page.viewportSize();
 for(const [width,height] of [[393,852],[320,640],[852,393],[1440,900]]){
  await page.setViewportSize({width,height});await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  await delay(120);
  await container.waitFor({state:'visible'});
  const validation=await container.evaluate((e,{width,height})=>{
   const rect=el=>el.getBoundingClientRect(),controls=[...e.querySelectorAll('button,summary,select,[role=button]')].filter(el=>{const r=rect(el);return r.width>0&&r.height>0&&getComputedStyle(el).visibility!=='hidden';}).map(el=>{const r=rect(el);return {name:el.getAttribute('aria-label')||el.innerText||el.title,width:r.width,height:r.height,disabled:el.disabled??false}});
   const v=visualViewport;
   return {expected:{width,height},root:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,inner:[innerWidth,innerHeight],visual:[v.width,v.height,v.scale],bounds:rect(e).toJSON(),controls};
  },{width,height});
  assert.ok(validation.bounds.left>=-1&&validation.bounds.right<=width+1&&validation.bounds.top>=-1&&validation.bounds.bottom<=height+1,JSON.stringify(validation));
  assert.ok(Math.abs(validation.inner[0]-width)<=1&&Math.abs(validation.inner[1]-height)<=1&&validation.scroll<=validation.root+1&&Math.abs(validation.visual[2]-1)<.005,JSON.stringify(validation));
  if(width<1000){assert.ok(validation.controls.every(c=>c.name&&c.width>=43.5&&c.height>=43.5),JSON.stringify(validation));}
  report.visual.push({label,...validation});await snap(label+'-'+width);
 }
 await page.setViewportSize(original);await delay(120);
}
async function renderProof(){
 await page.locator('#timeline-open').waitFor({state:'visible'});
 if(await page.locator('#timeline-open').getAttribute('aria-expanded')!=='true')await page.locator('#timeline-open').tap();
 await page.locator('.timeline-clock').waitFor();
 const draft=b('草稿预排');if(await draft.getAttribute('aria-pressed')!=='true')await draft.tap();
 const rendered=await uiResponse(apiBase+'/export',()=>tap('快速预览'));const res=await page.request.get(origin+rendered.body.mediaUrl);assert.equal(res.status(),200);
 const file=join(evidence,'first-frame-proof-'+(priorFilm?'after':'before')+'.mp4');writeFileSync(file,await res.body());
 const m=filmMetrics(file,12,'preview');assert.deepEqual(m.size,[720,1280]);assert.equal(m.frames,288);assert.ok(m.continuous&&m.audio);
 return {file,metrics:m,rgb:samples(file,[24,120,216],720,1280),sha:fileSha(file)};
}

// UI labels below follow the implemented first-frame panel; they are resolved
// from actual accessible controls once the A/B integration candidate arrives.
async function firstPanel(shot,viaPrepare=false){
 if(viaPrepare){await back();await tap('准备画面');await page.locator('#bind-source-dialog').waitFor();}
 else {await select(shot);await page.locator('#bind-source').tap();}
 const dialog=page.locator('#bind-source-dialog');
 assert.equal(await page.evaluate(()=>document.body.dataset.view),'detail');assert.equal(await page.locator('.sb-list').isVisible(),false,'mobile detail must not also render list');
 await tap('生成首帧',dialog);
 const panel=dialog.locator('.first-frame-panel');await panel.waitFor();await page.waitForFunction(()=>document.querySelector('.first-frame-panel')?.getAttribute('aria-busy')==='false');return {panel,dialog};
}
async function freeze(panel,prompt,ref){
 const path=firstPath(await page.locator('#shot-list button[aria-current=true]').getAttribute('data-id'));
 if(!await panel.getByLabel('首帧图像描述').isVisible())await tap('再生成一张',panel);await panel.getByLabel('首帧图像描述').fill(prompt);
 const chosen=panel.locator('.first-frame-ref-grid button[aria-pressed=true]');
 const summary=panel.locator('.first-frame-refs summary');
 if(ref||await chosen.count()){
  if(!await panel.locator('.first-frame-refs').evaluate(e=>e.open))await summary.tap();
  while(await chosen.count())await chosen.first().tap();
 }
 if(ref){
  const refButton=b(basename(ref),panel);
  assert.equal(await refButton.getAttribute('aria-pressed'),'false');
  await refButton.tap();assert.equal(await refButton.getAttribute('aria-pressed'),'true');
 }
 const p=await uiResponse(path,()=>tap('核对生成',panel));
 assert.equal(p.request.action,'preview');assert.equal(p.body.preview.prompt,prompt);
 assert.equal(p.body.preview.references.length,ref?1:0);
 if(ref)assert.equal(p.body.preview.references[0].sha256,fileSha(ref));
 assert.ok(p.body.preview.digest);await b('确认生成一次',panel).waitFor();return p;
}
async function submit(panel,path,preview){
 const n=drawCalls().length;
 const result=await uiResponse(path,()=>tap('确认生成一次',panel));
 assert.equal(result.request.action,'submit');assert.equal(result.request.confirmed,true);assert.equal(result.request.digest,preview.digest);
 assert.equal(result.body.record.requestId,preview.requestId);assert.equal(drawCalls().length,n+1);
 assert.match(preview.requestId,/^wb-draw-[a-f0-9]{64}$/);
 const again=await Promise.all([request(path,result.request),request(path,result.request)]);
 assert.ok(again.every(r=>r.status===200&&r.body.record.requestId===preview.requestId));assert.equal(drawCalls().length,n+1);
 return result;
}
async function collectUI(panel,path,id,expected){
 await tap('刷新原任务',page.locator('#bind-source-dialog'));const card=panel.locator('.first-frame-record[data-request-id="'+id+'"]');
 await b('收录图片',card).waitFor();const collected=await uiResponse(path,()=>tap('收录图片',card));
 const asset=collected.body.asset;assert.equal(asset.sha256,fileSha(expected));assert.equal(asset.width,270);assert.equal(asset.height,480);
 assert.equal(asset.bytes,statSync(expected).size);
 const bytes=await page.request.get(origin+asset.url);assert.equal(bytes.status(),200);assert.equal(sha(await bytes.body()),asset.sha256);
 const repeat=await request(path,{action:'collect',confirmed:true,requestId:id});assert.equal(repeat.status,200);assert.deepEqual(repeat.body.asset,asset);
 await card.locator('.first-frame-result img').waitFor();
 await page.waitForFunction(id=>{const i=document.querySelector('.first-frame-record[data-request-id="'+id+'"] .first-frame-result img');return i?.complete&&i.naturalWidth===270&&i.naturalHeight===480;},id);
 return {asset,card};
}
async function closeBinding(){await tap('关闭',page.locator('#bind-source-dialog'));await page.locator('#bind-source-dialog').waitFor({state:'hidden'});}
try{
 console.log('Evidence:',evidence);await start();
 browser=await chromium.launch({headless:true,channel:process.env.WORKBENCH_CHROME_CHANNEL||(!existsSync(chromium.executablePath())?'chrome':undefined)});report.browser=browser.version();await newPage();
 await page.goto(origin+'/');
 await step('Create and save three scenes; import a real previous end frame and independent JPEG tail',async()=>{
  await page.locator('#create-project').tap();await page.locator('#project-number').fill('97');await page.locator('#project-name').fill('首帧闭环校验');
  const created=await uiResponse('/api/projects',()=>tap('创建项目'));projectId=created.body.id;apiBase='/api/projects/'+encodeURIComponent(projectId);dir=join(projects,projectId,'制作');
  for(const n of ['draft.json','project.json','production.json'])originals.set(n,fileSha(join(dir,n)));
  const chosen=page.waitForEvent('filechooser');await page.locator('#import-assets').tap();const files=[media.blue,previousEnd,independentTail,refImage,media.red];await(await chosen).setFiles(files);
  for(const file of files){await page.locator('.card').filter({hasText:basename(file)}).waitFor();const local='assets/'+basename(file);originals.set(local,fileSha(join(dir,local)));assert.equal(originals.get(local),fileSha(file));}
  await page.locator('#storyboard-link').tap();await page.locator('#plan-shots').waitFor();await page.locator('#plan-shots').tap();
  const d=page.locator('#planning-dialog');await d.getByText('粘贴多行剧本',{exact:true}).tap();await d.locator('#planning-text').fill('4｜前镜｜蓝色移动影像\n4｜续镜｜保持连贯的运动\n4｜新画面｜金色主体运动');
  await tap('读取到分镜',d);await tap('预览分镜',d);await tap('加入草稿',d);const doc=await save();shots=doc.shots.map(s=>s.id);assert.equal(shots.length,3);
  await bindExisting(shots[0],media.blue);await save();
  await bindExisting(shots[1],previousEnd);await addSavedRef(independentTail);const bound=await save();oldFrame=structuredClone(bound.shots[1]);
  assert.equal(oldFrame.source,'assets/'+basename(previousEnd));assert.ok(oldFrame.referenceIds.some(r=>r.endsWith(basename(independentTail))));assert.equal(bound.shots[2].source,null);
 });
 await step('Empty shot: prepare route, preview explicit prompt/ref, no writes or provider calls until confirmation',async()=>{
  const disk=await readDraft(),path=firstPath(shots[2]),beforeCalls=calls.length;
  const {panel,dialog}=await firstPanel(shots[2],true);
  const initial=await get(path);assert.equal(initial.body.preview.references.length,0);assert.equal(initial.body.preview.prompt,disk.draft.shots[2].prompt);
  assert.ok(!initial.body.referenceOptions.some(a=>a.kind!=='image'));
  await matrix('first-frame-entry',dialog);
  const pv=await freeze(panel,'静态金色构图，不修改视频提示词',refImage);
  assert.equal(calls.length,beforeCalls);assert.deepEqual((await readDraft()).draft,disk.draft);
  await matrix('first-frame-confirm',dialog);
  const submitResult=await submit(panel,path,pv.body.preview);
  firstFrame={id:submitResult.body.record.requestId,settings:pv.request.settings,preview:pv.body.preview};
  assert.equal(flowCalls().length,0);assert.deepEqual((await readDraft()).draft,disk.draft);
  const input=drawCalls().at(-1).args;assert.equal(input.prompt,pv.request.settings.prompt);assert.equal(input.references.length,1);assert.equal(fileSha(join(studio,'inputs',input.references[0])),fileSha(refImage));
  await snap('draw-original-request');
 });
 await step('No automatic resume on restart; reject bad receipts, collect real PNG, bind explicitly and save once',async()=>{
  const path=firstPath(shots[2]);assert.equal((await readDraft()).draft.shots[2].source,null);
  await restart();const restored=await get(path);assert.ok(restored.body.records.some(r=>r.requestId===firstFrame.id));assert.equal(drawCalls().length,1);
  const output=completeDraw(firstFrame.id,drawA,{hash:'0'.repeat(64)});
  const collect={action:'collect',confirmed:true,requestId:firstFrame.id};await invalid(path,collect);await invalid(firstPath(shots[1]),collect);
  completeDraw(firstFrame.id,drawA);const bytes=snapshot(output);rmSync(output);symlinkSync(drawA,output);await invalid(path,collect);rmSync(output);writeFileSync(output,bytes);
  // A correct byte digest alone does not make a forged/truncated image valid.
  const truncated=bytes.subarray(0,32);writeFileSync(output,truncated);const row=rows.get(firstFrame.id),receipt=JSON.parse(row.result);
  row.result=JSON.stringify({...receipt,bytes:truncated.length,sha256:sha(truncated),browserResult:{imageKey:sha(truncated)}});persist(row);await invalid(path,collect);
  completeDraw(firstFrame.id,drawA);
  await openStoryboard();const {panel,dialog}=await firstPanel(shots[2]);const {asset,card}=await collectUI(panel,path,firstFrame.id,drawA);firstFrame.asset=asset;
  assert.equal((await readDraft()).draft.shots[2].source,null);assert.equal(drawCalls().length,1);
  await matrix('collected-first-frame',dialog);
  await b('用作首帧',card).waitFor({state:'visible'});await tap('用作首帧',card);await dialog.waitFor({state:'hidden'});
  assert.equal((await readDraft()).draft.shots[2].source,null,'binding in memory must not persist');
  const saved=await save();assert.equal(saved.shots[2].source,asset.source);assert.equal(saved.shots[2].prompt,'金色主体运动');assert.deepEqual(saved.shots[2].referenceIds,[]);
  assert.equal(fileSha(join(dir,asset.source)),asset.sha256);assert.equal(flowCalls().length,0);
  const flow=await get(flowPath(shots[2])+'?'+new URLSearchParams({model:'Veo 3.1 - Lite',aspectRatio:'9:16',startFrame:asset.source}));
  assert.ok(flow.body.preview,JSON.stringify(flow));assert.equal(flowCalls().length,0);
  await snap('first-frame-bound');
  // The already-bound verified picture remains a visible current source,
  // but another shot cannot adopt that receipt through the generic picker.
  await select(shots[2]);await page.locator('#bind-source').tap();let picker=page.locator('#bind-source-dialog');
  await picker.getByRole('button',{name:asset.name,exact:true}).waitFor();await closeBinding();
  await select(shots[0]);await page.locator('#bind-source').tap();picker=page.locator('#bind-source-dialog');
  await picker.getByRole('button',{name:basename(media.blue),exact:true}).waitFor();
  assert.equal(await picker.getByRole('button',{name:asset.name,exact:true}).count(),0,'another shot cannot adopt first-frame receipt');
  await closeBinding();
 });
 await step('Old connected picture remains; original Flow identity/parameters and pending protection',async()=>{
  const disk=await readDraft(),path=flowPath(shots[1]),settings={model:'Veo 3.1 - Lite',aspectRatio:'9:16',startFrame:oldFrame.source,endFrame:'assets/'+basename(independentTail)};
  const p=await get(path+'?'+new URLSearchParams(settings));assert.ok(p.body.preview,JSON.stringify(p));
  const submit=await request(path,{action:'submit',confirmed:true,digest:p.body.preview.digest,settings});assert.equal(submit.status,200,JSON.stringify(submit));
  oldFlow=flowCalls().at(-1);assert.equal(oldFlow.args.request_id,p.body.preview.requestId);
  const drawPath=firstPath(shots[1]),drawSettings={prompt:'续镜重出静态候选',referenceIds:[]};
  let blocked=await pausedPreview(drawPath,drawSettings);assert.equal(blocked.preview,null);
  const record=rows.get(oldFlow.args.request_id);rows.delete(record.id);
  blocked=await pausedPreview(drawPath,drawSettings);assert.equal(blocked.preview,null);assert.equal(drawCalls().length,1);
  rows.set(record.id,record);await completeFlow(record.id);
  const received=await request(path,{action:'collect',confirmed:true,requestId:record.id});assert.equal(received.status,200,JSON.stringify(received));oldFlow.candidate=received.body.candidate;
  assert.deepEqual((await readDraft()).draft.shots[1],disk.draft.shots[1]);assert.equal(drawCalls().length,1);
  priorFilm=await renderProof();assert.ok(priorFilm.rgb[1][2]>priorFilm.rgb[1][0]*1.5); // old previous-end frame blue
 });
 await step('Re-generate bound scene: no automatic tail/reference upload; real JPEG and explicit replacement only',async()=>{
  const old=await readDraft(),path=firstPath(shots[1]);
  const {panel,dialog}=await firstPanel(shots[1]);
  const getDefault=await get(path);assert.equal(getDefault.body.preview.references.length,0);assert.equal(getDefault.body.preview.prompt,oldFrame.prompt);
  // Old source identity is frozen even when it is NOT selected as a draw
  // reference. A same-name valid replacement must invalidate confirmation.
  const sourceSettings={prompt:'旧源字节核对',referenceIds:[]},sourcePreview=await pausedPreview(path,sourceSettings);
  assert.ok(sourcePreview.preview);const sourcePath=join(dir,oldFrame.source),originalBytes=snapshot(sourcePath),sourceCalls=drawCalls().length;
  copyFileSync(refImage,sourcePath);
  try{await invalid(path,{action:'submit',confirmed:true,digest:sourcePreview.preview.digest,settings:sourceSettings});assert.equal(drawCalls().length,sourceCalls);}
  finally{writeFileSync(sourcePath,originalBytes);}

  const pv=await freeze(panel,'续镜静态新构图',previousEnd);assert.equal(pv.body.preview.references[0].source,oldFrame.source);
  assert.ok(!pv.body.preview.references.some(r=>r.source.endsWith(basename(independentTail))));
  const n=drawCalls().length;const sent=await submit(panel,path,pv.body.preview);const id=sent.body.record.requestId;
  assert.equal(drawCalls().length,n+1);assert.deepEqual((await readDraft()).draft.shots[1],old.draft.shots[1]);
  const row=rows.get(id);row.state='blocked';persist(row);await tap('刷新原任务',page.locator('#bind-source-dialog'));
  assert.equal(drawCalls().length,n+1);assert.deepEqual((await readDraft()).draft.shots[1],old.draft.shots[1]);
  // An explicitly new description is a distinct new request, not a retry of blocked original.
  const next=await freeze(panel,'续镜静态紫色重出',null);assert.notEqual(next.body.preview.requestId,id);
  await submit(panel,path,next.body.preview);completeDraw(next.body.preview.requestId,drawB);
  const {asset,card}=await collectUI(panel,path,next.body.preview.requestId,drawB);
  assert.equal((await readDraft()).draft.shots[1].source,oldFrame.source);assert.deepEqual((await readDraft()).draft.shots[1],old.draft.shots[1]);
  await panel.locator('.first-frame-current img').waitFor();
  assert.equal(await panel.locator('.first-frame-record').first().getAttribute('data-request-id'),next.body.preview.requestId,'newest usable image must precede blocked history');

  assert.ok(await panel.locator('.first-frame-result img').count()>0);
  await snap('old-source-and-new-jpeg');
  await tap('用作首帧',card);await dialog.waitFor({state:'hidden'});
  assert.deepEqual((await readDraft()).draft.shots[1],old.draft.shots[1]);
  const saved=await save();assert.deepEqual(saved.shots[1],{...old.draft.shots[1],source:asset.source});assert.equal(fileSha(join(dir,oldFrame.source)),fileSha(previousEnd));assert.equal(fileSha(join(dir,'assets',basename(independentTail))),fileSha(independentTail));
  assert.deepEqual(rows.get(oldFlow.args.request_id).args,JSON.stringify(oldFlow.args));assert.equal(fileSha(join(dir,oldFlow.candidate.source)),oldFlow.candidate.sha256);
  report.replacement={old:oldFrame.source,new:asset.source,refs:saved.shots[1].referenceIds,oldVideo:oldFlow.candidate.id};report.secondFilm=await renderProof();
  const rgb=report.secondFilm.rgb[1];assert.ok(rgb[0]>rgb[1]*2&&rgb[2]>rgb[1]*2,'new JPEG magenta not in output');assert.equal(fileSha(priorFilm.file),priorFilm.sha);report.firstFilm=priorFilm;
  const records=await get(path);assert.ok(records.body.records.some(r=>r.requestId===next.body.preview.requestId&&!r.current));
  const {panel:historyPanel,dialog:historyDialog}=await firstPanel(shots[1]);
  const historic=historyPanel.locator('.first-frame-record[data-request-id="'+next.body.preview.requestId+'"]');
  await historic.locator('.first-frame-history').waitFor();
  assert.equal(await historic.getByRole('button',{name:/用作首帧|使用历史首帧/}).count(),0,'historical result must not offer binding');assert.ok(await historic.getByRole('button',{name:'历史候选 · 不可绑定',exact:true}).isDisabled());
  await snap('historical-candidate-read-only');await closeBinding();
 });
 await step('Late image after saved video input changes remains an inspectable history only',async()=>{
  const path=firstPath(shots[0]),settings={prompt:'迟到候选校验',referenceIds:[]};
  const pv=await pausedPreview(path,settings);assert.ok(pv.preview);const sent=await request(path,{action:'submit',confirmed:true,digest:pv.preview.digest,settings});assert.equal(sent.status,200);
  const before=await readDraft();await select(shots[0]);await page.locator('#f-narration').fill('视频旁白新版本');const saved=await save();assert.equal(saved.shots[0].source,before.draft.shots[0].source);
  completeDraw(pv.preview.requestId,drawA);const {panel,dialog}=await firstPanel(shots[0]);const {asset,card}=await collectUI(panel,path,pv.preview.requestId,drawA);
  assert.ok(asset);await card.locator('.first-frame-history').waitFor();assert.equal(await card.getByRole('button',{name:/用作首帧|使用历史首帧/}).count(),0);assert.ok(await card.getByRole('button',{name:'历史候选 · 不可绑定',exact:true}).isDisabled());
  assert.equal((await readDraft()).draft.shots[0].source,before.draft.shots[0].source);
  // History is not an ordinary binding choice either; selecting an existing
  // image must not bypass the generated-frame/current-revision boundary.
  await tap('选择素材',dialog);
  assert.equal(await dialog.getByRole('button',{name:asset.name,exact:true}).count(),0);
  await closeBinding();
 });
 await step('Uncertain submit persists across process restart and never auto-retries; explicit abandonment only',async()=>{
  const path=firstPath(shots[0]),settings={prompt:'模拟原号返回不明',referenceIds:[]},p=await pausedPreview(path,settings);assert.ok(p.preview);
  const pending={action:'submit',confirmed:true,digest:p.preview.digest,settings};const n=drawCalls().length;ambiguous=true;await invalid(path,pending);assert.equal(drawCalls().length,n+1);
  await restart();const record=(await get(path)).body.records.find(r=>r.requestId===p.preview.requestId);assert.equal(record.state,'unverified');assert.ok(record.canAbandon);
  const duplicate=await request(path,pending);assert.equal(duplicate.status,200);assert.equal(drawCalls().length,n+1);
  const alternative=await pausedPreview(path,{prompt:'不得自动重出',referenceIds:[]});assert.equal(alternative.preview,null);
  const abandon=await request(path,{action:'abandon',confirmed:true,requestId:p.preview.requestId});assert.equal(abandon.status,200);assert.equal(drawCalls().length,n+1);
  assert.equal((await get(path)).body.records.find(r=>r.requestId===p.preview.requestId).state,'abandoned');
 });
 await step('Lock, read-only, foreign, drift and forged namespace cannot bypass trusted binding; no old media changes',async()=>{
  const firstPath3=firstPath(shots[2]);let draft=await readDraft();const before=structuredClone(draft.draft);
  const wrong=structuredClone(before);wrong.shots[0].source=firstFrame.asset.source;await invalid(apiBase+'/storyboard-draft',{baseRevision:draft.version,doc:wrong},'PUT');
  // A hand-made reserved file is not a valid first-frame receipt.
  const fake='assets/wb-draw-'+'f'.repeat(64)+'.png';copyFileSync(drawA,join(dir,fake));const forged=structuredClone(before);forged.shots[0].source=fake;
  await invalid(apiBase+'/storyboard-draft',{baseRevision:draft.version,doc:forged},'PUT');rmSync(join(dir,fake));
  const real=join(dir,firstFrame.asset.source),bytes=snapshot(real);writeFileSync(real,PNG.sync.write(PNG.sync.read(snapshot(refImage))));
  try {const read=await get(firstPath3);assert.ok(read.body.records.every(r=>!r.asset));await invalid(apiBase+'/renders/preflight',{baseRevision:draft.version,preset:'preview'});}
  finally{writeFileSync(real,bytes);}
  const other='第98期-原稿证明',otherDir=join(projects,other,'制作');mkdirSync(join(otherDir,'assets'),{recursive:true});copyFileSync(media.red,join(otherDir,'assets/legacy.png'));
  for(const name of ['draft','project','production'])writeFileSync(join(otherDir,name+'.json'),JSON.stringify({shots:[{id:'legacy-1',source:'assets/legacy.png',start:0,end:4}],captions:[]}));
  const cross=await pausedPreview(firstPath(shots[1]),{prompt:'不能越工程',referenceIds:['../'+other+'/制作/assets/legacy.png']});assert.equal(cross.preview,null);
  const otherApi='/api/projects/'+encodeURIComponent(other),initial=await get(otherApi+'/storyboard-draft');
  const oldInit=await request(otherApi+'/storyboard-draft',{baseRevision:0,sources:initial.body.sources,doc:{projectId:other,shots:initial.body.storyboard.shots,warnings:initial.body.storyboard.warnings}},'PUT');assert.equal(oldInit.status,200,JSON.stringify(oldInit));
  assert.equal((await get(otherApi+'/shots/legacy-1/first-frame')).body.preview,null);
  await invalid(otherApi+'/shots/legacy-1/first-frame',{action:'collect',confirmed:true,requestId:firstFrame.id});
  // Adopt a genuine mock video through the original candidate UI, then
  // explicitly reject any new first-frame generation for that adopted shot.
  const fp=flowPath(shots[2]),settings={model:'Veo 3.1 - Lite',aspectRatio:'9:16',startFrame:firstFrame.asset.source};
  const flow=await get(fp+'?'+new URLSearchParams(settings));assert.ok(flow.body.preview,JSON.stringify(flow));
  const accepted=await request(fp,{action:'submit',confirmed:true,digest:flow.body.preview.digest,settings});assert.equal(accepted.status,200);
  const fid=flow.body.preview.requestId;await completeFlow(fid);const collected=await request(fp,{action:'collect',confirmed:true,requestId:fid});assert.equal(collected.status,200);
  await openStoryboard();await select(shots[2]);if(!await page.locator('#versions').evaluate(d=>d.open))await page.locator('#versions summary').tap();
  await page.locator('.sb-version').filter({hasText:collected.body.candidate.id}).getByRole('button',{name:'采用此版本'}).tap();const adopted=await save();
  assert.equal(adopted.shots[2].adoptedCandidate.id,collected.body.candidate.id);assert.equal((await get(firstPath(shots[2]))).body.preview,null);
  await invalid(firstPath(shots[2]),{action:'submit',confirmed:true,digest:'0'.repeat(64)});
  draft=await readDraft();const lock=structuredClone(draft.draft);lock.shots[0].locked=true;const saved=await request(apiBase+'/storyboard-draft',{baseRevision:draft.version,doc:lock},'PUT');assert.equal(saved.status,200);
  assert.equal((await get(firstPath(shots[0]))).body.preview,null);
  const n=calls.length;writable=false;await restart();assert.equal((await get(firstPath(shots[1]))).body.preview,null);await invalid(firstPath(shots[1]),{action:'submit',confirmed:true,digest:'0'.repeat(64)});
  assert.equal(calls.length,n);for(const [name,hash] of originals)assert.equal(fileSha(join(dir,name)),hash,name);
  assert.equal(fileSha(priorFilm.file),priorFilm.sha);assert.deepEqual(report.externalRequests,[]);
 });
 report.outcome='PASS';
}catch(err){report.error=String(err.stack||err);console.error(report.error);process.exitCode=1;try{await snap('failure');report.pageAtFailure=await page.locator('body').innerText({timeout:2000});}catch{}}
finally{report.calls=calls;await browser?.close();await app?.close();store.close();writeFileSync(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n');rmSync(root,{recursive:true,force:true});console.log(report.outcome,evidence);}
