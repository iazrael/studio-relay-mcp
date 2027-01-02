import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';
import {projectWrite} from './playback-test-fixture.mjs';

test('真实工作台只读时间轴：跨镜、切换保护、手机返回', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'timeline-test-'));
  t.after(() => rm(tmp, {recursive:true, force:true}));
  const projects = join(tmp, 'projects'), issue = '第10期-时间轴测试', dir = join(projects, issue, '制作');
  await mkdir(join(dir, 'assets'), {recursive:true});
  const draft = {shots:[{id:'s1',start:0,end:4,source:'assets/a.png'},{id:'s2',start:4,end:8,source:'assets/missing.mp4'}], captions:[{start:3,end:7,text:'跨镜字幕'}]};
  const project = {shots:[{id:'s1',start:0,end:4,flow:{duration_seconds:6}},{id:'s2',start:4,end:8,flow:{duration_seconds:4}}],voiceover:'assets/voice.wav',bgm:'assets/voice.wav'};
  const audio = Buffer.alloc(44 + 120000, 128); audio.write('RIFF',0); audio.writeUInt32LE(audio.length-8,4); audio.write('WAVEfmt ',8); audio.writeUInt32LE(16,16); audio.writeUInt16LE(1,20); audio.writeUInt16LE(1,22); audio.writeUInt32LE(8000,24); audio.writeUInt32LE(8000,28); audio.writeUInt16LE(1,32); audio.writeUInt16LE(8,34); audio.write('data',36); audio.writeUInt32LE(120000,40);
  await writeFile(join(dir,'draft.json'), JSON.stringify(draft));
  await writeFile(join(dir,'project.json'), JSON.stringify(project));
  await writeFile(join(dir,'assets','voice.wav'), audio);
  await writeFile(join(dir,'assets','a.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=', 'base64'));
  const duplicateDir = join(projects, '第11期-重号', '制作');
  await mkdir(duplicateDir, {recursive:true});
  const duplicateDraft = JSON.stringify({shots:[{id:'same',start:0,end:4},{id:'same',start:4,end:8}],captions:[]});
  await writeFile(join(duplicateDir,'draft.json'),duplicateDraft);
  const files = ['draft.json','project.json','assets/voice.wav','assets/a.png'];
  const before = await Promise.all(files.map(f => readFile(join(dir,f))));
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE = '1';
  const wb = createWorkbench({projectsRoot:projects,port:0}); await wb.start();
  t.after(async () => { await wb.close(); if (previous === undefined) delete process.env.STUDIO_WORKBENCH_WRITE; else process.env.STUDIO_WORKBENCH_WRITE = previous; });
  const origin = `http://127.0.0.1:${wb.server.address().port}`;
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  const writes = []; page.on('request', req => { if (projectWrite(req)) writes.push(req.method()); if (!req.url().startsWith(origin)) writes.push('外部请求'); });
  await page.goto(`${origin}/storyboard.html?project=${encodeURIComponent(issue)}`);
  await page.locator('#shot-list button').first().waitFor();
  await showTimeline(page);
  await page.getByText('跨镜字幕', {exact:true}).last().waitFor();
  assert.equal(await page.locator('.timeline-captions .timeline-clip').count(),1);
  await page.getByText('配音超出画面', {exact:false}).waitFor();
  await page.locator('.timeline-bgm .timeline-clip').waitFor();
  assert.match(await page.locator('.timeline-bgm .timeline-clip').getAttribute('title'), /0–8 秒/);
  assert.equal(await page.locator('.timeline-picture img').count(), 1);
  assert.match(await page.locator('.timeline-picture .timeline-clip').nth(1).textContent(), /缺媒体/);
  assert.match(await page.locator('.timeline-picture .timeline-clip').nth(1).getAttribute('title'), /4–8/);
  await page.getByRole('button',{name:'草稿预排',exact:true}).click();
  assert.match(await page.locator('.timeline-picture .timeline-clip').nth(1).getAttribute('title'), /6–10/);
  await page.getByRole('slider', {name:'播放头'}).focus();
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  assert.equal(await page.getByRole('slider', {name:'播放头'}).getAttribute('aria-valuenow'), '2');
  await page.keyboard.press('Home');
  await page.locator('.timeline-close').click();
  await page.locator('#f-prompt').fill('保留输入');
  await showTimeline(page);
  await page.locator('.timeline-picture .timeline-clip').nth(1).click();
  await page.locator('#discard-cancel').click();
  assert.equal(await page.locator('#f-prompt').inputValue(),'保留输入');
  assert.match(await page.locator('.timeline-note').last().textContent(), /^0\.0 秒/);
  await page.screenshot({path:'/tmp/workbench-timeline-desktop.png'});
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:'/tmp/workbench-timeline-mobile.png'});
  await page.locator('.timeline-close').click();
  assert.equal(await page.locator('#f-prompt').inputValue(),'保留输入');
  await page.setViewportSize({width:1440,height:900});
  page.once('dialog', dialog => dialog.accept());
  await page.goto(`${origin}/storyboard.html?project=${encodeURIComponent('第11期-重号')}`);
  await page.locator('#shot-list button').nth(1).waitFor();
  await showTimeline(page);
  await page.locator('.timeline-picture .timeline-clip').nth(1).click();
  assert.equal(await page.locator('#shot-list button').nth(1).getAttribute('aria-current'), 'true');
  assert.match(await page.locator('.timeline-note').last().textContent(), /^4\.0 秒/);
  assert.equal(await readFile(join(duplicateDir,'draft.json'),'utf8'),duplicateDraft);
  assert.deepEqual(writes, []);
  assert.deepEqual(await readdir(dir), ['assets','draft.json','project.json']);
  for (const [i,f] of files.entries()) assert.deepEqual(await readFile(join(dir,f)),before[i]);
});

async function showTimeline(page) {
  if (await page.locator('#timeline').isHidden()) await page.locator('#timeline-open').click();
  await page.locator('#timeline').waitFor();
}

// Exercise the deployed CloudCLI-enabled header (the default offline fixture has
// no mode badge) and actual decoded audio, not a screenshot-only DOM template.
test('手机真实编辑：导航不挤字，原稿轨道呈现实际媒体，显示取整不改源时间', async t => {
  const base=await mkdtemp(join(tmpdir(),'storyboard-phone-')), issue='第11期-彩虹为什么不是直线';
  t.after(()=>rm(base,{recursive:true,force:true}));
  const dir=join(base,issue,'制作'),image='ep11-draw-C02-a01-三棱镜的光路演示静帧.png';
  await mkdir(join(dir,'assets'),{recursive:true});
  const browser=await chromium.launch(process.env.TEST_CHROMIUM?{executablePath:process.env.TEST_CHROMIUM}:{});t.after(()=>browser.close());
  const maker=await browser.newPage();
  const visual=await maker.evaluate(async()=>{
    const c=document.createElement('canvas');c.width=192;c.height=108;
    const g=c.getContext('2d');
    function draw(h){
      g.fillStyle='#10243c';g.fillRect(0,0,c.width,c.height);
      g.fillStyle='#9ed9df';g.beginPath();g.moveTo(78,82);g.lineTo(100,25);g.lineTo(124,82);g.fill();
      g.strokeStyle='#fff5cc';g.lineWidth=2;g.beginPath();g.moveTo(0,65);g.lineTo(91,54);g.stroke();
      for(let i=0;i<6;i++){g.strokeStyle='hsl('+((h+i*32)%360)+' 88% 70%)';g.beginPath();g.moveTo(110,54);g.lineTo(192,28+i*9);g.stroke();}
    }
    draw(5);
    const png=c.toDataURL('image/png').split(',')[1],stream=c.captureStream(12),rec=new MediaRecorder(stream,{mimeType:'video/webm'});
    const chunks=[];rec.ondataavailable=e=>chunks.push(e.data);
    const stopped=new Promise(ok=>rec.onstop=ok);
    rec.start();for(let i=0;i<7;i++){draw(i*3);await new Promise(ok=>setTimeout(ok,90));}
    rec.stop();await stopped;stream.getTracks().forEach(t=>t.stop());
    return {png,webm:btoa(String.fromCharCode(...new Uint8Array(await new Blob(chunks).arrayBuffer())))};
  });
  await maker.close();
  const movie='ep11-flow-棱镜与光线在折射后穿过镜头的运动实验.webm';
  await writeFile(join(dir,'assets',movie),Buffer.from(visual.webm,'base64'));
  const openShot={id:'shot-01',start:0,end:7.06,source:'assets/'+movie};
  const exact=14.12001-7.06;
  await writeFile(join(dir,'draft.json'),JSON.stringify({shots:[openShot,{id:'shot-02',start:7.06,end:14.12001,source:'assets/'+image}]}));
  await writeFile(join(dir,'project.json'),JSON.stringify({shots:[openShot,{id:'shot-02',start:7.06,end:14.12001}],voiceover:'assets/ep11-原稿旁白.wav'}));
  await writeFile(join(dir,'assets',image),Buffer.from(visual.png,'base64'));
  // PCM with silence then a calibration pulse; ensures the canvas comes from actual samples.
  const samples=14*8000,wav=Buffer.alloc(44+samples,128);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(8000,28);
  wav.writeUInt16LE(1,32);wav.writeUInt16LE(8,34);wav.write('data',36);wav.writeUInt32LE(samples,40);
  for(let i=samples/2;i<samples;i++)wav[44+i]=i%32<16?224:32;
  await writeFile(join(dir,'assets','ep11-原稿旁白.wav'),wav);
  const previous=process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE='1';
  // Write permission is captured on server creation, not on first request.
  const writable=createWorkbench({projectsRoot:base,port:0,cloudCLI:{connect:async()=>'视觉测试：上游离线'}});
  if(previous===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=previous;
  await writable.start();t.after(()=>writable.close());
  const origin='http://127.0.0.1:'+writable.server.address().port;
  const page=await browser.newPage({viewport:{width:393,height:852},deviceScaleFactor:1,isMobile:true,hasTouch:true});
  await page.goto(origin+'/storyboard.html?project='+encodeURIComponent(issue));
  await page.locator('#shot-list button').first().waitFor();
  const header=()=>page.locator('.topbar').evaluate(e=>{
    const visible=[...e.querySelectorAll('a,button,summary')].filter(x=>x.offsetWidth&&x.offsetHeight);
    return {height:e.offsetHeight,controls:visible.map(x=>({id:x.id||x.tagName,width:x.offsetWidth,height:x.offsetHeight,scroll:x.scrollWidth})),overflow:document.documentElement.scrollWidth>innerWidth};
  });
  const compact=async()=>{
    const h=await header();
    if(process.env.STUDIO_UI_SCREENS)console.log('phone nav',h);
    assert.ok(h.height<=54&&!h.overflow,JSON.stringify(h));
    for(const x of h.controls)assert.ok(x.width>=44&&x.height>=44&&x.height<=48&&x.scroll<=x.width+1,JSON.stringify(x));
  };
  const shots=process.env.STUDIO_UI_SCREENS;
  if(shots){await mkdir(shots,{recursive:true});await page.screenshot({path:join(shots,'list.png')});}
  await compact();assert.match(await page.locator('#shot-list').innerText(),/7\.06 秒/);
  await page.locator('#shot-list button').nth(1).click();
  await compact();assert.equal(await page.locator('#f-duration').inputValue(),'7.06');
  if(shots)await page.screenshot({path:join(shots,'detail.png')});
  const put=page.waitForRequest(r=>r.method()==='PUT'&&r.url().includes('storyboard-draft'));
  await page.locator('#f-narration').fill('只改文字，不改变剪辑点。');
  await page.locator('#save').click();
  const body=(await put).postDataJSON();
  assert.equal(body.doc.shots[1].duration,exact,'保存文案不应按显示精度截断原稿时长');
  await showTimeline(page);await compact();
  await page.waitForFunction(()=>[...document.querySelectorAll('.timeline-picture img')].every(i=>i.complete&&i.naturalWidth>0));
  assert.equal(await page.locator('.timeline-picture video').count(),0,'轨道缩略图不得挂载 video 播放器');
  await page.locator('.timeline-picture .timeline-clip').first().click();
  await page.waitForFunction(()=>{
    const v=document.querySelector('.timeline-preview video');
    if(!v || v.readyState<2 || v.videoWidth!==192)return false;
    const c=document.createElement('canvas');c.width=192;c.height=108;
    const g=c.getContext('2d');g.drawImage(v,0,0,192,108);
    return g.getImageData(100,68,1,1).data[1]>100;
  });
  assert.equal(await page.locator('video').count(),1,'整页同时只允许 1 个活跃 video 播放器');
  await page.locator('.timeline-voice canvas').scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>{
    const c=document.querySelector('.timeline-voice canvas');if(!c)return false;
    const a=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
    const peak=x=>{let count=0;for(let y=0;y<c.height;y++)if(a[(y*c.width+x)*4+3])count++;return count;};
    return peak(Math.floor(c.width*.7/2)*2)>peak(Math.floor(c.width*.2/2)*2)+3;
  });
  if(shots)await page.screenshot({path:join(shots,'timeline.png')});
});
