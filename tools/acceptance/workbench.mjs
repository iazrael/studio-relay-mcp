// Independent local user journey. No existing projects, accounts or external generation.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createWorkbench } from '../workbench.mjs';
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
  app = createWorkbench({host:'127.0.0.1',port:0,projectsRoot:projects,dbPath:join(scratch,'test-only.sqlite')});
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
  return context.newPage();
}
async function openEditor(p) {
  await p.goto(origin+'/');
  await p.getByRole('button',{name:issue}).click();
  await p.locator('#storyboard-link').click();
  await p.locator(shot3).waitFor();
  assert.equal(await p.locator('#shot-list button[data-id]').count(),10);
  await p.locator(shot3).click();
}
async function writeFromUi(p, click, method='PUT') {
  const response=p.waitForResponse(r=>r.url().endsWith('/storyboard-draft') && r.request().method()===method);
  await click();
  const r=await response;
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
  execFileSync(process.env.PYTHON || 'python3',[fileURLToPath(new URL('../videokit.py',import.meta.url)),'render',source,out,'--preset','preview'],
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
try {
  console.log('Evidence: '+evidence);
  const dir=makeFixture(projects), before=hashes(dir);
  process.env.STUDIO_WORKBENCH_WRITE='1'; // This dedicated process only opens its mkdtemp root.
  await startServer();
  const channel=process.env.WORKBENCH_CHROME_CHANNEL || (!existsSync(chromium.executablePath())?'chrome':undefined);
  browser=await chromium.launch({channel,headless:true});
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
  assert.deepEqual(hashes(dir),before);
  assert.deepEqual(blocked,[]);
  report.outcome='PASS';
} catch(err) {
  if(page&&!page.isClosed()) await snap(page,'failure').catch(()=>{});
  report.error=String(err.stack||err);console.error(report.error);process.exitCode=1;
} finally {
  await browser?.close();await app?.close();
  writeFileSync(join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n');
  rmSync(scratch,{recursive:true,force:true});
  console.log(report.outcome+' '+evidence);
}
