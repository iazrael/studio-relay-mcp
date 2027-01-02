import { AsyncLocalStorage } from 'node:async_hooks';
// 分镜页（fixtures/legacy-web/storyboard.html 真实模式）端到端联调（第四批 4C1）。
// 走正式入口 createWorkbench（显式使用旧页面测试快照与纯模型静态白名单）、真实文件系统
// 与真实浏览器：127.0.0.1 随机端口、mkdtemp 临时仿真期数工程与素材，STUDIO_WORKBENCH_WRITE=1
// 只在测试作用域设置。核心路径全部走真实 GET/PUT storyboard-draft，不用假服务或拦截。
// 覆盖：首页选期进入与返回路径（中文编号）、无草稿首存改一镜、刷新与重启恢复、
// 再编辑与撤回、双窗口并发冲突、锁与独立确认解锁、默认只读、来源漂移、缺文件/缺记录、
// 多候选、跨镜字幕、断盘恢复、手机逐层返回。
// 安全边界：临时工程内才允许写入；不读写真实 projects/.studio，不派发生成；
// 断言原始 draft.json/project.json/production.json 与媒体文件字节不变。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import {createWorkbench} from './workbench-fixture.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ISSUE = '第10期-联调牧场';

function pngImage(width, height, r, g, b) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (png.width * y + x) << 2;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

// 8bit PCM 单声道 wav：Chromium 无专有编解码器也能解码。
function wavBytes(ms = 900) {
  const rate = 8000;
  const data = Buffer.alloc(Math.floor(rate * ms / 1000));
  for (let i = 0; i < data.length; i += 1) data[i] = Math.round(100 * Math.sin(i * 0.2)) + 128;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const DRAFT_JSON = {
  shots: [
    { id: 'shot-01', source: 'assets/shot-01.png', start: 0, end: 4 },
    { id: 'shot-02', source: 'assets/shot-02.png', start: 4, end: 8.5 },
    { id: 'shot-03', source: 'assets/shot-03.mp4', start: 8.5, end: 12 },
    { id: 'shot-04', start: 12, end: 15.5 },
    { id: 'shot-05', source: '' },
    { id: 'shot-06', source: 'audio/bird.wav', start: 16, end: 21 },
  ],
  captions: [
    { start: 0, end: 4, text: '开场字幕' },
    { start: 4, end: 11.5, text: '跨镜字幕：清晨的牧场' },
  ],
};
const PROJECT_JSON = {
  shots: [
    { id: 'shot-01', source: 'assets/shot-01.png', start: 0, end: 4 },
    { id: 'shot-02', source: 'assets/shot-02.png', start: 4, end: 8.5,
      flow: { prompt: '保留奶牛造型，顺光推近', duration_seconds: 5, start_frame: 'pasture-dawn.png' } },
    { id: 'shot-03', source: 'assets/shot-03.mp4', start: 8.5, end: 12, flow: { start_frame: 'shot-03-first.png' } },
    { id: 'shot-04', start: 12, end: 15.5 },
    { id: 'shot-05', source: '' },
    { id: 'shot-06', source: 'audio/bird.wav', start: 16, end: 21 },
  ],
};
// shot-02 有 V02、V03 两条记录 → 一镜多候选；shot-05 无记录 → 无候选。
const PRODUCTION_JSON = { videos: [
  { id: 'V01', shot: 'shot-01' },
  { id: 'V02', shot: 'shot-02' },
  { id: 'V03', shot: 'shot-02' },
  { id: 'V06', shot: 'shot-06' },
] };

const SOURCE_FILES = ['draft.json', 'project.json', 'production.json'];
const MEDIA_FILES = ['assets/shot-01.png', 'assets/shot-02.png', 'assets/shot-03.mp4', 'audio/bird.wav'];

// 临时仿真期数工程：一期有完整来源与素材（含坏 mp4、缺文件、无候选），一期只有杂项文件。
async function makeIssueProjects(base) {
  const projects = join(base, 'projects');
  const dir = join(projects, ISSUE, '制作');
  await mkdir(join(dir, 'assets'), { recursive: true });
  await mkdir(join(dir, 'audio'), { recursive: true });
  await writeFile(join(dir, 'draft.json'), JSON.stringify(DRAFT_JSON));
  await writeFile(join(dir, 'project.json'), JSON.stringify(PROJECT_JSON));
  await writeFile(join(dir, 'production.json'), JSON.stringify(PRODUCTION_JSON));
  await writeFile(join(dir, 'assets/shot-01.png'), pngImage(64, 40, 60, 110, 220));
  await writeFile(join(dir, 'assets/shot-02.png'), pngImage(64, 40, 235, 145, 40));
  await writeFile(join(dir, 'assets/shot-03.mp4'), Buffer.from('not a real mp4 payload')); // 解码失败样例
  await writeFile(join(dir, 'audio/bird.wav'), wavBytes());
  const issue02 = join(projects, '第02期-空档期');
  await mkdir(issue02, { recursive: true });
  await writeFile(join(issue02, 'notes.md'), 'x');
  return projects;
}

// 读取原始三文件与媒体的字节快照，供「原文件不变」断言使用。
async function snapshotSources(projects) {
  const dir = join(projects, ISSUE, '制作');
  const files = {};
  for (const name of [...SOURCE_FILES, ...MEDIA_FILES]) files[name] = await readFile(join(dir, name));
  return files;
}
async function assertSourcesUnchanged(projects, before) {
  const dir = join(projects, ISSUE, '制作');
  for (const [name, bytes] of Object.entries(before)) {
    assert.deepEqual(await readFile(join(dir, name)), bytes, `原始文件未被写入：${name}`);
  }
}

// 写开关只在隔离环境生效：进服务前设置，退出后恢复（start 失败也恢复）。
// 模拟执行服务未连接，素材接口照常可用（关联任务为空）。
// Close the browsers belonging to each server instance before closing that server.
// A Chromium client can keep a local media/HTTP connection open on failure;
// waiting for server.close() first makes cleanup depend on the later t.after.
const clients = new AsyncLocalStorage();
async function localBrowser() {
  const browser=await chromium.launch({timeout:30_000});
  clients.getStore().push(browser);
  return browser;
}
async function withWorkbench(projectsRoot, run, { write = true } = {}) {
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE = write ? '1' : '0';
  let workbench;
  const browsers=[];
  try {
    workbench = createWorkbench({
      projectsRoot,
      port: 0,
      host: '127.0.0.1',
    });
    await workbench.start();
    const origin = `http://127.0.0.1:${workbench.server.address().port}`;
    return await clients.run(browsers,()=>run(origin, workbench));
  } finally {
    try { await Promise.all(browsers.map(browser=>browser.close())); }
    finally { await workbench?.close(); }
    if (previous === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
    else process.env.STUDIO_WORKBENCH_WRITE = previous;
  }
}

const draftUrl = (origin, id = ISSUE) => `${origin}/api/projects/${encodeURIComponent(id)}/storyboard-draft`;
const storyboardUrl = (id = ISSUE) => `/storyboard.html?project=${encodeURIComponent(id)}`;

// 用真实 API 预置一份草稿（不经过 UI），返回落盘版本。
async function apiFirstSave(origin) {
  const res = await fetch(draftUrl(origin));
  assert.equal(res.status, 404);
  const snapshot = await res.json();
  const payload = {
    baseRevision: 0,
    sources: snapshot.sources,
    doc: { projectId: snapshot.storyboard.projectId, shots: snapshot.storyboard.shots, warnings: [...snapshot.storyboard.warnings] },
  };
  const put = await fetch(draftUrl(origin), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(payload),
  });
  const body = await put.json();
  assert.equal(put.status, 200, JSON.stringify(body));
  return body.version;
}
async function apiSaveDoc(origin, version, doc) {
  const put = await fetch(draftUrl(origin), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ baseRevision: version, doc }),
  });
  const body = await put.json();
  assert.equal(put.status, 200, JSON.stringify(body));
  return body.version;
}const readDiskDraft = async projects =>
  JSON.parse(await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8'));

// 打开真实页面：页面异常与控制台错误记录在案（浏览器会把预期的 404/409/503 网络响应
// 记成 console 资源错误，这些状态在各测试里都有显式断言，故不计入 failures）。
async function openPage(t, origin, path, { width = 1280, height = 800 } = {}) {
  const browser = await localBrowser();
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  const failures = [];
  const dialogs = [];
  page.on('pageerror', error => failures.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      failures.push(`console: ${message.text()}`);
    }
  });
  page.on('dialog', dialog => { dialogs.push(dialog.type()); dialog.accept(); });
  t.after(() => { if (failures.length) console.error(failures.join('\n')); });
  await page.goto(`${origin}${path}`);
  return { browser, context, page, failures, dialogs };
}
async function waitReady(page) {
  await page.waitForSelector('.sb-shot', { timeout: 15000 });
}
// 页面内放弃确认 <dialog>：确认放弃返回 true，继续编辑返回 false。
async function settleDiscard(page, confirm) {
  await page.waitForSelector('#discard[open]');
  await page.click(confirm ? '#discard-confirm' : '#discard-cancel');
}

const shotDir = mkdtempSync(join(tmpdir(), 'storyboard-e2e-'));
const shotPath = async (page, name) => {
  const file = join(shotDir, name);
  await writeFile(file, await page.screenshot());
  return file;
};
console.log(`截图目录：${shotDir}`);

test('首页选期进入分镜页与返回路径：中文编号 URL 往返还原选中', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-nav-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, '/index.html');
    await page.waitForSelector('.project-item');
    // 静态白名单：分镜页与两个浏览器纯模块可达，tools/ 其余文件不公开
    assert.equal((await fetch(`${origin}/storyboard.html`)).status, 200);
    assert.equal((await fetch(`${origin}/storyboard.js`)).headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal((await fetch(`${origin}/tools/workbench-storyboard.mjs`)).status, 200);
    assert.equal((await fetch(`${origin}/tools/workbench-storyboard-edit.mjs`)).status, 200);
    assert.equal((await fetch(`${origin}/tools/workbench.mjs`)).status, 404, '服务入口模块不公开');
    assert.equal((await fetch(`${origin}/tools/workbench-draft.mjs`)).status, 404, '草稿后端模块不公开');

    // 首期自动选中后分镜入口出现，链接按 URL 规则携带中文编号
    assert.match(await page.locator('#current-project').innerText(), /第10期-联调牧场/);
    assert.equal(await page.locator('#storyboard-link').isHidden(), false);
    const href = await page.locator('#storyboard-link').getAttribute('href');
    assert.equal(href, `/storyboard.html?project=${encodeURIComponent(ISSUE)}`);
    await shotPath(page, 'desktop-index.png');

    await page.click('#storyboard-link');
    await waitReady(page);
    assert.equal(new URL(page.url()).pathname, '/storyboard.html');
    assert.equal(new URL(page.url()).searchParams.get('project'), ISSUE, '中文编号经 URL 往返不变');
    assert.match(await page.locator('#list-title').innerText(), /第10期-联调牧场/);
    assert.equal(await page.locator('.sb-shot').count(), 6);
    // 真实模式没有模拟入口与内存原型说明
    assert.equal(await page.locator('#sim-block').isHidden(), true);
    assert.match(await page.locator('#memory-note').innerText(), /workbench-draft\.json/);
    await shotPath(page, 'desktop-storyboard-list.png');

    // 返回素材库：链接带 ?project= 还原当期选中
    assert.equal(await page.locator('#back-to-library').getAttribute('href'), `/index.html?project=${encodeURIComponent(ISSUE)}`);
    await page.click('#back-to-library');
    await page.waitForSelector('.project-item');
    assert.match(await page.locator('#current-project').innerText(), /第10期-联调牧场/, '返回后选中当期');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('无草稿首存改一镜：真实 GET/PUT 落盘，其余镜头与原三文件、媒体不变', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-first-'));
  const projects = await makeIssueProjects(base);
  const before = await snapshotSources(projects);
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    // 首存基线：404 附服务端重建快照（先抓一份，供「其余镜头不变」比对）
    const snapshot = await (await fetch(draftUrl(origin))).json();
    assert.equal(snapshot.version, 0);
    assert.equal(await page.locator('#state-banner').isHidden(), false);
    assert.match(await page.locator('#banner-text').innerText(), /尚无草稿/);
    assert.match(await page.locator('#banner-text').innerText(), /版本 0/);
    assert.match(await page.locator('#dirty').innerText(), /尚未保存 · 基线版本 0/);
    assert.match(await page.locator('#revision').innerText(), /落盘版本 0/);
    assert.match(await page.locator('#top-note').innerText(), /草稿写入已开启/);

    // 缺文件 / 来源不明 / 无候选 / 未知时长 / 多候选 / 跨镜字幕
    const shot4 = await page.locator('.sb-shot[data-id="shot-04"]').innerText();
    assert.match(shot4, /来源不明/);
    const shot5 = await page.locator('.sb-shot[data-id="shot-05"]').innerText();
    assert.match(shot5, /未知时长/);
    assert.match(shot5, /缺文件/);
    assert.match(shot5, /无候选/);
    const shot2 = await page.locator('.sb-shot[data-id="shot-02"]').innerText();
    assert.match(shot2, /V02、V03/, '一镜多候选按记录顺序展示');
    await page.click('.sb-shot[data-id="shot-02"]');
    assert.match(await page.locator('#meta').innerText(), /跨镜字幕：清晨的牧场/);
    await page.click('.sb-shot[data-id="shot-03"]');
    assert.match(await page.locator('#meta').innerText(), /跨镜字幕：清晨的牧场/, '跨镜字幕同时命中两镜');

    if (await page.locator('#timeline').isVisible()) await page.locator('.timeline-close').click();
    // 媒体映射：来源路径 → 已收录素材的同源 /media/ URL；未收录与解码失败如实展示
    await page.click('.sb-shot[data-id="shot-01"]');
    await page.waitForFunction(() => {
      const img = document.querySelector('#media img');
      return img && img.complete && img.naturalWidth > 0;
    });
    assert.match(await page.locator('#media img').getAttribute('src'), /^\/media\//, '预览用同源媒体 URL');
    assert.equal(await page.locator('#media img').evaluate(img => img.naturalWidth), 64, 'PNG 正常解码');
    assert.match(await page.locator('#meta').innerText(), /assets\/shot-01\.png/);
    await page.click('.sb-shot[data-id="shot-06"]');
    assert.equal(await page.locator('#media audio').count(), 1, '音频素材出原生控件');
    await page.click('.sb-shot[data-id="shot-04"]');
    assert.match(await page.locator('#media').innerText(), /来源不明：没有可预览的来源文件/);
    await page.click('.sb-shot[data-id="shot-05"]');
    assert.match(await page.locator('#media').innerText(), /缺文件：没有可预览的来源文件/);
    await page.click('.sb-shot[data-id="shot-03"]');
    await page.waitForSelector('#media.sb-media--missing');
    assert.match(await page.locator('#media').innerText(), /无法解码/, '坏 mp4 解码失败如实提示');
    await shotPath(page, 'desktop-firstsave-detail.png');

    // 改一镜首存
    await page.click('.sb-shot[data-id="shot-01"]');
    await page.fill('#f-narration', '清晨牧场，雾气未散');
    await page.fill('#f-duration', '4.5');
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已落盘为版本 1'));
    assert.match(await page.locator('#dirty').innerText(), /已落盘版本 1/);
    assert.equal(await page.locator('#state-banner').isHidden(), true, '首存后基线横幅消失');
    await shotPath(page, 'desktop-firstsave-saved.png');

    // 磁盘草稿：版本 1、带 sources、改的是 shot-01，其余镜头与首存快照一致
    const disk = await readDiskDraft(projects);
    assert.equal(disk.version, 1);
    assert.equal(disk.projectId, ISSUE);
    assert.equal(disk.doc.shots[0].narration, '清晨牧场，雾气未散');
    assert.equal(disk.doc.shots[0].duration, 4.5);
    assert.deepEqual(disk.doc.shots.map(shot => shot.id), snapshot.storyboard.shots.map(shot => shot.id), '镜头集合不变');
    for (let i = 1; i < disk.doc.shots.length; i += 1) {
      const shot = disk.doc.shots[i];
      const baseShot = snapshot.storyboard.shots[i];
      assert.deepEqual(shot.source, baseShot.source, `${shot.id} source 不变`);
      assert.deepEqual([shot.start, shot.end], [baseShot.start, baseShot.end], `${shot.id} 原始时间不变`);
      assert.deepEqual(shot.candidateIds, baseShot.candidateIds, `${shot.id} 候选不变`);
      assert.deepEqual(shot.captionTexts, baseShot.captionTexts, `${shot.id} 字幕不变`);
      assert.equal(shot.locked, false, `${shot.id} 未锁定`);
    }
    assert.deepEqual(disk.doc.shots.find(shot => shot.id === 'shot-02').candidateIds, ['V02', 'V03'], '多候选落盘');
    // sources 回执与首存时 GET 的指纹一致
    const draftBytes = (await readFile(join(projects, ISSUE, '制作', 'draft.json'))).length;
    assert.equal(disk.sources.draft.bytes, draftBytes);
    // 素材 URL 仍然可取：预览用的 /media/ 路径指向真实文件
    const assets = (await (await fetch(`${origin}/api/projects/${encodeURIComponent(ISSUE)}/assets`)).json()).assets;
    const assetUrl = assets.find(asset => asset.path === '制作/assets/shot-01.png').url;
    assert.equal((await fetch(`${origin}${assetUrl}`)).status, 200);

    // 原始工程三文件与媒体文件字节不变
    await assertSourcesUnchanged(projects, before);
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('刷新与服务重启后恢复草稿；再编辑、撤回、锁定落盘与独立确认解锁', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-resume-'));
  const projects = await makeIssueProjects(base);
  const before = await snapshotSources(projects);
  await withWorkbench(projects, async origin => {
    assert.equal(await apiFirstSave(origin), 1);
    // 再经真实 API 保存一版旁白（版本 2），供刷新恢复与撤回验证
    const draft = await readDiskDraft(projects);
    draft.doc.shots.find(shot => shot.id === 'shot-06').narration = '暮色里的羊群';
    assert.equal(await apiSaveDoc(origin, 1, draft.doc), 2);

    const { page, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    // 刷新恢复：落盘版本 2、旁白与锁定状态来自磁盘，无基线横幅
    assert.equal(await page.locator('#state-banner').isHidden(), true);
    assert.match(await page.locator('#dirty').innerText(), /已落盘版本 2/);
    await page.click('.sb-shot[data-id="shot-06"]');
    assert.equal(await page.locator('#f-narration').inputValue(), '暮色里的羊群');
    assert.equal(await page.locator('#undo').isDisabled(), true, '刷新后没有可撤回历史，不伪称可撤回');
    await assertSourcesUnchanged(projects, before);
    assert.deepEqual(failures, []);
  });

  // 服务重启（同一工程重新起服务）：草稿仍在，写锁已随关闭释放
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    assert.match(await page.locator('#dirty').innerText(), /已落盘版本 2/, '重启后草稿仍在');
    await page.click('.sb-shot[data-id="shot-06"]');
    assert.equal(await page.locator('#f-narration').inputValue(), '暮色里的羊群');

    // 再编辑与撤回：撤回只在内存，落盘靠保存
    await page.fill('#f-narration', '黄昏归圈的羊群');
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已落盘为版本 3'));
    await page.click('#undo');
    assert.match(await page.locator('#status').innerText(), /已撤回：分镜 shot-06 的旁白编辑/);
    assert.match(await page.locator('#dirty').innerText(), /未落盘 1 处/, '撤回后与落盘内容出现差异');
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已落盘为版本 4'));
    const disk4 = await readDiskDraft(projects);
    assert.equal(disk4.doc.shots.find(shot => shot.id === 'shot-06').narration, '暮色里的羊群', '撤回后保存把磁盘恢复为上一版内容');
    assert.equal(disk4.version, 4);

    // 锁定 → 保存落盘；撤回被锁定屏障挡住；刷新后仍锁定且不伪称可撤回
    await page.click('.sb-shot[data-id="shot-03"]');
    await page.click('#toggle-lock');
    assert.match(await page.locator('#status').innerText(), /已锁定/);
    assert.match(await page.locator('#dirty').innerText(), /未落盘 1 处/);
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已落盘为版本 5'));
    const disk5 = await readDiskDraft(projects);
    assert.equal(disk5.doc.shots.find(shot => shot.id === 'shot-03').locked, true, '锁定落盘');
    assert.equal(await page.locator('#undo').isDisabled(), true, '锁定是撤回屏障');
    await shotPath(page, 'desktop-locked.png');
    await page.reload();
    await waitReady(page);
    await page.click('.sb-shot[data-id="shot-03"]');
    assert.match(await page.locator('.sb-shot[data-id="shot-03"]').innerText(), /已锁定/);
    assert.equal(await page.locator('#f-prompt').isDisabled(), true, '锁定镜头编辑区禁用');
    assert.equal(await page.locator('#undo').isDisabled(), true, '刷新后无可撤回历史');

    // 解锁：独立确认对话框；取消不动磁盘，确认后服务端落盘解锁
    await page.click('#toggle-lock');
    await page.waitForSelector('#unlock-confirm[open]');
    await page.click('#unlock-cancel');
    assert.equal((await readDiskDraft(projects)).version, 5, '取消解锁不落盘');
    await page.click('#toggle-lock');
    await page.waitForSelector('#unlock-confirm[open]');
    assert.match(await page.locator('#unlock-detail').innerText(), /独立解锁命令/);
    await page.click('#unlock-ok');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已解锁并落盘为版本 6'));
    const disk6 = await readDiskDraft(projects);
    assert.equal(disk6.doc.shots.find(shot => shot.id === 'shot-03').locked, false, '确认后解锁落盘');
    assert.equal(await page.locator('#f-prompt').isDisabled(), false, '解锁后恢复编辑');
    await assertSourcesUnchanged(projects, before);
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('双窗口并发：旧版本保存 409，输入保留不自动覆盖，重读以服务端为准', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-conflict-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    assert.equal(await apiFirstSave(origin), 1);
    const browser = await localBrowser();
    const makePage = async () => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const failures = [];
      page.on('pageerror', error => failures.push(`pageerror: ${error.message}`));
      page.on('console', message => {
        if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
          failures.push(`console: ${message.text()}`);
        }
      });
      await page.goto(`${origin}${storyboardUrl()}`);
      await waitReady(page);
      return { context, page, failures };
    };
    const a = await makePage();
    const b = await makePage();

    // A 编辑并保存到版本 2
    await a.page.click('.sb-shot[data-id="shot-01"]');
    await a.page.fill('#f-narration', 'A 窗口的修改');
    await a.page.click('#save');
    await a.page.waitForFunction(() => document.getElementById('status').textContent.includes('已落盘为版本 2'));

    // B 仍基于版本 1 编辑保存 → 409：输入保留、不覆盖磁盘、给出明确指引
    await b.page.click('.sb-shot[data-id="shot-01"]');
    await b.page.fill('#f-narration', 'B 窗口的修改');
    await b.page.click('#save');
    await b.page.waitForFunction(() => document.getElementById('status').textContent.includes('保存被拒'));
    assert.match(await b.page.locator('#status').innerText(), /其他窗口/);
    assert.equal(await b.page.locator('#f-narration').inputValue(), 'B 窗口的修改', '冲突后输入保留');
    assert.equal(await b.page.locator('#reread').isHidden(), false, '冲突后出现重读入口');
    assert.match(await b.page.locator('#banner-text').innerText(), /不会自动覆盖或重试/);
    const diskAfterConflict = await readDiskDraft(projects);
    assert.equal(diskAfterConflict.version, 2, '磁盘仍是 A 的版本');
    assert.equal(diskAfterConflict.doc.shots.find(shot => shot.id === 'shot-01').narration, 'A 窗口的修改');
    await shotPath(b.page, 'desktop-conflict-409.png');

    // B 不点保存也不会自动重试；重读经确认后以服务端版本重建
    await b.page.click('#reread');
    await settleDiscard(b.page, true);
    await b.page.waitForFunction(() => document.getElementById('status').textContent.includes('已重读服务端内容'));
    assert.equal(await b.page.locator('#f-narration').inputValue(), 'A 窗口的修改', '重读后表单以服务端为准');
    assert.match(await b.page.locator('#dirty').innerText(), /已落盘版本 2/);
    assert.equal(await b.page.locator('#reread').isHidden(), true);
    assert.equal((await readDiskDraft(projects)).version, 2, '重读不产生新版本');
    assert.deepEqual(a.failures, []);
    assert.deepEqual(b.failures, []);
    await a.context.close();
    await b.context.close();
  });
  await rm(base, { recursive: true, force: true });
});

test('默认只读与损坏草稿：写入未开启时只读浏览；损坏文件不被覆盖', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-readonly-'));
  const projects = await makeIssueProjects(base);
  // 默认服务（无 STUDIO_WORKBENCH_WRITE=1）：GET 可读，PUT 403，页面只读
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    assert.match(await page.locator('#banner-text').innerText(), /只读/);
    assert.match(await page.locator('#banner-text').innerText(), /STUDIO_WORKBENCH_WRITE=1/);
    await page.click('.sb-shot[data-id="shot-02"]');
    assert.equal(await page.locator('#f-prompt').isDisabled(), true, '只读时编辑区禁用');
    assert.equal(await page.locator('#save').isDisabled(), true);
    assert.equal(await page.locator('#toggle-lock').isDisabled(), true);
    assert.equal(await page.locator('#sim-block').isHidden(), true, '只读也不显示模拟入口');
    assert.match(await page.locator('#top-note').innerText(), /只读/);
    const put = await fetch(draftUrl(origin), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ baseRevision: 0, sources: { draft: null, project: null, production: null }, doc: { projectId: ISSUE, shots: [], warnings: [] } }),
    });
    assert.equal(put.status, 403, '服务端拒绝写入');
    assert.equal(await readdir(join(projects, ISSUE, '制作')).then(names => names.includes('workbench-draft.json')), false, '未落任何草稿文件');
    assert.deepEqual(failures, []);
  }, { write: false });

  // 损坏草稿：404 附快照与只读原因，文件不被覆盖
  await writeFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), '{corrupt!!', 'utf8');
  const corruptBytes = await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'));
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    assert.match(await page.locator('#banner-text').innerText(), /无法解析/);
    assert.match(await page.locator('#banner-text').innerText(), /人工核对/);
    assert.equal(await page.locator('.sb-shot').count(), 6, '损坏时仍展示服务端重建快照');
    await page.click('.sb-shot[data-id="shot-01"]');
    assert.equal(await page.locator('#f-narration').isDisabled(), true);
    assert.equal(await page.locator('#save').isDisabled(), true);
    assert.deepEqual(await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json')), corruptBytes, '损坏文件原样保留');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('来源文件漂移：草稿转为只读冲突，保留草稿展示，不自动覆盖', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-drift-'));
  const projects = await makeIssueProjects(base);
  const before = await snapshotSources(projects);
  await withWorkbench(projects, async origin => {
    assert.equal(await apiFirstSave(origin), 1);
    // 来源变化：改写 draft.json（模拟工程在他处更新）
    const drifted = JSON.parse(await readFile(join(projects, ISSUE, '制作', 'draft.json'), 'utf8'));
    drifted.captions[0].text = '片头字幕（已修订）';
    await writeFile(join(projects, ISSUE, '制作', 'draft.json'), JSON.stringify(drifted));

    const { page, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    assert.equal(await page.locator('#state-banner').isHidden(), false);
    assert.match(await page.locator('#banner-text').innerText(), /来源文件已变化/);
    assert.match(await page.locator('#banner-text').innerText(), /只读冲突/);
    await page.click('.sb-shot[data-id="shot-01"]');
    assert.equal(await page.locator('#f-narration').isDisabled(), true, '漂移时编辑禁用');
    assert.equal(await page.locator('#save').isDisabled(), true);
    // 草稿内容仍在展示：版本 1 的旁白（空）与字幕来自旧草稿基线
    assert.match(await page.locator('#revision').innerText(), /落盘版本 1/);
    const disk = await readDiskDraft(projects);
    assert.equal(disk.version, 1, '漂移不改磁盘草稿');
    await assertSourcesUnchanged(projects, { ...before, 'draft.json': await readFile(join(projects, ISSUE, '制作', 'draft.json')) });
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('断盘恢复：拔盘时整页说明与重试，接回后从真实文件恢复', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-offline-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    assert.equal(await apiFirstSave(origin), 1);
    const draftBytes = await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'));
    const sourceBytes = await snapshotSources(projects);
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    assert.match(await page.locator('#dirty').innerText(), /已落盘版本 1/);

    // 模拟拔盘：工程根整体移除
    await rm(projects, { recursive: true, force: true });
    await page.reload();
    await page.waitForSelector('#load-state:not([hidden])', { timeout: 15000 });
    assert.match(await page.locator('#load-state-detail').innerText(), /外接盘|重新连接/);
    assert.equal(await page.locator('.sb-shell').isHidden(), true, '断盘时不展示旧数据');
    await shotPath(page, 'desktop-offline.png');

    // 重新接盘：字节原样恢复（测试装置模拟盘内容回归），点重试后从真实文件恢复
    await mkdir(join(projects, ISSUE, '制作'), { recursive: true });
    for (const [name, bytes] of Object.entries(sourceBytes)) {
      await mkdir(dirname(join(projects, ISSUE, '制作', name)), { recursive: true });
      await writeFile(join(projects, ISSUE, '制作', name), bytes);
    }
    await writeFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), draftBytes);
    await mkdir(join(projects, '第02期-空档期'), { recursive: true });
    await page.click('#load-retry');
    await waitReady(page);
    assert.match(await page.locator('#dirty').innerText(), /已落盘版本 1/, '接回后草稿恢复');
    await page.click('.sb-shot[data-id="shot-01"]');
    if (await page.locator('#timeline').isVisible()) await page.locator('.timeline-close').click();
    await page.waitForSelector('#media img', { timeout: 15000 });
    await page.waitForFunction(() => {
      const img = document.querySelector('#media img');
      return img && img.complete && img.naturalWidth > 0;
    }, undefined, { timeout: 15000 });
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('手机逐层返回：列表→详情→返回→返回素材库，无横向溢出', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-mobile-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    assert.equal(await apiFirstSave(origin), 1);
    const { page, failures } = await openPage(t, origin, storyboardUrl(), { width: 390, height: 844 });
    await waitReady(page);
    assert.equal(await page.locator('.sb-list').isVisible(), true);
    assert.equal(await page.locator('.sb-detail').isVisible(), false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '列表层无横向溢出');
    await shotPath(page, 'mobile-list.png');

    await page.click('.sb-shot[data-id="shot-02"]');
    assert.equal(await page.locator('.sb-detail').isVisible(), true);
    assert.equal(await page.locator('.sb-list').isVisible(), false);
    await shotPath(page, 'mobile-detail.png');

    await page.click('#back-to-list');
    assert.equal(await page.locator('.sb-list').isVisible(), true);

    // 从分镜直接返回该期素材；项目选择器留在上一级，切换入口可达。
    await page.click('#back-to-library');
    await page.waitForSelector('#current-project');
    await page.click('#back-to-projects');
    const activeProject = page.locator('.project-item[aria-current="true"]');
    assert.equal(await activeProject.getAttribute('data-id'), '第10期-联调牧场');
    await activeProject.click();
    assert.match(await page.locator('#current-project').innerText(), /第10期-联调牧场/);
    assert.equal(await page.locator('#storyboard-link').isHidden(), false);
    await shotPath(page, 'mobile-index.png');
    assert.deepEqual(failures, []);

    // 素材库窄屏往返：进入当期素材列表后分镜入口可见
    await page.click('#storyboard-link');
    await waitReady(page);
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}px 无横向溢出`);
    }
    // 320px 真机档截图：列表、详情与首页各一张，供目检
    await page.setViewportSize({ width: 320, height: 844 });
    await shotPath(page, 'mobile-storyboard-320.png');
    await page.click('.sb-shot[data-id="shot-01"]');
    await page.waitForSelector('.sb-detail');
    await shotPath(page, 'mobile-detail-320.png');
    await page.goto(`${origin}/index.html`);
    await page.waitForSelector('.project-item');
    await shotPath(page, 'mobile-index-320.png');
    assert.deepEqual(failures, [], '320px 截图段无页面异常');
  });
  await rm(base, { recursive: true, force: true });
});

// ── 4C1 验收返工（真实在途、断线、本地锁、缺号只读展示） ──────────────

// 页面级 PUT 拦截：route.fetch 仍到达真实后端（契约不变），再按脚本决定放行/中断。
function interceptDraftPut(page, handle) {
  return page.route('**/storyboard-draft', async route => {
    if (route.request().method() !== 'PUT') return void route.continue();
    await handle(route);
  });
}

test('保存在途冻结：PUT 回执延迟期间控件冻结、不能改输新内容，回执后恢复且不重复落盘', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-inflight-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    let putCount = 0;
    let releaseGate;
    const gate = new Promise(done => { releaseGate = done; });
    t.after(()=>releaseGate());
    await interceptDraftPut(page, async route => {
      putCount += 1;
      const response = await route.fetch(); // 真实后端已处理并落盘
      await gate;                           // 先不 fulfill：页面停在在途
      await route.fulfill({ response });
    });
    await waitReady(page);
    await page.click('.sb-shot[data-id="shot-01"]');
    await page.fill('#f-prompt', '在途前的提示词 A');
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('正在保存'));

    // 在途：编辑、保存、锁定、排序全部冻结；切镜头被拒绝，选中不变
    assert.equal(await page.locator('#f-prompt').isDisabled(), true, '在途期间表单冻结');
    assert.equal(await page.locator('#save').isDisabled(), true);
    assert.equal(await page.locator('#toggle-lock').isDisabled(), true);
    assert.equal(await page.locator('#move-up').isDisabled(), true);
    assert.equal(await page.locator('#undo').isDisabled(), true);
    await page.click('.sb-shot[data-id="shot-02"]');
    assert.equal(await page.locator('.sb-shot[data-id="shot-01"]').getAttribute('aria-current'), 'true', '在途期间不能切换镜头');
    await shotPath(page, 'desktop-inflight-frozen.png');

    releaseGate();
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已落盘为版本 1'));
    assert.equal(putCount, 1, '回执后不重复请求');
    assert.equal(await page.locator('#f-prompt').inputValue(), '在途前的提示词 A', '回执后表单与落盘一致');
    assert.equal(await page.locator('#f-prompt').isDisabled(), false, '回执后解冻');
    assert.equal(await page.locator('#save').isDisabled(), false);
    assert.match(await page.locator('#dirty').innerText(), /已落盘版本 1/);
    // 回执后重复点保存：没有可落盘差异，不发新请求
    await page.click('#save');
    assert.match(await page.locator('#status').innerText(), /没有需要保存的修改/);
    await new Promise(done => setTimeout(done, 600));
    assert.equal(putCount, 1, '重复保存不发 PUT');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('断线首存：请求未送达不丢输入、不自动重试，formRevision 同步后手动保存成功', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-netfail-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    let putCount = 0;
    await interceptDraftPut(page, async route => {
      putCount += 1;
      if (putCount === 1) return void route.abort('connectionreset'); // 首次 PUT 未送达后端
      return void route.continue();
    });
    await waitReady(page);
    await page.click('.sb-shot[data-id="shot-01"]');
    await page.fill('#f-narration', '断线前的旁白');
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('保存未完成'));
    assert.equal(await page.locator('#f-narration').inputValue(), '断线前的旁白', '失败后输入保留');
    assert.equal(await readdir(join(projects, ISSUE, '制作')).then(names => names.includes('workbench-draft.json')), false, '未送达则不落盘');
    // 不自动重试：静置一段时间后请求数不变
    await new Promise(done => setTimeout(done, 1200));
    assert.equal(putCount, 1, '失败后不自动重试');
    assert.equal(await page.locator('#save').isDisabled(), false, '失败后控件恢复');
    assert.equal(await page.locator('#f-narration').isDisabled(), false, '失败后表单可继续编辑');

    // 接回后手动保存：本地版本已同步，不再被表单版本检查截住，第二次 PUT 成功
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已落盘为版本 1'));
    assert.equal(putCount, 2, '手动保存发出第二次 PUT');
    const disk = await readDiskDraft(projects);
    assert.equal(disk.version, 1);
    assert.equal(disk.doc.shots.find(shot => shot.id === 'shot-01').narration, '断线前的旁白');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('回执断线：后端已落盘但页面未收到，重存 409 后人工重读，不自动覆盖', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-acklost-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    let putCount = 0;
    await interceptDraftPut(page, async route => {
      putCount += 1;
      if (putCount === 1) {
        const response = await route.fetch(); // 后端已写入版本 1
        return void route.abort('connectionreset'); // 回执不送达页面
      }
      return void route.continue();
    });
    await waitReady(page);
    await page.click('.sb-shot[data-id="shot-01"]');
    await page.fill('#f-narration', '第一次的旁白 A');
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('保存未完成'));
    const disk1 = await readDiskDraft(projects);
    assert.equal(disk1.version, 1, '后端已落盘版本 1');
    assert.equal(disk1.doc.shots.find(shot => shot.id === 'shot-01').narration, '第一次的旁白 A');

    // 页面不知道已落盘：改输入后手动重存 → 409，输入保留、磁盘不被覆盖
    await page.fill('#f-narration', '第二次的旁白 B');
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('保存被拒'));
    assert.equal(putCount, 2);
    assert.equal(await page.locator('#f-narration').inputValue(), '第二次的旁白 B', '冲突后本地输入保留');
    assert.equal(await page.locator('#reread').isDisabled(), false, '冲突后有可用的重读入口');
    const disk2 = await readDiskDraft(projects);
    assert.equal(disk2.version, 1, '409 不覆盖磁盘');
    assert.equal(disk2.doc.shots.find(shot => shot.id === 'shot-01').narration, '第一次的旁白 A');
    await shotPath(page, 'desktop-acklost-409.png');

    // 人工核对后重读：确认放弃本地内容，以服务端为准；取消则保留本地
    await page.click('#reread');
    await settleDiscard(page, false);
    assert.equal(await page.locator('#f-narration').inputValue(), '第二次的旁白 B', '取消重读不丢本地内容');
    await page.click('#reread');
    await settleDiscard(page, true);
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已重读服务端内容'));
    assert.equal(await page.locator('#f-narration').inputValue(), '第一次的旁白 A', '确认重读后以服务端为准');
    assert.match(await page.locator('#dirty').innerText(), /已落盘版本 1/);
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('离开保护边界：刚打开、只读、损坏草稿未修改时返回不误报，未落盘与在途必提醒', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-leave-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    // 无草稿刚打开：不应误报离开确认
    const first = await openPage(t, origin, storyboardUrl());
    await waitReady(first.page);
    await first.page.reload();
    await waitReady(first.page);
    assert.equal(first.dialogs.length, 0, '无草稿未修改直接刷新不提醒');
    // 有未落盘修改：提醒
    await first.page.click('.sb-shot[data-id="shot-01"]');
    await first.page.fill('#f-narration', '未落盘的修改');
    await first.page.reload();
    await waitReady(first.page);
    assert.equal(first.dialogs.length, 1, '未落盘修改刷新前提醒');
    assert.deepEqual(first.failures, []);
  }, { write: true });

  // 默认只读：未修改直接返回不误报
  await withWorkbench(projects, async origin => {
    const { page, dialogs, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    await page.reload();
    await waitReady(page);
    assert.equal(dialogs.length, 0, '只读未修改直接刷新不提醒');
    assert.deepEqual(failures, []);
  }, { write: false });

  // 损坏草稿：只读展示，未修改返回不误报
  await writeFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), '{corrupt!!', 'utf8');
  await withWorkbench(projects, async origin => {
    const { page, dialogs, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    await page.reload();
    await waitReady(page);
    assert.equal(dialogs.length, 0, '损坏草稿只读展示未修改刷新不提醒');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('本地未落盘锁：解锁不发 PUT，撤回恢复锁，保存落盘；磁盘锁仍走独立命令', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-localock-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    let putCount = 0;
    await interceptDraftPut(page, async route => {
      putCount += 1;
      return void route.continue();
    });
    await waitReady(page);
    // 无草稿（首存基线）：锁定是纯本地状态
    await page.click('.sb-shot[data-id="shot-02"]');
    await page.click('#toggle-lock');
    assert.match(await page.locator('#status').innerText(), /已锁定/);
    await page.click('#toggle-lock');
    await page.waitForSelector('#unlock-confirm[open]');
    assert.match(await page.locator('#unlock-detail').innerText(), /尚未保存到磁盘/, '本地锁解锁文案按磁盘锁状态区分');
    await page.click('#unlock-ok');
    assert.match(await page.locator('#status').innerText(), /已解锁（本地，未落盘）/);
    assert.equal(putCount, 0, '纯本地解锁不发 PUT');
    // 撤回恢复本地锁，再保存落盘
    await page.click('#undo');
    assert.match(await page.locator('.sb-shot[data-id="shot-02"]').innerText(), /已锁定/, '撤回恢复本地锁定');
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已落盘为版本 1'));
    assert.equal(putCount, 1);
    const disk1 = await readDiskDraft(projects);
    assert.equal(disk1.doc.shots.find(shot => shot.id === 'shot-02').locked, true, '锁定落盘');

    // 已有草稿：对磁盘未锁定的镜头做本地锁再解锁，同样不发 PUT
    await page.click('.sb-shot[data-id="shot-04"]');
    await page.click('#toggle-lock');
    await page.click('#toggle-lock');
    await page.waitForSelector('#unlock-confirm[open]');
    await page.click('#unlock-ok');
    assert.match(await page.locator('#status').innerText(), /已解锁（本地，未落盘）/);
    await new Promise(done => setTimeout(done, 600));
    assert.equal(putCount, 1, '本地锁解锁仍不发 PUT');
    assert.equal((await readDiskDraft(projects)).version, 1, '磁盘版本不变');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('缺号分镜：按 4A1 只读展示镜头与告警，禁写，不整页不可用', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-missingid-'));
  const projects = await makeIssueProjects(base);
  // draft.json 后两镜缺 id：服务端重建含缺编号镜头 + 告警，saveable=false
  const brokenDraft = {
    shots: [
      { id: 'shot-01', source: 'assets/shot-01.png', start: 0, end: 4 },
      { source: 'assets/shot-02.png', start: 4, end: 8.5 },
      { source: 'assets/shot-02.png', start: 8.5, end: 12 },
    ],
  };
  await writeFile(join(projects, ISSUE, '制作', 'draft.json'), JSON.stringify(brokenDraft));
  // Legacy draft-only fixture: project.json takes precedence when populated.
  await writeFile(join(projects, ISSUE, '制作', 'project.json'), JSON.stringify({ ...PROJECT_JSON, shots: [] }));
  await withWorkbench(projects, async origin => {
    const { page, dialogs, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    // 镜头仍展示（含缺编号条目），整页不进入错误兜底
    assert.equal(await page.locator('.sb-loadstate').isHidden(), true, '缺号不整页不可用');
    assert.equal(await page.locator('.sb-shot').count(), 3);
    assert.match(await page.locator('.sb-shot').nth(1).innerText(), /（缺编号）/, '缺编号镜头按占位名展示');
    assert.match(await page.locator('.sb-shot').nth(1).innerText(), /4\.5 秒/, '缺号镜头时长等元信息仍可读');
    // 告警与只读横幅
    assert.match(await page.locator('#log-list').innerText(), /缺编号/);
    assert.match(await page.locator('#banner-text').innerText(), /缺号或重号/);
    assert.match(await page.locator('#dirty').innerText(), /只读/);
    // 全部编辑入口禁用
    await page.locator('.sb-shot').first().click();
    assert.equal(await page.locator('#f-narration').isDisabled(), true);
    assert.equal(await page.locator('#save').isDisabled(), true);
    assert.equal(await page.locator('#toggle-lock').isDisabled(), true);
    assert.equal(await page.locator('#move-up').isDisabled(), true);
    // 逐行独立：两条缺编号行各自可点击，显示本行顺序与时间，仅一行选中
    await page.locator('.sb-shot').nth(1).click();
    let meta = await page.locator('#meta').innerText();
    assert.match(meta, /第 2 \/ 3 镜/, '缺编号第一行独立选中');
    assert.match(meta, /4 秒 – 8\.5 秒/);
    assert.equal(await page.locator('.sb-shot[aria-current="true"]').count(), 1);
    assert.equal(await page.locator('#detail-title').innerText(), '（缺编号）');
    await page.locator('.sb-shot').nth(2).click();
    meta = await page.locator('#meta').innerText();
    assert.match(meta, /第 3 \/ 3 镜/, '缺编号第二行独立选中');
    assert.match(meta, /8\.5 秒 – 12 秒/);
    assert.equal(await page.locator('.sb-shot[aria-current="true"]').count(), 1, '仅一行选中');
    await shotPath(page, 'desktop-missing-id-readonly.png');
    // 未修改返回不误报
    await page.reload();
    await waitReady(page);
    assert.equal(dialogs.length, 0, '只读展示未修改刷新不提醒');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('重号分镜：只读展示，逐行独立点击详情与窄屏回焦正确，刷新不误报', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-dupid-'));
  const projects = await makeIssueProjects(base);
  // draft.json 两个 shot-02（时间不同）：服务端重建重号镜头 + 告警，saveable=false
  const dupDraft = {
    shots: [
      { id: 'shot-01', source: 'assets/shot-01.png', start: 0, end: 4 },
      { id: 'shot-02', source: 'assets/shot-02.png', start: 4, end: 8.5 },
      { id: 'shot-02', source: 'assets/shot-02.png', start: 8.5, end: 12 },
    ],
  };
  await writeFile(join(projects, ISSUE, '制作', 'draft.json'), JSON.stringify(dupDraft));
  // Legacy draft-only fixture: project.json takes precedence when populated.
  await writeFile(join(projects, ISSUE, '制作', 'project.json'), JSON.stringify({ ...PROJECT_JSON, shots: [] }));
  await withWorkbench(projects, async origin => {
    const { page, dialogs, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    assert.equal(await page.locator('.sb-loadstate').isHidden(), true, '重号不整页不可用');
    assert.equal(await page.locator('.sb-shot').count(), 3);
    assert.match(await page.locator('#log-list').innerText(), /镜头编号重复：shot-02/);
    assert.match(await page.locator('#banner-text').innerText(), /缺号或重号/);
    // 只读且未改动：不显示假「已修改」徽标（重号列表自比不得产生假差异）
    assert.equal(await page.locator('.sb-badge--ok').count(), 0, '重号只读不显示已修改徽标');
    assert.equal(await page.locator('#f-narration').isDisabled(), true);
    assert.equal(await page.locator('#save').isDisabled(), true);
    // 桌面默认打开时间轴；收起后才加载镜头播放器（单播放器约束）。
    if (await page.locator('#timeline').isVisible()) await page.locator('.timeline-close').click();
    // 默认选第一行；两条重号行逐行独立点击，显示本行顺序与时间
    assert.equal(await page.locator('.sb-shot[aria-current="true"]').count(), 1);
    await page.locator('.sb-shot').nth(2).click();
    let meta = await page.locator('#meta').innerText();
    assert.match(meta, /第 3 \/ 3 镜/, '点击第二条重号行显示本行位置');
    assert.match(meta, /8\.5 秒 – 12 秒/, '点击第二条重号行显示本行时间，不串到第一条');
    assert.equal(await page.locator('#media img').count(), 1, '重号行来源照常映射预览');
    assert.equal(await page.locator('.sb-shot[aria-current="true"]').count(), 1, '仅一行选中');
    assert.equal(await page.locator('.sb-shot').nth(2).getAttribute('aria-current'), 'true');
    await page.locator('.sb-shot').nth(1).click();
    meta = await page.locator('#meta').innerText();
    assert.match(meta, /第 2 \/ 3 镜/);
    assert.match(meta, /4 秒 – 8\.5 秒/);
    assert.equal(await page.locator('.sb-shot').nth(1).getAttribute('aria-current'), 'true');
    assert.equal(await page.locator('.sb-shot[aria-current="true"]').count(), 1);
    await shotPath(page, 'desktop-duplicate-id-rows.png');

    if (await page.locator('#timeline').isVisible()) await page.locator('.timeline-close').click();
    // 窄屏：进入第二条重号行详情，返回列表后回焦本行（独立 UI 标识，非 id）
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.sb-shot').nth(2).click();
    assert.equal(await page.locator('.sb-detail').isVisible(), true);
    assert.match(await page.locator('#meta').innerText(), /第 3 \/ 3 镜/);
    await page.click('#back-to-list');
    assert.equal(await page.locator('.sb-list').isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.rowKey), 'shot-02#3', '窄屏返回后回焦本行（行键按位置序次）');

    await page.reload();
    await waitReady(page);
    assert.equal(dialogs.length, 0, '重号只读未修改刷新不提醒');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('正常模式排序：选中跟随同一镜头，不产生写请求', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-follow-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    let putCount = 0;
    await interceptDraftPut(page, async route => {
      putCount += 1;
      return void route.continue();
    });
    await waitReady(page);
    // 首存基线下排序是内存命令：选中按编号跟随移动后的镜头
    await page.click('.sb-shot[data-id="shot-03"]');
    await page.click('#move-up');
    assert.equal(await page.locator('.sb-shot[aria-current="true"]').count(), 1, '仅一行选中');
    assert.equal(await page.locator('.sb-shot').nth(1).getAttribute('aria-current'), 'true', '选中行停在新位置');
    assert.match(await page.locator('.sb-shot').nth(1).innerText(), /shot-03/, '选中跟随被移动镜头');
    assert.match(await page.locator('#meta').innerText(), /第 2 \/ 6 镜/);
    await page.click('#move-down');
    assert.match(await page.locator('#meta').innerText(), /第 3 \/ 6 镜/, '移回后选中仍跟随 shot-03');
    assert.equal(await page.locator('.sb-shot').nth(2).getAttribute('aria-current'), 'true');
    await new Promise(done => setTimeout(done, 600));
    assert.equal(putCount, 0, '排序不产生写请求');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

// ── 4C1 预览边界返工：空分镜列表 ──────────────────────────────────────

// 空草稿 envelope：doc.shots 为空但格式合法（模拟用户在他处清空镜头）。
async function writeEmptyDraftEnvelope(projects) {
  const disk = await readDiskDraft(projects);
  const empty = { ...disk, version: disk.version + 1, savedAt: new Date().toISOString(), doc: { projectId: disk.doc.projectId, shots: [], warnings: [] } };
  await writeFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), JSON.stringify(empty, null, 2));
  return empty.version;
}

test('空分镜列表：清晰空态、禁写不发 PUT、重读与返回路径可用，刷新不误报', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-empty-'));
  const projects = await makeIssueProjects(base);
  // draft.json 无镜头（老项目缺分镜形态）
  await writeFile(join(projects, ISSUE, '制作', 'draft.json'), JSON.stringify({ shots: [], captions: [] }));
  // Legacy draft-only fixture: project.json takes precedence when populated.
  await writeFile(join(projects, ISSUE, '制作', 'project.json'), JSON.stringify({ ...PROJECT_JSON, shots: [] }));
  await withWorkbench(projects, async origin => {
    const { page, dialogs, failures } = await openPage(t, origin, storyboardUrl());
    let putCount = 0;
    await interceptDraftPut(page, async route => {
      putCount += 1;
      return void route.continue();
    });
    // 空列表没有 .sb-shot：等空态说明出现即为就绪
    await page.waitForSelector('.sb-empty');
    // 列表空态：清晰说明与恢复路径
    assert.equal(await page.locator('.sb-shot').count(), 0);
    assert.equal(await page.locator('#shot-count').innerText(), '0 个镜头');
    assert.match(await page.locator('.sb-empty').innerText(), /没有分镜镜头/);
    assert.match(await page.locator('.sb-empty').innerText(), /重读最新|返回素材库/);
    // 详情无旧内容可编辑：媒体与元信息为空态，表单禁用且清空，不允许无目标编辑
    assert.match(await page.locator('#media').innerText(), /没有可编辑的分镜镜头/);
    assert.equal(await page.locator('#meta').innerText().then(text => text.trim()), '');
    assert.equal(await page.locator('#f-narration').isDisabled(), true);
    assert.equal(await page.locator('#f-prompt').isDisabled(), true);
    assert.equal(await page.locator('#f-prompt').inputValue(), '');
    assert.equal(await page.locator('#save').isDisabled(), true);
    assert.equal(await page.locator('#toggle-lock').isDisabled(), true);
    assert.equal(await page.locator('#move-up').isDisabled(), true);
    assert.equal(await page.locator('#undo').isDisabled(), true);
    // 重读与返回路径保留
    assert.equal(await page.locator('#reread').isHidden(), false, '空列表保留重读入口');
    await page.click('#reread');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('已重读服务端内容'));
    assert.equal(await page.locator('.sb-shot').count(), 0, '重读后仍是空态');
    assert.equal(putCount, 0, '空列表不发写请求');
    // 状态栏不提供可保存目标
    assert.match(await page.locator('#dirty').innerText(), /空分镜/);
    await shotPath(page, 'desktop-empty-storyboard.png');
    // 未修改返回不误报
    await page.reload();
    await page.waitForSelector('.sb-empty');
    assert.equal(dialogs.length, 0, '空分镜未修改刷新不提醒');

    if (await page.locator('#timeline').isVisible()) await page.locator('.timeline-close').click();
    // 手机：列表层空态可见，无详情可进，无横向溢出
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator('.sb-list').isVisible(), true);
    assert.equal(await page.locator('.sb-detail').isVisible(), false);
    assert.match(await page.locator('.sb-empty').innerText(), /没有分镜镜头/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '手机空态无横向溢出');
    await shotPath(page, 'mobile-empty-storyboard.png');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('重读到空列表：清掉旧详情并禁写，不产生写请求', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-empty2-'));
  const projects = await makeIssueProjects(base);
  await withWorkbench(projects, async origin => {
    assert.equal(await apiFirstSave(origin), 1);
    const browser = await localBrowser();
    const makePage = async () => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const failures = [];
      page.on('pageerror', error => failures.push(`pageerror: ${error.message}`));
      page.on('console', message => {
        if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
          failures.push(`console: ${message.text()}`);
        }
      });
      await page.goto(`${origin}${storyboardUrl()}`);
      await waitReady(page);
      return { context, page, failures };
    };
    let putCount = 0;
    // A 窗先打开并保存到版本 2，B 窗基于版本 1 的保存才会 409、出现重读入口；PUT 计数只挂 B 窗
    const a = await makePage();
    const b = await makePage();
    await a.page.click('.sb-shot[data-id="shot-01"]');
    await a.page.fill('#f-narration', 'A 的修改');
    await a.page.click('#save');
    await a.page.waitForFunction(() => document.getElementById('status').textContent.includes('已落盘为版本 2'));
    await b.page.route('**/storyboard-draft', async route => {
      if (route.request().method() === 'PUT') putCount += 1;
      return void route.continue();
    });
    await b.page.click('.sb-shot[data-id="shot-01"]');
    await b.page.fill('#f-narration', 'B 的输入');
    await b.page.click('#save');
    await b.page.waitForFunction(() => document.getElementById('status').textContent.includes('保存被拒'));
    assert.equal(await b.page.locator('#reread').isHidden(), false);
    // 他处把草稿清成合法空 shots envelope（版本 3：A 已存到版本 2）
    assert.equal(await writeEmptyDraftEnvelope(projects), 3);
    const putBeforeReread = putCount;
    await b.page.click('#reread');
    await settleDiscard(b.page, true);
    await b.page.waitForFunction(() => document.getElementById('status').textContent.includes('已重读服务端内容'));
    // 旧详情被清掉：列表空态、表单禁用且清空、元信息清空
    assert.equal(await b.page.locator('.sb-shot').count(), 0);
    assert.match(await b.page.locator('.sb-empty').innerText(), /没有分镜镜头/);
    assert.match(await b.page.locator('#media').innerText(), /没有可编辑的分镜镜头/);
    assert.equal(await b.page.locator('#f-narration').inputValue(), '');
    assert.equal(await b.page.locator('#f-narration').isDisabled(), true);
    assert.equal(await b.page.locator('#save').isDisabled(), true);
    assert.equal(await b.page.locator('#meta').innerText().then(text => text.trim()), '');
    assert.match(await b.page.locator('#dirty').innerText(), /空分镜/);
    await shotPath(b.page, 'desktop-reread-to-empty.png');
    await new Promise(done => setTimeout(done, 600));
    assert.equal(putCount, putBeforeReread, '重读到空列表不发写请求');
    assert.deepEqual(a.failures, []);
    assert.deepEqual(b.failures, []);
    await a.context.close();
    await b.context.close();
  });
  await rm(base, { recursive: true, force: true });
});

test('真实 id 含井号的重号列表：行键互不撞键，逐行可独立选中', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-hashid-'));
  const projects = await makeIssueProjects(base);
  // 对抗输入：首行真实 id 恰与生成行键同形（shot-02#3），后随两条重号 shot-02
  const hashDraft = {
    shots: [
      { id: 'shot-02#3', source: 'assets/shot-02.png', start: 0, end: 4 },
      { id: 'shot-02', source: 'assets/shot-02.png', start: 4, end: 8.5 },
      { id: 'shot-02', source: 'assets/shot-02.png', start: 8.5, end: 12 },
    ],
  };
  await writeFile(join(projects, ISSUE, '制作', 'draft.json'), JSON.stringify(hashDraft));
  // Legacy draft-only fixture: project.json takes precedence when populated.
  await writeFile(join(projects, ISSUE, '制作', 'project.json'), JSON.stringify({ ...PROJECT_JSON, shots: [] }));
  await withWorkbench(projects, async origin => {
    const { page, dialogs, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    assert.equal(await page.locator('.sb-loadstate').isHidden(), true);
    assert.equal(await page.locator('.sb-shot').count(), 3);
    // id 含 # 时所有行统一追加位置序号：生成键与真实键不再可能相同
    const keys = [];
    for (let row = 0; row < 3; row += 1) {
      await page.locator('.sb-shot').nth(row).click();
      keys.push(await page.locator('.sb-shot').nth(row).getAttribute('data-row-key'));
      assert.match(await page.locator('#meta').innerText(), new RegExp(`第 ${row + 1} \\/ 3 镜`), `第 ${row + 1} 行独立选中`);
      assert.equal(await page.locator('.sb-shot[aria-current="true"]').count(), 1, '仅一行选中');
    }
    assert.deepEqual(keys, ['shot-02#3#1', 'shot-02#2', 'shot-02#3'], '三行行键互不相同且不与真实 id 混淆');
    assert.equal(await page.locator('.sb-shot').nth(2).getAttribute('data-row-key'), 'shot-02#3');
    assert.notEqual(await page.locator('.sb-shot').nth(0).getAttribute('data-row-key'), 'shot-02#3');
    assert.deepEqual(failures, []);
  });
  await rm(base, { recursive: true, force: true });
});

test('含井号的可编辑镜头排序和撤回后仍选中原镜头', async t => {
  const base = await mkdtemp(join(tmpdir(), 'sb-e2e-hash-move-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const projects = await makeIssueProjects(base);
  const shots = [
    { id: 'scene#1', start: 0, end: 3 },
    { id: 'scene2', start: 3, end: 5 },
  ];
  await writeFile(join(projects, ISSUE, '制作', 'draft.json'), JSON.stringify({ shots }));
  // Legacy draft-only fixture: project.json takes precedence when populated.
  await writeFile(join(projects, ISSUE, '制作', 'project.json'), JSON.stringify({ ...PROJECT_JSON, shots: [] }));
  await withWorkbench(projects, async origin => {
    const { page, failures } = await openPage(t, origin, storyboardUrl());
    await waitReady(page);
    const selected = page.locator('.sb-shot[aria-current="true"]');
    await page.click('#move-down');
    assert.deepEqual(await selected.evaluateAll(rows => rows.map(r => r.dataset.id)), ['scene#1']);
    assert.match(await page.innerText('#meta'), /第 2 \/ 2 镜/);
    await page.click('#undo');
    assert.equal(await selected.getAttribute('data-id'), 'scene#1');
    assert.match(await page.innerText('#meta'), /第 1 \/ 2 镜/);
    assert.deepEqual(failures, []);
  });
});
