import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';

test('连续流实际工作台：素材段、空档、暂停定位、静音换混音、原稿草稿和可截图诊断', {timeout:90_000},async t=>{
  const tmp=await mkdtemp(join(tmpdir(),'unified-preview-ui-'));
  const project='第01期-连续预览',base=join(tmp,'projects',project,'制作'),assets=join(base,'assets');
  const ff=process.env.FFMPEG??'ffmpeg';
  await mkdir(assets,{recursive:true});
  execFileSync(ff,['-v','error','-f','lavfi','-i','color=red:s=108x192:r=24:d=2','-c:v','libx264','-pix_fmt','yuv420p',join(assets,'a.mp4')]);
  execFileSync(ff,['-v','error','-f','lavfi','-i','color=blue:s=108x192','-frames:v','1',join(assets,'b.png')]);
  // Synthetic tones provide independent measurable audio tracks, no external media.
  for(const [name,freq] of [['voice',440],['bgm',880]])execFileSync(ff,['-v','error','-f','lavfi','-i','sine=frequency='+freq+':duration=8','-c:a','pcm_s16le',join(assets,name+'.wav')]);
  const data={shots:[{id:'s1',start:0,end:2,source:'assets/a.mp4'},{id:'s2',start:3,end:6,source:'assets/b.png'}],
    captions:[{start:3,end:5,text:'跨段字幕'}],voiceover:'assets/voice.wav',bgm:'assets/bgm.wav'};
  const original=JSON.stringify(data);
  await writeFile(join(base,'project.json'),original);await writeFile(join(base,'draft.json'),original);
  let wb,browser;t.after(async()=>{await browser?.close();await wb?.close();await rm(tmp,{recursive:true,force:true});});
  wb=createWorkbench({projectsRoot:join(tmp,'projects'),port:0,legacyFixtureStatic:false,staticDir:fileURLToPath(new URL('../frontend/dist',import.meta.url))});
  await wb.start();
  browser=await chromium.launch(process.env.TEST_CHROMIUM?{executablePath:process.env.TEST_CHROMIUM}:{});
  const page=await browser.newPage({viewport:{width:393,height:852}}),origin='http://127.0.0.1:'+wb.server.address().port;
  const jobs=[],unexpected=[];
  page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/timeline-preview?'))jobs.push(r.postDataJSON());else if(!['GET','HEAD','DELETE'].includes(r.method()))unexpected.push(r.url());});
  await page.route(u=>u.pathname.endsWith('/timeline-preview'),async route=>{
    if(route.request().method()==='POST'&&jobs.length===1){const response=await route.fetch();await new Promise(r=>setTimeout(r,700));return route.fulfill({response});}
    return route.continue();
  });
  await page.goto(origin+'/storyboard.html?project='+encodeURIComponent(project)+'#timeline');
  await page.locator('.timeline-play').waitFor();await page.locator('.timeline-voice .timeline-clip').waitFor();
  const play=page.locator('.timeline-play'),video=page.locator('.timeline-preview--continuous video'),head=()=>page.locator('.timeline-ruler').evaluate(x=>+x.getAttribute('aria-valuenow'));
  await play.click();await page.waitForTimeout(150);await play.click();
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('.timeline-preview--continuous video').count(),0,'准备期间点击暂停，迟到的任务完成不能自动播放');
  await play.click();await video.waitFor({timeout:60000});
  await page.waitForFunction(()=>{const v=document.querySelector('.timeline-preview--continuous video');return v?.currentTime>.35&&!v.paused;},{},{timeout:30000});
  const firstUrl=await video.evaluate(v=>v.currentSrc),firstNode=await video.elementHandle();
  assert.match(firstUrl,/timeline-preview\/[a-f0-9]{64}\/media\?/);
  assert.equal(await page.locator('.timeline-preview audio').count(),0);
  assert.equal(await page.locator('.timeline-preview video').count(),1);
  // Pause from the actual toolbar and seek using the existing accessibility path.
  await play.click();const paused=await head();await page.waitForTimeout(400);
  assert.ok(Math.abs(await head()-paused)<.06);assert.equal(await video.evaluate(v=>v.paused),true);
  await page.locator('.timeline-ruler').focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowLeft');
  const sought=await head();assert.ok(sought>=paused+.8);
  await play.click();await page.waitForFunction(n=>document.querySelector('.timeline-preview--continuous video')?.currentTime>n+.12,sought,{timeout:6000}).catch(async e=>{
    const debug=await page.evaluate(async()=>({v:[...document.querySelectorAll('.timeline-preview video')].map(v=>({time:v.currentTime,ready:v.readyState,paused:v.paused,seeking:v.seeking,ended:v.ended})),label:document.querySelector('.timeline-preview-label')?.textContent}));
    t.diagnostic('seek failure '+JSON.stringify({sought,v:debug.v,label:debug.label}));throw e;
  });
  assert.equal(await firstNode.evaluate(x=>x===document.querySelector('.timeline-preview--continuous video')),true,'暂停和定位复用一条媒体流');
  assert.equal(jobs.length,1,'同一时间轴连续播放、暂停、定位只提交一个生成任务');
  // Mute BGM during playback; new mix must use a new cache URL, never retain a second decoder.
  await page.locator('.timeline-settings-toggle').click();
  const before=await head();
  await page.getByRole('button',{name:'静音配乐轨',exact:true}).click();
  await page.waitForFunction(old=>{const v=document.querySelector('.timeline-preview--continuous video');return v?.currentSrc&&v.currentSrc!==old&&!v.paused;},firstUrl,{timeout:30000});
  assert.equal(await firstNode.evaluate(x=>x.isConnected),false);
  assert.ok(await head()>=before-.2,'换混音后保留时间码');
  assert.equal(await page.locator('.timeline-preview video').count(),1);
  assert.equal(jobs.length,2);
  assert.equal(jobs[1].mute.bgm,true);
  const mixHandle=await video.elementHandle();
  await page.waitForFunction(()=>document.querySelector('.timeline-preview--continuous video')?.currentTime>3.25);
  assert.equal(await mixHandle.evaluate(v=>v===document.querySelector('.timeline-preview--continuous video')),true,'过空档切到图片镜头仍是一条流');
  assert.match(await page.locator('.timeline-preview-caption').innerText(),/跨段字幕/);
  await page.waitForFunction(()=>document.querySelector('.timeline-preview--continuous video')?.currentTime>6.25,{},{timeout:12000});
  assert.match(await page.locator('.timeline-preview-label').innerText(),/画面已结束，配音继续/);
  assert.equal(await mixHandle.evaluate(v=>v===document.querySelector('.timeline-preview--continuous video')),true,'片尾配音超出画面仍由单流继续');
  await play.click();
  const settings=page.locator('.timeline-settings-toggle');
  if(await settings.getAttribute('aria-expanded')!=='true')await settings.click();
  const report=page.locator('.timeline-settings .playback-report');await report.locator('summary').click();
  // The summary shows the actual continuous engine, not just a successful request.
  assert.match(await report.locator('.playback-summary').innerText(),/连续视频/);
  const dl=page.waitForEvent('download');await report.getByRole('button',{name:'下载诊断'}).click();
  const trace=JSON.parse(await readFile(await (await dl).path(),'utf8'));
  assert.ok(trace.events.some(e=>e.type==='timeline.sample'&&e.backend==='unified-mp4'&&Number.isFinite(e.video?.current)));
  assert.ok(trace.events.some(e=>e.type==='preview.ready'));
  const sample=trace.events.findLast(e=>e.type==='timeline.sample'&&e.backend==='unified-mp4'&&e.video);
  t.diagnostic(JSON.stringify({attempts:trace.attempts,preparation:trace.events.filter(e=>e.type==='preview.ready').map(e=>({ms:e.durationMs,cached:e.cached})),
    last:{head:sample?.head,mediaTime:sample?.video?.current,frames:sample?.video?.frames,dropped:sample?.video?.dropped}}));
  if(process.env.PREVIEW_REPORT_JSON)await writeFile(process.env.PREVIEW_REPORT_JSON,JSON.stringify(trace,null,2));
  if(process.env.PREVIEW_REPORT_SCREENSHOT)await page.screenshot({path:process.env.PREVIEW_REPORT_SCREENSHOT});
  await page.getByRole('button',{name:'草稿预排',exact:true}).click();
  await play.click();await video.waitFor({timeout:30000});await page.waitForFunction(()=>document.querySelector('.timeline-preview--continuous video')?.readyState>=2,{},{timeout:30000});
  assert.ok(jobs.some(j=>j.mode==='draft'&&j.doc?.shots?.length===2),'草稿通过内存文档构建预览，不需要先保存');
  // Losing a status response after accepted preparation must release the
  // known server owner rather than strand the single queue on the old mix.
  let cancelReleased=false,failPoll=true;
  await page.route(u=>/\/timeline-preview\/[a-f0-9]{64}$/.test(u.pathname),async route=>{
    if(route.request().method()==='DELETE'){
      await new Promise(r=>setTimeout(r,350));cancelReleased=true;return route.continue();
    }
    if(failPoll&&route.request().method()==='GET')return route.fulfill({status:503,json:{error:{code:'PREVIEW_UNAVAILABLE',message:'模拟状态读取中断'}}});
    return route.continue();
  });
  if(await settings.getAttribute('aria-expanded')!=='true')await settings.click();
  const cancelled=page.waitForRequest(r=>r.method()==='DELETE'&&/\/timeline-preview\/[a-f0-9]{64}$/.test(new URL(r.url()).pathname));
  await page.getByRole('button',{name:'静音配音轨',exact:true}).click();
  await cancelled;
  await page.getByRole('button',{name:'重试',exact:true}).waitFor({timeout:10000});
  assert.equal(await page.locator('.timeline-preview--continuous video').count(),0);
  assert.match(await page.locator('.timeline-note--alert').innerText(),/预览服务暂不可用/);
  if(await settings.getAttribute('aria-expanded')!=='true')await settings.click();
  const failedReport=page.locator('.timeline-settings .playback-report');
  if(!await failedReport.evaluate(n=>n.open))await failedReport.locator('summary').click();
  const failedDownload=page.waitForEvent('download');await failedReport.getByRole('button',{name:'下载诊断'}).click();
  const failedTrace=JSON.parse(await readFile(await (await failedDownload).path(),'utf8'));
  assert.ok(failedTrace.incidents.some(e=>e.type==='preview.error'&&e.error==='PREVIEW_UNAVAILABLE'));
  // Same content cache id can be re-registered immediately; wait for the
  // old DELETE before POST, or its delayed cancellation may cancel the new run.
  failPoll=false;
  const retryPost=page.waitForRequest(r=>r.method()==='POST'&&r.url().includes('/timeline-preview?'));
  await page.getByRole('button',{name:'重试',exact:true}).click();await retryPost;
  assert.equal(cancelReleased,true,'retry waits for pending DELETE');
  await page.waitForFunction(()=>document.querySelector('.timeline-preview--continuous video')?.readyState>=2,{},{timeout:30000});
  assert.deepEqual(unexpected,[]);
  assert.equal(await readFile(join(base,'project.json'),'utf8'),original);assert.equal(await readFile(join(base,'draft.json'),'utf8'),original);
  assert.deepEqual((await readdir(base)).sort(),['assets','draft.json','project.json']);
});
