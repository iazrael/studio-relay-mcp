import { buildStoryboard } from "../../../shared/workbench-storyboard.mjs";
import {
  createSession, applyCommand, WorkbenchEditError,
  diffShots, shotFingerprint, shotsFingerprint, sameFingerprint,
} from "../../../shared/workbench-storyboard-edit.mjs";
export async function makeStoryboard(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;
// A late aborted read may still render its detached error panel. Never let
// that route overwrite the next page's document-level CSS mode.
const bodyMode={
  get view(){return document.body.dataset.view},
  set view(value){if(!life.signal.aborted&&host.isConnected)document.body.dataset.view=value},
  set normalWrite(value){if(!life.signal.aborted&&host.isConnected)document.body.dataset.normalWrite=value}
};
const routeLocation=new URL(window.location.href);

const {watch, unwatch, reportControls, indexUrl, previewRequestUrl, observePromise, releaseObservedMedia:releaseMedia}=libs["playback-diagnostics"];
const {workspaceUrl, workspaceFetch, uid, lightPreview, previewUrl, thumbUrl, displaySeconds}=libs["browser"];
const {openPlanning,openSourceBinding}=libs["storyboard-planning"];
const {createStoryboardReadiness}=libs["storyboard-readiness"];
const {createShotReview}=libs["storyboard-review"];
const {createShotGeneration}=libs["storyboard-generation"];






// 分镜页（第四批 4B1 原型 + 4C1 正式接线）。两种模式由 URL 决定：
// - 模拟模式（不带 ?project=）：数据全部来自本文件内存样例，不请求任何接口、不读写
//   任何文件；刷新或关闭页面即还原为原稿。保留 4B1 的输入保护、撤回屏障与模拟冲突。
// - 真实模式（/storyboard.html?project=期数目录名）：经正式服务读写
//   GET/PUT /api/projects/:id/storyboard-draft（契约见 tools/workbench-draft.mjs）。
//   无假数据兜底、不显示模拟入口；素材只按显式 source 路径映射到
//   /api/projects/:id/assets 收录的同源媒体 URL，未收录、缺失与只读原因如实显示。
// 真实模式状态口径：磁盘持久化版本（disk.revision）与页面内存 revision 分开；首存
// （baseRevision 0）必须回执首存时看到的 sources 指纹；409/断盘/来源漂移时保留输入，
// 不自动覆盖、不自动重试；解锁是独立确认 + 独立服务端命令；撤回只在内存，落盘靠保存。




// 模拟样例：第 10 期形态（6 镜头、5 条视频记录，缺 V05）。shot-04 无来源键 → 来源
// 不明；shot-05 工程记录显式空来源且无时间 → 缺文件 + 未知时长（0 占位），且无候选。
// shot-02 与 shot-06 共享参考素材 pasture-dawn.png（来自各自工程记录的 start_frame），
// 用于验证一个素材反查多个镜头。
const SAMPLE = {
  projectId: '样例-第10期',
  draft: {
    shots: [
      { id: 'shot-01', source: 'assets/shot-01.mp4', start: 0, end: 4 },
      { id: 'shot-02', source: 'assets/shot-02.mp4', start: 4, end: 8.5 },
      { id: 'shot-03', source: 'assets/shot-03.mp4', start: 8.5, end: 12 },
      { id: 'shot-04', start: 12, end: 15.5 },
      { id: 'shot-05' },
      { id: 'shot-06', source: 'assets/shot-06.mp4', start: 16, end: 21 },
    ],
    captions: [
      { start: 0, end: 4, text: '开场字幕' },
      { start: 4, end: 11.5, text: '跨镜字幕：清晨的牧场' },
    ],
  },
  project: {
    shots: [
      { id: 'shot-01', source: 'assets/shot-01.mp4', start: 0, end: 4 },
      { id: 'shot-02', source: 'assets/shot-02.mp4', start: 4, end: 8.5,
        flow: { start_frame: 'pasture-dawn.png' } },
      { id: 'shot-03', source: 'assets/shot-03.mp4', start: 8.5, end: 12,
        flow: { prompt: '保留奶牛造型，低机位缓慢推近', duration_seconds: 5, start_frame: 'shot-03-first.png' } },
      { id: 'shot-04', start: 12, end: 15.5 },
      { id: 'shot-05', source: '' },
      { id: 'shot-06', source: 'assets/shot-06.mp4', start: 16, end: 21,
        flow: { start_frame: 'pasture-dawn.png' } },
    ],
  },
  production: { videos: [
    { id: 'V01', shot: 'shot-01' }, { id: 'V02', shot: 'shot-02' }, { id: 'V03', shot: 'shot-03' },
    { id: 'V04', shot: 'shot-04' }, { id: 'V06', shot: 'shot-06' },
  ] },
};

// 样例画面：自绘内联 SVG（160×100 画布），按镜头区分构图与配色；无来源镜头显示缺失态。
const SAMPLE_ART = {
  'shot-01': '<circle cx="118" cy="30" r="13" fill="#ff8426"/><rect y="64" width="160" height="8" fill="#3477ed"/><rect y="72" width="160" height="28" fill="#175bd5"/><path d="M30 24h26M30 32h16" stroke="#659bfb" stroke-width="4" stroke-linecap="round"/>',
  'shot-02': '<circle cx="34" cy="26" r="10" fill="#ffc844"/><path d="M0 72Q40 44 84 64T160 58v42H0Z" fill="#24b783"/><path d="M104 70l16-22 16 22Z" fill="#08714e"/>',
  'shot-03': '<path d="M14 100 64 30l50 70Z" fill="#175bd5"/><path d="M96 100l36-46 28 46Z" fill="#659bfb"/><circle cx="128" cy="22" r="9" fill="#ffc844"/>',
  'shot-06': '<circle cx="84" cy="56" r="24" fill="#ffc844"/><rect y="70" width="160" height="30" fill="#a94605"/><path d="M14 70l22-20 22 20Zm52 0 18-16 18 16Z" fill="#785300"/>',
};
const ART_VIEWBOX = '0 0 160 100';

const FIELD_LABELS = { narration: '旁白', prompt: '提示词', duration: '目标时长', referenceIds: '参考素材' };
const $ = id => find(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const icon = href => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', href);
  svg.append(use);
  return svg;
};
const textNode = value => document.createTextNode(value);
const arrayEq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ── 模式与请求 ────────────────────────────────────────────
const requestedProject = routeLocation.searchParams.get('project');
const MODE = requestedProject && requestedProject.trim() ? 'real' : 'sim';
const PROJECT_ID = MODE === 'real' ? requestedProject.trim() : null;
const DRAFT_URL = MODE === 'real' ? `/api/projects/${encodeURIComponent(PROJECT_ID)}/storyboard-draft` : null;
// AI 建议面板（4AI1）只在真实模式 + 显式 ?ai=1 时加载；正常分镜页不带该参数，行为不变。
const LIVE_AI = MODE === 'real' && document.documentElement.hasAttribute('data-cloudcli');
const AI_DEMO = MODE === 'real' && routeLocation.searchParams.get('ai') === '1';

class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}
// 同源 JSON 请求：非 2xx 一律抛 ApiError（错误体是服务端中文说明，直接展示给用户）。
async function api(url, options) {
  let res;
  try { res = await workspaceFetch(url, options); }
  catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError('无法连接工作台服务，请确认 node tools/workbench.mjs 正在运行。', 0, null);
  }
  let body = null;
  try { body = await res.json(); } catch { /* 非 JSON 错误体走通用提示 */ }
  if (!res.ok) throw new ApiError(body?.error || `请求失败（HTTP ${res.status}）。`, res.status, body);
  if(life.signal.aborted)throw new DOMException('Route disposed','AbortError');
  return body;
}

// 只读原因 → 面向人的说明（与服务端 writable.reason 对应）。
const READONLY_REASONS = {
  write_disabled: '服务未开启草稿写入（需以 STUDIO_WORKBENCH_WRITE=1 启动服务），当前只能浏览与核对。',
  write_locked: '另一服务实例持有该期写锁，当前实例按只读处理。',
  steal_mutex_stale: '草稿接管互斥锁存在残留：为避免并发覆盖已按只读处理，请人工核对当期制作目录下的 workbench-draft.lock.steal，确认无误后删除再重试。',
  draft_dir_missing: '当期没有制作目录，无法读取或保存草稿。',
  draft_dir_unsafe: '制作目录是符号链接或不是目录，已按只读降级。',
  draft_unsafe: '草稿文件路径是符号链接，已按只读降级，请人工处理。',
  draft_unreadable: '草稿文件无法解析：为防止覆盖已按只读处理，请人工核对后再保存。',
  source_drift: '工程来源文件已变化，草稿转为只读冲突：请人工比较旧草稿与最新来源；刷新或重试都不会恢复保存，服务不会自动覆盖或改基线。',
  storyboard_readonly: '当前分镜缺号或重号，按只读处理，不能保存草稿。',
  unknown: '当前状态未知，按只读处理。',
};

const state = {
  session: null, originalDoc: null, selectedKey: null, refs: [],
  sourceHints: new Map(), formRevision: 0, simCount: 0,
  // 真实模式：disk.revision 是磁盘持久化版本（0=尚无草稿），disk.doc 是最近一次落盘内容
  disk: { revision: null, doc: null, sources: null },
  writable: { enabled: false, reason: 'unknown' },
  lastConflict: null,
  rereadHinted: false,
  // 缺号/重号等 createSession 拒绝：降级为只读展示会话（4A1 口径保留镜头与告警）
  readonly: false,
  assets: new Map(), assetsReady: false,candidates:[],
  saving: false,
  busyLabel: null,
};
let timeline;
if (MODE === 'sim') {
  timeline = {open() {}, setSource() {}, setProjection() {}, setError() {}, setAssets() {}, update() {}, reset() {}};
} else {
  try {
    
    const { createTimeline } = libs.timeline;
    timeline = createTimeline($('timeline'), {project:{
      import:async file=>{if(file.size>100*1024*1024)throw Error('文件超过 100 MiB');const out=await api(`/api/projects/${encodeURIComponent(PROJECT_ID)}/assets/import?name=${encodeURIComponent(file.name)}`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});await loadAssets(timelineDataEpoch);return out;},
      refresh:()=>loadAssets(timelineDataEpoch), canExport:()=>canExportNow(),
      preview:{
        payload:(mode,mute)=>({mode,baseRevision:state.disk.revision,sources:state.previewSources??state.disk.sources??null,
          ...(mode==='draft'?{doc:state.session.doc}:{}),mute:{...mute,video:true}}),
        request:(body,signal)=>api(previewRequestUrl('/api/projects/'+encodeURIComponent(PROJECT_ID)+'/timeline-preview'),
          {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal}),
        status:(id,signal)=>api(previewRequestUrl('/api/projects/'+encodeURIComponent(PROJECT_ID)+'/timeline-preview/'+id),{signal}),
        // A retired route releases only its own preview owner (immutable
        // workspace, project and per-route playback id), even after read abort.
        cancel:(id,signal)=>fetch(workspaceUrl(previewRequestUrl('/api/projects/'+encodeURIComponent(PROJECT_ID)+'/timeline-preview/'+id)),{method:'DELETE',headers:{'Content-Type':'application/json'},signal}),
      },
      narrations:body=>api(`/api/projects/${encodeURIComponent(PROJECT_ID)}/narrations`,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:undefined),
    },onEdit:next=>editDraft({type:'timeline',value:next},'时间轴变更已带入草稿，可撤回。'),onExport:async()=>{
      if (!canExportNow()) throw new Error('请先保存当前修改，再导出。');
      return await api(`/api/projects/${encodeURIComponent(PROJECT_ID)}/export`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({baseRevision:state.disk.revision})});
    },onRenderJobs:{
      preflight:preset=>renderAction('renders/preflight',preset),
      start:preset=>renderAction('renders',preset),
      list:async()=>{const out=await api(`/api/projects/${encodeURIComponent(PROJECT_ID)}/renders`);return out;},
      get:id=>api(`/api/projects/${encodeURIComponent(PROJECT_ID)}/renders/${encodeURIComponent(id)}`),
      cancel:id=>api(`/api/projects/${encodeURIComponent(PROJECT_ID)}/renders/${encodeURIComponent(id)}/cancel`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmed:true})})
    },select: async key => { await selectShot(key); return state.selectedKey === key; },
    onResolveUnbound:async key=>{
      if(state.saving)return;
      await selectShot(key);
      if(state.selectedKey!==key)return;
      timeline.close();
      if(canBind(currentShot()))startBinding(currentShot());
      else announce('该镜头当前不能修改，请检查锁定或草稿状态。',true);
    }});

  } catch (err) {
    console.error('时间轴模块加载失败：', err);
    timeline = {open() {}, setSource() {}, setProjection() {}, setError() {}, setAssets() {}, update() {}, reset() {}};
  }
}
// ── 时间轴展开态 ──
// 手机（<768px）展开时列表与表单由 CSS 按 :has(.timeline:not([hidden])) 暂时隐藏，
// 本文件按入口保存滚动与焦点，收起时恢复；顶部按钮文案随展开态同步。
// 「编辑此镜」在手机确认成功后会自行收起，selectShot 只需把入口记录让位到表单。
const phoneMedia = window.matchMedia('(max-width:767px),(max-height:500px) and (orientation:landscape)');
let timelineEntry = null;
let reviewReturn=null;
function closeMobileReview(){
  if(!phoneMedia.matches)return;
  reviewReturn=null;const d=$('shot-review').querySelector('details.sb-review');if(d?.open)d.open=false;
}
const timelineOpen = () => !$('timeline').hidden;
// 编辑镜号：播放镜与编辑镜分开编号，编辑侧标题与状态栏行始终指向编辑镜。
const editorTitle = host.querySelector('#editor .sb-sec-head .sb-sec-title');
const editShotLine = el('span', 'sb-edit-shot');
function updateEditShotLine() {
  if (!state.session) return;
  const shot = currentShot();
  if (!shot) { editShotLine.textContent = ''; return; }
  const dirty = formDirty()
    || (MODE === 'real' ? unsavedDiffCount() > 0
      : diffShots(state.originalDoc.shots, state.session.doc.shots).length > 0);
  editShotLine.textContent = `编辑 ${displayShot(shot,currentIndex())}${dirty ? ' · 未保存' : ''}`;
}
function saveTimelineEntry() {
  if (timelineEntry || !phoneMedia.matches) return;
  const fromList = bodyMode.view !== 'detail';
  const scroller = host.querySelector(fromList ? '.sb-shots' : '.sb-workspace');
  const active = document.activeElement;
  timelineEntry = {
    scroller,
    scroll: scroller?.scrollTop ?? 0,
    focus: active && active !== document.body ? active : null,
  };
}
function restoreTimelineEntry() {
  const entry = timelineEntry;
  timelineEntry = null;
  if (!entry) return;
  if (entry.scroller) entry.scroller.scrollTop = entry.scroll;
  if (entry.focus?.isConnected) entry.focus.focus({preventScroll: true});
}
function syncToggleLabel(open) {
  const label = open ? '收起时间轴' : '时间轴';
  const text = $('timeline-open').lastChild;
  if (text?.nodeType === Node.TEXT_NODE && (text.textContent === '时间轴' || text.textContent === '收起时间轴')) {
    text.textContent = label;
  }
}
$('timeline-open').addEventListener('click', () => {
  if ($('timeline').hidden) { closeMobileReview();saveTimelineEntry(); timeline.open(); }
  else timeline.close();
});
observeMutation(() => {
  const open = timelineOpen();
  syncToggleLabel(open);
  if (open) {
    releaseMedia($('media'));
    if (currentShot()) $('media').textContent = '';
    releaseMedia($('version-grid'));
  } else {
    restoreTimelineEntry();
    const shot = currentShot();
    if (shot) renderMedia(shot);
  }
}).observe($('timeline'), {attributes: true, attributeFilter: ['hidden']});
host.querySelector('.sb-state-summary').prepend(editShotLine);
const mobileNav=phoneMedia;
const progressRoot=$('production-readiness'),progressDialog=$('readiness-dialog'),progressHome=progressRoot.parentElement;
const progressBefore=$('shot-list');
const more=$('storyboard-more'),backToList=$('back-to-list'),detailBar=backToList.parentElement,navBar=host.querySelector('.topbar');
function updateMobileNav(){
  const compact=mobileNav.matches,detail=compact&&bodyMode.view==='detail'&&!timelineOpen();
  // A page-mode badge is useful context, not another mobile navigation action.
  const note=$('top-note'),noteHome=compact?more.querySelector('.sb-nav-menu'):navBar;
  if(note.parentElement!==noteHome)noteHome.insertBefore(note,compact?null:$('timeline-open'));
  if(detail&&backToList.parentElement!==navBar)navBar.prepend(backToList);
  if(!detail&&backToList.parentElement!==detailBar)detailBar.prepend(backToList);
  more.hidden=!compact||!state.session;
  if(!compact&&progressDialog.open)progressDialog.close();
  if(compact&&progressRoot.parentElement!==$('readiness-dialog-body'))$('readiness-dialog-body').append(progressRoot);
  if(!compact&&progressRoot.parentElement!==progressHome)progressHome.insertBefore(progressRoot,progressBefore);
  $('storyboard-nav-title').textContent=compact?(timelineOpen()?'时间轴':'分镜 · '+(state.session?.doc.shots.length??0)):'分镜制作';
  $('project-context').textContent=state.session?.doc.projectId??'项目';
  $('project-context').title=state.session?.doc.projectId??'项目';
}
let progressReturn=null;
function openProgress(){
  progressReturn=more.open?more.querySelector('summary'):document.activeElement;
  more.open=false;
  if(mobileNav.matches&&!progressDialog.open)progressDialog.showModal();
}
$('progress-open').onclick=openProgress;
$('readiness-close').onclick=()=>progressDialog.close();
progressDialog.addEventListener('close',()=>{if(mobileNav.matches&&bodyMode.view==='list')progressReturn?.focus({preventScroll:true});progressReturn=null;});
more.addEventListener('toggle',()=>{if(more.open)$('progress-open').disabled=progressRoot.hidden;});
listen(document,'pointerdown',e=>{if(more.open&&!e.target.closest?.('#storyboard-more'))more.open=false;},true);
more.addEventListener('keydown',e=>{if(e.key==='Escape'){more.open=false;more.querySelector('summary').focus();}});
listen(mobileNav,'change',()=>{
  if(mobileNav.matches&&$('shot-review').querySelector('details.sb-review[open]'))bodyMode.view='detail';
  updateMobileNav();
});
observeMutation(updateMobileNav).observe($('timeline'),{attributes:true,attributeFilter:['hidden']});
observeMutation(updateMobileNav).observe(document.body,{attributes:true,attributeFilter:['data-view']});

// 真实模式当前是否禁写：缺号降级或服务端 writable 均算。
const readOnlyNow = () => MODE === 'real' && (state.readonly || !state.writable.enabled);
// 在途冻结：保存/解锁/重读共用同一闸门（state.saving），期间编辑控件全部禁用，
// 回执重绘不会覆盖冻结期间的新输入，也杜绝重复请求；离开保护覆盖在途请求。
function beginBusy(label) {
  state.saving = true;
  state.busyLabel = label;
  syncEditingEnabled();
  updateFormState();
  renderStatus();
  announce(`${label}…`);
}
function endBusy() {
  state.saving = false;
  state.busyLabel = null;
  syncEditingEnabled();
  updateFormState();
  renderStatus();
  if(state.session) {updateTimelineView(); const shot=currentShot(); if(shot) renderVersions(shot);}
}
// 行键：正常模式即镜头 id（唯一、排序后按 id 跟随同一镜头）；缺号/重号只读展示时，
// 重复或空 id 的后续行按出现序次追加序号区分；列表中任一真实 id 含「#」时所有行
// 统一追加序号，保证生成键与真实键互不相撞（同键要求 id 与位置都相同）。
// 行键只用于选择、aria-current 与回焦，不回写 shot.id、不参与素材映射。
function rowKeyOf(shot, index) {
  if (!state.readonly) return shot.id;
  const shots = state.session.doc.shots;
  const first = shots.findIndex(item => item.id === shot.id);
  const anyHash = shots.some(item => item.id.includes('#'));
  if (anyHash || first !== index) return `${shot.id || '（缺编号）'}#${index + 1}`;
  return shot.id;
}
function shotIndexByKey(key) {
  const shots = state.session.doc.shots;
  for (let index = 0; index < shots.length; index += 1) {
    if (rowKeyOf(shots[index], index) === key) return index;
  }
  return -1;
}
const currentShot = () => {
  const index = state.session ? shotIndexByKey(state.selectedKey) : -1;
  return index >= 0 ? state.session.doc.shots[index] ?? null : null;
};
const displayShot = (shot,index) => shot.draftAdded ? `镜头 ${index+1}` : shot.id || '（缺编号）';
const currentIndex = () => (state.session ? shotIndexByKey(state.selectedKey) : -1);
const sourceHint = shot => shot.source === null && !shot.adoptedCandidate ? shot.draftAdded ? '待准备' : state.sourceHints.get(shot.id) ?? '来源缺失' : null;
// 与落盘内容比对的基线：真实模式用最近一次落盘草稿；首存基线与模拟模式用载入原稿。
const baselineShots = () => (MODE === 'real' && state.disk.doc ? state.disk.doc.shots : state.originalDoc?.shots) ?? [];
const isModified = shot => {
  if (state.readonly) return false; // 降级只读会话不可编辑：重号镜头自比不得产生假「已修改」
  const original = baselineShots().find(item => item.id === shot.id);
  return Boolean(original) && !sameFingerprint(shotFingerprint(original), shotFingerprint(shot));
};
// 会话相对落盘还有多少处未保存。首存基线（版本 0）与载入快照整体比对指纹：diffShots
// 按 id 配对，重号列表自比会塌缩出假差异，故这里不用它；其余未知落盘状态不虚报。
function unsavedDiffCount() {
  if (MODE !== 'real' || !state.session) return 0;
  if (!state.disk.doc) {
    if (state.disk.revision !== 0) return 0;
    if(state.session.doc.timeline) return 1;
    return sameFingerprint(shotsFingerprint(state.originalDoc.shots), shotsFingerprint(state.session.doc.shots)) ? 0 : 1;
  }
  return diffShots(state.disk.doc.shots, state.session.doc.shots).length + Number(!sameFingerprint(state.disk.doc.timeline,state.session.doc.timeline));
}
function needPersist() {
  if (MODE !== 'real' || !state.session) return false;
  if (!state.writable.enabled) return false;
  return unsavedDiffCount() > 0;
}
// 显式路径映射：工程文件的 source 相对「制作/」目录，素材接口的 path 相对当期目录，
// 因此仅当 path 恰为「制作/」+ source 时才算已收录，不做任何名称猜测。
const assetOf = shot => state.assets.get(`制作/${shot.adoptedCandidate?.source ?? shot.source}`) ?? null;

// 样例画面：无来源镜头返回 null（缺失态）。
function shotArt(shot) {
  if (shot.source === null) return null;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', ART_VIEWBOX);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
  svg.setAttribute('data-art', shot.id);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `分镜 ${shot.id} 的样例画面`);
  svg.innerHTML = SAMPLE_ART[shot.id] ?? '<rect x="40" y="30" width="80" height="40" rx="6" fill="#b9c9de"/>';
  return svg;
}

// 真实模式缩略图：按显式 source 路径取已收录素材；未收录/解码失败返回缺失态。
function markThumbMissing(thumb, label) {
  if (!thumb || thumb.classList.contains('sb-thumb--missing')) return;
  thumb.classList.add('sb-thumb--missing');
  thumb.replaceChildren(icon('#i-image-off'), el('span', 'visually-hidden', label));
}
function shotThumbReal(shot) {
  const asset = assetOf(shot);
  if (!asset) return null;
  if (asset.kind === 'image' || asset.kind === 'video') {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.addEventListener('error', () => {
      if (asset.kind === 'image' && !img.dataset.fallback) {
        img.dataset.fallback = '1';
        img.src = workspaceUrl(asset.url);
        return;
      }
      markThumbMissing(img.parentElement, '素材无法解码');
    });
    img.src = thumbUrl(asset.url);
    return img;
  }
  const box = el('span', 'sb-thumb--audio');
  box.append(icon('#i-audio'), el('span', 'visually-hidden', '音频素材'));
  return box;
}

function parseSourceHints(warnings) {
  // 每镜的来源缺失文案只认载入告警，不做二次推断；重读时整表重建，不留旧值。
  state.sourceHints = new Map();
  for (const warning of warnings) {
    for (const kind of ['缺文件', '来源不明', '来源不可用']) {
      if (warning.startsWith(`${kind}：`)) {
        const id = warning.slice(kind.length + 1).split('（')[0].trim();
        if (id && !state.sourceHints.has(id)) state.sourceHints.set(id, kind);
        break;
      }
    }
  }
}

// ── 载入（模拟 / 真实）────────────────────────────────────
function init() {
  const built = buildStoryboard(SAMPLE);
  parseSourceHints(built.warnings);
  state.session = createSession({ projectId: built.projectId, shots: built.shots, warnings: [...built.warnings] });
  state.originalDoc = state.session.doc; // 会话对象不可变：版本 0 的 doc 即原稿
  timeline.setSource({shots: built.shots, captions: SAMPLE.draft.captions});
  state.selectedKey = state.session.doc.shots.length ? rowKeyOf(state.session.doc.shots[0], 0) : null;
  state.formRevision = state.session.revision;
  renderAll();
}

// 真实模式：把 GET 结果落到会话与落盘基线。200=已有草稿；404+version 0=首存基线；
// 404+version null=草稿损坏或路径不安全（只读展示，可写性由 writable 说明）。
function applyDraftResponse(body) {
  const storyboard = body?.storyboard;
  state.candidates=Array.isArray(storyboard?.candidates)?storyboard.candidates:[];
  if (!storyboard || !Array.isArray(storyboard.shots)) {
    throw new Error(body?.error ?? '服务响应缺少分镜快照。');
  }
  let session;
  try {
    // 有草稿时编辑基于草稿内容（含锁定与已保存修改）；无草稿时基于服务端重建快照。
    // 告警一律用服务端按当前来源重建的口径，反映最新来源状态。
    const shots = body.draft ? body.draft.shots : storyboard.shots;
    session = createSession({ ...(body.draft?.timeline ? {timeline:body.draft.timeline} : {}), projectId: storyboard.projectId, shots, warnings: [...(storyboard.warnings ?? [])] });
    state.readonly = false;
  } catch (err) {
    // 缺号/重号等：按 4A1 口径仍只读展示镜头与告警，禁写（writable.reason=storyboard_readonly），
    // 不做整页错误兜底；所有编辑入口由 readOnlyNow 统一禁用。
    state.readonly = true;
    session = { doc: { projectId: storyboard.projectId, shots: body.draft ? body.draft.shots : storyboard.shots, warnings: [...(storyboard.warnings ?? [])] }, revision: 0, history: [] };
  }
  parseSourceHints(storyboard.warnings ?? []);
  timeline.setSource({shots: storyboard.shots, captions: []});
  state.session = session;
  state.originalDoc = session.doc;
  state.selectedKey = session.doc.shots.length ? rowKeyOf(session.doc.shots[0], 0) : null;
  state.formRevision = session.revision;
  state.previewSources=body.sources??null;
  if (body.draft) {
    state.disk = { revision: body.version, doc: body.draft, sources: null };
  } else if (body.version === 0) {
    state.disk = { revision: 0, doc: null, sources: body.sources ?? null };
  } else {
    state.disk = { revision: null, doc: null, sources: null };
  }
  state.writable = body.writable ?? { enabled: false, reason: 'unknown' };
  state.lastConflict = null;
  state.rereadHinted = false;
}

function applyModeChrome() {
  $('sim-block').hidden = true;
  $('memory-note').textContent = '保存只更新本期 workbench-draft.json 草稿，原稿与媒体不变。';
  $('top-note').textContent = state.writable.enabled ? '草稿写入已开启' : '只读浏览 · 写入未开启或不可用';
}

function showLoadError(title, detail) {
  host.querySelector('.sb-shell').hidden = true;
  host.querySelector('.sb-statusbar').hidden = true;
  $('state-banner').hidden = true;
  bodyMode.normalWrite='false';
  $('top-note').textContent = MODE === 'real' ? '载入失败 · 内容未展示' : $('top-note').textContent;
  $('load-state-title').textContent = title;
  $('load-state-detail').textContent = detail;
  $('load-state').hidden = false;
}
function hideLoadError() {
  $('load-state').hidden = true;
  host.querySelector('.sb-shell').hidden = false;
  host.querySelector('.sb-statusbar').hidden = false;
}

// Exact-shot deep links from project progress and the task center. Navigation
// cannot call generation/collection; it only reveals the relevant controls.
let initialIntentConsumed=false;
function revealShotPanel(panel){
  panel.open=true;
  life.requestAnimationFrame(()=>{
    // Scrolling the document itself would hide the fixed mobile return/toolbar.
    const scroll=host.querySelector(phoneMedia.matches||matchMedia('(max-width:999px)').matches?'.sb-workspace':'.sb-detail__scroll');
    if(scroll&&panel.isConnected&&panel.open)scroll.scrollTop+=panel.getBoundingClientRect().top-scroll.getBoundingClientRect().top;
  });
}
async function initReal() {
  // Both the loading header and the error state must return to this project,
  // even when the draft response is slow or unavailable.
  const library=workspaceUrl(`/index.html?project=${encodeURIComponent(PROJECT_ID)}`);
  $('back-to-library').href=library;$('load-back').href=library;
  hideLoadError();
  announce('正在载入分镜…');
  let body;
  try { body = await api(DRAFT_URL); }
  catch (err) {
    if(life.signal.aborted)return;
    // 404 但附服务端快照：尚无草稿（首存基线）或草稿损坏/路径不安全，快照仍可只读展示
    if (err.status === 404 && err.body?.storyboard) body = err.body;
    else {
      return showLoadError(err.status === 404 ? '项目不存在' : '分镜载入失败',
        `${err.message}${err.status === 404 ? '请从素材库重新进入当期分镜。' : '请检查服务与外接盘连接后点击「重试」。'}`);
    }
  }
  if(life.signal.aborted)return;
  try { applyDraftResponse(body); }
  catch (err) { return showLoadError('分镜载入失败', `${err.message}`); }
  applyModeChrome();
  const firstVisit=!initialIntentConsumed;
  const requestedShot=firstVisit?routeLocation.searchParams.get('shot'):null;
  const intent=firstVisit?routeLocation.hash:'';
  const matches=requestedShot?state.session.doc.shots.map((shot,index)=>({shot,index})).filter(x=>x.shot.id===requestedShot):[];
  const exact=matches.length===1?matches[0]:null;
  if(exact){
    state.selectedKey=rowKeyOf(exact.shot,exact.index);
    if(phoneMedia.matches)bodyMode.view='detail';
  }else if(requestedShot)bodyMode.view='list';
  initialIntentConsumed=true;
  renderAll();
  announce(state.disk.doc
    ? `已载入落盘版本 ${state.disk.revision}。`
    : state.disk.revision === 0 ? '已载入首存基线（尚无草稿）。' : '已载入（草稿暂不可用，只读展示）。');
  $('timeline-open').hidden = !timeline.close;
  if(requestedShot&&!exact)announce('关联镜头不在当前草稿中，已返回分镜列表。',true);
  const focusedIntent=['#plan','#prepare','#first-frame','#generation','#review'].includes(intent)||Boolean(requestedShot);
  if (!$('timeline-open').hidden && (routeLocation.hash === '#timeline' || (!focusedIntent&&matchMedia('(min-width: 1000px) and (min-height: 700px)').matches))) timeline.open(false);
  const ticket = resetTimelineData();
  const assetsLoading=loadAssets(ticket);
  if(firstVisit&&intent==='#plan'&&!requestedShot&&canPlan())$('plan-shots').click();
  else if(exact&&['#prepare','#first-frame'].includes(intent)){
    const key=state.selectedKey;
    void assetsLoading.then(()=>{
      if(ticket!==timelineDataEpoch||key!==state.selectedKey||host.querySelector('dialog[open]')||timelineOpen()||formDirty()||(phoneMedia.matches&&bodyMode.view!=='detail'))return;
      if(canBind(currentShot()))startBinding(currentShot(),{openGeneration:intent==='#first-frame'});
      else announce('当前镜头不可绑定画面，请核对镜头锁定或草稿状态。',true);
    });
  }else if(exact&&['#generation','#review'].includes(intent)){
    const panel=intent==='#review'?$('shot-review').querySelector('details.sb-review'):$('shot-generation');
    if(panel&&!panel.hidden)revealShotPanel(panel);
  }
  void loadTimeline(ticket);
  if (LIVE_AI || AI_DEMO) void initAi();
}

let timelineDataEpoch = 0;
function resetTimelineData() {
  const ticket = ++timelineDataEpoch;
  state.assets = new Map(); state.assetsReady = false;
  timeline.reset();
  refreshMedia();
  return ticket;
}
async function loadTimeline(ticket) {
  try {
    const data = await api(`/api/projects/${encodeURIComponent(PROJECT_ID)}/timeline`);
    if (ticket !== timelineDataEpoch) return;
    timeline.setProjection(data);
  } catch { if (ticket === timelineDataEpoch) timeline.setError('时间轴数据读取失败，请重读页面。'); }
}

// ── AI 建议面板（本机 CloudCLI 或模拟演示） ────
// 面板只通过 bridge 访问分镜编辑器：选中镜头、锁、脏输入确认、命令通道与状态栏。
// applySuggestionFields 是「带入」的唯一入口：逐条走 applyCommand（edit），与手动
// 保存共用版本推进与撤回历史；任何守护不满足都不改会话。
const AI_FIELD_LABELS = { prompt: '提示词', narration: '旁白' };
let aiNotify = null;
function aiBridge() {
  return {
    selectedShotId: () => currentShot()?.id ?? null,
    shotLocked: () => currentShot()?.locked ?? true,
    saving: () => state.saving,
    readonly: () => readOnlyNow(),
    formDirty,
    confirmDiscard,
    announce,
    sessionRevision: () => state.session.revision, // AI 面板发送时绑定，带入前核对（含撤回与重读）
    // 表单内容签名（输入值 + 参考素材列表，顺序敏感）：AI 面板在「确认放弃」时刻取基线，
    // 执行前比对——确认之后的新输入或参考增删不在授权范围内，不得被旧建议覆盖。
    formSignature: () => JSON.stringify([
      find('f-narration').value,
      find('f-prompt').value,
      find('f-duration').value,
      $('f-ref').value,
      state.refs,
    ]),
    onShotChange: callback => { aiNotify = callback; },
    async applySuggestionFields(shotId, changes) {
      if (state.saving) return { ok: false, error: '其他操作正在进行，请稍候。' };
      const shot = currentShot();
      if (!shot || shot.id !== shotId) return { ok: false, error: `当前选中镜头已不是 ${shotId}。` };
      if (state.readonly) return { ok: false, error: '当前分镜只读，不能带入。' };
      if (shot.locked) return { ok: false, error: `分镜 ${shotId} 已锁定，需显式解锁后才能带入。` };
      // 旧回复不能覆盖新编辑：建议的 before 与当前会话值不一致即拒绝。
      for (const { field, before } of changes) {
        if (shot[field] !== before) {
          return { ok: false, error: `分镜 ${shotId} 的${AI_FIELD_LABELS[field] ?? field}在建议生成后又有新修改，旧建议不能覆盖，请重新发送。` };
        }
      }
      let session = state.session;
      try {
        for (const { field, value } of changes) {
          session = applyCommand(session, { type: 'edit', shotId, field, value, baseRevision: session.revision }).session;
        }
      } catch (error) {
        if (error instanceof WorkbenchEditError) return { ok: false, error: error.message };
        throw error;
      }
      // 待添加编号不属于已确认放弃的编辑字段，重绘后仍留在输入框。
      const pendingRef = $('f-ref').value;
      state.session = session;
      renderAll();
      $('f-ref').value = pendingRef;
      return { ok: true };
    },
  };
}
async function initAi() {
  $('ai-panel').hidden = false;
  if (!LIVE_AI) $('top-note').textContent = 'AI 模拟演示 · 无真实上游 · 建议不自动写入';
  if (!LIVE_AI) $('memory-note').textContent += ' AI 建议面板是隔离演示：仅使用模拟上游与模拟镜头核对，建议需手动带入与手动保存，不会自动写入草稿。';
  try {
    const { initAiPanel } = libs['storyboard-ai'];
    const ready = initAiPanel(aiBridge(), PROJECT_ID, LIVE_AI);
    if (LIVE_AI && routeLocation.hash === '#suggestions') {
      if (phoneMedia.matches) bodyMode.view = 'detail';
      $('ai-intent').focus({preventScroll:true});
      const scroller = host.querySelector(matchMedia('(max-width: 999px)').matches
        ? '.sb-workspace' : '.sb-detail__scroll');
      scroller.scrollTop += $('ai-panel').getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    }
    await ready;
  } catch (error) {
    announce(`AI 面板载入失败：${error.message}`, true);
  }
}

// 素材映射只影响预览与缩略图，失败不阻塞编辑：来源路径始终如实展示在元信息里。
async function loadAssets(ticket) {
  try {
    const body = await api(indexUrl(`/api/projects/${encodeURIComponent(PROJECT_ID)}/assets`));
    if (ticket !== timelineDataEpoch) return;
    state.assets = new Map((Array.isArray(body.assets) ? body.assets : []).map(asset => [asset.path, asset]));
    state.assetsReady = true;
  } catch {
    if (ticket !== timelineDataEpoch) return;
    state.assets = new Map();
    state.assetsReady = false;
    timeline.setError('素材列表读取失败，时间轴媒体不可用，请重读页面。');
  }
  refreshMedia();
  timeline.setAssets(state.assets, state.assetsReady);
}

// 素材到达后只刷媒体相关区域，不重绘表单（避免清掉用户正在输入的内容）。
function refreshMedia() {
  if (!state.session) return;
  renderList();
  syncAddShot();
  const shot = currentShot();
  if (shot) {
    renderMedia(shot);
    renderMeta(shot); renderVersions(shot); $('pick-ref').disabled=!state.assetsReady||state.saving||readOnlyNow()||shot.locked;
  }
}

// ── 事件 ──────────────────────────────────────────────────
let discardResolve = null;
// 覆盖未保存输入/未落盘修改的操作前确认：脏时弹 <dialog>，确认=放弃继续，取消=一切不变。
// force=即使表单不脏也确认（用于会话里有未落盘修改的场景）。
function confirmDiscard(actionLabel, detail, force = false) {
  if (!force && !formDirty()) return Promise.resolve(true);
  return new Promise(resolve => {
    discardResolve = resolve;
    $('discard-detail').textContent = detail ?? `${actionLabel}会用最新会话内容重绘表单，当前镜头未保存的表单输入将放弃。`;
    $('discard').showModal();
  });
}
function settleDiscard(value) {
  if (!discardResolve) return;
  const resolve = discardResolve;
  discardResolve = null;
  $('discard').close();
  resolve(value);
}

// 真实模式 · 独立解锁确认：解锁是向服务端提交的独立命令（文案见 confirmUnlock）。
let unlockResolve = null;
function settleUnlock(value) {
  if (!unlockResolve) return;
  const resolve = unlockResolve;
  unlockResolve = null;
  $('unlock-confirm').close();
  resolve(value);
}

function bind() {
  $('shot-list').addEventListener('click', event => {
    const button = event.target.closest('.sb-shot');
    if (!button || state.saving) return;
    if (timelineOpen()) timeline.selectFromList(button.dataset.rowKey);
    else selectShot(button.dataset.rowKey);
  });
  $('shot-review').addEventListener('click',event=>{
    if(!phoneMedia.matches||timelineOpen())return;const summary=event.target.closest('summary');const panel=summary?.parentElement;
    if(panel?.matches('details.sb-review')&&!panel.open)reviewReturn={key:state.selectedKey,scroll:host.querySelector('.sb-workspace').scrollTop};
  });
  $('shot-review').addEventListener('toggle',event=>{
    const d=event.target;if(!phoneMedia.matches||!d.matches('details.sb-review'))return;
    if(d.open){host.querySelectorAll('#media video,#media audio').forEach(m=>m.pause());if(!timelineOpen())life.requestAnimationFrame(()=>{if(d.open){const sc=host.querySelector('.sb-workspace');const summary=d.querySelector('summary');if(summary&&matchMedia('(max-height:500px) and (orientation:landscape)').matches)sc.scrollTop+=summary.getBoundingClientRect().top-sc.getBoundingClientRect().top;else summary?.scrollIntoView({block:'nearest'});}});}
    else {const ret=reviewReturn;reviewReturn=null;if(ret?.key===state.selectedKey&&!timelineOpen()&&bodyMode.view==='detail')life.requestAnimationFrame(()=>{if(!d.open&&ret.key===state.selectedKey&&!timelineOpen())host.querySelector('.sb-workspace').scrollTop=ret.scroll;});}
  },true);
  $('back-to-list').addEventListener('click', () => {
    closeMobileReview();bodyMode.view = 'list'; // 返回列表层不动数据，输入自然保留
    $('shot-list').querySelector(`[data-row-key="${CSS.escape(state.selectedKey ?? '')}"]`)?.focus();
  });
  $('editor').addEventListener('submit', onSave);
  $('fields').addEventListener('input', updateFormState);
  $('toggle-lock').addEventListener('click', onToggleLock);
  $('move-up').addEventListener('click', () => onMove(-1));
  $('move-down').addEventListener('click', () => onMove(1));
  $('ref-add').addEventListener('click', onAddRef);
  $('pick-ref').addEventListener('click',()=>{ $('ref-search').value=''; renderPicker(); $('ref-dialog').showModal(); $('ref-search').focus(); });
  $('ref-search').addEventListener('input',renderPicker);
  $('ref-close').addEventListener('click',()=>$('ref-dialog').close());
  $('versions').addEventListener('toggle',()=>{if ($('versions').open && currentShot()) renderVersions(currentShot());});

  $('refs-list').addEventListener('click', onRefsClick);
  $('ref-links-list').addEventListener('click', event => {
    const button = event.target.closest('button[data-row-key]');
    if (button) selectShot(button.dataset.rowKey);
  });
  $('discard-confirm').addEventListener('click', () => settleDiscard(true));
  $('discard-cancel').addEventListener('click', () => settleDiscard(false));
  $('discard').addEventListener('cancel', event => { event.preventDefault(); settleDiscard(false); });
  $('unlock-ok').addEventListener('click', () => settleUnlock(true));
  $('unlock-cancel').addEventListener('click', () => settleUnlock(false));
  $('unlock-confirm').addEventListener('cancel', event => { event.preventDefault(); settleUnlock(false); });
  $('reread').addEventListener('click', () => {
    if (MODE === 'real') return void rereadReal();
    renderAll(); // renderForm 同步最新值并把表单重新绑定到当前版本
    announce('已重读最新版本：表单已同步，未保存的输入已放弃。');
  });
  $('load-retry').addEventListener('click', () => {
    if (MODE === 'real') void initReal();
  });
  $('simulate-conflict').addEventListener('click', onSimulateConflict);
  $('undo').addEventListener('click', async () => {
    if (!state.session || state.session.history.length === 0) return;
    if (MODE === 'real' && (state.saving || readOnlyNow())) return; // 按钮已禁用，防御
    if (!(await confirmDiscard('撤回'))) return;
    run({ type: 'undo', baseRevision: state.session.revision }, applied =>
      MODE === 'real' ? `已撤回：${applied.undone}（仅内存，点「保存草稿」落盘）。` : `已撤回：${applied.undone}。`);
  });
  listen(window,'beforeunload', event => {
    if (!state.session) return;
    const dirty = MODE === 'real'
      ? state.saving || formDirty() || unsavedDiffCount() > 0
      : formDirty() || diffShots(state.originalDoc.shots, state.session.doc.shots).length > 0;
    if (dirty) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

async function selectShot(key) {
  if (state.saving) return; // 请求在途冻结一切交互，防止回执重绘覆盖中途输入
  if (shotIndexByKey(key) === -1) return; // 未知行键（空列表或已重建）不响应
  const switched = key !== state.selectedKey;
  if (switched) {
    if (!(await confirmDiscard('切换镜头'))) return; // 取消：选中、版本、输入全部保留
    const hadInput = formDirty();
    closeMobileReview();state.selectedKey = key;
    renderAll();
    if (hadInput) announce('已切换镜头：原镜头未保存的表单输入已放弃。');
    aiNotify?.(); // AI 演示面板：切镜后旧建议不再适用，由面板自行作废准备状态
  }
  if (phoneMedia.matches) {
    bodyMode.view = 'detail';
    // 手机展开时切镜成功（画面片段/编辑此镜）：收起后直接落在新镜表单，入口记录让位；
    // 取消确认时不会走到这里，编辑镜、游标和输入全部保留，仍在原播放位置。
    if (timelineOpen()) {
      timelineEntry = {scroller: host.querySelector('.sb-workspace'), scroll: 0, focus: $('back-to-list')};
    }
    if (switched) host.querySelector('.sb-workspace').scrollTop = 0;
    // Move the existing return control before focusing it; the observer can
    // otherwise reparent the already-focused node and drop keyboard focus.
    updateMobileNav();
    $('back-to-list').focus();
  } else if (switched) {
    $('shot-list').querySelector(`[data-row-key="${CSS.escape(state.selectedKey ?? '')}"]`)?.focus();
  }
}

// 表单相对当前会话是否有未保存的输入（f-ref 是待添加缓冲，不算脏）。
// Unedited display rounding must never turn a narration edit into a timing edit.
function readDuration(raw, original) {
  return raw === displaySeconds(original) ? original : Number(raw);
}
function formDirty() {
  const shot = currentShot();
  if (!shot) return false;
  const durRaw = $('f-duration').value.trim();
  const duration = readDuration(durRaw,shot.duration);
  return $('f-narration').value !== shot.narration
    || $('f-prompt').value !== shot.prompt
    || (durRaw !== '' && duration !== shot.duration)
    || !arrayEq(state.refs, shot.referenceIds);
}

function showSaveError(message,field=null){
  showFormError(message);announce(message,true);
  if(phoneMedia.matches&&(timelineOpen()||bodyMode.view!=='detail')){
    if(timelineOpen())timeline.close();
    bodyMode.view='detail';
  }
  life.requestAnimationFrame(()=>{if(field&&!field.disabled)field.focus();else $('form-error').scrollIntoView({block:'nearest'});});
}
function onSave(event) {
  event.preventDefault();
  if (!state.session||state.saving||state.lastConflict) return;
  clearFormError();
  const shot = currentShot();
  if(!shot && MODE==='real' && !readOnlyNow() && needPersist()){void persist('已保存空草稿，');return;}
  if (!shot) { announce('当期没有可编辑的分镜镜头，请先补齐工程分镜后重读。', true); return; }
  // 锁定镜头不能改字段；但真实模式下锁定本身要经「保存草稿」落盘，无新输入时允许保存。
  if (shot.locked && formDirty()) { showSaveError('分镜已锁定：需显式解锁后才能编辑。'); return; }
  if (readOnlyNow()) { showSaveError('当前只读，保存已停用。'); return; }
  // 表单绑定打开时版本：他处修改后拒绝保存，输入保留，提示重读。
  if (state.session.revision !== state.formRevision) {
    showSaveError(`此镜在表单打开后又有新修改（表单基于版本 ${state.formRevision}，当前版本 ${state.session.revision}）。当前输入已保留，请核对后点击「重读最新」再保存。`);
    return;
  }
  const narration = $('f-narration').value;
  const prompt = $('f-prompt').value;
  const durRaw = $('f-duration').value.trim();
  let duration = shot.duration;
  if (durRaw !== '') {
    duration = readDuration(durRaw,shot.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      showSaveError('目标时长必须是正数（秒），例如 4.5。',$('f-duration'));
      return;
    }
  }
  if (state.refs.some(id => id.trim() === '') || new Set(state.refs).size !== state.refs.length) {
    showSaveError('参考素材编号不能为空或重复。');
    return;
  }
  const changes = [];
  if (narration !== shot.narration) changes.push(['narration', narration]);
  if (prompt !== shot.prompt) changes.push(['prompt', prompt]);
  if (durRaw !== '' && duration !== shot.duration) changes.push(['duration', duration]);
  if (!arrayEq(state.refs, shot.referenceIds)) changes.push(['referenceIds', [...state.refs]]);
  if (!changes.length && !needPersist()) {
    // A complete original may be used without edits; freeze its initial
    // working snapshot on explicit save, never overwrite the original.
    if (MODE === 'real' && state.disk.revision === 0 && state.disk.doc === null) {
      void persist('已建立原稿工作快照，');return;
    }
    announce(MODE === 'real' ? '表单与已落盘内容一致，没有需要保存的修改。' : '表单与当前值一致，没有需要保存的修改。');
    return;
  }
  // 客户端先校验再逐条下发；每条命令都基于上一条的最新版本。失败时不重绘，输入保留。
  let session = state.session;
  try {
    for (const [field, value] of changes) {
      session = applyCommand(session, { type: 'edit', shotId: shot.id, field, value, baseRevision: session.revision }).session;
    }
  } catch (error) {
    handleCommandError(error);
    return;
  }
  state.session = session;
  // 本地命令已应用且与表单输入一致：同步表单绑定版本。磁盘落盘版本只在 PUT 成功后推进；
  // 断线失败后再次点保存不会被版本检查截住，可直接手动重发（不自动重试）。
  state.formRevision = session.revision;
  if (MODE === 'sim') {
    announce(`已保存分镜 ${shot.id} 的修改：${changes.map(([field]) => FIELD_LABELS[field]).join('、')}。`);
    renderAll();
    return;
  }
  const labels = changes.map(([field]) => FIELD_LABELS[field]).join('、');
  void persist(changes.length ? `已保存分镜 ${shot.id} 的修改：${labels}，` : '已保存未落盘修改，');
}

// 真实模式 · 保存落盘：PUT 携带磁盘持久化版本 baseRevision；首存额外回执 sources 指纹。
// 在途期间冻结编辑控件（回执重绘不会覆盖冻结期间的新输入，也防重复提交）；
// 失败一律保留输入与内存修改，不自动覆盖、不自动重试。
async function persist(baseNote) {
  const payload = { baseRevision: state.disk.revision, doc: state.session.doc };
  if (state.disk.revision === 0) payload.sources = state.disk.sources; // 首存回执
  beginBusy('正在保存');
  try {
    const body = await api(DRAFT_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    state.disk.revision = body.version;
    state.disk.doc = body.draft;
    state.writable = body.writable ?? state.writable;
    state.lastConflict = null;
    state.rereadHinted = false;
    renderAll();
    announce(`${baseNote}已落盘为版本 ${body.version}。`);
  } catch (err) {
    // 服务端在错误体里带回最新可写状态（如 write_locked）时合并展示，不让横幅停留在旧状态
    if (err.body?.writable) state.writable = err.body.writable;
    if (err.status === 409) {
      state.lastConflict = { message: err.message, currentVersion: err.body?.currentVersion ?? null };
    }
    renderExceptForm();
    if (err.status === 409) {
      announce(`保存被拒：${err.message} 本页输入与未落盘修改已保留，不会自动覆盖或自动重试；请点击「重读最新」以服务端版本为准，或人工比对后再操作。`, true);
    } else if (readOnlyNow()) {
      announce(`保存未完成：${err.message} 当前已按只读处理，保存已停用；本页输入与未落盘修改已保留，未自动重试。`, true);
    } else {
      announce(`保存未完成：${err.message} 本页输入与未落盘修改已保留，未自动重试；请检查服务与磁盘后再次点击「保存草稿」。`, true);
    }
  } finally {
    endBusy();
  }
}

function onToggleLock() {
  const shot = currentShot();
  if (!shot) return;
  if (MODE === 'real') {
    if (state.saving || readOnlyNow()) return; // 按钮已禁用，防御在途与只读
    if (shot.locked) {
      // 按磁盘锁状态区分：磁盘已锁定 → 独立确认 + 服务端解锁命令；纯本地锁（尚未落盘）
      // → 明确确认后仅本页解锁，不发请求。解锁后都可撤回恢复锁定，再保存落盘。
      const persistedLock = Boolean(state.disk.doc?.shots.find(item => item.id === shot.id)?.locked);
      void (async () => {
        if (!(await confirmDiscard('解锁'))) return;
        if (!(await confirmUnlock(shot.id, persistedLock))) return;
        if (persistedLock) await serverUnlock(shot.id);
        else run({ type: 'unlock', shotId: shot.id, baseRevision: state.session.revision },
          `分镜 ${shot.id} 已解锁（本地，未落盘）。`);
      })();
      return;
    }
    void confirmDiscard('锁定').then(ok => {
      if (!ok) return;
      run({ type: 'lock', shotId: shot.id, baseRevision: state.session.revision },
        `分镜 ${shot.id} 已锁定（未落盘：点「保存草稿」写入草稿）。`);
    });
    return;
  }
  void confirmDiscard('锁定切换').then(ok => {
    if (!ok) return;
    run({ type: shot.locked ? 'unlock' : 'lock', shotId: shot.id, baseRevision: state.session.revision },
      `分镜 ${shot.id} 已${shot.locked ? '解锁' : '锁定'}。`);
  });
}

// 真实模式 · 解锁确认文案按锁的落盘状态区分。
function confirmUnlock(shotId, persistedLock) {
  return new Promise(resolve => {
    unlockResolve = resolve;
    $('unlock-detail').textContent = persistedLock
      ? `将向服务端提交独立解锁命令，立即解除分镜 ${shotId} 的锁定并保存为新版本。如需重新锁定，请之后再执行锁定并保存；本页撤回可恢复锁定状态（需再保存落盘）。`
      : `分镜 ${shotId} 的锁定尚未保存到磁盘：确认后仅在本页解锁，不向服务端发送请求。撤回可恢复锁定；点「保存草稿」可把当前状态落盘。`;
    $('unlock-confirm').showModal();
  });
}

// 真实模式 · 独立解锁（磁盘已锁定的镜头）：在途冻结控件，服务端先解锁落盘
//（携带磁盘持久化版本），成功后才同步内存会话；失败保留输入，不自动重试。
async function serverUnlock(shotId) {
  beginBusy('正在解锁');
  try {
    const body = await api(DRAFT_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'unlock', shotId, confirmed: true, baseRevision: state.disk.revision }),
    });
    const result = applyCommand(state.session, { type: 'unlock', shotId, baseRevision: state.session.revision });
    state.session = result.session;
    state.formRevision = result.session.revision;
    state.disk.revision = body.version;
    state.disk.doc = body.draft;
    state.writable = body.writable ?? state.writable;
    state.lastConflict = null;
    renderAll();
    announce(`分镜 ${shotId} 已解锁并落盘为版本 ${body.version}。`);
  } catch (err) {
    if (err instanceof WorkbenchEditError) {
      // 防御分支：磁盘已解锁但内存同步失败，本页状态不可信，给人工重读入口
      state.rereadHinted = true;
      renderExceptForm();
      announce(`解锁已在服务端完成，但本页会话同步失败：${err.message} 请「重读最新」后再编辑。`, true);
    } else {
      if (err.body?.writable) state.writable = err.body.writable;
      if (err.status === 409) {
        state.lastConflict = { message: err.message, currentVersion: err.body?.currentVersion ?? null };
      }
      renderExceptForm();
      if (err.status === 409) {
        announce(`解锁未完成：${err.message} 本页锁定状态未变，不会自动重试；请点击「重读最新」后再解锁。`, true);
      } else if (readOnlyNow()) {
        announce(`解锁未完成：${err.message} 当前已按只读处理，解锁已停用；本页锁定状态未变。`, true);
      } else {
        announce(`解锁未完成：${err.message} 本页锁定状态未变，请检查服务后重试。`, true);
      }
    }
  } finally {
    endBusy();
  }
}

function onMove(direction) {
  const shot = currentShot();
  if (!shot) return;
  if (state.saving || readOnlyNow()) return; // 按钮已禁用，防御在途与只读
  const toIndex = currentIndex() + direction;
  void confirmDiscard('排序').then(ok => {
    if (!ok) return;
    run({ type: 'move', shotId: shot.id, toIndex, baseRevision: state.session.revision },
      `已把分镜 ${shot.id} 移到第 ${toIndex + 1} 位。`);
  });
}

function onAddRef() {
  const input = $('f-ref');
  const id = input.value.trim();
  clearFormError();
  if (!id) { showFormError('请输入要添加的参考素材编号。'); return; }
  if (state.refs.includes(id)) { showFormError(`参考素材 ${id} 已在列表中。`); return; }
  state.refs.push(id);
  input.value = '';
  renderRefs();
  updateFormState();
}

// 参考素材 chip：点击编号反查关联镜头，× 移除。
function onRefsClick(event) {
  const remove = event.target.closest('.sb-ref__remove');
  if (remove) {
    state.refs.splice(Number(remove.dataset.index), 1);
    clearFormError();
    renderRefs();
    updateFormState();
    return;
  }
  const find = event.target.closest('.sb-ref__find');
  if (find) showRefLinks(find.dataset.refId);
}

// 反查按当前会话计算：同一素材编号关联一或多镜，可点击跳转（跳转走同一输入保护）。
// 重号/缺号行按行键跳转，保证落到被点击的那一条。
function showRefLinks(refId) {
  const links = state.session.doc.shots
    .map((shot, index) => ({ shot, key: rowKeyOf(shot, index) }))
    .filter(({ shot }) => shot.referenceIds.includes(refId));
  const panel = $('ref-links');
  panel.hidden = false;
  $('ref-links-hint').textContent = `素材 ${refId} 按当前会话关联 ${links.length} 个镜头：`;
  const list = $('ref-links-list');
  list.textContent = '';
  if (!links.length) {
    list.append(el('li', 'sb-refs__empty', '仅表单中的未保存输入，尚未关联任何镜头'));
    return;
  }
  for (const { shot, key } of links) {
    const li = el('li');
    const button = el('button', 'btn btn--ghost ui-press sb-ref-link',
      key === state.selectedKey ? `${shot.id || '（缺编号）'}（当前）` : shot.id || '（缺编号）');
    button.type = 'button';
    button.dataset.rowKey = key;
    li.append(button);
    list.append(li);
  }
}

// 真实模式 · 重读：以服务端最新内容重建本页（放弃未落盘修改），先经确认；
// GET 在途同样冻结控件，防止重建回执覆盖飞行中的输入。
async function rereadReal() {
  if (state.saving) return; // 其他请求在途时不接受重读，避免读到提交前快照盖掉回执
  const dirty = formDirty() || unsavedDiffCount() > 0;
  if (dirty && !(await confirmDiscard('重读', '重读会以服务端最新版本重建本页：未落盘的内存修改与表单输入都会放弃。', true))) return;
  beginBusy('正在重读');
  const ticket = resetTimelineData();
  // 文案在 applyDraftResponse 之后按最新落盘状态取值（旧值会在重建前求值）
  const rebuild = body => {
    applyDraftResponse(body);
    applyModeChrome();
    renderAll();
    announce(state.readonly ? '已重读服务端内容：分镜缺号或重号，只读展示，未落盘修改已放弃。'
      : state.disk.doc ? `已重读服务端内容：现在基于落盘版本 ${state.disk.revision}，未落盘修改已放弃。`
      : state.disk.revision === 0 ? '已重读服务端内容：草稿已不存在，回到首存基线（版本 0），未落盘修改已放弃。'
      : '已重读服务端内容：草稿暂不可用，只读展示，未落盘修改已放弃。');
    void loadAssets(ticket);
    void loadTimeline(ticket);
    aiNotify?.(); // 重读重建会话并重置选中：AI 面板旧建议随之作废，不得复用
  };
  try {
    rebuild(await api(DRAFT_URL));
  } catch (err) {
    // 草稿被外部删除等 404 附快照场景：同样重建，回到首存基线或只读展示
    if (err.status === 404 && err.body?.storyboard) rebuild(err.body);
    else { timeline.setError('重读失败，时间轴数据未更新，请重试。'); announce(`重读失败：${err.message} 分镜内容未变，时间轴数据已清空。`, true); }
  } finally {
    endBusy();
  }
}

// 模拟旧版本冲突：假装此镜在其他窗口被修改并推进一个版本（仅本页内存，不重绘表单）。
function onSimulateConflict() {
  const shot = currentShot();
  if (!shot) return;
  if (shot.locked) {
    announce(`模拟未生效：分镜 ${shot.id} 已锁定，需显式解锁后才能模拟他处修改。`, true);
    return;
  }
  state.simCount += 1;
  try {
    const result = applyCommand(state.session, {
      type: 'edit', shotId: shot.id, field: 'prompt',
      value: `来自其他窗口的提示词修改（第 ${state.simCount} 次）`,
      baseRevision: state.session.revision,
    });
    state.session = result.session;
    renderExceptForm();
    announce(`已模拟他处修改：分镜 ${shot.id} 的提示词已更新到版本 ${state.session.revision}，表单仍基于版本 ${state.formRevision}。`);
  } catch (error) {
    handleCommandError(error);
  }
}

// ── 命令执行与状态文案 ────────────────────────────────────
function announce(message, isError = false) {
  $('status').textContent = message;
  $('status').title=message;
  $('status').classList.toggle('is-error', isError);
}
function handleCommandError(error) {
  if (error instanceof WorkbenchEditError) announce(`操作未生效：${error.message}`, true);
  else throw error;
}
// 执行一条命令：成功则替换会话并重绘，失败则只更新状态文案、保留原输入。
function run(command, note) {
  try {
    const result = applyCommand(state.session, command);
    state.session = result.session;
    if(currentIndex()<0) state.selectedKey=state.session.doc.shots.length?rowKeyOf(state.session.doc.shots.at(-1),state.session.doc.shots.length-1):null;
    renderAll();
    announce(typeof note === 'function' ? note(result.applied) : note);
    return true;
  } catch (error) {
    handleCommandError(error);
    return false;
  }
}

// 可撤回步数：从最近一条历史往前数，最近的锁定（lock）是撤回屏障，只数它之后的条目。
function undoableCount() {
  let count = 0;
  for (let i = state.session.history.length - 1; i >= 0; i--) {
    const entry = state.session.history[i];
    if (entry.kind === 'lock' && entry.after) break;
    count++;
  }
  return count;
}
function undoBlocker() {
  for (let i = state.session.history.length - 1; i >= 0; i--) {
    const entry = state.session.history[i];
    if (entry.kind === 'lock' && entry.after) return entry;
  }
  return null;
}

// ── 渲染 ──────────────────────────────────────────────────
async function renderAction(path,preset){
  if(!canExportNow())throw new Error('请先保存当前修改，再导出。');
  return api(`/api/projects/${encodeURIComponent(PROJECT_ID)}/${path}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({baseRevision:state.disk.revision,preset})});
}
function canExportNow() {return MODE==='real' && !!state.disk.revision && !state.saving && !readOnlyNow() && !state.lastConflict && !needPersist() && !formDirty();}
function timelineExportAvailability() {
  const available=canExportNow();
  const b=host.querySelector('[data-timeline-export]');if(b)b.disabled=!available||b.dataset.timelineBlocked==='true';
  const formal=host.querySelector('.timeline-render-open');if(formal)formal.classList.toggle('btn--primary',available&&formal.dataset.timelineBlocked!=='true');
}
function updateTimelineView() {
  const shots=state.session.doc.shots.map((shot,i)=>({...shot,key:rowKeyOf(shot,i)}));
  timeline.update(shots,state.selectedKey,{edits:state.session.doc.timeline,editable:!state.saving && !readOnlyNow() && !state.lastConflict, dirty:needPersist(), canExport:canExportNow()});
}
function editDraft(command,note) {
  if(!state.session || state.saving || readOnlyNow() || state.lastConflict || state.formRevision!==state.session.revision) {announce('当前草稿不可修改，请先核对或重读。',true);return false;}
  // 采用/剪辑是独立命令，不能让正在输入的旁白、时长或引用被重绘抹掉。
  try {const out=applyCommand(state.session,{...command,baseRevision:state.session.revision});state.session=out.session;state.formRevision=out.session.revision;
    renderExceptForm(); refreshMedia(); announce(note); return true;
  } catch(e) {handleCommandError(e);return false;}
}
function renderPicker() {
  const grid=$('ref-grid');grid.replaceChildren();const search=$('ref-search').value.trim().toLocaleLowerCase();
  const found=[...state.assets.values()].filter(a=>a.path.toLocaleLowerCase().includes(search));
  for(const a of found.slice(0,48)){
    const b=el('button','sb-asset-choice'); b.type='button'; b.title=a.path;
    const id=a.path; b.disabled=state.refs.includes(id);
    if(a.kind==='image'){const img=el('img');img.alt='';img.loading='lazy';img.src=previewUrl(a.url,'thumb');b.append(img);}
    else b.append(el('span','sb-asset-type',a.kind==='video'?'▶ 视频':'♫ 音频'));
    b.append(el('strong',null,a.name),el('small',null,b.disabled?'已引用':a.path));
    b.onclick=()=>{if(state.saving||readOnlyNow()||currentShot()?.locked||state.refs.includes(id))return;state.refs.push(id);renderRefs();updateFormState();$('ref-dialog').close();};
    grid.append(b);
  }
  $('picker-count').textContent=found.length>48?`共 ${found.length} 项，先显示 48 项；输入文件名可筛选。`:found.length?`${found.length} 项素材`:'没有匹配的项目素材';
}
function candidateIdsFor(shot) {
  return [...new Set([...shot.candidateIds,...state.candidates.filter(c=>c.shotId===shot.id).map(c=>c.id), ...(shot.adoptedCandidate?[shot.adoptedCandidate.id]:[])])];
}
function renderVersions(shot) {
  const box=$('versions');box.hidden=MODE!=='real';if(box.hidden)return;
  const ids=candidateIdsFor(shot);
  $('version-summary').title=shot.adoptedCandidate?.id??'';
  const adoptedName=shot.adoptedCandidate?.id;
  $('version-summary').textContent=shot.adoptedCandidate?`候选版本 · 已采用 ${adoptedName.startsWith('wb-flow-')?'生成版本':adoptedName}`:ids.length?`候选版本 · ${ids.length} 个 · 使用原稿`:'候选版本 · 尚无候选';
  const host=$('version-grid');releaseMedia(host);host.replaceChildren();if(!box.open)return;
  const entries=[{id:null,source:shot.source},...ids.map(id=>({id,source:state.candidates.find(c=>c.shotId===shot.id && c.id===id)?.source}))];
  for(const c of entries){
    const current=(shot.adoptedCandidate?.id ?? null)===c.id, asset=state.assets.get(`制作/${c.source}`);
    const card=el('div','sb-version');card.classList.toggle('chosen',current);
    card.append(el('strong',null,c.id ?? '原始素材'));
    const origin=state.candidates.find(entry=>entry.shotId===shot.id&&entry.id===c.id)?.generationRevision;
    if(origin)card.append(el('small',null,origin===state.disk.revision?`生成于版本 ${origin}`:`历史候选 · 原版本 ${origin}`));
    const media=el('div','sb-version__media');card.append(media);

    const btn=el('button','btn',current?'正在使用':c.id?'采用此版本':'恢复原稿');btn.type='button';
    btn.dataset.glyph=current?'check':c.id?'check':'undo';btn.disabled=current||state.saving||readOnlyNow()||shot.locked||Boolean(c.id&&!asset);
    btn.onclick=()=>editDraft({type:'adopt',shotId:shot.id,candidate:c.id?{id:c.id,source:c.source}:null},'版本选择已带入草稿，保存后生效；不会改写原媒体。');
    if(asset && asset.kind==='image'){
      const node=el('img');node.alt=c.id??'原稿';node.loading='lazy';node.decoding='async';
      node.onerror=()=>{media.textContent='媒体无法解码';btn.disabled=!!c.id;};
      node.src=thumbUrl(asset.url);media.append(node);
    }else if(asset && asset.kind==='video'){
      const mountThumb=()=>{
        releaseMedia(media);media.replaceChildren();
        const img=el('img');img.alt=c.id??'原稿';img.loading='lazy';img.decoding='async';
        img.onerror=()=>{img.remove();};
        img.src=thumbUrl(asset.url);
        const play=el('button','sb-version__play','▶');play.type='button';play.setAttribute('aria-label',`播放 ${c.id??'原始素材'}`);
        play.onclick=()=>{
          // Enforce single active video player across detail monitor and candidate grid.
          releaseMedia($('media'));
          for(const other of host.querySelectorAll('.sb-version__media')) if(other!==media) other._resetThumb?.();
          releaseMedia(media);media.replaceChildren();
          const video=el('video');video.controls=true;video.playsInline=true;video.preload='auto';
          video.src=watch(video,previewUrl(asset.url),'video','candidate');
          video.onerror=()=>{unwatch(video);media.textContent='媒体无法解码';btn.disabled=!!c.id;};
          media.append(video);
          observePromise(video,video.play()).catch(()=>{});
        };
        media.append(img,play);
      };
      media._resetThumb=mountThumb;
      mountThumb();
    }else media.textContent=!c.source?'未关联媒体':state.assetsReady?'项目中未找到媒体':'正在读取素材';
    card.append(btn);host.append(card);
  }
}
function renderAll() {
  if (!state.session) return;
  renderBanner();
  renderList();
  renderDetail();
  renderDiff();
  renderLog();
  renderStatus();
  updateTimelineView();
}
// 冲突提示等需要保留表单的重绘：列表、差异、版本与徽标刷新，表单不动；控件可用性
// 仍按最新状态同步（如 403 降级只读后编辑入口立即禁用）。
function renderExceptForm() {
  if (!state.session) return;
  renderBanner();
  renderList();
  renderDiff();
  renderLog();
  renderStatus();
  syncEditingEnabled();
  updateFormState();
  updateTimelineView();
}

// 真实模式状态横幅：冲突指引 → 只读原因 → 首存基线说明，互斥取最要紧的一条。
function renderBanner() {
  const banner = $('state-banner');
  bodyMode.normalWrite=String(MODE==='real'&&state.writable.enabled&&!state.readonly&&!state.lastConflict&&!AI_DEMO&&!LIVE_AI);
  if (MODE !== 'real' || !state.session) { banner.hidden = true; return; }
  let kind = null;
  let text = null;
  if (state.lastConflict) {
    kind = 'danger';
    text = `保存被拒：${state.lastConflict.message}${state.lastConflict.currentVersion != null ? ` 服务端当前版本 ${state.lastConflict.currentVersion}。` : ' '}本页输入已保留，不会自动覆盖或重试；点击「重读最新」以服务端版本为准。`;
  } else if (!state.writable.enabled) {
    kind = 'danger';
    text = `当前只读：${READONLY_REASONS[state.writable.reason] ?? READONLY_REASONS.unknown}`;
  } else if (state.disk.doc === null && state.disk.revision === 0) {
    kind = 'info';
    text = '尚无草稿（版本 0）。首次保存将创建独立草稿，原稿和素材保持不变。';
  }
  banner.hidden = !text;
  if (text) {
    banner.className = `sb-banner sb-banner--${kind}`;
    $('banner-text').textContent = text;
  }
}

$('show-meta').addEventListener('click', () => {
  $('meta').hidden = !$('meta').hidden;
  $('show-meta').setAttribute('aria-expanded', String(!$('meta').hidden));
});
for (const [id, step] of [['prev-shot', -1], ['next-shot', 1]]) {
  $(id).addEventListener('click', async () => {
    const index = currentIndex() + step;
    const shot = state.session?.doc.shots[index];
    if (!shot) return;
    await selectShot(rowKeyOf(shot, index));
    if (!$(id).disabled) $(id).focus({preventScroll:true});
  });
}

function renderDetail() {
  const idx = currentIndex(), total = state.session.doc.shots.length;
  const shot = state.session.doc.shots[idx];
  $('prev-shot').disabled = idx <= 0;
  $('next-shot').disabled = idx < 0 || idx >= total - 1;
  $('shot-position').textContent = idx < 0 ? '暂无镜头' : `${idx + 1} / ${total} · ${displayShot(shot,idx)}`;
  $('shot-range').textContent = !shot || shot.end <= shot.start ? shot?.draftAdded ? `草稿 ${displaySeconds(shot.duration)} 秒` : '时间未知' : `原稿 ${displaySeconds(shot.start)} – ${displaySeconds(shot.end)} 秒`;
  if (!shot) return renderEmptyDetail();
  $('detail-title').textContent = displayShot(shot,idx);
  editorTitle.textContent = `编辑 ${displayShot(shot,idx)}`;
  renderMedia(shot);
  renderMeta(shot); renderVersions(shot);
  renderForm(shot);
}

// 空列表详情：清掉旧媒体/元信息/表单值，只留空态说明与恢复入口（重读/返回素材库）。
function renderEmptyDetail() {
  $('versions').hidden=true;
  generation?.update(null);
  review?.update(null);
  $('detail-title').textContent = '（无分镜）';
  editorTitle.textContent = '编辑镜头';
  const media = $('media');
  releaseMedia(media);
  releaseMedia($('version-grid'));
  media.className = 'sb-media sb-media--missing';
  media.replaceChildren(icon('#i-image-off'), el('span', undefined, '当期没有可编辑的分镜镜头'));
  $('meta').replaceChildren();
  $('f-narration').value = '';
  $('f-prompt').value = '';
  $('f-duration').value = '';
  $('duration-hint').hidden = true;
  state.refs = [];
  renderRefs();
  $('f-ref').value = '';
  $('ref-links').hidden = true;
  $('lock-note').hidden = true;
  const lockButton = $('toggle-lock');
  lockButton.textContent = '';
  lockButton.append(icon('#i-lock'), textNode('锁定'));
  clearFormError();
  syncEditingEnabled();
  updateFormState();
}

function isShotSource(asset){
  return Boolean(asset && ['image','video'].includes(asset.kind) &&
    asset.path.startsWith('制作/assets/') && /\.(?:png|jpe?g|webp|mp4|mov|webm)$/i.test(asset.path));
}
function isOrdinaryShotSource(asset){return isShotSource(asset)&&!asset.firstFrame;}
function hasShotSource(){return [...state.assets.values()].some(isOrdinaryShotSource);}
function canPlan(){return MODE==='real'&&!!state.session&&!readOnlyNow()&&!state.saving&&!state.lastConflict;}
function canBind(shot){return canPlan()&&shot?.draftAdded&&!shot.locked&&!shot.adoptedCandidate&&!state.disk.doc?.shots.find(s=>s.id===shot.id)?.adoptedCandidate;}
function syncBinding(){const b=$('bind-source');if(b)b.disabled=!canBind(currentShot());}
function nextUnbound(){return state.session?.doc.shots.find(s=>!s.source&&canBind(s));}
function syncSaveAndNext(){
  const b=$('save'),dirty=needPersist()||formDirty(),shot=currentShot();
  b.disabled=state.saving||readOnlyNow()||!!state.lastConflict||(!shot&&!dirty)||(MODE==='sim'&&shot?.locked);
  b.classList.toggle('btn--primary',(dirty||MODE==='real'&&state.disk.revision===0&&!!shot)&&!b.disabled);
  b.textContent=state.saving&&state.busyLabel==='正在保存'?'保存中…':'保存草稿';
  b.setAttribute('aria-busy',String(state.saving&&state.busyLabel==='正在保存'));
  const prepare=$('prepare-next');prepare.hidden=!canPlan()||dirty||!nextUnbound();prepare.disabled=!canPlan();
  $('plan-shots').classList.toggle('btn--primary',!dirty&&prepare.hidden);
}
function syncAddShot(){
  syncSaveAndNext();
  $('plan-shots').hidden=MODE!=='real'||readOnlyNow();
  $('plan-shots').disabled=!canPlan();
  syncBinding();
  $('add-shot').hidden=MODE!=='real'||readOnlyNow();
  $('add-shot').disabled=readOnlyNow()||state.saving||!state.assetsReady||!!state.lastConflict||!hasShotSource();
}
$('prepare-next').onclick=async()=>{
  if(!canPlan()||formDirty()||needPersist())return;
  const next=nextUnbound();if(!next)return;
  await selectShot(next.id);
  if(currentShot()?.id===next.id&&canBind(currentShot()))startBinding(currentShot());
};
$('plan-shots').onclick=()=>{
  if(!canPlan())return;
  const revision=state.session.revision;
  const fresh=()=>canPlan()&&state.session.revision===revision;
  openPlanning({canEdit:fresh,append:async shots=>{
    if(!fresh()||!await confirmDiscard('加入剧本分镜')||!fresh())return false;
    try{
      const position=state.session.doc.shots.length;
      const out=applyCommand(state.session,{type:'insertMany',shots,toIndex:position,baseRevision:revision});
      state.session=out.session;state.selectedKey=rowKeyOf(shots[0],position);state.formRevision=out.session.revision;renderAll();
      if(phoneMedia.matches)bodyMode.view='list';
      announce('已追加 '+shots.length+' 个待准备镜头，保存后保留。');return true;
    }catch(e){handleCommandError(e);throw e;}
  }});
};
function startBinding(shot,{openGeneration=false}={}){
  if(!canBind(shot))return;
  const revision=state.session.revision,key=state.selectedKey;
  const fresh=()=>canBind(currentShot())&&state.selectedKey===key&&state.session.revision===revision;
  const generationReady=()=>fresh()&&canExportNow()&&state.disk.doc?.shots.some(s=>s.id===shot.id&&s.draftAdded&&!s.locked&&!s.adoptedCandidate);
  const generationReason=()=>!fresh()?'当前镜头已变化，请重新打开。':'先保存当前草稿，再核对首帧生成。';
  openSourceBinding({shot,initialGeneration:openGeneration,assets:()=>[...state.assets.values()].filter(isShotSource),canEdit:fresh,
    firstFrame:{projectId:PROJECT_ID,revision:state.disk.revision,savedShot:state.disk.doc?.shots.find(s=>s.id===shot.id)??shot,
      api,canGenerate:generationReady,reason:generationReason,reloadAssets:()=>loadAssets(timelineDataEpoch)},
    onClose:()=>life.requestAnimationFrame(()=>{if(state.selectedKey===key&&!host.querySelector('dialog[open]'))$('bind-source')?.focus({preventScroll:true});}),
    importMedia:async file=>{
      if(!fresh())throw Error('镜头已变化，请重新打开。');
      if(file.size>100*1024*1024)throw Error('文件超过 100 MiB。');
      await api('/api/projects/'+encodeURIComponent(PROJECT_ID)+'/assets/import?name='+encodeURIComponent(file.name),{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file});
      await loadAssets(timelineDataEpoch);
      return '制作/assets/'+file.name;
    },
    bind:async source=>{
      if(!fresh())throw Error('镜头已变化，请重新打开。');
      return editDraft({type:'bindSource',shotId:shot.id,source},source?'已绑定画面，保存后生效。':'已解除画面绑定。');
    }});
}
$('add-shot').onclick=async()=>{
  if($('add-shot').disabled||!state.session)return;
  const picker=$('shot-source');picker.replaceChildren();
  for(const asset of state.assets.values()){
    if(!isOrdinaryShotSource(asset))continue;
    const option=el('option',null,asset.name);option.value=asset.path;picker.append(option);
  }
  $('confirm-add-shot').disabled=!picker.options.length;
  $('add-shot-status').textContent=picker.options.length?'':'暂无可用图片或视频，请先返回素材库导入。';
  $('shot-duration').value='4';$('add-shot-dialog').showModal();
};
$('cancel-add-shot').onclick=()=>$('add-shot-dialog').close();
$('add-shot-form').onsubmit=async e=>{
  e.preventDefault();
  if($('add-shot').disabled||!state.session)return;
  const asset=state.assets.get($('shot-source').value),duration=$('shot-duration').valueAsNumber;
  if(!isOrdinaryShotSource(asset)||!(duration>=.2&&duration<=86400))return;
  // Do not discard the form being edited on another shot. Close the picker first for the native confirmation.
  $('add-shot-dialog').close();
  if(!await confirmDiscard('添加镜头'))return;
  const id='shot-new-'+uid();
  const shot={id,source:asset.path.slice('制作/'.length),start:0,end:0,duration,captionTexts:[],candidateIds:[],referenceIds:[],narration:'',prompt:'',locked:false,draftAdded:true};
  try{
    const position=currentIndex()<0?state.session.doc.shots.length:currentIndex()+1;
    const result=applyCommand(state.session,{type:'insert',shot,toIndex:position,baseRevision:state.session.revision});
    state.session=result.session;state.selectedKey=rowKeyOf(shot,position);state.formRevision=result.session.revision;
    renderAll();
    if(phoneMedia.matches){bodyMode.view='detail';}
    if($('timeline').hidden===false)timeline.selectFromList(state.selectedKey);
    announce('已添加镜头，保存后保留草稿。');
  }catch(error){handleCommandError(error);}
};
function renderList() {
  const { doc } = state.session;
  $('list-title').textContent = `${doc.projectId}`;
  $('shot-count').textContent = `${doc.shots.length} 个镜头`;
  updateMobileNav();
  const list = $('shot-list');
  list.textContent = '';
  if (!doc.shots.length) {
    const empty=el('li','sb-empty sb-plan-empty');
    if(canPlan()){empty.append(icon('#i-image-off'),el('strong','','还没有分镜镜头'),el('span','','先写分镜，或返回素材库准备画面。'));}
    else empty.append(el('span','','当期没有分镜镜头。请返回素材库或重读最新。'));
    list.append(empty);
    return;
  }
  doc.shots.forEach((shot, index) => {
    const key = rowKeyOf(shot, index);
    const li = el('li');
    const button = el('button', 'sb-shot ui-press ui-press--surface');
    button.type = 'button';
    button.dataset.id = shot.id;
    button.dataset.rowKey = key;
    if (key === state.selectedKey) button.setAttribute('aria-current', 'true');
    const thumb = el('span', 'sb-thumb');
    const art = MODE === 'sim' ? shotArt(shot) : shotThumbReal(shot);
    if (art) thumb.append(art);
    else {
      thumb.classList.add(shot.draftAdded&&!shot.source&&!shot.adoptedCandidate?'sb-thumb--planning':'sb-thumb--missing');
      thumb.append(icon('#i-image-off'), el('span', 'visually-hidden', '无来源，无画面'));
    }
    const order = el('span', 'sb-shot__order', String(index + 1));
    const body = el('span', 'sb-shot__body');
    body.append(
      el('span', 'sb-shot__id', displayShot(shot,index)),
      el('span', 'sb-shot__sub',
        `${shot.duration === 0 ? '未知时长' : `${displaySeconds(shot.duration)} 秒`} · ${candidateIdsFor(shot).length ? candidateIdsFor(shot).join('、') : shot.source?.split('/').pop() || (shot.draftAdded ? (shot.prompt||shot.narration||'待准备') : '无来源')}`),
    );
    const flags = el('span', 'sb-shot__flags');
    for (const item of shotBadges(shot)) flags.append(badge(item));
    body.append(flags);
    button.append(thumb, order, body);
    li.append(button);
    list.append(li);
  });
}

function shotBadges(shot) {
  const badges = [];
  if (shot.duration === 0) badges.push(['warn', '#i-alert', '未知时长']);
  const hint = sourceHint(shot);
  if (hint) badges.push([shot.draftAdded?'warn':'danger', '#i-alert', hint]);
  if (shot.adoptedCandidate) badges.push(['ok','#i-check', '已采用']);
  if (!candidateIdsFor(shot).length && !(shot.draftAdded&&!shot.source)){
    if(shot.draftAdded&&shot.source&&!hint&&state.assetsReady&&assetOf(shot))badges.push(['ok','#i-check','画面已绑定']);
    else badges.push(['neutral', '#i-image-off', '无候选']);
  }
  if (shot.locked) badges.push(['info', '#i-lock', '已锁定']);
  if (isModified(shot)) badges.push(['ok', '#i-check', '已修改']);
  return badges;
}
const badge = ([kind, iconHref, text]) => {
  const span = el('span', `sb-badge sb-badge--${kind}`);
  span.append(icon(iconHref), textNode(text));
  return span;
};

function mediaDecodeFail(media) {
  if (media.classList.contains('sb-media--missing')) return;
  media.classList.add('sb-media--missing');
  media.querySelectorAll('video, audio').forEach(unwatch);
  media.replaceChildren(icon('#i-image-off'), el('span', undefined, '媒体无法解码：文件可能损坏或格式不受支持。'));
}

// 真实模式预览：按显式 source 路径映射已收录素材；未收录/解码失败如实展示原因。
function renderMediaReal(shot, media) {
  if (!shot.adoptedCandidate && shot.source === null) {
    media.classList.add('sb-media--missing');
    media.append(icon('#i-image-off'), el('span', undefined, `${sourceHint(shot) ?? '来源缺失'}：没有可预览的来源文件`));
    return;
  }
  const asset = assetOf(shot);
  if (!asset) {
    media.classList.add('sb-media--missing');
    media.append(icon('#i-image-off'), el('span', undefined,
      state.assetsReady ? `${shot.source} 未收录到当期素材库，无法预览` : '素材列表暂不可用，无法预览（来源见下方元信息）'));
    return;
  }
  if (asset.kind === 'image') {
    const img = document.createElement('img');
    img.src = previewUrl(asset.url);
    img.alt = `分镜 ${shot.id} 的来源画面`;
    img.addEventListener('error', () => mediaDecodeFail(media));
    media.append(img);
    return;
  }
  if (asset.kind === 'video') {
    const video = document.createElement('video');
    video.src = watch(video, previewUrl(asset.url), 'video', 'shot');
    video.controls = true;
    video.preload = 'metadata';
    video.playsInline = true;
    video.addEventListener('error', () => mediaDecodeFail(media));
    media.append(video);
    return;
  }
  const wrap = el('div', 'sb-media__audio');
  const glyph = el('div', 'sb-media__glyph');
  glyph.append(icon('#i-audio'), el('span', undefined, asset.name));
  const audio = document.createElement('audio');
  audio.src = watch(audio, workspaceUrl(asset.url), 'audio', 'shot');
  audio.controls = true;
  audio.preload = 'metadata';
  audio.addEventListener('error', () => mediaDecodeFail(media));
  wrap.append(glyph, audio);
  media.append(wrap);
}

function renderMedia(shot) {
  const media = $('media');
  releaseMedia(media);
  media.textContent = '';
  media.className = 'sb-media';
  if (timelineOpen()) return;
  if (MODE === 'real') {
    if(shot.draftAdded && !shot.source && !shot.adoptedCandidate){
      media.classList.add('sb-media--planning');
      const holder=el('div','sb-planning-placeholder');holder.append(icon('#i-image-off'),el('strong','','待准备'),el('span','',displaySeconds(shot.duration)+' 秒'));media.append(holder);
    }else renderMediaReal(shot,media);
    if(shot.draftAdded&&!shot.adoptedCandidate){
      const b=el('button','btn '+(shot.source?'sb-source-change':'btn--primary sb-source-bind'),shot.source?'更换画面':'绑定画面');
      b.id='bind-source';b.type='button';b.dataset.glyph='plus';b.disabled=!canBind(shot);b.onclick=()=>startBinding(shot);media.append(b);
    }
    return;
  }
  const art = shotArt(shot);
  if (!art) {
    media.classList.add('sb-media--missing');
    media.append(icon('#i-image-off'), el('span', undefined, `${sourceHint(shot)}：没有可预览的来源文件`));
    return;
  }
  media.append(art, el('span', 'sb-media__note', '样例画面 · 原型未接入真实媒体'));
}

function renderMeta(shot) {
  const { doc } = state.session;
  const index = currentIndex();
  const meta = $('meta');
  meta.textContent = '';
  const addMeta = (term, ...nodes) => {
    meta.append(el('dt', undefined, term));
    const dd = el('dd');
    dd.append(...nodes);
    meta.append(dd);
  };
  const code = value => el('code', undefined, value);
  addMeta('顺序', textNode(`第 ${index + 1} / ${doc.shots.length} 镜`));
  addMeta('编号', code(shot.id));
  addMeta('原始时间', textNode(shot.start === shot.end ? '未知' : `${displaySeconds(shot.start)} 秒 – ${displaySeconds(shot.end)} 秒`));
  addMeta('目标时长', textNode(shot.duration === 0 ? '未知（0 占位）' : `${displaySeconds(shot.duration)} 秒`));
  const hint = sourceHint(shot);
  if (shot.source) {
    const asset = state.assets.get(`制作/${shot.source}`);
    const nodes = [code(shot.source)];
    if (!asset) nodes.push(badge(['orange', '#i-alert', state.assetsReady ? '未收录' : '素材列表不可用']));
    addMeta('来源', ...nodes);
  } else {
    addMeta('来源', badge(['danger', '#i-alert', hint ?? '来源缺失']));
  }
  const ids=candidateIdsFor(shot);
  addMeta('候选', ids.length
    ? textNode(ids.join('、'))
    : badge(['neutral', '#i-image-off', '无候选']));
  addMeta('字幕', textNode(shot.captionTexts.length ? shot.captionTexts.join('；') : '—'));
  if (MODE === 'real') addMeta('反馈', reportControls());
}

function renderRefs() {
  const list = $('refs-list');
  list.textContent = '';
  if (!state.refs.length) {
    list.append(el('li', 'sb-refs__empty', '暂无参考素材'));
    return;
  }
  state.refs.forEach((id, index) => {
    const li = el('li', 'sb-ref');
    const find = el('button', 'sb-ref__find');
    find.type = 'button';
    find.dataset.refId = id;
    find.title = `反查素材 ${id} 关联的镜头`;
    find.textContent = id;
    const remove = el('button', 'sb-ref__remove');
    remove.type = 'button';
    remove.dataset.index = String(index);
    remove.setAttribute('aria-label', `移除参考素材 ${id}`);
    remove.append(icon('#i-close'));
    li.append(find, remove);
    list.append(li);
  });
}

function showFormError(message) {
  $('form-error').textContent = message;
  $('form-error').hidden = false;
}
function clearFormError() {
  $('form-error').hidden = true;
}

// 按当前状态同步可编辑控件。请求在途（saving）一律冻结：回执重绘不会覆盖冻结期间
// 的输入，也杜绝重复提交；只读（降级/服务端 writable）禁写；锁定镜头禁字段但真实
// 模式保留「保存草稿」用于落盘锁定；空列表没有可编辑对象，只保留重读入口。
function syncEditingEnabled() {
  const editPreview = host.querySelector('.timeline-edit');
  if (editPreview) editPreview.disabled = state.saving;
  syncAddShot();
  const shot = currentShot();
  if (!shot) {
    $('fields').disabled = true;
    $('toggle-lock').disabled = true;
    $('move-up').disabled = true;
    $('move-down').disabled = true;
    $('reread').disabled = state.saving;
    return;
  }
  const locked = shot.locked;
  const frozen = state.saving || readOnlyNow();
  $('fields').disabled = locked || frozen;
  $('pick-ref').hidden = MODE !== 'real';
  $('pick-ref').disabled = !state.assetsReady || locked || frozen;
  $('toggle-lock').disabled = frozen;
  const index = currentIndex();
  $('move-up').disabled = frozen || locked || index <= 0;
  $('move-down').disabled = frozen || locked || index === state.session.doc.shots.length - 1;
  $('reread').disabled = state.saving;
}

// 表单从当前会话同步，并重新绑定到该时刻的版本（表单打开时版本）。
function renderForm(shot) {
  state.formRevision = state.session.revision;
  $('f-narration').value = shot.narration;
  $('f-prompt').value = shot.prompt;
  $('f-duration').value = shot.duration === 0 ? '' : displaySeconds(shot.duration);
  $('duration-hint').hidden = shot.duration !== 0;
  state.refs = [...shot.referenceIds];
  renderRefs();
  $('f-ref').value = '';
  $('ref-links').hidden = true;
  clearFormError();
  $('lock-note').hidden = !shot.locked;
  const lockButton = $('toggle-lock');
  lockButton.textContent = '';
  lockButton.append(icon(shot.locked ? '#i-unlock' : '#i-lock'), textNode(shot.locked ? '解锁' : '锁定'));
  syncEditingEnabled();
  updateFormState();
}

// 轻量刷新：不重绘表单，只更新版本绑定徽标、脏徽标与重读按钮。
let generation,readiness,review;
function reviewContext(){
  const shot=currentShot();return shot?{shotId:shot.id,revision:state.disk.revision,canWrite:canExportNow()}:null;
}
function refreshProductionPanels(){
  if(MODE!=='real'||!state.session)return;
  readiness??=createStoryboardReadiness({root:$('production-readiness'),projectId:PROJECT_ID,fetchImpl:workspaceFetch,compactButton:$('compact-progress'),onOpen:openProgress,onEdit:()=>{if(!timelineOpen())$('timeline-open').click();},onSelectShot:async (shotId,nextState)=>{
    if(progressDialog.open)progressDialog.close();
    const index=state.session.doc.shots.findIndex(s=>s.id===shotId);
    if(index<0)return;
    const key=rowKeyOf(state.session.doc.shots[index],index);
    await selectShot(key);
    if(state.selectedKey!==key)return;
    if(nextState==='prepare'&&canBind(currentShot()))startBinding(currentShot());
    else if(['generate','pending','reconcile','review'].includes(nextState)){
      if(timelineOpen())timeline.close();
      const panel=nextState==='review'?$('shot-review').querySelector('details.sb-review'):$('shot-generation');
      if(panel&&!panel.hidden)revealShotPanel(panel);
    }
  }});
  if(state.disk.revision===null||!(state.disk.doc?.shots??state.originalDoc?.shots??[]).length)readiness.clear();
  else void readiness.refresh({revision:state.disk.revision,dirty:needPersist()||formDirty()||state.saving});
  review??=createShotReview($('shot-review'),{projectId:PROJECT_ID,api,getContext:reviewContext,onChanged:()=>{
    if(readiness&&state.disk.revision!==null)void readiness.refresh({revision:state.disk.revision,dirty:needPersist()||formDirty()||state.saving},{force:true});
  }});
  review.update(reviewContext());
}

function generationContext(){
  const shot=currentShot();
  return shot?{shotId:shot.id,revision:state.disk.revision,canWrite:canExportNow()&&!shot.locked,
    canPrepare:canBind(shot)&&!shot.source&&!shot.adoptedCandidate,
    canSave:!readOnlyNow()&&!state.saving&&!state.lastConflict&&(needPersist()||formDirty()||state.disk.revision===0)}:null;
}
function updateShotGeneration(){
  if(MODE!=='real')return;
  generation??=createShotGeneration($('shot-generation'),{projectId:PROJECT_ID,api,getContext:generationContext,onPrepare:()=>{if(generationContext()?.canPrepare)startBinding(currentShot());},
    onSave:()=>{if(generationContext()?.canSave)$('save').click();},onCandidate:candidate=>{
    state.candidates=[...state.candidates.filter(c=>c.id!==candidate.id),candidate];
    void loadAssets(timelineDataEpoch);renderList();if(currentShot())renderVersions(currentShot());
    if(review)void review.refresh();
    if(readiness)void readiness.refresh({revision:state.disk.revision,dirty:needPersist()||formDirty()},{force:true});
  }});
  generation.update(generationContext());
}
function updateFormState() {
  const stale = state.session.revision !== state.formRevision;
  const empty = state.session.doc.shots.length === 0;
  $('form-base').textContent = state.readonly ? '只读展示 · 不能编辑'
    : empty ? '空分镜 · 无可编辑对象'
    : stale ? `表单基于版本 ${state.formRevision} · 当前版本 ${state.session.revision}`
      : `表单基于版本 ${state.formRevision}`;
  $('form-base').classList.toggle('sb-pill--stale', stale && !state.readonly && !empty);
  $('form-dirty').hidden = !formDirty();
  timelineExportAvailability();
  updateShotGeneration();
  syncSaveAndNext();
  refreshProductionPanels();
  // 缺号/重号、草稿损坏与空列表是人工可修复的只读态：保留页内重读入口，修复后无需整页刷新
  const rereadUseful = state.readonly || state.writable.reason === 'draft_unreadable' || empty;
  $('reread').hidden = MODE === 'real'
    ? !(stale || state.lastConflict || state.rereadHinted || rereadUseful)
    : !stale;
  if(MODE==='real')renderStatusReal();
  updateEditShotLine();
}

function renderDiff() {
  const changes = diffShots(baselineShots(), state.session.doc.shots);
  if (!sameFingerprint(state.disk.doc?.timeline,state.session.doc.timeline)) changes.push('时间轴编排已调整');
  const list = $('diff-list');
  list.textContent = '';
  if (state.readonly) {
    $('diff-summary').textContent = '当前分镜缺号或重号，只读展示，没有可编辑内容。';
    return;
  }
  if (!changes.length) {
    $('diff-summary').textContent = MODE !== 'real' ? '与原稿一致，没有修改。'
      : state.disk.doc ? '与已落盘内容一致，没有未落盘修改。' : '与首存基线一致，尚无落盘内容。';
    return;
  }
  $('diff-summary').textContent = MODE === 'real' ? `共 ${changes.length} 处未落盘修改。` : `共 ${changes.length} 处，均为本页内存修改。`;
  for (const change of changes) list.append(el('li', undefined, change));
}

function renderLog() {
  const list = $('log-list');
  list.textContent = '';
  const warnings = state.session.doc.warnings;
  if (!warnings.length) {
    list.append(el('li', undefined, '载入与操作没有产生告警。'));
    return;
  }
  for (const warning of warnings) {
    const li = el('li');
    li.append(icon('#i-alert'), textNode(warning));
    list.append(li);
  }
}

function renderStatus() {
  if (!state.session) return;
  updateEditShotLine();
  if (MODE === 'real') return renderStatusReal();
  const { revision, history } = state.session;
  const undoable = undoableCount();
  const blocker = undoable === 0 && history.length > 0 ? undoBlocker() : null;
  $('revision').textContent = blocker
    ? `版本 ${revision} · 可撤回 0 步（被分镜 ${blocker.shotId} 的锁定挡住，需显式解锁）`
    : `版本 ${revision} · 可撤回 ${undoable} 步`;
  const undo = $('undo');
  undo.disabled = undoable === 0;
  undo.title = blocker ? `撤回被分镜 ${blocker.shotId} 的锁定挡住：请先对该镜显式解锁` : '';
  const dirty = diffShots(state.originalDoc.shots, state.session.doc.shots).length;
  const chip = $('dirty');
  chip.textContent = dirty ? `未保存 ${dirty} 处 · 刷新丢失` : '与原稿一致';
  chip.classList.toggle('sb-dirty--dirty', dirty > 0);
  chip.classList.toggle('sb-dirty--clean', dirty === 0);
}

// 真实模式状态栏：内存版本与磁盘持久化版本分开显示；撤回只看内存历史。
function renderStatusReal() {
  const { revision, history } = state.session;
  const undoable = undoableCount();
  const blocker = undoable === 0 && history.length > 0 ? undoBlocker() : null;
  const empty = state.session.doc.shots.length === 0;
  const rev = state.readonly ? '只读展示（缺号或重号，不能编辑）'
    : empty ? '空分镜 · 无可编辑对象'
    : `内存版本 ${revision} · 落盘版本 ${state.disk.revision ?? '—'} · 可撤回 ${undoable} 步`;
  $('revision').textContent = blocker && !state.readonly && !empty
    ? `${rev}（被分镜 ${blocker.shotId} 的锁定挡住，需显式解锁）`
    : rev;
  const undo = $('undo');
  undo.disabled = state.readonly || readOnlyNow() || state.saving || undoable === 0;
  undo.title = blocker ? `撤回被分镜 ${blocker.shotId} 的锁定挡住：请先对该镜显式解锁` : '';
  const chip = $('dirty');
  const setChip = (text, dirty) => {
    chip.textContent = text;
    chip.classList.toggle('sb-dirty--dirty', dirty);
    chip.classList.toggle('sb-dirty--clean', !dirty);
  };
  if (state.readonly) return setChip('只读 · 不能保存',true);
  if (state.lastConflict) return setChip('版本冲突 · 待重读',true);
  if (state.saving) return setChip((state.busyLabel??'正在保存')+'…',true);
  if (readOnlyNow()) return setChip('只读 · 不能保存',true);
  if (empty) return setChip(needPersist()?'空分镜 · 尚未保存':state.disk.revision>0?'空分镜 · 已落盘版本 '+state.disk.revision:'空分镜',needPersist());
  if (formDirty()) return setChip('未保存输入',true);
  if (state.disk.doc === null && state.disk.revision === 0) return setChip('尚未保存 · 基线版本 0',true);
  if (!state.disk.doc) return setChip('只读 · 落盘内容不可用',true);
  const dirty=unsavedDiffCount();
  setChip(dirty?'未落盘 '+dirty+' 处':'已落盘版本 '+state.disk.revision,dirty>0);
}

try {
  bind();
  if (MODE === 'sim') init();
  else void initReal();
} catch (error) {
  const alertBox = el('p', 'sb-init-error', `分镜样例载入失败：${error.message}`);
  alertBox.setAttribute('role', 'alert');
  host.append(alertBox);
}

return {
  guard(){if(state.saving)return '正在保存或提交，请等待操作结束。';
    if(!state.session)return null;
    return (formDirty()||(MODE==='real'?unsavedDiffCount()>0:diffShots(state.originalDoc.shots,state.session.doc.shots).length>0))?'存在未保存修改，确认离开并放弃？':null;
  },
  dispose(){timelineDataEpoch++;if(discardResolve){discardResolve(false);discardResolve=null;}if(unlockResolve){unlockResolve(false);unlockResolve=null;}readiness?.dispose();review?.destroy();timeline?.dispose?.();releaseMedia(host);}
};

}
