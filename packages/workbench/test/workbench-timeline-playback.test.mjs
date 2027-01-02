import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=', 'base64');

// 8000Hz 8bit 单声道静音 WAV，时长恰好 = seconds 秒（与 workbench-timeline-ui 同款手工封装）。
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

// 视频素材不用外部文件：用浏览器 canvas + MediaRecorder 现场录一段 3 秒 webm。
async function makeWebm(browser) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      document.body.append(canvas);
      const ctx = canvas.getContext('2d');
      const recorder = new MediaRecorder(canvas.captureStream(12), {mimeType: 'video/webm'});
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      const stopped = new Promise(resolve => { recorder.onstop = resolve; });
      recorder.start(100);
      const begin = performance.now();
      while (performance.now() - begin < 3000) {
        ctx.fillStyle = `hsl(${Math.floor((performance.now() - begin) / 8) % 360} 80% 55%)`;
        ctx.fillRect(0, 0, 64, 64);
        await new Promise(requestAnimationFrame);
      }
      recorder.stop();
      await stopped;
      canvas.remove();
      const bytes = new Uint8Array(await new Blob(chunks, {type: 'video/webm'}).arrayBuffer());
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    });
  } finally {
    await page.close();
  }
}

async function showTimeline(page) {
  if (await page.locator('#timeline').isHidden()) await page.locator('#timeline-open').click();
  await page.locator('.timeline-clock b').waitFor();
}

const headOf = page => page.evaluate(() => {
  const match = /^(\d+):(\d+)\.(\d)$/.exec(document.querySelector('.timeline-clock b')?.textContent ?? '');
  return match ? Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 10 : -1;
});

// 等播放头（.timeline-clock b，格式 mm:ss.d）进入 [min, max)，within 为宽松等待秒数。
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

async function waitForHeadApprox(page, target, tolerance, timeoutMs) {
  await page.waitForFunction(([target, tolerance]) => {
    const match = /^(\d+):(\d+)\.(\d)$/.exec(document.querySelector('.timeline-clock b')?.textContent ?? '');
    if (!match) return false;
    const head = Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 10;
    return Math.abs(head - target) <= tolerance;
  }, [target, tolerance], {timeout: timeoutMs, polling: 100});
}

const previewLabel = page => page.evaluate(() => document.querySelector('.timeline-preview-label')?.textContent ?? '');
const previewText = page => page.evaluate(() => document.querySelector('.timeline-preview')?.textContent ?? '');

// 受管媒体状态：连播音视频 必须挂在文档内且 src 含素材编号（/media/<id>）才能被核对。
const mediaStates = (page, keys) => page.evaluate(ids => {
  const found = {};
  for (const media of document.querySelectorAll('.timeline-preview audio,.timeline-preview video')) {
    const id = ids.find(key => typeof media.src === 'string' && media.src.includes(key));
    if (!id) continue;
    (found[id] ??= []).push({paused: media.paused, muted: media.muted, time: media.currentTime});
  }
  return found;
}, keys);

async function expectPlaying(page, key, label) {
  try {
    await page.waitForFunction(([id]) => {
      const list = [...document.querySelectorAll('.timeline-preview audio,.timeline-preview video')].filter(m => typeof m.src === 'string' && m.src.includes(id));
      return list.length > 0 && list.some(m => !m.paused);
    }, [key], {timeout: 3000, polling: 150});
  } catch {
    throw new Error(`${label}：找不到正在播放的受管媒体（src 含 ${key}）。连播音视频 须挂在文档内并真实发声。`);
  }
}

async function expectPaused(page, key, label) {
  try {
    await page.waitForFunction(([id]) => {
      const list = [...document.querySelectorAll('.timeline-preview audio,.timeline-preview video')].filter(m => typeof m.src === 'string' && m.src.includes(id));
      return list.length === 0 || list.every(m => m.paused);
    }, [key], {timeout: 2500, polling: 150});
  } catch {
    throw new Error(`${label}：媒体应停止发声（src 含 ${key}）。`);
  }
}

// 按钮回到「播放」（非暂停、非重播）即视为已暂停。
const waitPaused = page => page.waitForFunction(() => {
  const text = document.querySelector('.timeline-play')?.textContent ?? '';
  return text.includes('播放') && !text.includes('暂停');
}, null, {timeout: 4000, polling: 100});

// 在秒尺上从 fromSec 按住拖到 toSec；midDrag 在拖到中点时回调（断言预览跟手），
// cancelWithEscape 在松手前按 Escape（取消拖动应还原原时间并保持暂停）。
async function dragRuler(page, fromSec, toSec, {midDrag, cancelWithEscape} = {}) {
  const box = await page.evaluate(() => {
    const ruler = document.querySelector('.timeline-ruler');
    const rect = ruler.getBoundingClientRect();
    return {left: rect.left, y: rect.top + rect.height / 2, width: rect.width, end: Number(ruler.getAttribute('aria-valuemax')) || 1};
  });
  const x = seconds => box.left + (seconds / box.end) * (box.width - 2) + 1;
  await page.mouse.move(x(fromSec), box.y);
  await page.mouse.down();
  await page.mouse.move(x((fromSec + toSec) / 2), box.y, {steps: 4});
  if (midDrag) await midDrag();
  await page.mouse.move(x(toSec), box.y, {steps: 4});
  if (cancelWithEscape) await page.keyboard.press('Escape');
  await page.mouse.up();
}

// 手机第一屏必须能直接看到：画面（.timeline-preview）、播放按钮、秒尺。
async function firstScreenShowsPreview(page, viewportHeight) {
  for (const selector of ['.timeline-preview', '.timeline-play', '.timeline-ruler']) {
    const box = await page.locator(selector).first().boundingBox();
    assert.ok(box, `手机首屏应能看到 ${selector}`);
    assert.ok(box.y >= -1 && box.y + box.height <= viewportHeight + 1,
      `手机首屏 ${selector} 应在第一屏内（y=${box.y}, height=${box.height}, viewport=${viewportHeight}）`);
  }
  assert.ok(await page.locator('.timeline-preview img, .timeline-preview video').first().isVisible(), '手机首屏应有画面');
}

test('时间轴连播：图片接视频接图片、暂停续播、拖动、重播、草稿切点、音轨停止、保留输入、受阻重试、生命周期与手机返回', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'timeline-playback-'));
  t.after(() => rm(tmp, {recursive: true, force: true}));
  const projects = join(tmp, 'projects');
  const issue = '第90期-连播预览';
  const dir = join(projects, issue, '制作');
  await mkdir(join(dir, 'assets'), {recursive: true});
  const draft = {
    shots: [
      {id: 's1', start: 0, end: 4, source: 'assets/a.png'},
      {id: 's2', start: 4, end: 8, source: 'assets/b.webm'},
      {id: 's3', start: 8, end: 10, source: 'assets/c.png'},
    ],
    captions: [{start: 3, end: 7, text: '跨镜字幕'}],
  };
  // project.json 只列 s1、s2：配乐截止点（readTimeline 的 bgmEnd）取最后一镜 end = 8；
  // 草稿时长 flow 优先：s1=6、s2=4；s3 只在 draft.json，时长回退 end-start = 2。
  const project = {
    shots: [
      {id: 's1', start: 0, end: 4, flow: {duration_seconds: 6}},
      {id: 's2', start: 4, end: 8, flow: {duration_seconds: 4}},
    ],
    voiceover: 'assets/voice.wav',
    bgm: 'assets/bgm.wav',
  };
  await writeFile(join(dir, 'draft.json'), JSON.stringify(draft));
  await writeFile(join(dir, 'project.json'), JSON.stringify(project));
  await writeFile(join(dir, 'assets', 'a.png'), PNG_1PX);
  await writeFile(join(dir, 'assets', 'c.png'), PNG_1PX);
  await writeFile(join(dir, 'assets', 'voice.wav'), wav(15));
  await writeFile(join(dir, 'assets', 'bgm.wav'), wav(12));

  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE = '1';
  const wb = createWorkbench({projectsRoot: projects, port: 0});
  await wb.start();
  t.after(async () => {
    await wb.close();
    if (previous === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
    else process.env.STUDIO_WORKBENCH_WRITE = previous;
  });

  const origin = `http://127.0.0.1:${wb.server.address().port}`;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await writeFile(join(dir, 'assets', 'b.webm'), Buffer.from(await makeWebm(browser), 'base64'));
  const fileNames = ['draft.json', 'project.json', 'assets/a.png', 'assets/b.webm', 'assets/c.png', 'assets/voice.wav', 'assets/bgm.wav'];
  const snapshots = new Map();
  for (const name of fileNames) snapshots.set(name, await readFile(join(dir, name)));

  // 素材编号 = 「期数/制作/assets/文件」的 base64url，媒体 URL = /media/<编号>。
  const assetId = name => Buffer.from(`${issue}/制作/assets/${name}`, 'utf8').toString('base64url');
  const [imgA, vidB, imgC, voiceId, bgmId] = ['a.png', 'b.webm', 'c.png', 'voice.wav', 'bgm.wav'].map(assetId);

  const context = await browser.newContext({viewport: {width: 1440, height: 900}});
  // 模拟「浏览器拒绝播放」：可开关联动 HTMLMediaElement.play 拒约，验证 onBlocked 停表与重试。
  await context.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if (window.__blockPlay) return Promise.reject(new DOMException('播放被测试拦截', 'NotAllowedError'));
      return play.apply(this, args);
    };
  });
  const page = await context.newPage();
  const writes = [];
  page.on('request', req => {
    if (!['GET', 'HEAD'].includes(req.method())) writes.push(req.method());
    if (!req.url().startsWith(origin)) writes.push('外部请求');
  });
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.goto(`${origin}/storyboard.html?project=${encodeURIComponent(issue)}`);
  await page.locator('#shot-list button').first().waitFor();
  await showTimeline(page);
  assert.equal(await page.locator('#shot-list button').nth(0).getAttribute('aria-current'), 'true', '应默认编辑 s1');

  await page.fill('#f-prompt', '保留输入');
  const editIsS1 = async () => assert.equal(await page.locator('#shot-list button').nth(0).getAttribute('aria-current'), 'true', '编辑镜应保持 s1');

  // ── 1 · 拖秒尺：预览跟手；Escape 取消还原并保持暂停；正常松手落在目标位置 ──
  assert.equal(await headOf(page), 0);
  await dragRuler(page, 0.2, 2.5, {
    midDrag: async () => {
      await waitForHeadApprox(page, 1.35, 0.6, 2000);
      assert.match(await previewLabel(page), /s1/, '拖动中预览应实时跟随所在镜');
    },
    cancelWithEscape: true,
  });
  await waitForHeadApprox(page, 0, 0.05, 2000);
  assert.match(await previewLabel(page), /已暂停/, '取消拖动后应保持暂停');
  await dragRuler(page, 0.5, 3.8);
  await waitForHeadApprox(page, 3.8, 0.1, 2000);

  // ── 2 · 从 3.8 秒连播到片尾：切点、字幕连续、音轨停止、重播，全程无确认无写盘 ──
  await page.locator('.timeline-play').click();
  await waitForHead(page, 4.2, 5.5, 3, '连播应跨过第 4 秒');
  assert.match(await previewLabel(page), /正在播放/, '播放中预览应注明正在播放');
  assert.match(await previewLabel(page), /s2/, '第 4 秒应切到 s2');
  assert.match(await previewLabel(page), /4–8/, '预览应注明实际区间');
  await expectPlaying(page, vidB, 's2 视频');
  assert.ok((await mediaStates(page, [vidB]))[vidB].some(m => m.muted), '连播视频应静音');
  assert.ok((await page.locator('.timeline-preview-caption', {hasText: '跨镜字幕'}).count()) >= 1, '第 4 秒后跨镜字幕应继续显示');
  await expectPlaying(page, voiceId, '4–8 秒的配音');
  await expectPlaying(page, bgmId, '4–8 秒的配乐');
  await editIsS1();
  assert.equal(await page.locator('#discard[open]').count(), 0, '连播跨镜不得弹放弃确认');
  assert.ok(await page.locator('#media').isHidden(), '连播时 :has(.timeline-preview) 应隐藏原 #media');
  assert.ok(await page.locator('.timeline-edit').isVisible(), '播放镜≠编辑镜时应提供「编辑此镜」');

  await waitForHead(page, 7.2, 8, 2.5, '连播应跨过第 7 秒');
  const trace=await page.evaluate(async()=>(await import('/playback-diagnostics.mjs')).snapshot());
  const measured=trace.events.filter(e=>e.type==='timeline.sample'&&e.pictureState==='video');
  assert.ok(measured.some(e=>e.video?.frames>0&&e.video.muted&&e.audio.some(a=>a.role==='voice'&&a.actual.current>0)), '报告区分画面静音与独立配音实际走时');
  assert.ok(measured.some(e=>e.video.clientAssetTag && e.audio[0].actual.clientAssetTag!==e.video.clientAssetTag));
  assert.ok(trace.counts['play.accepted']>0);
  assert.ok(measured.some(e=>e.video.expectedPlaying&&Number.isFinite(e.video.driftSeconds)
    &&Math.abs(e.video.current-e.video.expectedTime-e.video.driftSeconds)<=.002),
    '视频目标时间与实际时间给出有符号漂移');
  assert.ok(measured.some(e=>e.audio.some(a=>a.role==='voice'&&a.actual.expectedPlaying&&Number.isFinite(a.actual.driftSeconds))),
    '独立声音轨给出基于源时间的漂移快照');
  assert.ok(measured.every(e=>e.video.frameDelta===null||e.video.frameDelta>=0));

  const captions = await page.locator('.timeline-preview-caption').allTextContents();
  assert.ok(captions.every(text => !text.includes('跨镜字幕')), '第 7 秒后字幕应消失');

  await waitForHead(page, 8.2, 9.5, 2.5, '连播应跨过第 8 秒');
  assert.match(await previewLabel(page), /s3/, '第 8 秒应切到 s3 图片');
  assert.match(await previewLabel(page), /8–10/, '预览应注明 s3 区间');
  assert.ok((await page.locator('.timeline-preview img').first().getAttribute('src')).includes(imgC), '第 8 秒应显示 s3 图片');
  await expectPaused(page, bgmId, '第 8 秒后配乐应停止');
  await expectPlaying(page, voiceId, '第 8 秒后的配音');

  await waitForHead(page, 10.2, 11.5, 2.5, '连播应跨过第 10 秒');
  await expectPlaying(page, voiceId, '第 10 秒后应只剩配音');
  await expectPaused(page, bgmId, '第 10 秒后配乐应保持停止');
  assert.ok(await page.getByText('画面已结束，配音继续').first().isVisible(), '配音超出画面应有提示，不得误标正在播放');

  await waitForHead(page, 14.9, 15.01, 5.5, '连播应走到第 15 秒');
  await page.waitForFunction(() => (document.querySelector('.timeline-play')?.textContent ?? '').includes('重播'), null, {timeout: 3000});
  assert.equal(await headOf(page), 15);
  await page.waitForFunction(() => [...document.querySelectorAll('.timeline-preview audio,.timeline-preview video')].every(m => m.paused), null, {timeout: 3000});
  const recorded=await page.evaluate(async()=>(await import('/playback-diagnostics.mjs')).snapshot());
  assert.ok(recorded.events.some(e=>e.type==='timeline.sample'&&e.pictureState==='postroll'&&e.video===null),
    '画面结束后的音轨独走不推断视频卡顿');
  assert.ok(recorded.events.filter(e=>e.type==='timeline.sample'&&e.pictureState==='hold')
    .every(e=>e.video.expectedPlaying===false&&e.video.driftSeconds===null),
    '定格不是应走帧，不能作为真实漂移');
  const ended = await headOf(page);
  await page.waitForTimeout(600);
  assert.equal(await headOf(page), ended, '片尾必须停住，不得循环或续走');
  await editIsS1();
  assert.equal(await page.locator('#f-prompt').inputValue(), '保留输入', '连播全程不得清掉未保存输入');
  assert.deepEqual(writes, [], '连播全程不得产生写请求');

  // 重播：再按从零开始。
  await page.locator('.timeline-play').click();
  await waitForHead(page, 0.3, 1.5, 2.5, '重播应从零开始');
  assert.match(await previewLabel(page), /s1/, '重播应从 s1 开始');
  await page.locator('.timeline-play').click();
  await waitPaused(page);

  // ── 3 · 暂停在第 5 秒并续播：时间码与媒体位置不变，续播不跳回片头 ──
  await dragRuler(page, 0.5, 3.8);
  await waitForHeadApprox(page, 3.8, 0.1, 2000);
  await page.locator('.timeline-play').click();
  await waitForHead(page, 4.8, 5.6, 2.5, '应走到第 5 秒附近');
  await page.locator('.timeline-play').click();
  await waitPaused(page);
  const t1 = await headOf(page);
  const before = await mediaStates(page, [voiceId, bgmId, vidB]);
  await page.waitForTimeout(1000);
  assert.equal(await headOf(page), t1, '暂停一秒后时间码不得变化');
  assert.deepEqual(await mediaStates(page, [voiceId, bgmId, vidB]), before, '暂停一秒后媒体位置不得漂移');
  await expectPaused(page, voiceId, '暂停应停止配音');
  await expectPaused(page, bgmId, '暂停应停止配乐');
  await expectPaused(page, vidB, '暂停应保留帧并停止视频');
  const videoTime = before[vidB]?.[0]?.time;
  assert.ok(videoTime > 0.55 && videoTime < 1.7, `暂停时应停在 s2 段内约 1 秒处，实际 ${videoTime}`);
  await page.locator('.timeline-play').click();
  await waitForHead(page, t1 + 0.35, t1 + 1.7, 2.5, '续播应从暂停处继续');
  const h3 = await headOf(page);
  assert.ok(h3 >= t1 + 0.35, '续播不得跳回片头');
  const resumedVideo = (await mediaStates(page, [vidB]))[vidB][0];
  assert.ok(Math.abs(resumedVideo.time - (h3 - 4)) <= 0.7, '视频应按段内偏移续播');
  await page.locator('.timeline-play').click();
  await waitPaused(page);

  // ── 4 · 上一镜/下一镜：仅定位并暂停，不切编辑镜 ──
  await page.locator('.sb-transport').getByRole('button', {name: '下一镜'}).click();
  await waitForHeadApprox(page, 8, 0.05, 2000);
  assert.match(await previewLabel(page), /s3/);
  assert.match(await previewLabel(page), /已暂停/, '下一镜应定位并暂停');
  await editIsS1();
  await page.locator('.sb-transport').getByRole('button', {name: '上一镜'}).click();
  await waitForHeadApprox(page, 4, 0.05, 2000);
  assert.match(await previewLabel(page), /s2/);

  // ── 5 · 拖尺松手跨镜：沿用切镜确认；取消保输入，确认才切编辑镜 ──
  await dragRuler(page, 4.5, 6.5);
  await page.locator('#discard[open]').waitFor({timeout: 3000});
  await page.locator('#discard-cancel').click();
  assert.equal(await headOf(page), 4, '取消后游标应保持原位');
  assert.equal(await page.locator('#f-prompt').inputValue(), '保留输入', '取消后不得丢输入');
  await editIsS1();
  await dragRuler(page, 4.5, 6.5);
  await page.locator('#discard[open]').waitFor({timeout: 3000});
  await page.locator('#discard-confirm').click();
  await waitForHeadApprox(page, 6.5, 0.1, 2000);
  assert.equal(await page.locator('#shot-list button').nth(1).getAttribute('aria-current'), 'true', '确认后编辑镜应切到 s2');
  assert.ok(!(await page.locator('#f-prompt').inputValue()).includes('保留输入'), '确认放弃后应载入 s2 原值');

  // ── 6 · 草稿预排切点：s1 6 秒顺排，字幕仍按原稿 3–7 秒 ──
  await page.getByRole('button', {name: '草稿预排', exact: true}).click();
  await page.waitForFunction(() => (document.querySelector('.timeline-note')?.textContent ?? '').includes('预估切点'), null, {timeout: 3000});
  assert.match(await previewLabel(page), /草稿预排/, '预览应注明当前模式');
  assert.match(await page.locator('.timeline-picture .timeline-clip').nth(0).getAttribute('title'), /0–6/);
  assert.match(await page.locator('.timeline-picture .timeline-clip').nth(1).getAttribute('title'), /6–10/);
  assert.match(await page.locator('.timeline-picture .timeline-clip').nth(2).getAttribute('title'), /10–12/);
  await dragRuler(page, 5.5, 5.0); // 表单已干净：跨镜定位不弹确认
  await waitForHeadApprox(page, 5, 0.1, 2000);
  assert.match(await previewLabel(page), /s1/, '草稿第 5 秒应仍是 s1');
  assert.ok((await page.locator('.timeline-preview img').first().getAttribute('src')).includes(imgA), '草稿第 5 秒应显示 s1 图片');
  await dragRuler(page, 5.5, 6.5);
  await waitForHeadApprox(page, 6.5, 0.1, 2000);
  assert.match(await previewLabel(page), /s2/, '草稿第 6 秒应进入 s2');
  assert.match(await previewLabel(page), /6–10/, '草稿预览应注明实际区间');
  assert.ok((await page.locator('.timeline-preview-caption', {hasText: '跨镜字幕'}).count()) >= 1, '草稿模式字幕仍按原稿 3–7 秒');
  await page.getByRole('button', {name: '原稿', exact: true}).click();

  // ── 快速换镜后旧画面不得覆盖新画面 ──
  await dragRuler(page, 9.2, 9.0);
  await waitForHeadApprox(page, 9, 0.1, 2000);
  await page.waitForTimeout(600);
  assert.match(await previewLabel(page), /s3/, '快速换镜后新画面不得被旧画面覆盖');
  assert.ok((await page.locator('.timeline-preview img').first().getAttribute('src')).includes(imgC), '快速换镜后应显示目标镜画面');

  // ── 7 · 浏览器拒绝播放：onBlocked 停表并提示，重试后恢复 ──
  await dragRuler(page, 9.2, 1.0);
  await waitForHeadApprox(page, 1, 0.1, 2000);
  await page.evaluate(() => { window.__blockPlay = true; });
  await page.locator('.timeline-play').click();
  await page.getByText('播放受阻').first().waitFor({timeout: 5000});
  const frozen = await headOf(page);
  await page.waitForTimeout(800);
  assert.equal(await headOf(page), frozen, '播放受阻后必须停表');
  await expectPaused(page, voiceId, '播放受阻后声音应停止');
  await page.evaluate(() => { window.__blockPlay = false; });
  await page.getByRole('button', {name:'重试', exact:true}).click();
  await waitForHead(page, frozen + 0.3, frozen + 1.8, 3, '重试后应恢复播放');
  await page.locator('.timeline-play').click();
  await waitPaused(page);

  const denied=await page.evaluate(async()=>(await import('/playback-diagnostics.mjs')).snapshot());
  assert.ok(denied.incidents.some(e=>e.type==='play.rejected'&&e.error==='NotAllowedError'));
  assert.ok(denied.incidents.some(e=>e.type==='timeline.blocked'&&e.reason==='play_failed'));

  // ── 8 · 快速播放、暂停、收起、再开：单时钟、无叠音、原单镜视频可单独播放 ──
  await page.locator('.timeline-play').click();
  await page.waitForTimeout(150);
  await page.locator('.timeline-play').click();
  await page.waitForTimeout(150);
  await page.locator('.timeline-play').click();
  const h8 = await headOf(page);
  await waitForHead(page, h8 + 0.4, h8 + 1.6, 3, '快速切换后时钟应单一且前进');
  const states8 = await mediaStates(page, [voiceId, bgmId]);
  assert.ok((states8[voiceId] ?? []).filter(m => !m.paused).length <= 1, '配音不得叠音');
  assert.ok((states8[bgmId] ?? []).filter(m => !m.paused).length <= 1, '配乐不得叠音');
  const t8 = await headOf(page);
  await page.locator('.timeline-close').click();
  await page.locator('#timeline').waitFor({state: 'hidden'});
  assert.equal(await page.locator('.timeline-preview').count(), 0, '收起后应撤掉连播预览');
  assert.ok(await page.locator('#media').isVisible(), '收起后应恢复原单镜预览');
  await page.waitForTimeout(500);
  for (const list of Object.values(await mediaStates(page, [voiceId, bgmId, vidB]))) {
    assert.ok(list.every(m => m.paused), '收起后不得继续发声');
  }
  await page.locator('#timeline-open').click();
  await page.locator('.timeline-clock b').waitFor();
  assert.ok(Math.abs(await headOf(page) - t8) < 0.25, '同工程再次展开应保留点击收起时的位置');
  await waitPaused(page);
  await page.locator('.timeline-play').click();
  await waitForHead(page, t8 + 0.35, t8 + 1.7, 3, '再展开后应可继续播放');
  await page.locator('.timeline-play').click();
  await waitPaused(page);
  await page.locator('.timeline-close').click();
  await page.locator('#timeline').waitFor({state: 'hidden'});
  await page.locator('#shot-list button').nth(1).click();
  const singleShot = page.locator('#media video');
  await singleShot.waitFor();
  await singleShot.evaluate(node => node.play());
  await page.waitForFunction(() => {
    const video = document.querySelector('#media video');
    return video && video.currentTime > 0.2;
  }, null, {timeout: 4000});
  await singleShot.evaluate(node => node.pause());

  // ── 9 · 手机 390×844：从列表和表单分别进入，收起还原视图、滚动与输入 ──
  await page.locator('#f-prompt').fill('手机输入');
  await page.setViewportSize({width: 390, height: 844});
  await page.locator('#timeline-open').click(); // 列表入口（默认 data-view=list）
  await firstScreenShowsPreview(page, 844);
  await page.locator('.timeline-close').click();
  assert.equal(await page.evaluate(() => document.body.dataset.view), 'list', '列表进入收起后应回到列表');
  assert.equal(await page.locator('#f-prompt').inputValue(), '手机输入', '收起不得丢输入');
  await page.locator('#shot-list button').nth(1).click(); // 表单入口
  assert.equal(await page.evaluate(() => document.body.dataset.view), 'detail', '点列表项应进入表单视图');
  await page.evaluate(() => { document.querySelector('.sb-workspace').scrollTop = 400; });
  const scrollBefore = await page.evaluate(() => document.querySelector('.sb-workspace').scrollTop);
  await page.locator('#timeline-open').click();
  await firstScreenShowsPreview(page, 844);
  await page.locator('.timeline-close').click();
  assert.equal(await page.evaluate(() => document.body.dataset.view), 'detail', '表单进入收起后应回到表单');
  const scrollAfter = await page.evaluate(() => document.querySelector('.sb-workspace').scrollTop);
  assert.ok(Math.abs(scrollAfter - scrollBefore) <= 4, `收起应还原滚动位置（${scrollBefore} → ${scrollAfter}）`);
  assert.equal(await page.locator('#f-prompt').inputValue(), '手机输入', '收起不得丢输入');
  await page.setViewportSize({width: 1440, height: 900});

  // ── 10 · 全程无写请求，工程文件一字不变 ──
  assert.deepEqual(writes, []);
  for (const [name, bytes] of snapshots) {
    assert.deepEqual(await readFile(join(dir, name)), bytes, `${name} 不得被改写`);
  }
  assert.deepEqual((await readdir(dir)).sort(), ['assets', 'draft.json', 'project.json'], '制作目录不得新增文件');
});

test('时间轴连播容错：缺视频仍走到下一镜，空档提示「此处无画面」', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'timeline-gap-'));
  t.after(() => rm(tmp, {recursive: true, force: true}));
  const projects = join(tmp, 'projects');
  const issue = '第91期-缺件空档';
  const dir = join(projects, issue, '制作');
  await mkdir(join(dir, 'assets'), {recursive: true});
  // s2 引用不存在的 webm（缺素材）；s3 与 s2 之间留 4–5 秒空档。
  const draft = {shots: [
    {id: 's1', start: 0, end: 2, source: 'assets/a.png'},
    {id: 's2', start: 2, end: 4, source: 'assets/absent.webm'},
    {id: 's3', start: 5, end: 7, source: 'assets/c.png'},
  ], captions: []};
  const project = {shots: [{id: 's1', start: 0, end: 2}, {id: 's2', start: 2, end: 4}]};
  await writeFile(join(dir, 'draft.json'), JSON.stringify(draft));
  await writeFile(join(dir, 'project.json'), JSON.stringify(project));
  await writeFile(join(dir, 'assets', 'a.png'), PNG_1PX);
  await writeFile(join(dir, 'assets', 'c.png'), PNG_1PX);

  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE = '1';
  const wb = createWorkbench({projectsRoot: projects, port: 0});
  await wb.start();
  t.after(async () => {
    await wb.close();
    if (previous === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
    else process.env.STUDIO_WORKBENCH_WRITE = previous;
  });

  const origin = `http://127.0.0.1:${wb.server.address().port}`;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const writes = [];
  page.on('request', req => { if (!['GET', 'HEAD'].includes(req.method())) writes.push(req.method()); });
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.goto(`${origin}/storyboard.html?project=${encodeURIComponent(issue)}`);
  await page.locator('#shot-list button').first().waitFor();
  await showTimeline(page);
  const imgC = Buffer.from(`${issue}/制作/assets/c.png`, 'utf8').toString('base64url');
  assert.match(await page.locator('.timeline-picture .timeline-clip').nth(1).textContent(), /缺媒体/, '缺文件镜在轨道上应标「缺媒体」');

  await dragRuler(page, 0.5, 1.5);
  await waitForHeadApprox(page, 1.5, 0.1, 2000);
  await page.locator('.timeline-play').click();

  await waitForHead(page, 2.05, 3.5, 3, '应走到缺件镜 s2');
  assert.match(await previewLabel(page), /s2/, '第 2 秒应仍按镜号标注 s2');
  assert.match(await previewText(page), /缺少素材/, '缺素材应显示「s2 缺少素材」类提示');

  await waitForHead(page, 4.05, 4.8, 3, '应走到空档区间');
  assert.match(await previewText(page), /此处无画面/, '无片段区间应显示「此处无画面」');

  await waitForHead(page, 5.05, 6.2, 3, '应从空档恢复进入 s3');
  assert.match(await previewLabel(page), /s3/, '空档后应自动恢复 s3');
  assert.ok((await page.locator('.timeline-preview img').first().getAttribute('src')).includes(imgC), 's3 应显示图片画面');

  await waitForHead(page, 6.9, 7.01, 3, '应走到片尾 7 秒');
  await page.waitForFunction(() => (document.querySelector('.timeline-play')?.textContent ?? '').includes('重播'), null, {timeout: 3000});
  await page.waitForFunction(() => [...document.querySelectorAll('.timeline-preview audio,.timeline-preview video')].every(m => m.paused), null, {timeout: 3000});
  assert.deepEqual(writes, []);
});

test('对齐草稿占位不遮盖同一工作区、同一镜头已登记的实际视频，旁白和时间不变', {timeout:60000}, async t => {
  const root=await mkdtemp(join(tmpdir(),'wb-aligned-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const id='science', issue='第11期-不同画面',ws=join(root,id),dir=join(ws,issue,'制作');
  await mkdir(join(dir,'assets'),{recursive:true});
  await writeFile(join(ws,'workspace.json'),JSON.stringify({schemaVersion:1,id,name:'科普'}));
  await writeFile(join(ws,'AGENTS.md'),'# 科普');
  const shot=(id,source,start,end)=>({id,source,start,end});
  const draft={match:0.99,shots:[
    shot('shot-01','assets/shot-01.mp4',0,2),shot('shot-02','assets/shot-02.mp4',2,5),
    shot('shot-03','assets/removed.mp4',5,6),shot('shot-04','assets/shot-04.mp4',6,7),
    shot('shot-05','assets/shot-05.mp4',7,8),shot('shot-06','assets/shot-06.mp4',8,9),
  ],captions:[{start:2,end:5,text:'原声画面'}]};
  const project={shots:[
    shot(' shot-02 ','assets/ep11-take.webm',2,5),shot('shot-01','assets/slate.png',0,2),
    shot('shot-03','assets/slate.png',5,6),shot('shot-04','assets/slate.png',6,7),
    shot('shot-05','assets/slate.png',7,8),shot(' shot-05 ','assets/ep11-take.webm',7,8),
    shot('shot-06','../another.png',8,9),
  ],voiceover:'assets/voice.wav'};
  for(const [k,v] of Object.entries({draft,project}))await writeFile(join(dir,k+'.json'),JSON.stringify(v));
  const browser=await chromium.launch();t.after(()=>browser.close());
  const video=Buffer.from(await makeWebm(browser),'base64');
  await writeFile(join(dir,'assets/ep11-take.webm'),video);
  await writeFile(join(dir,'assets/slate.png'),PNG_1PX);
  await writeFile(join(dir,'assets/shot-04.mp4'),video);
  await writeFile(join(dir,'assets/voice.wav'),wav(9));
  const wb=createWorkbench({workspacesRoot:root,singleRootFixture:false,port:0});await wb.start();t.after(()=>wb.close());
  const origin='http://127.0.0.1:'+wb.server.address().port,qs='?workspace=science';
  const snap=await (await fetch(origin+'/api/projects/'+encodeURIComponent(issue)+'/storyboard-draft'+qs)).json();
  assert.deepEqual(snap.storyboard.shots.map(s=>s.source),['assets/slate.png','assets/ep11-take.webm','assets/removed.mp4','assets/shot-04.mp4','assets/shot-05.mp4','assets/shot-06.mp4']);
  const page=await browser.newPage({viewport:{width:393,height:852}});
  let unblock;
  const hold=new Promise(resolve=>{unblock=resolve;});t.after(unblock);
  const assetRead=url=>url.pathname.endsWith('/assets')&&url.searchParams.get('workspace')==='science';
  await page.route(assetRead,async route=>{await hold;await route.continue();},{times:1});
  await page.goto(origin+'/storyboard.html?project='+encodeURIComponent(issue)+'&workspace=science#timeline');
  await page.locator('#shot-list button').first().waitFor({state:'attached'});await showTimeline(page);
  assert.match(await previewText(page),/正在读取素材/);
  assert.doesNotMatch(await page.locator('.timeline-picture').innerText(),/缺媒体/);
  const play=page.locator('.timeline-play');
  // Guard even a dispatched click (which bypasses disabled) and the Space shortcut.
  await play.dispatchEvent('click');
  await page.waitForTimeout(300);
  assert.equal(await headOf(page),0);
  await page.locator('.timeline-ruler').focus();
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  assert.equal(await headOf(page),0);
  assert.equal(await play.isDisabled(),true);
  unblock();
  await page.waitForFunction(()=>Boolean(document.querySelector('.timeline-preview img')?.naturalWidth));
  await page.locator('.timeline-play').click();
  await page.waitForFunction(()=>{const v=document.querySelector('.timeline-preview video'); return v && v.currentTime>0 && v.videoWidth>0 && !v.paused;},null,{timeout:10000});
  assert.match(await previewLabel(page),/shot-02/);
  assert.doesNotMatch(await previewText(page),/缺少素材|无法解码/);
  assert.equal(await page.locator('.timeline-preview video').evaluate(v=>new URL(v.currentSrc).searchParams.get('workspace')),id);
  const key=Buffer.from(issue+'/制作/assets/voice.wav').toString('base64url');
  await expectPlaying(page,key,'同工作区旁白');
  await page.route(assetRead,route=>route.fulfill({status:503,json:{error:'素材目录暂不可用'}}));
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('.timeline-preview-note')?.textContent.includes('素材列表读取失败'));
  assert.doesNotMatch(await page.locator('.timeline-picture').innerText(),/缺媒体/);
  assert.equal(await play.isDisabled(),true);
  await page.unroute(assetRead);
  await page.reload();
  await page.waitForFunction(()=>Boolean(document.querySelector('.timeline-preview img')?.naturalWidth));
  await play.click();
  await waitForHead(page,0.2,1.5,3,'重读后重新播放');
  for(const [k,v] of Object.entries({draft,project}))assert.equal(await readFile(join(dir,k+'.json'),'utf8'),JSON.stringify(v));
});
