import {legacyWebDir} from './workbench-fixture.mjs';
// 分镜页 AI 建议面板（4AI1 隔离演示）端到端测试。
// 走 createStoryboardDemo（临时样例工程 + 第三批模拟 AI 服务 + 进程内写开关）与真实
// Chromium：覆盖核对发送、三条差异、标记偏好、显式带入编辑区（不 PUT）、手动保存落盘、
// 刷新恢复、撤回再保存；带入守护（脏输入、会话版本、锁、切镜、过期、断线、迟到、
// 重复带入、双窗冲突）全部不覆盖既有内容；正常分镜页（无 ?ai=1）不显示面板。
// 安全边界：只写演示自建临时目录；断言三来源与媒体字节不变；不派发真实生成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createStoryboardDemo, DEMO_ISSUE } from '../backend/workbench-ai-storyboard-demo.mjs';

const SOURCE_FILES = ['draft.json', 'project.json', 'production.json'];
const MEDIA_FILES = ['assets/shot-01.png', 'assets/shot-02.png', 'assets/shot-03.mp4', 'audio/bird.wav'];
const PROMPT_ORIGINAL = '保留奶牛造型，顺光推近';
const demoPath = `/storyboard.html?project=${encodeURIComponent(DEMO_ISSUE)}&ai=1`;
const plainPath = `/storyboard.html?project=${encodeURIComponent(DEMO_ISSUE)}`;

const shotDir = mkdtempSync(join(tmpdir(), 'storyboard-ai-e2e-'));
const shotPath = async (page, name) => {
  const file = join(shotDir, name);
  await writeFile(file, await page.screenshot());
  return file;
};
console.log(`截图目录：${shotDir}`);

async function snapshotSources(demoDir) {
  const files = {};
  for (const name of [...SOURCE_FILES, ...MEDIA_FILES]) files[name] = await readFile(join(demoDir, name));
  return files;
}
async function assertSourcesUnchanged(demoDir, before) {
  for (const [name, bytes] of Object.entries(before)) {
    assert.deepEqual(await readFile(join(demoDir, name)), bytes, `原始文件未被写入：${name}`);
  }
}
// 读磁盘草稿；尚无草稿返回 null。
function readDraft(demoDir) {
  try { return JSON.parse(readFileSync(join(demoDir, 'workbench-draft.json'), 'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

// 打开真实页面：页面异常与控制台错误记录在案（预期的 404/409 网络响应不计入）。
const clients = new WeakMap();
function closeDemo(t,demo) {
  t.after(async()=>{
    try { await Promise.all((clients.get(t)??[]).map(browser=>browser.close())); }
    finally { await demo.close(); }
  });
}
async function openPage(t, origin, path, { width = 1280, height = 800 } = {}) {
  const browser = await chromium.launch({timeout:30_000});
  const owned=clients.get(t)??[];owned.push(browser);clients.set(t,owned);
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  const failures = [];
  page.on('pageerror', error => failures.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      failures.push(`console: ${message.text()}`);
    }
  });
  t.after(() => { if (failures.length) console.error(failures.join('\n')); });
  await page.goto(`${origin}${path}`);
  return { browser, context, page, failures };
}
async function waitAiReady(page) {
  await page.waitForSelector('.sb-shot', { timeout: 15000 });
  await page.waitForSelector('#ai-panel:not([hidden])', { timeout: 15000 });
  await page.waitForFunction(() => document.getElementById('ai-shot')?.textContent.includes('shot-'), { timeout: 15000 });
}
// 选中 shot-02 并核对到面板快照（切镜会作废面板准备状态，prepare 重新读取）。
async function selectShot02(page) {
  await page.click('button[data-id="shot-02"]');
  await page.waitForFunction(() => document.getElementById('detail-title')?.textContent === 'shot-02');
}
async function runSuggestion(page, intent = '调整景别') {
  await page.fill('#ai-intent', intent);
  await page.click('#ai-prepare');
  await page.waitForSelector('#ai-context:not([hidden])');
  assert.match(await page.locator('#ai-context').innerText(), new RegExp(PROMPT_ORIGINAL.split('，')[0]));
  assert.match(await page.locator('#ai-context').innerText(), /镜头版本：[a-f0-9]{16}/);
  await page.check('#ai-confirmed');
  await page.click('#ai-send');
  await page.waitForSelector('.sb-ai__card:nth-child(3)', { timeout: 15000 });
  const cards = page.locator('.sb-ai__card');
  assert.equal(await cards.count(), 3);
  for (let i = 0; i < 3; i += 1) {
    const text = await cards.nth(i).innerText();
    assert.match(text, /现在：保留奶牛造型，顺光推近/);
    assert.match(text, /建议：/);
    assert.match(text, /本次生成 0 次/);
  }
  await cards.first().locator('button').click();
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('偏好'));
  assert.equal(await cards.first().locator('button').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#ai-bring').isDisabled(), false);
  return cards;
}
async function settleDiscard(page, confirm) {
  await page.waitForSelector('#discard[open]');
  await page.click(confirm ? '#discard-confirm' : '#discard-cancel');
}
const promptValue = page => page.locator('#f-prompt').inputValue();

test('正常路径：核对发送 → 三条差异 → 偏好 → 带入（不 PUT）→ 手动保存 → 刷新恢复 → 撤回 → 再落盘', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const before = await snapshotSources(demo.demoDir);
  const { page, failures } = await openPage(t, origin, demoPath);
  const puts = [];
  page.on('request', request => {
    if (request.method() === 'PUT' && request.url().includes('storyboard-draft')) puts.push(request.url());
  });

  await waitAiReady(page);
  assert.match(await page.locator('#ai-shot').innerText(), /shot-01/);
  assert.equal(await promptValue(page), '', '初始镜头 shot-01 提示词为空');

  await selectShot02(page);
  assert.match(await page.locator('#ai-status').innerText(), /已切换镜头/);
  const cards = await runSuggestion(page);
  assert.match(await cards.nth(0).innerText(), /建议：近景/);
  assert.match(await cards.nth(2).innerText(), /建议：远景/);

  // 带入：显式按钮 → 编辑区更新；全程零 PUT、磁盘无草稿
  await page.click('#ai-bring');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('已把建议'));
  assert.equal(await promptValue(page), '近景');
  assert.equal(puts.length, 0, '带入不发送 PUT');
  assert.equal(readDraft(demo.demoDir), null, '带入不落盘');
  assert.match(await page.locator('#status').innerText(), /已带入.*未保存/);
  assert.match(await page.locator('#dirty').innerText(), /未落盘|尚未保存/);
  // 时长、顺序、参考不受影响；shot-02 出现已修改徽标
  assert.equal(await page.locator('#f-duration').inputValue(), '5');
  assert.match(await page.locator('#refs-list').innerText(), /pasture-dawn\.png/);
  assert.equal(await page.locator('.sb-shot__id').first().innerText(), 'shot-01');
  assert.match(await page.locator('button[data-id="shot-02"]').innerText(), /已修改/);
  assert.match(await page.locator('#diff-list').innerText(), /shot-02 提示词变更/);
  await shotPath(page, 'desktop-ai-bring.png');

  // 复查建议仍 ready：带入后磁盘未变，详情复核仍 ready 且偏好保留
  await page.click('#ai-refresh');
  await page.waitForSelector('.sb-ai__card:nth-child(3)');
  assert.equal(await page.locator('.sb-ai__card button').first().getAttribute('aria-pressed'), 'true');

  // 手动保存 → 落盘 v1；磁盘提示词已变 → 旧建议复核转 stale、卡片清空、偏好作废
  await page.click('#save');
  await page.waitForFunction(() => document.getElementById('dirty')?.textContent.includes('已落盘版本'));
  assert.equal(puts.length, 1, '保存发送一次 PUT');
  const saved = readDraft(demo.demoDir);
  assert.equal(saved.doc.shots.find(s => s.id === 'shot-02').prompt, '近景');
  assert.equal(saved.doc.shots.find(s => s.id === 'shot-02').duration, 5);
  await page.click('#ai-refresh');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('过期'));
  assert.equal(await page.locator('.sb-ai__card').count(), 0);

  // 撤回（仅内存，撤回历史不跨刷新）→ 再保存 → 磁盘回到原值
  await page.click('#undo');
  await page.waitForFunction(() => document.getElementById('status')?.textContent.includes('已撤回'));
  assert.equal(await promptValue(page), PROMPT_ORIGINAL);
  assert.match(await page.locator('#dirty').innerText(), /未落盘/);
  await page.click('#save');
  await page.waitForFunction(() => document.getElementById('dirty')?.textContent.includes('已落盘版本 2'));
  assert.equal(readDraft(demo.demoDir).doc.shots.find(s => s.id === 'shot-02').prompt, PROMPT_ORIGINAL);

  // stale 是终态：磁盘回到建议所据内容也不自动恢复（旧回复不得复活），需重新发送
  await page.click('#ai-refresh');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('过期'));
  assert.equal(await page.locator('.sb-ai__card').count(), 0);

  // 刷新：草稿 v2 恢复（页面任务与撤回历史按设计不跨刷新）
  await page.reload();
  await waitAiReady(page);
  await selectShot02(page);
  assert.equal(await promptValue(page), PROMPT_ORIGINAL, '刷新后草稿内容恢复');
  assert.match(await page.locator('#revision').innerText(), /落盘版本 2/);
  await assertSourcesUnchanged(demo.demoDir, before);
  assert.deepEqual(failures, []);
});

test('带入守护：脏输入确认、会话不一致拒绝重复覆盖、本地锁拒绝、切镜拒绝', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const { page, failures } = await openPage(t, origin, demoPath);
  await waitAiReady(page);
  await selectShot02(page);
  await runSuggestion(page);

  // ① 脏输入：取消 → 输入保留，什么都不变
  await page.fill('#f-prompt', '我的手动输入');
  await page.click('#ai-bring');
  await settleDiscard(page, false);
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('已取消带入'));
  assert.equal(await promptValue(page), '我的手动输入');

  // ② 脏输入：确认放弃 → 按建议带入
  await page.click('#ai-bring');
  await settleDiscard(page, true);
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('已把建议'));
  assert.equal(await promptValue(page), '近景');

  // ③ 会话已变：重复带入旧建议被拒绝，内容不被覆盖
  await page.click('#ai-bring');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('不能覆盖'));
  assert.equal(await promptValue(page), '近景');

  // ④ 本地锁（未落盘）：AI 建议仍在，带入被锁拒绝
  await page.click('#undo');
  await page.waitForFunction(() => document.getElementById('status')?.textContent.includes('已撤回'));
  await page.click('#toggle-lock');
  await page.waitForFunction(() => document.getElementById('lock-note') && !document.getElementById('lock-note').hidden);
  assert.equal(await promptValue(page), PROMPT_ORIGINAL);
  await page.click('#ai-bring');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('已锁定'));
  assert.equal(await promptValue(page), PROMPT_ORIGINAL, '锁定镜头不被带入覆盖');

  // ⑤ 切镜：旧镜头建议不带入新镜头
  await page.click('#toggle-lock'); // 本地锁可直接撤回式解锁（独立确认：本地锁走确认后仅本页解锁）
  await page.waitForSelector('#unlock-confirm[open]');
  await page.click('#unlock-ok');
  await page.waitForFunction(() => document.getElementById('lock-note')?.hidden === true);
  await page.click('button[data-id="shot-01"]');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('已切换镜头'));
  await page.click('#ai-bring');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('建议针对旧镜头'));
  assert.equal(await promptValue(page), '', 'shot-01 不被旧建议覆盖');
  assert.deepEqual(failures, []);
});

test('磁盘锁定：prepare 直接拦截；旧建议过期与迟到回复不覆盖编辑区', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const { page, failures } = await openPage(t, origin, demoPath);
  await waitAiReady(page);
  await selectShot02(page);
  await page.click('#ai-sim-box > summary'); // 展开模拟异常按钮组
  await runSuggestion(page);

  // ① 过期：模拟镜头变化 → 详情复核转 stale，建议清空、带入不可用、编辑区不变
  await page.click('#ai-simulate-stale');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('过期'));
  assert.equal(await page.locator('.sb-ai__card').count(), 0);
  assert.equal(await page.locator('#ai-bring').isHidden(), true);
  assert.equal(await promptValue(page), PROMPT_ORIGINAL);

  // ② 断线：核对失败 → 明确提示，不带入；恢复后重新核对
  await page.route('**/api/ai/suggestions/*', route => route.abort());
  await page.click('#ai-refresh');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('连接中断'));
  await page.unroute('**/api/ai/suggestions/*');
  await page.click('#ai-refresh');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('过期'), undefined, { timeout: 5000 });

  // ③ 迟到回复：拒绝整组后，在途核对回来不复活建议与偏好
  await page.fill('#ai-intent', '再次调整');
  await page.click('#ai-prepare');
  await page.waitForSelector('#ai-context:not([hidden])');
  await page.check('#ai-confirmed');
  await page.click('#ai-send');
  await page.waitForSelector('.sb-ai__card:nth-child(3)', { timeout: 15000 });
  await page.locator('.sb-ai__card').first().locator('button').click();
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('偏好'));
  let release, seen;
  const held = new Promise(resolve => { release = resolve; });
  t.after(()=>release());
  const seenPromise = new Promise(resolve => { seen = resolve; });
  let intercepted = false;
  await page.route('**/api/ai/suggestions/*', async route => {
    const url = new URL(route.request().url());
    if (!intercepted && route.request().method() === 'GET' && !url.pathname.endsWith('/reject') && url.pathname.split('/').length === 5) {
      intercepted = true;
      const response = await route.fetch();
      seen();
      await held;
      await route.fulfill({ response });
    } else await route.continue();
  });
  await page.click('#ai-refresh');
  await seenPromise;
  await page.click('#ai-reject');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('已拒绝'));
  assert.equal(await page.locator('.sb-ai__card').count(), 0);
  release();
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.sb-ai__card').count(), 0);
  assert.match(await page.locator('#ai-status').innerText(), /已拒绝/);
  assert.equal(await promptValue(page), PROMPT_ORIGINAL);

  // ④ 磁盘锁定（保存带锁的草稿）后，prepare 在发送前拦截
  await page.click('#toggle-lock');
  await page.waitForFunction(() => !document.getElementById('lock-note').hidden);
  await page.click('#save');
  await page.waitForFunction(() => document.getElementById('dirty')?.textContent.includes('已落盘版本 1'));
  await page.click('#ai-prepare');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('该镜头已锁定'));
  assert.equal(await page.locator('#ai-context').isHidden(), true, '锁定镜头不给核对发送内容');
  assert.deepEqual(failures, []);
});

test('双窗口冲突：后保存方带入被服务端过期拒绝，手动保存 409 保留输入，重读以服务端为准', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const a = await openPage(t, origin, demoPath);
  const b = await openPage(t, origin, demoPath);
  await waitAiReady(a.page);
  await waitAiReady(b.page);

  // B 先基于原稿拿到建议并标记偏好（先不带入）
  await selectShot02(b.page);
  await runSuggestion(b.page);

  // A 完整走完：带入 + 保存 v1
  await selectShot02(a.page);
  await runSuggestion(a.page);
  await a.page.click('#ai-bring');
  await a.page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('已把建议'));
  await a.page.click('#save');
  await a.page.waitForFunction(() => document.getElementById('dirty')?.textContent.includes('已落盘版本 1'));

  // B 带入：服务端复核发现磁盘已变 → stale 拒绝，B 的编辑区不变
  await b.page.click('#ai-bring');
  await b.page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('建议不可带入'));
  assert.equal(await promptValue(b.page), PROMPT_ORIGINAL, 'B 的镜头内容不被旧建议覆盖');

  // B 手动保存 → 409：输入保留、不自动覆盖、横幅指路重读
  await b.page.fill('#f-prompt', 'B 窗口的手动输入');
  await b.page.click('#save');
  await b.page.waitForFunction(() => document.getElementById('state-banner')?.textContent.includes('保存被拒'));
  assert.match(await b.page.locator('#state-banner').innerText(), /保存被拒/);
  assert.equal(await promptValue(b.page), 'B 窗口的手动输入', '409 后输入保留');
  assert.deepEqual(readDraft(demo.demoDir).doc.shots.find(s => s.id === 'shot-02').prompt, '近景', '磁盘仍是 A 的版本');

  // B 重读最新（显式确认放弃）→ 以服务端版本为准（重读会重置选中到第一镜，重新选回 shot-02）
  await b.page.click('#reread');
  await settleDiscard(b.page, true);
  await b.page.waitForFunction(() => document.getElementById('revision')?.textContent.includes('落盘版本 1'));
  await b.page.click('button[data-id="shot-02"]');
  await b.page.waitForFunction(() => document.getElementById('f-prompt')?.value === '近景');
  assert.match(await b.page.locator('#revision').innerText(), /落盘版本 1/);
  assert.deepEqual(a.failures, []);
  assert.deepEqual(b.failures, []);
});

// 带入拒绝统一等待：面板状态出现任一拒绝文案（过期/不可带入/不能覆盖）。
const waitBringRefused = page => page.waitForFunction(
  () => /不可带入|不能覆盖|过期/.test(document.getElementById('ai-status')?.textContent ?? ''),
  undefined, { timeout: 8000 },
);
// 指定窗仅保存一处改动并等待落盘版本号出现。
async function saveAndAwaitVersion(page, version) {
  await page.click('#save');
  await page.waitForFunction(v => document.getElementById('dirty')?.textContent.includes(`已落盘版本 ${v}`), version);
}

test('快照绑定磁盘状态：A 窗仅改时长保存后，B 窗旧建议带入被拒且提示词不变', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const a = await openPage(t, origin, demoPath);
  const b = await openPage(t, origin, demoPath);
  await waitAiReady(a.page);
  await waitAiReady(b.page);
  await selectShot02(a.page);
  await selectShot02(b.page);
  await runSuggestion(b.page);

  // A 仅改时长 5→6 保存 v1：磁盘版本与时长都被快照绑定 → B 的旧建议必须过期
  await a.page.fill('#f-duration', '6');
  await saveAndAwaitVersion(a.page, 1);

  await b.page.click('#ai-bring');
  await waitBringRefused(b.page);
  assert.equal(await promptValue(b.page), PROMPT_ORIGINAL, '仅时长变化也拒绝带入，提示词保留原值');
  assert.deepEqual(await readDraft(demo.demoDir)?.doc?.shots.find(s => s.id === 'shot-02')?.prompt, PROMPT_ORIGINAL);
  assert.deepEqual(a.failures, []);
  assert.deepEqual(b.failures, []);
});

test('确认框停留期间磁盘被推进：确认后拒绝带入，未保存输入保留不被旧建议覆盖', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const a = await openPage(t, origin, demoPath);
  const b = await openPage(t, origin, demoPath);
  await waitAiReady(a.page);
  await waitAiReady(b.page);
  await selectShot02(a.page);
  await selectShot02(b.page);
  await runSuggestion(b.page);

  // B 输入「待保存」点带入，停在放弃确认框；期间 A 仅改时长保存
  await b.page.fill('#f-prompt', '待保存');
  await b.page.click('#ai-bring');
  await b.page.waitForSelector('#discard[open]');
  await a.page.fill('#f-duration', '6');
  await saveAndAwaitVersion(a.page, 1);

  await b.page.click('#discard-confirm'); // 确认放弃 → 执行前重查必须拒绝
  await waitBringRefused(b.page);
  assert.equal(await promptValue(b.page), '待保存', '确认后磁盘已变：拒绝带入，输入保留不被旧建议覆盖');
  assert.deepEqual(a.failures, []);
  assert.deepEqual(b.failures, []);
});

test('确认框期间另一窗改提示词保存：确认后拒绝带入，输入保留', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const a = await openPage(t, origin, demoPath);
  const b = await openPage(t, origin, demoPath);
  await waitAiReady(a.page);
  await waitAiReady(b.page);
  await selectShot02(a.page);
  await selectShot02(b.page);
  await runSuggestion(b.page);

  await b.page.fill('#f-prompt', '待保存');
  await b.page.click('#ai-bring');
  await b.page.waitForSelector('#discard[open]');
  await a.page.fill('#f-prompt', '另一窗改的提示词');
  await saveAndAwaitVersion(a.page, 1);

  await b.page.click('#discard-confirm');
  await waitBringRefused(b.page);
  assert.equal(await promptValue(b.page), '待保存', '提示词已被他窗保存：拒绝带入，输入保留');
  assert.deepEqual(a.failures, []);
  assert.deepEqual(b.failures, []);
});

test('另一窗仅排序保存：旧建议带入被拒（顺序绑定快照）', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const a = await openPage(t, origin, demoPath);
  const b = await openPage(t, origin, demoPath);
  await waitAiReady(a.page);
  await waitAiReady(b.page);
  await selectShot02(a.page);
  await selectShot02(b.page);
  await runSuggestion(b.page);

  // A 仅把 shot-01 下移一位并保存：整期顺序变化 → B 的旧建议过期
  await a.page.click('button[data-id="shot-01"]');
  await a.page.click('#move-down');
  await a.page.waitForFunction(() => /未落盘|尚未保存/.test(document.getElementById('dirty')?.textContent ?? ''));
  await saveAndAwaitVersion(a.page, 1);

  await b.page.click('#ai-bring');
  await waitBringRefused(b.page);
  assert.equal(await promptValue(b.page), PROMPT_ORIGINAL, '仅排序变化也拒绝带入');
  assert.deepEqual(a.failures, []);
  assert.deepEqual(b.failures, []);
});

test('本地移镜再撤回（值已复原）：会话版本绑定使旧建议带入被拒', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const { page, failures } = await openPage(t, origin, demoPath);
  await waitAiReady(page);
  await selectShot02(page);
  await runSuggestion(page);

  // 本地把 shot-02 上移再撤回：字段值复原但会话版本已推进 → 旧建议不得复用
  await page.click('#move-up');
  await page.waitForFunction(() => document.getElementById('status')?.textContent.includes('移到第'));
  await page.click('#undo');
  await page.waitForFunction(() => document.getElementById('status')?.textContent.includes('已撤回'));
  assert.equal(await promptValue(page), PROMPT_ORIGINAL, '撤回后字段值与建议所据一致');

  await page.click('#ai-bring');
  await waitBringRefused(page);
  assert.equal(await promptValue(page), PROMPT_ORIGINAL, '会话版本已变（含已撤回操作）：拒绝带入');
  assert.deepEqual(failures, []);
});

// 带入的两个详情 GET 复核（第一段确认前、第二段确认后）按 bringStarted 后计数精确拦截：
// 第 1 个放行，第 2 个（确认后、执行前）按用例需要注入页面动作、hold 或 abort。
async function interceptSecondRecheck(page, onSecond) {
  let bringStarted = false;
  let detailCount = 0;
  await page.route('**/api/ai/suggestions/*', async route => {
    const request = route.request();
    const isDetail = request.method() === 'GET' && /\/api\/ai\/suggestions\/[^/]+$/.test(new URL(request.url()).pathname);
    if (!isDetail || !bringStarted) return route.continue();
    detailCount += 1;
    if (detailCount === 1) return route.continue(); // 第一段复核放行
    if (onSecond === 'abort') return route.abort();
    const response = await route.fetch(); // 服务端已按当时状态处理
    await onSecond(page);                 // 在途期间注入页面动作
    return route.fulfill({ response });
  });
  return () => { bringStarted = true; }; // 返回「点带入」前置开关
}

test('确认后第二段复核在途期间的新表单输入不被旧建议覆盖', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const { page, failures } = await openPage(t, origin, demoPath);
  await waitAiReady(page);
  await selectShot02(page);
  await runSuggestion(page); // ready + 偏好；表单初始干净

  const startBring = await interceptSecondRecheck(page, async p => {
    await p.fill('#f-prompt', '第二次复核时新输入');
  });
  startBring();
  await page.click('#ai-bring');
  await page.waitForFunction(() => /不能覆盖|已保留/.test(document.getElementById('ai-status')?.textContent ?? ''), undefined, { timeout: 8000 });
  assert.equal(await promptValue(page), '第二次复核时新输入', '确认后第二次复核期间的新输入不被覆盖');
  assert.deepEqual(failures, []);
});

test('确认放弃后再改输入：旧确认不授权新改动，拒绝并保留新输入', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const { page, failures } = await openPage(t, origin, demoPath);
  await waitAiReady(page);
  await selectShot02(page);
  await runSuggestion(page);

  // 表单脏 → 弹窗确认放弃旧输入；确认后、第二段复核响应前再改输入
  const startBring = await interceptSecondRecheck(page, async p => {
    await p.fill('#f-prompt', '确认之后的新输入');
  });
  await page.fill('#f-prompt', '确认时就在的输入');
  startBring();
  await page.click('#ai-bring');
  await page.waitForSelector('#discard[open]');
  await page.click('#discard-confirm'); // 确认放弃「确认时就在的输入」
  await page.waitForFunction(() => /不能覆盖|已保留|已把建议/.test(document.getElementById('ai-status')?.textContent ?? ''), undefined, { timeout: 8000 });
  assert.equal(await promptValue(page), '确认之后的新输入', '旧确认不授权确认后的新改动');
  assert.doesNotMatch(await page.locator('#ai-status').innerText(), /已把建议/, '不得静默带入');
  assert.deepEqual(failures, []);
});

test('确认后第二次复核断线：以当前单据提示断线、输入保留；恢复后重新带入成功', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const { page, failures } = await openPage(t, origin, demoPath);
  await waitAiReady(page);
  await selectShot02(page);
  await runSuggestion(page);

  const startBring = await interceptSecondRecheck(page, 'abort');
  await page.fill('#f-prompt', '断线路径的输入');
  startBring();
  await page.click('#ai-bring');
  await page.waitForSelector('#discard[open]');
  await page.click('#discard-confirm');
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('连接中断'), undefined, { timeout: 8000 });
  assert.equal(await promptValue(page), '断线路径的输入', '断线拒绝后输入保留');

  await page.unroute('**/api/ai/suggestions/*');
  await page.click('#ai-bring'); // 恢复后重新带入（表单仍脏 → 弹窗确认放弃旧输入）
  await settleDiscard(page, true);
  await page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('已把建议'), undefined, { timeout: 8000 });
  assert.equal(await promptValue(page), '近景');
  assert.deepEqual(failures, []);
});

test('最终复核时新填的待添加编号阻止覆盖，重试后仍保留且不自动添加', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const { page, failures } = await openPage(t, `http://127.0.0.1:${demo.server.address().port}`, demoPath);
  await waitAiReady(page);
  await selectShot02(page);
  await runSuggestion(page);
  const startBring = await interceptSecondRecheck(page, p => p.fill('#f-ref', 'pending.png'));
  startBring();
  await page.click('#ai-bring');
  await page.waitForFunction(() => /不能覆盖|已保留/.test(document.getElementById('ai-status').textContent), null, {timeout:8000});
  assert.equal(await promptValue(page), PROMPT_ORIGINAL);
  assert.equal(await page.inputValue('#f-ref'), 'pending.png');
  await page.unroute('**/api/ai/suggestions/*');
  await page.click('#ai-bring');
  await page.waitForFunction(() => document.getElementById('ai-status').textContent.includes('已把建议'), null, {timeout:8000});
  assert.equal(await promptValue(page), '近景');
  assert.equal(await page.inputValue('#f-ref'), 'pending.png');
  assert.doesNotMatch(await page.innerText('#refs-list'), /pending\.png/);
  assert.equal(readDraft(demo.demoDir), null);
  assert.deepEqual(failures, []);
});

test('确认后新增参考素材不被旧建议覆盖', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const { page, failures } = await openPage(t, origin, demoPath);
  await waitAiReady(page);
  await selectShot02(page);
  await runSuggestion(page);

  const startBring = await interceptSecondRecheck(page, async p => {
    await p.fill('#f-ref', 'new-ref.png');
    await p.click('#ref-add');
  });
  startBring();
  await page.click('#ai-bring');
  await page.waitForFunction(() => /不能覆盖|已保留/.test(document.getElementById('ai-status')?.textContent ?? ''), undefined, { timeout: 8000 });
  assert.match(await page.locator('#refs-list').innerText(), /new-ref\.png/, '确认后新增的参考素材保留');
  assert.equal(await promptValue(page), PROMPT_ORIGINAL, '提示词不被旧建议覆盖');
  assert.deepEqual(failures, []);
});

test('正常分镜页不显示 AI 面板；演示页桌面与手机无横向溢出并留截图', async t => {
  const demo = createStoryboardDemo({staticDir:legacyWebDir});
  closeDemo(t,demo);
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;

  // 默认入口（无 ?ai=1）没有 AI 面板
  const plain = await openPage(t, origin, plainPath);
  await plain.page.waitForSelector('.sb-shot', { timeout: 15000 });
  assert.equal(await plain.page.locator('#ai-panel').isHidden(), true);
  assert.doesNotMatch(await plain.page.locator('#top-note').innerText(), /AI 模拟演示/);

  // 演示页：桌面与手机两档截图目检，均无横向溢出
  const wide = await openPage(t, origin, demoPath);
  await waitAiReady(wide.page);
  await selectShot02(wide.page);
  await runSuggestion(wide.page);
  await wide.page.click('#ai-bring');
  await wide.page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('已把建议'));
  for (const width of [1280, 800]) {
    await wide.page.setViewportSize({ width, height: 860 });
    assert.ok(await wide.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${width}px 无横向溢出`);
    const cards = wide.page.locator('.sb-ai__card');
    assert.ok((await cards.first().boundingBox()).width >= 240, '建议按编辑栏宽度排版');
    await shotPath(wide.page, `ai-panel-desktop-${width}.png`);
  }
  const mobile = await openPage(t, origin, demoPath, { width: 390, height: 844 });
  await mobile.page.waitForSelector('.sb-shot', { timeout: 15000 });
  // 手机端面板在详情层：列表视图下 .sb-detail 整层隐藏，先等面板挂载、选中镜头后再交互
  await mobile.page.waitForSelector('#ai-panel', { state: 'attached', timeout: 15000 });
  await shotPath(mobile.page, 'ai-panel-mobile-list.png');
  await mobile.page.click('button[data-id="shot-02"]');
  await mobile.page.waitForFunction(() => document.getElementById('detail-title')?.textContent === 'shot-02');
  await mobile.page.fill('#ai-intent', '调整景别');
  await mobile.page.click('#ai-prepare');
  await mobile.page.waitForSelector('#ai-context:not([hidden])');
  await mobile.page.check('#ai-confirmed');
  await mobile.page.click('#ai-send');
  await mobile.page.waitForSelector('.sb-ai__card:nth-child(3)', { timeout: 15000 });
  assert.ok(await mobile.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), '390px 无横向溢出');
  await shotPath(mobile.page, 'ai-panel-mobile-cards.png');
  await mobile.page.locator('.sb-ai__card').first().locator('button').click();
  await mobile.page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('偏好'));
  await mobile.page.click('#ai-bring');
  await mobile.page.waitForFunction(() => document.getElementById('ai-status')?.textContent.includes('已把建议'));
  assert.equal(await promptValue(mobile.page), '近景');
  await shotPath(mobile.page, 'ai-panel-mobile-bring.png');
});
