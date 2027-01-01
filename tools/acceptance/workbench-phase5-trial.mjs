// New authoring journey: start empty, use real local UI for all positive writes.
// Only the paid Provider is a fake; no server accesses Google or a real account.
import {workbenchExecutor} from '@studio-relay/mcp/workbench-port';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { chromium } from 'playwright';
import { Store } from '../../packages/mcp/src/store.mjs';
import { createWorkbench } from '../../packages/workbench/server/workbench.mjs';
import { sha, fileSha, filmMetrics, samples } from '../../packages/mcp/tools/acceptance/phase2-fixture.mjs';
import { mediaFixtures, tones } from '../../packages/mcp/tools/acceptance/phase3-fixture.mjs';
import { execFileSync } from 'node:child_process';

const scratch=realpathSync(mkdtempSync(join(tmpdir(),'studio-phase5-trial-')));
const evidence=mkdtempSync(join(process.env.WORKBENCH_EVIDENCE_ROOT||tmpdir(),'studio-phase5-trial-report-'));
const projects=join(scratch,'projects'),studio=join(scratch,'fake-executor');
for (const d of [projects,join(studio,'inputs'),join(studio,'outputs')])mkdirSync(d,{recursive:true});
const report={outcome:'FAIL',steps:[],screenshots:[],externalRequests:[],
  limitations:['Provider uses a mock queue and locally generated test video. No live account or paid generation.',
    'Touch Chromium viewport is not iOS hardware; review conclusions are human inputs, not claims of semantic video quality.']};
const media=mediaFixtures(join(scratch,'input-media'));
media.generated=join(scratch,'input-media','candidate-yellow.mp4');
execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','color=c=0xe1c322:s=270x480:r=30','-t','6','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',media.generated],{timeout:60000});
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
let server,browser,page,origin,id,projectDir,revision,apiBase;
let shots=[],candidate,genPath;const originals=new Map();
const message=(err)=>String(err.stack||err);const trialTaps=[];
async function step(name,fn){const t=Date.now(),start=trialTaps.length;console.log(name);await fn();await delay(20);report.steps.push({name,ms:Date.now()-t,taps:trialTaps.slice(start)});}
async function snap(name){await page.screenshot({path:join(evidence,name+'.png'),animations:'disabled'});report.screenshots.push(name+'.png');}
async function start(){
 process.env.STUDIO_WORKBENCH_WRITE='1';
 server=createWorkbench({projectsRoot:projects,dbPath:join(studio,'relay.sqlite'),host:'127.0.0.1',port:0,executor:workbenchExecutor(()=>fakeQueue)});
 await server.start();origin='http://127.0.0.1:'+server.server.address().port;apiBase=id?'/api/projects/'+encodeURIComponent(id):null;
}
async function newPage(mobile=false){
 const context=await browser.newContext({viewport:mobile?{width:393,height:852}:{width:1440,height:1000},deviceScaleFactor:mobile?3:1,
   isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
 await context.exposeBinding('__trialPointer',(_source,event)=>trialTaps.push(event));
 await context.addInitScript(()=>{document.addEventListener('pointerup',e=>{if(e.pointerType==='touch'){const n=e.target.closest('button,a,input,select,summary,[role=button]');void window.__trialPointer({target:n?.id||n?.getAttribute('aria-label')||n?.textContent?.trim().slice(0,60)||e.target.tagName});}},true);});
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
 const saved=await uiResponse(apiBase+'/storyboard-draft',()=>control.tap(),'PUT');
 revision=saved.body.version;return saved.body.draft;
}
async function openTimeline(){
 const toggle=page.locator('#timeline-open');await toggle.waitFor();
 if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.tap();
 await page.locator('.timeline-clock').waitFor();
 const draft=page.getByRole('button',{name:'草稿预排',exact:true});if(await draft.getAttribute('aria-pressed')!=='true')await draft.tap();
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
 await page.getByRole('button',{name:'刷新任务',exact:true}).tap();
 const collected=await uiResponse(path,()=>page.getByRole('button',{name:'收录为候选',exact:true}).tap());
 assert.equal(collected.body.requestId,requestId);
 return collected.body.candidate;
}
const button=(name,root=page)=>root.getByRole('button',{name,exact:true});
async function tap(name,root=page){await button(name,root).tap();}
async function back(){if(await page.locator('.timeline-close').isVisible())await page.locator('.timeline-close').tap();if(await page.locator('#back-to-list').isVisible())await page.locator('#back-to-list').tap();}
async function selectShot(s){await back();await page.locator('#shot-list button[data-id="'+s+'"]').tap();}
async function cue(text,start,end){
 await tap('添加字幕');const d=page.locator('dialog[open]');await d.getByLabel('字幕文本').fill(text);await d.getByLabel('开始（秒）').fill(String(start));await d.getByLabel('结束（秒）').fill(String(end));await tap('应用',d);await d.waitFor({state:'hidden'});
}
async function audio(role,asset,start,end,gain){
 await tap('添加'+role);const d=page.locator('dialog[open]');
 const select=d.getByLabel('音频素材');const value=await select.locator('option').evaluateAll((o,name)=>o.find(x=>x.text.includes(name))?.value,basename(asset));assert.ok(value);
 await select.selectOption(value);await d.locator('canvas[data-wave-asset]').waitFor();
 await d.getByLabel('开始（秒）').fill(String(start));await d.getByLabel('源入点（秒）').fill('0');await d.getByLabel('源出点（秒）').fill(String(end));await d.getByLabel('增益（dB）').fill(String(gain));await tap('应用',d);await d.waitFor({state:'hidden'});
}
function verify(path,preset){
 const info=filmMetrics(path,30,preset),fps=info.expected.fps;
 assert.deepEqual(info.size,info.expected.size);assert.equal(info.frames,30*fps);assert.ok(info.continuous&&info.audio);assert.ok(Math.abs(info.seconds-30)<.01);
 const rgb=samples(path,[fps,6*fps-1,6*fps,12*fps-1,12*fps,18*fps-1,18*fps,24*fps-1,24*fps,28*fps],info.size[0],info.size[1]);
 const kind=([r,g,b])=>r>130&&g>120&&b<80?'yellow':r>g*2&&r>b*2?'red':b>r*2&&b>g*1.5?'blue':g>r*2&&g>b*1.5?'green':'other';
 assert.deepEqual(rgb.map(kind),['red','red','blue','blue','yellow','yellow','green','green','red','red']);
 const a=tones(path,1.7),b=tones(path,10.3),tail=tones(path,28);assert.ok(a[440]>.01&&a[660]>.003&&b[880]>.01&&Object.values(tail).every(v=>v<.003));
 return {info,rgb,tones:{a,b,tail}};
}
try{
 console.log('Evidence: '+evidence);await start();browser=await chromium.launch({headless:true,channel:process.env.WORKBENCH_CHROME_CHANNEL||(!existsSync(chromium.executablePath())?'chrome':undefined)});await newPage(true);
 await page.goto(origin+'/');
 await step('Create original 30-second project and import local calibration pictures and audio',async()=>{
  await page.locator('#create-project').tap();await page.locator('#project-number').fill('96');await page.locator('#project-name').fill('原创短片试作');
  const created=await uiResponse('/api/projects',()=>tap('创建项目'));id=created.body.id;apiBase='/api/projects/'+encodeURIComponent(id);projectDir=join(projects,id,'制作');
  for(const n of ['draft.json','project.json','production.json'])originals.set(n,fileSha(join(projectDir,n)));
  const chose=page.waitForEvent('filechooser');await page.locator('#import-assets').tap();const files=[media.red,media.blue,media.green,media.voice,media.bgm,media.sfx1];await(await chose).setFiles(files);
  for(const p of files){const n='assets/'+basename(p);await page.locator('.card').filter({hasText:basename(p)}).waitFor();assert.equal(fileSha(join(projectDir,n)),fileSha(p));originals.set(n,fileSha(p));}
  await snap('imported');
 });
 await step('Write five real scenes in mobile script editor and persist 30-second plan',async()=>{
  await page.locator('#storyboard-link').tap();await page.locator('#plan-shots').tap();const d=page.locator('#planning-dialog');
  await d.getByText('粘贴多行剧本',{exact:true}).tap();
  await d.locator('#planning-text').fill('6｜太阳升起｜红色全景\n6｜天空转蓝｜蓝色远景\n6｜光线改变｜绿色中景\n6｜植物舒展｜绿色近景\n6｜暮色收尾｜红色定格');
  await tap('读取到分镜',d);await tap('预览分镜',d);assert.match(await d.innerText(),/30\s*秒/);await snap('five-scene-plan');await tap('加入草稿',d);
  const doc=await save();shots=doc.shots.map(s=>s.id);assert.equal(shots.length,5);assert.ok(doc.shots.every(s=>s.duration===6&&s.source===null));assert.equal(submitCalls,0);
 });
 await step('Prepare each visual from the in-project picker and unified save; no cross-tool transfers',async()=>{
  const colors=[media.red,media.blue,media.green,media.green,media.red];
  for(let i=0;i<shots.length;i++){
   await back();await tap('准备画面');const d=page.locator('#bind-source-dialog');await tap(basename(colors[i]),d);await tap('应用画面',d);await d.waitFor({state:'hidden'});const doc=await save();
   assert.equal(doc.shots[i].source,'assets/'+basename(colors[i]));
  }
  assert.ok(!(await get(apiBase+'/readiness')).body.export.blocked);await back();await snap('five-scenes-ready');
 });
 await step('Author subtitle, narration and overlapping sound tracks via mobile time line and unified save',async()=>{
  await openTimeline();
  for(const [text,start] of [['太阳升起',0],['天空转蓝',6],['光线改变',12],['植物舒展',18],['暮色收尾',24]])await cue(text,start,start+4);
  await audio('旁白',media.voice,1,3,-6);
  await audio('配乐',media.bgm,0,10,-18); // measurement sine, not copyrighted music
  await audio('音效',media.sfx1,10,1.5,-9);
  const doc=await save();assert.equal(doc.timeline.authored.cues.length,5);assert.equal(doc.timeline.authored.audioClips.length,3);await snap('authored-five-scenes');await back();
 });
 await step('Explicitly generate one local mock candidate, review it, adopt and save',async()=>{
  await selectShot(shots[2]);const panel=page.locator('#shot-generation');await panel.locator('summary').tap();
  await panel.getByLabel('模型',{exact:true}).fill('Veo 3.1 - Lite');await panel.getByLabel('画幅',{exact:true}).selectOption('9:16');
  await panel.getByLabel('首帧（必选）',{exact:true}).selectOption('assets/'+basename(media.green));
  genPath=apiBase+'/shots/'+encodeURIComponent(shots[2])+'/generation';
  const [res]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===genPath&&r.request().method()==='GET'),tap('核对生成',panel)]);
  const preview=(await res.json()).preview;assert.ok(preview?.digest);assert.equal(submitCalls,0);
  await panel.getByRole('checkbox').check();await uiResponse(genPath,()=>tap('确认生成一次',panel));assert.equal(submitCalls,1);
  assert.equal(submissions[0].duration_seconds,6);
  candidate=await collectOnce(genPath,submissions[0].request_id);assert.ok(candidate.id);
  const review=page.locator('#shot-review .sb-review');await review.locator('summary').first().tap();await tap('查看候选 B',review);
  assert.match(await review.locator('.sb-review__target').textContent(),/^B ·/);await review.getByLabel('审片备注',{exact:true}).fill('试作：黄色候选素材完成替代，确认本地解码可用');
  await uiResponse(apiBase+'/reviews',()=>tap('通过',review));assert.equal((await readDraft()).draft.shots[2].adoptedCandidate??null,null);
  if(!await page.locator('#versions').evaluate(d=>d.open))await page.locator('#versions summary').tap();
  await page.locator('.sb-version').filter({hasText:candidate.id}).getByRole('button',{name:'采用此版本'}).tap();
  assert.equal((await save()).shots[2].adoptedCandidate.id,candidate.id);
  await snap('adopted-candidate');
 });
 await step('Render actual 30-second proof; decode frames, cuts and synthetic audio',async()=>{
  await openTimeline();const q=await uiResponse(apiBase+'/export',()=>tap('成片校样'));const r=await page.request.get(origin+q.body.mediaUrl);assert.equal(r.status(),200);
  const p=join(evidence,'trial-proof.mp4');writeFileSync(p,await r.body());report.proof=verify(p,'preview');await snap('proof-complete');
 });
 await step('After proofreading one explicit caption modification, save and render formal 30-second film',async()=>{
  const clip=page.locator('.timeline-captions [data-authored-id]').first();await clip.tap();let d=page.locator('dialog[open]');await d.getByLabel('字幕文本').fill('太阳升起，新的一天');await tap('应用',d);await d.waitFor({state:'hidden'});await save();
  await tap('导出成片');await page.getByLabel('输出规格',{exact:true}).selectOption('standard');
  const job=await uiResponse(apiBase+'/renders',()=>tap('开始本地导出'));const done=await waitRender(job.body.id);assert.equal(done.status,'completed',JSON.stringify(done));
  const p=join(evidence,'trial-standard.mp4');writeFileSync(p,await served(done.result));report.formal=verify(p,'standard');await snap('finished-30-seconds');
  for(const [n,h] of originals)assert.equal(fileSha(join(projectDir,n)),h);
  assert.equal(submitCalls,1);assert.deepEqual(report.externalRequests,[]);
 });
 report.outcome='PASS';
 report.scopeNotes=['This was an independent calibration short: one actual local import for six source files, zero cross-tool transfers, one mock Flow task. No evidence for three repeated real draw/download transfers.','One deliberately edited caption after proof; no evidence of two repeated manual timecode corrections in real user footage. Do not use this synthetic trial to claim either conditional feature is mandatory.','Mobile touch emulation, not iOS hardware. All audio is deterministic measurement signal, not background music.'];
}catch(err){report.error=message(err);console.error(report.error);process.exitCode=1;try{await snap('failure');report.pageAtFailure=await page.locator('body').innerText({timeout:2000});}catch{}}
finally{await browser?.close();await server?.close();taskStore.close();writeFileSync(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n');rmSync(scratch,{recursive:true,force:true});console.log(report.outcome,evidence);}
