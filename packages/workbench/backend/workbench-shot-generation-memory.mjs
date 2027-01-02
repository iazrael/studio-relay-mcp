// 制作工作台 · 单镜头生成确认与候选管理（第四批第二阶段 4A4 第一阶段）。
// 独立内存模块：无 HTTP、无落盘、无真实任务、无 UI；映射只增不清，重启即失，
// 丢失后停在人工核对，绝不按旧请求自动重建。生成一律经注入的执行者（executor），
// 测试只注入假执行者；真实接入须另行确认消费与范围（docs/实施/制作工作台.md 4C2）。
// 队列语义沿用现有口径（src/queue.mjs、workbench-ai.mjs）：
// - preview 只生成确认页：镜头摘要、输入差异（相对当前镜头）、模型、次数与可能的
//   消费提示，零派发。
// - 派发必须显式确认（confirmed:true）。确认时重读镜头并复查版本与锁：镜头被删、
//   版本变化或加锁一律不派发；未派发的失败只释放防重号，重新预览后可再确认。
// - 同号（clientKey）并发或重复点击只派一次：占号后再 await；同号异参即冲突；
//   已派发的订单（含 needs_review/failed）同号同参返回原单，不因失败换单。
// - 断线或结果不明转 needs_review：refresh 只按原单号向执行者核对状态（running/
//   complete/failed），绝不自动重派；换新号重新显式确认是人工决定。
// - 结果只追加候选：订单完成时按执行者回执 videoRefs 追加候选（个数必须等于
//   count），候选一经追加不改不删；采用前不改变当前镜头。
// - 采用必须显式确认并重查版本与锁，且候选生成时的基线版本必须等于镜头当前版本
//   （旧候选可看不可采用）；采用后可逐条撤回（LIFO），撤回也重查锁与版本（锁定镜头
//   禁止改写），并要求被撤回条目与即将恢复的上一条都仍基于镜头当前版本——外部改版
//   后撤回一律阻止，不用旧历史覆盖新镜头；撤回后两版（撤回前/恢复后）都保留可看。
// - adopt/withdraw 在首个 await 前固定已验证的目标参数，在途改写请求对象不影响
//   锁/版本与候选判定。
// - 执行者契约：submit({orderId, projectId, shotId, model, count, content}) 登记原单
//   （orderId 是服务端关联号，与浏览器防重号分开），status(orderId) →
//   {state:'running'|'complete'|'failed'|'unknown', result?}；complete 时
//   result.videoRefs 必须恰为 count 个 URL 安全且互不相同的编号；调用超时由真实
//   接入适配层负责（4C2 前补）。
// - 镜头来源 readShot(projectId, shotId) → 镜头对象或 null；版本口径为编号+锁+
//   四个可编辑字段（prompt/narration/referenceIds/duration）的指纹，与第三批
//   「版本覆盖可改字段与锁」一致。
import { createHash, randomUUID } from 'node:crypto';

export class ShotGenerationError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'ShotGenerationError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
const fail = (code, message, details) => { throw new ShotGenerationError(code, message, details); };

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// URL 安全编号：与第三批建议入口同一口径。
const token = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value);
const videoRef = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(value);
const safeInteger = value => typeof value === 'number' && Number.isSafeInteger(value);
const nonBlank = value => typeof value === 'string' && value.trim().length > 0;
const arrayEqual = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export const EDITABLE_FIELDS = ['prompt', 'narration', 'referenceIds', 'duration'];
const FIELD_LABELS = { prompt: '提示词', narration: '旁白', referenceIds: '参考素材', duration: '时长' };
const REQUEST_FIELDS = ['clientKey', 'projectId', 'shotId', 'baseVersion', 'model', 'inputs', 'count'];
const COUNT_LIMIT = 10; // 与第三批 generationCount 上限一致

const sameValue = (field, a, b) => field === 'referenceIds' ? arrayEqual(a, b) : a === b;
const copyValue = (field, value) => field === 'referenceIds' ? [...value] : value;

function validateReferences(value, label) {
  if (!Array.isArray(value)) fail('INVALID_SHAPE', `${label}必须是字符串数组。`);
  if (!value.every(nonBlank)) fail('INVALID_SHAPE', `${label}不能包含空、空白或非字符串编号。`);
  if (new Set(value).size !== value.length) fail('INVALID_SHAPE', `${label}存在重复编号。`);
}

function validateFieldValue(field, value) {
  if (field === 'duration') {
    if (!(typeof value === 'number' && Number.isFinite(value) && value > 0)) fail('INVALID_SHAPE', '时长必须是正的有限秒数。');
    return value;
  }
  if (field === 'referenceIds') {
    validateReferences(value, '参考素材');
    return [...value];
  }
  if (typeof value !== 'string') fail('INVALID_SHAPE', `${FIELD_LABELS[field]}必须是字符串。`);
  return value;
}

// 完整字段集（镜头基线与生成合并内容同一口径）：四个可编辑字段必须齐全有效。
function validateContent(raw) {
  const content = {};
  for (const field of EDITABLE_FIELDS) {
    if (!Object.hasOwn(raw, field)) fail('INVALID_SHAPE', `镜头缺字段：${FIELD_LABELS[field]}`);
    content[field] = validateFieldValue(field, raw[field]);
  }
  return content;
}

// 生成输入：可编辑字段的任意子集。
function validateInputs(raw) {
  if (!object(raw)) fail('INVALID_SHAPE', 'inputs 必须是对象。');
  for (const key of Object.keys(raw)) {
    if (!EDITABLE_FIELDS.includes(key)) fail('INVALID_SHAPE', `inputs 含未知字段：${key}`);
  }
  const inputs = {};
  for (const key of Object.keys(raw)) inputs[key] = validateFieldValue(key, raw[key]);
  return inputs;
}

// 镜头版本口径：编号 + 锁 + 四个可编辑字段。
export function shotVersion(shot) {
  const fingerprint = { id: shot.id, locked: shot.locked, duration: shot.duration,
    narration: shot.narration, prompt: shot.prompt, referenceIds: [...shot.referenceIds] };
  return createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
}

// 输入差异：按固定字段序给出 {field, before, after}，before 来自当前镜头基线。
export function diffInputs(baseline, inputs) {
  const diff = [];
  for (const field of EDITABLE_FIELDS) {
    if (!Object.hasOwn(inputs, field)) continue;
    if (!sameValue(field, baseline[field], inputs[field])) {
      diff.push({ field, before: copyValue(field, baseline[field]), after: copyValue(field, inputs[field]) });
    }
  }
  return diff;
}

const freezeContent = content => Object.freeze({ ...content, referenceIds: Object.freeze([...content.referenceIds]) });
const freezeInputs = inputs => {
  const copy = { ...inputs };
  if (Object.hasOwn(copy, 'referenceIds')) copy.referenceIds = Object.freeze([...copy.referenceIds]);
  return Object.freeze(copy);
};
// 差异要进订单审计并随 view 外发：连同元素一起冻结，杜绝外部改写历史。
const freezeDiff = diff => Object.freeze(diff.map(item => Object.freeze({
  field: item.field,
  before: Array.isArray(item.before) ? Object.freeze([...item.before]) : item.before,
  after: Array.isArray(item.after) ? Object.freeze([...item.after]) : item.after,
})));

function normalizeShot(raw) {
  if (!object(raw)) fail('INVALID_SHAPE', '镜头数据不是对象。');
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) fail('INVALID_SHAPE', '镜头缺编号，无法生成。');
  if (typeof raw.locked !== 'boolean') fail('INVALID_SHAPE', `分镜 ${id} 的 locked 必须是布尔值。`);
  const content = validateContent(raw);
  return { id, locked: raw.locked, content, version: shotVersion({ id, locked: raw.locked, ...content }) };
}

const consumptionHint = (model, count) =>
  `确认后立即派发 ${count} 次生成（模型 ${model}）；开始生成即可能产生消耗，失败、中止或结果不明时消耗也可能无法退回。`;

// 由本机工作台挂接。无默认执行者、数据源或客户端。
export function createShotGeneration({ executor, readShot, now = Date.now } = {}) {
  if (!object(executor) || typeof executor.submit !== 'function' || typeof executor.status !== 'function') {
    fail('UNAVAILABLE', '未注入执行者（submit/status），不能派发生成。');
  }
  if (typeof readShot !== 'function') fail('INVALID_SHAPE', '必须注入 readShot 读取镜头。');
  if (typeof now !== 'function') fail('INVALID_SHAPE', 'now 必须是函数。');

  const previews = new Map();       // previewId → {request, diff}
  const requests = new Map();       // clientKey → {signature, promise}（同号只派一次）
  const orders = new Map();         // orderId → order
  const candidateLists = new Map(); // shotKey → 只追加的候选数组（对外只给副本）
  const adoptions = new Map();      // shotKey → {current, applied, withdrawn}
  const shotKey = (projectId, shotId) => `${projectId}\n${shotId}`;

  const move = (order, state, reason = null) => {
    if (order.state === state && order.reason === reason) return;
    order.state = state;
    order.reason = reason;
    order.events.push({ seq: order.events.length + 1, at: now(), state, reason });
  };

  async function loadShot({ projectId, shotId }) {
    let raw;
    try { raw = await readShot(projectId, shotId); }
    catch { fail('SHOT_UNAVAILABLE', '镜头数据暂时不可读，已停止生成。'); }
    if (!raw) fail('NOT_FOUND', `分镜不存在：${shotId}`);
    const shot = normalizeShot(raw);
    if (shot.id !== shotId) fail('NOT_FOUND', `镜头数据与编号不符：${shotId}`);
    return shot;
  }

  function validateRequest(raw) {
    if (!object(raw)) fail('INVALID_SHAPE', '生成请求必须是对象。');
    for (const key of Object.keys(raw)) {
      if (!REQUEST_FIELDS.includes(key)) fail('INVALID_SHAPE', `生成请求含未知字段：${key}`);
    }
    for (const key of ['clientKey', 'projectId', 'shotId', 'baseVersion', 'model']) {
      if (!token(raw[key])) fail('INVALID_SHAPE', `${key} 必须是 URL 安全字符串。`);
    }
    if (!safeInteger(raw.count) || raw.count < 1 || raw.count > COUNT_LIMIT) {
      fail('INVALID_SHAPE', `count 必须是 1 到 ${COUNT_LIMIT} 的整数。`);
    }
    return { clientKey: raw.clientKey, projectId: raw.projectId, shotId: raw.shotId,
      baseVersion: raw.baseVersion, model: raw.model, count: raw.count, inputs: validateInputs(raw.inputs) };
  }

  // 版本与锁的统一复查：镜头被删已由 loadShot 拦下，这里拦加锁与改版。
  function checkFresh(shot, request, action) {
    if (shot.locked) fail('LOCKED', `分镜 ${request.shotId} 已锁定，不能${action}。`);
    if (shot.version !== request.baseVersion) {
      fail('STALE', `分镜 ${request.shotId} 已变化，请刷新后重新${action}。`, { currentVersion: shot.version });
    }
  }

  async function preview(raw) {
    const request = validateRequest(raw);
    const shot = await loadShot(request);
    checkFresh(shot, request, '生成');
    const diff = freezeDiff(diffInputs(shot.content, request.inputs));
    if (!diff.length) fail('NO_CHANGE', '输入与当前镜头一致，没有需要生成的内容。');
    const previewId = randomUUID();
    previews.set(previewId, { request, diff });
    return {
      previewId,
      state: 'pending',
      shot: { id: shot.id, locked: shot.locked, ...freezeContent(shot.content) },
      baseVersion: shot.version,
      diff,
      model: request.model,
      count: request.count,
      consumption: { count: request.count, model: request.model, hint: consumptionHint(request.model, request.count) },
    };
  }

  const view = order => ({
    orderId: order.id,
    projectId: order.projectId,
    shotId: order.shotId,
    baseVersion: order.baseVersion,
    model: order.model,
    count: order.count,
    diff: order.diff,
    inputs: order.inputs,
    content: order.content,
    state: order.state,
    ...(order.reason ? { reason: order.reason } : {}),
    createdAt: order.createdAt,
    candidateIds: [...order.candidateIds],
    events: order.events.map(event => ({ ...event })),
  });

  async function dispatch(entry) {
    const { request, diff } = entry;
    // 复查版本与锁：预览之后镜头可能已被删除、改版或加锁。
    const shot = await loadShot(request);
    checkFresh(shot, request, '生成');
    const order = {
      id: randomUUID(),
      projectId: request.projectId,
      shotId: request.shotId,
      baseVersion: request.baseVersion,
      model: request.model,
      count: request.count,
      inputs: freezeInputs(request.inputs),
      content: freezeContent({ ...shot.content, ...request.inputs }),
      diff,
      createdAt: now(),
      state: null,
      reason: null,
      events: [],
      candidateIds: [],
      appendedRefs: new Set(), // 结算幂等：重入时跳过已追加的回执
      refreshing: null,
    };
    orders.set(order.id, order);
    move(order, 'running');
    try {
      await executor.submit({ orderId: order.id, projectId: order.projectId, shotId: order.shotId,
        model: order.model, count: order.count, content: order.content });
    } catch {
      // 派发结果不明：保留原单等人工核对，绝不在这里重派。
      move(order, 'needs_review', 'dispatch_uncertain');
    }
    return order; // confirm 统一转视图，重放时取当前状态而非派发时刻旧快照
  }

  async function confirm({ previewId, confirmed } = {}) {
    if (typeof previewId !== 'string' || !previewId) fail('INVALID_SHAPE', 'previewId 必须是非空字符串。');
    if (confirmed !== true) fail('NOT_CONFIRMED', '生成必须显式确认（confirmed:true）才会派发。');
    const entry = previews.get(previewId);
    if (!entry) fail('NOT_FOUND', '没有这个确认预览，请重新预览。');
    const { request } = entry;
    // 同号防重按规范化参数比对：inputs 键序不同不算异参（数组内部顺序仍算）。
    const canonicalInputs = EDITABLE_FIELDS.filter(field => Object.hasOwn(request.inputs, field))
      .map(field => [field, request.inputs[field]]);
    const signature = JSON.stringify([request.projectId, request.shotId, request.baseVersion,
      request.model, request.count, canonicalInputs]);
    const key = request.clientKey;
    const existing = requests.get(key);
    if (existing) {
      if (existing.signature !== signature) fail('CONFLICT', `防重号 ${key} 已用于其他生成请求，请换新号。`);
      return view(await existing.promise); // 同号重放：订单已推进时给当前状态
    }
    // 在第一次 await 前占号；只释放尚未派发的失败请求。
    const promise = dispatch(entry);
    requests.set(key, { signature, promise });
    try { return view(await promise); }
    catch (error) {
      if (requests.get(key)?.promise === promise) requests.delete(key);
      throw error;
    }
  }

  // 执行者回执：complete 必须带恰好 count 个互不相同的 URL 安全编号。
  function validateResult(result, count) {
    if (!object(result) || !Object.hasOwn(result, 'videoRefs')) return null;
    if (Object.keys(result).some(key => key !== 'videoRefs')) return null;
    const refs = result.videoRefs;
    if (!Array.isArray(refs) || refs.length !== count || !refs.every(videoRef) || new Set(refs).size !== refs.length) return null;
    return refs;
  }

  function appendCandidate(order, ref) {
    if (order.appendedRefs.has(ref)) return; // 结算重入幂等：不重不漏
    const candidate = Object.freeze({
      candidateId: randomUUID(),
      orderId: order.id,
      projectId: order.projectId,
      shotId: order.shotId,
      videoRef: ref,
      content: order.content,
      inputs: order.inputs,
      baseVersion: order.baseVersion,
      createdAt: now(),
    });
    const key = shotKey(order.projectId, order.shotId);
    const list = candidateLists.get(key) ?? [];
    if (!list.length) candidateLists.set(key, list);
    list.push(candidate);
    // 落盘成功后才标记：中途异常不会把编号占掉导致恢复后缺条。
    order.appendedRefs.add(ref);
    order.candidateIds.push(candidate.candidateId);
  }

  // 只按原单号核对执行者状态，推进订单；任何路径都不重新 submit。
  async function settle(order) {
    let status;
    try { status = await executor.status(order.id); }
    catch { move(order, 'needs_review', 'reconcile_unavailable'); return view(order); }
    const state = object(status) ? status.state : null;
    if (state === 'running') { move(order, 'running'); return view(order); }
    if (state === 'complete') {
      const refs = validateResult(status.result, order.count);
      if (!refs) { move(order, 'failed', 'invalid_result'); return view(order); }
      for (const ref of refs) appendCandidate(order, ref);
      move(order, 'complete');
      return view(order);
    }
    if (state === 'failed') { move(order, 'failed', 'executor_failed'); return view(order); }
    move(order, 'needs_review', state === 'unknown' || state === null ? 'dispatch_unverified' : 'unknown_status');
    return view(order);
  }

  async function refresh(orderId) {
    const order = orders.get(orderId);
    if (!order) fail('NOT_FOUND', '没有这个生成任务。');
    if (!['running', 'needs_review'].includes(order.state)) return view(order); // 终态不再核对
    order.refreshing ??= settle(order).finally(() => { order.refreshing = null; });
    return order.refreshing;
  }

  function adoptionState(projectId, shotId) {
    const key = shotKey(projectId, shotId);
    let state = adoptions.get(key);
    if (!state) {
      state = { current: null, applied: [], withdrawn: [] };
      adoptions.set(key, state);
    }
    return state;
  }

  function validateTarget(raw, idFields, action) {
    if (!object(raw)) fail('INVALID_SHAPE', `${action}请求必须是对象。`);
    const allowed = [...idFields, 'projectId', 'shotId', 'baseVersion', 'confirmed'];
    for (const key of Object.keys(raw)) {
      if (!allowed.includes(key)) fail('INVALID_SHAPE', `${action}请求含未知字段：${key}`);
    }
    for (const key of [...idFields, 'projectId', 'shotId', 'baseVersion']) {
      if (!token(raw[key])) fail('INVALID_SHAPE', `${key} 必须是 URL 安全字符串。`);
    }
    if (raw.confirmed !== true) fail('NOT_CONFIRMED', `${action}必须显式确认（confirmed:true）。`);
  }

  async function adopt(raw) {
    validateTarget(raw, ['candidateId'], '采用');
    // 在首个 await 前固定已验证的目标参数：调用方在途改写对象不影响锁/版本与候选判定。
    const target = { projectId: raw.projectId, shotId: raw.shotId,
      candidateId: raw.candidateId, baseVersion: raw.baseVersion };
    const shot = await loadShot(target);
    checkFresh(shot, target, '采用'); // 过期或锁定不能采用
    const candidate = (candidateLists.get(shotKey(target.projectId, target.shotId)) ?? [])
      .find(item => item.candidateId === target.candidateId);
    if (!candidate) fail('NOT_FOUND', '没有这个候选，或候选属于其他镜头。');
    if (candidate.baseVersion !== shot.version) {
      // 旧候选可看不可采用：镜头已离开候选生成时的基线，采用会张冠李戴。
      fail('STALE', '候选基于旧版本生成，镜头已变化，请刷新后重新生成候选；旧候选保留可看。',
        { currentVersion: shot.version, candidateBaseVersion: candidate.baseVersion });
    }
    const state = adoptionState(target.projectId, target.shotId);
    if (state.current && state.current.candidateId === target.candidateId) {
      fail('ALREADY_ADOPTED', '该候选已是当前采用版本。');
    }
    const after = Object.freeze({ candidateId: target.candidateId, candidateBaseVersion: candidate.baseVersion,
      content: candidate.content, videoRef: candidate.videoRef, at: now() });
    const before = state.current;
    state.current = after;
    state.applied.push(after);
    return { projectId: target.projectId, shotId: target.shotId, before, after };
  }

  async function withdraw(raw) {
    validateTarget(raw, [], '撤回');
    // 在首个 await 前固定已验证的目标参数：调用方在途改写对象不影响锁/版本判定。
    const target = { projectId: raw.projectId, shotId: raw.shotId, baseVersion: raw.baseVersion };
    const shot = await loadShot(target);
    checkFresh(shot, target, '撤回'); // 锁定镜头禁止改写，过期版本不撤
    // 只查不建：没有采用记录的镜头不留下空条目。
    const state = adoptions.get(shotKey(target.projectId, target.shotId));
    if (!state || !state.applied.length) fail('NOT_FOUND', '没有可撤回的采用记录。');
    const withdrawn = state.applied[state.applied.length - 1];
    if (withdrawn.candidateBaseVersion !== shot.version) {
      // 采用后镜头被外部改版：撤回会恢复旧基线内容，覆盖新镜头，明确阻止。
      fail('STALE', '当前采用记录基于旧版本，镜头已被外部改版；撤回会用旧历史覆盖新镜头，已阻止，请刷新后人工核对。',
        { currentVersion: shot.version, adoptedBaseVersion: withdrawn.candidateBaseVersion });
    }
    // 恢复目标同样必须在当前版本上：跨版本恢复（如回到改版前的旧候选）同样覆盖新镜头。
    const restoreTarget = state.applied.length > 1 ? state.applied[state.applied.length - 2] : null;
    if (restoreTarget && restoreTarget.candidateBaseVersion !== shot.version) {
      fail('STALE', '撤回将恢复的上一条采用记录基于旧版本，恢复会覆盖当前镜头，已阻止；旧候选保留可看，请刷新后人工核对。',
        { currentVersion: shot.version, restoreBaseVersion: restoreTarget.candidateBaseVersion });
    }
    state.applied = state.applied.slice(0, -1);
    state.withdrawn.push(Object.freeze({ ...withdrawn, withdrawnAt: now() }));
    state.current = state.applied.length ? state.applied[state.applied.length - 1] : null;
    return { projectId: target.projectId, shotId: target.shotId, withdrawn, current: state.current };
  }

  function order(orderId) {
    const found = orders.get(orderId);
    if (!found) fail('NOT_FOUND', '没有这个生成任务。');
    return view(found);
  }

  function candidates(projectId, shotId) {
    if (!token(projectId) || !token(shotId)) fail('INVALID_SHAPE', 'projectId/shotId 必须是 URL 安全字符串。');
    return [...(candidateLists.get(shotKey(projectId, shotId)) ?? [])];
  }

  function adoption(projectId, shotId) {
    if (!token(projectId) || !token(shotId)) fail('INVALID_SHAPE', 'projectId/shotId 必须是 URL 安全字符串。');
    const state = adoptions.get(shotKey(projectId, shotId));
    if (!state) return { current: null, applied: [], withdrawn: [] };
    return { current: state.current, applied: [...state.applied], withdrawn: [...state.withdrawn] };
  }

  return { preview, confirm, refresh, order, candidates, adopt, withdraw, adoption };
}
