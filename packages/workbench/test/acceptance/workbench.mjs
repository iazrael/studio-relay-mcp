// Independent local user journey. No existing projects, accounts or external generation.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import {createWorkbench} from '../workbench-fixture.mjs';
import { hashes, issue, makeFixture } from './workbench-fixture.mjs';

const scratch = mkdtempSync(join(tmpdir(),'studio-acceptance-fixture-'));
const evidence = mkdtempSync(join(process.env.WORKBENCH_EVIDENCE_ROOT || tmpdir(),'studio-acceptance-report-'));
const projects = join(scratch,'projects');
const steps = [], blocked = [];
let app, browser, page, origin;
const report = { outcome:'FAIL', steps, screenshots:[], externalRequests:blocked };
const shot3 = 'button[data-id="shot-03"]';
const shotApi = '/api/projects/' + encodeURIComponent(issue) + '/storyboard-draft';

async function step(name, fn) {
  console.log(name);
  await fn();
  steps.push(name);
}
async function snap(page,name) {
  await page.screenshot({path:join(evidence,name+'.png'),animations:'disabled'});
  report.screenshots.push(name+'.png');
}
async function startServer() {
  app = createWorkbench({host:'127.0.0.1',port:0,projectsRoot:projects});
  await app.start();
  origin='http://127.0.0.1:'+app.server.address().port;
}
async function desktopOrMobile(mobile=false) {
  const context = await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:900},
    isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
  await context.route('**/*',route=>{
    if(new URL(route.request().url()).origin===origin) return route.continue();
    blocked.push(route.request().url());return route.abort();
  });
  const page=await context.newPage();page.setDefaultTimeout(12_000);return page;
}
async function openEditor(p) {
  await p.goto(origin+'/');
  await p.getByRole('button',{name:issue}).click();
  await p.locator('#storyboard-link').click();
  await p.locator(shot3).waitFor();
  assert.equal(await p.locator('#shot-list button[data-id]').count(),10);
  await p.locator(shot3).click();
}
async function chooseTake(p,name) {
  if(!await p.locator('#versions').evaluate(d=>d.open)) await p.locator('#versions summary').click();
  const card=p.locator('.sb-version').filter({hasText:name});
  await card.getByRole('button',{name:name==='原始素材'?'恢复原稿':'采用此版本',exact:true}).click();
}
async function writeFromUi(p, click) {
  const [r]=await Promise.all([p.waitForResponse(r=>r.url().endsWith('/storyboard-draft') && r.request().method()==='PUT'),click()]);
  assert.equal(r.ok(),true,'write HTTP '+r.status());
  return r.json();
}
async function timeline(p) {
  if(!await p.locator('.timeline-clock').isVisible()) await p.locator('#timeline-open').click();
  await p.getByRole('button',{name:'草稿预排',exact:true}).click();
  const ruler=p.getByRole('slider',{name:'播放头'});
  assert.equal(await ruler.getAttribute('aria-valuemax'),'41');
}
function render(source,out) {
  execFileSync(process.env.PYTHON || 'python3',[fileURLToPath(new URL('../../tools/videokit.py',import.meta.url)),'render',source,out,'--preset','preview'],
    {timeout:240_000,stdio:['ignore','pipe','pipe']});
}
function inspectFilm(file,expectedSeconds,key) {
  const ffprobe=process.env.FFPROBE || 'ffprobe';
  const probe=(...args)=>JSON.parse(execFileSync(ffprobe,['-v','error',...args,'-of','json',file],
    {timeout:120_000,maxBuffer:8*1024*1024}));
  const info=probe('-show_streams','-show_format');
  const video=info.streams.find(x=>x.codec_type==='video');
  const frames=probe('-select_streams','v:0','-show_frames','-show_entries','frame=best_effort_timestamp_time').frames;
  const times=frames.map(frame=>Number(frame.best_effort_timestamp_time));
  report[key]={containerSeconds:Number(info.format.duration),videoSeconds:Number(video.duration),decodedFrames:times.length,
    firstFrameSeconds:times[0],lastFrameSeconds:times.at(-1),size:[video.width,video.height],fps:video.avg_frame_rate};
  assert.equal(video.width,720); assert.equal(video.height,1280); assert.equal(video.avg_frame_rate,'24/1');
  assert.ok(info.streams.some(x=>x.codec_type==='audio'));
  assert.ok(Math.abs(Number(info.format.duration)-expectedSeconds)<0.05);
  assert.equal(times.length,expectedSeconds*24,'decoded frames (not container duration)');
  assert.ok(times.every((t,i)=>Math.abs(t-i/24)<0.001),'continuous frame PTS including final frame');
}
// Verify actual exported pixels immediately before/inside/after the adopted clip.
// A dark green cutover cannot be inferred reliably from edit.json or the media URL alone.
function verifyCutPixels(file) {
  const filter="select='eq(n,191)+eq(n,192)+eq(n,311)+eq(n,312)',crop=48:48:336:380,scale=1:1";
  const buf=execFileSync(process.env.FFMPEG || 'ffmpeg',['-v','error','-i',file,'-vf',filter,'-fps_mode','vfr',
    '-f','rawvideo','-pix_fmt','rgb24','pipe:1'],{timeout:120_000});
  assert.equal(buf.length,12);
  const rgb=[0,3,6,9].map(i=>Array.from(buf.subarray(i,i+3)));
  report.cutPixels={frames:[191,192,311,312],rgb};
  const green=([r,g,b])=>g-r>75 && g-b>45;
  assert.deepEqual(rgb.map(green),[false,true,true,false],'5s adopted clip must occupy exactly frames 192–311');
}
function audioRms(file,start) {
  const pcm=execFileSync(process.env.FFMPEG || 'ffmpeg',['-v','error','-ss',String(start),'-i',file,'-t','3',
    '-map','0:a:0','-ar','16000','-ac','1','-f','s16le','pipe:1'],{timeout:30_000});
  assert.ok(pcm.length>=92_000,'3s of PCM must be present');
  let sum=0;for(let i=0;i<pcm.length;i+=2) sum+=(pcm.readInt16LE(i)/32768)**2;
  return Math.sqrt(sum/(pcm.length/2));
}
const sha=data=>createHash('sha256').update(data).digest('hex');
try {
  console.log('Evidence: '+evidence);
  report.node=process.version;report.platform=process.platform+'-'+process.arch;
  const dir=makeFixture(projects), before=hashes(dir);
  process.env.STUDIO_WORKBENCH_WRITE='1'; // This dedicated process only opens its mkdtemp root.
  await startServer();
  const channel=process.env.WORKBENCH_CHROME_CHANNEL || (!existsSync(chromium.executablePath())?'chrome':undefined);
  browser=await chromium.launch({channel,headless:true});
  report.browser=browser.version();
  page=await desktopOrMobile();
  await step('Media browser: actual narration WAV decodes and plays',async()=>{
    await page.goto(origin+'/');
    await page.getByRole('button',{name:issue}).click();
    await page.locator('#kind-filter [data-kind="audio"]').click();
    await page.locator('.card').filter({hasText:'voice.wav'}).click();
    const voice=page.locator('#preview audio');
    await voice.evaluate(a=>a.play());
    await page.waitForFunction(()=>document.querySelector('#preview audio')?.currentTime>0.15);
    await voice.evaluate(a=>a.pause());
  });
  await step('Desktop: open project and shot 03 from home',async()=>{
    await openEditor(page);
    assert.equal(await page.locator('#f-duration').inputValue(),'4');
  });
  await step('Edit 4 → 5 s, save and verify durable shot',async()=>{
    await page.locator('#f-duration').fill('5');
    const body=await writeFromUi(page,()=>page.locator('#save').click());
    assert.equal(body.draft.shots.find(s=>s.id==='shot-03').duration,5);
  });
  await step('Preview 41s draft; moving media decodes and plays',async()=>{
    await timeline(page);
    await page.locator('.timeline-picture .timeline-clip').nth(2).click();
    await page.locator('.timeline-play').click();
    await page.waitForFunction(()=>[...document.querySelectorAll('video')].some(v=>!v.paused && v.currentTime>0.15 && v.videoWidth>0));
    await page.locator('.timeline-play').click();
    await snap(page,'desktop-preview');
  });
  await step('Compare two explicit takes, restore original, then adopt B and save',async()=>{
    await chooseTake(page,'Take B');
    assert.match(await page.locator('#version-summary').innerText(),/Take B/);
    await chooseTake(page,'原始素材');
    assert.match(await page.locator('#version-summary').innerText(),/原稿/);
    await chooseTake(page,'Take B');
    const saved=await writeFromUi(page,()=>page.locator('#save').click());
    const selected=saved.draft.shots.find(s=>s.id==='shot-03');
    assert.equal(selected.source,'assets/moving.mp4');
    assert.deepEqual(selected.adoptedCandidate,{id:'Take B',source:'assets/green.mp4'});
    await snap(page,'desktop-candidates');
  });
  await step('Persist lock; invalid edit is rejected; no silent overwrite',async()=>{
    await page.locator('#toggle-lock').click();
    const locked=await writeFromUi(page,()=>page.locator('#save').click());
    assert.equal(locked.draft.shots.find(s=>s.id==='shot-03').locked,true);
    const invalid=structuredClone(locked.draft);
    invalid.shots.find(s=>s.id==='shot-03').duration=8;
    const res=await page.request.put(origin+shotApi,{headers:{origin},data:{baseRevision:locked.version,doc:invalid}});
    report.rejectedWriteStatus=res.status();
    assert.equal(res.status(),400);
    assert.match((await res.json()).error,/锁定/);
  });
  await step('Restart service; phone opens same 5s locked shot',async()=>{
    await page.context().close();
    await app.close(); app=undefined; await startServer();
    page=await desktopOrMobile(true);
    await openEditor(page);
    assert.equal(await page.locator('#f-duration').inputValue(),'5');
    assert.ok(await page.locator('#f-duration').isDisabled());
    assert.match(await page.locator('#version-summary').innerText(),/已采用 Take B/);
    await snap(page,'mobile-locked-shot');
    await timeline(page); await snap(page,'mobile-timeline');
  });
  assert.deepEqual(hashes(dir),before);
  report.originalSha256=before;
  await step('Original CLI export is still exactly 40s with picture and audio',async()=>{
    const out=join(scratch,'original-render');
    render(join(dir,'draft.json'),out);
    inspectFilm(join(out,'film.mp4'),40,'originalFilm');
  });
  await step('Export saved 41s draft from phone; decode film, validate both cuts and failed re-export',async()=>{
    const endpoint=origin+'/api/projects/'+encodeURIComponent(issue)+'/export';
    // Quick proof lives in the contextual navigation on phones; there is no
    // requirement to open unrelated clip properties before exporting.
    const button=page.getByRole('button',{name:'快速预览'});
    await button.waitFor();assert.ok(await button.isEnabled(),'saved draft should be exportable');
    const [result]=await Promise.all([page.waitForResponse(r=>r.url()===endpoint && r.request().method()==='POST',{timeout:240_000}),button.click()]);
    const receipt=await result.json();
    assert.equal(result.status(),200,JSON.stringify(receipt)); assert.equal(receipt.duration,41);
    assert.equal(receipt.shots,10);
    const openFilm=page.getByRole('link',{name:'打开校样',exact:true});
    await openFilm.waitFor();
    assert.equal(await openFilm.getAttribute('href'),receipt.mediaUrl);
    assert.match(await page.locator('.timeline-export-status').innerText(),/校样完成/);
    assert.equal(await page.getByRole('link',{name:'打开成片',exact:true}).count(),0,'同步 720p 校样不是正式成片');
    const [playback]=await Promise.all([page.waitForEvent('popup'),openFilm.click()]);
    try {
      await playback.waitForURL(origin+receipt.mediaUrl);
      await playback.waitForFunction(()=>[...document.querySelectorAll('video')].some(v=>v.videoWidth===720 && v.duration>=41));
      report.openedFromReceipt=true;
    } finally {await playback.close();}
    const getFilm=async()=>{const r=await page.request.get(origin+receipt.mediaUrl);assert.equal(r.status(),200);return r.body();};
    const media=await getFilm(),published=join(scratch,'served.mp4');writeFileSync(published,media);
    inspectFilm(published,41,'draftFilm'); verifyCutPixels(published);
    const speech=audioRms(published,0.2),quiet=audioRms(published,30);
    report.draftAudio={speechRms:speech,quietRms:quiet};
    assert.ok(speech>0.01 && quiet<0.0005,'actual audio samples must contain voice at the start and silence after the narration');
    const srt=readFileSync(join(projects,issue,receipt.directory,'film.srt'),'utf8');
    const cues=srt.trim().split(/\r?\n\s*\r?\n/).map(c=>c.split(/\r?\n/));
    assert.equal(cues.length,10);
    assert.deepEqual(cues[2].slice(1),['00:00:08,000 --> 00:00:13,000','雨巷镜头 3']);
    assert.deepEqual(cues[3].slice(1),['00:00:13,000 --> 00:00:17,000','雨巷镜头 4']);
    report.adoptedCaption=cues[2][1];

    const renders=join(dir,'renders');const versions=readdirSync(renders).sort();
    const retry=revision=>page.request.post(endpoint,{headers:{origin},data:{baseRevision:revision}});
    const stale=await retry(receipt.revision-1);assert.equal(stale.status(),409);
    const candidate=join(dir,'assets/green.mp4'),parked=join(scratch,'parked.mp4');
    // Simulate a disconnected source in the disposable fixture; restore it even on failure.
    renameSync(candidate,parked);
    try {
      const missing=await retry(receipt.revision);assert.ok([409,422].includes(missing.status()),'missing candidate must give an actionable conflict/validation error: '+missing.status());
      report.exportFailure={stale:stale.status(),missing:missing.status()};
      assert.deepEqual(readdirSync(renders).sort(),versions,'failed export must not publish an incomplete take');
      assert.equal(sha(await getFilm()),sha(media),'previous published take must remain identical');
    } finally {renameSync(parked,candidate);}
    await snap(page,'mobile-export');
  });
  assert.deepEqual(hashes(dir),before);
  assert.deepEqual(blocked,[]);
  report.outcome='PASS';
} catch(err) {
  if(page&&!page.isClosed()) {
    await snap(page,'failure').catch(()=>{});
    report.pageAtFailure=await page.locator('body').innerText({timeout:2000}).catch(()=>null);
  }
  report.error=String(err.stack||err);console.error(report.error);process.exitCode=1;
} finally {
  await browser?.close();await app?.close();
  writeFileSync(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n');
  rmSync(scratch,{recursive:true,force:true});
  console.log(report.outcome+' '+evidence);
}
