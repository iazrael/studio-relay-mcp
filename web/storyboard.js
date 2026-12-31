// 分镜编辑原型页（第四批 4B1）。数据全部来自本文件的内存样例：buildStoryboard 按
// 显式证据构建分镜，createSession/applyCommand 提供带版本与撤回的编辑会话，diffShots
// 计算与原稿的差异。不请求任何接口、不读写任何文件；刷新或关闭页面即还原为原稿。

import { buildStoryboard } from '../tools/workbench-storyboard.mjs';
import {
  createSession, applyCommand, WorkbenchEditError,
  diffShots, shotFingerprint, sameFingerprint,
} from '../tools/workbench-storyboard-edit.mjs';

// 模拟样例：第 10 期形态（6 镜头、5 条视频记录，缺 V05）。shot-04 无来源键 → 来源
// 不明；shot-05 工程记录显式空来源且无时间 → 缺文件 + 未知时长（0 占位），且无候选。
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
      { id: 'shot-02', source: 'assets/shot-02.mp4', start: 4, end: 8.5 },
      { id: 'shot-03', source: 'assets/shot-03.mp4', start: 8.5, end: 12,
        flow: { prompt: '保留奶牛造型，低机位缓慢推近', duration_seconds: 5, start_frame: 'shot-03-first.png' } },
      { id: 'shot-04', start: 12, end: 15.5 },
      { id: 'shot-05', source: '' },
      { id: 'shot-06', source: 'assets/shot-06.mp4', start: 16, end: 21 },
    ],
  },
  production: { videos: [
    { id: 'V01', shot: 'shot-01' }, { id: 'V02', shot: 'shot-02' }, { id: 'V03', shot: 'shot-03' },
    { id: 'V04', shot: 'shot-04' }, { id: 'V06', shot: 'shot-06' },
  ] },
};

const FIELD_LABELS = { narration: '旁白', prompt: '提示词', duration: '目标时长', referenceIds: '参考素材' };
const $ = id => document.getElementById(id);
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

const state = { session: null, originalDoc: null, selectedId: null, refs: [], sourceHints: new Map() };
const currentShot = () => state.session.doc.shots.find(shot => shot.id === state.selectedId) ?? null;
const currentIndex = () => state.session.doc.shots.findIndex(shot => shot.id === state.selectedId);
const sourceHint = shot => shot.source === null ? state.sourceHints.get(shot.id) ?? '来源缺失' : null;
const isModified = shot => {
  const original = state.originalDoc.shots.find(item => item.id === shot.id);
  return Boolean(original) && !sameFingerprint(shotFingerprint(original), shotFingerprint(shot));
};

function init() {
  const built = buildStoryboard(SAMPLE);
  // 每镜的来源缺失文案只认载入告警，不做二次推断。
  for (const warning of built.warnings) {
    for (const kind of ['缺文件', '来源不明', '来源不可用']) {
      if (warning.startsWith(`${kind}：`)) {
        const id = warning.slice(kind.length + 1).split('（')[0].trim();
        if (id && !state.sourceHints.has(id)) state.sourceHints.set(id, kind);
        break;
      }
    }
  }
  state.session = createSession({ projectId: built.projectId, shots: built.shots, warnings: [...built.warnings] });
  state.originalDoc = state.session.doc; // 会话对象不可变：版本 0 的 doc 即原稿
  state.selectedId = state.session.doc.shots[0]?.id ?? null;
  bind();
  renderAll();
}

// ── 事件 ──────────────────────────────────────────────────
function bind() {
  $('shot-list').addEventListener('click', event => {
    const button = event.target.closest('.sb-shot');
    if (button) selectShot(button.dataset.id);
  });
  $('back-to-list').addEventListener('click', () => {
    document.body.dataset.view = 'list';
    $('shot-list').querySelector(`[data-id="${CSS.escape(state.selectedId)}"]`)?.focus();
  });
  $('editor').addEventListener('submit', onSave);
  $('toggle-lock').addEventListener('click', onToggleLock);
  $('move-up').addEventListener('click', () => onMove(-1));
  $('move-down').addEventListener('click', () => onMove(1));
  $('ref-add').addEventListener('click', onAddRef);
  $('refs-list').addEventListener('click', event => {
    const button = event.target.closest('.sb-ref__remove');
    if (!button) return;
    state.refs.splice(Number(button.dataset.index), 1);
    clearFormError();
    renderRefs();
  });
  $('undo').addEventListener('click', () => {
    run({ type: 'undo', baseRevision: state.session.revision }, applied => `已撤回：${applied.undone}。`);
  });
  window.addEventListener('beforeunload', event => {
    if (diffShots(state.originalDoc.shots, state.session.doc.shots).length > 0) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
}

function selectShot(id) {
  const switched = id !== state.selectedId;
  if (switched) {
    const hadInput = formDirty();
    state.selectedId = id;
    renderAll();
    if (hadInput) announce('切换镜头：上一镜未保存的表单输入已还原。');
  }
  if (window.matchMedia('(max-width: 767px)').matches) {
    document.body.dataset.view = 'detail';
    $('back-to-list').focus();
  } else if (switched) {
    $('shot-list').querySelector(`[data-id="${CSS.escape(state.selectedId)}"]`)?.focus();
  }
}

// 表单相对当前会话是否有未保存的输入（用于切换镜头时的还原提示）。
function formDirty() {
  const shot = currentShot();
  if (!shot) return false;
  const durRaw = $('f-duration').value.trim();
  const duration = Number(durRaw);
  return $('f-narration').value !== shot.narration
    || $('f-prompt').value !== shot.prompt
    || (durRaw !== '' && duration !== shot.duration)
    || !arrayEq(state.refs, shot.referenceIds);
}

function onSave(event) {
  event.preventDefault();
  clearFormError();
  const shot = currentShot();
  if (!shot) return;
  if (shot.locked) { showFormError('分镜已锁定：需显式解锁后才能编辑。'); return; }
  const narration = $('f-narration').value;
  const prompt = $('f-prompt').value;
  const durRaw = $('f-duration').value.trim();
  let duration = shot.duration;
  if (durRaw !== '') {
    duration = Number(durRaw);
    if (!Number.isFinite(duration) || duration <= 0) {
      showFormError('目标时长必须是正数（秒），例如 4.5。');
      return;
    }
  }
  if (state.refs.some(id => id.trim() === '') || new Set(state.refs).size !== state.refs.length) {
    showFormError('参考素材编号不能为空或重复。');
    return;
  }
  const changes = [];
  if (narration !== shot.narration) changes.push(['narration', narration]);
  if (prompt !== shot.prompt) changes.push(['prompt', prompt]);
  if (durRaw !== '' && duration !== shot.duration) changes.push(['duration', duration]);
  if (!arrayEq(state.refs, shot.referenceIds)) changes.push(['referenceIds', [...state.refs]]);
  if (!changes.length) { announce('表单与当前值一致，没有需要保存的修改。'); return; }
  // 客户端先校验再逐条下发；每条命令都基于上一条的最新版本。
  let session = state.session;
  try {
    for (const [field, value] of changes) {
      session = applyCommand(session, { type: 'edit', shotId: shot.id, field, value, baseRevision: session.revision }).session;
    }
  } catch (error) {
    handleCommandError(error);
    renderAll();
    return;
  }
  state.session = session;
  announce(`已保存分镜 ${shot.id} 的修改：${changes.map(([field]) => FIELD_LABELS[field]).join('、')}。`);
  renderAll();
}

function onToggleLock() {
  const shot = currentShot();
  if (!shot) return;
  run({ type: shot.locked ? 'unlock' : 'lock', shotId: shot.id, baseRevision: state.session.revision },
    `分镜 ${shot.id} 已${shot.locked ? '解锁' : '锁定'}。`);
}

function onMove(direction) {
  const shot = currentShot();
  if (!shot) return;
  const toIndex = currentIndex() + direction;
  run({ type: 'move', shotId: shot.id, toIndex, baseRevision: state.session.revision },
    `已把分镜 ${shot.id} 移到第 ${toIndex + 1} 位。`);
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
}

// ── 命令执行与状态文案 ────────────────────────────────────
function announce(message, isError = false) {
  $('status').textContent = message;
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
    renderAll();
    announce(typeof note === 'function' ? note(result.applied) : note);
    return true;
  } catch (error) {
    handleCommandError(error);
    return false;
  }
}

// ── 渲染 ──────────────────────────────────────────────────
function renderAll() { renderList(); renderDetail(); renderDiff(); renderLog(); renderStatus(); }

function shotBadges(shot) {
  const badges = [];
  if (shot.duration === 0) badges.push(['warn', '#i-alert', '未知时长']);
  const hint = sourceHint(shot);
  if (hint) badges.push(['danger', '#i-alert', hint]);
  if (!shot.candidateIds.length) badges.push(['orange', '#i-alert', '无候选']);
  if (shot.locked) badges.push(['info', '#i-lock', '已锁定']);
  if (isModified(shot)) badges.push(['ok', '#i-check', '已修改']);
  return badges;
}
const badge = ([kind, iconHref, text]) => {
  const span = el('span', `sb-badge sb-badge--${kind}`);
  span.append(icon(iconHref), textNode(text));
  return span;
};

function renderList() {
  const { doc } = state.session;
  $('list-title').textContent = `分镜列表 · ${doc.projectId}`;
  $('shot-count').textContent = `${doc.shots.length} 个镜头`;
  const list = $('shot-list');
  list.textContent = '';
  doc.shots.forEach((shot, index) => {
    const li = el('li');
    const button = el('button', 'sb-shot ui-press ui-press--surface');
    button.type = 'button';
    button.dataset.id = shot.id;
    if (shot.id === state.selectedId) button.setAttribute('aria-current', 'true');
    const body = el('span', 'sb-shot__body');
    body.append(
      el('span', 'sb-shot__id', shot.id || '（缺编号）'),
      el('span', 'sb-shot__sub',
        `${shot.duration === 0 ? '未知时长' : `${shot.duration} 秒`} · ${shot.candidateIds.length ? shot.candidateIds.join('、') : '无候选'}`),
    );
    const flags = el('span', 'sb-shot__flags');
    for (const item of shotBadges(shot)) flags.append(badge(item));
    body.append(flags);
    button.append(el('span', 'sb-shot__order', String(index + 1)), body);
    li.append(button);
    list.append(li);
  });
}

function renderMedia(shot) {
  const media = $('media');
  media.textContent = '';
  media.className = 'sb-media';
  if (shot.source === null) {
    media.classList.add('sb-media--missing');
    media.append(icon('#i-alert'), el('span', undefined, `${sourceHint(shot)}：没有可预览的来源文件`));
    return;
  }
  media.append(el('span', 'sb-media__note', '样例占位 · 原型未接入真实媒体'));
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
  addMeta('原始时间', textNode(shot.start === shot.end ? '未知' : `${shot.start} 秒 – ${shot.end} 秒`));
  addMeta('目标时长', textNode(shot.duration === 0 ? '未知（0 占位）' : `${shot.duration} 秒`));
  const hint = sourceHint(shot);
  addMeta('来源', shot.source ? code(shot.source) : badge(['danger', '#i-alert', hint ?? '来源缺失']));
  addMeta('候选', shot.candidateIds.length
    ? textNode(shot.candidateIds.join('、'))
    : badge(['orange', '#i-alert', '无候选']));
  addMeta('字幕', textNode(shot.captionTexts.length ? shot.captionTexts.join('；') : '—'));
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
    const remove = el('button', 'sb-ref__remove');
    remove.type = 'button';
    remove.dataset.index = String(index);
    remove.setAttribute('aria-label', `移除参考素材 ${id}`);
    remove.append(icon('#i-close'));
    li.append(textNode(id), remove);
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

function renderDetail() {
  const { doc } = state.session;
  const shot = currentShot();
  if (!shot) return;
  $('detail-title').textContent = shot.id;
  renderMedia(shot);
  renderMeta(shot);
  // 表单从当前会话同步；锁定时禁用全部编辑输入。
  $('f-narration').value = shot.narration;
  $('f-prompt').value = shot.prompt;
  $('f-duration').value = shot.duration === 0 ? '' : String(shot.duration);
  $('duration-hint').hidden = shot.duration !== 0;
  state.refs = [...shot.referenceIds];
  renderRefs();
  clearFormError();
  const locked = shot.locked;
  $('fields').disabled = locked;
  $('save').disabled = locked;
  $('lock-note').hidden = !locked;
  const lockButton = $('toggle-lock');
  lockButton.textContent = '';
  lockButton.append(icon(locked ? '#i-unlock' : '#i-lock'), textNode(locked ? '解锁' : '锁定'));
  const index = currentIndex();
  $('move-up').disabled = locked || index <= 0;
  $('move-down').disabled = locked || index === doc.shots.length - 1;
}

function renderDiff() {
  const changes = diffShots(state.originalDoc.shots, state.session.doc.shots);
  const list = $('diff-list');
  list.textContent = '';
  if (!changes.length) {
    $('diff-summary').textContent = '与原稿一致，没有修改。';
    return;
  }
  $('diff-summary').textContent = `共 ${changes.length} 处，均为本页内存修改，可逐步撤回。`;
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
  const { revision, history } = state.session;
  $('revision').textContent = `版本 ${revision} · 可撤回 ${history.length} 步`;
  $('undo').disabled = history.length === 0;
  const dirty = diffShots(state.originalDoc.shots, state.session.doc.shots).length;
  const chip = $('dirty');
  chip.textContent = dirty ? `未保存 ${dirty} 处 · 刷新丢失` : '与原稿一致';
  chip.classList.toggle('sb-dirty--dirty', dirty > 0);
  chip.classList.toggle('sb-dirty--clean', dirty === 0);
}

try {
  init();
} catch (error) {
  const alertBox = el('p', 'sb-init-error', `分镜样例载入失败：${error.message}`);
  alertBox.setAttribute('role', 'alert');
  document.body.append(alertBox);
}
