import {watch, unwatch, mediaUrl, reportControls, indexUrl, releaseObservedMedia as releaseMedia} from './playback-diagnostics.mjs';
import {workspaceUrl,workspaceFetch,workspaceId,previewUrl,thumbUrl} from './browser.mjs';
/* 制作工作台 · 浏览页
   数据契约见 docs/实施/制作工作台.md：GET /api/projects、GET /api/projects/:id/assets。
   核心约束：切换项目不显示旧请求的结果（序号守卫 + abort）；
   空态、目录离线、筛选无结果、媒体无法解码各自有说明和恢复操作；
   键盘可完成选择、播放（原生控件）和返回。 */

'use strict';

const lightPreview = !!document.querySelector('meta[name="light-preview"]');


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

const KIND_LABEL = { image: '图片', video: '视频', audio: '音频' };
const KIND_ICON = { image: 'image', video: 'video', audio: 'audio' };
const SOURCE_VERSION = 'source';
const SOURCE_LABEL = '原始素材';

const state = {
  projects: [],
  writable:false,
  projectId: null,
  assets: [],
  assetsStatus: 'idle',      // idle | loading | ready | error
  assetsError: '',
  mediaView: 'library',
  q: '',
  kind: 'all',
  version: 'all',
  selectedId: null,
  readiness: null, // verified facts for the selected project
};

const mqDesktop = matchMedia('(min-width: 1120px)');
const mqNarrow = matchMedia('(max-width: 767px), (pointer: coarse) and (max-width: 1024px)');

/* ── 工具 ─────────────────────────────────────────────── */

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

/* path 前缀 制作/renders/ 或 发布/ 识别输出；其余为原始素材 */
function versionOf(path) {
  const parts = String(path).split('/');
  if (parts[0] === '制作' && parts[1] === 'renders') return parts[2] || 'renders';
  if (parts[0] === '发布') return parts.length > 2 ? parts[1] : '发布';
  return SOURCE_VERSION;
}
const versionLabel = (version) => (version === SOURCE_VERSION ? SOURCE_LABEL : version);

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

const announce = (text) => { $('#live').textContent = text; };

/* ── 交互套件：按压反馈（interaction-kit.js 移植） ───────── */

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const MIN_PRESS_MS = 90;

function pressScale(el) {
  if (el.classList.contains('ui-press--surface')) return '0.985';
  const r = el.getBoundingClientRect();
  const s = Math.min(Math.max(1 - 8 / (r.width + r.height), 0.9), 0.985);
  return s.toFixed(4);
}
function pressOn(el, x, y) {
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') return;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--ui-press-scale', pressScale(el));
  if (x != null) {
    el.style.setProperty('--ui-px', `${((x - r.left) / r.width * 100).toFixed(1)}%`);
    el.style.setProperty('--ui-py', `${((y - r.top) / r.height * 100).toFixed(1)}%`);
  } else {
    el.style.setProperty('--ui-px', '50%');
    el.style.setProperty('--ui-py', '50%');
  }
  el._pressAt = performance.now();
  clearTimeout(el._pressTimer);
  el.setAttribute('data-pressed', '');
}
function pressOff(el) {
  if (!el || !el.hasAttribute('data-pressed')) return;
  const wait = Math.max(0, MIN_PRESS_MS - (performance.now() - (el._pressAt || 0)));
  clearTimeout(el._pressTimer);
  el._pressTimer = setTimeout(() => el.removeAttribute('data-pressed'), wait);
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

/* ── 期数列表 ─────────────────────────────────────────── */

function renderProjects() {
  const list = $('#project-list');
  const stateBox = $('#projects-state');
  stateBox.hidden = true;
  stateBox.replaceChildren();
  list.replaceChildren();
  for (const project of state.projects) {
    const item = el('li');
    const btn = el('button', 'project-item ui-press', project.name);
    btn.type = 'button';
    btn.dataset.id = project.id;
    const episode = /^第(\d+)期[-－](.+)$/.exec(project.name);
    if (episode) {
      btn.replaceChildren(el('span', 'visually-hidden', project.name),
        el('span', 'project-number', episode[1]), el('span', 'project-name', episode[2]));
      btn.setAttribute('aria-label', project.name);
    }
    btn.setAttribute('aria-current', String(project.id === state.projectId));
    btn.addEventListener('click', () => selectProject(project.id));
    item.append(btn);
    list.append(item);
  }
}

function renderProjectsSkeleton() {
  const list = $('#project-list');
  list.replaceChildren();
  for (let i = 0; i < 4; i += 1) list.append(el('li', 'skeleton-row'));
}

function renderProjectsError(message) {
  const box = $('#projects-state');
  box.replaceChildren(
    buildStateBlock(message, '期数列表加载失败', true, () => loadProjects()),
  );
  box.hidden = false;
}

// Do not advertise authoring until the workbench confirms its write switch.
function setProjectWriteState(writable, note) {
  state.writable = writable;
  const label=$('#project-write-note');
  label.textContent=note;label.dataset.writable=String(writable);
  const badge=$('#mobile-project-mode');badge.hidden=writable;badge.title=note;
  badge.textContent=note.includes('未确认')?'权限待确认':note.includes('正在读取')?'读取中':'只读';
  $('#create-project').hidden = !writable;
  $('#import-assets').hidden = !writable || !state.projectId;
}
let projectsToken = 0;
let projectsAbort = null;
async function loadProjects() {
  const token = ++projectsToken;
  projectsAbort?.abort();
  projectsAbort = new AbortController();
  renderProjectsSkeleton();
  setProjectWriteState(false, '本机 · 正在读取');
  try {
    const data = await fetchJson('/api/projects', projectsAbort.signal);
    if (token !== projectsToken) return;
    state.projects = Array.isArray(data.projects) ? data.projects : [];
    const writable = data.writable === true;
    setProjectWriteState(writable, writable ? '本机 · 可制作' : '本机 · 只读');
    if (!state.projects.length) {
      renderProjects();
      const box = $('#projects-state');
      box.replaceChildren(buildStateBlock(state.writable?'点击「新建项目」开始制作。':'在当前工作区目录放入「第01期-项目名」文件夹，再重新读取。', '没有找到期数', false, null));
      box.hidden = false;
      const stage = $('#stage');
      stage.replaceChildren(buildStateBlock(state.writable?'点击「新建项目」开始制作。':'在当前工作区目录放入「第01期-项目名」文件夹，再重新读取。', '没有找到期数', false, () => loadProjects(), '重新读取'));
      renderCount(0);
      return;
    }
    renderProjects();
    if (!state.projectId) {
      // 从分镜页返回时带 ?project=期数目录名：恢复选中该期；不带或不在列表时选最新一期
      const wanted = new URLSearchParams(location.search).get('project');
      const target = state.projects.some((p) => p.id === wanted) ? wanted : state.projects[0].id;
      selectProject(target, { initial: true, deepLink: wanted === target });
    }
  } catch (err) {
    if (err.name === 'AbortError' || token !== projectsToken) return;
    setProjectWriteState(false, '本机 · 权限未确认');
    renderProjects();
    renderProjectsError(err.message);
    announce(`期数列表加载失败：${err.message}`);
  }
}

/* ── 素材与筛选 ───────────────────────────────────────── */

function visibleAssets() {
  const q = state.q.trim().toLowerCase();
  return state.assets.filter((asset) => {
    if (state.mediaView === 'outputs' && !isOutput(asset)) return false;
    if (q && !asset.name.toLowerCase().includes(q)) return false;
    if (state.kind !== 'all' && asset.kind !== state.kind) return false;
    if (state.version !== 'all' && versionOf(asset.path) !== state.version) return false;
    return true;
  });
}

function renderVersionOptions() {
  const select = $('#version');
  const versions = [];
  for (const asset of state.assets) {
    if (state.mediaView === 'outputs' && !isOutput(asset)) continue;
    const version = versionOf(asset.path);
    if (!versions.includes(version)) versions.push(version);
  }
  select.replaceChildren();
  select.append(buildOption('all', '全部'));
  for (const version of versions) select.append(buildOption(version, versionLabel(version)));
  if (!versions.includes(state.version)) state.version = 'all';
  select.value = state.version;
}
function buildOption(value, label) {
  const option = el('option', null, label);
  option.value = value;
  return option;
}

function renderCount(shown) {
  const total = state.mediaView === 'outputs' ? state.assets.filter(isOutput).length : state.assets.length;
  $('#asset-count').textContent = state.assetsStatus === 'ready'
    ? (shown === total ? `${total} 个素材` : `显示 ${shown} / ${total} 个`)
    : '';
  updateAssetFilterBadge();
}

function renderGrid() {
  const stage = $('#stage');
  stage.replaceChildren();
  if (state.assetsStatus === 'loading') { stage.append(buildSkeleton()); renderCount(); return; }
  if (state.assetsStatus === 'error') {
    stage.append(buildStateBlock(state.assetsError, '素材目录读取失败', true, () => loadAssets(state.projectId)));
    renderCount(0);
    return;
  }
  if (state.assetsStatus === 'idle') return;

  const items = visibleAssets();
  // The active inspector must always refer to a visible card.
  if (state.selectedId && !items.some(a => a.id === state.selectedId)) {
    state.selectedId = null;
    closePreview({ immediate: true, skipFocus: true });
    renderPreview();
    announce('原素材不在当前筛选结果中，已关闭预览。');
  }
  renderCount(items.length);
  const recommended=projectNextCard();
  if(recommended)stage.append(recommended);
  if (state.mediaView === 'outputs' && !state.assets.some(isOutput)) {
    stage.append(buildStateBlock('导出完成的视频将在这里展示。', '尚无成片', false, () => setMediaView('library'), '查看素材'));
    return;
  }
  if (!state.assets.length) {
    const block=buildStateBlock(state.writable?'导入图片、视频或音频，或先从脚本开始。':'将图片、视频或音频放入这一期的项目目录，然后重新读取。', '暂无素材', false, () => loadAssets(state.projectId), '重新读取');
    if(state.writable){
      const importButton=el('button','btn ui-press empty-project-cta','从文件导入');
      importButton.type='button'; importButton.dataset.glyph='upload';
      importButton.onclick=()=>$('#import-assets').click();
      const next=el('a','btn btn--primary empty-project-cta','写分镜');
      next.href=$('#storyboard-link').href+'#plan';
      if(!recommended)block.insertBefore(next,block.querySelector('button'));
      block.insertBefore(importButton,block.querySelector('button:not(.empty-project-cta)'));
    }
    stage.append(block);
    return;
  }
  if (!items.length) {
    stage.append(buildStateBlock('换个搜索词，或清除类型、版本筛选。', '没有符合筛选的素材', false, () => clearFilters(), '清除筛选'));
    return;
  }

  const grid = el('ul', 'grid');
  grid.setAttribute('aria-label', '素材列表');
  for (const asset of items) grid.append(buildCard(asset));
  stage.append(grid);
  syncRovingTabindex(grid);
}

function buildSkeleton() {
  const grid = el('ul', 'grid');
  grid.dataset.skeleton = 'true';
  grid.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 12; i += 1) {
    const li = el('li', 'card');
    li.append(el('div', 'skeleton-thumb'), el('div', 'skeleton-line'), el('div', 'skeleton-line'));
    grid.append(li);
  }
  return grid;
}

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

function buildCard(asset) {
  const li = el('li');
  const card = el('button', 'card ui-press ui-press--surface');
  card.type = 'button';
  card.dataset.id = asset.id;
  card.setAttribute('aria-pressed', String(asset.id === state.selectedId));
  card.classList.toggle('is-selected', asset.id === state.selectedId);
  card.addEventListener('click', () => selectAsset(asset.id, card));

  const thumb = el('div', 'card__thumb');
  if (asset.kind === 'image' || asset.kind === 'video') {
    const img = el('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.addEventListener('load', () => img.classList.add('is-loaded'));
    img.addEventListener('error', () => {
      if (asset.kind === 'image' && !img.dataset.fallback) {
        img.dataset.fallback = '1';
        img.src = workspaceUrl(asset.url);
        return;
      }
      img.replaceWith(buildThumbFallback(asset.kind, '无法预览'));
    });
    img.src = thumbUrl(asset.url);
    if (img.complete && img.naturalWidth > 0) img.classList.add('is-loaded');
    thumb.append(img);
    if (Number.isFinite(asset.duration)) addDuration(thumb, asset.duration);
  } else {
    thumb.append(buildThumbFallback('audio', null));
    if (Number.isFinite(asset.duration)) addDuration(thumb, asset.duration);
  }
  thumb.append(buildKindChip(asset.kind), buildCheckMark());
  card.append(thumb);

  const meta = el('div', 'card__meta');
  meta.append(el('p', 'card__name', asset.name));
  const sub = el('p', 'card__sub');
  const ver = el('span', 'card__ver', versionLabel(versionOf(asset.path)));
  ver.title = versionLabel(versionOf(asset.path));
  sub.append(ver, el('span', 'card__size', formatBytes(asset.bytes)));
  meta.append(sub);
  card.append(meta);
  li.append(card);
  return li;
}
function addDuration(thumb, seconds) {
  if (thumb.querySelector('.card__duration')) return;
  const whole = Math.floor(seconds);
  const stamp = el('span', 'card__duration', `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`);
  stamp.setAttribute('aria-label', `时长 ${seconds.toFixed(1)} 秒`);
  thumb.append(stamp);
}
function buildThumbFallback(kind, text) {
  const box = el('div', 'card__thumb-fallback');
  box.append(icon(kind));
  if (text) box.append(el('span', 'visually-hidden', text));
  return box;
}
function buildKindChip(kind) {
  const chip = el('span', 'card__kind card__kind--' + kind);
  chip.append(icon(KIND_ICON[kind]), el('span', null, KIND_LABEL[kind] ?? kind));
  return chip;
}
function buildCheckMark() {
  const mark = el('span', 'card__check');
  mark.append(icon('check'));
  return mark;
}

function clearFilters() {
  state.q = '';
  $('#search').value = '';
  setKind('all');
  state.version = 'all';
  $('#version').value = 'all';
  renderGrid();
}

/* ── 素材加载（序号守卫：旧响应一律丢弃） ───────────────── */

let assetsToken = 0;
let assetsAbort = null;
async function loadAssets(projectId, restored = null) {
  const token = ++assetsToken;
  assetsAbort?.abort();
  assetsAbort = new AbortController();
  state.readiness = null;
  state.assets = [];                    // 换期即清：数量与版本下拉不留上一期的残留
  state.assetsStatus = 'loading';
  updateOverview();
  state.selectedId = null;
  if (restored) {
    state.q = $('#search').value = typeof restored.q === 'string' ? restored.q : '';
    setKind(['all','image','video','audio'].includes(restored.kind) ? restored.kind : 'all');
  }
  renderVersionOptions();
  renderGrid();
  renderPreview();
  try {
    const data = await fetchJson(indexUrl(`/api/projects/${encodeURIComponent(projectId)}/assets`), assetsAbort.signal);
    if (token !== assetsToken) return;              // 快速切换：旧响应不落地
    state.assets = Array.isArray(data.assets) ? data.assets : [];
    state.assetsStatus = 'ready';
    updateOverview();
    if (restored) {
      state.version = typeof restored.version === 'string' ? restored.version : 'all';
      state.selectedId = state.assets.some(a=>a.id===restored.selectedId) ? restored.selectedId : null;
    }
    renderVersionOptions();
    renderGrid();
    renderPreview();
    if (restored) $('#stage').scrollTop = Number(restored.scrollTop) || 0;
    announce(`${state.assets.length} 个素材已加载`);
    // Progress can involve hashes and provider reads. It must not block the asset
    // list or restore focus after a different project has been opened.
    void fetchJson(`/api/projects/${encodeURIComponent(projectId)}/readiness`,assetsAbort.signal).then(data=>{
      if(token!==assetsToken||projectId!==state.projectId||!Array.isArray(data?.shots))return;
      state.readiness=data;
      const stage=$('#stage');stage.querySelector('.project-next-card')?.remove();
      const card=projectNextCard();if(card){stage.querySelector('a.empty-project-cta')?.remove();stage.prepend(card);}
    }).catch(()=>{}); // no claim about progress if it cannot be verified
  } catch (err) {
    if (err.name === 'AbortError' || token !== assetsToken) return;
    state.assetsStatus = 'error';
    updateOverview();
    state.assetsError = err.message;
    renderGrid();
    announce(`素材加载失败：${err.message}`);
  }
}

function contextKey(id) { return 'workbench:assets:' + (workspaceId ? workspaceId+':' : '') + id; }
function saveLibraryContext() {
  if (!state.projectId || (mqNarrow.matches && body.dataset.view !== 'assets') || state.assetsStatus !== 'ready') return;
  try {
    sessionStorage.setItem(contextKey(state.projectId), JSON.stringify({
      q: $('#search').value, kind: state.kind, version: state.version, mediaView: state.mediaView,
      selectedId: state.selectedId, scrollTop: $('#stage').scrollTop,
    }));
  } catch { /* storage unavailable: navigation still works */ }
}
function readLibraryContext(id) {
  try { return JSON.parse(sessionStorage.getItem(contextKey(id))) || {}; }
  catch { return {}; }
}
window.addEventListener('pagehide', saveLibraryContext);

function selectProject(id, { initial = false, deepLink = false } = {}) {
  if (state.projectId === id) {
    if (!mqNarrow.matches) return;
    body.dataset.view = 'assets';
    const url = new URL(location.href);
    url.searchParams.set('project', id);
    if (state.mediaView === 'outputs') url.searchParams.set('view','outputs');
    history.replaceState(null, '', url);
    updateStoryboardLink();
    placeSegmentedIndicator(false);
    return;
  }
  const project = state.projects.find((p) => p.id === id);
  if (!project) return;
  saveLibraryContext();
  state.projectId = id;
  if (workspaceId) try { sessionStorage.setItem('workbench:last-project:'+workspaceId,id); } catch {}
  $('#import-assets').hidden = !state.writable;
  $('#import-status').hidden = true;
  $('#import-status').textContent = '';
  clearTimeout(searchTimer);
  state.q = $('#search').value = '';
  setKind('all');
  state.version = 'all';
  const url = new URL(location.href);
  let restored = readLibraryContext(id);
  if (!initial || deepLink || !mqNarrow.matches) url.searchParams.set('project', id);
  else url.searchParams.delete('project');
  state.mediaView = ((initial && url.searchParams.get('view') === 'outputs') || restored.mediaView === 'outputs') ? 'outputs' : 'library';
  if (restored.mediaView !== state.mediaView) restored = {};
  if (state.mediaView === 'library') url.searchParams.delete('view');
  else if (url.searchParams.has('project')) url.searchParams.set('view','outputs');
  history.replaceState(null, '', url);
  syncMediaTabs();
  renderProjects();
  $('#current-project').textContent = project.name;
  closePreview({ immediate: true, skipFocus: true });
  if (mqNarrow.matches && (!initial || deepLink)) {
    body.dataset.view = 'assets';
    placeSegmentedIndicator(false);
  }
  updateStoryboardLink();
  loadAssets(id, Object.keys(restored).length ? restored : null);
}

/* 分镜入口：选中当期才出现，链接携带项目编号（中文按 URL 规则编码），返回时经 ?project= 还原选中 */
function updateStoryboardLink() {
  const link = $('#storyboard-link');
  if (!link) return;
  const ai = document.documentElement.hasAttribute('data-cloudcli') && document.querySelector('#project-ai-link, #live-ai-link');
  if (ai) {
    ai.id = 'live-ai-link';
    ai.hidden = !state.projectId;
    ai.href = workspaceUrl(`/storyboard.html?project=${encodeURIComponent(state.projectId)}#suggestions`);
  }
  const demo = $('#project-ai-link');
  if (demo) demo.href = workspaceUrl(state.projectId && (!mqNarrow.matches || body.dataset.view === 'assets') ? '/ai.html?project='+encodeURIComponent(state.projectId) : '/ai.html');
  if (!state.projectId) { link.hidden = true; return; }
  link.hidden = false;
  const q = `?project=${encodeURIComponent(state.projectId)}`;
  link.href = workspaceUrl(`/storyboard.html${q}`);
  $('#project-edit').href = workspaceUrl(`/storyboard.html${q}#timeline`);
  $('#project-tasks').href = workspaceUrl(!mqNarrow.matches || body.dataset.view === 'assets' ? `/tasks.html${q}` : '/tasks.html');
}

function isOutput(asset) {
  return asset.kind === 'video' && (asset.path.startsWith('制作/renders/') || asset.path.startsWith('发布/'));
}

function syncMediaTabs() {
  $('#import-status').hidden = state.mediaView !== 'library' || !$('#import-status').textContent;
  $('#asset-tabs').hidden = false;
  $('#kind-filter').hidden = state.mediaView === 'outputs';
  syncMobileKindBar();
  for (const button of $('#asset-tabs').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(state.mediaView === button.dataset.view));
  }
}

function setMediaView(view) {
  if (state.mediaView === view) return;
  state.mediaView = view;
  const url = new URL(location.href);
  if (view === 'outputs') url.searchParams.set('view', 'outputs');
  else url.searchParams.delete('view');
  history.replaceState(null, '', url);
  syncMediaTabs();
  clearTimeout(searchTimer);
  renderVersionOptions();
  clearFilters();
}
$('#asset-tabs').addEventListener('click', e => {
  const button = e.target.closest('button[data-view]');
  if (button) setMediaView(button.dataset.view);
});

// One actual next action per project, inside scrolling content rather than
// another fixed toolbar. The existing navigation remains available at all times.
function projectNextCard(){
  const model=state.readiness;
  if(!model||!state.projectId||!state.writable||!model.writable)return null;
  const shots=model.shots,adopted=shots.filter(s=>s.adopted).length;
  const url=(shot,hash='')=>workspaceUrl('/storyboard.html?project='+encodeURIComponent(state.projectId)+(shot?'&shot='+encodeURIComponent(shot.shotId):'')+hash);
  let title,detail='',label,href,onClick,kind='film';
  const set=(t,d,l,h,k='film')=>{title=t;detail=d;label=l;href=h;kind=k;};
  if(model.conflict)set('草稿来源有变化','先核实当前草稿','核对草稿',url(),'alert');
  else if(!shots.length){
    // The empty-library panel already offers the same entry.
    if(!state.assets.length&&state.mediaView==='library')return null;
    set('尚未编排镜头','从剧本或已有素材开始','写分镜',url(null,'#plan'),'plus');
  }else{
    const priority=['reconcile','unknown','prepare','generate','review','pending'];
    const next=priority.map(state=>shots.find(shot=>shot.state===state)).find(Boolean);
    const progress=adopted+'/'+shots.length+' 镜画面就绪';
    if(next){
      const n=shots.indexOf(next)+1,where='镜头 '+n+' · '+progress;
      switch(next.state){
        case 'reconcile':set('有原任务待核对',where,'核对任务',url(next,'#generation'),'alert');break;
        case 'unknown':set('分镜需要核实',where,'核对镜头',url(next),'alert');break;
        case 'prepare':
          if(next.canBind)set('还有画面未准备',where,'补画面',url(next,'#prepare'),'image');
          else set('镜头画面待核对',where,'查看镜头',url(next),'alert');
          break;
        case 'generate':set('可以准备候选视频',where,'生成候选',url(next,'#generation'),'spark');break;
        case 'review':set('候选等待处理',where,'审看候选',url(next,'#review'),'film');break;
        case 'pending':set('生成任务进行中',where,'查看任务',url(next,'#generation'),'clock');break;
      }
    }else if(model.delivery?.state==='current'&&state.assets.some(isOutput)){
      if(state.mediaView==='outputs')return null;
      set('当前成片已完成',progress,'查看成片',null,'film');onClick=()=>setMediaView('outputs');
    }else if(model.delivery?.state==='in_progress'){
      set('正在导出成片',progress,'查看导出',url(null,'#timeline'),'clock');
    }else{
      set(model.render?.state==='ready'?'画面已就绪':'剪辑待核对',progress,'进入剪辑',url(null,'#timeline'),'scissors');
    }
  }
  if(!label)return null;
  const card=el('section','project-next-card');card.setAttribute('aria-label','下一步');
  const body=el('div','project-next-card__body');
  body.append(el('strong',null,title));if(detail)body.append(el('span',null,detail));
  const action=el(onClick?'button':'a','btn btn--primary project-next-card__action',label);action.dataset.glyph=kind;
  if(onClick){action.type='button';action.onclick=onClick;}else action.href=href;
  card.append(body,action);return card;
}

function updateOverview() {
  $('#project-overview').hidden = !state.projectId;
  $('#project-overview').dataset.ready=String(state.assetsStatus==='ready');
  const cover = $('#project-cover');
  cover.replaceChildren(icon('storyboard'));
  const stage = $('#project-stage'), next = $('#project-next');
  if (state.assetsStatus !== 'ready') {
    stage.textContent = '项目概览';
    next.textContent = state.assetsStatus === 'error' ? '素材暂不可用，可在下方重试。' : '正在读取媒体目录…';
    return;
  }
  const assets = state.assets;
  const coverAsset = assets.find(asset => asset.kind === 'image');
  if (coverAsset) {
    const img = el('img'); img.alt = ''; img.src = thumbUrl(coverAsset.url);
    img.addEventListener('error', () => img.remove(), { once: true }); cover.append(img);
  }
  const outputs = assets.filter(isOutput).length;
  stage.textContent = outputs ? '已有输出' : assets.length ? '已收录素材' : '准备素材';
  next.textContent = outputs ? `${outputs} 个输出视频 · 可切到「成片」审看。`
    : assets.length ? '进入分镜整理镜头，或打开时间轴检查衔接。' : '先准备原始素材，再进入分镜编排镜头。';
}

function selectAsset(id, opener) {
  state.selectedId = id;
  for (const card of document.querySelectorAll('.card[data-id]')) {
    const selected = card.dataset.id === id;
    card.classList.toggle('is-selected', selected);
    card.setAttribute('aria-pressed', String(selected));
  }
  renderPreview();
  if (!mqDesktop.matches) openPreview(opener);
}

/* ── 预览 ─────────────────────────────────────────────── */

function renderPreview() {
  const pane = $('#preview');
  releaseMedia(pane);
  pane.replaceChildren();

  const bar = el('div', 'preview__bar');
  const back = el('button', 'btn btn--ghost ui-press preview__close compact-action');
  back.type = 'button';
  back.append(icon('back'), el('span', null, '返回'));
  back.addEventListener('click', () => closePreview());
  const asset = state.assets.find((a) => a.id === state.selectedId) || null;
  const projectName = el('p', 'preview__bar-project', currentProjectName());
  const assetName=el('p','preview__bar-name',asset?.name??'素材预览');assetName.title=assetName.textContent;assetName.setAttribute('aria-hidden','true');
  bar.append(back, projectName, assetName);
  bar.classList.toggle('has-zoom',asset?.kind==='image');

  const scroll = el('div', 'preview__scroll');
  if (!asset) {
    scroll.append(el('p', 'preview__empty', '选择左侧素材，在这里预览'));
  } else {
    const title = el('h2', 'preview__title');
    title.append(icon(KIND_ICON[asset.kind]), el('span', null, asset.name));
    const stage = buildMediaStage(asset);
    scroll.append(title, stage);
    if (lightPreview && asset.kind !== 'audio') {
      const toggle = el('button', 'btn compact-action', '查看原画');
      toggle.type = 'button';
      let original = false;
      toggle.onclick = () => {
        const media = stage.querySelector('img,video');
        const time = media.currentTime;
        original = !original;
        stage.querySelector('.media-error')?.remove();
        const actions = scroll.querySelector('.preview__actions') ?? bar.querySelector('.preview__actions');
        if (actions) actions.hidden = false;
        media.onloadedmetadata = time ? () => { media.currentTime = time; } : null;
        const source = workspaceUrl(original ? asset.url : previewUrl(asset.url));
        media.src = asset.kind === 'video' ? mediaUrl(source) : source;
        toggle.textContent = original ? '切回轻量预览' : '查看原画';
      };
      scroll.append(toggle);
    }

    if (asset.kind === 'image') {
      const actions = el('div', 'preview__actions');
      const zoom = el('button', 'btn ui-press compact-action');
      zoom.setAttribute('aria-label','放大查看');zoom.title='放大查看';
      zoom.type = 'button';
      zoom.append(icon('expand'), el('span', null, '放大查看'));
      zoom.addEventListener('click', () => openLightbox(asset));
      actions.append(zoom);
      (mqNarrow.matches?bar:scroll).append(actions);
    }

    const meta = el('dl', 'preview__meta');
    meta.append(el('dt', null, '路径'), buildPathDd(asset));
    meta.append(el('dt', null, '大小'), el('dd', null, formatBytes(asset.bytes)));
    meta.append(el('dt', null, '类型'), el('dd', null, KIND_LABEL[asset.kind] ?? asset.kind));
    const verChip = el('dd', 'ver-chip', versionLabel(versionOf(asset.path)));
    meta.append(el('dt', null, '版本'), verChip);
    appendAssetGenerationRows(meta, asset);
    appendAssetTaskRows(meta, asset);
    scroll.append(meta);
    if (asset.kind === 'video' || asset.kind === 'audio') scroll.append(reportControls());
  }
  pane.append(bar, scroll);
}

// Result and reference roles come from the server's scoped content matches,
// never from a filename or task ID. Older responses only provide taskIds.

function appendAssetGenerationRows(meta, asset) {
  const gen = asset.generation;
  if (!gen || typeof gen !== 'object') return;
  if (typeof gen.text === 'string' && gen.text.trim()) {
    meta.append(el('dt', null, '口播文稿'), el('dd', 'preview__prompt', gen.text.trim()));
  }
  if (gen.voice || gen.style) {
    const parts = [gen.voice ? `音色 ${gen.voice}` : '', gen.style ? gen.style : ''].filter(Boolean);
    meta.append(el('dt', null, '配音风格'), el('dd', 'preview__prompt', parts.join(' · ')));
  }
  if (typeof gen.prompt === 'string' && gen.prompt.trim()) {
    meta.append(el('dt', null, '提示词'), el('dd', 'preview__prompt', gen.prompt.trim()));
  }
}

function appendAssetTaskRows(meta, asset) {
  const result = new Set(), reference = new Set();
  for (const {id, role} of asset.taskLinks ?? []) {
    if (role === 'result') result.add(id);
    if (role === 'reference') reference.add(id);
  }
  const unknown = new Set((asset.taskIds ?? []).filter(id => !result.has(id) && !reference.has(id)));
  const taskLink = (id, label = id) => {
    const link = el('a', 'asset-task-link', label);
    link.href = workspaceUrl(`/tasks.html?task=${encodeURIComponent(id)}&project=${encodeURIComponent(state.projectId)}`);
    link.title = `在任务中心查看 ${id}`;
    return link;
  };
  const group = (term, ids, caption) => {
    if (!ids.size) return;
    const dd = el('dd'), details = el('details', 'asset-task-group');
    const list = el('ul');
    for (const id of ids) {
      const item = el('li');
      item.append(taskLink(id));
      list.append(item);
    }
    details.append(el('summary', null, caption), list);
    dd.append(details);
    meta.append(el('dt', null, term), dd);
  };

  if (result.size === 1) {
    const dd = el('dd', 'asset-task-origin');
    dd.append(taskLink([...result][0], '查看生成任务'));
    meta.append(el('dt', null, '生成记录'), dd);
  } else {
    group('生成记录', result, `${result.size} 个任务产出了相同素材`);
  }
  group('用作参考', reference, `${reference.size} 个任务`);
  group('关联记录', unknown, `${unknown.size} 个任务`);
}

function buildPathDd(asset) {
  const dd = el('dd');
  const code = el('code', null, asset.path);
  dd.append(code);
  return dd;
}

function buildMediaStage(asset) {
  const stage = el('div', 'media-stage');
  if (asset.kind === 'image') {
    const img = el('img');
    img.src = previewUrl(asset.url);
    img.alt = asset.name;
    watchMediaError(img, stage, asset, () => { img.src = img.src; });
    stage.append(img);
  } else if (asset.kind === 'video') {
    const video = el('video');
    video.src = watch(video, previewUrl(asset.url), 'video', 'asset');
    video.controls = true;
    video.preload = 'metadata';
    video.playsInline = true;
    watchMediaError(video, stage, asset, () => video.load());
    stage.append(video);
  } else {
    const wrap = el('div', 'media-stage__audio-wrap');
    const glyph = el('div', 'media-stage__audio-glyph');
    glyph.append(icon('audio'), el('span', null, asset.name));
    const audio = el('audio');
    audio.src = watch(audio, workspaceUrl(asset.url), 'audio', 'asset');
    audio.controls = true;
    audio.addEventListener('loadedmetadata', () => {
      if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
      asset.duration = audio.duration;
      const thumb = $('#stage').querySelector(`.card[data-id="${CSS.escape(asset.id)}"] .card__thumb`);
      if (thumb) addDuration(thumb, asset.duration);
    }, { once: true });
    watchMediaError(audio, stage, asset, () => audio.load());
    wrap.append(glyph, audio);
    stage.append(wrap);
  }
  return stage;
}

/* 媒体无法解码：遮罩说明 + 重试，不把失败伪装成空状态 */
function watchMediaError(media, stage, asset, retry) {
  media.addEventListener('error', () => {
    stage.querySelector('.media-error')?.remove();
    const actions = stage.closest('.preview')?.querySelector('.preview__actions');
    if (actions) actions.hidden = true;   // 解不开的图没有可放大的内容
    const box = el('div', 'media-error');
    box.append(icon('alert'), el('p', null, '媒体无法解码，文件可能损坏或格式不受支持。'));
    const btn = el('button', 'btn ui-press');
    btn.type = 'button';
    btn.append(icon('refresh'), el('span', null, '重试'));
    btn.addEventListener('click', () => {
      if (actions) actions.hidden = false;
      box.remove();
      retry();
    });
    box.append(btn);
    stage.append(box);
  });
}

const currentProjectName = () => state.projects.find((p) => p.id === state.projectId)?.name ?? '';

/* ── 预览浮层（窄屏 / 中屏） ───────────────────────────── */

let previewOpener = null;
let cancelPendingPreviewClose = null;   // 未决关闭回调的清理句柄（animationend + 兜底 timer）
function syncPreviewIsolation() {
  const modal = !mqDesktop.matches && body.dataset.preview !== 'closed';
  for (const node of [$('.topbar'), $('.projects'), $('.library')]) node.inert = modal;
  const pane = $('#preview');
  if (modal) { pane.setAttribute('role','dialog'); pane.setAttribute('aria-modal','true'); }
  else { pane.removeAttribute('role'); pane.removeAttribute('aria-modal'); }
}
$('#preview').addEventListener('keydown', e=>{
  if (e.key !== 'Tab' || mqDesktop.matches || body.dataset.preview !== 'open') return;
  const controls=[...$('#preview').querySelectorAll('button:not(:disabled), a[href], audio[controls], video[controls], summary, [tabindex="0"]')]
    .filter(n=>n.getClientRects().length && getComputedStyle(n).visibility==='visible' && !n.closest('[hidden]'));
  const end=e.shiftKey?controls[0]:controls.at(-1);
  if(document.activeElement===end){e.preventDefault();(e.shiftKey?controls.at(-1):controls[0])?.focus();}
});
function openPreview(opener) {
  cancelPendingPreviewClose?.();        // 关闭动画期间重开：撤销旧回调，防止把新预览关掉
  cancelPendingPreviewClose = null;
  previewOpener = opener ?? null;
  body.dataset.preview = 'open';
  syncPreviewIsolation();
  $('#scrim').hidden = false;
  $('.preview__close')?.focus();
}
function closePreview({ immediate = false, skipFocus = false } = {}) {
  if (body.dataset.preview !== 'open') return;
  // 浮层只是视觉收起，DOM 里媒体还在：立即暂停，不等动画结束
  for (const media of $('#preview').querySelectorAll('video, audio')) media.pause();
  const finish = () => {
    releaseMedia($('#preview'));
    body.dataset.preview = 'closed';
    syncPreviewIsolation();
    $('#scrim').hidden = true;
    if (!skipFocus && previewOpener?.isConnected) previewOpener.focus();
    previewOpener = null;
  };
  if (immediate || reduceMotion.matches) { finish(); return; }
  body.dataset.preview = 'closing';
  const pane = $('#preview');
  let settled = false;                  // animationend 与兜底只允许 finish 一次
  const done = (e) => {
    if (e.target !== pane || settled) return;
    settled = true;
    cancelPendingPreviewClose?.();
    cancelPendingPreviewClose = null;
    finish();
  };
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    cancelPendingPreviewClose?.();
    cancelPendingPreviewClose = null;
    finish();
  }, 260);
  pane.addEventListener('animationend', done);
  cancelPendingPreviewClose = () => {
    pane.removeEventListener('animationend', done);
    clearTimeout(timer);
  };
}

/* ── 放大图 ───────────────────────────────────────────── */

const lightbox = $('#lightbox');
function openLightbox(asset) {
  $('#lightbox-title').textContent = asset.name;
  const img = $('#lightbox-img');
  img.src = workspaceUrl(asset.url);
  img.alt = asset.name;
  lightbox.showModal();
}
lightbox.addEventListener('click', (e) => { if (e.target === lightbox) lightbox.close(); });
$('#lightbox-close').addEventListener('click', () => lightbox.close());

/* ── 工具行事件 ───────────────────────────────────────── */

const body = document.body;
let searchTimer = 0;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  const value = e.target.value;
  searchTimer = setTimeout(() => {
    state.q = value;
    renderGrid();
  }, 120);
});

const segmented = $('#kind-filter');
const mobileKindBar = $('#mobile-kind-bar');
function syncMobileKindBar() {
  if (!mobileKindBar) return;
  mobileKindBar.hidden = body.dataset.nativeLibrary !== 'true' || state.mediaView !== 'library';
}
function setKind(kind) {
  state.kind = kind;
  for (const container of [segmented, mobileKindBar]) {
    if (!container) continue;
    for (const btn of container.querySelectorAll('button')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.kind === kind));
    }
  }
  placeSegmentedIndicator(false);
}
for (const container of [segmented, mobileKindBar]) {
  if (!container) continue;
  container.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-kind]');
    if (btn) { setKind(btn.dataset.kind); renderGrid(); }
  });
  container.addEventListener('keydown', (e) => {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    const buttons = [...container.querySelectorAll('button[data-kind]')];
    const current = buttons.findIndex((b) => b.getAttribute('aria-pressed') === 'true');
    const next = buttons[(current + dir + buttons.length) % buttons.length];
    e.preventDefault();
    setKind(next.dataset.kind);
    renderGrid();
    next.focus();
  });
}
function placeSegmentedIndicator(animate) {
  const indicator = segmented.querySelector('.segmented__indicator');
  const current = segmented.querySelector('button[aria-pressed="true"]') || segmented.querySelector('button');
  if (!current) return;
  if (!animate) indicator.style.transition = 'none';
  segmented.style.setProperty('--seg-x', `${current.offsetLeft}px`);
  segmented.style.setProperty('--seg-w', `${current.offsetWidth}px`);
  if (!animate) { void indicator.offsetWidth; indicator.style.transition = ''; }
}
$('#version').addEventListener('change', (e) => {
  state.version = e.target.value;
  renderGrid();
});

/* ── 网格键盘导航：方向键移动即选中，Enter/Space 原生点击 ── */

function syncRovingTabindex(grid) {
  const cards = [...grid.querySelectorAll('.card')];
  if (!cards.length) return;
  const selected = cards.find((c) => c.classList.contains('is-selected'));
  for (const card of cards) card.tabIndex = card === selected || (!selected && card === cards[0]) ? 0 : -1;
}
function gridColumns(grid) {
  const top = grid.querySelector('.card')?.offsetTop;
  if (top == null) return 1;
  return [...grid.querySelectorAll('.card')].filter((c) => c.offsetTop === top).length || 1;
}
$('#stage').addEventListener('keydown', (e) => {
  const card = e.target.closest?.('.card');
  const grid = card?.closest('.grid');
  if (!card || !grid) return;
  const cards = [...grid.querySelectorAll('.card')];
  const index = cards.indexOf(card);
  const cols = gridColumns(grid);
  let next = -1;
  if (e.key === 'ArrowRight') next = Math.min(index + 1, cards.length - 1);
  else if (e.key === 'ArrowLeft') next = Math.max(index - 1, 0);
  else if (e.key === 'ArrowDown') next = Math.min(index + cols, cards.length - 1);
  else if (e.key === 'ArrowUp') next = Math.max(index - cols, 0);
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = cards.length - 1;
  else return;
  e.preventDefault();
  const target = cards[next];
  target.focus();
  selectAsset(target.dataset.id, target);
});

/* ── 返回与全局键盘 ───────────────────────────────────── */

function returnToProjects() {
  if (workspaceId) try { sessionStorage.removeItem('workbench:last-project:'+workspaceId); } catch {}
  saveLibraryContext();
  body.dataset.view = 'projects';
  const url = new URL(location.href);
  url.searchParams.delete('project');
  url.searchParams.delete('view');
  history.replaceState(null, '', url);
  $('#project-tasks').href=workspaceUrl('/tasks.html');
  if ($('#project-ai-link')) $('#project-ai-link').href=workspaceUrl('/ai.html');
}
$('#back-to-projects').addEventListener('click', returnToProjects);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (lightbox.open || $('#asset-filter-dialog').open || $('#project-more-dialog').open || $('#project-create-dialog').open) return;                       // 原生 dialog 先处理
  if (body.dataset.preview === 'open') { closePreview(); return; }
  if (mqNarrow.matches && body.dataset.view === 'assets') returnToProjects();
});
$('#scrim').addEventListener('click', () => closePreview());

function handleBreakpointChange() {
  if (mqDesktop.matches) closePreview({ immediate: true });
  syncPreviewIsolation();
  placeSegmentedIndicator(false);
}
mqDesktop.addEventListener('change', handleBreakpointChange);
mqNarrow.addEventListener('change', () => {
  // Move the *same* control; avoid recreating the player or interrupting playback.
  const actions=$('#preview .preview__actions');
  if(!actions)return;
  const focused=actions.contains(document.activeElement)?document.activeElement:null;
  const target=$('#preview '+(mqNarrow.matches?'.preview__bar':'.preview__scroll'));
  if(target){
    if(mqNarrow.matches)target.append(actions);
    else target.insertBefore(actions,target.querySelector('.preview__meta'));
    focused?.focus({preventScroll:true});
  }
});
window.addEventListener('resize', () => placeSegmentedIndicator(false));

// Mobile IA: reparent existing controls, never duplicate filters or action
// handlers. Marker anchors restore the desktop hierarchy on a breakpoint.
const libraryHome = new Map();
const aiEntry=$('#project-ai-link');
const libraryMoves=[
  [$('#back-to-projects'),'#mobile-library-nav'],[$('#current-project'),'#mobile-library-nav'],
  [$('#import-assets'),'#mobile-library-nav'],[$('#project-tasks'),'#mobile-library-nav'],[$('#project-more-toggle'),'#mobile-library-nav'],
  [$('#asset-tabs'),'#mobile-library-context'],[$('#project-actions'),'#mobile-library-context'],[$('#asset-filter-toggle'),'#mobile-library-context'],
  [$('#toolbar'),'#asset-filter-content'],
  [$('#project-write-note'),'#project-more-content'],[$('#project-stage'),'#project-more-content'],[$('#project-next'),'#project-more-content'],[aiEntry,'#project-more-content'],
];
for(const [node] of libraryMoves){
  const marker=document.createComment('desktop-position');node.before(marker);libraryHome.set(node,marker);
}
const assetFilterDialog=$('#asset-filter-dialog'),projectMoreDialog=$('#project-more-dialog');
function syncNativeLibrary(){
  const active=mqNarrow.matches&&body.dataset.view==='assets';
  if(body.dataset.nativeLibrary===String(active))return;
  if(!active){if(assetFilterDialog.open)assetFilterDialog.close();if(projectMoreDialog.open)projectMoreDialog.close();}
  body.dataset.nativeLibrary=String(active);
  for(const [node,target] of libraryMoves){
    if(active)$(target).append(node);
    else libraryHome.get(node).after(node);
  }
  if(active)$('#current-project').after($('#mobile-project-mode'));
  for(const id of ['mobile-library-nav','mobile-library-context','asset-filter-toggle','project-more-toggle'])$('#'+id).hidden=!active;
  syncMobileKindBar();
  placeSegmentedIndicator(false);
}
function updateAssetFilterBadge(){
  const button=$('#asset-filter-toggle');
  const count=Number(!!state.q.trim())+Number(state.kind!=='all')+Number(state.version!=='all');
  button.dataset.filterCount=String(count);
  const badge=button.querySelector('.native-filter-badge');badge.hidden=count===0;badge.textContent=String(count);
  button.title=count?`搜索与筛选（${count}项已启用）`:'搜索与筛选';
  $('#asset-filter-clear').disabled=count===0;
}
$('#asset-filter-toggle').onclick=()=>{
  assetFilterDialog.showModal();placeSegmentedIndicator(false);$('#search').focus({preventScroll:true});
};
function flushAssetSearch(){
  clearTimeout(searchTimer);
  if(state.q!==$('#search').value){state.q=$('#search').value;renderGrid();}
}
$('#asset-filter-done').onclick=()=>{flushAssetSearch();assetFilterDialog.close();};
$('#asset-filter-clear').onclick=()=>{clearTimeout(searchTimer);clearFilters();};
assetFilterDialog.addEventListener('close',flushAssetSearch);
$('#project-more-toggle').onclick=()=>{
  $('#mobile-project-fullname').textContent=currentProjectName();
  projectMoreDialog.showModal();
};
$('#project-more-close').onclick=()=>projectMoreDialog.close();
new MutationObserver(syncNativeLibrary).observe(body,{attributes:true,attributeFilter:['data-view']});
mqNarrow.addEventListener('change',syncNativeLibrary);
syncNativeLibrary();

/* ── 启动 ─────────────────────────────────────────────── */

// Authoring uses explicit user-selected files and same-origin requests only.
const createDialog=$('#project-create-dialog'), createForm=$('#project-create-form');
$('#create-project').addEventListener('click',()=>{
  $('#project-number').value=Math.min(9999,1+Math.max(0,...state.projects.map(p=>Number(/^第(\d+)期-/.exec(p.id)?.[1])||0)));
  $('#project-name').value='';$('#create-status').textContent='';createDialog.showModal();
});
$('#cancel-create').onclick=()=>createDialog.close();
createForm.addEventListener('submit',async e=>{
  e.preventDefault();const btn=createForm.querySelector('button[type=submit]');
  if(!state.writable||btn.disabled)return;
  btn.disabled=true;$('#cancel-create').disabled=true;
  $('#create-status').textContent='正在创建…';
  try {
    const res=await workspaceFetch('/api/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({number:$('#project-number').valueAsNumber,name:$('#project-name').value.trim()})});
    const data=await res.json();if(!res.ok)throw Error(data.error||'创建失败');
    state.projects=[data,...state.projects];selectProject(data.id);createDialog.close();announce('项目已创建');
  }catch(err){$('#create-status').textContent=err.message;}
  finally{btn.disabled=false;$('#cancel-create').disabled=false;}
});
createDialog.addEventListener('cancel',e=>{if(createForm.querySelector('button[type=submit]').disabled)e.preventDefault();});
let importing=false;
$('#import-assets').onclick=()=>{if(!importing)$('#asset-files').click();};
$('#asset-files').onchange=async e=>{
  const files=[...e.target.files],id=state.projectId;
  e.target.value='';if(!files.length||!id||!state.writable||importing)return;
  importing=true;$('#import-assets').disabled=true;
  const status=$('#import-status'),errors=[];let success=0;
  const report=message=>{if(state.projectId===id){status.hidden=state.mediaView!=='library';status.textContent=message;}};
  try{
    for(const file of files){
      report(`导入 ${success+errors.length+1}/${files.length}：${file.name}`);
      try {
        if(file.size>100*1024*1024)throw Error('超过 100 MiB');
        const res=await workspaceFetch(`/api/projects/${encodeURIComponent(id)}/assets/import?name=${encodeURIComponent(file.name)}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});
        const data=await res.json();if(!res.ok)throw Error(data.error||'导入失败');
        success++;
      }catch(err){errors.push(`${file.name}：${err.message}`);}
    }
    if(state.projectId===id){if(success)await loadAssets(id);report(`已导入 ${success} 个素材${errors.length?' · '+errors.join('；'):''}`);}
    else announce(`原项目导入完成：${success} 个，失败 ${errors.length} 个。`);
  }finally{importing=false;$('#import-assets').disabled=false;}
};

window.addEventListener('beforeunload', event=>{
  if (importing || (createDialog.open && $('#project-name').value.trim())) { event.preventDefault(); event.returnValue=''; }
});
renderProjectsSkeleton();
renderGrid();
renderPreview();
placeSegmentedIndicator(false);
loadProjects();
