/* 制作工作台 · 任务中心（第二批 · 只读）
   数据契约见 docs/实施/制作工作台.md 第二批：GET /api/tasks、GET /api/tasks/:id、GET /api/slots。
   核心约束：页面只读，不提供任何写操作或重试按钮；
   待核对（uncertain）与下载失败（download_held/download_queued）分开呈现；
   筛选、搜索在已加载数据上本地进行；详情按编号单独拉取（序号守卫防串页）。 */

'use strict';

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const icon = (name, cls = 'icon') => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
};

const CLASS_LABEL = {
  review: '待核对', download: '下载失败', resubmit: '待重提',
  resume: '已挂起', active: '进行中', done: '已完成',
};
const BADGE_ICON = { review: 'alert', download: 'download', resubmit: 'refresh', resume: 'clock', done: 'check' };
const STATE_LABEL = {
  complete: '已完成', uncertain: '待核对', blocked: '待人工确认', held: '已挂起',
  download_held: '下载失败', download_queued: '补下载中', queued: '排队中',
  preparing: '准备中', submitted: '已提交',
};

const state = {
  tasks: [],
  counts: {},
  classCounts: {},
  meta: null,
  tasksStatus: 'idle',       // idle | loading | ready | error
  tasksError: '',
  slots: null,
  slotsStatus: 'idle',       // idle | loading | ready | error
  slotsError: '',
  filter: 'all',
  q: '',
  serverMode: false,         // 粘滞：一旦发现任务总数超出单次上限，筛选/搜索都交给服务端
  total: 0,                  // 当前查询的匹配总数（服务端口径；本地模式渲染时用本地过滤数）
  selectedId: null,
  detail: null,
  detailMeta: null,
  detailStatus: 'idle',      // idle | loading | ready | error
  detailError: '',
};

const mqDesktop = matchMedia('(min-width: 1120px)');

/* ── 工具 ─────────────────────────────────────────────── */

async function fetchJson(url, signal) {
  let res;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error('无法连接工作台服务，请确认 node tools/workbench.mjs 正在运行。');
  }
  let body = null;
  try { body = await res.json(); } catch { /* 非 JSON 错误体则走通用提示 */ }
  if (!res.ok) {
    throw new Error(body?.error || `请求失败（HTTP ${res.status}）`);
  }
  return body;
}

const announce = (text) => { $('#live').textContent = text; };

const pad2 = (n) => String(n).padStart(2, '0');
function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso ?? '—';
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function formatClock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso ?? '—';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/* ── 交互套件：按压反馈（interaction-kit.js 移植） ───────── */

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const MIN_PRESS_MS = 90;

function pressScale(node) {
  if (node.classList.contains('ui-press--surface')) return '0.985';
  const r = node.getBoundingClientRect();
  const s = Math.min(Math.max(1 - 8 / (r.width + r.height), 0.9), 0.985);
  return s.toFixed(4);
}
function pressOn(node, x, y) {
  if (node.disabled || node.getAttribute('aria-disabled') === 'true') return;
  const r = node.getBoundingClientRect();
  node.style.setProperty('--ui-press-scale', pressScale(node));
  if (x != null) {
    node.style.setProperty('--ui-px', `${((x - r.left) / r.width * 100).toFixed(1)}%`);
    node.style.setProperty('--ui-py', `${((y - r.top) / r.height * 100).toFixed(1)}%`);
  } else {
    node.style.setProperty('--ui-px', '50%');
    node.style.setProperty('--ui-py', '50%');
  }
  node._pressAt = performance.now();
  clearTimeout(node._pressTimer);
  node.setAttribute('data-pressed', '');
}
function pressOff(node) {
  if (!node || !node.hasAttribute('data-pressed')) return;
  const wait = Math.max(0, MIN_PRESS_MS - (performance.now() - (node._pressAt || 0)));
  clearTimeout(node._pressTimer);
  node._pressTimer = setTimeout(() => node.removeAttribute('data-pressed'), wait);
}
(function initPress() {
  let active = null;
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target.closest?.('.ui-press');
    if (!target) return;
    active = target;
    pressOn(target, e.clientX, e.clientY);
  }, { passive: true });
  window.addEventListener('pointerup', () => { pressOff(active); active = null; }, { passive: true });
  window.addEventListener('pointercancel', () => { pressOff(active); active = null; }, { passive: true });
  document.addEventListener('keydown', (e) => {
    if (e.repeat || !(e.key === ' ' || e.key === 'Enter')) return;
    const target = e.target.closest?.('.ui-press');
    if (target) pressOn(target);
  });
  document.addEventListener('keyup', (e) => {
    if (!(e.key === ' ' || e.key === 'Enter')) return;
    pressOff(e.target.closest?.('.ui-press'));
  });
  document.addEventListener('focusout', (e) => pressOff(e.target.closest?.('.ui-press')));
})();

/* ── 状态块：空态 / 失败（与浏览页同构） ────────────────── */

function buildStateBlock(detail, title, isFailure, retryAction, retryLabel = '重试') {
  const block = el('div', `state-block${isFailure ? '' : ' state-block--quiet'}`);
  const head = el('p', 'state-block__head');
  if (isFailure) head.append(icon('alert'));
  head.append(el('span', null, title));
  block.append(head, el('p', 'state-block__detail', detail));
  if (retryAction) {
    const btn = el('button', 'btn ui-press', retryLabel);
    btn.type = 'button';
    btn.addEventListener('click', retryAction);
    block.append(btn);
  }
  return block;
}

/* ── 任务加载（序号守卫：旧响应一律丢弃） ───────────────── */

let tasksToken = 0;
// 首页始终一次拉满上限（limit=2000，小库无副作用）；截断库的筛选/搜索在服务端做。
function serverQuery() {
  const params = new URLSearchParams({ limit: '2000' });
  if (!state.serverMode) return params.toString();
  if (state.filter !== 'all') params.set('class', state.filter);
  const q = state.q.trim();
  if (q) params.set('q', q);
  return params.toString();
}

async function loadTasks({ silent = false } = {}) {
  const token = ++tasksToken;
  const query = serverQuery();
  if (!silent) {
    state.tasksStatus = 'loading';
    renderList();
  }
  try {
    const data = await fetchJson(`/api/tasks?${query}`);
    if (token !== tasksToken) return;
    state.tasks = Array.isArray(data.tasks) ? data.tasks : [];
    state.counts = data.counts ?? {};
    state.classCounts = data.classCounts ?? {};
    state.meta = data.meta ?? null;
    state.total = data.total ?? state.tasks.length;
    state.serverMode = state.serverMode || data.truncated === true;   // 粘滞：库大小只增不减
    state.tasksStatus = 'ready';
    renderMeta();
    renderRecoveryStrip();
    renderFilterLabels();
    // 首次落地才得知是截断库、且期间用户已改筛选/搜索：立即按当前条件重拉，不落地旧条件的数据
    if (state.serverMode && serverQuery() !== query) { loadTasks({ silent: true }); return; }
    renderList();
    announce(`已加载 ${state.tasks.length} / ${state.total} 个任务`);
  } catch (err) {
    if (err.name === 'AbortError' || token !== tasksToken) return;
    state.tasksStatus = 'error';
    state.tasksError = err.message;
    renderMeta();
    renderList();
    announce(`任务加载失败：${err.message}`);
  }
}

// 分页：追加当前查询的下一页。切换筛选/搜索/刷新会发起新请求（token 递增），本响应作废。
async function loadMore(btn) {
  const token = ++tasksToken;
  btn.disabled = true;
  btn.textContent = '加载中…';
  const params = new URLSearchParams(serverQuery());
  params.set('offset', String(state.tasks.length));
  try {
    const data = await fetchJson(`/api/tasks?${params}`);
    if (token !== tasksToken) return;
    state.tasks = state.tasks.concat(Array.isArray(data.tasks) ? data.tasks : []);
    state.total = data.total ?? state.total;
    state.tasksStatus = 'ready';
    renderList();
    announce(`已加载 ${state.tasks.length} / ${state.total} 个任务`);
  } catch (err) {
    if (err.name === 'AbortError' || token !== tasksToken) return;
    announce(`加载更多失败：${err.message}`);
    if (btn.isConnected) {
      btn.disabled = false;
      btn.textContent = `加载更多（还有 ${state.total - state.tasks.length} 条）`;
    }
  }
}

// 筛选/搜索变化后的统一入口：截断库重新向服务端取数（骨架反馈），普通库本地过滤即可。
function scheduleList() {
  if (state.serverMode) { loadTasks(); return; }
  renderList();
}

let slotsToken = 0;
async function loadSlots({ silent = false } = {}) {
  const token = ++slotsToken;
  if (!silent) state.slotsStatus = 'loading';
  try {
    const data = await fetchJson('/api/slots');
    if (token !== slotsToken) return;
    state.slots = data;
    state.slotsStatus = 'ready';
  } catch (err) {
    if (err.name === 'AbortError' || token !== slotsToken) return;
    state.slotsError = err.message;
    state.slotsStatus = 'error';
  }
  renderSlots();
}

let detailToken = 0;
async function loadDetail(id) {
  const token = ++detailToken;
  state.detailStatus = 'loading';
  renderDetail();
  try {
    const data = await fetchJson(`/api/tasks/${encodeURIComponent(id)}`);
    if (token !== detailToken) return;              // 快速切换：旧响应不落地
    state.detail = data.task;
    state.detailMeta = data.meta ?? null;
    state.detailStatus = 'ready';
  } catch (err) {
    if (err.name === 'AbortError' || token !== detailToken) return;
    state.detailError = err.message;
    state.detailStatus = 'error';
  }
  renderDetail();
}

/* ── 元信息条：来源与时效 ─────────────────────────────── */

function renderMeta() {
  const box = $('#meta-text');
  if (state.tasksStatus === 'loading') { box.textContent = '正在读取任务库…'; return; }
  if (state.tasksStatus === 'error') { box.textContent = '任务库读取失败，可在下方重试。'; return; }
  const meta = state.meta;
  if (!meta) { box.textContent = '—'; return; }
  const service = meta.serviceRunning
    ? `生成服务运行中（PID ${meta.servicePid}），数据可能随时变化`
    : '生成服务未运行，页面为历史快照';
  const wal = meta.walBytes > 0 ? ' · 有未合并写入' : '';
  box.textContent = `来源 ${meta.source} · 数据写入 ${formatTime(meta.dbModified)}${wal} · ${service} · 读取于 ${formatClock(meta.readAt)}`;
  box.title = box.textContent;
}

/* ── 恢复提示条：需要处理的任务一目了然 ────────────────── */

const STRIP_CLASSES = ['review', 'download', 'resubmit'];
function renderRecoveryStrip() {
  const strip = $('#recovery-strip');
  strip.replaceChildren();
  if (state.tasksStatus !== 'ready') { strip.hidden = true; return; }
  const chips = STRIP_CLASSES.filter((cls) => (state.classCounts[cls] ?? 0) > 0);
  if (!chips.length) { strip.hidden = true; return; }
  strip.hidden = false;
  for (const cls of chips) {
    const chip = el('button', `chip chip--${cls} ui-press`);
    chip.type = 'button';
    chip.setAttribute('aria-pressed', String(state.filter === cls));
    chip.append(icon(BADGE_ICON[cls]));
    chip.append(el('span', null, CLASS_LABEL[cls]));
    chip.append(el('span', 'chip__count', String(state.classCounts[cls])));
    chip.addEventListener('click', () => {
      setFilter(state.filter === cls ? 'all' : cls);
      scheduleList();
    });
    strip.append(chip);
  }
}

/* ── 槽位面板 ─────────────────────────────────────────── */

function renderSlots() {
  const panel = $('#slots-panel');
  panel.replaceChildren();
  panel.append(el('p', 'slots__title', '执行槽位（studio_tabs 表）'));

  if (state.slotsStatus === 'loading') {
    panel.append(el('p', 'slots__note', '正在读取槽位…'));
    return;
  }
  if (state.slotsStatus === 'error') {
    panel.append(buildStateBlock(state.slotsError, '槽位读取失败', true, () => loadSlots()));
    return;
  }
  const data = state.slots;
  if (!data) { panel.append(el('p', 'slots__note', '尚未读取。')); return; }

  const meta = data.meta ?? {};
  const service = meta.serviceRunning
    ? `生成服务运行中（PID ${meta.servicePid}），槽位可能随时变化`
    : '生成服务未运行，以下为历史快照';
  panel.append(el('p', 'slots__note',
    `来源 ${meta.source} · 读取于 ${formatClock(meta.readAt)} · ${service}`));

  if (!data.slots.length) {
    panel.append(el('p', 'slots__empty', '没有占用中的槽位。'));
  } else {
    const list = el('ul', 'slots__list');
    for (const slot of data.slots) list.append(buildSlotRow(slot));
    panel.append(list);
  }
  if (data.legacy.length) {
    const legacy = el('div', 'slots__legacy');
    legacy.append(el('p', 'slots__legacy-title', '升级前未决任务（需在原独立 Chrome 人工核对）'));
    const list = el('ul');
    for (const row of data.legacy) {
      list.append(el('li', null, `${row.request_id} · ${row.tool}`));
    }
    legacy.append(list);
    panel.append(legacy);
  }
}

function buildSlotRow(slot) {
  const li = el('li', 'slot-row');
  const id = el('p', 'slot-row__id');
  id.append(el('code', 'slot-row__instance', slot.instance));
  id.append(el('span', 'slot-row__tool', `${slot.tool} · 槽 ${slot.slot}`));
  li.append(id);
  li.append(el('span', `badge badge--${slot.jobState === 'complete' ? 'done' : 'active'}`,
    STATE_LABEL[slot.jobState] ?? slot.jobState ?? '无任务'));
  li.append(el('span', 'slot-row__phase', slot.phase));
  li.append(el('p', 'slot-row__reason', slot.reason ?? '—'));
  return li;
}

/* ── 任务列表 ─────────────────────────────────────────── */

function visibleTasks() {
  if (state.serverMode) return state.tasks;             // 服务端已按当前筛选与搜索返回
  const q = state.q.trim().toLowerCase();
  return state.tasks.filter((task) => {
    if (q && !task.id.toLowerCase().includes(q)) return false;
    if (state.filter !== 'all' && task.recovery !== state.filter) return false;
    return true;
  });
}

function buildBadge(item) {
  const badge = el('span', `badge badge--${item.recovery}`);
  const ic = BADGE_ICON[item.recovery];
  if (ic) badge.append(icon(ic, 'icon badge__icon'));
  else badge.append(el('span', 'badge__dot', '·'));
  const label = item.recovery === 'review' && item.downloadRetryable
    ? `${item.recoveryLabel} · 可补下载`
    : item.recoveryLabel;
  badge.append(el('span', null, label));
  return badge;
}

function renderList() {
  const stage = $('#stage');
  stage.replaceChildren();
  if (state.tasksStatus === 'loading') {
    const list = el('ul', 'task-list');
    list.dataset.skeleton = 'true';
    for (let i = 0; i < 8; i += 1) list.append(el('li', 'skeleton-row skeleton-row--task'));
    stage.append(list);
    renderCount(0);
    return;
  }
  if (state.tasksStatus === 'error') {
    stage.append(buildStateBlock(state.tasksError, '任务库读取失败', true, () => loadTasks()));
    renderCount(0);
    return;
  }

  const items = visibleTasks();
  renderCount(items.length);
  if (!state.tasks.length) {
    stage.append(state.serverMode
      ? buildStateBlock('任务很多，当前视图没有内容；换个筛选或搜索词再试。', '暂无匹配任务', false, null)
      : buildStateBlock('任务库还没有任何任务；运行过生成服务后这里会出现记录。', '暂无任务', false, null));
    return;
  }
  if (!items.length) {
    stage.append(buildStateBlock('换个搜索词，或清除状态筛选。', '没有符合筛选的任务', false, () => clearFilters(), '清除筛选'));
    return;
  }

  const list = el('ul', 'task-list');
  list.setAttribute('aria-label', '任务列表');
  for (const task of items) list.append(buildTaskRow(task));
  stage.append(list);
  // 截断库未读完：提供加载更多，不知道旧编号也能浏览剩余记录
  if (state.serverMode && state.tasks.length < state.total) {
    const remain = state.total - state.tasks.length;
    const wrap = el('div', 'task-more-wrap');
    const more = el('button', 'btn ui-press task-more', `加载更多（还有 ${remain} 条）`);
    more.type = 'button';
    more.addEventListener('click', () => loadMore(more));
    wrap.append(more);
    stage.append(wrap);
  }
}

function buildTaskRow(task) {
  const li = el('li');
  const row = el('button', 'task-row ui-press ui-press--surface');
  row.type = 'button';
  row.dataset.id = task.id;
  const selected = task.id === state.selectedId;
  row.classList.toggle('is-selected', selected);
  row.setAttribute('aria-pressed', String(selected));
  row.addEventListener('click', () => selectTask(task.id, row));

  const main = el('span', 'task-row__main');
  const title = el('span', 'task-row__title');
  title.append(el('span', 'task-row__kind', task.kindLabel));
  title.append(el('code', 'task-row__id', task.id));
  main.append(title);
  main.append(el('span', 'task-row__error', task.error ?? (task.recovery === 'done' ? '正常完成' : '无错误信息')));
  row.append(main);

  const side = el('span', 'task-row__side');
  side.append(buildBadge(task));
  const time = el('time', 'task-row__time', formatTime(task.created));
  time.setAttribute('datetime', task.created);
  time.title = task.created;
  side.append(time);
  row.append(side);

  li.append(row);
  return li;
}

function renderCount(shown) {
  const box = $('#task-count');
  if (state.tasksStatus !== 'ready') { box.textContent = ''; return; }
  // 服务端模式：matched 是本次查询的真实匹配总数；本地模式：已加载即全部
  const matched = state.serverMode ? state.total : state.tasks.length;
  box.textContent = shown === matched ? `共 ${matched} 个任务` : `显示 ${shown} / ${matched} 个`;
}

function renderFilterLabels() {
  const segmented = $('#state-filter');
  for (const btn of segmented.querySelectorAll('button[data-class]')) {
    const cls = btn.dataset.class;
    const count = cls === 'all' ? state.tasks.length : state.classCounts[cls] ?? 0;
    const label = CLASS_LABEL[cls] ?? '全部';
    btn.textContent = count > 0 && cls !== 'all' ? `${label} ${count}` : label;
  }
  placeSegmentedIndicator(false);
}

function clearFilters() {
  state.q = '';
  $('#task-search').value = '';
  setFilter('all');
  scheduleList();
}

function selectTask(id, opener) {
  state.selectedId = id;
  for (const row of document.querySelectorAll('.task-row[data-id]')) {
    const selected = row.dataset.id === id;
    row.classList.toggle('is-selected', selected);
    row.setAttribute('aria-pressed', String(selected));
  }
  loadDetail(id);
  if (!mqDesktop.matches) openDetail(opener);
}

/* ── 详情渲染 ─────────────────────────────────────────── */

function valueNode(value, depth = 0) {
  if (value === null || value === undefined) return el('span', 'kv__empty', '—');
  if (typeof value === 'string') {
    if (value.includes('\n') || value.length > 80) return el('div', 'kv__pre', value);
    return el('span', 'kv__val', value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return el('span', 'kv__mono', String(value));
  if (depth > 4) return el('span', 'kv__mono', JSON.stringify(value));
  if (Array.isArray(value)) {
    if (!value.length) return el('span', 'kv__empty', '空列表');
    if (value.every(item => item === null || typeof item !== 'object')) {
      return el('span', 'kv__val', value.map(item => String(item)).join(', '));
    }
    const wrap = el('div', 'kv__list');
    for (const item of value) wrap.append(valueNode(item, depth + 1));
    return wrap;
  }
  return kvNode(value, depth + 1);
}

function kvNode(obj, depth = 0) {
  const dl = el('dl', `kv${depth ? ' kv--nested' : ''}`);
  for (const [key, value] of Object.entries(obj)) {
    dl.append(el('dt', null, key));
    const dd = el('dd');
    dd.append(valueNode(value, depth));
    dl.append(dd);
  }
  return dl;
}

function buildBanner(task) {
  const banner = el('div', `banner banner--${task.recovery}`);
  const head = el('p', 'banner__head');
  const ic = BADGE_ICON[task.recovery];
  if (ic) head.append(icon(ic));
  head.append(el('span', null, task.recoveryLabel));
  banner.append(head);
  if (task.recoveryHint) banner.append(el('p', 'banner__hint', task.recoveryHint));
  if (task.blockingRequestIds?.length) {
    banner.append(el('p', 'banner__hint', `阻塞任务编号：${task.blockingRequestIds.join('、')}`));
  }
  return banner;
}

function buildDetailSlots(slots) {
  const wrap = el('div', 'detail__section');
  wrap.append(el('h3', 'detail__heading', '关联槽位'));
  const list = el('ul', 'slots__list');
  for (const slot of slots) list.append(buildSlotRow(slot));
  wrap.append(list);
  return wrap;
}

function buildDetailSection(title, body) {
  const wrap = el('div', 'detail__section');
  wrap.append(el('h3', 'detail__heading', title));
  wrap.append(body);
  return wrap;
}

function renderDetail() {
  const pane = $('#detail');
  pane.replaceChildren();

  const bar = el('div', 'detail__bar');
  const close = el('button', 'btn btn--ghost btn--icon ui-press detail__close');
  close.type = 'button';
  close.setAttribute('aria-label', '关闭详情');
  close.append(icon('back'));
  close.addEventListener('click', () => closeDetail());
  const title = el('p', 'detail__bar-title', state.selectedId ? `详情 · ${state.selectedId}` : '任务详情');
  bar.append(close, title);
  pane.append(bar);

  const scroll = el('div', 'detail__scroll');
  if (state.detailStatus === 'loading') {
    scroll.append(el('p', 'detail__pending', '正在读取详情…'));
  } else if (state.detailStatus === 'error') {
    scroll.append(buildStateBlock(state.detailError, '详情读取失败', true, () => loadDetail(state.selectedId)));
  } else if (!state.detail) {
    scroll.append(el('p', 'detail__empty', '未选择任务'));
  } else {
    const task = state.detail;
    scroll.append(buildBanner(task));

    const meta = el('dl', 'kv detail__meta');
    const addRow = (label, value) => {
      meta.append(el('dt', null, label));
      const dd = el('dd');
      dd.append(valueNode(value));
      meta.append(dd);
    };
    addRow('工具', task.kindLabel);
    addRow('状态', `${task.recoveryLabel}（${task.state}）`);
    addRow('创建时间', task.created);
    if (task.plan?.sessionKey) addRow('会话', task.plan.sessionKey);
    if (task.plan?.modelId) addRow('模型', task.plan.modelId);
    if (task.plan?.thinkingLevel) addRow('思考等级', task.plan.thinkingLevel);
    if (task.plan?.timeoutMs) addRow('生成超时', `${task.plan.timeoutMs} ms`);
    scroll.append(meta);

    if (task.slots?.length) scroll.append(buildDetailSlots(task.slots));

    const hasArgs = Object.keys(task.args ?? {}).some(key => key !== 'request_id');
    if (hasArgs) {
      const argsBody = { ...task.args };
      delete argsBody.request_id;                  // 编号已在标题，参数区不重复
      scroll.append(buildDetailSection('生成参数', kvNode(argsBody)));
    }
    if (task.plan?.options && Object.keys(task.plan.options).length) {
      scroll.append(buildDetailSection('执行选项', kvNode(task.plan.options)));
    }
    if (task.result && Object.keys(task.result).length) {
      scroll.append(buildDetailSection('执行结果', kvNode(task.result)));
    }
    if (task.error) {
      scroll.append(buildDetailSection('错误信息', el('p', 'kv__pre', task.error)));
    }

    const meta2 = state.detailMeta;
    if (meta2) {
      scroll.append(el('p', 'detail__foot', `数据截至 ${formatClock(meta2.readAt)} · 来源 ${meta2.source}`));
    }
  }
  pane.append(scroll);
  // 浮层打开时详情内容异步重建会丢焦点：不在详情内就放回关闭按钮
  if (document.body.dataset.detail === 'open' && !pane.contains(document.activeElement)) {
    $('.detail__close')?.focus();
  }
}

/* ── 详情浮层（窄屏 / 中屏） ───────────────────────────── */

let detailOpener = null;
let cancelPendingDetailClose = null;   // 未决关闭回调的清理句柄（animationend + 兜底 timer）
function openDetail(opener) {
  cancelPendingDetailClose?.();        // 关闭动画期间重开：撤销旧回调，防止把新详情关掉
  cancelPendingDetailClose = null;
  detailOpener = opener ?? null;
  document.body.dataset.detail = 'open';
  $('#scrim').hidden = false;
  $('.detail__close')?.focus();
}
function closeDetail({ immediate = false, skipFocus = false } = {}) {
  if (document.body.dataset.detail !== 'open') return;
  const finish = () => {
    document.body.dataset.detail = 'closed';
    $('#scrim').hidden = true;
    if (!skipFocus && detailOpener?.isConnected) detailOpener.focus();
    detailOpener = null;
  };
  if (immediate || reduceMotion.matches) { finish(); return; }
  document.body.dataset.detail = 'closing';
  const pane = $('#detail');
  let settled = false;                 // animationend 与兜底只允许 finish 一次
  const done = (e) => {
    if (e.target !== pane || settled) return;
    settled = true;
    cancelPendingDetailClose?.();
    cancelPendingDetailClose = null;
    finish();
  };
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    cancelPendingDetailClose?.();
    cancelPendingDetailClose = null;
    finish();
  }, 260);
  pane.addEventListener('animationend', done);
  cancelPendingDetailClose = () => {
    pane.removeEventListener('animationend', done);
    clearTimeout(timer);
  };
}

/* ── 工具行事件 ───────────────────────────────────────── */

let searchTimer = 0;
$('#task-search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  const value = e.target.value;
  searchTimer = setTimeout(() => {
    state.q = value;
    scheduleList();
  }, 120);
});

const segmented = $('#state-filter');
function setFilter(cls) {
  state.filter = cls;
  for (const btn of segmented.querySelectorAll('button')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.class === cls));
  }
  placeSegmentedIndicator(false);
  renderRecoveryStrip();
}
segmented.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-class]');
  if (btn) { setFilter(btn.dataset.class); scheduleList(); }
});
segmented.addEventListener('keydown', (e) => {
  const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!dir) return;
  const buttons = [...segmented.querySelectorAll('button[data-class]')];
  const current = buttons.findIndex((b) => b.getAttribute('aria-pressed') === 'true');
  const next = buttons[(current + dir + buttons.length) % buttons.length];
  e.preventDefault();
  setFilter(next.dataset.class);
  scheduleList();
  next.focus();
});
function placeSegmentedIndicator(animate) {
  const indicator = segmented.querySelector('.segmented__indicator');
  const current = segmented.querySelector('button[aria-pressed="true"]') || segmented.querySelector('button');
  if (!current) return;
  if (!animate) indicator.style.transition = 'none';
  segmented.style.setProperty('--seg-x', `${current.offsetLeft}px`);
  segmented.style.setProperty('--seg-w', `${current.offsetWidth}px`);
  if (!animate) { void indicator.offsetWidth; indicator.style.transition = ''; }
}

$('#slots-toggle').addEventListener('click', () => {
  const panel = $('#slots-panel');
  const show = panel.hidden;
  panel.hidden = !show;
  $('#slots-toggle').setAttribute('aria-expanded', String(show));
  if (show) loadSlots();
});

$('#refresh').addEventListener('click', async () => {
  const btn = $('#refresh');
  btn.setAttribute('aria-busy', 'true');
  try {
    await Promise.all([loadTasks({ silent: true }), loadSlots({ silent: true })]);
    if (state.selectedId) await loadDetail(state.selectedId);
    announce('已刷新');
  } finally {
    btn.removeAttribute('aria-busy');
  }
});

$('#scrim').addEventListener('click', () => closeDetail());
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  closeDetail();
});

function handleBreakpointChange() {
  if (mqDesktop.matches) closeDetail({ immediate: true });
  placeSegmentedIndicator(false);
}
mqDesktop.addEventListener('change', handleBreakpointChange);
window.addEventListener('resize', () => placeSegmentedIndicator(false));

/* ── 启动 ─────────────────────────────────────────────── */

renderList();
renderDetail();
placeSegmentedIndicator(false);
loadTasks();
loadSlots({ silent: true });
