// 制作工作台 · 分镜内存编辑与撤回（第四批第1轮，临时约定样例）。
// 纯函数：不落盘、不接服务、不改入参；session 在共享结构 {projectId, shots, warnings}
// 之上附加 revision（版本号）与 history（撤回历史），每次操作返回新 session。
// 版本比较口径：镜头顺序 + 每镜的锁定、时长与编辑字段（旁白/提示词/参考素材），
// 不含 source/start/end/captionTexts/candidateIds；原始来源与原始时间不可通过任何命令修改。
// 撤回严格 LIFO：普通撤回不得解除锁定（lock 是屏障，解除须显式 unlock）；撤回 unlock 可恢复锁定。
// 解析器对无可用时间的镜头输出 start=end=duration=0 并告警：仅该占位形态允许载入，时长补正后可撤回到未知。

import {validCandidatePath} from './workbench-storyboard.mjs';
import {validateTimelineEdits,assertTimelineLocks} from '../web/timeline-model.mjs';
const DOC_FIELDS = ['projectId', 'shots', 'warnings', 'timeline'];
const SHOT_FIELDS = ['id', 'source', 'start', 'end', 'duration', 'captionTexts', 'narration', 'prompt', 'referenceIds', 'locked', 'candidateIds', 'adoptedCandidate','draftAdded'];
export const EDITABLE_FIELDS = ['narration', 'prompt', 'referenceIds', 'duration'];
const FIELD_LABELS = { narration: '旁白', prompt: '提示词', referenceIds: '参考素材', duration: '时长' };
const COMMAND_FIELDS = {
  edit: ['type', 'shotId', 'field', 'value', 'baseRevision'],
  lock: ['type', 'shotId', 'baseRevision'],
  unlock: ['type', 'shotId', 'baseRevision'],
  move: ['type', 'shotId', 'toIndex', 'baseRevision'],
  adopt: ['type','shotId','candidate','baseRevision'],
  timeline: ['type','value','baseRevision'],
  insert: ['type','shot','toIndex','baseRevision'],
  insertMany: ['type','shots','toIndex','baseRevision'],
  bindSource: ['type','shotId','source','baseRevision'],
  undo: ['type', 'baseRevision'],
};

export class WorkbenchEditError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'WorkbenchEditError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const fail = (code, message, details) => { throw new WorkbenchEditError(code, message, details); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string';
const nonEmpty = value => typeof value === 'string' && value.length > 0;
const nonBlank = value => typeof value === 'string' && value.trim().length > 0;
const stringList = value => Array.isArray(value) && value.every(x => typeof x === 'string');
const second = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const arrayEqual = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const checkFields = (value, allowed, label) => {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail('UNKNOWN_FIELD', `${label}含未知字段：${key}`, { field: key });
  }
};

export const validDraftSource = source => source === null || (validCandidatePath(source) && source.startsWith('assets/') && /\.(?:png|jpe?g|webp|mp4|mov|webm)$/i.test(source));

function validateReferences(value, label) {
  if (!Array.isArray(value)) fail('INVALID_SHAPE', `${label}必须是字符串数组`);
  if (!value.every(x => nonBlank(x))) fail('INVALID_SHAPE', `${label}不能包含空、空白或非字符串编号`);
  if (new Set(value).size !== value.length) fail('INVALID_SHAPE', `${label}存在重复编号`);
}

export function validateShot(raw, { label = '分镜' } = {}) {
  if (!object(raw)) fail('INVALID_SHAPE', `${label}不是对象`);
  checkFields(raw, SHOT_FIELDS, label);
  if (!nonEmpty(raw.id)) fail('INVALID_SHAPE', `${label}的 id 必须是非空字符串`);
  if (raw.source !== null && !nonEmpty(raw.source)) fail('INVALID_SHAPE', `${label} ${raw.id} 的 source 必须是字符串或 null`);
  if (!second(raw.start) || !second(raw.end) || raw.start > raw.end) fail('INVALID_SHAPE', `${label} ${raw.id} 的 start/end 必须是非负秒数且 start ≤ end`);
  if (!(typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration > 0)) {
    // 无可用时间占位：start=end=duration=0 允许载入；有正常区间（start/end 不全为 0）的镜头 duration=0 仍拒绝。
    const placeholder = raw.duration === 0 && raw.start === 0 && raw.end === 0;
    if (!placeholder) fail('INVALID_SHAPE', `${label} ${raw.id} 的 duration 必须是正的有限秒数`);
  }
  if (!stringList(raw.captionTexts) || !stringList(raw.candidateIds)) fail('INVALID_SHAPE', `${label} ${raw.id} 的 captionTexts/candidateIds 必须是字符串数组`);
  if (!text(raw.narration) || !text(raw.prompt)) fail('INVALID_SHAPE', `${label} ${raw.id} 的 narration/prompt 必须是字符串`);
  validateReferences(raw.referenceIds, `${label} ${raw.id} 的 referenceIds`);
  if (typeof raw.locked !== 'boolean') fail('INVALID_SHAPE', `${label} ${raw.id} 的 locked 必须是布尔值`);
  if ('draftAdded' in raw && (raw.draftAdded !== true || !/^shot-new-[a-f0-9-]{36}$/.test(raw.id)
    || !validDraftSource(raw.source) || !(raw.duration>0)
    || raw.start!==0 || raw.end!==0 || raw.captionTexts.length || raw.candidateIds.length))
    fail('INVALID_SHAPE','新增镜头的身份、来源或初始时间无效。');
  if ('adoptedCandidate' in raw) validateCandidate(raw, raw.adoptedCandidate);
  return { ...raw, ...('adoptedCandidate' in raw ? {adoptedCandidate:{...raw.adoptedCandidate}} : {}), captionTexts: [...raw.captionTexts], referenceIds: [...raw.referenceIds], candidateIds: [...raw.candidateIds] };
}

function validateCandidate(shot,c) {
  if (!object(c) || !nonBlank(c.id) || !validCandidatePath(c.source))
    fail('INVALID_SHAPE','候选必须是当前镜头已关联的本地媒体');
  checkFields(c,['id','source'],'采用候选');
}
function checkedTimeline(value,shots) {
  try { return validateTimelineEdits(value,shots); }
  catch(e) { fail('INVALID_SHAPE', e.message); }
}
export function validateDoc(raw) {
  if (!object(raw)) fail('INVALID_SHAPE', '文档不是对象');
  checkFields(raw, DOC_FIELDS, '文档');
  if (!nonEmpty(raw.projectId)) fail('INVALID_SHAPE', 'projectId 必须是非空字符串');
  if (!Array.isArray(raw.shots)) fail('INVALID_SHAPE', 'shots 必须是数组');
  if (!stringList(raw.warnings)) fail('INVALID_SHAPE', 'warnings 必须是字符串数组');
  const seen = new Set();
  const shots = raw.shots.map((item, index) => {
    const shot = validateShot(item, { label: `shots[${index}]` });
    if (seen.has(shot.id)) fail('INVALID_SHAPE', `分镜 id 重复：${shot.id}`);
    seen.add(shot.id);
    return shot;
  });
  return { projectId: raw.projectId, shots, warnings: [...raw.warnings], ...('timeline' in raw ? {timeline:checkedTimeline(raw.timeline,shots)} : {}) };
}

const cloneShot = shot => ({ ...shot, captionTexts: [...shot.captionTexts], referenceIds: [...shot.referenceIds], candidateIds: [...shot.candidateIds] });
const cloneDoc = doc => ({ projectId: doc.projectId, shots: doc.shots.map(cloneShot), warnings: [...doc.warnings], ...(doc.timeline ? {timeline:structuredClone(doc.timeline)} : {}) });
const copyValue = (field, value) => field === 'referenceIds' ? [...value] : value;
const sameValue = (field, a, b) => field === 'referenceIds' ? arrayEqual(a, b) : a === b;

// 版本比较口径：顺序 + 每镜的锁、时长与编辑字段。
export function shotFingerprint(shot) {
  return { id: shot.id, ...(shot.draftAdded ? {source:shot.source} : {}), ...(shot.adoptedCandidate ? {adoptedCandidate: {...shot.adoptedCandidate}} : {}), locked: shot.locked, duration: shot.duration, narration: shot.narration, prompt: shot.prompt, referenceIds: [...shot.referenceIds] };
}
export function shotsFingerprint(shots) { return shots.map(shotFingerprint); }
export function sameFingerprint(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// 对比两份镜头列表，返回面向人的变更描述；只看版本比较口径内的字段。
export function diffShots(before, after) {
  const changes = [];
  const beforeIds = before.map(shot => shot.id);
  const afterIds = after.map(shot => shot.id);
  if (!sameFingerprint(beforeIds, afterIds)) changes.push(`顺序 ${JSON.stringify(beforeIds)} → ${JSON.stringify(afterIds)}`);
  const beforeById = new Map(before.map(shot => [shot.id, shot]));
  for (const shot of after) {
    const prev = beforeById.get(shot.id);
    if (!prev) continue;
    if (shot.draftAdded && prev.source !== shot.source) changes.push('分镜 '+shot.id+' '+(shot.source ? '画面已绑定' : '画面已解绑'));
    if (!sameFingerprint(prev.adoptedCandidate,shot.adoptedCandidate)) changes.push(`分镜 ${shot.id} 采用 ${shot.adoptedCandidate?.id ?? '原始素材'}`);
    if (prev.locked !== shot.locked) changes.push(`分镜 ${shot.id} ${shot.locked ? '锁定' : '解锁'}`);
    if (prev.duration !== shot.duration) changes.push(`分镜 ${shot.id} 时长 ${prev.duration} → ${shot.duration}`);
    if (prev.narration !== shot.narration) changes.push(`分镜 ${shot.id} 旁白变更`);
    if (prev.prompt !== shot.prompt) changes.push(`分镜 ${shot.id} 提示词变更`);
    if (!arrayEqual(prev.referenceIds, shot.referenceIds)) changes.push(`分镜 ${shot.id} 参考素材 ${JSON.stringify(prev.referenceIds)} → ${JSON.stringify(shot.referenceIds)}`);
  }
  return changes;
}

export function createSession(raw) {
  const doc = validateDoc(raw);
  const placeholders = doc.shots.filter(shot => shot.duration === 0).map(shot => shot.id);
  if (placeholders.length > 0) doc.warnings.push(`分镜 ${placeholders.join('、')} 无可用时间，以未知时长（0）占位载入，可补正时长`);
  return { doc, revision: 0, history: [] };
}

function findShot(doc, shotId) {
  if (!nonEmpty(shotId)) fail('INVALID_SHAPE', 'shotId 必须是非空字符串');
  const index = doc.shots.findIndex(shot => shot.id === shotId);
  if (index === -1) fail('SHOT_NOT_FOUND', `分镜不存在：${shotId}`, { shotId });
  return index;
}

function validateValue(field, value) {
  if (field === 'duration') {
    if (!(typeof value === 'number' && Number.isFinite(value) && value > 0)) fail('INVALID_SHAPE', '时长必须是正的有限秒数');
  } else if (field === 'referenceIds') {
    validateReferences(value, '参考素材编号');
  } else if (!text(value)) {
    fail('INVALID_SHAPE', `${FIELD_LABELS[field]}必须是字符串`);
  }
}

function applyEdit(session, { shotId, field, value }) {
  if (!EDITABLE_FIELDS.includes(field)) fail('INVALID_SHAPE', `不支持的编辑字段：${String(field)}（原始来源、原始时间与字幕、候选等字段不可编辑）`);
  const index = findShot(session.doc, shotId);
  const shot = session.doc.shots[index];
  if (shot.locked) fail('LOCKED', `分镜 ${shotId} 已锁定，不能修改${FIELD_LABELS[field]}`, { shotId, field });
  validateValue(field, value);
  if (sameValue(field, shot[field], value)) {
    // 输入不变：不推进版本、不进历史，只记一条 warning。
    const doc = cloneDoc(session.doc);
    doc.warnings.push(`分镜 ${shotId} 的${FIELD_LABELS[field]}未变化，本次编辑忽略`);
    return { session: { doc, revision: session.revision, history: [...session.history] }, applied: { changed: false, kind: 'edit', shotId, field, revision: session.revision } };
  }
  const doc = cloneDoc(session.doc);
  doc.shots[index] = { ...doc.shots[index], [field]: copyValue(field, value) };
  if(field==='duration' && doc.timeline) checkedTimeline(doc.timeline,doc.shots);
  const entry = { kind: 'edit', shotId, field, before: copyValue(field, shot[field]), after: copyValue(field, value), fingerprintAfter: shotFingerprint(doc.shots[index]) };
  return { session: { doc, revision: session.revision + 1, history: [...session.history, entry] }, applied: { changed: true, kind: 'edit', shotId, field, revision: session.revision + 1 } };
}

function applyLock(session, { shotId }, locked) {
  const index = findShot(session.doc, shotId);
  const shot = session.doc.shots[index];
  if (shot.locked === locked) fail(locked ? 'ALREADY_LOCKED' : 'ALREADY_UNLOCKED', `分镜 ${shotId} ${locked ? '已经锁定' : '本就未锁定'}`, { shotId });
  const doc = cloneDoc(session.doc);
  doc.shots[index] = { ...doc.shots[index], locked };
  const entry = { kind: 'lock', shotId, before: !locked, after: locked, fingerprintAfter: shotFingerprint(doc.shots[index]) };
  return { session: { doc, revision: session.revision + 1, history: [...session.history, entry] }, applied: { changed: true, kind: 'lock', shotId, revision: session.revision + 1 } };
}

// toIndex 是移动完成后在 shots 数组中的最终下标；区间内其余镜头整体让位。
function applyMove(session, { shotId, toIndex }) {
  const shots = session.doc.shots;
  if (!Number.isSafeInteger(toIndex) || toIndex < 0 || toIndex >= shots.length) fail('INVALID_SHAPE', `toIndex 必须是 0 到 ${shots.length - 1} 的整数`);
  const fromIndex = findShot(session.doc, shotId);
  if (shots[fromIndex].locked) fail('LOCKED', `分镜 ${shotId} 已锁定，不能移动`, { shotId });
  if (fromIndex === toIndex) {
    const doc = cloneDoc(session.doc);
    doc.warnings.push(`分镜 ${shotId} 移动目标与当前位置相同，本次排序忽略`);
    return { session: { doc, revision: session.revision, history: [...session.history] }, applied: { changed: false, kind: 'move', shotId, revision: session.revision } };
  }
  const lo = Math.min(fromIndex, toIndex);
  const hi = Math.max(fromIndex, toIndex);
  for (let i = lo; i <= hi; i++) {
    if (i !== fromIndex && shots[i].locked) fail('LOCKED', `移动会跨位挤动已锁定分镜 ${shots[i].id}`, { shotId: shots[i].id });
  }
  const orderBefore = shots.map(shot => shot.id);
  const doc = cloneDoc(session.doc);
  const [moved] = doc.shots.splice(fromIndex, 1);
  doc.shots.splice(toIndex, 0, moved);
  const entry = { kind: 'move', shotId, fromIndex, toIndex, orderBefore, fingerprintAfter: shotsFingerprint(doc.shots) };
  return { session: { doc, revision: session.revision + 1, history: [...session.history, entry] }, applied: { changed: true, kind: 'move', shotId, revision: session.revision + 1 } };
}

function applyInsert(session,{shot,toIndex}) {
  return applyInsertMany(session,{shots:[shot],toIndex},true);
}
function applyInsertMany(session,{shots,toIndex},single=false) {
  if(!Array.isArray(shots)||!shots.length||shots.length>50)
    fail('INVALID_SHAPE','每次可添加 1–50 个镜头。');
  const added=shots.map(shot=>validateShot(shot)),doc=cloneDoc(session.doc);
  const ids=new Set(doc.shots.map(s=>s.id));
  for(const s of added){
    if(!s.draftAdded || s.locked || s.adoptedCandidate || !(s.duration>0)||ids.has(s.id))
      fail('INVALID_SHAPE','新增镜头无效或编号重复。');
    ids.add(s.id);
  }
  if(!Number.isSafeInteger(toIndex)||toIndex<0||toIndex>doc.shots.length)
    fail('INVALID_SHAPE','插入位置无效。');
  if(doc.shots.slice(toIndex).some(s=>s.locked)) fail('LOCKED','插入会移动已锁定镜头，请改为追加或先解锁。');
  doc.shots.splice(toIndex,0,...added);
  const entry=single?{kind:'insert',shotId:added[0].id,fingerprintAfter:shotFingerprint(added[0])}:
    {kind:'insertMany',shotIds:added.map(s=>s.id),fingerprintAfter:shotsFingerprint(added)};
  return {session:{doc,revision:session.revision+1,history:[...session.history,entry]},applied:{changed:true,kind:entry.kind,...(single?{shotId:entry.shotId}:{shotIds:entry.shotIds})}};
}
function applyBindSource(session,{shotId,source}) {
  const doc=cloneDoc(session.doc),index=findShot(doc,shotId),shot=doc.shots[index];
  if(!shot.draftAdded)fail('INVALID_SHAPE','原稿镜头不能更换来源。');
  if(shot.locked)fail('LOCKED','镜头已锁定，不能修改画面。');
  if(shot.adoptedCandidate)fail('INVALID_SHAPE','已采用候选，请先恢复草稿源并保存。');
  if(!validDraftSource(source))fail('INVALID_SHAPE','只可选择项目素材或解除绑定。');
  if(shot.source===source)return {session,applied:{changed:false}};
  const before=shot.source;
  shot.source=source;
  return {session:{doc,revision:session.revision+1,history:[...session.history,{kind:'bindSource',shotId,before,fingerprintAfter:shotFingerprint(shot)}]},applied:{changed:true,kind:'bindSource',shotId}};
}
function applyAdopt(session,{shotId,candidate}) {
  const doc=cloneDoc(session.doc), index=findShot(doc,shotId), shot=doc.shots[index];
  if (shot.locked) fail('LOCKED',`分镜 ${shotId} 已锁定`);
  if (candidate !== null) validateCandidate(shot,candidate);
  const before=shot.adoptedCandidate ?? null;
  if (sameFingerprint(before,candidate)) return {session,applied:{changed:false}};
  if (candidate === null) delete shot.adoptedCandidate; else shot.adoptedCandidate={id:candidate.id,source:candidate.source};
  return {session:{doc,revision:session.revision+1,history:[...session.history,{kind:'adopt',shotId,before,fingerprintAfter:shotFingerprint(shot)}]},applied:{changed:true,kind:'adopt'}};
}
function applyTimeline(session,{value}) {
  const doc=cloneDoc(session.doc), before=doc.timeline, next=checkedTimeline(value,doc.shots);
  if (sameFingerprint(before,next)) return {session,applied:{changed:false}};
  doc.timeline=next;
  try {assertTimelineLocks(session.doc,doc);} catch(e) {fail('LOCKED',e.message);}
  return {session:{doc,revision:session.revision+1,history:[...session.history,{kind:'timeline',before,after:structuredClone(next)}]},applied:{changed:true,kind:'timeline'}};
}
const describeEntry = entry => {
  if(entry.kind==='insertMany') return '批量添加 '+entry.shotIds.length+' 个镜头';
  if(entry.kind==='bindSource') return '分镜 '+entry.shotId+' 的画面绑定';
  if(entry.kind==='insert') return `添加镜头 ${entry.shotId}`;
  if(entry.kind==='timeline') return '时间轴编辑';
  if(entry.kind==='adopt') return `分镜 ${entry.shotId} 的候选采用`;
  if (entry.kind === 'edit') return `分镜 ${entry.shotId} 的${FIELD_LABELS[entry.field]}编辑`;
  if (entry.kind === 'lock') return `分镜 ${entry.shotId} ${entry.after ? '锁定' : '解锁'}`;
  return `分镜 ${entry.shotId} 从位置 ${entry.fromIndex} 移到 ${entry.toIndex}`;
};

function applyUndo(session) {
  if (session.history.length === 0) fail('EMPTY_HISTORY', '没有可撤回的操作');
  const entry = session.history[session.history.length - 1];
  // 锁定是撤回屏障：普通撤回不得解除锁定，也不得跳过它去改更早的操作；解除须显式 unlock。
  // unlock 之后的撤回不受影响，恢复锁定的能力保留。
  if (entry.kind === 'lock' && entry.after) fail('UNDO_LOCK_FORBIDDEN', `撤回不能解除锁定：请对分镜 ${entry.shotId} 显式执行 unlock`, { shotId: entry.shotId });
  const doc = cloneDoc(session.doc);
  // 撤回前先做版本比较：受影响范围必须仍处于该操作完成后的状态，否则视为新修改，拒绝撤回。
  if(entry.kind==='timeline'){
    if(!sameFingerprint(doc.timeline,entry.after)) fail('UNDO_CONFLICT','时间轴已变化，不能撤回');
    if(entry.before) doc.timeline=structuredClone(entry.before); else delete doc.timeline;
    try {assertTimelineLocks(session.doc,doc);} catch(e) {fail('LOCKED',e.message);}
  } else if(entry.kind==='insertMany'){
    const ids=new Set(entry.shotIds),matches=doc.shots.filter(s=>ids.has(s.id));
    if(!sameFingerprint(shotsFingerprint(matches),entry.fingerprintAfter)) fail('UNDO_CONFLICT','新增镜头已变化，不能撤回。');
    const first=doc.shots.findIndex(s=>ids.has(s.id));
    if(doc.shots.slice(first).some(s=>s.locked))fail('LOCKED','撤回会移动已锁定镜头。');
    if(entry.shotIds.some(id=>doc.timeline?.clips?.[id]||Object.values(doc.timeline?.captions??{}).some(c=>c.shotId===id)))
      fail('UNDO_CONFLICT','新增镜头仍被时间轴引用，请先撤回相关修改。');
    doc.shots=doc.shots.filter(s=>!ids.has(s.id));
  } else if (entry.kind === 'move') {
    if (!sameFingerprint(shotsFingerprint(session.doc.shots), entry.fingerprintAfter)) {
      fail('UNDO_CONFLICT', `分镜 ${entry.shotId} 的排序结果之后又有新修改，撤回终止`, { kind: entry.kind, shotId: entry.shotId });
    }
    const byId = new Map(doc.shots.map(shot => [shot.id, shot]));
    if (entry.orderBefore.some(id => !byId.has(id))) fail('UNDO_CONFLICT', `分镜 ${entry.shotId} 的撤回目标顺序不完整，撤回终止`, { kind: entry.kind, shotId: entry.shotId });
    doc.shots = entry.orderBefore.map(id => byId.get(id));
  } else {
    const index = findShot(doc, entry.shotId);
    if (!sameFingerprint(shotFingerprint(session.doc.shots[index]), entry.fingerprintAfter)) {
      fail('UNDO_CONFLICT', `分镜 ${entry.shotId} 在待撤回操作之后又有新修改，撤回终止`, { kind: entry.kind, shotId: entry.shotId });
    }
    if(entry.kind==='insert'){
      if(doc.shots.slice(index).some(s=>s.locked)) fail('LOCKED','撤回会移动已锁定镜头。');
      doc.shots.splice(index,1);
      if(doc.timeline?.clips?.[entry.shotId] || Object.values(doc.timeline?.captions??{}).some(c=>c.shotId===entry.shotId)) fail('UNDO_CONFLICT','新增镜头仍被时间轴引用，请先撤回相关修改。');
    } else if(entry.kind==='bindSource'){
      doc.shots[index].source=entry.before;
    } else if (entry.kind === 'adopt'){
      if(entry.before) doc.shots[index].adoptedCandidate={...entry.before}; else delete doc.shots[index].adoptedCandidate;
    } else doc.shots[index] = entry.kind === 'edit'
      ? { ...doc.shots[index], [entry.field]: copyValue(entry.field, entry.before) }
      : { ...doc.shots[index], locked: entry.before };
  }
  doc.warnings.push(`已撤回：${describeEntry(entry)}`);
  return { session: { doc, revision: session.revision + 1, history: session.history.slice(0, -1) }, applied: { changed: true, kind: 'undo', undone: describeEntry(entry), revision: session.revision + 1 } };
}

export function applyCommand(session, command) {
  if (!object(session) || !object(session.doc) || !Array.isArray(session.history) || !Number.isSafeInteger(session.revision)) {
    fail('INVALID_SHAPE', 'session 不是有效的编辑会话');
  }
  if (!object(command)) fail('INVALID_SHAPE', '命令不是对象');
  // type 必须是字符串且是命令表自有键：数组等对象键被字符串化后会误配，继承键（constructor 等）会带出函数。
  const allowed = typeof command.type === 'string' && Object.hasOwn(COMMAND_FIELDS, command.type) ? COMMAND_FIELDS[command.type] : undefined;
  if (!allowed) fail('UNKNOWN_COMMAND', `未知命令类型：${String(command.type)}`);
  checkFields(command, allowed, '命令');
  if (!Number.isSafeInteger(command.baseRevision) || command.baseRevision < 0) fail('INVALID_SHAPE', 'baseRevision 必须是非负整数');
  if (command.baseRevision !== session.revision) fail('REVISION_CONFLICT', `命令基于版本 ${command.baseRevision}，当前已是版本 ${session.revision}，旧版本命令不生效`);
  switch (command.type) {
    case 'insert': return applyInsert(session,command);
    case 'insertMany': return applyInsertMany(session,command);
    case 'bindSource': return applyBindSource(session,command);
    case 'timeline': return applyTimeline(session, command);
    case 'adopt': return applyAdopt(session, command);
    case 'edit': return applyEdit(session, command);
    case 'lock': return applyLock(session, command, true);
    case 'unlock': return applyLock(session, command, false);
    case 'move': return applyMove(session, command);
    case 'undo': return applyUndo(session);
  }
}
