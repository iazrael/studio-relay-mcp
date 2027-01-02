import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import {createWorkbench} from './workbench-fixture.mjs';
import {projectWrite} from './playback-test-fixture.mjs';

// videokit.py 同款选择逻辑：优先 ffmpeg-full（带 libass），可用 FFMPEG 环境变量覆盖。
const FFMPEG_FULL = '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg';
const ff = process.env.FFMPEG ?? (existsSync(FFMPEG_FULL) ? FFMPEG_FULL : 'ffmpeg');

const hasLibass = () => {
  try {
    const out = spawnSync(ff, ['-hide_banner', '-h', 'filter=ass'], {encoding: 'utf8'});
    return `${out.stdout}${out.stderr}`.includes('Filter ass');
  } catch {
    return false;
  }
};

const hasPython3 = () => spawnSync('python3', ['-c', 'pass']).status === 0;

// 22050Hz 16bit 单声道正弦波：配音 440Hz、配乐 880Hz，频带可分以便自动核对成片声音。
function toneWav(seconds, freq, rate = 22050) {
  const n = Math.round(seconds * rate);
  const audio = Buffer.alloc(44 + n * 2);
  audio.write('RIFF', 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(rate, 24);
  audio.writeUInt32LE(rate * 2, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) audio.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / rate) * 22000), 44 + i * 2);
  return audio;
}

const solidPng = (r, g, b) => {
  const png = new PNG({width: 108, height: 192});
  for (let i = 0; i < png.width * png.height; i++) {
    png.data[i * 4] = r; png.data[i * 4 + 1] = g; png.data[i * 4 + 2] = b; png.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(png);
};

const meanColor = path => {
  const png = PNG.sync.read(readFileSync(path));
  let r = 0, g = 0, b = 0;
  const n = png.width * png.height;
  for (let i = 0; i < n; i++) { r += png.data[i * 4]; g += png.data[i * 4 + 1]; b += png.data[i * 4 + 2]; }
  return [r / n, g / n, b / n];
};

const whitePixels = path => {
  const png = PNG.sync.read(readFileSync(path));
  let count = 0;
  for (let i = 0; i < png.width * png.height; i++) {
    const o = i * 4;
    if (Math.min(png.data[o], png.data[o + 1], png.data[o + 2]) > 180) count++;
  }
  return count;
};

// 频带响度：级联 bandpass 后 volumedetect 的 mean_volume（dB）。级联两次以压低相邻
// 频带的泄漏（实测 440Hz 在 880Hz 频带的余量约 -54dB），用于区分 440/880Hz 音轨。
const bandDb = (film, freq, from, to) => {
  const proc = spawnSync(ff, ['-v', 'info', '-ss', String(from), '-t', String(to - from), '-i', film,
    '-af', `bandpass=f=${freq}:width_type=h:w=100,bandpass=f=${freq}:width_type=h:w=100,volumedetect`, '-f', 'null', '-'], {encoding: 'utf8'});
  const match = /mean_volume:\s*(-?[\d.]+) dB/.exec(proc.stderr);
  assert.ok(match, `bandpass+volumedetect 应输出 mean_volume（${freq}Hz ${from}–${to}s）`);
  return Number(match[1]);
};

const frameAt = (ff, film, out, name, second, crop) => {
  execFileSync(ff, ['-v', 'error', '-y', '-ss', String(second), '-i', film, '-frames:v', '1', '-vf', crop, join(out, name)]);
  return join(out, name);
};

test('5B 收尾：VideoKit 成片与浏览器连播的切点、字幕、声音比对', async t => {
  if (!hasLibass()) return t.skip(`本机 ffmpeg（${ff}）缺少 libass，无法做 VideoKit 成片比对`);
  if (!hasPython3()) return t.skip('本机缺少 python3，无法运行 VideoKit');
  const tmp = await mkdtemp(join(tmpdir(), 'timeline-export-'));
  t.after(() => rm(tmp, {recursive: true, force: true}));
  const workbenchRoot = resolve(import.meta.dirname, '..');
  const projects = join(tmp, 'projects');
  const issue = '第30期-导出比对';
  const dir = join(projects, issue, '制作');
  await mkdir(join(dir, 'assets'), {recursive: true});
  // 纯色图三张：切点 4s 红→绿、8s 绿→蓝；字幕 3–7s 跨切点；配音 440Hz 全长，配乐 880Hz 第 8 秒停。
  const colors = {red: [200, 40, 40], green: [30, 140, 60], blue: [40, 80, 200]};
  await writeFile(join(dir, 'assets', 'a.png'), solidPng(...colors.red));
  await writeFile(join(dir, 'assets', 'b.png'), solidPng(...colors.green));
  await writeFile(join(dir, 'assets', 'c.png'), solidPng(...colors.blue));
  await writeFile(join(dir, 'assets', 'voice.wav'), toneWav(10, 440));
  await writeFile(join(dir, 'assets', 'bgm.wav'), toneWav(8, 880));
  const draft = {
    shots: [
      {id: 's1', start: 0, end: 4, source: 'assets/a.png'},
      {id: 's2', start: 4, end: 8, source: 'assets/b.png'},
      {id: 's3', start: 8, end: 10, source: 'assets/c.png'},
    ],
    captions: [{start: 3, end: 7, text: '跨镜字幕'}],
    voiceover: 'assets/voice.wav',
    bgm: 'assets/bgm.wav',
    // 抬高配乐增益：880Hz 频带与配音泄漏的对比更清晰（实测播放 -15dB vs 停后 -54dB）。
    bgm_db: -6,
  };
  const project = {shots: draft.shots.map(({id, start, end}) => ({id, start, end})), captions: draft.captions, voiceover: draft.voiceover, bgm: draft.bgm};
  await writeFile(join(dir, 'draft.json'), JSON.stringify(draft));
  await writeFile(join(dir, 'project.json'), JSON.stringify(project));
  const names = ['draft.json', 'project.json', 'assets/a.png', 'assets/b.png', 'assets/c.png', 'assets/voice.wav', 'assets/bgm.wav'];
  const snapshots = new Map();
  for (const name of names) snapshots.set(name, await readFile(join(dir, name)));

  // ── 1 · 现有 VideoKit 生成临时成片（不修改导出器）──
  const out = join(tmp, 'vkfilm');
  const stdout = execFileSync('python3', ['-B', join(workbenchRoot, 'tools', 'videokit.py'), 'render', join(dir, 'draft.json'), out, '--preset', 'preview'], {cwd: workbenchRoot, encoding: 'utf8'});
  const report = JSON.parse(stdout.trim().split('\n').pop());
  const film = join(out, 'film.mp4');
  assert.ok(existsSync(film), 'VideoKit 应产出 film.mp4');
  assert.ok(Math.abs(report.video - 10) < 0.1, `成片时长应约 10 秒，实测 ${report.video}`);
  const filmBytes = await readFile(film); // 浏览器会话前的成片快照，供收尾比对

  // ── 2 · 成片切点：帧颜色在 4s、8s 处切换 ──
  const top = 'crop=720:640:0:0';
  const assertColor = (second, expected, label) => {
    const mean = meanColor(frameAt(ff, film, out, `${label}.png`, second, top));
    const target = colors[expected];
    const drift = Math.max(...mean.map((v, i) => Math.abs(v - target[i])));
    assert.ok(drift < 45, `${label}：${second}s 帧应为 ${expected}，实测 RGB ${mean.map(v => Math.round(v)).join(',')}（偏差 ${Math.round(drift)}）`);
  };
  const [numerator, denominator] = report.fps.split('/').map(Number);
  assert.equal(numerator / denominator, 24, 'preview 应以 24 fps 导出');
  assertColor(4 - 1/24, 'red', 'cut1-before');
  assertColor(4, 'green', 'cut1-after');
  assertColor(8 - 1/24, 'green', 'cut2-before');
  assertColor(8, 'blue', 'cut2-after');
  assertColor(9.5, 'blue', 'tail');

  // ── 3 · 成片字幕：film.srt 与烧录帧 ──
  const srt = await readFile(join(out, 'film.srt'), 'utf8');
  assert.ok(srt.includes('00:00:03,000 --> 00:00:07,000'), 'film.srt 应为 3–7 秒');
  assert.ok(srt.includes('跨镜字幕'), 'film.srt 应含跨镜字幕');
  const bottom = 'crop=720:320:0:960';
  const captionOn = whitePixels(frameAt(ff, film, out, 'cap-on.png', 3.5, bottom));
  const captionOnCross = whitePixels(frameAt(ff, film, out, 'cap-cross.png', 4.3, bottom));
  const captionOff = whitePixels(frameAt(ff, film, out, 'cap-off.png', 7.6, bottom));
  assert.ok(captionOn > 200, `3.5s 帧底部应有字幕白像素，实测 ${captionOn}`);
  assert.ok(captionOnCross > 200, `4.3s 跨切点后仍应有字幕，实测 ${captionOnCross}`);
  assert.ok(captionOff < 20, `7.6s 帧底部应无字幕，实测 ${captionOff}`);

  // ── 4 · 成片声音：440Hz（配音）贯穿全片，880Hz（配乐）第 8 秒停 ──
  const voiceMid = bandDb(film, 440, 5, 5.9);
  const voiceTail = bandDb(film, 440, 9, 9.9);
  const bgmMid = bandDb(film, 880, 5, 5.9);
  const bgmTail = bandDb(film, 880, 9, 9.9);
  assert.ok(voiceMid > -30, `5–5.9s 配音 440Hz 应可闻，实测 ${voiceMid} dB`);
  assert.ok(voiceTail > -30, `9–9.9s 配音 440Hz 应可闻，实测 ${voiceTail} dB`);
  assert.ok(bgmMid > -30, `5–5.9s 配乐 880Hz 应可闻，实测 ${bgmMid} dB`);
  // 相对配乐播放中响度留出 25dB 余量，避免依赖特定 ffmpeg 版本的滤波器特性。
  assert.ok(bgmTail < Math.min(-45, bgmMid - 25), `9–9.9s 配乐 880Hz 应已停，实测 ${bgmTail} dB（播放中 ${bgmMid} dB）`);

  // ── 5 · 同一工程在浏览器连播：对比切点、字幕、声音 ──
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
  page.on('request', req => {
    if (projectWrite(req)) writes.push(req.method());
    if (!req.url().startsWith(origin)) writes.push('外部请求');
  });
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await page.goto(`${origin}/storyboard.html?project=${encodeURIComponent(issue)}`);
  await page.locator('#shot-list button').first().waitFor();
  if (await page.locator('#timeline').isHidden()) await page.locator('#timeline-open').click();
  await page.locator('.timeline-clock b').waitFor();
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  

  const headOf = () => page.evaluate(() => {
    const match = /^(\d+):(\d+)\.(\d)$/.exec(document.querySelector('.timeline-clock b')?.textContent ?? '');
    return match ? Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 10 : -1;
  });
  // 首次出现目标标签时的时间码（轮询 40ms + 时间码 0.1s 量化，即为切点测量误差来源）。
  const crossing = async pattern => {
    await page.waitForFunction(pat => (document.querySelector('.timeline-preview-label')?.textContent ?? '').includes(pat), pattern, {timeout: 30000, polling: 40});
    return headOf();
  };
  const transport = page.locator('.timeline-preview--continuous video');
  const actualFile = async (name, src) => {
    const response = await page.request.get(src);
    assert.equal(response.status(),200);
    const path = join(tmp,name); await writeFile(path,await response.body()); return path;
  };

  await page.locator('.timeline-play').click();
  const cut1 = await crossing('s2 4–8');
  assert.ok(await page.locator('.timeline-preview-caption', {hasText: '跨镜字幕'}).first().isVisible(), '浏览器跨切点字幕应连续显示');
  // 字幕在 7 秒消失，先于第二切点测量，避免越过切点后误读时间。
  await page.waitForFunction(() => {
    const caption = document.querySelector('.timeline-preview-caption');
    return !caption || caption.hidden;
  }, null, {timeout: 8000, polling: 40});
  const captionGone = await headOf();
  const cut2 = await crossing('s3 8–10');
  const activeSrc=await transport.evaluate(v=>v.currentSrc);
  assert.equal(await transport.evaluate(v=>v.paused||v.muted),false);

  await page.waitForFunction(([lo, hi]) => {
    const match = /^(\d+):(\d+)\.(\d)$/.exec(document.querySelector('.timeline-clock b')?.textContent ?? '');
    if (!match) return false;
    const head = Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 10;
    return head >= lo && head < hi;
  }, [9.1, 9.95], {timeout: 6000, polling: 60});
  assert.equal(await transport.evaluate(v=>v.paused||v.muted),false);
  assert.equal(await transport.evaluate(v=>v.currentSrc),activeSrc);
  const mixed=await actualFile('browser-preview.mp4',activeSrc);

  assert.ok(cut1 >= 3.9 && cut1 < 4.35, `浏览器 s1→s2 切点应约 4s，实测 ${cut1}`);
  assert.ok(cut2 >= 7.9 && cut2 < 8.35, `浏览器 s2→s3 切点应约 8s，实测 ${cut2}`);
  assert.ok(captionGone >= 6.95 && captionGone < 7.35, `浏览器字幕应约 7s 消失，实测 ${captionGone}`);
  assert.ok(bandDb(mixed,440,5,6)>-40,'同一浏览器播放流的中段有旁白');
  assert.ok(bandDb(mixed,880,5,6)>-40,'同一浏览器播放流的中段有配乐');
  assert.ok(bandDb(mixed,440,9.1,9.8)>-40,'尾段实际旁白仍在');
  assert.ok(bandDb(mixed,880,9.1,9.8)<-40,'尾段实际配乐已停止');
  console.log(`[5B 误差记录] 成片已核对 4/8 秒切点及前一帧，浏览器时间码精度为 0.1 秒，实测 s1→s2=${cut1.toFixed(2)}s（偏差 ${(cut1 - 4).toFixed(2)}s）、s2→s3=${cut2.toFixed(2)}s（偏差 ${(cut2 - 8).toFixed(2)}s）、字幕隐去=${captionGone.toFixed(2)}s（偏差 ${(captionGone - 7).toFixed(2)}s）；成片频带响度 440Hz：mid ${voiceMid.toFixed(1)}dB / tail ${voiceTail.toFixed(1)}dB，880Hz：mid ${bgmMid.toFixed(1)}dB / tail ${bgmTail.toFixed(1)}dB`);
  console.log('[5B 未覆盖项] 未做人耳真实听音与真实扬声器验证；Safari 音频策略、真实设备弱网缓冲下的音画同步未测；成片字幕按白像素出现/消失自动判定，未逐字比对排版。');

  // ── 6 · 浏览器静音不落盘：导出物与工程一字不变 ──
  await page.waitForFunction(()=>document.querySelector('.timeline-play')?.textContent.includes('重播'),null,{timeout:10000});
  if(await page.locator('.timeline-settings-toggle').isVisible()&&await page.locator('.timeline-settings-toggle').getAttribute('aria-expanded')!=='true')await page.locator('.timeline-settings-toggle').click();
  await page.locator('[data-focus="mute-voice"]').click();
  await page.locator('[data-focus="mute-bgm"]').click();
  await page.locator('.timeline-ruler').press('Home');
  await page.locator('.timeline-play').click();
  await page.waitForFunction(old=>{const v=document.querySelector('.timeline-preview--continuous video');return v?.currentSrc&&v.currentSrc!==old&&!v.paused;},activeSrc,{timeout:30000});
  const muted=await actualFile('browser-muted.mp4',await transport.evaluate(v=>v.currentSrc));
  assert.ok(bandDb(muted,440,5,6)<-45&&bandDb(muted,880,5,6)<-45,'实际流中两轨均静音');
  await page.locator('.timeline-play').click();
  assert.deepEqual(writes, [], '浏览器侧全程不得产生写请求');
  for (const [name, bytes] of snapshots) {
    assert.deepEqual(await readFile(join(dir, name)), bytes, `${name} 不得被改写`);
  }
  assert.deepEqual(await readFile(film), filmBytes, '浏览器静音不得改动已导出的成片');
});
