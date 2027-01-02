// Offline acceptance, real browser and FFmpeg; only the TTS executor is fake.
// All new project and multi-track authoring changes must be made in the UI.
import {mockMcp} from '../mcp-fixture.mjs';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import {createWorkbench} from '../workbench-fixture.mjs';
import { config as providerFixture } from '../mcp-fixture.mjs';
import { mediaFixtures, tones, subtitleBands } from './phase3-fixture.mjs';
import { sha, fileSha, filmMetrics, samples } from './phase2-fixture.mjs';
import { issue as legacyIssue, makeFixture, hashes } from './workbench-fixture.mjs';

const scratch=realpathSync(mkdtempSync(join(tmpdir(),'studio-phase3-')));
const evidence=mkdtempSync(join(process.env.WORKBENCH_EVIDENCE_ROOT||tmpdir(),'studio-phase3-report-'));
const projects=join(scratch,'projects'),studio=join(scratch,'fake-executor');
for(const d of [projects,join(studio,'inputs'),join(studio,'outputs')])mkdirSync(d,{recursive:true});
const originals=new Map(),media=mediaFixtures(join(scratch,'measurement'));
const calls=[],rows=new Map();
const fakeQueue={config:providerFixture,studio:{root:studio},paused:new Map(),rows,
 submit(kind,args){
  calls.push({kind,args:structuredClone(args)});assert.equal(kind,'tts');assert.ok(!rows.has(args.request_id),'duplicate invocation');
  rows.set(args.request_id,{id:args.request_id,kind,args:JSON.stringify(args),state:'submitted',result:'{}'});
 }};
const report={outcome:'FAIL',steps:[],screenshots:[],blockedRequests:[],limitations:[
 'Measurement tones are synthesized test signals, not music. TTS queue is a mock with a locally created valid PCM WAV; no paid provider is called.',
 'Chromium touch simulation is not an iPhone hardware/Safari test. Audio output metrics are decoded FFmpeg PCM; browser playback checks media clock/gain plus visual state, not speaker acoustics.',
]};
let wb,browser,page,base,id,api,projectDir,revision,formalResult,formalBytes;
function note(message){console.log(message);}
async function step(name,fn){note(name);await fn();report.steps.push(name);}
async function snap(name){const file=name+'.png';await page.screenshot({path:join(evidence,file),animations:'disabled'});report.screenshots.push(file);}
async function startServer(){
 process.env.STUDIO_WORKBENCH_WRITE='1';
 wb=createWorkbench({projectsRoot:projects,host:'127.0.0.1',port:0,mcp:mockMcp(()=>fakeQueue)});
 await wb.start();base='http://127.0.0.1:'+wb.server.address().port;
}
async function newPage(mobile=false){
 const context=await browser.newContext({viewport:mobile?{width:393,height:852}:{width:1440,height:1000},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
 await context.route('**/*',route=>{
  if(new URL(route.request().url()).origin===base)return route.continue();
  report.blockedRequests.push(route.request().url());return route.abort();
 });
 page=await context.newPage();page.setDefaultTimeout(15_000);
}
async function http(path,body,method='POST'){
 const res=await page.request.fetch(base+path,{method,headers:{origin:base},data:body,timeout:90_000});
 return {status:res.status(),body:await res.json()};
}
async function ui(path,action,method='POST'){
 const [res]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path&&r.request().method()===method,{timeout:90_000}),action()]);
 const body=await res.json();assert.ok(res.ok(),JSON.stringify(body));return {status:res.status(),body,request:res.request().postDataJSON()};
}
async function save(){
 const control=page.getByRole('button',{name:'保存草稿',exact:true});
 assert.equal(await control.count(),1);assert.equal(await control.getAttribute('id'),'save');assert.ok(await control.isVisible());
 const result=await ui(api+'/storyboard-draft',()=>control.click(),'PUT');revision=result.body.version;return result.body.draft;
}
async function enterTimeline(){
 if(!await page.locator('.timeline-clock').isVisible())await page.locator('#timeline-open').click();
 const option=page.getByRole('button',{name:'草稿预排',exact:true});
 if(await option.getAttribute('aria-pressed')!=='true')await option.click();
}
async function leaveTimeline(){if(await page.locator('.timeline-clock').isVisible())await page.locator('.timeline-close').click();}
async function addShot(path){
 await page.locator('#add-shot').click();
 const select=page.locator('#shot-source');const value=await select.locator('option').evaluateAll((o,name)=>o.find(x=>x.text.includes(name))?.value,basename(path));
 assert.ok(value);await select.selectOption(value);await page.locator('#shot-duration').fill('4');await page.locator('#confirm-add-shot').click();
}
const field=(dialog,name)=>dialog.getByLabel(name,{exact:false});
async function sheet(role,editId){
 if(editId)await page.locator('button[data-authored-id="'+editId+'"]').click();
 else await page.getByRole('button',{name:'添加'+role,exact:true}).click();
 const d=page.locator('dialog[open]');await d.waitFor();return d;
}
async function addCue(text,start,end,position){
 const d=await sheet('字幕');await field(d,'字幕文本').fill(text);await field(d,'开始（秒）').fill(String(start));await field(d,'结束（秒）').fill(String(end));
 await field(d,'位置').selectOption(position);await field(d,'字号').fill('80');await field(d,'颜色').selectOption('white');
 await d.getByRole('button',{name:'应用',exact:true}).click();await d.waitFor({state:'hidden'});
}
async function fillAudio(d,{asset,start,lo,hi,gain,fi,fo}){
 if(asset){
  const select=field(d,'音频素材'),value=await select.locator('option').evaluateAll((os,name)=>os.find(o=>o.text.includes(name))?.value,basename(asset));
  assert.ok(value,'asset absent on actual audio picker: '+asset);await select.selectOption(value);
 }
 // The source duration is decoded asynchronously. Wait until the out-point control is ready.
 await d.locator('canvas[data-wave-asset]').waitFor();
 await field(d,'开始（秒）').fill(String(start));await field(d,'源入点（秒）').fill(String(lo));await field(d,'源出点（秒）').fill(String(hi));
 await field(d,'增益（dB）').fill(String(gain));if(!await field(d,'淡入（秒）').isVisible())await d.getByText('淡入与淡出',{exact:true}).click();await field(d,'淡入（秒）').fill(String(fi));await field(d,'淡出（秒）').fill(String(fo));
 if(asset===media.voice)await snap('voice-editor');
 await d.getByRole('button',{name:'应用',exact:true}).click();await d.waitFor({state:'hidden'});
}
async function addAudio(role,args){await fillAudio(await sheet(role),args);}
async function readDraft(){const r=await http(api+'/storyboard-draft',undefined,'GET');assert.equal(r.status,200);return r.body;}
async function renderTerminal(job,project=api){
 for(let i=0;i<230;i++){
  const found=await http(project+'/renders/'+job,undefined,'GET');assert.equal(found.status,200);
  if(['completed','failed','interrupted','cancelled'].includes(found.body.status))return found.body;
  await delay(500);
 }
 throw Error('Render job did not reach terminal state');
}
async function fileFromReceipt(r,name){
 const got=await page.request.get(base+r.mediaUrl);assert.equal(got.status(),200);const bytes=await got.body();
 if(r.sha256)assert.equal(sha(bytes),r.sha256);
 const p=join(scratch,name);writeFileSync(p,bytes);return {path:p,bytes};
}
function verifyFilm(path,seconds,preset){
 const info=filmMetrics(path,seconds,preset);
 assert.deepEqual(info.size,info.expected.size);assert.equal(info.fps,info.expected.fps+'/1');assert.equal(info.frames,seconds*info.expected.fps);
 assert.ok(info.continuous&&info.audio&&Math.abs(info.seconds-seconds)<.03);return info;
}
function verifyAuthoredMedia(path,preset){
 const fps=preset==='standard'?30:24,info=verifyFilm(path,12,preset);
 const cuts=samples(path,[4*fps-1,4*fps,8*fps-1,8*fps],info.size[0],info.size[1]);
 const classify=([r,g,b])=>r>g*2&&r>b*2?'red':b>r*2&&b>g*1.5?'blue':g>r*2&&g>b*1.5?'green':'other';
 assert.deepEqual(cuts.map(classify),['red','blue','blue','green'],'picture must cut at exact authored boundaries');
 const subtitleTimes=[1.6,5.6,9.6],bands=subtitleTimes.map(t=>subtitleBands(path,Math.round(t*fps)));
 for(let i=0;i<3;i++){
  assert.ok(bands[i][i]>5,'subtitle ink missing at expected top/middle/bottom position: '+JSON.stringify(bands));
  assert.ok(bands[i].every((v,k)=>k===i||v<bands[i][i]*.15),'subtitle rendered in wrong vertical region');
 }
 const before=tones(path,.1),fadeIn=tones(path,1.1),full=tones(path,2.65),fadeOut=tones(path,3.75),
   duringFadeIn=tones(path,1.45),lateFadeIn=tones(path,1.75),duringFadeOut=tones(path,3.4),emptyVoice=tones(path,4.3),mockVoice=tones(path,6.4),bgmTail=tones(path,9.7),silence=tones(path,11);
 // FFT-like magnitudes: exact source trim, distinct role overlap and gain,
 // fade envelope and silence; tolerances allow AAC and channel conversion.
 for(const [frequency,gain] of [[440,-6],[660,-18],[880,-9],[1320,-9]]){
  // VideoKit mono->stereo then ffprobe/ffmpeg stereo->mono has a -3 dB
  // pan coefficient. Compare against the independently generated .1 amplitude PCM.
  const expected=.1*Math.SQRT1_2*10**(gain/20);
  assert.ok(Math.abs(20*Math.log10(full[frequency]/expected))<1.5,'frequency '+frequency+' gain differs by >1.5 dB');
 }
 assert.ok(fadeIn[440]<duringFadeIn[440]&&duringFadeIn[440]<lateFadeIn[440]&&lateFadeIn[440]<full[440]&&full[440]>duringFadeOut[440]&&duringFadeOut[440]>fadeOut[440],'voice fade envelope missing');
 assert.ok(before[660]<full[660]*.5&&bgmTail[660]<full[660]*.5,'bed fade envelope missing');
 assert.ok(full[110]<.003&&fadeIn[110]<.003,'source-in skipped prefix must not leak');
 assert.ok(emptyVoice[440]<.003&&mockVoice[330]>.02,'voice stops and accepted narration starts');
 assert.ok(Object.values(silence).every(v=>v<.003),'tail silence unexpectedly contains audio');
 return {info,cuts,bands,pcm:{before,fadeIn,duringFadeIn,lateFadeIn,full,duringFadeOut,fadeOut,emptyVoice,mockVoice,bgmTail,silence}};
}
async function matrix(name,selectors){
 const old=page.viewportSize();
 for(const width of [320,393,1440]){
  await page.setViewportSize({width,height:width===320?640:width===1440?1000:852});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await delay(120);
  const sizes=await page.evaluate(selectors=>{
   const controls=selectors.flatMap(sel=>[...document.querySelectorAll(sel)]).map(e=>{const r=e.getBoundingClientRect();return {name:e.getAttribute('aria-label')||e.innerText,rect:[r.x,r.y,r.width,r.height]};}).filter(c=>c.rect[2]>0&&c.rect[3]>0);
   return {scroll:document.documentElement.scrollWidth,width:document.documentElement.clientWidth,controls};
  },selectors);
  assert.ok(sizes.scroll<=sizes.width+1,name+' horizontal overflow '+width);
  assert.ok(sizes.controls.length>=4,name+' expected mobile editing/render controls are missing');
  assert.ok(sizes.controls.every(c=>c.name),name+' unlabeled control');
  if(width<1440)assert.ok(sizes.controls.every(c=>c.rect[2]>=43.5&&c.rect[3]>=43.5),name+' undersized controls '+JSON.stringify(sizes.controls));
  writeFileSync(join(evidence,name+'-'+width+'.json'),JSON.stringify(sizes,null,2));await snap(name+'-'+width);
 }
 await page.setViewportSize(old);
}

try{
 note('Evidence: '+evidence);await startServer();browser=await chromium.launch({headless:true,channel:process.env.WORKBENCH_CHROME_CHANNEL||(!existsSync(chromium.executablePath())?'chrome':undefined)});
 report.browser=browser.version();await newPage();
 await step('Empty new project: real media picker and author first subtitle before any picture',async()=>{
   await page.goto(base+'/');assert.deepEqual(readdirSync(projects),[]);
   await page.locator('#create-project').click();await page.locator('#project-number').fill('97');await page.locator('#project-name').fill('多轨验收');
   id=(await ui('/api/projects',()=>page.getByRole('button',{name:'创建项目',exact:true}).click())).body.id;api='/api/projects/'+encodeURIComponent(id);projectDir=join(projects,id,'制作');
   for(const name of ['draft.json','project.json','production.json'])originals.set(name,fileSha(join(projectDir,name)));
   const entries=[media.red,media.blue,media.green,media.voice,media.bgm,media.sfx1,media.sfx2];
   const chose=page.waitForEvent('filechooser');await page.locator('#import-assets').click();await(await chose).setFiles(entries);
   for(const p of entries){const name=basename(p);await page.locator('.card').filter({hasText:name}).waitFor();assert.equal(fileSha(join(projectDir,'assets',name)),fileSha(p));originals.set('assets/'+name,fileSha(p));}
   await page.locator('#storyboard-link').click();await page.locator('#add-shot').waitFor();await enterTimeline();
   await addCue('TOP 校准字幕',1,2.5,'top');
   const doc=await save();assert.equal(doc.shots.length,0);assert.equal(doc.timeline.authored.cues[0].text,'TOP 校准字幕');
   assert.equal(calls.length,0);const blocked=await http(api+'/renders/preflight',{baseRevision:revision,preset:'standard'});assert.ok(blocked.status>=400,'no-picture draft cannot export');
 });
 await step('Build three picture shots; preserve earlier caption; create true end-to-end authored tracks',async()=>{
   await leaveTimeline();
   for(const k of ['red','blue','green'])await addShot(media[k]);const draft=await save();assert.equal(draft.shots.length,3);assert.equal(draft.timeline.authored.cues.length,1);
   await enterTimeline();await addCue('MID 校准字幕',5,6.5,'middle');await addCue('BOTTOM 校准字幕',9,10.5,'bottom');
   await addAudio('旁白',{asset:media.voice,start:1,lo:.5,hi:3.5,gain:-6,fi:1,fo:1});
   await addAudio('配乐',{asset:media.bgm,start:0,lo:0,hi:10,gain:-18,fi:1,fo:2});
   await addAudio('音效',{asset:media.sfx1,start:2,lo:0,hi:1.5,gain:-9,fi:.1,fo:.1});
   await addAudio('音效',{asset:media.sfx2,start:2.4,lo:0,hi:1,gain:-9,fi:.1,fo:.1});
   const saved=await save(),a=saved.timeline.authored;
   assert.deepEqual(a.cues.map(c=>c.position),['top','middle','bottom']);
   assert.deepEqual(a.audioClips.map(c=>c.role),['voice','bgm','sfx','sfx']);assert.equal(new Set(a.audioClips.map(c=>c.id)).size,4);
   await enterTimeline();await matrix('authored-timeline',['button[aria-label="添加字幕"]','button[aria-label="添加旁白"]','button[aria-label="添加配乐"]','button[aria-label="添加音效"]']);
   assert.equal(calls.length,0);
 });
 await step('TTS draft text costs zero; explicit one submit, reject false SHA, collect and adopt actual local WAV',async()=>{
   let d=await sheet('旁白');await d.locator('.timeline-narration summary').click();
   await field(d,'旁白文稿').fill('这段旁白只用于本机测试。');
   await d.getByRole('button',{name:'带入草稿',exact:true}).click();await d.waitFor({state:'hidden'});
   await save();await enterTimeline();assert.equal(calls.length,0);
   d=await sheet('旁白');await d.locator('.timeline-narration summary').click();const path=api+'/narrations';
   await d.getByRole('button',{name:'查看生成选项',exact:true}).click();
   const confirm=d.getByRole('button',{name:'确认生成语音',exact:true});await confirm.waitFor();assert.equal(calls.length,0);await snap('tts-confirmation');
   page.once('dialog',async dialog=>{await dialog.dismiss();});await confirm.click();assert.equal(calls.length,0);
   page.once('dialog',async dialog=>{await dialog.accept();});
   const sent=await ui(path,()=>confirm.click());assert.equal(calls.length,1);
   const repeat=await http(path,sent.request);assert.ok(repeat.status===200||repeat.status===409);assert.equal(calls.length,1);
   const request=calls[0].args.request_id,output=join(studio,'outputs',request+'.wav');copyFileSync(media.narration,output);
   const row=rows.get(request);row.state='complete';row.result=JSON.stringify({path:output,format:'wav',bytes:statSync(output).size,sha256:'0'.repeat(64),browserResult:{audioKey:'a'.repeat(64)}});
   const bad=await http(path,{action:'collect',confirmed:true,requestId:request});assert.ok(bad.status>=400);
   row.result=JSON.stringify({...JSON.parse(row.result),sha256:fileSha(output)});
   await d.getByRole('button',{name:'查看生成选项',exact:true}).click();
   await ui(path,()=>d.getByRole('button',{name:'收录候选',exact:true}).click());
   await d.getByRole('button',{name:'使用这段录音',exact:true}).click();
   await fillAudio(d,{start:6,lo:0,hi:2,gain:-6,fi:.1,fo:.1});
   const doc=await save(),auth=doc.timeline.authored;
   assert.equal(auth.narrationText,'这段旁白只用于本机测试。');
   assert.equal(auth.audioClips.length,5);assert.equal(calls.length,1);
   report.tts={request,submits:calls.length,sha:fileSha(output)};
   await enterTimeline();await snap('narration-adopted');
 });
 await step('Browser preview really plays overlapping authored audio and shows caption, stops on pause',async()=>{
   await enterTimeline();await page.locator('.timeline-picture .timeline-clip').first().click();
   await page.locator('.timeline-play').click();
   const video=page.locator('.timeline-preview--continuous video');
   await page.waitForFunction(()=>{const v=document.querySelector('.timeline-preview--continuous video');return v?.currentTime>=2.4&&!v.paused&&v.readyState>=2;},undefined,{timeout:30000});
   const clock=await video.evaluate(v=>({time:v.currentTime,playing:!v.paused,src:v.currentSrc}));
   assert.ok(await page.locator('.timeline-preview-caption').isVisible());
   await snap('preview-overlap');await page.locator('.timeline-play').click();
   await page.waitForFunction(()=>document.querySelector('.timeline-preview--continuous video')?.paused);
   assert.equal(await page.locator('.timeline-preview audio').count(),0);
   const res=await page.request.get(clock.src);assert.equal(res.status(),200);
   const path=join(scratch,'monitor.mp4');writeFileSync(path,await res.body());
   const full=tones(path,2.65),before=tones(path,.1);
   for(const [frequency,gain] of [[440,-6],[660,-18],[880,-9],[1320,-9]]){
     const expected=.1*Math.SQRT1_2*10**(gain/20);
     assert.ok(Math.abs(20*Math.log10(full[frequency]/expected))<1.5,'monitor overlap/gain '+frequency);
   }
   assert.ok(full[110]<.003&&before[660]<full[660]*.5,'monitor honors trim and fade');
   report.preview={time:clock.time,playing:clock.playing,pcm:full};
 });
 await step('Actual preview 720p and standard 1080p exports keep frame count, cue pixels, separate frequencies and fades',async()=>{
   const quick=await ui(api+'/export',()=>page.getByRole('button',{name:'成片校样',exact:true}).click());const pv=await fileFromReceipt(quick.body,'preview.mp4');report.previewFilm=verifyAuthoredMedia(pv.path,'preview');
   await enterTimeline();await page.getByRole('button',{name:'导出成片',exact:true}).click();
   await page.getByLabel('输出规格').selectOption('standard');
   const started=await ui(api+'/renders',()=>page.getByRole('button',{name:'开始本地导出',exact:true}).click());const job=await renderTerminal(started.body.id);assert.equal(job.status,'completed',JSON.stringify(job));
   formalResult=job.result;const film=await fileFromReceipt(job.result,'standard.mp4');formalBytes=film.bytes;report.standardFilm=verifyAuthoredMedia(film.path,'standard');
   await page.locator('article[data-render-id="'+job.id+'"]').getByRole('link',{name:'打开成片',exact:true}).waitFor();
   await matrix('formal-history',['#timeline-render-jobs button','#timeline-render-jobs a']);
   await page.locator('#timeline-render-jobs').getByRole('button',{name:'关闭',exact:true}).click();
 });
 await step('No duplicate TTS; cancellation, stale revision, foreign/missing media and locked edits protect existing render',async()=>{
   const queued=await http(api+'/renders',{baseRevision:revision,preset:'preview'});assert.equal(queued.status,202);
   assert.ok((await http(api+'/renders/'+queued.body.id+'/cancel',{confirmed:true})).status<300);assert.equal((await renderTerminal(queued.body.id)).status,'cancelled');
   const original=await readDraft(),draft=structuredClone(original.draft);
   draft.timeline.authored.audioClips[0].assetId='invalid-other-project';
   assert.ok((await http(api+'/storyboard-draft',{baseRevision:revision,doc:draft},'PUT')).status>=400);
   assert.equal((await http(api+'/storyboard-draft',{baseRevision:revision-1,doc:original.draft},'PUT')).status,409);
   await leaveTimeline();await page.locator('#shot-list button[data-id]').first().click();await page.locator('#toggle-lock').click();const saved=await save();
   const changed=structuredClone(saved);changed.timeline.authored.cues[0].text='不应修改';
   assert.ok((await http(api+'/storyboard-draft',{baseRevision:revision,doc:changed},'PUT')).status>=400);
   assert.equal((await readDraft()).version,revision);
   const path=join(projectDir,'assets',basename(media.voice)),parked=join(scratch,'temporarily-missing.wav');
   renameSync(path,parked);try{
    const result=await http(api+'/renders/preflight',{baseRevision:revision,preset:'standard'});assert.ok(result.status>=400,'missing source must block preflight');
    assert.equal(sha((await fileFromReceipt(formalResult,'preserved.mp4')).bytes),sha(formalBytes));
   }finally{renameSync(parked,path);}
   assert.equal(calls.length,1);
 });
 await step('Restart: phone reads saved authored tracks and previous completed film with no new dispatch',async()=>{
   await page.context().close();await wb.close();wb=null;await startServer();await newPage(true);
   await page.goto(base+'/');await page.getByRole('button',{name:id,exact:true}).click();await page.locator('#storyboard-link').click();
   const disk=await readDraft();assert.equal(disk.version,revision);assert.equal(disk.draft.timeline.authored.cues.length,3);assert.equal(disk.draft.timeline.authored.audioClips.length,5);
   await enterTimeline();await snap('mobile-restored');assert.equal(calls.length,1);assert.equal(sha((await fileFromReceipt(formalResult,'restart.mp4')).bytes),sha(formalBytes));
   for(const [path,before] of originals)assert.equal(fileSha(join(projectDir,path)),before,'original changed: '+path);
 });
 await step('Legacy 10-shot source with 41s edited duration: old captions, audio and original SHA preserved',async()=>{
   const dir=makeFixture(projects),before=hashes(dir);await page.context().close();await newPage();
   await page.goto(base+'/');await page.getByRole('button',{name:legacyIssue,exact:true}).click();await page.locator('#storyboard-link').click();
   const old='/api/projects/'+encodeURIComponent(legacyIssue);
   const puts=[];page.on('request',r=>{if(r.method()==='PUT'&&new URL(r.url()).pathname===old+'/storyboard-draft')puts.push(r.postDataJSON());});
   await page.locator('#shot-list button[data-id]').first().waitFor();await enterTimeline();
   // The complete original must be exportable without fake content edits.
   const initial=await ui(old+'/storyboard-draft',()=>page.locator('#save').click(),'PUT');assert.equal(initial.body.version,1);
   await page.locator('#save').click();await page.getByText('没有需要保存的修改',{exact:false}).waitFor();assert.equal(puts.length,1);
   await enterTimeline();await page.getByRole('button',{name:'导出成片',exact:true}).click();
   const first=await ui(old+'/renders',()=>page.getByRole('button',{name:'开始本地导出',exact:true}).click());
   const unchanged=await renderTerminal(first.body.id,old);assert.equal(unchanged.status,'completed',JSON.stringify(unchanged));
   const originFilm=await fileFromReceipt(unchanged.result,'legacy-unchanged.mp4');report.originalSnapshot=verifyFilm(originFilm.path,40,'standard');
   const cuts=JSON.parse(readFileSync(join(projects,legacyIssue,unchanged.result.directory,'timeline-cuts.json'),'utf8'));
   assert.deepEqual(cuts.cuts.map(({start,end})=>[start,end]),Array.from({length:10},(_,i)=>[i*4,(i+1)*4]));
   // The third source is moving test material; both real transitions
   // around it must happen at the unchanged source boundaries.
   const raw=execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-i',originFilm.path,'-vf',"select='eq(n,239)+eq(n,240)+eq(n,359)+eq(n,360)',scale=64:112",'-fps_mode','vfr','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{timeout:90000});
   const size=64*112*3;assert.equal(raw.length,size*4);
   const distance=i=>Array.from(raw.subarray(i*size,(i+1)*size)).reduce((n,v,j)=>n+Math.abs(v-raw[(i+1)*size+j]),0)/size;
   report.originalSnapshot.cutDistances=[distance(0),distance(2)];assert.ok(report.originalSnapshot.cutDistances.every(value=>value>12),'original picture changes at both unedited video boundaries');
   assert.deepEqual(hashes(dir),before);
   await snap('legacy-original-export');await page.locator('#timeline-render-jobs').getByRole('button',{name:'关闭',exact:true}).click();
   await leaveTimeline();
   await page.locator('#shot-list button[data-id]').nth(2).click();await page.locator('#f-duration').fill('5');
   const edited=await ui(old+'/storyboard-draft',()=>page.locator('#save').click(),'PUT');
   const queued=await http(old+'/renders',{baseRevision:edited.body.version,preset:'standard'});assert.equal(queued.status,202);
   const done=await renderTerminal(queued.body.id,old);assert.equal(done.status,'completed',JSON.stringify(done));
   const f=await fileFromReceipt(done.result,'legacy-standard.mp4');report.legacy=verifyFilm(f.path,41,'standard');
   const srt=readFileSync(join(projects,legacyIssue,done.result.directory,'film.srt'),'utf8');assert.match(srt,/00:00:08,000 --> 00:00:13,000\r?\n雨巷镜头 3/);
   assert.deepEqual(hashes(dir),before);
 });
 await step('Pre-existing declarative card and image overlays coexist with UI-authored narration and caption',async()=>{
   // Overlay cards are deliberately a legacy document feature, not newly
   // authorable in the workbench. Seed a real project like a producer's
   // existing project, then perform the new track edits via the user UI.
   id='第98期-叠层验收';api='/api/projects/'+encodeURIComponent(id);projectDir=join(projects,id,'制作');
   mkdirSync(join(projectDir,'assets'),{recursive:true});
   for(const name of ['red','green','voice'])copyFileSync(media[name],join(projectDir,'assets',basename(media[name])));
   const overlays=[
     {start:.5,end:2.5,x:540,y:220,fade_in:0,fade_out:0,card:{kind:'badge',title:'CARD 42',theme:'light',accent:'cool'}},
     {source:'assets/green.png',start:2.5,end:3.5,x:540,y:220,width:180},
   ];
   const existing={shots:[{id:'shot-01',source:'assets/red.png',start:0,end:4}],captions:[],overlays};
   for(const filename of ['project.json','draft.json'])writeFileSync(join(projectDir,filename),JSON.stringify(existing));
   writeFileSync(join(projectDir,'production.json'),JSON.stringify({videos:[]}));
   const sources=['project.json','draft.json','production.json','assets/red.png','assets/green.png','assets/'+basename(media.voice)];
   const before=sources.map(n=>fileSha(join(projectDir,n)));
   await page.context().close();await newPage();await page.goto(base+'/');
   await page.getByRole('button',{name:id,exact:true}).click();await page.locator('#storyboard-link').click();
   await page.locator('#timeline').waitFor({state:'visible'});await page.locator('.timeline-clock').waitFor();
   await enterTimeline();await addCue('BOTTOM authored caption',1,3,'bottom');
   await addAudio('旁白',{asset:media.voice,start:1,lo:.5,hi:2.5,gain:-6,fi:.1,fo:.1});
   const authored=await save();assert.equal(authored.timeline.authored.cues.length,1);assert.equal(authored.timeline.authored.audioClips.length,1);
   const queued=await http(api+'/renders',{baseRevision:revision,preset:'standard'});assert.equal(queued.status,202);
   const done=await renderTerminal(queued.body.id);assert.equal(done.status,'completed',JSON.stringify(done));
   const f=await fileFromReceipt(done.result,'overlay-standard.mp4'),info=verifyFilm(f.path,4,'standard');
   const rendered=join(projects,id,done.result.directory),edit=JSON.parse(readFileSync(join(rendered,'edit.json'),'utf8'));
   assert.deepEqual(edit.project.overlays,overlays);
   assert.equal(edit.cards.length,1);assert.equal(edit.cards[0].kind,'badge');
   assert.equal(edit.inputs.filter(x=>x.overlay==='assets/green.png').length,1);
   assert.equal(edit.inputs.filter(x=>x.role==='voice'||x.track==='voice').length,1);
   assert.ok(!readdirSync(rendered).some(n=>n.startsWith('.cards-')),'temporary card images leaked into export');
   // Probe decoded pixels in the overlay ROI; sample away from card text
   // and the lower authored captions. Outside the interval the red source
   // returns, in the first interval the light card is actually visible,
   // and in the second interval the green asset proves the input indices
   // did not drift when authored audio was appended.
   const frame=seconds=>execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-ss',String(seconds),'-i',f.path,'-frames:v','1','-vf','scale=270:480','-f','rawvideo','-pix_fmt','rgb24','pipe:1'],{timeout:60_000,maxBuffer:2*1024*1024});
   const rect=(raw,x1,y1,x2,y2)=>{let n=0,light=0,red=0,green=0;for(let y=y1;y<y2;y++)for(let x=x1;x<x2;x++){const i=(y*270+x)*3,r=raw[i],g=raw[i+1],b=raw[i+2];n++;light+=r>180&&g>150&&b>130?1:0;red+=r>g*2&&r>b*2?1:0;green+=g>r*2&&g>b*1.5?1:0;}return {light:light/n,red:red/n,green:green/n};};
   const bounds=edit.cards[0].bounds.map(v=>Math.round(v/4)), roi=[bounds[0]+4,bounds[2]+4,bounds[1]-4,bounds[3]-4];
   const initial=rect(frame(.25),...roi),active=rect(frame(1.6),...roi),gone=rect(frame(3.7),...roi),image=rect(frame(2.85),127,60,143,68);
   assert.ok(initial.red>.9&&active.light>.3&&gone.red>.9&&image.green>.9,JSON.stringify({initial,active,gone,image}));
   const caption=subtitleBands(f.path,48),audio=tones(f.path,1.6),silence=tones(f.path,.2);
   assert.ok(caption[2]>10&&caption[1]===0,'authored bottom caption missing or misplaced');
   assert.ok(Math.abs(20*Math.log10(audio[440]/(.1*Math.SQRT1_2*10**(-6/20))))<1.5&&silence[440]<.003,'authored PCM missing or wrong gain');
   assert.deepEqual(sources.map(n=>fileSha(join(projectDir,n))),before);
   assert.equal(calls.length,1);
   report.overlayWithAuthored={info,initial,active,gone,image,caption,audio,silence,cards:edit.cards};
 });
 assert.deepEqual(report.blockedRequests,[]);report.outcome='PASS';
}catch(e){report.error=String(e.stack||e);console.error(report.error);process.exitCode=1;
 if(page&&!page.isClosed()){await snap('failure').catch(()=>{});report.pageAtFailure=await page.locator('body').innerText({timeout:2_000}).catch(()=>null);}
}finally{
 await browser?.close();await wb?.close();writeFileSync(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n');rmSync(scratch,{recursive:true,force:true});note(report.outcome+' '+evidence);
}
