import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';
import {decodedMix,mixedVideo} from './playback-mix-evidence.mjs';
import {execFileSync} from 'node:child_process';

const image=(path,color='red')=>execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-f','lavfi','-i',`color=${color}:s=108x192`,'-frames:v','1',path]);

// Distinct calibration tones for the two tracks (not music).
function wav(seconds,freq) {
  const data = Math.round(seconds * 8000);
  const audio = Buffer.alloc(44 + data, 128);
  audio.write('RIFF', 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(8000, 24);
  audio.writeUInt32LE(8000, 28);
  audio.writeUInt16LE(1, 32);
  audio.writeUInt16LE(8, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(data, 40);
  for(let i=0;i<data;i++)audio[44+i]=128+Math.round(64*Math.sin(2*Math.PI*freq*i/8000));
  return audio;
}

// 只起服务；浏览器由用例自备并经 setBrowser 登记，收尾钩子先关浏览器再关服务，
// 避免 server.close 等待浏览器 keepalive 连接（after 钩子按注册顺序执行）。
async function boot(t, projects) {
  const tmp = await mkdtemp(join(tmpdir(), 'timeline-mute-'));
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE = '1';
  const wb = createWorkbench({projectsRoot: projects, port: 0});
  await wb.start();
  let browser;
  t.after(async () => {
    if (browser) await browser.close();
    await wb.close();
    if (previous === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
    else process.env.STUDIO_WORKBENCH_WRITE = previous;
  });
  t.after(() => rm(tmp, {recursive: true, force: true}));
  return {origin: `http://127.0.0.1:${wb.server.address().port}`, setBrowser: b => { browser = b; }};
}

async function showTimeline(page) {
  if (await page.locator('#timeline').isHidden()) await page.locator('#timeline-open').click();
  await page.locator('.timeline-clock b').waitFor();
}

const headOf = page => page.evaluate(() => {
  const match = /^(\d+):(\d+)\.(\d)$/.exec(document.querySelector('.timeline-clock b')?.textContent ?? '');
  return match ? Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 10 : -1;
});

async function waitForHead(page, min, max, within, label = '播放头') {
  try {
    await page.waitForFunction(([lo, hi]) => {
      const match = /^(\d+):(\d+)\.(\d)$/.exec(document.querySelector('.timeline-clock b')?.textContent ?? '');
      if (!match) return false;
      const head = Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 10;
      return head >= lo && head < hi;
    }, [min, max], {timeout: Math.round(within * 1000) + 6000, polling: 120});
  } catch {
    throw new Error(`${label}未在 ${within} 秒内进入 [${min}, ${max})，当前时间码解析为 ${await headOf(page)}`);
  }
}

const waitPaused = page => page.waitForFunction(() => {
  const text = document.querySelector('.timeline-play')?.textContent ?? '';
  return text.includes('播放') && !text.includes('暂停');
}, null, {timeout: 4000, polling: 100});

// The unified player has one mixed video. Verify real decoded frequency bands
// in its served bytes; the browser state alone cannot prove mute semantics.
async function assertMix(page,voice,bgm){
  const mix=await decodedMix(page),a=mix.amplitude(440,.2,.5),b=mix.amplitude(880,.2,.5);
  assert.ok(voice?a>.008:a<.0015,`配音频段 ${a} vs expected ${voice}`);
  assert.ok(bgm?b>.004:b<.0015,`配乐频段 ${b} vs expected ${bgm}`);
  return mix.url;
}

const muteButton = (page, key) => page.locator(`[data-focus="mute-${key}"]`);

test('配音与配乐各有独立可键盘触达的静音按钮：切镜、定位、暂停恢复、等待新混音保留静音且不影响其他轨', {timeout:90000}, async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'timeline-mute-fixture-'));
  t.after(() => rm(tmp, {recursive: true, force: true}));
  const projects = join(tmp, 'projects');
  const issue = '第20期-静音主流程';
  const dir = join(projects, issue, '制作');
  await mkdir(join(dir, 'assets'), {recursive: true});
  const draft = {
    shots: [
      {id: 's1', start: 0, end: 4, source: 'assets/a.png'},
      {id: 's2', start: 4, end: 8, source: 'assets/b.png'},
    ],
    captions: [{start: 3, end: 7, text: '跨镜字幕'}],
  };
  const project = {shots: [{id: 's1', start: 0, end: 4}, {id: 's2', start: 4, end: 8}], voiceover: 'assets/voice.wav', bgm: 'assets/bgm.wav'};
  await writeFile(join(dir, 'draft.json'), JSON.stringify(draft));
  await writeFile(join(dir, 'project.json'), JSON.stringify(project));
  image(join(dir, 'assets', 'a.png'));
  image(join(dir, 'assets', 'b.png'),'blue');
  await writeFile(join(dir, 'assets', 'voice.wav'), wav(15,440));
  await writeFile(join(dir, 'assets', 'bgm.wav'), wav(12,880));
  const snapshots = new Map();
  for (const name of ['draft.json', 'project.json', 'assets/a.png', 'assets/b.png', 'assets/voice.wav', 'assets/bgm.wav']) {
    snapshots.set(name, await readFile(join(dir, name)));
  }
  const {origin, setBrowser} = await boot(t, projects);
  const browser = await chromium.launch();
  setBrowser(browser);
  const context = await browser.newContext({viewport: {width: 1440, height: 900}});
  const page = await context.newPage();
  const writes = [];
  page.on('request', req => {
    const path=new URL(req.url()).pathname;
    if (!['GET','HEAD'].includes(req.method())&&!((req.method()==='POST'&&/\/timeline-preview$/.test(path))||(req.method()==='DELETE'&&/\/timeline-preview\/[a-f0-9]{64}$/.test(path)))) writes.push(req.method());
    if (!req.url().startsWith(origin)) writes.push('外部请求');
  });
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.goto(`${origin}/storyboard.html?project=${encodeURIComponent(issue)}`);
  await page.locator('#shot-list button').first().waitFor();
  await showTimeline(page);
  await page.locator('.timeline-voice .timeline-clip').waitFor();

  // ── 1 · 两个独立按钮：默认未静音、可键盘到达、Enter 触发 ──
  assert.equal(await page.locator('.timeline-mute .btn').count(), 2, '配音与配乐应各有静音按钮');
  assert.equal(await muteButton(page, 'voice').getAttribute('aria-pressed'), 'false');
  assert.equal(await muteButton(page, 'bgm').getAttribute('aria-pressed'), 'false');
  assert.equal(await muteButton(page, 'voice').getAttribute('aria-label'), '静音配音轨');
  assert.equal(await muteButton(page, 'bgm').getAttribute('aria-label'), '静音配乐轨');
  await page.locator('.timeline-play').focus();
  await page.keyboard.press('Tab'); // 原稿
  await page.keyboard.press('Tab'); // 草稿预排
  await page.keyboard.press('Tab'); // 静音配音轨
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.focus), 'mute-voice', 'Tab 应能到达静音按钮');
  await page.keyboard.press('Enter');
  assert.equal(await muteButton(page, 'voice').getAttribute('aria-pressed'), 'true', 'Enter 应切换配音静音');
  await muteButton(page, 'voice').focus();
  await page.keyboard.press(' '); // 原生按钮空格触发，不得被时间轴播放快捷键拦截
  assert.equal(await muteButton(page, 'voice').getAttribute('aria-pressed'), 'false', '空格应取消配音静音');
  await page.keyboard.press(' '); // 留在静音态，供下一段播放核对

  // ── 2 · 播放中静音配音：配音哑、配乐照常 ──
  assert.equal(await muteButton(page, 'voice').getAttribute('aria-pressed'), 'true');
  await page.locator('.timeline-play').click();
  await waitForHead(page, 1, 2.4, 3, '应进入播放');
  const url=await assertMix(page,false,true);
  // ── 切镜、定位、暂停/恢复: the actual mix must remain the same.
  await page.locator('.sb-transport').getByRole('button',{name:'下一镜'}).click();
  await waitForHead(page,4,4.2,2,'下一镜定位');
  await page.locator('.timeline-play').click();
  await waitForHead(page,4.3,5.6,3,'切镜续播');
  assert.equal(await assertMix(page,false,true),url);
  await page.locator('.timeline-play').click();await waitPaused(page);
  assert.equal(await mixedVideo(page).evaluate(v=>v.paused),true);
  await page.getByRole('slider',{name:'播放头'}).focus();await page.keyboard.press('Home');
  assert.equal(await headOf(page),0);
  await page.locator('.timeline-play').click();
  await waitForHead(page,.3,1.6,3,'定位后续播');
  assert.equal(await assertMix(page,false,true),url);
  // Mute while playing: the old mixed media must stop immediately; the replacement brings
  // precisely the requested mix, not the previously cached one.
  let release, requested;
  const hold=new Promise(resolve=>{release=resolve;});t.after(release);
  const requestSeen=new Promise(resolve=>{requested=resolve;});
  const holdMix=async route=>{
    if(route.request().method()!=='POST')return route.continue();
    requested();await hold;await route.continue();
  };
  await page.route('**/timeline-preview?*',holdMix);
  await muteButton(page,'bgm').click();
  await requestSeen;
  assert.ok(await mixedVideo(page).count()===0 || await mixedVideo(page).evaluate(v=>v.paused));
  const frozen=await headOf(page);
  await page.waitForTimeout(400);
  assert.equal(await headOf(page),frozen,'等待新静音混音时不能越过当前镜头');
  release();await page.unroute('**/timeline-preview?*',holdMix);
  const silent=await assertMix(page,false,false);assert.notEqual(silent,url);
  await muteButton(page,'voice').click();
  const voice=await assertMix(page,true,false);assert.notEqual(voice,silent);
  await page.screenshot({path: '/tmp/workbench-timeline-mute-desktop.png'});

  // ── 8 · 收起再展开：本页会话内保留；重载后还原（不持久化） ──
  await page.locator('.timeline-close').click();
  await page.locator('#timeline').waitFor({state: 'hidden'});
  await page.locator('#timeline-open').click();
  await page.locator('.timeline-clock b').waitFor();
  assert.equal(await muteButton(page, 'voice').getAttribute('aria-pressed'), 'false', '收起再展开应保留配音取消静音后的状态');
  assert.equal(await muteButton(page, 'bgm').getAttribute('aria-pressed'), 'true', '收起再展开应保留配乐静音');
  await page.getByRole('slider', {name: '播放头'}).focus();
  await page.keyboard.press('Home'); // 重锚到片头，后续时间窗不依赖前段累计漂移
  await page.locator('.timeline-play').click();
  await waitForHead(page, 0.3, 1.8, 3, '再展开后应可播放');
  await assertMix(page,true,false);
  await page.locator('.timeline-play').click();
  await waitPaused(page);
  await page.reload();
  await page.locator('#shot-list button').first().waitFor();
  await showTimeline(page);
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  assert.equal(await muteButton(page, 'voice').getAttribute('aria-pressed'), 'false', '刷新后配音静音应还原');
  assert.equal(await muteButton(page, 'bgm').getAttribute('aria-pressed'), 'false', '刷新后配乐静音应还原（不持久化）');
  assert.deepEqual(writes, [], '静音切换全程不得产生写请求');
  for (const [name, bytes] of snapshots) {
    assert.deepEqual(await readFile(join(dir, name)), bytes, `${name} 不得被改写`);
  }

  // ── 9 · 手机 390×844：按钮可见可点 ──
  await page.setViewportSize({width: 390, height: 844});
  const settings=page.getByRole('button',{name:'缩放与监听',exact:true});
  assert.equal(await settings.getAttribute('aria-expanded'),'false');
  await settings.click();
  await page.screenshot({path: '/tmp/workbench-timeline-mute-mobile.png'});
  const box = await muteButton(page, 'voice').boundingBox();
  assert.ok(box && box.x >= 0 && box.y>=0 && box.y+box.height<=844 && box.width>=44 && box.height>=44 && box.x + box.width <= 390 + 1, `静音按钮应在 390 视口内（${JSON.stringify(box)}）`);
  await muteButton(page, 'voice').click();
  assert.equal(await muteButton(page, 'voice').getAttribute('aria-pressed'), 'true', '手机上应可点静音');
  await page.keyboard.press('Escape');
  assert.equal(await settings.getAttribute('aria-expanded'),'false');
  assert.equal(await settings.evaluate(e=>e===document.activeElement),true);
});

test('静音按钮边界：无音轨禁用、片尾重播保留静音、只有配音时配乐按钮禁用', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'timeline-mute-edge-'));
  t.after(() => rm(tmp, {recursive: true, force: true}));
  const projects = join(tmp, 'projects');
  const mk = async (issue, withVoice, withBgm) => {
    const dir = join(projects, issue, '制作');
    await mkdir(join(dir, 'assets'), {recursive: true});
    const draft = {shots: [{id: 's1', start: 0, end: 2, source: 'assets/a.png'}], captions: []};
    const project = {shots: [{id: 's1', start: 0, end: 2}]};
    if (withVoice) project.voiceover = 'assets/voice.wav';
    if (withBgm) project.bgm = 'assets/bgm.wav';
    await writeFile(join(dir, 'draft.json'), JSON.stringify(draft));
    await writeFile(join(dir, 'project.json'), JSON.stringify(project));
    image(join(dir, 'assets', 'a.png'));
    if (withVoice) await writeFile(join(dir, 'assets', 'voice.wav'), wav(2,440));
    if (withBgm) await writeFile(join(dir, 'assets', 'bgm.wav'), wav(2,880));
    return issue;
  };
  const full = await mk('第21期-双音轨', true, true);
  const none = await mk('第22期-无音轨', false, false);
  const voiceOnly = await mk('第23期-只有配音', true, false);
  const {origin, setBrowser} = await boot(t, projects);
  const browser = await chromium.launch();
  setBrowser(browser);
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());

  await page.goto(`${origin}/storyboard.html?project=${encodeURIComponent(none)}`);
  await page.locator('#shot-list button').first().waitFor();
  await showTimeline(page);
  assert.equal(await muteButton(page, 'voice').isDisabled(), true, '无配音时静音配音按钮应禁用');
  assert.equal(await muteButton(page, 'bgm').isDisabled(), true, '无配乐时静音配乐按钮应禁用');

  await page.goto(`${origin}/storyboard.html?project=${encodeURIComponent(voiceOnly)}`);
  await page.locator('#shot-list button').first().waitFor();
  await showTimeline(page);
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  assert.equal(await muteButton(page, 'voice').isDisabled(), false, '有配音时静音配音按钮应可用');
  assert.equal(await muteButton(page, 'bgm').isDisabled(), true, '未指定配乐时静音配乐按钮应禁用');

  await page.goto(`${origin}/storyboard.html?project=${encodeURIComponent(full)}`);
  await page.locator('#shot-list button').first().waitFor();
  await showTimeline(page);
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  await muteButton(page, 'voice').click();
  await muteButton(page, 'bgm').click();
  await page.getByRole('slider', {name: '播放头'}).focus();
  await page.keyboard.press('End');
  await page.locator('.timeline-play').click(); // 重播
  await waitForHead(page, 0.2, 1.2, 3, '重播应从零开始');
  await assertMix(page,false,false);
});
