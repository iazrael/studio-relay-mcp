// 分镜页（web/storyboard.html 真实模式）端到端联调（第四批 4C1）。
// 走正式入口 createWorkbench（默认使用仓库 web/ 与 tools/ 静态白名单）、真实文件系统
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
import { createWorkbench } from '../tools/workbench.mjs';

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
// dbPath 指向临时目录中不存在的库，素材接口照常可用（关联任务为空）。
async function withWorkbench(projectsRoot, run, { write = true } = {}) {
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE = write ? '1' : '0';
  let workbench;
  try {
    workbench = createWorkbench({
      projectsRoot,
      dbPath: join(dirname(projectsRoot), 'relay-e2e-missing.sqlite'),
      port: 0,
      host: '127.0.0.1',
    });
    await workbench.start();
    const origin = `http://127.0.0.1:${workbench.server.address().port}`;
    return await run(origin, workbench);
  } finally {
    await workbench?.close();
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
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  const page = await withWorkbench(projects, async origin => {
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
    return page;
  });
  await page.close();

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
    const browser = await chromium.launch();
    t.after(() => browser.close());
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

    // 返回素材库：还原 ?project= 的当期选中
    await page.click('#back-to-library');
    await page.waitForSelector('.project-item');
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
    await shotPath(page, 'mobile-storyboard-320.png');
  });
  await rm(base, { recursive: true, force: true });
});
