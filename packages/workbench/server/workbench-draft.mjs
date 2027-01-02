import {workbenchCandidates} from './workbench-generation-ledger.mjs';
// 制作工作台 · 分镜草稿持久化（第四批 4A3，按 main bf49c04 已批准的 4A2 方案实现）。
// 本模块只做逻辑与请求体解析，返回 {status, body, allow?} 由 workbench.mjs 统一发送。
// 契约（docs/实施/制作工作台.md 4A2 独立草稿方案）：
// - 每期只有 <期数>/制作/workbench-draft.json 一个草稿文件（单文件整存整取），另有
//   同目录写锁 workbench-draft.lock 与保存临时文件；draft.json、project.json、
//   production.json、媒体与发布文件一律不回写。
// - 默认只读；仅 STUDIO_WORKBENCH_WRITE=1 且取得写锁才允许保存。目录只读、断盘、
//   另一实例持锁、草稿无法解析、路径含链接、来源漂移时都降级只读并在 writable
//   说明原因，不用缓存冒充保存成功。
// - GET 无草稿返回 404，附服务端重建的源分镜快照、三来源文件指纹（大小+SHA-256，
//   按字段比对不依赖键序）与可写状态；未知项目是纯 404。已有草稿返回磁盘版本、
//   内容、最新指纹与重建分镜；来源漂移时标只读冲突（conflict.kind=source_drift，
//   conflict.baseline 为旧基线），供人工比较，不暗示刷新能解决。
// - PUT 携带持久化版本 baseRevision（与页面内存 revision 分开），首存为 0 且必须
//   回执首存时看到的来源指纹。版本过期或来源漂移一律 409 并带当前磁盘版本与重算
//   指纹，磁盘原稿与基线不动。解锁是同一资源上的独立 PUT 命令
//   {action:'unlock', shotId, confirmed:true, baseRevision}，不与 doc 打包，同样
//   受漂移拦截；服务端按磁盘锁状态拒绝改写、移动或借保存解锁锁定镜头。
// - 服务端只认原始工程与已存草稿：镜头集合与 source/start/end/captionTexts/
//   candidateIds 与服务端口径不一致即 400；缺号、重号镜头过不了校验，保持只读
//   （writable.reason=storyboard_readonly）。
// - 同一期写请求按项目串行化：排队后重读磁盘、比对、再「临时文件+fsync+原子改名」，
//   失败删除临时文件保留上一版。跨进程写锁：link 原子获取；写锁陈旧（持锁进程死亡）
//   的接管在「接管互斥锁」（<写锁>.steal）保护下完成——互斥内权威重读并 rename 原子
//   偷锁，判定与偷锁之间不存在第三方穿插窗口，普通抢锁方在写锁存在时只会得到
//   EEXIST；互斥锁持有者存活或无法判定时宁可只读并明确告警，持有进程死亡由后来者
//   rename 原子夺走。写前复核锁内容确为本实例 token，失效即停止写（不凭内存放行）；
//   释放与清理只删自己的文件，非 ENOENT 故障按错误码脱敏记录。接管者中途崩溃安全：
//   偷走写锁后崩溃 → 写锁缺失可被干净获取；持互斥锁崩溃 → pid 死亡被后来者夺走。
// - 错误响应只含面向人的中文说明，不包含服务器绝对路径。
// - 威胁模型口径：projects 根本身是受信外接盘链接；期目录由白名单（listProjects）跳过
//   符号链接后选定，其后制作目录、来源、草稿、写锁一律不跟随子链接。同一本机用户的
//   进程在白名单检查之后篡改目录（如换成本用户自己的链接）不属于本服务的威胁模型，
//   与素材服务既有口径一致。
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, open, readdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { nativeCandidates,candidateMediaHash } from './workbench-shot-candidates.mjs';
import { readTimeline } from './workbench-timeline.mjs';
import {scanAssets} from './workbench-asset-index.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { assertTimelineLocks } from '../web/timeline-model.mjs';
import { buildStoryboard, validCandidatePath } from './workbench-storyboard.mjs';
import { WorkbenchEditError, validateDoc } from './workbench-storyboard-edit.mjs';

export const DRAFT_FILE = 'workbench-draft.json';
export const DRAFT_LOCK = 'workbench-draft.lock';
const DRAFT_DIR = '制作';
const probe=promisify(execFile);
const DRAFT_FORMAT = 1;
const BODY_LIMIT = 256 * 1024;
const SOURCE_FILES = [['draft', 'draft.json'], ['project', 'project.json'], ['production', 'production.json']];
const SAVE_FIELDS = ['baseRevision', 'sources', 'doc'];
const UNLOCK_FIELDS = ['action', 'shotId', 'confirmed', 'baseRevision'];
const DISK_FIELDS = ['audioHashes','candidateHashes','format', 'version', 'projectId', 'savedAt', 'sources', 'doc'];
const IMMUTABLE_LABELS = {
  draftAdded:'新增镜头标记', source: '来源', start: '原始时间', end: '原始时间', captionTexts: '字幕', candidateIds: '候选',
};
const EDITABLE_OF = shot => ({...(shot.draftAdded?{source:shot.source}:{}),adoptedCandidate:shot.adoptedCandidate ?? null,duration: shot.duration, narration: shot.narration, prompt: shot.prompt, referenceIds: shot.referenceIds});
const WRITE_LOCKED = {writable: {enabled: false, reason: 'write_locked'}};
const DRIFT_MESSAGE = '工程来源文件已变化，草稿转为只读冲突：请人工比较旧草稿与最新来源，刷新或重试都不会恢复保存，服务不会自动覆盖或改基线。';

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
// 指纹按字段比对，不依赖 JSON 键序；null 与缺文件等价。
const fingerEqual = (a, b) => {
  const left = a ?? null;
  const right = b ?? null;
  if (left === null || right === null) return left === right;
  return left.bytes === right.bytes && left.sha256 === right.sha256;
};
const sourcesEqual = (x, y) => SOURCE_FILES.every(([key]) => fingerEqual(x?.[key], y?.[key]));

// 首存回执的来源指纹：三键齐全，每键 null 或 {bytes, sha256}；多余键拒绝。
function validateSources(sources) {
  if (!object(sources)) fail(400, '首存（baseRevision 0）必须携带 sources 来源指纹回执。');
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
  if (![1,2].includes(raw.format)) throw new Error('草稿文件格式版本不受支持');
  if (!safeInteger(raw.version) || raw.version < 1) throw new Error('草稿文件版本号非法');
  if (raw.projectId !== projectId) throw new Error('草稿文件不属于该项目');
  if (typeof raw.savedAt !== 'string' || !raw.savedAt) throw new Error('草稿文件缺保存时间');
  if (!object(raw.sources) || SOURCE_FILES.some(([key]) => raw.sources[key] !== null && !fingerShape(raw.sources[key]))) {
    throw new Error('草稿文件来源指纹非法');
  }
  const doc = validateDoc(raw.doc); // 形态不对同样按损坏处理，不冒充可用草稿
  if (doc.projectId !== projectId) throw new Error('草稿文档与项目不符');
  const sourcesUsed=new Set(doc.shots.flatMap(s=>s.adoptedCandidate?[s.adoptedCandidate.source]:[]));
  if ('candidateHashes' in raw && (raw.format!==2 || !object(raw.candidateHashes) || Object.entries(raw.candidateHashes).some(([source,hash])=>!sourcesUsed.has(source)||typeof hash!=='string'||!/^[0-9a-f]{64}$/.test(hash))))
    throw new Error('草稿采用素材的指纹无效');
  const audioIds=new Set((doc.timeline?.authored?.audioClips??[]).map(c=>c.assetId));
  const audioHashes=raw.audioHashes??{};
  if(!object(audioHashes)||Object.keys(audioHashes).length!==audioIds.size||[...audioIds].some(id=>!Object.hasOwn(audioHashes,id)||!/^[a-f0-9]{64}$/.test(audioHashes[id])))throw new Error('草稿音频素材指纹无效');
  return {audioHashes,format:raw.format,version:raw.version,savedAt:raw.savedAt,sources:raw.sources,doc,candidateHashes:raw.candidateHashes ?? {}};
}

// 只读普通文件：不跟随符号链接（O_NOFOLLOW）。missing=不存在，unsafe=是链接。
async function readRegular(path) {
  let handle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (err) {
    if (err.code === 'ENOENT') return {kind: 'missing'};
    if (err.code === 'ELOOP') return {kind: 'unsafe'};
    throw err; // EIO/EBUSY 交给上层按断盘处理
  }
  try { return {kind: 'raw', raw: await handle.readFile()}; }
  finally { await handle.close().catch(err => { if (err.code !== 'ENOENT') console.warn('草稿文件句柄关闭失败：', err.code); }); }
}

// VideoKit align() writes timing placeholders before generated media exists.
// Keep explicit edits and existing files authoritative. Only a unique same-id
// project record may supply a replacement; never infer it from a basename,
// candidate order, or the existence of an unrelated export.
async function resolveAlignmentPlaceholders(dir, aligned, project, shots) {
  if (!Number.isFinite(aligned?.match) || !Array.isArray(project?.shots)) return;
  const byId = new Map(), counts = new Map();
  for (const s of project.shots) {
    // Match buildStoryboard's identifier normalization and duplicate policy.
    const id = typeof s?.id === 'string' ? s.id.trim() : '';
    if (id) byId.set(id, byId.has(id) ? null : s);
  }
  for (const s of shots) counts.set(s.id, (counts.get(s.id) ?? 0) + 1);
  for (const s of shots) {
    const source=byId.get(s.id)?.source;
    if (!/^shot-\d{2,}$/.test(s.id) || counts.get(s.id)!==1 || s.source!==`assets/${s.id}.mp4`
        || source===s.source || !validCandidatePath(source) || !source.startsWith('assets/')
        || /(?:^|\/)wb-draw-[a-f0-9]{64}\./.test(source)) continue;
    // Only ENOENT is proof of a missing placeholder. Never reinterpret a
    // permission error, a symlink, or an unreadable file as an invitation to substitute.
    try { await lstat(join(dir,s.source)); continue; }
    catch(e) { if(e.code!=='ENOENT') continue; }
    const path=join(dir,source);
    if(await realpath(path).catch(()=>null)===path && (await lstat(path).catch(()=>null))?.isFile()) s.source=source;
  }
}

// 读取三来源文件与草稿文件。缺文件按 null 指纹处理；解析失败按缺失处理并告警；
// 草稿文件存在但无法解析记 corrupt、是链接记 draftUnsafe（可读快照、拒绝写入）。
// 制作目录缺失或本身是链接时不读任何内容：来源一律 null，不跟随子链接。
async function readState(rootReal, projectId) {
  const dir = join(rootReal, projectId, DRAFT_DIR);
  let dirState = 'ok';
  try {
    const info = await lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) dirState = 'unsafe';
  } catch (err) {
    if (err.code === 'ENOENT') dirState = 'missing';
    else throw err;
  }
  const skipNotice = dirState === 'missing'
    ? '制作目录不存在，无法读取来源与草稿'
    : '制作目录是符号链接或不是目录，已按只读降级';
  if (dirState !== 'ok') {
    const built = buildStoryboard({projectId});
    return {
      dirState,
      sources: {draft: null, project: null, production: null},
      storyboard: {projectId, shots: built.shots, warnings: [skipNotice, ...built.warnings]},
      draft: null, corrupt: false, draftUnsafe: false,
    };
  }
  const sources = {};
  const parsed = {};
  const notices = [];
  for (const [key, name] of SOURCE_FILES) {
    const file = await readRegular(join(dir, name));
    if (file.kind === 'missing') { sources[key] = null; parsed[key] = undefined; continue; }
    if (file.kind === 'unsafe') {
      sources[key] = null; parsed[key] = undefined;
      notices.push(`${name} 是符号链接，已按缺失处理`);
      continue;
    }
    sources[key] = {bytes: file.raw.length, sha256: createHash('sha256').update(file.raw).digest('hex')};
    try { parsed[key] = JSON.parse(file.raw); }
    catch { parsed[key] = undefined; notices.push(`${name} 无法解析，按缺失处理`); }
  }
  const built = buildStoryboard({projectId, draft: parsed.draft, project: parsed.project, production: parsed.production});
  await resolveAlignmentPlaceholders(dir,parsed.draft,parsed.project,built.shots);
  const native = await nativeCandidates(dir,parsed.project,built.shots);
  const workbench = await workbenchCandidates(dir,projectId);
  const all = [...native,...workbench,...(built.candidates ?? [])];
  const candidates = all.filter((c,index)=>!all.some(other=>other.id===c.id && (other.shotId!==c.shotId || other.source!==c.source)) && all.findIndex(other=>other.id===c.id)===index);
  // Old manifests report 'no video record' when the actual Flow evidence lives
  // only in the project/receipt pair; don't contradict the verified catalog.
  const superseded = new Set(native.map(c=>'无视频记录：'+c.shotId));
  const storyboard = {projectId,shots:built.shots,warnings:[...notices,...built.warnings.filter(w=>!superseded.has(w))],...(candidates.length?{candidates}:{})};

  let draft = null;
  let corrupt = false;
  let draftUnsafe = false;
  const draftFile = await readRegular(join(dir, DRAFT_FILE));
  if (draftFile.kind === 'unsafe') draftUnsafe = true; // 不通过链接读草稿，也不覆盖链接
  if (draftFile.kind === 'raw') {
    try { draft = validateDiskEnvelope(JSON.parse(draftFile.raw), projectId); draft.originalBytes=draftFile.raw; }
    catch { corrupt = true; draft = null; }
  }
  return {dirState, sources, storyboard, draft, corrupt, draftUnsafe};
}

const lockPathOf = (rootReal, projectId) => join(rootReal, projectId, DRAFT_DIR, DRAFT_LOCK);

// 读锁内容：missing=无锁，unsafe=锁路径是链接（拒绝写入，不跟随）。
async function readLock(path) {
  const file = await readRegular(path);
  if (file.kind === 'missing') return {kind: 'missing'};
  if (file.kind === 'unsafe') return {kind: 'unsafe'};
  return {kind: 'raw', raw: file.raw.toString('utf8')};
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

// 清理自己的临时/监狱文件：非 ENOENT 故障按错误码脱敏记录，不吞错。
async function unlinkQuiet(path, label) {
  try { await unlink(path); }
  catch (err) { if (err.code !== 'ENOENT') console.warn(`${label}失败：`, err.code); }
}

// 可写探测：写开关 → 写锁持有校验（不凭内存放行）→ 接管互斥锁状态。互斥锁存活
// 持有者（含本进程另一实例）＝接管进行中，按普通只读；死 pid、损坏、无法判定
// ＝残留，一律只读并提示人工核对，不误报可写。
async function probeWritable(store, rootReal, projectId) {
  if (!store.writeEnabled) return {enabled: false, reason: 'write_disabled'};
  const residue = async () => {
    const mutex = await readLock(stealMutexPathOf(lockPathOf(rootReal, projectId)));
    if (mutex.kind === 'missing') return {enabled: true, reason: null};
    if (mutex.kind === 'unsafe') {
      console.warn('接管互斥锁是符号链接，无法判定持有者，按残留处理：', 'ELOOP');
      return STEAL_MUTEX_RESIDUE.writable;
    }
    let holder;
    try { holder = JSON.parse(mutex.raw); } catch {
      console.warn('接管互斥锁无法解析，按残留处理');
      return STEAL_MUTEX_RESIDUE.writable;
    }
    if (holder.pid === process.pid || pidAlive(holder.pid)) return {enabled: false, reason: 'write_locked'};
    console.warn('接管互斥锁残留（持有进程已死），按只读处理，请人工核对后删除');
    return STEAL_MUTEX_RESIDUE.writable;
  };
  const token = store.heldLocks.get(projectId);
  if (token !== undefined) {
    // 不凭内存放行：锁文件必须仍是本实例的 token
    const lock = await readLock(lockPathOf(rootReal, projectId));
    if (lock.kind === 'raw' && lock.raw.includes(token)) return await residue();
    store.heldLocks.delete(projectId);
    if (lock.kind !== 'missing') return {enabled: false, reason: 'write_locked'};
    // 锁文件已消失＝无人持有，落到下方自由竞争判定
  }
  const raw = await readLock(lockPathOf(rootReal, projectId));
  if (raw.kind === 'missing') return await residue();
  if (raw.kind === 'unsafe') return {enabled: false, reason: 'write_locked'};
  if (lockStale(raw.raw)) return await residue();
  return {enabled: false, reason: 'write_locked'};
}

async function checkDirWritable(rootReal, projectId) {
  try {
    const info = await lstat(join(rootReal, projectId, DRAFT_DIR));
    if (!info.isDirectory() || info.isSymbolicLink()) return 'unsafe';
    return 'ok';
  } catch (err) {
    if (err.code === 'ENOENT') return 'missing';
    if (err.code === 'ELOOP') return 'unsafe';
    throw err;
  }
}

// 写前复核：本实例必须确实持有锁文件（内容含自己的 token）。
// 失效（被替换/链接化）→ 停止写；消失＝无人持有 → 原子重取。
export async function verifyLockOwnership(store, rootReal, projectId) {
  const token = store.heldLocks.get(projectId);
  if (token === undefined) return ensureLock(store, rootReal, projectId);
  const path = lockPathOf(rootReal, projectId);
  const lock = await readLock(path);
  if (lock.kind === 'raw' && lock.raw.includes(token)) return true;
  store.heldLocks.delete(projectId);
  if (lock.kind !== 'missing') {
    console.warn('草稿写锁失效，停止写入：', lock.kind === 'unsafe' ? 'ELOOP' : 'token-mismatch');
    return false;
  }
  return ensureLock(store, rootReal, projectId);
}

// 自愈清扫：接管成功后清掉历史崩溃留下的监狱文件（写锁与接管互斥锁两处，
// 持有进程已死或无法解析才删）。
async function sweepJails(dir) {
  let names;
  try { names = await readdir(dir); }
  catch (err) { if (err.code !== 'ENOENT') console.warn('草稿监狱清扫失败：', err.code); return; }
  const prefixes = [`${DRAFT_LOCK}.jail.`, `${DRAFT_LOCK}.steal.jail.`];
  for (const name of names) {
    if (!prefixes.some(prefix => name.startsWith(prefix))) continue;
    const jailPath = join(dir, name);
    const lock = await readLock(jailPath);
    if (lock.kind === 'missing') { await unlinkQuiet(jailPath, '草稿监狱文件清理'); continue; }
    if (lock.kind !== 'raw') continue; // 是链接：不动
    try {
      const {pid} = JSON.parse(lock.raw);
      if (pid === process.pid || !pidAlive(pid)) await unlinkQuiet(jailPath, '草稿监狱文件清理');
    } catch { await unlinkQuiet(jailPath, '草稿监狱文件清理'); }
  }
}

// 接管互斥锁（<写锁>.steal）：所有「判定陈旧 → 偷走写锁」的接管动作必须在持有它
// 之后进行，互斥内的权威重读 + rename 之间不存在第三方可穿插的窗口。它只允许原子
// 独占创建（link），存在即残留——无论持有进程是否死亡、内容是否损坏或无法判定——
// 任何实例都绝不自动移走：曾用「判死 rename 夺走」处理残留，会把同一 TOCTOU 向上
// 转移（夺互斥与互斥内偷写锁交错即双写）。遇到残留一律只读并给出人工核对提示；
// 主锁单独陈旧仍可在互斥内安全接管。正常释放只删除本实例持有的互斥锁（token 比对）。
// 接管者中途崩溃安全：持互斥时崩溃 → 残留使该期只读（人工核对后删除恢复）；
// 偷走写锁后崩溃 → 写锁缺失，他人可干净获取（互斥已随临界区释放）。
const stealMutexPathOf = lockPath => `${lockPath}.steal`;
const STEAL_MUTEX_RESIDUE = {writable: {enabled: false, reason: 'steal_mutex_stale'}};
const RESIDUE_MESSAGE = '草稿接管互斥锁存在残留（可能来自异常退出的接管）：为避免并发覆盖已按只读处理，请人工核对当期制作目录下的 workbench-draft.lock.steal，确认无误后删除再重试。';

async function acquireStealMutex(mutexPath) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const token = randomUUID();
    const tmp = `${mutexPath}.${process.pid}.${token}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify({pid: process.pid, token, at: new Date().toISOString()}), {flag: 'wx'});
    } catch (err) {
      await unlinkQuiet(tmp, '接管互斥临时文件清理');
      if (err.code === 'ENOENT') fail(400, '该期没有制作目录，无法保存草稿。');
      if (err.code === 'EACCES' || err.code === 'EROFS') fail(503, '草稿目录暂不可写，请检查磁盘或权限后重试。');
      throw err;
    }
    try {
      await link(tmp, mutexPath);
      await unlinkQuiet(tmp, '接管互斥临时文件清理');
      return token;
    } catch (err) {
      await unlinkQuiet(tmp, '接管互斥临时文件清理');
      if (err.code !== 'EEXIST') throw err;
      const lock = await readLock(mutexPath);
      if (lock.kind === 'missing') continue; // 刚被持有者正常释放：重试 link
      if (lock.kind === 'unsafe') {
        console.warn('接管互斥锁是符号链接，无法判定持有者，按残留处理：', 'ELOOP');
        fail(403, RESIDUE_MESSAGE, STEAL_MUTEX_RESIDUE);
      }
      let holder;
      try { holder = JSON.parse(lock.raw); } catch {
        console.warn('接管互斥锁无法解析，按残留处理');
        fail(403, RESIDUE_MESSAGE, STEAL_MUTEX_RESIDUE);
      }
      if (holder.pid === process.pid || pidAlive(holder.pid)) return null; // 接管进行中（存活持有者）：不穿插、按普通只读
      // 残留（持有进程已死）：存在即残留，绝不自动移走——曾用「判死 rename 夺走」
      // 处理，会把同一 TOCTOU 向上转移（夺互斥与互斥内偷写锁交错即双写）。
      console.warn('接管互斥锁残留（持有进程已死），按只读处理，请人工核对后删除');
      fail(403, RESIDUE_MESSAGE, STEAL_MUTEX_RESIDUE);
    }
  }
  // 循环耗尽＝连续撞上释放窗口（最后一次观测为 missing），不能断言残留：
  // 按「接管进行中」只读处理，绝不提示人工删除（此刻持有者可能仍在临界区）。
  console.warn('接管互斥锁多次争用未决，按接管进行中处理，本实例只读');
  return null;
}

async function releaseStealMutex(mutexPath, token) {
  try {
    const lock = await readLock(mutexPath);
    if (lock.kind === 'raw' && lock.raw.includes(token)) await unlink(mutexPath);
    else if (lock.kind === 'unsafe') console.warn('接管互斥锁是符号链接，释放跳过：', 'ELOOP');
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('接管互斥锁释放失败：', err.code);
  }
}

// 取写锁：临时文件 + 原子 link。写锁存在但陈旧（持锁进程已死）时，进入接管互斥锁，
// 在互斥内做权威重读与 rename 接管；互斥残留时只读（入口统一判定，含主锁缺失的
// 干净 link 路径，避免 GET 只读而写放行的矛盾）。link 成功后复核内容确为本实例
// token，不凭内存放行。
async function ensureLock(store, rootReal, projectId) {
  const path = lockPathOf(rootReal, projectId);
  const entryMutex = await readLock(stealMutexPathOf(path));
  if (entryMutex.kind !== 'missing') {
    let holder;
    if (entryMutex.kind === 'unsafe') {
      console.warn('接管互斥锁是符号链接，无法判定持有者，按残留处理：', 'ELOOP');
      fail(403, RESIDUE_MESSAGE, STEAL_MUTEX_RESIDUE);
    }
    try { holder = JSON.parse(entryMutex.raw); } catch {
      console.warn('接管互斥锁无法解析，按残留处理');
      fail(403, RESIDUE_MESSAGE, STEAL_MUTEX_RESIDUE);
    }
    if (holder.pid === process.pid || pidAlive(holder.pid)) return false; // 接管进行中：本实例只读
    console.warn('接管互斥锁残留（持有进程已死），按只读处理，请人工核对后删除');
    fail(403, RESIDUE_MESSAGE, STEAL_MUTEX_RESIDUE);
  }
  const token = randomUUID();
  const content = JSON.stringify({pid: process.pid, token, at: new Date().toISOString()});
  const tmp = `${path}.${process.pid}.${token}.tmp`;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      await writeFile(tmp, content, {flag: 'wx'});
    } catch (err) {
      if (err.code === 'ENOENT') fail(400, '该期没有制作目录，无法保存草稿。');
      if (err.code === 'EACCES' || err.code === 'EROFS') fail(503, '草稿目录暂不可写，请检查磁盘或权限后重试。');
      throw err;
    }
    try {
      await link(tmp, path);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const lock = await readLock(path);
      if (lock.kind === 'raw' && !lockStale(lock.raw)) return false; // 活锁持有：本实例只读
      if (lock.kind === 'unsafe') {
        console.warn('草稿写锁是符号链接，拒绝写入：', 'ELOOP');
        return false;
      }
      // 写锁缺失（他人接管中）或陈旧：进接管互斥锁统一裁定，杜绝判定与偷锁之间的穿插。
      // 互斥锁残留（持有进程已死）时 acquireStealMutex 直接 403 只读（绝不移走）。
      const mutexPath = stealMutexPathOf(path);
      const mutexToken = await acquireStealMutex(mutexPath);
      if (mutexToken === null) return false; // 接管进行中（存活持有者）：本实例只读
      try {
        const fresh = await readLock(path); // 互斥内的权威裁定：此刻写锁的真实状态
        if (fresh.kind === 'missing') continue; // 上一接管者已偷走、尚未装新锁：外层重试 link
        if (fresh.kind === 'unsafe') {
          console.warn('草稿写锁是符号链接，拒绝写入：', 'ELOOP');
          return false;
        }
        if (!lockStale(fresh.raw)) return false; // 活锁出现（他人接管完成或正常持有）：只读
        const jail = `${path}.jail.${process.pid}.${randomUUID()}`;
        try { await rename(path, jail); }
        catch (stealErr) {
          if (stealErr.code === 'ENOENT') continue;
          if (stealErr.code === 'EACCES' || stealErr.code === 'EROFS') fail(503, '草稿目录暂不可写，请检查磁盘或权限后重试。');
          throw stealErr;
        }
        await unlinkQuiet(jail, '草稿监狱文件清理');
      } finally {
        await releaseStealMutex(mutexPath, mutexToken);
      }
      continue;
    } finally {
      await unlinkQuiet(tmp, '草稿临时锁清理');
    }
    // link 成功：复核文件内容确为本实例 token，不凭内存放行
    const lock = await readLock(path);
    if (lock.kind === 'raw' && lock.raw.includes(token)) {
      store.heldLocks.set(projectId, token);
      await sweepJails(dirname(path));
      return true;
    }
    if (lock.kind === 'unsafe') {
      console.warn('草稿写锁取得后被链接替换，停止写入：', 'ELOOP');
      return false;
    }
    // 内容不符或文件刚被外部删除：丢弃本轮重试
  }
  console.warn('草稿写锁多次争用未决，按只读处理');
  return false;
}

export function runExclusive(store, projectId, job) {
  const prev = store.chains.get(projectId);
  const run = (prev ?? Promise.resolve()).then(job, job); // 前任成败不阻塞后续
  store.chains.set(projectId, run);
  const cleanup = () => { if (store.chains.get(projectId) === run) store.chains.delete(projectId); };
  run.then(cleanup, cleanup);
  return run;
}

function assertSameSources(baseline, recomputed, currentVersion) {
  if (!sourcesEqual(baseline, recomputed)) {
    fail(409, DRIFT_MESSAGE, {currentVersion, sources: recomputed});
  }
}

// 镜头集合与不可变字段必须与服务端口径一致；enforceLocks 时锁定镜头的位置与可编辑
// 字段必须原样保留（加锁允许，解锁与改写、移动一律拒绝）。
function checkGroundShots(groundShots, doc, enforceLocks) {
  const groundIds = new Set(groundShots.map(shot=>shot.id));
  const clientById = new Map(doc.shots.map(shot => [shot.id, shot]));
  if(groundShots.some(s=>!clientById.has(s.id)&&(!s.draftAdded||s.locked))
    || doc.shots.some(s=>!groundIds.has(s.id)&&(!s.draftAdded||s.locked||s.adoptedCandidate||!(s.duration>0))))
    fail(400, '草稿镜头集合与服务器口径不一致：缺号、重号或非法增删镜头不可保存。');
  for (const ground of groundShots) {
    const client = clientById.get(ground.id);
    if(!client)continue;
    for (const [key, label] of Object.entries(IMMUTABLE_LABELS)) {
      if(key==='source' && ground.draftAdded && client.draftAdded && !ground.locked && !ground.adoptedCandidate && !client.adoptedCandidate) continue;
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
// 改名前最后复核写锁仍在手（双重复核之二）：丢失即放弃，磁盘保持上一版。
async function preserveV1(path,prior) {
  const backup=path+'.v1-backup', tmp=backup+'.'+randomUUID()+'.tmp';
  const existing=await lstat(backup).catch(err=>{if(err.code!=='ENOENT')throw err;});
  if(existing && !existing.isFile()) fail(409,'旧版备份路径不可用；现有草稿未覆盖。');
  if(!existing){
    const f=await open(tmp,'wx',0o600);
    try {
      await f.writeFile(prior.originalBytes);await f.sync(); await f.close();
      try {await link(tmp,backup);} catch(err){if(err.code!=='EEXIST')throw err;}
    }finally{await f.close(); await unlinkQuiet(tmp,'旧版草稿备份临时文件清理');}
  }
  const saved=await readRegular(backup), current=await readRegular(path);
  if(saved.kind!=='raw'||current.kind!=='raw'||!saved.raw.equals(prior.originalBytes)||!current.raw.equals(prior.originalBytes))
    fail(409,'旧版备份与待升级草稿不一致，未覆盖草稿或备份；请人工核对。');
}
async function persist(rootReal, projectId, version, baselineSources, doc, ownedToken, prior=null, candidateHashes={}, audioHashes={}) {
  const envelope = {
    format: prior?.format===2 || doc.timeline || doc.shots.some(s=>s.adoptedCandidate||s.draftAdded) ? 2 : DRAFT_FORMAT,
    version,
    projectId,
    ...(Object.keys(audioHashes).length?{audioHashes}:{}),
    ...(Object.keys(candidateHashes).length?{candidateHashes}:{}),
    savedAt: new Date().toISOString(),
    sources: {draft: baselineSources.draft ?? null, project: baselineSources.project ?? null, production: baselineSources.production ?? null},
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
    if(prior?.format===1 && envelope.format===2) await preserveV1(path,prior);
    if (ownedToken !== undefined) {
      const lock = await readLock(lockPathOf(rootReal, projectId));
      if (lock.kind !== 'raw' || !lock.raw.includes(ownedToken)) {
        fail(403, '另一实例正在写入该期草稿，当前实例只读。', WRITE_LOCKED);
      }
    }
    await rename(tmp, path);
  } catch (err) {
    await unlinkQuiet(tmp, '草稿临时文件清理');
    if (err instanceof WorkbenchDraftError) throw err;
    if (err.code === 'EACCES' || err.code === 'EROFS') fail(503, '草稿目录暂不可写，请检查磁盘或权限后重试。');
    console.error('草稿写入失败：', err.code ?? err.name); // 只留服务端日志排障，不回传给客户端
    fail(503, '草稿保存失败，原草稿保持不变，请稍后重试。');
  }
  return envelope;
}

// Cache only by digest of the verified file, not basename or browser metadata.
const audioDurations=new Map();
async function sourceDuration(path,hash) {
  if(audioDurations.has(hash))return audioDurations.get(hash);
  let info;
  try {
    const {stdout}=await probe('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-format_whitelist','wav,mp3,mov,mp4,m4a,3gp,3g2,mj2,aac,flac,ogg','-show_entries','stream=codec_type,duration:format=duration','-of','json',path],{timeout:10000,maxBuffer:512*1024});
    info=JSON.parse(stdout);
  }catch(e){if(e.code==='ENOENT')fail(503,'需要本地 ffprobe 来核对音频源时长。');fail(400,'音频素材无法探测。');}
  const audio=info.streams?.find(s=>s.codec_type==='audio'),duration=Number(audio?.duration??info.format?.duration);
  if(!audio||!Number.isFinite(duration)||duration<=0)fail(400,'媒体缺少有效音轨。');
  if(audioDurations.size>=1024)audioDurations.clear();
  audioDurations.set(hash,duration);
  return duration;
}
async function checkMediaAndCaptions(root, projectId, storyboard, doc, prior=null) {
  const hashes=new Map();
  // Indices address the same filtered source caption list that the UI displays.
  if (Object.keys(doc.timeline?.captions ?? {}).length) {
    const {captions} = await readTimeline(root,projectId);
    if (Object.keys(doc.timeline.captions).some(index=>Number(index)>=captions.length)) fail(400,'字幕索引已失效，请重读时间轴。');
  }
  const boundShots=doc.shots.filter(s=>s.draftAdded && s.source!==null);
  const registered=boundShots.length?new Set((await scanAssets(root,projectId)).filter(a=>['image','video'].includes(a.kind)&&a.path.startsWith('制作/assets/')).map(a=>a.path.slice('制作/'.length))):new Set();
  for(const shot of doc.shots) {
    // New shots own only a safe, existing project asset, never an arbitrary host path.
    // null is an intentional planning placeholder, not a fake media path.
    if(shot.draftAdded && shot.source!==null && (!registered.has(shot.source)||!await candidateMediaHash(join(root,projectId,DRAFT_DIR),shot.source)))
      fail(400,'新增镜头来源缺失或路径不安全，请重新选择。');
    if(shot.draftAdded && shot.source && /^wb-draw-[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(shot.source.split('/').at(-1))){
      const {canBindFirstFrame}=await import('./workbench-first-frame.mjs');
      if(!await canBindFirstFrame(join(root,projectId,DRAFT_DIR),projectId,shot.source,prior,shot))fail(400,'首帧素材与本镜原任务或当前保存版本不符，请重新核对。');
    }
    const c=shot.adoptedCandidate;
    if(!c) continue;
    if(!storyboard.candidates?.some(row=>row.shotId===shot.id && row.id===c.id && row.source===c.source))
      fail(400,`分镜 ${shot.id} 的候选没有唯一的项目媒体关联。`);
    const sha=hashes.get(c.source) ?? await candidateMediaHash(join(root,projectId,DRAFT_DIR),c.source);
    if(!sha) fail(400,'候选媒体已缺失或路径不安全，请重新选择。');
    const old=prior?.doc.shots.find(s=>s.id===shot.id)?.adoptedCandidate;
    if(old && old.id===c.id && old.source===c.source && prior.candidateHashes?.[c.source]!==sha)
      fail(409,'已采用的媒体发生变化或缺少历史指纹，请先恢复原稿并保存，重新核对媒体后再采用。');
    hashes.set(c.source,sha);
  }
  const audioHashes={};
  const clips=doc.timeline?.authored?.audioClips??[];
  if(clips.length){
    const entries=await scanAssets(root,projectId,{sourceAudioOnly:true});
    const index=new Map(entries.map(a=>[a.id,a]));
    for(const id of new Set(clips.map(c=>c.assetId))){
      const a=index.get(id),base=join(root,projectId,DRAFT_DIR);
      if(!a) fail(400,'所选音频未收录在本项目制作素材目录。');
      if(a.bytes>100*1024*1024)fail(400,'单个音频素材不得超过 100 MiB。');
      const source=a.path.slice('制作/'.length),sha=await candidateMediaHash(base,source);
      if(!sha)fail(400,'音频素材已缺失或路径不安全，请重新选择。');
      if(prior?.audioHashes?.[id] && prior.audioHashes[id]!==sha) fail(409,'已保存的音频素材内容变化，请先移除旧引用、保存后重新选择。');
      if(/^wb-tts-[a-f0-9]{64}\.(?:wav|mp3)$/u.test(a.name)){
        const {narrationPin}=await import('./workbench-narration.mjs');
        const pin=await narrationPin(base,projectId,a.name);
        if(a.path!=='制作/assets/'+a.name || pin?.sha256!==sha)fail(409,'配音素材与已确认的生成回执不一致。');
      }
      const duration=await sourceDuration(join(base,source),sha);
      if(clips.some(c=>c.assetId===id&&c.sourceOut>duration+.001))fail(400,'音频片段出点超出素材时长。');
      if(await candidateMediaHash(base,source)!==sha)fail(409,'音频素材在校验期间发生变化。');
      audioHashes[id]=sha;
    }
  }
  return {video:Object.fromEntries(hashes),audio:audioHashes};
}
async function saveJob(store, rootReal, projectId, {baseRevision, sources, doc}) {
  const dirState = await checkDirWritable(rootReal, projectId);
  if (dirState === 'missing') fail(400, '该期没有制作目录，无法保存草稿。');
  if (dirState === 'unsafe') {
    fail(403, '制作目录是符号链接，已按只读降级，拒绝写入。', {writable: {enabled: false, reason: 'draft_dir_unsafe'}});
  }
  if (!await verifyLockOwnership(store, rootReal, projectId)) fail(403, '另一实例正在写入该期草稿，当前实例只读。', WRITE_LOCKED);
  const state = await readState(rootReal, projectId);
  if (state.corrupt) fail(409, '草稿文件无法解析，为防覆盖请人工处理后再保存。', {currentVersion: null});
  if (state.draftUnsafe) fail(409, '草稿文件路径是符号链接，已按只读降级，请人工处理。', {currentVersion: null});
  if (state.draft) {
    if (baseRevision !== state.draft.version) {
      fail(409, '草稿已被其他窗口保存，请刷新后基于新版本修改。',
        {currentVersion: state.draft.version, sources: state.sources});
    }
    assertSameSources(state.draft.sources, state.sources, state.draft.version);
    checkGroundShots(state.draft.doc.shots, doc, true);
    try {assertTimelineLocks(state.draft.doc,doc);} catch(e){fail(400,e.message);}
    const hashes=await checkMediaAndCaptions(rootReal,projectId,state.storyboard,doc,state.draft);
    const envelope = await persist(rootReal, projectId, state.draft.version + 1, state.draft.sources, doc, store.heldLocks.get(projectId),state.draft,hashes.video,hashes.audio);
    return {draft:envelope.doc,...(envelope.audioHashes?{audioHashes:envelope.audioHashes}:{}),...(envelope.candidateHashes?{candidateHashes:envelope.candidateHashes}:{}),version: envelope.version, sources: state.sources, writable: {enabled: true, reason: null}};
  }
  if (baseRevision !== 0) {
    fail(409, '尚无草稿：请以 baseRevision 0 首存。', {currentVersion: 0, sources: state.sources});
  }
  assertSameSources(sources, state.sources, 0);
  // 首存的镜头集合以服务端重建为准；缺号、重号的分镜过不了校验，保持只读。
  try { validateDoc({projectId, shots: state.storyboard.shots, warnings: state.storyboard.warnings}); }
  catch (err) { fail(400, `当前分镜不能保存草稿（缺号、重号保持只读）：${err.message}`); }
  checkGroundShots(state.storyboard.shots, doc, false);
  if(doc.timeline?.authored)try{assertTimelineLocks(state.storyboard,doc);}catch(e){fail(400,e.message);}
  const hashes=await checkMediaAndCaptions(rootReal,projectId,state.storyboard,doc);
  const envelope = await persist(rootReal, projectId, 1, state.sources, doc, store.heldLocks.get(projectId),null,hashes.video,hashes.audio);
  return {draft:envelope.doc,...(envelope.audioHashes?{audioHashes:envelope.audioHashes}:{}),...(envelope.candidateHashes?{candidateHashes:envelope.candidateHashes}:{}),version: 1, sources: state.sources, writable: {enabled: true, reason: null}};
}

async function unlockJob(store, rootReal, projectId, {shotId, baseRevision}) {
  const dirState = await checkDirWritable(rootReal, projectId);
  if (dirState === 'missing') fail(400, '该期没有制作目录，无法保存草稿。');
  if (dirState === 'unsafe') {
    fail(403, '制作目录是符号链接，已按只读降级，拒绝写入。', {writable: {enabled: false, reason: 'draft_dir_unsafe'}});
  }
  if (!await verifyLockOwnership(store, rootReal, projectId)) fail(403, '另一实例正在写入该期草稿，当前实例只读。', WRITE_LOCKED);
  const state = await readState(rootReal, projectId);
  if (state.corrupt) fail(409, '草稿文件无法解析，为防覆盖请人工处理后再操作。', {currentVersion: null});
  if (state.draftUnsafe) fail(409, '草稿文件路径是符号链接，已按只读降级，请人工处理。', {currentVersion: null});
  if (!state.draft) fail(400, '尚无草稿，没有可解锁的分镜。');
  if (baseRevision !== state.draft.version) {
    fail(409, '草稿已被其他窗口保存，请刷新后重试解锁。',
      {currentVersion: state.draft.version, sources: state.sources});
  }
  assertSameSources(state.draft.sources, state.sources, state.draft.version);
  const index = state.draft.doc.shots.findIndex(shot => shot.id === shotId);
  if (index === -1) fail(400, `分镜不存在：${shotId}`);
  if (!state.draft.doc.shots[index].locked) fail(400, `分镜 ${shotId} 本就未锁定，无需解锁。`);
  const doc = {...state.draft.doc, shots: state.draft.doc.shots.map((shot, i) => i === index ? {...shot, locked: false} : shot)};
  // 解锁只改锁状态：来源指纹基线原样保留，后续保存仍按原基线检测来源漂移。
  const envelope = await persist(rootReal, projectId, state.draft.version + 1, state.draft.sources, doc, store.heldLocks.get(projectId),state.draft,state.draft.candidateHashes,state.draft.audioHashes);
  return {draft:envelope.doc,...(envelope.audioHashes?{audioHashes:envelope.audioHashes}:{}),...(envelope.candidateHashes?{candidateHashes:envelope.candidateHashes}:{}),version: envelope.version, sources: state.sources, writable: {enabled: true, reason: null}};
}

function writableFor(lockView, state, drift, saveable) {
  if (!lockView.enabled) return lockView; // write_disabled / write_locked
  if (state.dirState === 'missing') return {enabled: false, reason: 'draft_dir_missing'};
  if (state.dirState === 'unsafe') return {enabled: false, reason: 'draft_dir_unsafe'};
  if (state.draftUnsafe) return {enabled: false, reason: 'draft_unsafe'};
  if (state.corrupt) return {enabled: false, reason: 'draft_unreadable'};
  if (drift) return {enabled: false, reason: 'source_drift'};
  if (!saveable) return {enabled: false, reason: 'storyboard_readonly'};
  return {enabled: true, reason: null};
}

async function getDraftHandler(store, rootReal, projectId, knownProject) {
  if (!knownProject) return {status: 404, body: {error: '项目不存在。'}};
  const state = await readState(rootReal, projectId);
  const drift = state.draft ? !sourcesEqual(state.draft.sources, state.sources) : false;
  let saveable = true;
  if (!state.draft && state.dirState === 'ok') {
    try { validateDoc({projectId, shots: state.storyboard.shots, warnings: state.storyboard.warnings}); }
    catch { saveable = false; }
  }
  const lockView = await probeWritable(store, rootReal, projectId);
  const writable = writableFor(lockView, state, drift, saveable);
  const conflict = drift ? {kind: 'source_drift', baseline: state.draft.sources} : null;
  if (state.draft) {
    return {status: 200, body: {
      draft: state.draft.doc, version:state.draft.version, ...(Object.keys(state.draft.audioHashes).length?{audioHashes:state.draft.audioHashes}:{}), sources:state.sources, ...(Object.keys(state.draft.candidateHashes).length?{candidateHashes:state.draft.candidateHashes}:{}),
      storyboard: state.storyboard, conflict, writable,
    }};
  }
  if (state.draftUnsafe) {
    return {status: 404, body: {
      error: '草稿文件路径是符号链接，已按只读降级，请人工处理。',
      draft: null, version: null, storyboard: state.storyboard, sources: state.sources, conflict, writable,
    }};
  }
  if (state.corrupt) {
    return {status: 404, body: {
      error: '草稿文件无法解析，请人工处理后重试。',
      draft: null, version: null, storyboard: state.storyboard, sources: state.sources, conflict, writable,
    }};
  }
  return {status: 404, body: {
    error: '尚无草稿。',
    draft: null, version: 0, storyboard: state.storyboard, sources: state.sources, conflict: null, writable,
  }};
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
  // 解锁是独立 PUT 命令：{action:'unlock', shotId, confirmed, baseRevision}，不与 doc 打包
  if (body.action !== undefined) {
    if (body.action !== 'unlock') fail(400, `不支持的 action：${String(body.action)}（仅支持 unlock）`);
    for (const key of Object.keys(body)) if (!UNLOCK_FIELDS.includes(key)) fail(400, `请求含未知字段：${key}`);
    const baseRevision = parseBaseRevision(body.baseRevision);
    if (typeof body.shotId !== 'string' || !body.shotId) fail(400, 'shotId 必须是非空字符串。');
    if (body.confirmed !== true) fail(400, '解锁需要显式确认（confirmed: true），且不能与内容改动打包。');
    const result = await runExclusive(store, projectId, () => unlockJob(store, rootReal, projectId, {shotId: body.shotId, baseRevision}));
    return {status: 200, body: result};
  }
  for (const key of Object.keys(body)) if (!SAVE_FIELDS.includes(key)) fail(400, `请求含未知字段：${key}`);
  const baseRevision = parseBaseRevision(body.baseRevision);
  if (!object(body.doc)) fail(400, '请求参数无效：doc 必须是对象。');
  let sources;
  if (baseRevision === 0) sources = validateSources(body.sources);
  else if (body.sources !== undefined) fail(400, 'sources 仅在首存（baseRevision 0）时携带。');
  const doc = validateDoc(body.doc); // WorkbenchEditError 由外层统一转 400
  if (doc.projectId !== projectId) fail(400, 'doc.projectId 与项目不符，拒绝保存。');
  const result = await runExclusive(store, projectId, () => saveJob(store, rootReal, projectId, {baseRevision, sources, doc}));
  return {status: 200, body: result};
}

function parseBaseRevision(value) {
  if (!safeInteger(value) || value < 0) fail(400, 'baseRevision 必须是非负整数。');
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

// 路由入口：GET/PUT /api/projects/:id/storyboard-draft（含 PUT 上的 unlock 命令）。
// workbench.mjs 已完成 Host/Origin 全局检查、项目白名单（knownProject）与断盘解析。
export async function handleStoryboardDraft(req, store, rootReal, {projectId, knownProject}) {
  try {
    if (req.method === 'GET') return await getDraftHandler(store, rootReal, projectId, knownProject);
    if (req.method === 'PUT') return await putDraftHandler(req, store, rootReal, projectId, knownProject);
    return {status: 405, body: {error: '不支持的请求方法。'}, allow: 'GET, PUT'};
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
    // 关闭流程用：等待全部在途/排队写结束（成败均不阻塞）
    whenDrained() {
      const tails = [...this.chains.values()];
      if (!tails.length) return Promise.resolve();
      return Promise.all(tails.map(tail => tail.then(() => {}, () => {})));
    },
    async releaseAll() {
      let root = null;
      try { root = await realpath(this.projectsRoot); }
      catch { this.heldLocks.clear(); return; } // 根已不可达（断盘），锁文件随盘走，无从释放
      for (const [projectId, token] of [...this.heldLocks]) {
        this.heldLocks.delete(projectId);
        const path = join(root, projectId, DRAFT_DIR, DRAFT_LOCK);
        try {
          const lock = await readLock(path);
          if (lock.kind === 'raw' && lock.raw.includes(token)) await unlink(path);
          else if (lock.kind === 'unsafe') console.warn('草稿写锁是符号链接，释放跳过：', 'ELOOP');
        } catch (err) {
          if (err.code !== 'ENOENT') console.warn('草稿写锁释放失败：', err.code);
        }
      }
    },
  };
}
