// 制作工作台 · 分镜草稿持久化（第四批 4A3，按已批准的 4A2 提案实现）。
// 本模块只做逻辑与请求体解析，返回 {status, body, allow?} 由 workbench.mjs 统一发送。
// 存储与并发约定（docs/实施/制作工作台.md 4A2 提案第 1-6 条）：
// - 独立草稿只有 <期数>/制作/workbench-draft.json 一个文件（单文件整存整取），另有
//   同目录写锁 workbench-draft.lock 与保存用临时文件；draft.json、project.json、
//   production.json、媒体与发布文件一律不回写。
// - 服务默认只读；STUDIO_WORKBENCH_WRITE=1（或 createWorkbench({writeEnabled:true})）
//   才接受写请求。写开关关闭、另一实例持有写锁、草稿文件无法解析时降级只读并在
//   writable 字段说明，不用缓存冒充保存成功。
// - GET 无草稿返回 404，但附服务端重建的源分镜快照、三来源文件指纹（大小+SHA-256）
//   与可写状态，供首存使用；未知项目是纯 404，与此区分。
// - PUT 携带 baseVersion（磁盘持久化版本，区别于内存会话 revision）；首存为 0，且必
//   须回执首存时看到的来源指纹；再存以磁盘草稿记录的指纹为基线。版本过期或来源漂移
//   一律 409 并带当前磁盘版本与重算指纹，磁盘原稿不动。
// - 服务端只认原始工程与已存草稿：镜头集合与 source/start/end/captionTexts/
//   candidateIds 与服务端口径不一致即 400（不接受伪造路径、原始字段或候选）；缺号、
//   重号镜头过不了校验，保持只读。锁定镜头禁止借保存改写或移动；解锁是独立的 POST
//   命令，显式确认并携带当前持久化版本，不与内容改动打包。
// - 同一期的写请求按项目串行化：排队后重读磁盘、比对、再「临时文件+原子改名」，失败
//   删除临时文件保留上一版。跨进程靠写锁单写者：先到者持锁，后到实例不写（403）；
//   持锁进程死亡后其余实例可接管（同进程另一实例视为持有，不做接管）。已知残留竞态：
//   两个实例同时接管同一把死进程锁时理论上可能双双成功，概率与后果见交付说明。
// - 错误响应只含面向人的中文说明，不包含服务器绝对路径。
import { createHash, randomUUID } from 'node:crypto';
import { link, open, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildStoryboard } from './workbench-storyboard.mjs';
import { WorkbenchEditError, validateDoc } from './workbench-storyboard-edit.mjs';

export const DRAFT_FILE = 'workbench-draft.json';
export const DRAFT_LOCK = 'workbench-draft.lock';
const DRAFT_DIR = '制作';
const DRAFT_FORMAT = 1;
const BODY_LIMIT = 256 * 1024;
const SOURCE_FILES = [['draft', 'draft.json'], ['project', 'project.json'], ['production', 'production.json']];
const PUT_FIELDS = ['baseVersion', 'sources', 'doc'];
const UNLOCK_FIELDS = ['shotId', 'baseVersion', 'confirmed'];
const DISK_FIELDS = ['format', 'version', 'projectId', 'savedAt', 'sources', 'doc'];
const IMMUTABLE_LABELS = {
  source: '来源', start: '原始时间', end: '原始时间', captionTexts: '字幕', candidateIds: '候选',
};
const EDITABLE_OF = shot => ({duration: shot.duration, narration: shot.narration, prompt: shot.prompt, referenceIds: shot.referenceIds});
const WRITE_LOCKED = {writable: {enabled: false, reason: 'write_locked'}};

export class WorkbenchDraftError extends Error {
  constructor(status, message, extra = undefined) {
    super(message);
    this.name = 'WorkbenchDraftError';
    this.status = status;
    if (extra !== undefined) this.extra = extra;
  }
}
const fail = (status, message, extra) => { throw new WorkbenchDraftError(status, message, extra); };

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeInteger = value => typeof value === 'number' && Number.isSafeInteger(value);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fingerShape = value =>
  object(value) && safeInteger(value.bytes) && value.bytes >= 0
  && typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256);

// 首存回执的来源指纹：三键齐全，每键 null 或 {bytes, sha256}。
function validateSources(sources) {
  if (!object(sources)) fail(400, '首存（baseVersion 0）必须携带 sources 来源指纹回执。');
  for (const key of Object.keys(sources)) {
    if (!SOURCE_FILES.some(([name]) => name === key)) fail(400, `sources 含未知字段：${key}`);
  }
  for (const [key] of SOURCE_FILES) {
    const value = sources[key];
    if (value === null) continue;
    if (!fingerShape(value)) fail(400, `sources 指纹格式无效：${key} 必须为 null 或 {bytes, sha256}。`);
  }
  return {draft: sources.draft, project: sources.project, production: sources.production};
}

// 草稿文件 envelope（我们自己写入的格式）；外来或损坏文件一律按损坏处理，绝不覆盖。
function validateDiskEnvelope(raw, projectId) {
  if (!object(raw)) throw new Error('草稿文件不是对象');
  for (const key of Object.keys(raw)) if (!DISK_FIELDS.includes(key)) throw new Error(`草稿文件含未知字段：${key}`);
  if (raw.format !== DRAFT_FORMAT) throw new Error('草稿文件格式版本不受支持');
  if (!safeInteger(raw.version) || raw.version < 1) throw new Error('草稿文件版本号非法');
  if (raw.projectId !== projectId) throw new Error('草稿文件不属于该项目');
  if (typeof raw.savedAt !== 'string' || !raw.savedAt) throw new Error('草稿文件缺保存时间');
  if (!object(raw.sources) || SOURCE_FILES.some(([key]) => raw.sources[key] !== null && !fingerShape(raw.sources[key]))) {
    throw new Error('草稿文件来源指纹非法');
  }
  const doc = validateDoc(raw.doc); // 形态不对同样按损坏处理，不冒充可用草稿
  if (doc.projectId !== projectId) throw new Error('草稿文档与项目不符');
  return {version: raw.version, savedAt: raw.savedAt, sources: raw.sources, doc};
}

// 读取三来源文件与草稿文件。来源文件缺文件按 null 指纹处理，解析失败按缺失处理并告警；
// 草稿文件存在但无法解析记 corrupt（可读快照、拒绝写入），绝不覆盖。
async function readState(rootReal, projectId) {
  const dir = join(rootReal, projectId, DRAFT_DIR);
  const sources = {};
  const parsed = {};
  const notices = [];
  for (const [key, name] of SOURCE_FILES) {
    let raw;
    try { raw = await readFile(join(dir, name)); }
    catch (err) {
      if (err.code === 'ENOENT') { sources[key] = null; parsed[key] = undefined; continue; }
      throw err; // EIO/EBUSY 交给上层按断盘处理
    }
    sources[key] = {bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex')};
    try { parsed[key] = JSON.parse(raw); }
    catch { parsed[key] = undefined; notices.push(`${name} 无法解析，按缺失处理`); }
  }
  const built = buildStoryboard({projectId, draft: parsed.draft, project: parsed.project, production: parsed.production});
  const storyboard = {projectId, shots: built.shots, warnings: [...notices, ...built.warnings]};

  let draft = null;
  let corrupt = false;
  let rawDraft;
  try { rawDraft = await readFile(join(dir, DRAFT_FILE), 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (rawDraft !== undefined) {
    try { draft = validateDiskEnvelope(JSON.parse(rawDraft), projectId); }
    catch { corrupt = true; draft = null; }
  }
  return {sources, storyboard, draft, corrupt};
}

const lockPathOf = (rootReal, projectId) => join(rootReal, projectId, DRAFT_DIR, DRAFT_LOCK);

async function readLock(path) {
  try { return await readFile(path, 'utf8'); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}
const pidAlive = pid => {
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code === 'EPERM'; }
};
// 陈旧锁：解析失败、跨进程且持有进程已死。本进程另一实例持有的锁视为持有（关闭时释放）。
const lockStale = raw => {
  try {
    const {pid} = JSON.parse(raw);
    if (pid === process.pid) return false;
    return !pidAlive(pid);
  } catch { return true; }
};

async function probeWritable(store, rootReal, projectId) {
  if (!store.writeEnabled) return {enabled: false, reason: 'write_disabled'};
  if (store.heldLocks.has(projectId)) return {enabled: true, reason: null};
  const raw = await readLock(lockPathOf(rootReal, projectId));
  if (raw === null || lockStale(raw)) return {enabled: true, reason: null};
  return {enabled: false, reason: 'write_locked'};
}

// 取写锁：临时文件 + 原子 link。锁被占时判陈旧，接管前重读比对内容防误删活锁。
async function ensureLock(store, rootReal, projectId) {
  if (store.heldLocks.has(projectId)) return true;
  const path = lockPathOf(rootReal, projectId);
  const token = randomUUID();
  const content = JSON.stringify({pid: process.pid, token, at: new Date().toISOString()});
  const tmp = `${path}.${process.pid}.${token}.tmp`;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await writeFile(tmp, content, {flag: 'wx'});
    } catch (err) {
      if (err.code === 'ENOENT') fail(400, '该期没有制作目录，无法保存草稿。');
      if (err.code === 'EACCES' || err.code === 'EROFS') fail(503, '草稿目录暂不可写，请检查磁盘或权限后重试。');
      throw err;
    }
    try {
      await link(tmp, path);
      store.heldLocks.set(projectId, token);
      return true;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const raw = await readLock(path);
      if (raw === null || !lockStale(raw)) return false; // 无锁间隙或活锁持有：本实例只读
      const current = await readLock(path);
      if (current !== raw) continue; // 期间被他人更新，按持有者处理并重试
      await unlink(path).catch(() => {}); // 接管：清掉死进程残留后重试
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
  return false;
}

function runExclusive(store, projectId, job) {
  const prev = store.chains.get(projectId);
  const run = (prev ?? Promise.resolve()).then(job, job); // 前任成败不阻塞后续
  store.chains.set(projectId, run);
  const cleanup = () => { if (store.chains.get(projectId) === run) store.chains.delete(projectId); };
  run.then(cleanup, cleanup);
  return run;
}

function assertSameSources(baseline, recomputed, currentVersion) {
  for (const [key] of SOURCE_FILES) {
    if (!sameJson(baseline[key] ?? null, recomputed[key])) {
      fail(409, '工程来源文件（draft.json/project.json/production.json）已变化，请重新载入分镜后再保存。',
        {currentVersion, sources: recomputed});
    }
  }
}

// 镜头集合与不可变字段必须与服务端口径一致；enforceLocks 时锁定镜头的位置与可编辑
// 字段必须原样保留（加锁允许，解锁与改写、移动一律拒绝）。
function checkGroundShots(groundShots, doc, enforceLocks) {
  const groundIds = new Set(groundShots.map(shot => shot.id));
  if (doc.shots.length !== groundShots.length || doc.shots.some(shot => !groundIds.has(shot.id))) {
    fail(400, '草稿镜头集合与服务器口径不一致：缺号、重号或增删镜头不可保存。');
  }
  const clientById = new Map(doc.shots.map(shot => [shot.id, shot]));
  for (const ground of groundShots) {
    const client = clientById.get(ground.id);
    for (const [key, label] of Object.entries(IMMUTABLE_LABELS)) {
      if (!sameJson(ground[key], client[key])) fail(400, `分镜 ${ground.id} 的${label}与服务器口径不一致，拒绝保存。`);
    }
  }
  if (enforceLocks) {
    groundShots.forEach((ground, index) => {
      if (!ground.locked) return;
      const client = doc.shots[index];
      if (!client || client.id !== ground.id || client.locked !== true
        || !sameJson(EDITABLE_OF(ground), EDITABLE_OF(client))) {
        fail(400, `分镜 ${ground.id} 已锁定：锁定镜头不能移动、改写或借保存解锁，请先显式解锁。`);
      }
    });
  }
}

// 串行队列内执行：临时文件 + fsync + 原子改名；任何失败先删临时文件，磁盘保持上一版。
async function persist(rootReal, projectId, version, baselineSources, doc) {
  const envelope = {
    format: DRAFT_FORMAT,
    version,
    projectId,
    savedAt: new Date().toISOString(),
    sources: {draft: baselineSources.draft, project: baselineSources.project, production: baselineSources.production},
    doc,
  };
  const path = join(rootReal, projectId, DRAFT_DIR, DRAFT_FILE);
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const handle = await open(tmp, 'wx');
    try {
      await handle.writeFile(JSON.stringify(envelope, null, 2));
      await handle.sync();
    } finally { await handle.close(); }
    await rename(tmp, path);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    if (err.code === 'EACCES' || err.code === 'EROFS') fail(503, '草稿目录暂不可写，请检查磁盘或权限后重试。');
    console.error('草稿写入失败：', err.code ?? err.name); // 只留服务端日志排障，不回传给客户端
    fail(503, '草稿保存失败，原草稿保持不变，请稍后重试。');
  }
  return envelope;
}

async function saveJob(store, rootReal, projectId, {baseVersion, sources, doc}) {
  if (!await ensureLock(store, rootReal, projectId)) fail(403, '另一实例正在写入该期草稿，当前实例只读。', WRITE_LOCKED);
  const state = await readState(rootReal, projectId);
  if (state.corrupt) fail(409, '草稿文件无法解析，为防覆盖请人工处理后再保存。', {currentVersion: null});
  if (state.draft) {
    if (baseVersion !== state.draft.version) {
      fail(409, '草稿已被其他窗口保存，请刷新后基于新版本修改。',
        {currentVersion: state.draft.version, sources: state.sources});
    }
    assertSameSources(state.draft.sources, state.sources, state.draft.version);
    checkGroundShots(state.draft.doc.shots, doc, true);
    const envelope = await persist(rootReal, projectId, state.draft.version + 1, state.draft.sources, doc);
    return {draft: envelope.doc, version: envelope.version, sources: state.sources, writable: {enabled: true, reason: null}};
  }
  if (baseVersion !== 0) {
    fail(409, '尚无草稿：请以 baseVersion 0 首存。', {currentVersion: 0, sources: state.sources});
  }
  assertSameSources(sources, state.sources, 0);
  // 首存的镜头集合以服务端重建为准；缺号、重号的分镜过不了校验，保持只读。
  try { validateDoc({projectId, shots: state.storyboard.shots, warnings: state.storyboard.warnings}); }
  catch (err) { fail(400, `当前分镜不能保存草稿（缺号、重号保持只读）：${err.message}`); }
  checkGroundShots(state.storyboard.shots, doc, false);
  const envelope = await persist(rootReal, projectId, 1, state.sources, doc);
  return {draft: envelope.doc, version: 1, sources: state.sources, writable: {enabled: true, reason: null}};
}

async function unlockJob(store, rootReal, projectId, {shotId, baseVersion}) {
  if (!await ensureLock(store, rootReal, projectId)) fail(403, '另一实例正在写入该期草稿，当前实例只读。', WRITE_LOCKED);
  const state = await readState(rootReal, projectId);
  if (state.corrupt) fail(409, '草稿文件无法解析，为防覆盖请人工处理后再操作。', {currentVersion: null});
  if (!state.draft) fail(400, '尚无草稿，没有可解锁的分镜。');
  if (baseVersion !== state.draft.version) {
    fail(409, '草稿已被其他窗口保存，请刷新后重试解锁。',
      {currentVersion: state.draft.version, sources: state.sources});
  }
  const index = state.draft.doc.shots.findIndex(shot => shot.id === shotId);
  if (index === -1) fail(400, `分镜不存在：${shotId}`);
  if (!state.draft.doc.shots[index].locked) fail(400, `分镜 ${shotId} 本就未锁定，无需解锁。`);
  const doc = {...state.draft.doc, shots: state.draft.doc.shots.map((shot, i) => i === index ? {...shot, locked: false} : shot)};
  // 解锁只改锁状态：来源指纹基线原样保留，后续保存仍按原基线检测来源漂移。
  const envelope = await persist(rootReal, projectId, state.draft.version + 1, state.draft.sources, doc);
  return {draft: envelope.doc, version: envelope.version, sources: state.sources, writable: {enabled: true, reason: null}};
}

async function getDraftHandler(store, rootReal, projectId, knownProject) {
  if (!knownProject) return {status: 404, body: {error: '项目不存在。'}};
  const state = await readState(rootReal, projectId);
  const writable = state.corrupt
    ? {enabled: false, reason: 'draft_unreadable'}
    : await probeWritable(store, rootReal, projectId);
  if (state.draft) return {status: 200, body: {draft: state.draft.doc, version: state.draft.version, sources: state.sources, writable}};
  if (state.corrupt) {
    return {status: 404, body: {error: '草稿文件无法解析，请人工处理后重试。', draft: null, version: null, storyboard: state.storyboard, sources: state.sources, writable}};
  }
  return {status: 404, body: {error: '尚无草稿。', draft: null, version: 0, storyboard: state.storyboard, sources: state.sources, writable}};
}

async function putDraftHandler(req, store, rootReal, projectId, knownProject) {
  if (!store.writeEnabled) {
    return {status: 403, body: {error: '草稿写入未启用：需以 STUDIO_WORKBENCH_WRITE=1 启动服务才能保存。', writable: {enabled: false, reason: 'write_disabled'}}};
  }
  if (req.headers.origin !== `http://${req.headers.host}`) return {status: 403, body: {error: '保存草稿需要同源请求。'}};
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
    return {status: 415, body: {error: '请使用 JSON。'}};
  }
  if (!knownProject) return {status: 404, body: {error: '项目不存在。'}}; // 未知名目不读请求体
  const body = await readJsonBody(req);
  if (!object(body)) fail(400, '请求参数无效：请求体必须是 JSON 对象。');
  for (const key of Object.keys(body)) if (!PUT_FIELDS.includes(key)) fail(400, `请求含未知字段：${key}`);
  const baseVersion = parseBaseVersion(body.baseVersion);
  if (!object(body.doc)) fail(400, '请求参数无效：doc 必须是对象。');
  let sources;
  if (baseVersion === 0) sources = validateSources(body.sources);
  else if (body.sources !== undefined) fail(400, 'sources 仅在首存（baseVersion 0）时携带。');
  const doc = validateDoc(body.doc); // WorkbenchEditError 由外层统一转 400
  if (doc.projectId !== projectId) fail(400, 'doc.projectId 与项目不符，拒绝保存。');
  return await runExclusive(store, projectId, () => saveJob(store, rootReal, projectId, {baseVersion, sources, doc}))
    .then(result => ({status: 200, body: result}));
}

async function unlockDraftHandler(req, store, rootReal, projectId, knownProject) {
  if (!store.writeEnabled) {
    return {status: 403, body: {error: '草稿写入未启用：需以 STUDIO_WORKBENCH_WRITE=1 启动服务才能操作。', writable: {enabled: false, reason: 'write_disabled'}}};
  }
  if (req.headers.origin !== `http://${req.headers.host}`) return {status: 403, body: {error: '解锁需要同源请求。'}};
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
    return {status: 415, body: {error: '请使用 JSON。'}};
  }
  if (!knownProject) return {status: 404, body: {error: '项目不存在。'}}; // 未知名目不读请求体
  const body = await readJsonBody(req);
  if (!object(body)) fail(400, '请求参数无效：请求体必须是 JSON 对象。');
  for (const key of Object.keys(body)) if (!UNLOCK_FIELDS.includes(key)) fail(400, `请求含未知字段：${key}`);
  const baseVersion = parseBaseVersion(body.baseVersion);
  if (typeof body.shotId !== 'string' || !body.shotId) fail(400, 'shotId 必须是非空字符串。');
  if (body.confirmed !== true) fail(400, '解锁需要显式确认（confirmed: true），且不能与内容改动打包。');
  return await runExclusive(store, projectId, () => unlockJob(store, rootReal, projectId, {shotId: body.shotId, baseVersion}))
    .then(result => ({status: 200, body: result}));
}

function parseBaseVersion(value) {
  if (!safeInteger(value) || value < 0) fail(400, 'baseVersion 必须是非负整数。');
  return value;
}

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) fail(413, '请求过大：草稿体积超出上限。');
    chunks.push(chunk);
  }
  let text;
  try { text = new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)); }
  catch { fail(400, '请求编码无效：请使用 UTF-8。'); }
  try { return JSON.parse(text); }
  catch { fail(400, '请求不是有效的 JSON。'); }
}

// 路由入口：GET/PUT /api/projects/:id/storyboard-draft 与 POST .../storyboard-draft/unlock。
// workbench.mjs 已完成 Host/Origin 全局检查、项目白名单（knownProject）与断盘解析。
export async function handleStoryboardDraft(req, store, rootReal, {projectId, action, knownProject}) {
  try {
    if (action === undefined) {
      if (req.method === 'GET') return await getDraftHandler(store, rootReal, projectId, knownProject);
      if (req.method === 'PUT') return await putDraftHandler(req, store, rootReal, projectId, knownProject);
      return {status: 405, body: {error: '不支持的请求方法。'}, allow: 'GET, PUT'};
    }
    if (action === 'unlock') {
      if (req.method !== 'POST') return {status: 405, body: {error: '不支持的请求方法。'}, allow: 'POST'};
      return await unlockDraftHandler(req, store, rootReal, projectId, knownProject);
    }
    return {status: 404, body: {error: '未知路径。'}};
  } catch (err) {
    if (err instanceof WorkbenchDraftError) return {status: err.status, body: {error: err.message, ...err.extra}};
    if (err instanceof WorkbenchEditError) return {status: 400, body: {error: err.message}};
    throw err;
  }
}

// 单写者存储：heldLocks 记录本实例持有的写锁（关闭时释放），chains 按项目串行化写请求。
export function createDraftStore({projectsRoot, writeEnabled = false}) {
  return {
    projectsRoot,
    writeEnabled,
    heldLocks: new Map(), // projectId → token
    chains: new Map(),    // projectId → 队列尾部 Promise
    async releaseAll() {
      let root = null;
      try { root = await realpath(this.projectsRoot); }
      catch { this.heldLocks.clear(); return; } // 根已不可达（断盘），锁文件随盘走，无从释放
      for (const [projectId, token] of [...this.heldLocks]) {
        this.heldLocks.delete(projectId);
        try {
          const current = await readFile(join(root, projectId, DRAFT_DIR, DRAFT_LOCK), 'utf8');
          if (current.includes(token)) await unlink(join(root, projectId, DRAFT_DIR, DRAFT_LOCK));
        } catch { /* 锁已被接管、释放或盘不可达：无需处理 */ }
      }
    },
  };
}
