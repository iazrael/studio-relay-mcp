import {watch, unwatch, reportControls} from './playback-diagnostics.mjs';
import {workspaceUrl,workspaceFetch,previewUrl,copyText} from './browser.mjs';
/* 制作工作台 · 任务中心（第二批）
   数据契约见 docs/实施/制作工作台.md 第二批：GET /api/tasks、GET /api/tasks/:id、GET /api/slots，
   以及下半部分的 GET /api/events（SSE 失效通知）、task.actions、task.media、POST /api/tasks/:id/actions。
   核心约束：操作完全由服务端 task.actions 驱动（缺失或空即只读），逐项人工确认后才执行；
   studio_reconcile 先核对展示摘要，人工确认后才带指纹走第二步；
   操作在途禁重复，失败不自动重放；刷新保留筛选、分页和焦点。 */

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

const isPendingRecovery=value=>['review','download','resubmit','resume'].includes(value);
const pendingCount=()=>Object.entries(state.classCounts).filter(([cls])=>isPendingRecovery(cls)).reduce((n,[,count])=>n+count,0);
const CLASS_LABEL = {
  todo:'待处理',
  review: '待核对', download: '待补下载', resubmit: '未提交',
  resume: '待恢复', active: '进行中', done: '已完成', history:'已重试',
};
const BADGE_ICON = { review: 'alert', download: 'download', resubmit: 'refresh', resume: 'clock', done: 'check', history:'check' };
const STATE_LABEL = {
  complete: '已完成', uncertain: '待核对', blocked: '未提交', held: '已挂起',
  download_held: '下载失败', download_queued: '补下载中', queued: '排队中',
  preparing: '准备中', submitted: '已提交',
};

/* 服务端动作：标签与后果说明。resume 会继续提交生成（消耗额度），其余只核对或补下载。 */
const ACTION_LABEL = {
  studio_reconcile: '核对原页（Studio）',
  flow_reconcile: '核对原任务（Flow）',
  job_retry_download: '补下载（Studio）',
  flow_download: '补下载（Flow）',
  resume: '恢复提交',
  resubmit: '检查并重新提交',
  collect_retry:'收录到素材库',
};
const ACTION_CONSEQUENCE = {
  studio_reconcile: '第一步只核对原网页并返回摘要，不生成；人工确认摘要后才按原编号补下载。',
  flow_reconcile: '按原任务编号核对状态并只补下载已有产物，不重新生成。',
  job_retry_download: '只补下载已确认的产物，不重新生成。',
  flow_download: '只补下载已确认的产物，不重新生成。',
  resume: '用原工具、原编号和相同参数继续提交，会继续生成。',
  resubmit: '本次没有提交。确认平台与页面已恢复正常后，按原参数发起新任务，保留本次记录。',
  collect_retry:'复制已确认产物到当前工程素材库，不覆盖文件，不改变分镜。',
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
  initialFocus:true,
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
    res = await workspaceFetch(url, { signal });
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

/* 服务端动作：同源 POST + JSON 请求体；失败非 2xx 取 {error}，成功返回 {message,fingerprint?,summary?}。 */
async function postAction(id, payload) {
  let res;
  try {
    res = await workspaceFetch(`/api/tasks/${encodeURIComponent(id)}/actions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error('无法连接工作台服务，请确认 node tools/workbench.mjs 正在运行。');
  }
  let body = null;
  try { body = await res.json(); } catch { /* 非 JSON 错误体走通用提示 */ }
  if (!res.ok) throw Object.assign(new Error(body?.error || `操作失败（HTTP ${res.status}）`),{code:body?.code});
  return body ?? {};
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
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知大小';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 'B';
  for (const next of units) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${unit}`;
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
let pendingPage = null;
// 首页始终一次拉满上限（limit=2000，小库无副作用）；截断库的筛选/搜索在服务端做。
function serverParams({ offset = 0, limit = 2000 } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (offset > 0) params.set('offset', String(offset));
  if (!state.serverMode) return params;
  if (state.filter !== 'all') params.set('class', state.filter);
  const q = state.q.trim();
  if (q) params.set('q', q);
  return params;
}
const serverQuery = () => serverParams().toString();

async function loadTasks({ silent = false, keepPagination = false } = {}) {
  const before = tasksToken;
  if (keepPagination && pendingPage) {
    const page = pendingPage;
    await page;
    if (before !== tasksToken) return;
  }
  const token = ++tasksToken;
  const query = serverQuery();
  const wantCount = keepPagination ? state.tasks.length : 0;
  if (!silent) {
    state.tasksStatus = 'loading';
    renderList();
  }
  try {
    const data = await fetchJson(`/api/tasks?${query}`);
    if (token !== tasksToken) return;
    let tasks = Array.isArray(data.tasks) ? data.tasks : [];
    let total = data.total ?? tasks.length;
    // 实时刷新保留已翻页内容：按已加载长度续拉剩余页，SSE 合并刷新不把用户拉回第一页
    while (keepPagination && tasks.length > 0 && tasks.length < Math.min(wantCount, total)) {
      const moreQuery = serverParams({ offset: tasks.length, limit: Math.min(2000, wantCount - tasks.length) }).toString();
      const more = await fetchJson(`/api/tasks?${moreQuery}`);
      if (token !== tasksToken) return;
      if (!Array.isArray(more.tasks) || !more.tasks.length) break;
      tasks = tasks.concat(more.tasks);
      total = more.total ?? total;
    }
    state.tasks = tasks;
    state.counts = data.counts ?? {};
    state.classCounts = data.classCounts ?? {};
    state.meta = data.meta ?? null;
    state.total = total;
    state.serverMode = state.serverMode || data.truncated === true;   // 粘滞：库大小只增不减
    state.tasksStatus = 'ready';
    if(state.initialFocus){
      state.initialFocus=false;
      if(!state.q.trim()&&!$('#task-search').value.trim()&&pendingCount()>0)setFilter('todo');
    }
    renderMeta();
    renderRecoveryStrip();
    renderFilterLabels();
    // 首次落地才得知是截断库、且期间用户已改筛选/搜索：立即按当前条件重拉，不落地旧条件的数据
    if (state.serverMode && serverQuery() !== query) {
      loadTasks({ silent: true, keepPagination });   // 实时刷新同样补拉，且保留已翻页内容
      return;
    }
    renderList();
    if (!silent || keepPagination) announce(`已加载 ${state.tasks.length} / ${state.total} 个任务`);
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
async function loadDetail(id, { silent = false } = {}) {
  const token = ++detailToken;
  if (!silent) {
    state.detailStatus = 'loading';
    renderDetail();
  }
  try {
    const data = await fetchJson(`/api/tasks/${encodeURIComponent(id)}`);
    if (token !== detailToken) return;              // 快速切换：旧响应不落地
    state.detail = data.task;
    state.detailMeta = data.meta ?? null;
    state.detailStatus = 'ready';
  } catch (err) {
    if (err.name === 'AbortError' || token !== detailToken) return;
    if (silent && state.detailStatus === 'ready') {
      announce(`详情刷新失败：${err.message}`);      // 静默刷新失败：保留已展示内容，不闪错误页
      return;
    }
    state.detailError = err.message;
    state.detailStatus = 'error';
  }
  renderDetail({ keepMedia: silent });
}

/* ── 元信息条：来源与时效 ─────────────────────────────── */

function renderMeta() {
  const box = $('#meta-text'),status=$('#task-service-state');
  const setStatus=(text,full,compact=text)=>{
    status.hidden=!text;status.textContent=text;status.dataset.compact=compact;
    status.setAttribute('aria-label',full);status.title=full;
  };
  if (state.tasksStatus === 'loading') { box.textContent = '正在读取生成任务…';setStatus('读取中',box.textContent);return; }
  if (state.tasksStatus === 'error') { box.textContent = '无法读取生成任务，可在下方重试。';setStatus('读取失败',box.textContent);return; }
  const meta = state.meta;
  if (!meta) { box.textContent = '—';setStatus('状态未知','MCP 服务状态未知');return; }
  const service = meta.serviceRunning
    ? `MCP 服务运行中${Number.isInteger(meta.servicePid)&&meta.servicePid>0?`（PID ${meta.servicePid}）`:''}，数据可能随时变化`
    : 'MCP 服务未运行，页面为历史快照';
  const wal = meta.walBytes > 0 ? ' · 有未合并写入' : '';
  box.textContent = meta.serviceRunning ? 'MCP 服务运行中' : '历史快照 · MCP 服务未运行';
  setStatus(meta.serviceRunning?'':'历史快照',box.textContent,'离线');
  $('#service-diagnostics').textContent = `来源 ${meta.source} · 数据写入 ${formatTime(meta.dbModified)}${wal} · ${service} · 读取于 ${formatClock(meta.readAt)}`;

}

/* ── 恢复提示条：需要处理的任务一目了然 ────────────────── */

const STRIP_CLASSES = ['review', 'download', 'resubmit','resume'];
function renderRecoveryStrip() {
  const strip = $('#recovery-strip');
  strip.replaceChildren();
  if (state.tasksStatus !== 'ready') { strip.hidden = true; return; }
  const chips = STRIP_CLASSES.filter((cls) => (state.classCounts[cls] ?? 0) > 0).slice(0,3);
  if (!chips.length) { strip.hidden = true; return; }
  strip.hidden = false;
  for (const cls of chips) {
    const chip = el('button', `chip chip--${cls} ui-press`);
    chip.type = 'button';
    chip.setAttribute('aria-pressed', String(state.filter === cls));
    chip.setAttribute('aria-label',`${CLASS_LABEL[cls]} ${state.classCounts[cls]}`);
    chip.title=chip.getAttribute('aria-label');
    chip.append(icon(BADGE_ICON[cls]));
    const label=el('span','chip__label',CLASS_LABEL[cls]);label.dataset.short=CLASS_LABEL[cls];label.dataset.tiny=({review:'核对',download:'补下载',resubmit:'未提交',resume:'恢复'})[cls];label.dataset.narrow=label.dataset.tiny;chip.append(label);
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
    ? `MCP 服务运行中${Number.isInteger(meta.servicePid)&&meta.servicePid>0?`（PID ${meta.servicePid}）`:''}，槽位可能随时变化`
    : 'MCP 服务未运行，以下为历史快照';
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
    if(state.filter==='todo'?!isPendingRecovery(task.recovery):state.filter!=='all'&&task.recovery!==state.filter)return false;
    return true;
  });
}

function buildBadge(item) {
  const badge = el('span', `badge badge--${item.recovery}`);
  const ic = BADGE_ICON[item.recovery];
  if (ic) badge.append(icon(ic, 'icon badge__icon'));
  else badge.append(el('span', 'badge__dot', '·'));
  const label = item.recovery === 'review' && item.downloadRetryable
    ? '已有产物'
    : CLASS_LABEL[item.recovery]??item.recoveryLabel;
  badge.append(el('span', null, label));
  return badge;
}

function renderList() {
  const stage = $('#stage');
  // 刷新会整体重建列表：记住焦点位置，重建后放回同一行/同一按钮，实时刷新不抢走焦点
  const active = stage.contains(document.activeElement) ? document.activeElement : null;
  const anchorRowId = active?.closest?.('.task-row[data-id]')?.dataset.id ?? null;
  const anchorMore = Boolean(active?.classList?.contains('task-more'));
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
    stage.append(buildStateBlock(state.tasksError, '生成任务读取失败', true, () => loadTasks()));
    renderCount(0);
    return;
  }

  const items = visibleTasks();
  renderCount(items.length);
  if (!state.tasks.length) {
    if(state.filter==='todo'&&!state.q.trim()){stage.append(buildStateBlock('没有需要你继续处理的任务。','待办已清空',false,()=>{setFilter('all');scheduleList();},'查看全部任务'));return;}
    stage.append(state.serverMode
      ? buildStateBlock('任务很多，当前视图没有内容；换个筛选或搜索词再试。', '暂无匹配任务', false, null)
      : buildStateBlock('还没有生成任务。提交后可在这里查看进度。', '暂无任务', false, null));
    return;
  }
  if (!items.length) {
    if(state.filter==='todo'&&!state.q.trim()){
      stage.append(buildStateBlock('没有需要你继续处理的任务。','待办已清空',false,()=>{setFilter('all');scheduleList();},'查看全部任务'));return;
    }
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
    more.addEventListener('click', async () => {
      const page = pendingPage = loadMore(more);
      try { await page; }
      finally { if (pendingPage === page) pendingPage = null; }
    });
    wrap.append(more);
    stage.append(wrap);
  }
  if (anchorRowId) stage.querySelector(`.task-row[data-id="${CSS.escape(anchorRowId)}"]`)?.focus();
  else if (anchorMore) stage.querySelector('.task-more')?.focus();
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
  title.append(el('strong', 'task-row__name', task.kindLabel));
  title.append(el('code', 'task-row__id', task.id));
  main.append(title);
  const nextStep = {
    download: '处理下载 ›', review: task.downloadRetryable?'补下载已有产物 ›':'核对生成结果 ›',
    resubmit: '处理未提交任务 ›', resume: '查看恢复条件 ›', history:'查看新任务 ›',
    done:'查看产物 ›',active:'查看进度 ›',
  }[task.recovery];
  if (nextStep) main.append(el('span', 'task-row__error', nextStep));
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
  updateTaskFilterBadge();
  if (state.tasksStatus !== 'ready') { box.textContent = '';box.dataset.compact='';return; }
  // 服务端模式：matched 是本次查询的真实匹配总数；本地模式：已加载即全部
  const matched = state.serverMode ? state.total : state.filter==='todo'?shown:state.tasks.length;
  box.textContent = shown === matched ? `共 ${matched} 个任务` : `显示 ${shown} / ${matched} 个`;
  box.title=box.textContent;box.dataset.compact=shown===matched?`共 ${matched}`:`${shown}/${matched}`;
}

function renderFilterLabels() {
  const segmented = $('#state-filter');
  for (const btn of segmented.querySelectorAll('button[data-class]')) {
    const cls = btn.dataset.class;
    const count = cls==='todo'?pendingCount():cls === 'all' ? state.tasks.length : state.classCounts[cls] ?? 0;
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

function selectTask(id, opener, {withinDetail=false}={}) {
  state.selectedId = id;
  for (const row of document.querySelectorAll('.task-row[data-id]')) {
    const selected = row.dataset.id === id;
    row.classList.toggle('is-selected', selected);
    row.setAttribute('aria-pressed', String(selected));
  }
  loadDetail(id);
  if (!mqDesktop.matches && (!withinDetail || document.body.dataset.detail !== 'open')) openDetail(opener);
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
  head.append(el('span', null, CLASS_LABEL[task.recovery]??task.recoveryLabel));
  banner.append(head);
  const hint={
    resubmit:'本次未提交；恢复平台后可重新发起。',
    review:task.downloadRetryable?'已确认产物，下载尚未完成。':'生成结果尚未确认，请勿重复生成。',
    download:'产物已确认，只需补下载。',
    resume:'任务尚未提交，满足条件后可继续。',
    history:'本次记录已保留，后续进度请查看新任务。',
  }[task.recovery]??task.recoveryHint;
  if(hint)banner.append(el('p','banner__hint',hint));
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

/* ── 服务端动作：逐项确认后执行，在途禁重复，失败不自动重放 ── */

const actionState = {
  busy: null,       // 在途动作名（同时只允许一个）；null = 空闲
  step2: null,      // {id,fingerprint,summary} 待人工确认的 studio_reconcile 第二步
  status: null,     // {tone:'pending'|'ok'|'error', title, detail} 最近一次执行结果，保留给人工看
};

let actionsNoted = false;
function noteActionsAvailable() {
  if (actionsNoted) return;
  actionsNoted = true;
  const note = $('#topbar-note');
  // 手机顶栏放不下长句：额度警示在恢复动作的确认框里逐项说明
  if (note) note.textContent = '本机 · 操作需确认';
}

function actionStatusNode() {
  const status = actionState.status;
  if (!status || status.id !== state.selectedId) return null;
  const box = el('div', `action-status action-status--${status.tone}`);
  box.id = 'action-status';
  box.tabIndex = -1;
  const head = el('p', 'action-status__head');
  head.append(icon(status.tone === 'error' ? 'alert' : status.tone === 'ok' ? 'check' : 'clock'));
  head.append(el('span', null, status.title));
  box.append(head);
  if (status.detail) box.append(el('p', 'action-status__detail', status.detail));
  if(status.replacementId&&state.detail?.replacementId!==status.replacementId)box.append(taskLink(status.replacementId,'查看新任务',true));
  return box;
}

function taskLink(id,label,primary=false){
  const q=new URLSearchParams(location.search);
  q.set('task',id);
  const a=el('a',`btn ui-press${primary?' btn--primary':''}`,label);
  a.href=workspaceUrl('/tasks.html?'+q);
  // A normal click stays in this task-center view. The href is intentionally
  // retained for copying, modified clicks and genuine external deep links.
  a.addEventListener('click',e=>{
    if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    e.preventDefault();
    selectTask(id,null,{withinDetail:true});
  });
  return a;
}

function buildDetailActions(task) {
  const wrap = el('div', 'detail__section task-actions');
  const row = el('div', 'task-actions__row');
  const actions=task.actions??[];
  // The most conservative productive action is primary: an existing
  // verified artifact is preferable to generation or speculative recovery.
  const ordered=[...actions].sort((a,b)=>['collect_retry','job_retry_download','flow_download','studio_reconcile','flow_reconcile','resume','resubmit'].indexOf(a)-['collect_retry','job_retry_download','flow_download','studio_reconcile','flow_reconcile','resume','resubmit'].indexOf(b));
  for (const [i,action] of ordered.entries()) {
    const waitingStep2 = action === 'studio_reconcile' && actionState.step2?.id === task.id;
    const btn = el('button', `btn ui-press${i===0?' btn--primary':''}`, waitingStep2 ? '查看核对摘要…' : ACTION_LABEL[action] ?? action);
    btn.type = 'button';
    btn.dataset.action = action;
    if (actionState.busy || action==='resubmit'&&actionState.status?.id===task.id&&actionState.status?.replacementId) btn.disabled = true;      // 任一操作在途：全部禁用，杜绝重复提交
    btn.addEventListener('click', () => onActionButton(task.id, action));
    row.append(btn);
  }
  if(task.replacementId)row.append(taskLink(task.replacementId,'查看新任务',true));
  if(task.blockingRequestIds?.length){
    for(const id of task.blockingRequestIds)row.append(taskLink(id,'处理阻塞任务：'+id,!row.children.length));
  }
  if(task.externalBlockers)wrap.append(el('p','task-action-note','另有任务占用执行资源，需等待其完成。'));
  const pending=['review','download','resubmit','resume'].includes(task.recovery);
  if(task.sourceLink){
    const a=el('a',`btn ui-press${!row.children.length&&(!pending||task.sourceLink.workflow)?' btn--primary':''}`,task.sourceLink.label);
    a.href=workspaceUrl(task.sourceLink.url);
    row.append(a);
  }
  const status = actionStatusNode();
  if((pending&&!actions.length&&!task.replacementId)||task.unavailable||actionState.status?.id===task.id&&actionState.status?.tone==='error'){
    if(task.unavailable)wrap.append(el('p','task-action-note',task.unavailable));
    else if(!task.sourceLink&&!task.blockingRequestIds?.length)wrap.append(el('p','task-action-note','当前没有安全的线上操作。请确认生成服务状态后刷新。'));
    const primary=!row.querySelector('.btn--primary');
    const refresh=el('button',`btn ui-press${primary?' btn--primary':''}`,'刷新处理条件');
    refresh.type='button';refresh.onclick=()=>loadDetail(task.id,{silent:true});
    if(primary)row.prepend(refresh);else row.append(refresh);
  }
  if(task.recovery==='review'&&!actions.length&&!task.downloadRetryable){
    const copy=el('button','btn ui-press','复制核对信息');copy.type='button';
    copy.onclick=async()=>{
      const prompt=task.args?.prompt??task.args?.text;
      try{await copyText(['任务：'+task.id,'工具：'+task.kindLabel,...(prompt?['原提示词：'+prompt]:[])].join('\n'));copy.textContent='已复制';}
      catch{copy.textContent='复制失败，请长按编号';}
      announce(copy.textContent);
    };
    row.append(copy);
  }
  if(task.previousRequestId)row.append(taskLink(task.previousRequestId,'查看上次记录'));
  if(row.children.length)wrap.prepend(row);
  if (status) wrap.append(status);
  return wrap.children.length?wrap:null;
}

async function onActionButton(id, action) {
  if (actionState.busy) return;
  if (actionDialog.open) return;                          // 确认框已开：忽略重复点击
  // 已有核对摘要：重开确认框继续第二步，不重复发第一步核对
  if (action === 'studio_reconcile' && actionState.step2?.id === id) {
    openReconcileConfirm(id);
    return;
  }
  const ok = await confirmDialog({
    title: `确认「${ACTION_LABEL[action] ?? action}」`,
    text: `对象：${id}。${ACTION_CONSEQUENCE[action] ?? '按服务端定义执行该操作。'}`,
    warning: action === 'resume' || action==='resubmit',
  });
  if (!ok) return;
  performAction(id, action);
}

async function performAction(id, action, fingerprint = null) {
  if (actionState.busy) return;
  actionState.busy = action;
  actionState.status = { id, tone: 'pending', title: `正在执行「${ACTION_LABEL[action] ?? action}」…`, detail: null };
  renderDetail();
  try {
    const res = await postAction(id, { action, confirmed: true, ...(fingerprint ? { fingerprint } : {}) });
    if (action === 'studio_reconcile' && !fingerprint && res.fingerprint) {
      // 第一步只读核对完成：展示摘要等人工确认，指纹随后自动带回，不用手抄
      actionState.busy = null;
      actionState.status = null;
      actionState.step2 = { id, fingerprint: res.fingerprint, summary: res.summary ?? '' };
      renderDetail();
      announce('核对完成，请查看摘要并人工确认');
      if (state.selectedId === id) openReconcileConfirm(id);
      return;
    }
    actionState.busy = null;
    actionState.step2 = null;
    actionState.status = { id, tone: 'ok', title: res.message ?? '操作完成', detail: res.summary ?? null,replacementId:res.replacementId??null };
    renderDetail();
    $('#action-status')?.focus();
    announce(res.message ?? '操作完成');
    if (state.selectedId === id) loadDetail(id, { silent: true });   // 操作改变了状态：静默刷新详情
    loadTasks({ silent: true, keepPagination: true });
    loadSlots({ silent: true });
  } catch (err) {
    actionState.busy = null;
    actionState.step2 = null;                               // 指纹作废：要重试就从第一步重新核对
    const changed = fingerprint && err.code === 'RECONCILE_CHANGED';
    actionState.status = {
      id, tone: 'error',
      title: changed ? '原任务或网页结果已变化，未安排补下载。' : `操作失败：${err.message}`,
      detail: changed ? '请重新核对原页并确认新摘要；不会自动重试。' : '不会自动重试；请核对服务端与原任务状态后，再手动决定是否重试。',
    };
    renderDetail();
    $('#action-status')?.focus();
    announce(`操作失败：${err.message}`);
  }
}

async function openReconcileConfirm(id) {
  const step = actionState.step2;
  if (!step || step.id !== id) return;
  const ok = await confirmDialog({
    title: '核对摘要确认',
    text: '请对照原网页确认以下摘要无误；确认后按原编号只补下载，不会重新生成。',
    summary: step.summary || '（服务端未返回摘要文本）',
    fingerprint: step.fingerprint,
    confirmLabel: '确认无误，补下载',
  });
  if (!ok) return;                                          // 取消：保留摘要可再次查看，不发第二步
  performAction(id, 'studio_reconcile', step.fingerprint);
}

/* ── 操作确认框：普通动作确认后果；studio_reconcile 第二步核对摘要与指纹 ── */

const actionDialog = $('#action-dialog');
let settleDialog = null;
function confirmDialog({ title, text, summary, fingerprint, warning = false, confirmLabel = '确认执行' }) {
  return new Promise((resolve) => {
    $('#action-dialog-title').textContent = title;
    const textNode = $('#action-dialog-text');
    textNode.textContent = text ?? '';
    textNode.hidden = !text;
    const summaryNode = $('#action-dialog-summary');
    summaryNode.textContent = summary ?? '';
    summaryNode.hidden = !summary;
    const fpNode = $('#action-dialog-fingerprint');
    fpNode.replaceChildren();
    fpNode.hidden = !fingerprint;
    if (fingerprint) {
      const code = el('code', null, String(fingerprint).slice(0, 12));
      code.title = String(fingerprint);                     // 完整指纹在提示里，界面只展示前 12 位
      fpNode.append('核对指纹 ', code, '（确认后自动带回服务端，无需手抄）');
    }
    $('#action-dialog-warning').hidden = !warning;
    $('#action-dialog-confirm').textContent = confirmLabel;
    settleDialog = (value) => {
      settleDialog = null;
      actionDialog.close();
      resolve(value);
    };
    $('#action-dialog-cancel').onclick = () => settleDialog?.(false);
    $('#action-dialog-confirm').onclick = () => settleDialog?.(true);
    actionDialog.oncancel = (e) => { e.preventDefault(); settleDialog?.(false); };
    actionDialog.showModal();
    $('#action-dialog-cancel').focus();                     // 默认焦点在安全侧（取消）
  });
}
actionDialog.addEventListener('click', (e) => { if (e.target === actionDialog) settleDialog?.(false); });

/* ── 详情媒体：产物与参考图（服务端 task.media，缺失或空则不渲染） ── */

const MEDIA_ROLE_LABEL = { result: '产物', reference: '参考图' };

// Keep the live media nodes attached during background detail updates. Moving an
// audio/video element to another scroll container would itself stop playback.
const mediaKeys = new WeakMap();
function stopMedia(root) {
  root.querySelectorAll('video, audio').forEach(media => {
    media.pause();
    unwatch(media);
  });
}
function buildDetailMedia(media, previous) {
  const wrap = previous ?? el('div', 'detail__section detail__media');
  const list = previous?.querySelector('.media-list') ?? el('ul', 'media-list');
  if (!previous) wrap.append(el('h3', 'detail__heading', '产物与参考图'), list);
  const old = [...list.children], unused = new Set(old);
  const wanted = media.map(item => {
    const key = JSON.stringify(item);
    const existing = old.find(row => unused.has(row) && mediaKeys.get(row) === key && !row.querySelector('.media-item__error'));
    if (existing) { unused.delete(existing); return existing; }
    const row = buildMediaItem(item);
    mediaKeys.set(row, key);
    return row;
  });
  for (const row of unused) { stopMedia(row); row.remove(); }
  // If one unchanged item was playing, move the surrounding rows rather than
  // the live player even when another media item was added or reordered.
  const anchor = wanted.find(row => row.isConnected && [...row.querySelectorAll('video, audio')].some(media => !media.paused));
  const placeBefore = (rows, end) => {
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (row.parentNode !== list || row.nextSibling !== end) list.insertBefore(row, end);
      end = row;
    }
  };
  if (anchor) {
    const at = wanted.indexOf(anchor);
    placeBefore(wanted.slice(at + 1), null);
    placeBefore(wanted.slice(0, at), anchor);
  } else placeBefore(wanted, null);
  const report = wrap.querySelector('.playback-report');
  if (media.some(item => item.kind === 'video' || item.kind === 'audio')) {
    if (!report) wrap.append(reportControls());
  } else report?.remove();
  return wrap;
}

function buildMediaItem(item) {
  const li = el('li', 'media-item');
  const head = el('p', 'media-item__head');
  const role = el('span', `media-item__role${item.role === 'result' ? ' media-item__role--result' : ''}`,
    MEDIA_ROLE_LABEL[item.role] ?? item.role ?? '媒体');
  const name = el('span', 'media-item__name', item.name ?? item.path ?? '');
  name.title = item.path ?? item.name ?? '';
  head.append(role, name);
  if (Number.isFinite(item.bytes)) head.append(el('span', 'media-item__bytes', formatBytes(item.bytes)));
  li.append(head);
  const body = el('div', 'media-item__body');
  const light = document.querySelector('meta[name="light-preview"]') && ['image','video'].includes(item.kind);
  const source = light ? previewUrl(item.url) : workspaceUrl(item.url);
  if (item.kind === 'image') {
    const zoom = el('button', 'media-item__zoom');
    zoom.type = 'button';
    zoom.setAttribute('aria-label', `放大查看 ${item.name ?? '图片'}`);
    const img = el('img');
    img.src = source;
    img.alt = item.name ?? '';
    img.loading = 'lazy';
    img.decoding = 'async';
    zoom.append(img);
    zoom.addEventListener('click', () => openMediaLightbox(item));
    body.append(zoom);
  } else if (item.kind === 'video') {
    const video = el('video');
    video.src = watch(video, source, 'video', 'task');
    video.controls = true;
    video.preload = 'metadata';
    video.playsInline = true;
    body.append(video);
  } else if (item.kind === 'audio') {
    const audio = el('audio');
    audio.src = watch(audio, workspaceUrl(item.url), 'audio', 'task');
    audio.controls = true;
    body.append(audio);
  } else {
    const link = el('a', 'media-item__file', item.name ?? '打开文件');
    link.href = workspaceUrl(item.url);
    body.append(link);
  }
  watchMediaError(body, item);
  li.append(body);
  if (light) {
    const link = el('a', 'btn compact-action', '查看原画');
    link.href = workspaceUrl(item.url);
    link.target = '_blank';
    link.rel = 'noopener';
    li.append(link);
  }
  return li;
}

/* 媒体无法加载：就地说明，不伪装成正常内容 */
function watchMediaError(body, item) {
  const media = body.querySelector('img, video, audio');
  if (!media) return;
  media.addEventListener('error', () => {
    const box = el('p', 'media-item__error');
    box.append(icon('alert'), el('span', null, '媒体无法预览，文件可能已移动或损坏。'));
    unwatch(media);
    body.replaceChildren(box);
  });
}

const mediaLightbox = $('#media-lightbox');
function openMediaLightbox(item) {
  $('#media-lightbox-title').textContent = item.name ?? '图片';
  const img = $('#media-lightbox-img');
  img.src = workspaceUrl(item.url);
  img.alt = item.name ?? '';
  mediaLightbox.showModal();
}
mediaLightbox.addEventListener('click', (e) => { if (e.target === mediaLightbox) mediaLightbox.close(); });
$('#media-lightbox-close').addEventListener('click', () => mediaLightbox.close());

function renderDetail({ keepMedia = false } = {}) {
  const pane = $('#detail');
  const paneHadFocus = pane.contains(document.activeElement);
  const same = pane.dataset.owner === state.selectedId;
  const diagnosticsOpen = same && pane.querySelector('.job-diagnostics')?.open;
  const errorDetailsOpen = same && pane.querySelector('.task-error-details')?.open;
  const restoreSummary = same && document.activeElement?.matches('.job-diagnostics > summary');
  const restoreErrorSummary = same && document.activeElement?.matches('.task-error-details > summary');
  const previousMedia = keepMedia && same && state.detailStatus === 'ready' && Array.isArray(state.detail?.media) && state.detail.media.length
    ? pane.querySelector('.detail__media') : null;
  const previousBar = previousMedia && pane.querySelector('.detail__bar');
  const mediaAnchor = previousMedia && document.createComment('media');
  pane.dataset.owner = state.selectedId || '';
  if (!previousMedia) {
    stopMedia(pane);
    pane.replaceChildren();
  }

  const bar = el('div', 'detail__bar');
  const close = el('button', 'btn btn--ghost btn--icon ui-press detail__close compact-action');
  close.type = 'button';
  close.setAttribute('aria-label', '关闭详情');
  close.append(icon('back'));
  close.addEventListener('click', () => closeDetail());
  const title = el('p', 'detail__bar-title', state.selectedId ? `详情 · ${state.selectedId}` : '任务详情');
  bar.append(close, title);
  if (previousBar) previousBar.replaceWith(bar);
  else pane.append(bar);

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

    // Mutation buttons are still exclusively driven by server actions.
    // Navigation and refreshing conditions remain useful in read-only states.
    const next=buildDetailActions(task);
    if(next)scroll.append(next);
    if(task.actions?.length)noteActionsAvailable();
    if(task.error && ['review','download','resubmit','resume'].includes(task.recovery)){
      const why=el('details','task-error-details');
      why.open=Boolean(errorDetailsOpen);
      why.append(el('summary',null,'查看具体中断原因'),el('p','kv__pre',task.error));
      scroll.append(why);
    }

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
    const diagnostics = el('details', 'job-diagnostics');
    diagnostics.open = Boolean(diagnosticsOpen);
    diagnostics.append(el('summary', null, '技术详情'), meta);

    if (Array.isArray(task.media) && task.media.length) {
      const section = buildDetailMedia(task.media, previousMedia);
      section.classList.toggle('task-reference-preview',task.recovery!=='done'&&task.media.every(m=>m.role==='reference'));
      scroll.append(mediaAnchor ?? section);
    }
    else if (task.recovery === 'done') scroll.append(el('p', 'detail-media-note', '此任务已完成，没有可直接预览的本机媒体。'));

    if (task.slots?.length) diagnostics.append(buildDetailSlots(task.slots));

    const hasArgs = Object.keys(task.args ?? {}).some(key => key !== 'request_id');
    if (hasArgs) {
      const argsBody = { ...task.args };
      delete argsBody.request_id;                  // 编号已在标题，参数区不重复
      diagnostics.append(buildDetailSection('生成参数', kvNode(argsBody)));
    }
    if (task.plan?.options && Object.keys(task.plan.options).length) {
      diagnostics.append(buildDetailSection('执行选项', kvNode(task.plan.options)));
    }
    if (task.result && Object.keys(task.result).length) {
      diagnostics.append(buildDetailSection('执行结果', kvNode(task.result)));
    }
    if (task.error) diagnostics.append(buildDetailSection('错误信息', el('p', 'kv__pre', task.error)));

    const meta2 = state.detailMeta;
    if (meta2) {
      diagnostics.append(el('p', 'detail__foot', `数据截至 ${formatClock(meta2.readAt)} · 来源 ${meta2.source}`));
    }
    scroll.append(diagnostics);
  }
  if (previousMedia) {
    // Replace the status and controls on either side, never the containing
    // scroll or media section itself. Existing player focus also remains valid.
    while (previousMedia.previousSibling) previousMedia.previousSibling.remove();
    while (previousMedia.nextSibling) previousMedia.nextSibling.remove();
    while (scroll.firstChild !== mediaAnchor) previousMedia.before(scroll.firstChild);
    mediaAnchor.remove();
    previousMedia.after(...scroll.childNodes);
  } else pane.append(scroll);
  // 重建会丢焦点：浮层开着、或焦点本来就在详情里（如操作后被重建），放回关闭按钮
  if (!pane.contains(document.activeElement) && (paneHadFocus || document.body.dataset.detail === 'open')) {
    ((restoreSummary ? pane.querySelector('.job-diagnostics > summary') : restoreErrorSummary ? pane.querySelector('.task-error-details > summary') : null) ?? $('.detail__close'))?.focus();
  }
}

/* ── 详情浮层（窄屏 / 中屏） ───────────────────────────── */

let detailOpener = null;
let detailListOrigin=null;
let cancelPendingDetailClose = null;   // 未决关闭回调的清理句柄（animationend + 兜底 timer）
function syncDetailIsolation() {
  const modal = !mqDesktop.matches && document.body.dataset.detail !== 'closed';
  for (const node of [$('.topbar'), $('.board')]) node.inert = modal;
  const pane = $('#detail');
  if (modal) { pane.setAttribute('role','dialog'); pane.setAttribute('aria-modal','true'); }
  else { pane.removeAttribute('role'); pane.removeAttribute('aria-modal'); }
}
$('#detail').addEventListener('keydown', e=>{
  if (e.key !== 'Tab' || mqDesktop.matches || document.body.dataset.detail !== 'open') return;
  const controls=[...$('#detail').querySelectorAll('button:not(:disabled), a[href], audio[controls], video[controls], summary, [tabindex="0"]')]
    .filter(n=>n.getClientRects().length && getComputedStyle(n).visibility==='visible' && !n.closest('[hidden]'));
  const end=e.shiftKey?controls[0]:controls.at(-1);
  if(document.activeElement===end){e.preventDefault();(e.shiftKey?controls.at(-1):controls[0])?.focus();}
});
function openDetail(opener) {
  cancelPendingDetailClose?.();        // 关闭动画期间重开：撤销旧回调，防止把新详情关掉
  cancelPendingDetailClose = null;
  detailOpener = opener ?? null;
  const stage=$('#stage'), rows=[...stage.querySelectorAll('.task-row[data-id]')];
  detailListOrigin={id:opener?.dataset?.id??null,index:Math.max(0,rows.indexOf(opener)),scrollTop:stage.scrollTop};
  document.body.dataset.detail = 'open';
  syncDetailIsolation();
  $('#scrim').hidden = false;
  $('.detail__close')?.focus();
}
function closeDetail({ immediate = false, skipFocus = false, pauseMedia = true } = {}) {
  if (document.body.dataset.detail !== 'open') return;
  if (pauseMedia) $('#detail').querySelectorAll('video, audio').forEach(media => media.pause());
  const finish = () => {
    document.body.dataset.detail = 'closed';
    syncDetailIsolation();
    $('#scrim').hidden = true;
    // The list may have refreshed while a replacement completed. Return to
    // the original filter/search/viewport, not a new one-item ID search.
    if(detailListOrigin){
      const stage=$('#stage'),rows=[...stage.querySelectorAll('.task-row[data-id]')];
      const origin=detailListOrigin;
      if(!skipFocus){
        const row=(detailOpener?.isConnected?detailOpener:rows.find(r=>r.dataset.id===origin.id))
          ??rows[Math.min(origin.index,rows.length-1)];
        (row??$('#task-view-toggle')).focus({preventScroll:true});
        stage.scrollTop=origin.scrollTop;
      }
    }
    detailOpener = null;detailListOrigin=null;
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
  state.initialFocus=false;
  state.filter = cls;
  const scope=$('#task-view-toggle');
  scope.textContent=cls==='todo'?'待处理':cls==='all'?'全部':'筛选中';
  scope.dataset.compact=cls==='todo'?'待办':cls==='all'?'全部':'筛选';
  scope.setAttribute('aria-label',cls==='all'?'查看待处理任务':'查看全部任务');
  scope.title=scope.getAttribute('aria-label');
  updateTaskFilterBadge();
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
  // 原生 dialog（确认框/放大图）先吃 Esc：只关自己，不连带关掉详情浮层
  if (actionDialog.open || mediaLightbox.open || $('#task-filter-dialog').open || $('#task-more-dialog').open) return;
  closeDetail();
});

function handleBreakpointChange() {
  if (mqDesktop.matches) closeDetail({ immediate: true, pauseMedia: false });
  syncDetailIsolation();
  placeSegmentedIndicator(false);
}
mqDesktop.addEventListener('change', handleBreakpointChange);
window.addEventListener('resize', () => placeSegmentedIndicator(false));

/* ── 实时失效通知：GET /api/events（SSE）────────────────
   默认 message 事件只当“数据已变化”的失效信号：去抖合并后静默刷新（保留筛选、分页、焦点）；
   断线时浏览器自动重连，重连成功立即补查一次；服务不支持（如旧只读服务）则降级为手动刷新。 */

let sse = null;
let sseStatus = 'off';            // off 未启用 | up 已连接 | down 断线重连中 | unsupported 服务不支持
let invalidateTimer = 0;

function renderSseStatus() {
  const chip = $('#sse-status');
  chip.replaceChildren();
  chip.hidden = sseStatus === 'up' || sseStatus === 'off';
  chip.dataset.status=sseStatus;
  if (sseStatus === 'down') {
    chip.className = 'sse-chip sse-chip--down';
    chip.append(icon('clock'), el('span', null, '实时连接断开，重连中'));
  } else if (sseStatus === 'unsupported') {
    chip.className = 'sse-chip';
    chip.append(el('span', null, '实时通知不可用，可手动刷新'));
  }
  chip.title=chip.textContent;
}

function refreshAfterInvalidate() {
  clearTimeout(invalidateTimer);
  invalidateTimer = setTimeout(() => {
    const jobs = [loadTasks({ silent: true, keepPagination: true }), loadSlots({ silent: true })];
    if (state.selectedId) jobs.push(loadDetail(state.selectedId, { silent: true }));
    Promise.all(jobs).catch(err => console.error('实时刷新失败', err.message));    // 各加载函数已自行处理错误并提示
  }, 300);
}

function connectEvents() {
  if (typeof EventSource === 'undefined') { sseStatus = 'unsupported'; renderSseStatus(); return; }
  sse = new EventSource(workspaceUrl('/api/events'));
  sse.onopen = () => {
    const reconnected = sseStatus === 'down';
    sseStatus = 'up';
    renderSseStatus();
    if (reconnected) {                    // 重连补查：断线期间错过的变更不丢
      refreshAfterInvalidate();
      announce('实时连接已恢复，已补查最新状态');
    }
  };
  sse.onmessage = () => refreshAfterInvalidate();
  sse.onerror = () => {
    if (sse.readyState === EventSource.CLOSED) {
      sseStatus = 'unsupported';          // 服务没有 /api/events：不重连，保留手动刷新
      renderSseStatus();
      sse.close();
      sse = null;
    } else {
      sseStatus = 'down';                 // 连接中断，浏览器自动重连
      renderSseStatus();
    }
  };
}

const taskMobile=matchMedia('(max-width: 767px), (pointer: coarse) and (max-width: 1024px)');
const taskFilterDialog=$('#task-filter-dialog'),taskMoreDialog=$('#task-more-dialog');
const taskHome=new Map();
const taskMoves=[
  [$('.topbar__actions'),'.topbar'],[$('#topbar-note'),'#task-more-content'],
  [$('#task-origin'),'#task-more-content'],[$('.task-meta-group'),'#task-more-content'],[$('#slots-panel'),'#task-more-content'],
  [$('#recovery-strip'),'.task-context'],[$('#sse-status'),'.task-context'],[$('#task-count'),'.task-context'],
  [$('#toolbar'),'#task-filter-content'],
];
for(const [node] of taskMoves){
  const marker=document.createComment('desktop-position');node.before(marker);taskHome.set(node,marker);
}
function syncNativeTaskShell(){
  const active=taskMobile.matches;
  if(document.body.dataset.nativeTasks===String(active))return;
  if(!active){if(taskFilterDialog.open)taskFilterDialog.close();if(taskMoreDialog.open)taskMoreDialog.close();}
  document.body.dataset.nativeTasks=String(active);
  for(const [node,target] of taskMoves){
    if(active)$(target).append(node);else taskHome.get(node).after(node);
  }
  if(active)$('header.topbar').prepend($('.topbar__actions'));
  $('#task-filter-toggle').hidden=$('#task-more-toggle').hidden=!active;
  placeSegmentedIndicator(false);
}
function updateTaskFilterBadge(){
  const button=$('#task-filter-toggle');
  const count=Number(!!state.q.trim())+Number(state.filter!=='all');
  button.dataset.filterCount=String(count);
  const badge=button.querySelector('.native-filter-badge');badge.hidden=count===0;badge.textContent=String(count);
  button.title=count?`任务筛选（${count}项已启用）`:'任务筛选';
  $('#task-filter-clear').disabled=count===0;
}
$('#task-view-toggle').onclick=()=>{setFilter(state.filter==='all'?'todo':'all');scheduleList();};
$('#task-filter-toggle').onclick=()=>{taskFilterDialog.showModal();placeSegmentedIndicator(false);$('#task-search').focus({preventScroll:true});};
function flushTaskSearch(){
  clearTimeout(searchTimer);
  if(state.q!==$('#task-search').value){state.q=$('#task-search').value;updateTaskFilterBadge();scheduleList();}
}
$('#task-filter-done').onclick=()=>{flushTaskSearch();taskFilterDialog.close();};
$('#task-filter-clear').onclick=()=>{clearTimeout(searchTimer);clearFilters();updateTaskFilterBadge();};
taskFilterDialog.addEventListener('close',flushTaskSearch);
$('#task-more-toggle').onclick=$('#task-service-state').onclick=()=>taskMoreDialog.showModal();
$('#task-more-close').onclick=()=>taskMoreDialog.close();
taskMobile.addEventListener('change',syncNativeTaskShell);
syncNativeTaskShell();

/* ── 启动 ─────────────────────────────────────────────── */

// 素材反查跳转：/tasks.html?task=<编号> → 用编号做搜索词定位任务并打开详情
const fromProject = new URLSearchParams(location.search).get('project');
if (fromProject) {
  const back = $('#return-to-project');
  back.href = workspaceUrl(`/?project=${encodeURIComponent(fromProject)}`);
  back.querySelector('span').textContent = '返回项目';
  back.setAttribute('aria-label','返回项目');
  const originLabel=$('#task-origin');originLabel.textContent=`来自 ${fromProject}`;originLabel.title=originLabel.textContent;
}
const wantedTask = (() => {
  const raw = new URLSearchParams(location.search).get('task');
  return raw && /^[A-Za-z0-9_-]{1,200}$/.test(raw) ? raw : null;
})();
if (wantedTask) {
  state.initialFocus=false;
  state.q = wantedTask;
  $('#task-search').value = wantedTask;
}

renderList();
renderDetail();
placeSegmentedIndicator(false);
const firstLoad = loadTasks();
loadSlots({ silent: true });
connectEvents();
if (wantedTask) {
  firstLoad.then(() => {
    const row = document.querySelector(`.task-row[data-id="${CSS.escape(wantedTask)}"]`);
    if (row) { selectTask(wantedTask, row); return; }
    // 列表里没有（不存在或被截断排除）：直接按编号拉详情，结果如实呈现
    state.selectedId = wantedTask;
    loadDetail(wantedTask);
    if (!mqDesktop.matches) openDetail(null);
  });
}
