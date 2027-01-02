// 任务中心操作与素材关联（第二批下半）的 Playwright 验证。
// 用 mock HTTP 服务（随机端口）模拟 /api/tasks、/api/tasks/:id、/api/events（SSE）、
// POST /api/tasks/:id/actions 与素材 taskIds，覆盖正常、失败与边界：
// 1. 只读兼容（无 actions / 无 events）；2. 动作确认与取消、resume 额度提醒；
// 3. studio_reconcile 两步指纹；4. 失败不自动重放、在途禁重复；
// 5. SSE 失效合并刷新、断线重连补查、分页与焦点保留；
// 6. 详情媒体（产物/参考图）与放大；7. 素材反查跳转任务；8. 手机视口与详情焦点。
// 全程 mock 接口与事件，不触碰真实任务库，不发起任何生成。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB_DIR = join(REPO_ROOT, 'test/fixtures/legacy-web');

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const STATIC_FILES = new Map([
  ['/playback-diagnostics.mjs','playback-diagnostics.mjs'],
  ['/workspace-entry.mjs','workspace-entry.mjs'], ['/browser.mjs','browser.mjs'],
  ['/', 'index.html'], ['/index.html', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css'],
  ['/tasks.html', 'tasks.html'], ['/tasks.js', 'tasks.js'], ['/tasks.css', 'tasks.css'],
]);
const STATIC_TYPES = {
  'playback-diagnostics.mjs':'text/javascript; charset=utf-8',
  'workspace-entry.mjs':'text/javascript; charset=utf-8', 'browser.mjs':'text/javascript; charset=utf-8',
  'index.html': 'text/html; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'style.css': 'text/css; charset=utf-8',
  'tasks.html': 'text/html; charset=utf-8',
  'tasks.js': 'text/javascript; charset=utf-8',
  'tasks.css': 'text/css; charset=utf-8',
};

/* ── mock 数据 ────────────────────────────────────────── */

const RECOVERY_LABEL = {
  review: '待核对', download: '下载失败', resubmit: '待重提',
  resume: '已挂起', active: '进行中', done: '已完成',
};
const KIND_LABEL = { flow_video: '视频生成', draw: '生图', tts: '配音', discuss: '对话' };

const listItem = (id, kind, jobState, recovery, created, extra = {}) => ({
  id, kind,
  kindLabel: KIND_LABEL[kind] ?? kind,
  state: jobState,
  recovery,
  recoveryLabel: RECOVERY_LABEL[recovery],
  downloadRetryable: extra.downloadRetryable ?? false,
  created,
  error: extra.error ?? null,
});
const detailOf = (item, over = {}) => ({
  ...item,
  recoveryHint: null,
  plan: { modelId: null, thinkingLevel: null, timeoutMs: null, downloadTimeoutMs: null, temporaryChat: false, sessionKey: null, options: {} },
  args: {},
  result: null,
  error: item.error,
  slots: [],
  ...over,
});
const metaNow = () => ({
  source: 'mock/relay.sqlite', readAt: new Date().toISOString(), dbModified: new Date().toISOString(),
  serviceRunning: false, servicePid: null, walBytes: 0,
});

// mock 单页上限 3 条：人为制造截断库，验证分页保留。
const MAX_PAGE = 3;

const state = {
  list: [],
  detail: {},
  eventsEnabled: true,
  actionHandler: null,          // ({id, body}) => ({status?, body?, delayMs?})
  projects: [],
  assetsByProject: {},
};
const counts = { taskGets: 0, sseConnections: 0, posts: [] };
let sseClients = new Set();

function seedBase() {
  state.list = [
    listItem('a-complete', 'flow_video', 'complete', 'done', '2026-12-30T13:00:00.000Z'),
    listItem('a-download', 'tts', 'download_held', 'download', '2026-12-30T10:00:00.000Z'),
    listItem('a-review', 'draw', 'uncertain', 'review', '2026-12-30T09:00:00.000Z'),
  ];
  state.detail = {
    'a-complete': detailOf(state.list[0], {
      args: { request_id: 'a-complete', prompt: '完成视频提示词', aspect_ratio: '9:16', duration_seconds: 8 },
      result: { clip_id: 'clip-1' },
    }),
    'a-download': detailOf(state.list[1], {
      actions: ['job_retry_download'],
      recoveryHint: '产物已确认、下载未完成。可用补下载只取产物，不会重新生成。',
      args: { request_id: 'a-download', text: '下载失败台词' },
    }),
    'a-review': detailOf(state.list[2], {
      args: { request_id: 'a-review', prompt: '待核对提示词' },
    }),
  };
}

/* ── mock 服务 ────────────────────────────────────────── */

const sendJson = (res, status, body) => {
  const data = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(data.length) });
  res.end(data);
};
const readBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;

    if (pathname === '/api/events') {
      if (!state.eventsEnabled) return sendJson(res, 404, { error: '未知路径。' });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('retry: 200\n\n');
      sseClients.add(res);
      counts.sseConnections += 1;
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (pathname === '/api/tasks' && req.method === 'GET') {
      counts.taskGets += 1;
      const limit = Math.min(Number(url.searchParams.get('limit')) || 1000, MAX_PAGE);
      const offset = Number(url.searchParams.get('offset')) || 0;
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const cls = url.searchParams.get('class');
      let filtered = state.list;
      if (q) filtered = filtered.filter((task) => task.id.toLowerCase().includes(q));
      if (cls) filtered = filtered.filter((task) => task.recovery === cls);
      return sendJson(res, 200, {
        total: filtered.length,
        counts: {}, classCounts: {},
        truncated: filtered.length > offset + limit,
        tasks: filtered.slice(offset, offset + limit),
        meta: metaNow(),
      });
    }

    const detailMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
    if (detailMatch && req.method === 'GET') {
      counts.taskGets += 1;
      const task = state.detail[decodeURIComponent(detailMatch[1])];
      if (!task) return sendJson(res, 404, { error: '任务编号不存在。' });
      return sendJson(res, 200, { task, meta: metaNow() });
    }

    if (pathname === '/api/slots') return sendJson(res, 200, { slots: [], legacy: [], meta: metaNow() });

    const actionMatch = /^\/api\/tasks\/([^/]+)\/actions$/.exec(pathname);
    if (actionMatch && req.method === 'POST') {
      const id = decodeURIComponent(actionMatch[1]);
      const body = JSON.parse((await readBody(req)) || '{}');
      counts.posts.push({ id, body });
      const out = state.actionHandler
        ? await state.actionHandler({ id, body })
        : { status: 200, body: { message: '操作完成' } };
      if (out.delayMs) await new Promise((resolve) => setTimeout(resolve, out.delayMs));
      return sendJson(res, out.status ?? 200, out.body ?? {});
    }

    if (pathname === '/api/projects') return sendJson(res, 200, { projects: state.projects });
    const assetsMatch = /^\/api\/projects\/([^/]+)\/assets$/.exec(pathname);
    if (assetsMatch) {
      return sendJson(res, 200, { assets: state.assetsByProject[decodeURIComponent(assetsMatch[1])] ?? [] });
    }

    if (pathname.startsWith('/media/')) {
      const id = pathname.slice('/media/'.length);
      if (id === 'img-ok') {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(PNG_1PX.length) });
        return res.end(PNG_1PX);
      }
      return sendJson(res, 404, { error: '素材编号不存在或不可访问。' });
    }

    const name = STATIC_FILES.get(pathname);
    if (name) {
      const data = readFileSync(join(WEB_DIR, name));
      res.writeHead(200, { 'Content-Type': STATIC_TYPES[name], 'Content-Length': String(data.length) });
      return res.end(data);
    }
    return sendJson(res, 404, { error: '未知路径。' });
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { error: `mock 服务内部错误：${err.message}` });
    else res.destroy();
  }
});

const mock = {
  pushInvalidate: () => { for (const res of sseClients) res.write('data: invalidate\n\n'); },
  dropSse: () => { for (const res of sseClients) res.socket.destroy(); },
  reset: () => {
    state.list = [];
    state.detail = {};
    state.eventsEnabled = true;
    state.actionHandler = null;
    state.projects = [];
    state.assetsByProject = {};
    counts.taskGets = 0;
    counts.sseConnections = 0;
    counts.posts = [];
    sseClients = new Set();
  },
};

/* ── 装置 ─────────────────────────────────────────────── */

let origin;
let browser;
let page;
const pageErrors = [];

before(async () => {
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', fail);
      done();
    });
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (err) => pageErrors.push(err));
});

after(async () => {
  await browser?.close();
  await new Promise((done) => server.close(done));
});

const gotoTasks = async () => {
  await page.goto(`${origin}/tasks.html`);
  await page.waitForSelector('.task-row', { timeout: 10000 });
};
const waitDialogClosed = () =>
  page.waitForFunction(() => !document.getElementById('action-dialog')?.open, null, { timeout: 5000 });
const waitLightbox = (open) =>
  page.waitForFunction(
    (want) => Boolean(document.getElementById('media-lightbox')?.open) === want,
    open, { timeout: 5000 },
  );

/* ── 用例 ─────────────────────────────────────────────── */

test('只读兼容：无 actions、无 events 时页面保持只读', async () => {
  mock.reset();
  seedBase();                                              // a-review 详情没有 actions 字段
  state.eventsEnabled = false;                             // 旧只读服务没有 /api/events
  await gotoTasks();
  await page.click('.task-row[data-id="a-review"]');
  await page.locator('.job-diagnostics > summary').click();
  await page.waitForSelector('.detail__scroll .kv', { timeout: 5000 });
  assert.equal(await page.locator('[data-action]').count(), 0, '无 actions 时没有操作按钮');
  assert.equal(await page.textContent('#topbar-note'), '本机 · 只读 · 不触发生成');
  await page.waitForFunction(
    () => document.querySelector('#sse-status')?.hidden === false, null, { timeout: 5000 },
  );
  assert.match(await page.textContent('#sse-status'), /实时通知不可用/);
});

test('按 actions 显示操作：取消不发请求，确认后执行', async () => {
  mock.reset();
  seedBase();                                              // a-download 带 job_retry_download
  await gotoTasks();
  await page.click('.task-row[data-id="a-download"]');
  const btn = page.locator('[data-action="job_retry_download"]');
  await btn.waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-action]').count(), 1, '只显示服务端列出的动作');
  assert.notEqual(await page.textContent('#topbar-note'), '本机 · 只读 · 不触发生成');

  await btn.click();
  await page.waitForSelector('#action-dialog[open]', { timeout: 5000 });
  const dialogText = await page.textContent('#action-dialog');
  assert.match(dialogText, /补下载（Studio）/);
  assert.match(dialogText, /对象：a-download/);
  assert.match(dialogText, /不重新生成/);
  assert.ok(await page.locator('#action-dialog-warning').isHidden(), '补下载不提示额度');
  await page.keyboard.press('Escape');                     // Esc 取消，不发起请求
  await waitDialogClosed();
  assert.equal(counts.posts.length, 0, 'Esc 取消后不发请求');

  await btn.click();
  await page.waitForSelector('#action-dialog[open]', { timeout: 5000 });
  await page.click('#action-dialog-cancel');
  await waitDialogClosed();
  assert.equal(counts.posts.length, 0, '取消按钮同样不发请求');

  await btn.click();
  await page.waitForSelector('#action-dialog[open]', { timeout: 5000 });
  await page.click('#action-dialog-confirm');
  await page.waitForSelector('.action-status--ok', { timeout: 5000 });
  assert.match(await page.textContent('.action-status--ok'), /操作完成/);
  assert.equal(counts.posts.length, 1);
  assert.deepEqual(counts.posts[0], { id: 'a-download', body: { action: 'job_retry_download', confirmed: true } });
});

test('resume 恢复：明确提醒可能消耗额度，确认后执行', async () => {
  mock.reset();
  seedBase();
  state.detail['a-review'] = detailOf(state.list[2], {
    actions: ['resume'],
    recoveryHint: '任务排队时被挂起，服务重启不会自动恢复。',
  });
  await gotoTasks();
  await page.click('.task-row[data-id="a-review"]');
  const btn = page.locator('[data-action="resume"]');
  await btn.waitFor({ timeout: 5000 });
  await btn.click();
  await page.waitForSelector('#action-dialog[open]', { timeout: 5000 });
  assert.ok(await page.locator('#action-dialog-warning').isVisible(), 'resume 必须提示额度');
  assert.match(await page.textContent('#action-dialog-warning'), /可能消耗平台额度/);
  await page.click('#action-dialog-confirm');
  await page.waitForSelector('.action-status--ok', { timeout: 5000 });
  assert.equal(counts.posts.length, 1);
  assert.deepEqual(counts.posts[0].body, { action: 'resume', confirmed: true });
});

test('studio_reconcile：先摘要，取消不发第二步，确认带同一指纹', async () => {
  mock.reset();
  seedBase();
  state.detail['a-review'] = detailOf(state.list[2], { actions: ['studio_reconcile'] });
  const FP = 'fp-0123456789abcdef';
  state.actionHandler = ({ body }) => {
    if (body.fingerprint) return { status: 200, body: { message: '已按原编号补下载' } };
    return {
      status: 200,
      body: { message: '核对完成', summary: '原页有一张已生成图片，尚未下载。', fingerprint: FP },
    };
  };
  await gotoTasks();
  await page.click('.task-row[data-id="a-review"]');
  const btn = page.locator('[data-action="studio_reconcile"]');
  await btn.waitFor({ timeout: 5000 });
  await btn.click();
  await page.waitForSelector('#action-dialog[open]', { timeout: 5000 });   // 先确认要核对
  await page.click('#action-dialog-confirm');
  await page.waitForFunction(
    () => document.getElementById('action-dialog-title')?.textContent === '核对摘要确认',
    null, { timeout: 5000 },
  );                                                                       // 第一步完成后弹摘要
  assert.equal(counts.posts.length, 1);
  assert.deepEqual(counts.posts[0].body, { action: 'studio_reconcile', confirmed: true }, '第一步不带指纹');
  assert.match(await page.textContent('#action-dialog-summary'), /原页有一张已生成图片/);
  assert.match(await page.textContent('#action-dialog-fingerprint'), /fp-012345678/);   // 前 12 位

  await page.click('#action-dialog-cancel');
  await waitDialogClosed();
  assert.equal(counts.posts.length, 1, '取消后不执行第二步');
  assert.match(await btn.textContent(), /查看核对摘要/);                    // 摘要保留，可重开
  await btn.click();                                                        // 重开摘要，不再发第一步
  await page.waitForSelector('#action-dialog[open]', { timeout: 5000 });
  assert.equal(counts.posts.length, 1);
  await page.click('#action-dialog-confirm');
  await page.waitForSelector('.action-status--ok', { timeout: 5000 });
  assert.match(await page.textContent('.action-status--ok'), /已按原编号补下载/);
  assert.equal(counts.posts.length, 2);
  assert.deepEqual(
    counts.posts[1].body,
    { action: 'studio_reconcile', confirmed: true, fingerprint: FP },
    '第二步带第一步返回的同一指纹',
  );
});

test('失败不自动重放：错误保留、不重试、按钮恢复可人工重试', async () => {
  mock.reset();
  seedBase();
  state.detail['a-download'] = detailOf(state.list[1], {
    actions: ['job_retry_download'],
    recoveryHint: '产物已确认、下载未完成。',
  });
  state.actionHandler = () => ({ status: 503, body: { error: '生成服务未运行，暂不能补下载。' } });
  await gotoTasks();
  await page.click('.task-row[data-id="a-download"]');
  const btn = page.locator('[data-action="job_retry_download"]');
  await btn.waitFor({ timeout: 5000 });
  await btn.click();
  await page.waitForSelector('#action-dialog[open]', { timeout: 5000 });
  await page.click('#action-dialog-confirm');
  await page.waitForSelector('.action-status--error', { timeout: 5000 });
  const errText = await page.textContent('.action-status--error');
  assert.match(errText, /生成服务未运行/);
  assert.match(errText, /不会自动重试/);
  assert.equal(counts.posts.length, 1);
  assert.equal(await btn.evaluate((el) => el.disabled), false, '失败后按钮恢复');

  const getsBefore = counts.taskGets;
  mock.pushInvalidate();                                  // 即使数据刷新也不重放操作
  await page.waitForTimeout(700);                         // 覆盖 300ms 去抖 + 请求
  assert.equal(counts.posts.length, 1, '实时刷新不重放失败操作');
  assert.ok(counts.taskGets > getsBefore, '实时刷新确实发生');
});

test('操作中禁重复：在途时全部动作按钮禁用，不重复请求', async () => {
  mock.reset();
  seedBase();
  state.detail['a-download'] = detailOf(state.list[1], {
    actions: ['job_retry_download', 'flow_download'],
  });
  let resolveHandler;
  state.actionHandler = () => new Promise((resolve) => { resolveHandler = resolve; });
  await gotoTasks();
  await page.click('.task-row[data-id="a-download"]');
  const btn1 = page.locator('[data-action="job_retry_download"]');
  const btn2 = page.locator('[data-action="flow_download"]');
  await btn1.waitFor({ timeout: 5000 });
  await btn1.click();
  await page.waitForSelector('#action-dialog[open]', { timeout: 5000 });
  await page.click('#action-dialog-confirm');
  await page.waitForSelector('.action-status--pending', { timeout: 5000 });
  assert.match(await page.textContent('.action-status--pending'), /正在执行/);
  assert.equal(await btn1.isDisabled(), true);
  assert.equal(await btn2.isDisabled(), true, '任一操作在途，其他动作也禁用');
  assert.equal(counts.posts.length, 1);
  resolveHandler({ status: 200, body: { message: '补下载完成' } });
  await page.waitForSelector('.action-status--ok', { timeout: 5000 });
  assert.equal(counts.posts.length, 1, '挂起期间不产生第二个请求');
  assert.equal(await btn1.isDisabled(), false);
});

test('SSE 失效通知：合并刷新保留筛选与焦点', async () => {
  mock.reset();
  seedBase();
  await gotoTasks();
  await page.click('#state-filter button[data-class="review"]');
  await page.waitForFunction(() => document.querySelectorAll('.task-row').length === 1, null, { timeout: 5000 });
  await page.focus('.task-row[data-id="a-review"]');
  const getsBefore = counts.taskGets;
  const extra = listItem('a-review2', 'draw', 'uncertain', 'review', '2026-12-31T09:00:00.000Z');
  state.list = [extra, ...state.list];
  state.detail['a-review2'] = detailOf(extra);
  mock.pushInvalidate();
  await page.waitForSelector('.task-row[data-id="a-review2"]', { timeout: 5000 });
  assert.equal(await page.locator('.task-row').count(), 2, '筛选保留：仍只显示待核对类');
  assert.match(await page.textContent('#task-count'), /共 2 个/);
  assert.ok(counts.taskGets > getsBefore, '失效通知触发了重新拉取');
  assert.equal(
    await page.evaluate(() => document.activeElement?.dataset?.id ?? ''),
    'a-review',
    '焦点保留在原任务行',
  );
  await page.fill('#task-search', 'a-review2');
  await page.waitForFunction(
    () => document.querySelectorAll('.task-row').length === 1
      && document.querySelector('.task-row')?.dataset.id === 'a-review2',
    null, { timeout: 5000 },
  );
});

test('SSE 断线重连：提示断开、重连后自动补查', async () => {
  mock.reset();
  seedBase();
  await gotoTasks();
  await page.waitForFunction(
    () => document.querySelector('#sse-status')?.hidden === true, null, { timeout: 5000 },
  );
  assert.ok(counts.sseConnections >= 1);
  const getsBefore = counts.taskGets;
  mock.dropSse();
  await page.waitForFunction(
    () => document.querySelector('#sse-status')?.textContent.includes('重连中'), null, { timeout: 5000 },
  );
  await page.waitForFunction(
    () => document.querySelector('#sse-status')?.hidden === true, null, { timeout: 8000 },
  );
  assert.ok(counts.sseConnections >= 2, '浏览器自动重连');
  await page.waitForTimeout(700);                          // 重连补查：300ms 去抖 + 请求
  assert.ok(counts.taskGets > getsBefore, '重连后自动补查');
});

test('实时刷新保留分页：不把已加载内容打回第一页', async () => {
  mock.reset();
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5'];              // 5 条 > 单页上限 3 → 截断
  state.list = ids.map((id, i) => listItem(
    id, 'draw', i < 2 ? 'uncertain' : 'blocked', i < 2 ? 'review' : 'resubmit',
    new Date(Date.UTC(2026, 11, 20, 0, i)).toISOString(),
  ));
  for (const [i, id] of ids.entries()) state.detail[id] = detailOf(state.list[i]);
  await gotoTasks();
  await page.waitForFunction(() => document.querySelectorAll('.task-row').length === 3, null, { timeout: 5000 });
  assert.ok(await page.locator('.task-more').isVisible());
  await page.click('.task-more');
  await page.waitForFunction(() => document.querySelectorAll('.task-row').length === 5, null, { timeout: 5000 });
  const getsBefore = counts.taskGets;
  mock.pushInvalidate();
  await page.waitForTimeout(900);                          // 去抖 + 首页与续页两段请求
  assert.equal(await page.locator('.task-row').count(), 5, '刷新后仍是已加载的 5 条');
  assert.equal(await page.locator('.task-more').count(), 0, '已全部加载，不再显示加载更多');
  assert.ok(counts.taskGets > getsBefore, '刷新确实发生');
});

test('任务详情：参数提示词、产物与参考图、放大与坏图说明', async () => {
  mock.reset();
  seedBase();
  state.detail['a-complete'] = detailOf(state.list[0], {
    args: { request_id: 'a-complete', prompt: '完成视频提示词', aspect_ratio: '9:16', duration_seconds: 8 },
    result: { clip_id: 'clip-1' },
    media: [
      { id: 'm-ref', name: 'ref.png', path: '第10期/制作/assets/ref.png', kind: 'image', bytes: PNG_1PX.length, url: '/media/img-ok', role: 'reference' },
      { id: 'm-out', name: 'out.png', path: '第10期/制作/renders/v1/out.png', kind: 'image', bytes: PNG_1PX.length, url: '/media/img-ok', role: 'result' },
      { id: 'm-file', name: 'info.json', path: '第10期/制作/renders/v1/info.json', kind: 'file', bytes: 12, url: '/media/missing-file', role: 'result' },
      { id: 'm-bad', name: 'bad.png', path: '第10期/制作/renders/v1/bad.png', kind: 'image', bytes: 3, url: '/media/img-missing', role: 'result' },
    ],
  });
  await gotoTasks();
  await page.click('.task-row[data-id="a-complete"]');
  await page.waitForSelector('.media-list', { timeout: 5000 });
  const detailText = await page.textContent('#detail');
  assert.match(detailText, /完成视频提示词/, '参数与提示词展示');
  assert.match(detailText, /产物与参考图/);
  assert.deepEqual(
    await page.locator('.media-item__role').allTextContents(),
    ['参考图', '产物', '产物', '产物'],
  );
  assert.equal(await page.locator('.media-item__file').count(), 1, '未知类型给文件链接');

  await page.click('.media-item__zoom >> nth=0');
  await waitLightbox(true);
  assert.equal(await page.getAttribute('#media-lightbox-img', 'src'), '/media/img-ok');
  await page.click('#media-lightbox-close');
  await waitLightbox(false);

  await page.waitForSelector('.media-item__error', { timeout: 5000 });
  assert.match(await page.textContent('.media-item__error'), /无法预览/);
  assert.equal(await page.locator('.media-item__zoom').count(), 2, '坏图的放大入口被移除');
});

test('素材反查：taskIds 跳转任务并自动定位详情', async () => {
  mock.reset();
  seedBase();
  state.projects = [{ id: '第10期-test', name: '第10期-test' }];
  state.assetsByProject['第10期-test'] = [
    { id: 'asset-a', name: 'shot-a.png', path: '制作/assets/shot-a.png', kind: 'image', bytes: PNG_1PX.length, url: '/media/img-ok', taskIds: ['a-review', 'a-complete'] },
    { id: 'asset-b', name: 'shot-b.png', path: '制作/assets/shot-b.png', kind: 'image', bytes: PNG_1PX.length, url: '/media/img-ok' },
  ];
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${origin}/`);
  await page.waitForSelector('.card[data-id="asset-a"]', { timeout: 10000 });
  await page.click('.card[data-id="asset-b"]');
  await page.waitForSelector('.preview__meta', { timeout: 5000 });
  assert.equal(await page.locator('.asset-task-link').count(), 0, '服务端没给 taskIds 就不显示关联任务');
  await page.click('.card[data-id="asset-a"]');
  await page.getByText('2 个任务', {exact:true}).click();
  await page.waitForSelector('.asset-task-link', { timeout: 5000 });
  assert.deepEqual(
    await page.locator('.asset-task-link').allTextContents(),
    ['a-review', 'a-complete'],
  );
  await page.click('.asset-task-link >> nth=0');
  await page.waitForURL(url => url.pathname === '/tasks.html'
    && url.searchParams.get('task') === 'a-review'
    && url.searchParams.get('project') === '第10期-test', { timeout: 5000 });
  await page.waitForSelector('.task-row[data-id="a-review"].is-selected', { timeout: 8000 });
  assert.equal(await page.inputValue('#task-search'), 'a-review');
  assert.match(await page.textContent('#detail'), /a-review/);
});

test('素材详情：生成记录可直达；多条引用仅主动展开，手机与桌面均保留工程和工作区', async () => {
  mock.reset(); seedBase();
  const project = '第10期-test';
  state.projects = [{id:project,name:project}];
  const references=['a-review',...Array.from({length:15},(_,i)=>'use-'+i+'-'+'ab'.repeat(30))];
  state.assetsByProject[project] = [{
    id:'provenance',name:'shot.png',path:'制作/assets/shot.png',kind:'image',bytes:PNG_1PX.length,url:'/media/img-ok',
    taskIds:['a-complete',...references],taskLinks:[{id:'a-complete',role:'result'},...references.map(id=>({id,role:'reference'}))],
  }];
  for(const [width,height] of [[393,852],[1280,900]]) {
    await page.setViewportSize({width,height});
    await page.goto(origin+'/?workspace=science&project='+encodeURIComponent(project));
    await page.locator('.card[data-id="provenance"]').click();
    const originTask=page.getByRole('link',{name:'查看生成任务'}), group=page.locator('.asset-task-group');
    await originTask.waitFor();const source=new URL(await originTask.getAttribute('href'),origin);
    assert.equal(source.searchParams.get('task'),'a-complete');
    assert.equal(source.searchParams.get('workspace'),'science');
    assert.equal(await group.getByRole('link').count(),0);
    const summary=group.locator('summary');assert.equal(await summary.textContent(),'16 个任务');
    if(process.env.WORKBENCH_SHOTS) {
      await mkdir(process.env.WORKBENCH_SHOTS,{recursive:true});
      await page.locator('.preview__meta').scrollIntoViewIfNeeded();
      await page.screenshot({path:join(process.env.WORKBENCH_SHOTS,`asset-provenance-${width}.png`),animations:'disabled'});
    }
    await summary.click();assert.equal(await group.getByRole('link').count(),16);
    assert.equal(await group.locator('ul').evaluate(n=>n.scrollHeight>n.clientHeight && n.scrollWidth<=n.clientWidth+1),true);
    await group.getByRole('link',{name:'a-review',exact:true}).click();
    await page.waitForURL(u=>u.pathname==='/tasks.html' && u.searchParams.get('workspace')==='science' &&
      u.searchParams.get('project')===project && u.searchParams.get('task')==='a-review');
    await page.waitForSelector('.task-row[data-id="a-review"].is-selected');
  }
});

test('手机视口：浮层内确认操作可用，无横向溢出，关闭回焦点', async () => {
  mock.reset();
  seedBase();
  state.detail['a-review'] = detailOf(state.list[2], {
    actions: ['resume'],
    recoveryHint: '任务排队时被挂起，服务重启不会自动恢复。',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoTasks();
  await page.click('.task-row[data-id="a-review"]');
  await page.waitForFunction(() => document.body.dataset.detail === 'open', null, { timeout: 5000 });
  const btn = page.locator('[data-action="resume"]');
  await btn.waitFor({ timeout: 5000 });
  await btn.click();
  await page.waitForSelector('#action-dialog[open]', { timeout: 5000 });
  assert.match(await page.textContent('#action-dialog-warning'), /可能消耗平台额度/);
  await page.click('#action-dialog-cancel');
  await waitDialogClosed();
  // Esc 只关确认框，不连带关掉背后的详情浮层
  await btn.click();
  await page.waitForSelector('#action-dialog[open]', { timeout: 5000 });
  await page.keyboard.press('Escape');
  await waitDialogClosed();
  await page.waitForFunction(() => document.body.dataset.detail === 'open', null, { timeout: 5000 });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
    false,
    '无横向溢出',
  );
  await page.click('.detail__close');
  await page.waitForFunction(() => document.body.dataset.detail === 'closed', null, { timeout: 5000 });
  assert.match(await page.evaluate(() => document.activeElement?.className ?? ''), /task-row/);
});

test('详情打开时实时刷新：焦点不丢、内容保留', async () => {
  mock.reset();
  seedBase();
  await gotoTasks();
  await page.click('.task-row[data-id="a-complete"]');
  await page.locator('.job-diagnostics > summary').click();
  await page.waitForSelector('.detail__scroll .kv', { timeout: 5000 });
  await page.focus('.detail__close');
  mock.pushInvalidate();
  await page.waitForTimeout(800);                          // 去抖 + 静默刷新
  assert.match(
    await page.evaluate(() => document.activeElement?.className ?? ''),
    /detail__close/,
    '焦点仍在详情关闭按钮上',
  );
  assert.ok(await page.locator('.detail__scroll .kv').first().isVisible(), '详情内容仍在');
  assert.deepEqual(pageErrors, [], '全程无未捕获页面错误');
});

test('手机浮层屏蔽背景键盘焦点，关闭和切回桌面恢复原列表', async () => {
  mock.reset();
  seedBase();
  state.projects = [{ id:'第10期-test', name:'第10期-test' }];
  state.assetsByProject['第10期-test'] = ['a','b'].map(id=>({id,name:id+'.png',path:'制作/assets/'+id+'.png',kind:'image',bytes:PNG_1PX.length,url:'/media/img-ok'}));
  for (const [w,h] of [[393,852],[320,568],[852,393]]) {
    await page.setViewportSize({width:w,height:h});
    await page.goto(origin+'/?project='+encodeURIComponent('第10期-test'));
    await page.click('.card[data-id=b]');
    await page.locator('.preview__close').focus();
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.closest('#preview')!==null),true,'预览背景不可聚焦');
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>document.body.dataset.preview==='closed');
    assert.equal(await page.locator('.card[data-id=b]').evaluate(e=>document.activeElement===e),true);
    await gotoTasks();
    await page.click('.task-row[data-id="a-review"]');
    await page.locator('.detail__close').focus();
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.closest('#detail')!==null),true,'任务背景不可聚焦');
    await page.setViewportSize({width:1440,height:900});
    await page.waitForFunction(()=>document.body.dataset.detail==='closed');
    await page.locator('.task-row[data-id="a-complete"]').focus();
    assert.equal(await page.locator('.task-row[data-id="a-complete"]').evaluate(e=>document.activeElement===e),true);
  }
});

test('工程筛选往返恢复，返回列表后刷新仍在列表', async () => {
  mock.reset(); seedBase();
  const id='第10期-test';
  state.projects=[{id,name:id},{id:'第11期-test',name:'第11期-test'}];
  state.assetsByProject[id]=['a','b'].map(k=>({id:k,name:k+'.png',path:'制作/assets/'+k+'.png',kind:'image',bytes:PNG_1PX.length,url:'/media/img-ok'}));
  await page.setViewportSize({width:393,height:852});
  await page.goto(origin+'/?project='+encodeURIComponent(id));
  await page.click('#asset-filter-toggle');
  await page.fill('#search','b.png');
  await page.click('#kind-filter [data-kind=image]');
  await page.click('#asset-filter-done');
  await page.waitForFunction(()=>document.querySelectorAll('.card[data-id]').length===1);
  // A slow module download must not expose the undecorated '/' back link.
  const slowTasks=async route=>{
    await new Promise(resolve=>setTimeout(resolve,800));await route.continue();
  };
  await page.route('**/tasks.js',slowTasks);
  try {
    await page.click('#project-tasks');
    await page.click('#return-to-project');
    assert.equal(new URL(page.url()).searchParams.get('project'),id,'返回链接必须保留工程上下文');
  } finally { await page.unroute('**/tasks.js',slowTasks); }
  await page.waitForSelector('.card[data-id=b]');
  assert.equal(await page.locator('.card[data-id]').count(),1);
  assert.equal(await page.inputValue('#search'),'b.png');
  await page.click('#back-to-projects');
  await page.reload();
  await page.waitForSelector('#project-list button');
  assert.equal(await page.evaluate(()=>document.body.dataset.view),'projects');
});

test('核对指纹变化：提示重新核对并使旧指纹失效，不自动重发',async()=>{
  mock.reset();seedBase();
  state.detail['a-review']=detailOf(state.list[2],{actions:['studio_reconcile']});
  let first=0;
  state.actionHandler=({body})=>body.fingerprint?{status:409,body:{error:'原任务或网页结果已变化，请重新核对。',code:'RECONCILE_CHANGED'}}:
    {status:200,body:{summary:'摘要',fingerprint:'fp-'+(++first)}};
  await page.setViewportSize({width:393,height:852});
  await gotoTasks(); await page.click('.task-row[data-id="a-review"]');
  const action=page.locator('[data-action=studio_reconcile]');
  await action.click();await page.click('#action-dialog-confirm');
  await page.waitForFunction(()=>document.querySelector('#action-dialog-title')?.textContent==='核对摘要确认');
  await page.click('#action-dialog-confirm');
  await page.waitForSelector('.action-status--error');
  assert.match(await page.textContent('.action-status--error'),/未安排补下载/);
  assert.equal(counts.posts.length,2);
  await action.click(); await page.click('#action-dialog-confirm');
  await page.waitForFunction(()=>document.querySelector('#action-dialog-title')?.textContent==='核对摘要确认');
  assert.equal(counts.posts.length,3);
  assert.equal(counts.posts[2].body.fingerprint,undefined);
  await page.click('#action-dialog-cancel');
});

test('正在试听时收到 SSE：保留同一产物播放器；换产物重置；关闭详情立即暂停', async () => {
  mock.reset(); seedBase();
  const asset = { id:'m-audio', name:'probe.wav', kind:'audio', url:'/media/voice', role:'result' };
  state.detail['a-complete'].media = [asset];
  // Loopback fixture: real PCM decoding and playback with no provider access.
  const samples = 16000 * 10, wav = Buffer.alloc(44 + samples, 128);
  wav.write('RIFF'); wav.writeUInt32LE(samples + 36, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(samples, 40);
  const fulfill = route => route.fulfill({contentType:'audio/wav', body:wav});
  await page.route('**/media/voice*', fulfill);
  const viewport = page.viewportSize();
  try {
    await page.setViewportSize({width:393,height:852});
    await gotoTasks();
    await page.click('.task-row[data-id="a-complete"]');
    await page.locator('#detail audio').evaluate(async el => { window.currentAudio = el; await el.play(); });
    await page.waitForFunction(() => window.currentAudio.currentTime > .05);
    const initialTime = await page.locator('#detail audio').evaluate(el=>el.currentTime);
    state.detail['a-complete'].result = {marker:'updated by SSE'};
    // New unrelated reference must not break the existing audio transport.
    state.detail['a-complete'].media = [{id:'img',kind:'image',url:'/media/img-ok',name:'img.png'},asset];
    mock.pushInvalidate();
    await page.waitForFunction(()=>!!document.querySelector('#detail .media-item__zoom'));
    assert.equal(await page.evaluate(()=>window.currentAudio===document.querySelector('#detail audio')),true);
    assert.ok(await page.evaluate(()=>window.currentAudio.isConnected&&!window.currentAudio.paused));
    assert.ok(await page.evaluate(time=>window.currentAudio.currentTime>=time, initialTime));
    assert.match(await page.textContent('#detail'), /updated by SSE/);

    state.detail['a-complete'].media = [{...asset,id:'replacement',url:'/media/voice-replacement'}];
    mock.pushInvalidate();
    await page.waitForFunction(()=>document.querySelector('#detail audio')?.getAttribute('src').startsWith('/media/voice-replacement?'));
    assert.equal(await page.evaluate(()=>window.currentAudio.isConnected),false);
    assert.equal(await page.evaluate(()=>window.currentAudio.paused),true);
    assert.deepEqual(await page.locator('#detail audio').evaluate(el=>({time:el.currentTime,paused:el.paused})),{time:0,paused:true});
    await page.locator('#detail audio').evaluate(el=>el.play());
    await page.locator('#detail .detail__close').click();
    assert.equal(await page.locator('#detail audio').evaluate(el=>el.paused),true);
  } finally {
    await page.unroute('**/media/voice*', fulfill);
    await page.setViewportSize(viewport);
  }
});
