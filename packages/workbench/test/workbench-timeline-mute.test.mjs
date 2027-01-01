import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { createWorkbench as realWorkbench } from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=', 'base64');

// 8000Hz 8bit 单声道静音 WAV（与 workbench-timeline-playback 同款手工封装）。
function wav(seconds) {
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
  return audio;
}

// 只起服务；浏览器由用例自备并经 setBrowser 登记，收尾钩子先关浏览器再关服务，
// 避免 server.close 等待浏览器 keepalive 连接（after 钩子按注册顺序执行）。
async function boot(t, projects) {
  const tmp = await mkdtemp(join(tmpdir(), 'timeline-mute-'));
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE = '1';
  const wb = createWorkbench({projectsRoot: projects, dbPath: join(tmp, 'absent.sqlite'), port: 0});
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

// 受管音轨状态：按素材编号找 .timeline-preview 里的 audio，核对 paused 与 muted。
const audioState = (page, key) => page.evaluate(id => {
  const el = [...document.querySelectorAll('.timeline-preview audio')].find(a => typeof a.src === 'string' && a.src.includes(id));
  return el ? {paused: el.paused, muted: el.muted, time: el.currentTime} : null;
}, key);

async function expectPlaying(page, key, label) {
  const state = await waitFor(() => audioState(page, key), state => state && !state.paused, `${label}应正在播放`);
  return state;
}

async function waitFor(get, ok, message) {
  for (let i = 0; i < 20; i++) {
    const value = await get();
    if (ok(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`${message}（最后状态 ${JSON.stringify(await get())}）`);
}

const muteButton = (page, key) => page.locator(`[data-focus="mute-${key}"]`);

test('配音与配乐各有独立可键盘触达的静音按钮：切镜、定位、暂停恢复、缓冲保留静音且不影响其他轨', async t => {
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
  await writeFile(join(dir, 'assets', 'a.png'), PNG_1PX);
  await writeFile(join(dir, 'assets', 'b.png'), PNG_1PX);
  await writeFile(join(dir, 'assets', 'voice.wav'), wav(15));
  await writeFile(join(dir, 'assets', 'bgm.wav'), wav(12));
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
    if (!['GET', 'HEAD'].includes(req.method())) writes.push(req.method());
    if (!req.url().startsWith(origin)) writes.push('外部请求');
  });
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  const assetId = name => Buffer.from(`${issue}/制作/assets/${name}`, 'utf8').toString('base64url');
  const voiceId = assetId('voice.wav'), bgmId = assetId('bgm.wav');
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
  const voiceWhilePlaying = await expectPlaying(page, voiceId, '静音的配音仍应走时');
  assert.equal(voiceWhilePlaying.muted, true, '配音元素应被静音');
  const bgmState = await expectPlaying(page, bgmId, '静音配音不得影响配乐');
  assert.equal(bgmState.muted, false, '配乐应保持有声');

  // ── 3 · 切镜（下一镜）：静音保留 ──
  await page.locator('.sb-transport').getByRole('button', {name: '下一镜'}).click();
  await waitForHead(page, 4, 4.2, 2, '下一镜应定位到第 4 秒');
  await page.locator('.timeline-play').click();
  await waitForHead(page, 4.3, 5.6, 3, '切镜后应可续播');
  assert.equal((await audioState(page, voiceId)).muted, true, '切镜后配音应保持静音');
  assert.equal((await audioState(page, bgmId)).muted, false, '切镜后配乐应保持有声');

  // ── 4 · 定位（方向键）：静音保留 ──
  await page.locator('.timeline-play').click();
  await waitPaused(page);
  await page.getByRole('slider', {name: '播放头'}).focus();
  await page.keyboard.press('Home');
  assert.equal(await headOf(page), 0);
  await page.locator('.timeline-play').click();
  await waitForHead(page, 0.3, 1.6, 3, '回起点续播');
  assert.equal((await audioState(page, voiceId)).muted, true, '定位后配音应保持静音');
  assert.equal((await audioState(page, bgmId)).muted, false, '定位后配乐应保持有声');

  // ── 5 · 暂停恢复：静音保留 ──
  await page.locator('.timeline-play').click();
  await waitPaused(page);
  const pausedVoice = await audioState(page, voiceId);
  assert.equal(pausedVoice.muted, true, '暂停时配音应保持静音');
  assert.equal(pausedVoice.paused, true, '暂停应停声');
  await page.locator('.timeline-play').click();
  const resumedVoice = await expectPlaying(page, voiceId, '恢复后配音应继续');
  assert.equal(resumedVoice.muted, true, '恢复后配音应保持静音');

  // ── 6 · 缓冲：加载中保持静音，恢复后续播 ──
  await page.evaluate(id => {
    const el = [...document.querySelectorAll('.timeline-preview audio')].find(a => typeof a.src === 'string' && a.src.includes(id));
    Object.defineProperty(el, 'readyState', {configurable: true, value: HTMLMediaElement.HAVE_CURRENT_DATA});
  }, voiceId);
  await page.locator('.timeline-preview--loading .timeline-preview-note', {hasText: '加载中…'}).waitFor({timeout: 1500});
  assert.equal((await audioState(page, voiceId)).muted, true, '缓冲中配音应保持静音');
  const frozen = await headOf(page);
  await page.waitForTimeout(400);
  assert.equal(await headOf(page), frozen, '缓冲应停表');
  await page.evaluate(id => {
    const el = [...document.querySelectorAll('.timeline-preview audio')].find(a => typeof a.src === 'string' && a.src.includes(id));
    delete el.readyState;
  }, voiceId);
  await waitForHead(page, frozen + 0.2, frozen + 2.4, 3, '缓冲恢复后应续播');
  assert.equal((await audioState(page, voiceId)).muted, true, '缓冲恢复后配音应保持静音');

  // ── 7 · 静音配乐：两轨互不影响，取消互不联动 ──
  await page.locator('.timeline-play').click();
  await waitPaused(page);
  await muteButton(page, 'bgm').click();
  assert.equal(await muteButton(page, 'bgm').getAttribute('aria-pressed'), 'true');
  await page.locator('.timeline-play').click();
  await waitForHead(page, frozen + 0.2, frozen + 2.4, 3, '两轨静音后应可播放');
  assert.equal((await audioState(page, voiceId)).muted, true, '配音应保持静音');
  assert.equal((await audioState(page, bgmId)).muted, true, '配乐应被静音');
  await muteButton(page, 'voice').click(); // 取消配音静音
  assert.equal((await audioState(page, voiceId)).muted, false, '取消配音静音应立即生效');
  assert.equal((await audioState(page, bgmId)).muted, true, '取消配音静音不得联动配乐');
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
  assert.equal((await audioState(page, bgmId)).muted, true, '重开后配乐应仍静音');
  assert.equal((await audioState(page, voiceId)).muted, false, '重开后配音应仍有声');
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
    await writeFile(join(dir, 'assets', 'a.png'), PNG_1PX);
    if (withVoice) await writeFile(join(dir, 'assets', 'voice.wav'), wav(2));
    if (withBgm) await writeFile(join(dir, 'assets', 'bgm.wav'), wav(2));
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
  const voiceId = Buffer.from(`${full}/制作/assets/voice.wav`, 'utf8').toString('base64url');
  const bgmId = Buffer.from(`${full}/制作/assets/bgm.wav`, 'utf8').toString('base64url');
  assert.equal((await audioState(page, voiceId)).muted, true, '重播后配音应保持静音');
  assert.equal((await audioState(page, bgmId)).muted, true, '重播后配乐应保持静音');
});
