// 制作工作台 · 素材服务（第一批 A）+ 任务中心（第二批 · 只读）。
// 契约见 docs/实施/制作工作台.md：GET /api/projects、GET /api/projects/:id/assets、
// GET|HEAD /media/:id（单段 Range），错误一律非 2xx + {error:中文}。
// 任务中心：GET /api/tasks、GET /api/tasks/:id、GET /api/slots，只读自 .studio/relay.sqlite
// （SQLite readOnly 打开，绝不实例化会写库的 Store，不启动 MCP/Chrome）。
// projects/ 是外接盘符号链接（受信根，允许），其下的符号链接一律跳过；断盘返回 503 提示重连。
// 静态文件只限 web/ 下约定页面。仅用 Node 内置模块。
import {createPreviewCache, previewKey} from './workbench-preview.mjs';
import {allowTailnet, tailnetPair, tailnetStatus} from './workbench-tailnet.mjs';
import { networkInterfaces } from 'node:os';
import { BlockList, isIPv4 } from 'node:net';
import { createServer } from 'node:http';
import { constants, createReadStream, readFileSync, statSync } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { availableActions, performAction } from './workbench-actions.mjs';
import { createDraftStore, handleStoryboardDraft } from './workbench-draft.mjs';
import { workbenchSettings } from './workbench-cloudcli-check.mjs';
import { liveSuggestions } from './workbench-cloudcli.mjs';
import { readTimeline } from './workbench-timeline.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

import {scanAssets,MEDIA_TYPES,encodeId} from './workbench-asset-index.mjs';
const ISSUE_RE = /^第(\d+)期-/;
// 约定静态文件白名单：四批页面共用，其余路径一律 404。
const STATIC_FILES = new Map([
  ['/browser.mjs', 'browser.mjs'],
  ['/', 'index.html'], ['/index.html', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css'],
  ['/ai.html', 'ai.html'], ['/ai.js', 'ai.js'], ['/ai.css', 'ai.css'],
  ['/tasks.html', 'tasks.html'], ['/tasks.js', 'tasks.js'], ['/tasks.css', 'tasks.css'],
  ['/storyboard.html', 'storyboard.html'], ['/storyboard.css', 'storyboard.css'], ['/storyboard.js', 'storyboard.js'],
  ['/timeline.mjs', 'timeline.mjs'], ['/timeline.css', 'timeline.css'],
  ['/timeline-authoring.mjs', 'timeline-authoring.mjs'],
  ['/timeline-editor.mjs', 'timeline-editor.mjs'], ['/timeline-model.mjs', 'timeline-model.mjs'],
  ['/web/timeline-model.mjs', 'timeline-model.mjs'], // tools/ 与 web/ 中的模块共用同一模型
  // 4AI1 隔离演示面板模块：仅由 storyboard.js 在 ?project=…&ai=1 时动态导入，正常页面不加载。
  ['/storyboard-ai.js', 'storyboard-ai.js'],
  ['/storyboard-planning.mjs', 'storyboard-planning.mjs'],
  ['/storyboard-readiness.mjs', 'storyboard-readiness.mjs'],
  ['/storyboard-readiness.css', 'storyboard-readiness.css'],
  ['/storyboard-review.mjs', 'storyboard-review.mjs'],
  ['/storyboard-review.css', 'storyboard-review.css'],
  ['/storyboard-first-frame.mjs','storyboard-first-frame.mjs'],
  ['/storyboard-generation.js', 'storyboard-generation.js'],
  ['/storyboard-generation.css', 'storyboard-generation.css'],
]);
const STATIC_TYPES = {
  'browser.mjs': 'text/javascript; charset=utf-8',
  'ai.html': 'text/html; charset=utf-8',
  'ai.js': 'text/javascript; charset=utf-8',
  'ai.css': 'text/css; charset=utf-8',
  'index.html': 'text/html; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'style.css': 'text/css; charset=utf-8',
  'tasks.html': 'text/html; charset=utf-8',
  'tasks.js': 'text/javascript; charset=utf-8',
  'tasks.css': 'text/css; charset=utf-8',
  'storyboard.html': 'text/html; charset=utf-8',
  'storyboard.css': 'text/css; charset=utf-8',
  'storyboard.js': 'text/javascript; charset=utf-8',
  'timeline.mjs': 'text/javascript; charset=utf-8',
  'timeline-authoring.mjs': 'text/javascript; charset=utf-8',
  'timeline-editor.mjs': 'text/javascript; charset=utf-8',
  'timeline-model.mjs': 'text/javascript; charset=utf-8',
  'timeline.css': 'text/css; charset=utf-8',
  'storyboard-ai.js': 'text/javascript; charset=utf-8',
  'storyboard-planning.mjs': 'text/javascript; charset=utf-8',
  'storyboard-readiness.mjs': 'text/javascript; charset=utf-8',
  'storyboard-readiness.css': 'text/css; charset=utf-8',
  'storyboard-review.mjs': 'text/javascript; charset=utf-8',
  'storyboard-review.css': 'text/css; charset=utf-8',
  'storyboard-first-frame.mjs': 'text/javascript; charset=utf-8',
  'storyboard-generation.js': 'text/javascript; charset=utf-8',
  'storyboard-generation.css': 'text/css; charset=utf-8',
};
// 分镜页直接依赖的两个浏览器纯模块（tools/ 下的只读纯函数）：按固定白名单从仓库根
// 提供，文件名写死在此处，不开放整个 tools/ 目录，也没有路径拼接面。
const STATIC_MODULES = new Map([
  ['/tools/workbench-storyboard.mjs', 'tools/workbench-storyboard.mjs'],
  ['/tools/workbench-storyboard-edit.mjs', 'tools/workbench-storyboard-edit.mjs'],
]);
const MODULE_TYPES = {
  'tools/workbench-storyboard.mjs': 'text/javascript; charset=utf-8',
  'tools/workbench-storyboard-edit.mjs': 'text/javascript; charset=utf-8',
};
const OFFLINE_MESSAGE = '外接盘未连接，请重新连接外接盘后刷新重试。';
const UNKNOWN_MEDIA = '素材编号不存在或不可访问。';

class DriveOfflineError extends Error {
  constructor() { super(OFFLINE_MESSAGE); this.name = 'DriveOfflineError'; }
}

// 编号 → 相对路径。逐项按“扫描收录”同款规则校验：期数目录开头、无隐藏段、无点段、媒体后缀。
export function decodeAssetId(id) {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(id)) return null;
  let rel;
  try { rel = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(id, 'base64url')); }
  catch { return null; }
  if (rel.length > 400) return null;
  const parts = rel.split('/');
  if (parts.length < 2 || parts.length > 12) return null;
  if (!ISSUE_RE.test(parts[0])) return null;
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.')) return null;
  }
  const media = MEDIA_TYPES.get(extname(parts.at(-1)).toLowerCase());
  if (!media) return null;
  return { rel, parts, mime: media[1] };
}

// 单段 Range 解析。返回 {start,end}；返回 null 表示按 RFC 忽略（含多段、格式不符），整文件 200；
// 返回 {invalid:true} 表示语法合规但无法满足，回 416。
export function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, first, last] = match;
  if (first === '' && last === '') return null;
  if (first === '') {
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return { invalid: true };
    const len = Math.min(suffix, size);
    return { start: size - len, end: size - 1 };
  }
  const start = Number(first);
  if (start >= size) return { invalid: true };
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (start > end) return { invalid: true };
  return { start, end };
}

// 受信根解析：projects/ 本身允许是外接盘链接，链接悬空即断盘。
async function openRoot(root) {
  try { return await realpath(root); }
  catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EIO' || err.code === 'EBUSY') throw new DriveOfflineError();
    throw err;
  }
}

// 只列第NN期开头的真实目录；链接、隐藏项、非期数条目（角色库/品牌/Inbox 等）全部跳过。
async function listProjects(rootReal) {
  let entries;
  try { entries = await readdir(rootReal, { withFileTypes: true }); }
  catch (err) {
    if (err.code === 'ENOENT') throw new DriveOfflineError();
    throw err;
  }
  const found = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    const match = ISSUE_RE.exec(entry.name);
    if (!match || !entry.isDirectory()) continue;
    found.push({ num: Number(match[1]), id: entry.name });
  }
  found.sort((a, b) => b.num - a.num || (a.id < b.id ? -1 : b.id < a.id ? 1 : 0));
  return found;
}

// ── 任务中心（第二批 · 只读）────────────────────────────
// 数据只读自 <repo>/.studio/relay.sqlite（与生成服务共用，SQLite readOnly 打开）。
// 输出统一脱敏：执行内部（browserResult/recoveryFile/capacity/pending）不外泄，
// 长文本截断并标注，实例号只给 sha256 前 12 位（与 MCP tabDiagnostics 同口径）。
const TASK_DB_DEFAULT = join(REPO_ROOT, '.studio', 'relay.sqlite');
const PRIVATE_RESULT_KEYS = new Set(['browserResult', 'recoveryFile', 'capacity', 'pending']);
const TEXT_LIMIT = 600;
const ERROR_LIMIT = 400;
const LIST_ERROR_LIMIT = 160;
const KIND_LABELS = {
  discuss: '对话', draw: '生图', tts: '配音', lyria: '配乐',
  flow_video: '视频生成', flow_image: '图片生成', flow_trim: '片段裁剪',
};
const RECOVERY_LABELS = {
  review: '待核对', download: '下载失败', resubmit: '待人工确认',
  resume: '已挂起', active: '进行中', done: '已完成',
};

class TaskDbError extends Error {
  constructor(message) { super(message); this.name = 'TaskDbError'; }
}

const truncate = (text, limit) => (text.length > limit ? `${text.slice(0, limit)}…（已截断）` : text);
const parseJson = text => {
  try { return JSON.parse(text); } catch { return null; }
};
const hashInstance = epoch => createHash('sha256').update(epoch).digest('hex').slice(0, 12);

// 递归脱敏：丢弃私有执行内部键，长字符串截断并标注，数组最多保留 20 项。
function redactValue(value, depth = 0) {
  if (typeof value === 'string') return value.length > TEXT_LIMIT ? truncate(value, TEXT_LIMIT) : value;
  if (value === null || typeof value !== 'object') return value;
  if (depth > 6) return '…（层级过深，已省略）';
  if (Array.isArray(value)) return value.slice(0, 20).map(item => redactValue(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (PRIVATE_RESULT_KEYS.has(key)) continue;
    out[key] = redactValue(item, depth + 1);
  }
  return out;
}

// 与队列 view() 的 canRetry 同口径：uncertain 任务是否已有“已确认产物”凭证可补下载。
// flow_video 有凭证即可（不要求 clip_id）；flow_image / flow_trim 须 proof.kind 同类
// 且带产物编号（src/queue.mjs exactFlowArtifact）。
function hasDownloadProof(kind, result) {
  const proof = result?.browserResult;
  if (!proof) return false;
  if (!kind.startsWith('flow_')) return true;
  if (kind === 'flow_video') return true;
  return proof.kind === kind
    && (kind === 'flow_image' ? Boolean(proof.image_id) : Boolean(proof.scene_id && proof.revision));
}

// 状态 → 恢复分类。语义与 src/queue.mjs 的 view()/pump()/submit() 一致：
// held 靠原工具原编号同参重提恢复（重启不会自动恢复），download_queued 属进行中，
// download_held / held 可能因标签页容量挂起（result.capacity 为阻塞任务编号）。
function recoveryOf(kind, state, result) {
  const capacity = Array.isArray(result?.capacity) && result.capacity.length ? result.capacity : null;
  switch (state) {
    case 'complete':
      return { class: 'done' };
    case 'uncertain': {
      const downloadRetryable = hasDownloadProof(kind, result);
      return {
        class: 'review', downloadRetryable,
        hint: downloadRetryable
          ? '网页产物已有确认凭证，可用 MCP 的 job_retry_download 只补下载，不要重新生成。'
          : '结果未知：不要用同一编号重发。请用 MCP 的 job_status 核对原号，或在原网页人工确认后再决定补下载或换新编号重提。',
      };
    }
    case 'download_held':
      return {
        class: 'download', blockingRequestIds: capacity,
        hint: capacity
          ? '下载因标签页容量不足挂起。请等阻塞任务完成、容量空出，再用 MCP 的 job_retry_download 只补下载，不会重新生成。'
          : '产物已确认、下载未完成。可用 MCP 的 job_retry_download 只补下载，不会重新生成。',
      };
    case 'download_queued':
      // next() 会拾取补下载队列，属进行中，不要引导再次补下载。
      return { class: 'active', hint: '补下载已排队，正在执行，无需重复操作。' };
    case 'blocked':
      return {
        class: 'resubmit',
        hint: '中断发生在点击提交之前，本单未提交。请人工检查平台与页面状态后，用新的请求编号重新提交。',
      };
    case 'held':
      return {
        class: 'resume', blockingRequestIds: capacity,
        hint: capacity
          ? '任务因标签页容量不足挂起，服务重启不会自动恢复。请等阻塞任务完成、容量空出后，再用原工具、原编号和相同参数重新提交。'
          : '任务排队时被挂起，服务重启不会自动恢复。请先处理挂起原因（见下方错误信息，例如先恢复同一会话中更早的任务），再用原工具、原编号和相同参数重新提交。',
      };
    default:
      return { class: 'active' };
  }
}

function taskListItem(job, recovery) {
  return {
    id: job.id,
    kind: job.kind,
    kindLabel: KIND_LABELS[job.kind] ?? job.kind,
    state: job.state,
    recovery: recovery.class,
    recoveryLabel: RECOVERY_LABELS[recovery.class],
    downloadRetryable: recovery.downloadRetryable === true,
    created: job.created,
    error: job.error ? truncate(job.error, LIST_ERROR_LIMIT) : null,
  };
}

// 来源与时效：库文件位置、最后写入时间、WAL 未合并字节、生成服务是否在运行。
function readTaskMeta(dbPath) {
  const meta = {
    source: relative(REPO_ROOT, dbPath),
    readAt: new Date().toISOString(),
    serviceRunning: false,
    servicePid: null,
  };
  try { meta.dbModified = statSync(dbPath).mtime.toISOString(); } catch { /* 缺库时由调用方报错 */ }
  try { meta.walBytes = statSync(`${dbPath}-wal`).size; } catch { meta.walBytes = 0; }
  try {
    const pid = Number(readFileSync(join(dirname(dbPath), 'server.lock'), 'utf8').trim());
    if (Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); meta.serviceRunning = true; } catch (err) { if (err.code === 'EPERM') meta.serviceRunning = true; }
      if (meta.serviceRunning) meta.servicePid = pid;
    }
  } catch { /* 无锁文件即服务未运行 */ }
  return meta;
}

function openTaskDb(dbPath) {
  let missing = false;
  try { statSync(dbPath); }
  catch (err) {
    if (err.code !== 'ENOENT') throw err;
    missing = true;
  }
  if (missing) {
    throw new TaskDbError(`任务库不存在（${relative(REPO_ROOT, dbPath)}）：还没运行过生成服务，没有可展示的任务。`);
  }
  try { return new DatabaseSync(dbPath, { readOnly: true }); }
  catch {
    throw new TaskDbError(`任务库暂时无法只读打开（${relative(REPO_ROOT, dbPath)}）：可能正被生成服务占用，稍后刷新重试。`);
  }
}

function listTasks(db, query) {
  const rows = db.prepare('SELECT id, kind, state, result, error, created FROM jobs ORDER BY created DESC, rowid DESC').all()
    .map(row => {
      const recovery = recoveryOf(row.kind, row.state, parseJson(row.result));
      return { row, recovery };
    });
  const counts = {};
  const classCounts = {};
  for (const { row, recovery } of rows) {
    counts[row.state] = (counts[row.state] ?? 0) + 1;
    classCounts[recovery.class] = (classCounts[recovery.class] ?? 0) + 1;
  }
  let filtered = rows;
  const stateFilter = query.get('state');
  if (stateFilter) filtered = filtered.filter(({ row }) => row.state === stateFilter);
  const classFilter = query.get('class');
  if (classFilter) filtered = filtered.filter(({ recovery }) => recovery.class === classFilter);
  // 编号子串搜索在服务端做：截断（total 超过 limit）时前端本地过滤会丢截断外的任务。
  const q = (query.get('q') ?? '').trim().toLowerCase();
  if (q) filtered = filtered.filter(({ row }) => row.id.toLowerCase().includes(q));
  const limitParam = Number(query.get('limit'));
  const limit = Number.isInteger(limitParam) && limitParam > 0 ? Math.min(limitParam, 2000) : 1000;
  // 分页 offset：在当前筛选结果内截取，total 不变；非法值按从头开始。
  const offsetParam = Number(query.get('offset'));
  const offset = Number.isInteger(offsetParam) && offsetParam > 0 ? Math.min(offsetParam, filtered.length) : 0;
  return {
    total: filtered.length,
    counts,
    classCounts,
    truncated: filtered.length > offset + limit,
    tasks: filtered.slice(offset, offset + limit).map(({ row, recovery }) => taskListItem(row, recovery)),
  };
}

function taskDetail(db, id) {
  const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
  if (!job) return null;
  const result = parseJson(job.result);
  const recovery = recoveryOf(job.kind, job.state, result);
  const plan = parseJson(job.plan) ?? {};
  const slots = db.prepare(
    `SELECT t.epoch, t.kind, t.slot, t.phase, t.active, t.reason,
       (SELECT state FROM jobs WHERE id=t.job_id) AS jobState
     FROM studio_tabs t WHERE t.job_id=? ORDER BY t.kind, t.slot`,
  ).all(id).map(tab => ({
    instance: hashInstance(tab.epoch),
    tool: tab.kind,
    slot: tab.slot,
    phase: tab.phase,
    active: Boolean(tab.active),
    jobState: tab.jobState ?? null,
    reason: tab.reason ?? null,
  }));
  return {
    ...taskListItem(job, recovery),
    recoveryHint: recovery.hint ?? null,
    ...(recovery.blockingRequestIds ? { blockingRequestIds: redactValue(recovery.blockingRequestIds) } : {}),
    plan: {
      modelId: plan.modelId ?? null,
      thinkingLevel: plan.thinkingLevel ?? null,
      timeoutMs: plan.timeoutMs ?? null,
      downloadTimeoutMs: plan.downloadTimeoutMs ?? null,
      temporaryChat: plan.temporaryChat === true,
      sessionKey: plan.sessionKey ?? null,
      options: redactValue(plan.options ?? {}),
    },
    args: redactValue(parseJson(job.args) ?? {}),
    result: job.state === 'complete' ? redactValue(result ?? {}) : null,
    error: job.error ? truncate(job.error, ERROR_LIMIT) : null,
    slots,
    actions: [],
    media: [],
  };
}

// 只为大小相符的候选文件计算指纹。缓存限本次服务，文件替换后重新计算。
async function digestFile(path, info, cache) {
  const key = [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
  const prior = cache.get(path);
  if (prior?.key === key) return prior.digest;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { flags: constants.O_RDONLY | constants.O_NOFOLLOW })) hash.update(chunk);
  const digest = hash.digest('hex');
  if (cache.size >= 4096) cache.clear();
  cache.set(path, { key, digest });
  return digest;
}

async function mediaLinks(db, ctx, rootReal, projects, taskId) {
  const links = new Map(), byPath = new Map(), bySize = new Map();
  for (const project of projects) for (const asset of project.assets) {
    const file = join(rootReal, project.id, asset.path);
    byPath.set(file, asset);
    byPath.set(join(ctx.root, project.id, asset.path), asset);
    if (!bySize.has(asset.bytes)) bySize.set(asset.bytes, []);
    bySize.get(asset.bytes).push({ file, asset });
  }
  const jobs = db.prepare('SELECT id, state, args, result FROM jobs').all();
  const byId = new Map(jobs.map(job => [job.id, job]));
  const inputDir = join(dirname(ctx.dbPath), 'inputs');
  const outputDir = join(dirname(ctx.dbPath), 'outputs');
  const link = (id, asset, role) => {
    const list = links.get(asset.id) ?? [];
    if (!list.some(item => item.id === id && item.role === role)) list.push({ id, role, asset });
    links.set(asset.id, list);
  };
  async function add(id, path, role, record) {
    if (typeof path !== 'string' || !path.startsWith('/')) return;
    const direct = byPath.get(resolve(path));
    if (direct) return link(id, direct, role);
    const dir = record ? outputDir : inputDir;
    if (dirname(path) !== dir) return;
    try {
      let size = record?.bytes, digest = record?.sha256;
      if (size && !bySize.has(size)) return;
      if (!size || !/^[a-f0-9]{64}$/.test(digest ?? '')) {
        if (!(await lstat(dir)).isDirectory()) return;
        const info = await lstat(path);
        if (!info.isFile() || (size && info.size !== size)) return;
        size = info.size;
        if (!size || !bySize.has(size)) return;
        digest = await digestFile(path, info, ctx.digests);
      }
      for (const { file, asset } of bySize.get(size)) {
        const info = await lstat(file);
        if (info.isFile() && info.size === size && await digestFile(file, info, ctx.digests) === digest) link(id, asset, role);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn('素材指纹核对失败', err.code);
    }
  }
  const output = job => job?.state === 'complete' ? parseJson(job.result) : null;
  for (const job of jobs) {
    if (taskId && job.id !== taskId) continue;
    const result = output(job);
    await add(job.id, result?.path, 'result', result);
    const args = parseJson(job.args);
    if (!args || typeof args !== 'object') continue;
    const refs = Array.isArray(args.references) ? args.references : [];
    for (const name of [...refs, args.start_frame, args.end_frame]) {
      if (typeof name === 'string' && name && !name.startsWith('.') && !/[\\/\0]/.test(name)) await add(job.id, join(inputDir, name), 'reference');
    }
    if (Array.isArray(args.reference_jobs)) for (const id of args.reference_jobs) {
      const ref = output(byId.get(id));
      await add(job.id, ref?.path, 'reference', ref);
    }
  }
  return links;
}

async function taskMedia(ctx, db, id) {
  const job = db.prepare('SELECT state, args, result FROM jobs WHERE id=?').get(id);
  const args = parseJson(job?.args);
  const hasRefs = args && (args.start_frame || args.end_frame || args.references?.length || args.reference_jobs?.length);
  if (!(job?.state === 'complete' && parseJson(job.result)?.path) && !hasRefs) return [];
  let rootReal;
  try { rootReal = await openRoot(ctx.root); }
  catch (err) { if (err instanceof DriveOfflineError) return []; throw err; }
  const projects = [];
  for (const project of await listProjects(rootReal)) projects.push({ id: project.id, assets: await scanAssets(rootReal, project.id) });
  const links = await mediaLinks(db, ctx, rootReal, projects, id);
  return [...links.values()].flat().filter(link => link.id === id).map(({ asset, role }) => ({ ...asset, role }));
}

// 只读镜像 tabDiagnostics：绑定槽位 + 挂起原因，理由口径与 Store.tabHold 一致（不含释放动作分支）。
function slotViews(db) {
  const getJob = db.prepare('SELECT state, result FROM jobs WHERE id=?');
  const queuedDep = db.prepare(`SELECT id FROM jobs WHERE kind=? AND json_extract(plan,'$.sessionKey')=?
    AND state IN ('queued','held','preparing','submitted','uncertain','download_queued','download_held') LIMIT 1`);
  const hasLegacyTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy_tab_holds'").get();
  const legacy = hasLegacyTable
    ? db.prepare(`SELECT id, kind FROM jobs
        WHERE kind IN ('draw','tts','lyria','discuss') AND state IN ('uncertain','download_held','download_queued','submitted')
        AND (id IN (SELECT id FROM legacy_tab_holds) OR (json_extract(result,'$.browserResult') IS NOT NULL
          AND json_extract(result,'$.browserResult.epoch') IS NULL))`).all()
        .map(row => ({ request_id: row.id, tool: row.kind, reason: '升级前未决任务，请在原独立 Chrome 人工核对' }))
    : [];
  const slots = db.prepare('SELECT * FROM studio_tabs ORDER BY epoch, kind, slot').all().map(row => {
    const job = getJob.get(row.job_id);
    let reason;
    if (row.phase !== 'bound') reason = row.reason ?? '等待核实标签页';
    else if (job?.state !== 'complete') reason = '原任务未完成，请核对原编号或补下载';
    else {
      const proof = parseJson(job.result ?? '{}')?.browserResult;
      if (!proof) reason = '缺少原网页凭证';
      else if (proof.optionSnapshot?.unreadable?.length) reason = `无法只读核对选项 ${proof.optionSnapshot.unreadable.join(', ')}，请在原窗口保存并手动结束会话`;
      else if (!proof.resumable && row.session_key.startsWith(`${row.kind}:named:`)) reason = '具名会话不能重开，请在原浏览器保存并手动结束';
      else if (queuedDep.get(row.kind, row.session_key)) reason = `仍有依赖此页的任务：${queuedDep.get(row.kind, row.session_key).id}`;
      else reason = row.active ? '当前活跃页，仅在后续提交后可自动退休' : '关闭前仍需校验原页';
    }
    return {
      instance: hashInstance(row.epoch),
      tool: row.kind,
      slot: row.slot,
      phase: row.phase,
      active: Boolean(row.active),
      jobId: row.job_id,
      jobState: job?.state ?? null,
      reason,
    };
  });
  return { slots, legacy };
}

const sendJson = (res, status, body) => {
  const data = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(data.length),
  });
  res.end(data);
};
const sendError = (res, status, message) => sendJson(res, status, { error: message });
const methodError = (res, allow) => {
  res.setHeader('Allow', allow);
  sendError(res, 405, '不支持的请求方法。');
};

// 仅接受本机已配置的私网 IPv4，来源同时受网卡掩码和私网范围限制。
function lanPeers(address) {
  const iface = Object.values(networkInterfaces()).flat().find(i => i.address === address && !i.internal);
  const prefix = address.startsWith('10.') ? 8 : address.startsWith('192.168.') ? 16 :
    /^172\.(1[6-9]|2[0-9]|3[01])\./.test(address) ? 12 : 0;
  if (!isIPv4(address) || !prefix || !iface?.cidr) throw new Error('请指定本机私网 IPv4 地址');
  const peers = new BlockList();
  peers.addSubnet(address, Math.max(prefix, Number(iface.cidr.split('/')[1])));
  return peers;
}

const decodeSegment = raw => {
  try { return { ok: true, value: decodeURIComponent(raw) }; }
  catch { return { ok: false }; }
};

// 编号解析后的每一层都不能经过符号链接；读取媒体和验证成片回执使用同一套规则。
async function resolveMediaFile(rootReal, decoded) {
  if (!decoded) return null;
  let abs = rootReal;
  for (const [index, part] of decoded.parts.entries()) {
    abs = join(abs, part);
    let info;
    try { info = await lstat(abs); }
    catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
      throw err;
    }
    if (index === decoded.parts.length - 1) return info.isFile() ? {abs, size: info.size, ino:info.ino, ctimeMs:info.ctimeMs} : null;
    if (!info.isDirectory()) return null;
  }
  return null;
}

async function serveMedia(req, res, rootReal, rawId, mode, previews, pinnedSha) {
  const decoded = decodeAssetId(rawId);
  let file = await resolveMediaFile(rootReal, decoded);
  if(file && /^wb-draw-[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(decoded.parts.at(-1))){
    const {firstFramePin}=await import('./workbench-first-frame.mjs');
    if(!await firstFramePin(join(rootReal,decoded.parts[0],'制作'),decoded.parts[0],decoded.parts.slice(2).join('/'))||decoded.parts[1]!=='制作')return sendError(res,404,UNKNOWN_MEDIA);
  }
  if (!file) return sendError(res, 404, UNKNOWN_MEDIA);
  // The first-frame confirmation must show precisely the image whose bytes
  // were hashed by the proposal. No re-opening after verification, and no
  // stale proxy/cache or extra filesystem authority from a hash parameter.
  if(pinnedSha!==null){
    if(mode!==null||!/^[a-f0-9]{64}$/.test(pinnedSha)||!['image/png','image/jpeg','image/webp'].includes(decoded.mime)||decoded.parts[1]!=='制作'||decoded.parts[2]!=='assets')
      return sendError(res,400,'参考图核对参数无效。');
    const {safeBytes,sha}=await import('./workbench-generation-ledger.mjs');
    const bytes=await safeBytes(rootReal,decoded.rel,20*1024*1024);
    if(!bytes?.length||sha(bytes)!==pinnedSha)return sendError(res,409,'参考图已变化，请重新核对。');
    res.writeHead(200,{'Content-Type':decoded.mime,'Content-Length':String(bytes.length),'Cache-Control':'private, no-store'});
    return res.end(req.method==='HEAD'?undefined:bytes);
  }
  if (mode !== null) {
    if (!previews || !['thumb','proxy'].includes(mode) || decoded.mime.startsWith('audio/'))
      return sendError(res, 400, '预览参数无效。');
    const key = previewKey(file,mode);
    try {
      file = await previews.get(file, decoded.mime, mode, key);
    } catch (err) {
      console.error('预览生成失败', err.code ?? err.name);
      return sendError(res, 503, '无法生成预览，请重试或查看原件。');
    }
    res.setHeader('Cache-Control','private, no-cache');
    res.setHeader('ETag','"'+key+'"');
    if (req.headers['if-none-match'] === '"'+key+'"') {
      res.writeHead(304);
      return res.end();
    }
    if (req.headers['if-range'] && req.headers['if-range'] !== '"'+key+'"') delete req.headers.range;
  }
  const range = parseRange(req.headers.range, file.size);
  if (range?.invalid) {
    res.setHeader('Content-Range', `bytes */${file.size}`);
    return sendError(res, 416, '请求的字节范围超出文件大小。');
  }
  const length = range ? range.end - range.start + 1 : file.size;
  res.writeHead(range ? 206 : 200, {
    'Content-Type': file.mime ?? decoded.mime,
    'Accept-Ranges': 'bytes',
    'Content-Length': String(length),
    ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${file.size}` } : {}),
  });
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(file.abs, range ? { start: range.start, end: range.end } : {});
  stream.on('error', err => {
    console.error('读取媒体失败：', file.abs, err.message);
    res.destroy();
  });
  stream.pipe(res);
}

// 与任务操作共用小型 JSON 请求上限，错误已经写回时用 undefined 中断。
function validActionHeaders(req, res) {
  if (req.headers.origin !== `http://${req.headers.host}`) { sendError(res, 403, '操作需要同源请求。'); return false; }
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
    sendError(res, 415, '请使用 JSON。'); return false;
  }
  return true;
}
async function readActionJson(req, res, limit=4096) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) { sendError(res, 413, '请求过大。'); return; }
    chunks.push(chunk);
  }
  try { return parseJson(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks))); }
  catch { sendError(res, 400, '请求编码无效。'); }
}

// Legacy drafts without a selected take need no pins. For an adopted take,
// both its current project association and its original server-side digest
// must still be known. The renderer checks those very bytes while copying.
function selectedCandidateHashes(snapshot) {
  const pins = new Map();
  for (const shot of snapshot.draft.shots) {
    const take = shot.adoptedCandidate;
    if (!take) continue;
    const match = snapshot.storyboard?.candidates?.find(c =>
      c.shotId === shot.id && c.id === take.id && c.source === take.source);
    const savedHash = snapshot.candidateHashes && Object.hasOwn(snapshot.candidateHashes, take.source)
      ? snapshot.candidateHashes[take.source] : null;
    if (!match || typeof savedHash !== 'string' || !/^[0-9a-f]{64}$/.test(savedHash) ||
        (match.sha256 !== undefined && match.sha256 !== savedHash)) return null;
    pins.set(take.source, savedHash);
  }
  return Object.fromEntries(pins);
}

function writeAllowed(req, res, ctx, {upload = false} = {}) {
  if (!ctx.draft.writeEnabled) { sendError(res, 403, '当前为只读模式，需以 STUDIO_WORKBENCH_WRITE=1 启用操作。'); return false; }
  if (!upload) return validActionHeaders(req, res);
  if (req.headers.origin !== `http://${req.headers.host}`) { sendError(res, 403, '操作需要同源请求。'); return false; }
  if (req.headers['content-type'] !== 'application/octet-stream') { sendError(res, 415, '请直接上传媒体文件。'); return false; }
  return true;
}
const jsonObject = body => !!body && typeof body === 'object' && !Array.isArray(body);
const exactFields = (body, fields) => jsonObject(body) && Object.keys(body).length === fields.length && fields.every(k => Object.hasOwn(body,k));
const positiveRevision = n => Number.isSafeInteger(n) && n > 0;
const renderError = (res, err) => {
  if (err?.code === 'LOCAL_RENDER_CONFLICT') return sendError(res, 409, '已采用的候选文件或工程来源已变化，请重新核对后再保存。');
  if (err?.code === 'LOCAL_RENDER_UNAVAILABLE') return sendError(res, 503, '本地渲染依赖不可用，请确认 Python、FFmpeg 和 ffprobe 已安装。');
  if (err?.code === 'LOCAL_RENDER_NOT_FOUND') return sendError(res, 404, '导出任务不存在。');
  if (err?.code === 'LOCAL_RENDER_BUSY') return sendError(res, 409, '该项目正在导出，请等待本次完成。');
  if (err?.code === 'LOCAL_RENDER_INVALID') return sendError(res, 422, '请检查素材是否可用、字幕是否超出画面或音轨是否会被截断。');
  return sendError(res, 500, '本地导出未完成，请检查素材、磁盘和 FFmpeg 后重试。');
};
// Both synchronous legacy exports and queued renders consume the same authoritative saved draft.
async function savedSnapshot(res, ctx, root, projectId, baseRevision) {
  const {status, body} = await handleStoryboardDraft({method:'GET'}, ctx.draft, root, {projectId, knownProject:true});
  if (status !== 200) {
    if (status === 404 && body.version === 0) sendError(res, 409, '请先保存草稿，再导出成片。');
    else sendError(res, status, body.error ?? '无法读取已保存的草稿。');
    return null;
  }
  if (body.version !== baseRevision) { sendError(res, 409, '草稿版本已变化，请刷新核对后再导出。'); return null; }
  if (body.conflict) { sendError(res, 409, '来源已变化，请先处理草稿冲突。'); return null; }
  if (!body.draft || !body.writable?.enabled) { sendError(res, 409, '当前草稿只读或已锁定，不能导出。'); return null; }
  const hashes = selectedCandidateHashes(body);
  if (!hashes) { sendError(res, 409, '已采用候选的来源或文件指纹已变化，请重新核对并选择后保存。'); return null; }
  return {revision:baseRevision, doc:body.draft, sources:body.sources, ...(body.audioHashes?{audioHashes:body.audioHashes}:{}), ...(Object.keys(hashes).length ? {candidateHashes:hashes} : {})};
}
async function knownProjectFor(res,ctx,rawProject) {
  const id = decodeSegment(rawProject);
  if (!id.ok) { sendError(res,400,'请求路径编码无效。'); return null; }
  if (!ISSUE_RE.test(id.value)) { sendError(res,404,'项目不存在。'); return null; }
  const root = await openRoot(ctx.root);
  if (!(await listProjects(root)).some(p=>p.id===id.value)) { sendError(res,404,'项目不存在。'); return null; }
  return {root,projectId:id.value};
}
async function verifiedRenderReceipt(root,projectId,expectedRevision,result) {
  const {revision,directory,file,duration,shots,captions}=result ?? {};
  if (revision !== expectedRevision || typeof directory !== 'string' ||
      !/^制作\/renders\/[^./\\][^/\\]*$/u.test(directory) || file !== directory+'/film.mp4' ||
      !Number.isFinite(duration) || duration <= 0 || !Number.isSafeInteger(shots) || shots < 1 ||
      !Number.isSafeInteger(captions) || captions < 0) throw new Error('invalid receipt');
  const asset = encodeId(projectId+'/'+file);
  if (!(await resolveMediaFile(root, decodeAssetId(asset)))?.size) throw new Error('invalid export file');
  return {revision,directory,file,duration,shots,captions,mediaUrl:'/media/'+asset};
}
async function exportSavedRevision(res,ctx,root,projectId,baseRevision) {
  const snapshot=await savedSnapshot(res,ctx,root,projectId,baseRevision);
  if(!snapshot) return;
  if(ctx.closing) return sendError(res,503,'服务正在关闭，请稍后重试。');
  try {
    const render = ctx.renderTimeline ?? (await import('./workbench-render.mjs')).exportTimeline;
    if (ctx.closing) return sendError(res,503,'服务正在关闭，请稍后重试。');
    const result=await render(root,projectId,snapshot);
    return sendJson(res,200,await verifiedRenderReceipt(root,projectId,baseRevision,result));
  } catch(err) { return renderError(res,err); }
}
// Keep a shared per-project admission reservation across all asynchronous validation and
// manager start. Once accepted, the manager tracks background work until terminal.
async function exclusiveRender(res,ctx,projectId,fn) {
  if(ctx.closing) return sendError(res,503,'服务正在关闭，请稍后重试。');
  if(ctx.exports.has(projectId)) return renderError(res,{code:'LOCAL_RENDER_BUSY'});
  const job=Promise.resolve().then(async()=>{
    if(ctx.renderJobs && await ctx.renderJobs.busy(projectId)) return renderError(res,{code:'LOCAL_RENDER_BUSY'});
    return fn();
  });
  ctx.exports.set(projectId,job);
  try {return await job;} finally {ctx.exports.delete(projectId);}
}
async function handleExport(req,res,ctx,rawProject) {
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='POST') return methodError(res,'POST');
  if(!writeAllowed(req,res,ctx)) return;
  const body=await readActionJson(req,res);
  if(body===undefined) return;
  if(!exactFields(body,['baseRevision'])||!positiveRevision(body.baseRevision)) return sendError(res,400,'仅接受已保存草稿的正整数版本号 baseRevision。');
  const project=await knownProjectFor(res,ctx,rawProject);
  if(!project)return;
  return exclusiveRender(res,ctx,project.projectId,()=>exportSavedRevision(res,ctx,project.root,project.projectId,body.baseRevision));
}
async function getRenderManager(ctx) {
  if(!ctx.renderJobs) {
    ctx.renderManagerInit ??= import('./workbench-render-jobs.mjs').then(({createRenderJobs})=>{
      ctx.renderJobs=createRenderJobs({root:ctx.root,renderTimeline:ctx.renderTimeline});
      return ctx.renderJobs;
    });
    return ctx.renderManagerInit;
  }
  return ctx.renderJobs;
}
async function publicRenderJob(root,projectId,job) {
  const {id,revision,preset,status,stage,createdAt,updatedAt,error}=job;
  const out={id,projectId,revision,preset,status,stage,createdAt,updatedAt};
  if(job.result) {
    try {
      out.result=await verifiedRenderReceipt(root,projectId,revision,job.result);
      for(const field of ['width','height','fps','frames'])if(Number.isFinite(job.result[field]))out.result[field]=job.result[field];
      if(typeof job.result.sha256==='string'&&/^[0-9a-f]{64}$/.test(job.result.sha256))out.result.sha256=job.result.sha256;
      if(job.result.report)out.result.report=job.result.report; // locally generated fixed QC fields only (manager owns schema)
    }
    catch { return {...out,status:'failed',stage:'done',error:{code:'LOCAL_RENDER_OUTPUT_MISSING',message:'成片文件已不可用，请重新导出。'}}; }
  }
  if(error) {
    const messages={LOCAL_RENDER_CONFLICT:'已采用素材指纹或工程来源已变化，请重新核对。',LOCAL_RENDER_INVALID:'请核对素材是否存在、时间点、字幕或音轨范围。',LOCAL_RENDER_INTERRUPTED:'渲染已中断，未自动重试。',LOCAL_RENDER_CANCELLED:'渲染已取消，未发布新成片。',LOCAL_RENDER_FAILED:'本地导出未完成，请检查素材、磁盘和 FFmpeg 后重试。'};
    const code=Object.hasOwn(messages,error.code)?error.code:'LOCAL_RENDER_FAILED';
    out.error={code,message:messages[code]};
  }
  return out;
}
async function handleRenders(req,res,ctx,segments) {
  res.setHeader('Cache-Control','no-store');
  const preflight=segments.length===5&&segments[4]==='preflight';
  const collection=segments.length===4;
  const cancel=segments.length===6&&segments[5]==='cancel';
  const item=segments.length===5&&!preflight;
  if(!preflight&&!collection&&!cancel&&!item)return sendError(res,404,'未知路径。');
  const allow=collection?'GET, POST':item?'GET':'POST';
  if(!allow.split(', ').includes(req.method))return methodError(res,allow);
  let id;
  if(item||cancel){
    id=decodeSegment(segments[4]);
    if(!id.ok||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id.value)))return sendError(res,400,'导出任务编号无效。');
  }
  let body;
  if(req.method==='POST'){
    if(!writeAllowed(req,res,ctx))return;
    body=await readActionJson(req,res);
    if(body===undefined)return;
    if(cancel ? !exactFields(body,['confirmed'])||body.confirmed!==true :
      !exactFields(body,['baseRevision','preset'])||!positiveRevision(body.baseRevision)||!['preview','standard'].includes(body.preset)) return sendError(res,400,'导出操作参数无效。');
  }
  const project=await knownProjectFor(res,ctx,segments[2]);
  if(!project)return;
  const {root,projectId}=project;
  if(ctx.closing)return sendError(res,503,'服务正在关闭，请稍后重试。');
  if(req.method==='GET'){
    try{
      const manager=await getRenderManager(ctx);
      if(collection)return sendJson(res,200,{jobs:await Promise.all((await manager.list(projectId)).map(job=>publicRenderJob(root,projectId,job)))});
      const job=await manager.get(projectId,id.value);
      return job?sendJson(res,200,await publicRenderJob(root,projectId,job)):sendError(res,404,'导出任务不存在。');
    }catch(err){return renderError(res,err);}
  }
  if(cancel) {
    try{
      const manager=await getRenderManager(ctx);
      if(ctx.closing)return sendError(res,503,'服务正在关闭，请稍后重试。');
      const job=await manager.cancel(projectId,id.value);
      return job?sendJson(res,200,await publicRenderJob(root,projectId,job)):sendError(res,404,'导出任务不存在。');
    }catch(err){return renderError(res,err);}
  }
  return exclusiveRender(res,ctx,projectId,async()=>{
    try {
      const manager=await getRenderManager(ctx);
      if(await manager.busy(projectId)) return renderError(res,{code:'LOCAL_RENDER_BUSY'});
      const snapshot=await savedSnapshot(res,ctx,root,projectId,body.baseRevision);
      if(!snapshot)return;
      if(ctx.closing)return sendError(res,503,'服务正在关闭，请稍后重试。');
      const input={...snapshot,preset:body.preset};
      if(preflight)return sendJson(res,200,await manager.preflight(projectId,input));
      const job=await manager.start(projectId,input);
      return sendJson(res,202,await publicRenderJob(root,projectId,job));
    } catch(err){return renderError(res,err);}
  });
}
async function handleGeneration(req,res,ctx,segments,url){
  res.setHeader('Cache-Control','no-store');
  if(!['GET','POST'].includes(req.method))return methodError(res,'GET, POST');
  let body;
  if(req.method==='POST'){
    if(!writeAllowed(req,res,ctx))return;
    body=await readActionJson(req,res);
    if(body===undefined)return;
    if(!((exactFields(body,['action','confirmed','digest'])||exactFields(body,['action','confirmed','digest','settings'])&&jsonObject(body.settings))&&body.action==='submit'&&body.confirmed===true&&typeof body.digest==='string'&&/^[0-9a-f]{64}$/.test(body.digest))&&
       !(exactFields(body,['action','confirmed','requestId'])&&body.action==='collect'&&body.confirmed===true&&typeof body.requestId==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(body.requestId)))return sendError(res,400,'生成操作参数无效。');
  }
  const queryKeys=[...url.searchParams.keys()];
  const settingsFields=['model','aspectRatio','startFrame','endFrame'];
  if(new Set(queryKeys).size!==queryKeys.length||(req.method==='POST'&&queryKeys.length)||queryKeys.some(k=>!settingsFields.includes(k)||url.searchParams.get(k).length>(k==='model'?128:400)))return sendError(res,400,'生成操作参数无效。');
  const shot=decodeSegment(segments[4]);
  if(!shot.ok||!shot.value||shot.value.length>128||/[\\/\x00-\x1f]/.test(shot.value))return sendError(res,400,'镜头编号无效。');
  const project=await knownProjectFor(res,ctx,segments[2]);
  if(!project)return;
  const {root:rootReal,projectId}=project;
  if(ctx.closing)return sendError(res,503,'服务正在关闭，请稍后重试。');
  const {handleShotGeneration}=await import('./workbench-shot-generation.mjs');
  if(ctx.closing)return sendError(res,503,'服务正在关闭，请稍后重试。');
  const out=await handleShotGeneration({rootReal,projectId,shotId:shot.value,queue:ctx.executor?.(),draftStore:ctx.draft,
    readDraft:()=>handleStoryboardDraft({method:'GET'},ctx.draft,rootReal,{projectId,knownProject:true}),method:req.method,body,settings:Object.fromEntries(url.searchParams)});
  return sendJson(res,out.status,out.body);
}
async function handleReviewsRoute(req,res,ctx,segments,url){
  res.setHeader('Cache-Control','no-store');
  if(!['GET','POST'].includes(req.method))return methodError(res,'GET, POST');
  if(url.search)return sendError(res,400,'审片操作不接受地址参数。');
  let body;
  if(req.method==='POST'){
    if(!writeAllowed(req,res,ctx))return;
    body=await readActionJson(req,res);
    if(body===undefined)return;
  }
  const project=await knownProjectFor(res,ctx,segments[2]);
  if(!project)return;
  const {root:rootReal,projectId}=project;
  const {handleReviews}=await import('./workbench-reviews.mjs');
  if(ctx.closing)return sendError(res,503,'服务正在关闭，请稍后重试。');
  const out=await handleReviews({rootReal,projectId,method:req.method,body,draftStore:ctx.draft,
    readDraft:()=>handleStoryboardDraft({method:'GET'},ctx.draft,rootReal,{projectId,knownProject:true})});
  return sendJson(res,out.status,out.body);
}
async function handleReadiness(req,res,ctx,segments,url){
  res.setHeader('Cache-Control','no-store');
  if(req.method!=='GET')return methodError(res,'GET');
  if(url.search)return sendError(res,400,'进度查询不接受地址参数。');
  const project=await knownProjectFor(res,ctx,segments[2]);
  if(!project)return;
  const {root:rootReal,projectId}=project;
  const snapshot=(await handleStoryboardDraft({method:'GET'},ctx.draft,rootReal,{projectId,knownProject:true})).body;
  const {readProjectReadiness}=await import('./workbench-readiness.mjs');
  const {readProjectReviews}=await import('./workbench-reviews.mjs');
  let db;try{db=openTaskDb(ctx.dbPath);}catch(e){if(!(e instanceof TaskDbError))throw e;}
  try{
    const manager=await getRenderManager(ctx);
    return sendJson(res,200,await readProjectReadiness({rootReal,projectId,snapshot,db,
      readReviews:()=>readProjectReviews({rootReal,projectId,snapshot}),
      readRenderJobs:async()=>Promise.all((await manager.list(projectId)).map(j=>publicRenderJob(rootReal,projectId,j)))}));
  }finally{db?.close();}
}
async function handleFirstFrameRoute(req,res,ctx,segments,url){
  res.setHeader('Cache-Control','no-store');
  if(!['GET','POST'].includes(req.method))return methodError(res,'GET, POST');
  if(url.search)return sendError(res,400,'首帧操作不接受地址参数。');
  let body;
  if(req.method==='POST'){
    if(!writeAllowed(req,res,ctx))return;
    body=await readActionJson(req,res,32*1024);
    if(body===undefined)return;
    const settings=value=>exactFields(value,['prompt','referenceIds'])&&typeof value.prompt==='string'&&value.prompt.length<=4000&&Array.isArray(value.referenceIds)&&value.referenceIds.length<=4&&value.referenceIds.every(r=>typeof r==='string'&&r.length<=512);
    const valid=body?.action==='preview'&&exactFields(body,['action','settings'])&&settings(body.settings) ||
      body?.confirmed===true&&(
        body.action==='submit'&&(exactFields(body,['action','confirmed','digest'])||exactFields(body,['action','confirmed','digest','settings'])&&settings(body.settings))&&typeof body.digest==='string'&&/^[a-f0-9]{64}$/.test(body.digest) ||
        ['collect','abandon'].includes(body.action)&&exactFields(body,['action','confirmed','requestId'])&&typeof body.requestId==='string'&&/^wb-draw-[a-f0-9]{64}$/.test(body.requestId));
    if(!valid)return sendError(res,400,'首帧操作参数无效，请明确核对。');
  }
  const shot=decodeSegment(segments[4]);
  if(!shot.ok||!shot.value||shot.value.length>128||/[\\/\x00-\x1f]/.test(shot.value))return sendError(res,400,'镜头编号无效。');
  const project=await knownProjectFor(res,ctx,segments[2]);if(!project)return;
  const {root:rootReal,projectId}=project;
  const {handleFirstFrame}=await import('./workbench-first-frame.mjs');
  if(ctx.closing)return sendError(res,503,'服务正在关闭，请稍后重试。');
  const out=await handleFirstFrame({rootReal,projectId,shotId:shot.value,queue:ctx.executor?.(),draftStore:ctx.draft,method:req.method,body,
      readDraft:()=>handleStoryboardDraft({method:'GET'},ctx.draft,rootReal,{projectId,knownProject:true})});
  return sendJson(res,out.status,out.body);
}
async function handleNarrations(req,res,ctx,segments,url){
  res.setHeader('Cache-Control','no-store');
  if(!['GET','POST'].includes(req.method))return methodError(res,'GET, POST');
  if(url.search)return sendError(res,400,'旁白操作不接受地址参数。');
  let body;
  if(req.method==='POST'){
    if(!writeAllowed(req,res,ctx))return;
    body=await readActionJson(req,res);
    if(body===undefined)return;
    const valid=body?.confirmed===true && (
      body.action==='submit' && exactFields(body,['confirmed','action','digest']) && typeof body.digest==='string' && /^[a-f0-9]{64}$/.test(body.digest) ||
      ['collect','abandon'].includes(body.action) && exactFields(body,['confirmed','action','requestId']) && typeof body.requestId==='string' && /^wb-tts-[a-f0-9]{64}$/.test(body.requestId));
    if(!valid)return sendError(res,400,'请明确确认旁白操作。');
  }
  const project=await knownProjectFor(res,ctx,segments[2]);
  if(!project)return;
  const {root:rootReal,projectId}=project;
  const {handleNarrations:run}=await import('./workbench-narration.mjs');
  if(ctx.closing)return sendError(res,503,'服务正在关闭，请稍后重试。');
  const out=await run({rootReal,projectId,method:req.method,body,queue:ctx.executor?.(),draftStore:ctx.draft,
    readDraft:()=>handleStoryboardDraft({method:'GET'},ctx.draft,rootReal,{projectId,knownProject:true})});
  return sendJson(res,out.status,out.body);
}
async function handleProjectWrite(req,res,ctx,segments,url){
  res.setHeader('Cache-Control','no-store');
  const upload=segments.length===5;
  if(req.method!=='POST')return methodError(res,'POST');
  if(!writeAllowed(req,res,ctx,{upload}))return;
  let root,projectId;
  if(upload){
    const project=await knownProjectFor(res,ctx,segments[2]);
    if(!project)return;
    ({root,projectId}=project);
    if(url.searchParams.getAll('name').length!==1||[...url.searchParams.keys()].some(k=>k!=='name')) return sendError(res,400,'上传文件名参数无效。');
    const intended=projectId+'/制作/assets/'+url.searchParams.get('name');
    if(encodeId(intended).length>512||intended.length>400)return sendError(res,400,'项目与文件名组合过长，请缩短文件名。');
  }else root=await openRoot(ctx.root);
  const {createProject,importAsset,ProjectRequestError}=await import('./workbench-projects.mjs');
  if(ctx.closing)return sendError(res,503,'服务正在关闭，请稍后重试。');
  try{
    if(!upload)return sendJson(res,201,await createProject(req,root));
    const result=await importAsset(req,root,projectId,url.searchParams.get('name'));
    const id=encodeId(projectId+'/'+result.path);
    if(!(await resolveMediaFile(root,decodeAssetId(id)))?.size)throw new Error('invalid uploaded asset');
    return sendJson(res,201,{...result,id,url:'/media/'+id});
  }catch(err){
    if(err instanceof ProjectRequestError)return sendError(res,err.status,err.message);
    throw err;
  }
}

async function serveStatic(res, webDir, rawPathname, isHead, liveAI, remote) {
  let name = STATIC_FILES.get(rawPathname);
  let base = webDir;
  if (!name) {
    name = STATIC_MODULES.get(rawPathname);
    base = REPO_ROOT;
  }
  if (!name) return sendError(res, 404, '未知路径。');
  let data;
  try { data = await readFile(join(base, name)); }
  catch {
    return sendError(res, 404, '页面文件缺失，请确认 web/ 目录完整。');
  }
  if (remote && name.endsWith('.html')) {
    data = Buffer.from(data.toString().replace('<head>', '<head><meta name="light-preview" content="enabled">'));
  }
  if (liveAI && (name === 'index.html' || name === 'storyboard.html')) {
    data = Buffer.from(data.toString().replace('<html lang="zh-CN">', '<html lang="zh-CN" data-cloudcli>'));
  }
  const type = STATIC_TYPES[name] ?? MODULE_TYPES[name];
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': String(data.length) });
  res.end(isHead ? undefined : data);
}

async function handle(req, res, ctx) {
  if (ctx.closing) return sendError(res, 503, '服务正在关闭，请稍后重试。');
  const {localAddress, localPort, remoteAddress} = req.socket;
  const host = req.headers.host;
  const remote = req.socket.deviceAllowed !== undefined;
  const allowed = remote ? host === localAddress + ':' + localPort && await req.socket.deviceAllowed
    : localAddress === ctx.lanAddress && ctx.lanPeers
    ? host === localAddress + ':' + localPort && ctx.lanPeers.check(remoteAddress)
    : localAddress === '127.0.0.1' && (host === '127.0.0.1:' + localPort || host === 'localhost:' + localPort);
  if (ctx.closing) return sendError(res, 503, '服务正在关闭，请稍后重试。');
  if (!allowed) return sendError(res, 403, ctx.lanPeers ? '访问地址未获允许。' : '仅限本机访问。');
  if (req.headers.origin !== undefined && req.headers.origin !== 'http://' + host) return sendError(res, 403, '禁止跨域读取。');
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;
  const segments = pathname.split('/').filter(part => part.length > 0);
  const isHead = req.method === 'HEAD';

  if (segments[0] === 'api' && segments[1] === 'ai' && (ctx.aiDemo || ctx.liveAI)) {
    res.setHeader('Cache-Control', 'no-store');
    return (ctx.aiDemo ?? ctx.liveAI)(req, res);
  }
  if (segments[0] === 'api') {
    if (segments.length === 4 && segments[1] === 'tasks' && segments[3] === 'actions') {
      if (req.method !== 'POST') return methodError(res, 'POST');
      if (!validActionHeaders(req, res)) return;
      const id = decodeSegment(segments[2]);
      if (!id.ok || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id.value)) return sendError(res, 400, '任务编号无效。');
      const body = await readActionJson(req, res);
      if (body === undefined) return;
      const names = ['studio_reconcile', 'flow_reconcile', 'job_retry_download', 'flow_download', 'resume'];
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['action','confirmed','fingerprint'].includes(k)) ||
          !names.includes(body.action) || body.confirmed !== true ||
          (body.fingerprint !== undefined && (body.action !== 'studio_reconcile' || typeof body.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(body.fingerprint)))) return sendError(res, 400, '操作参数无效。');
      const queue = ctx.executor?.();
      if (!queue || queue.closing) return sendError(res, 503, '执行服务未连接，当前只能查看。');
      if (ctx.busy.has(id.value)) return sendError(res, 409, '该任务正在处理，请稍后刷新。');
      ctx.busy.add(id.value);
      try {
        return sendJson(res, 200, await performAction(queue, id.value, body.action, body.fingerprint));
      } catch (err) {
        if (body.action === 'studio_reconcile' && body.fingerprint && err.code === 'RECONCILE_CHANGED') {
          return sendJson(res, 409, {error:'任务或网页产物已变化，请重新核对。',code:'RECONCILE_CHANGED'});
        }
        console.error('任务操作未完成：', err.name);
        return sendError(res, 409, '任务操作未完成，请刷新状态并检查原任务。');
      } finally { ctx.busy.delete(id.value); }
    }
    if (segments[1] === 'projects') {
      if (segments.length === 4 && segments[3] === 'reviews') return handleReviewsRoute(req,res,ctx,segments,url);
      if (segments.length === 4 && segments[3] === 'readiness') return handleReadiness(req,res,ctx,segments,url);
      if (segments.length === 4 && segments[3] === 'narrations') return handleNarrations(req,res,ctx,segments,url);
      if (segments.length >= 4 && segments[3] === 'renders') return handleRenders(req,res,ctx,segments);
      if (segments.length === 6 && segments[3] === 'shots' && segments[5] === 'first-frame') return handleFirstFrameRoute(req,res,ctx,segments,url);
      if (segments.length === 6 && segments[3] === 'shots' && segments[5] === 'generation') return handleGeneration(req,res,ctx,segments,url);
      if (segments.length===2&&!['GET','POST'].includes(req.method))return methodError(res,'GET, POST');
      if ((segments.length === 2 && req.method === 'POST') || (segments.length === 5 && segments[3] === 'assets' && segments[4] === 'import')) return handleProjectWrite(req,res,ctx,segments,url);
    }
    if (segments.length === 4 && segments[1] === 'projects' && segments[3] === 'export') return handleExport(req,res,ctx,segments[2]);
    if (segments.length === 4 && segments[1] === 'projects' && segments[3] === 'storyboard-draft') {
      // 分镜草稿（第四批 4A3）：复用全局 Host/Origin 检查与项目白名单；写入仅认
      // STUDIO_WORKBENCH_WRITE=1（含解锁命令，语义见 tools/workbench-draft.mjs）。
      const id = decodeSegment(segments[2]);
      if (!id.ok) return sendError(res, 400, '请求路径编码无效。');
      if (req.method !== 'GET' && req.method !== 'PUT') return methodError(res, 'GET, PUT');
      const rootReal = await openRoot(ctx.root);
      const knownProject = (await listProjects(rootReal)).some(project => project.id === id.value);
      const out = await handleStoryboardDraft(req, ctx.draft, rootReal, {projectId: id.value, knownProject});
      if (out.allow) res.setHeader('Allow', out.allow);
      return sendJson(res, out.status, out.body);
    }
    if (req.method !== 'GET') return methodError(res, 'GET');
    if (segments.length === 4 && segments[1] === 'projects' && segments[3] === 'timeline') {
      const id = decodeSegment(segments[2]);
      if (!id.ok || !ISSUE_RE.test(id.value)) return sendError(res, 404, '项目不存在。');
      const rootReal = await openRoot(ctx.root);
      if (!(await listProjects(rootReal)).some(project => project.id === id.value)) return sendError(res, 404, '项目不存在。');
      return sendJson(res, 200, await readTimeline(rootReal, id.value));
    }
    if (segments.length === 2 && segments[1] === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
      ctx.eventStreams.add(res);
      res.write(': connected\n\n');
      let db;
      let version;
      let executor = ctx.executor?.();
      const tick = () => {
        try {
          if (!db) { db = openTaskDb(ctx.dbPath); version = db.prepare('PRAGMA data_version').get().data_version; res.write('data: invalidate\n\n'); return; }
          const next = db.prepare('PRAGMA data_version').get().data_version;
          const owner = ctx.executor?.();
          if (next !== version || owner !== executor) { version = next; executor = owner; res.write('data: invalidate\n\n'); }
          else res.write(': keepalive\n\n');
        } catch (err) {
          if (!(err instanceof TaskDbError)) console.error('任务事件读取失败：', err.message);
          db?.close(); db = undefined;
        }
      };
      tick();
      const timer = setInterval(tick, 2000);
      res.on('close', () => { clearInterval(timer); db?.close(); ctx.eventStreams.delete(res); });
      return;
    }
    if (segments.length === 2 && segments[1] === 'projects') {
      const rootReal = await openRoot(ctx.root);
      return sendJson(res, 200, {
        projects: (await listProjects(rootReal)).map(({ id }) => ({ id, name: id })), writable:ctx.draft.writeEnabled,
      });
    }
    if (segments.length === 4 && segments[1] === 'projects' && segments[3] === 'assets') {
      const id = decodeSegment(segments[2]);
      if (!id.ok) return sendError(res, 400, '请求路径编码无效。');
      if (!ISSUE_RE.test(id.value)) return sendError(res, 404, '项目不存在。');
      const rootReal = await openRoot(ctx.root);
      const projects = await listProjects(rootReal);
      if (!projects.some(project => project.id === id.value)) return sendError(res, 404, '项目不存在。');
      const assets = await scanAssets(rootReal, id.value);
      let db;
      try {
        db = openTaskDb(ctx.dbPath);
        const links = await mediaLinks(db, ctx, rootReal, [{ id: id.value, assets }]);
        for (const asset of assets) asset.taskIds = [...new Set(links.get(asset.id)?.map(link => link.id) ?? [])];
      } catch (err) {
        if (!(err instanceof TaskDbError)) throw err;
        for (const asset of assets) asset.taskIds = [];
      } finally { db?.close(); }
      return sendJson(res, 200, { assets });
    }
    // 任务中心（第二批 · 只读）：短连接按请求开关，避免长期占用生成服务的库。
    if (segments.length === 2 && segments[1] === 'tasks') {
      const db = openTaskDb(ctx.dbPath);
      try {
        return sendJson(res, 200, { ...listTasks(db, url.searchParams), meta: readTaskMeta(ctx.dbPath) });
      } finally { db.close(); }
    }
    if (segments.length === 3 && segments[1] === 'tasks') {
      const id = decodeSegment(segments[2]);
      if (!id.ok) return sendError(res, 400, '请求路径编码无效。');
      const db = openTaskDb(ctx.dbPath);
      try {
        const task = taskDetail(db, id.value);
        if (!task) return sendError(res, 404, '任务编号不存在。');
        const queue = ctx.executor?.();
        if (queue && !queue.closing) task.actions = ctx.busy.has(id.value) ? [] : availableActions(queue.db.get(id.value), queue);
        task.media = await taskMedia(ctx, db, id.value);
        return sendJson(res, 200, { task, meta: readTaskMeta(ctx.dbPath) });
      } finally { db.close(); }
    }
    if (segments.length === 2 && segments[1] === 'slots') {
      const db = openTaskDb(ctx.dbPath);
      try {
        return sendJson(res, 200, { ...slotViews(db), meta: readTaskMeta(ctx.dbPath) });
      } finally { db.close(); }
    }
    return sendError(res, 404, '未知路径。');
  }
  if (segments[0] === 'media' && segments.length === 2) {
    if (req.method !== 'GET' && !isHead) return methodError(res, 'GET, HEAD');
    const rootReal = await openRoot(ctx.root);
    return serveMedia(req, res, rootReal, segments[1], url.searchParams.get('preview'),
      remote || localAddress === '127.0.0.1' ? ctx.previews : null, url.searchParams.get('sha256'));
  }
  if (!STATIC_FILES.has(pathname) && !STATIC_MODULES.has(pathname)) return sendError(res, 404, '未知路径。');
  if (req.method !== 'GET' && !isHead) return methodError(res, 'GET, HEAD');
  return serveStatic(res, ctx.webDir, pathname, isHead, ctx.liveAI, remote);
}

export function createWorkbench(options = {}) {
  const root = resolve(options.projectsRoot ?? join(REPO_ROOT, 'projects'));
  const webDir = resolve(options.staticDir ?? join(REPO_ROOT, 'web'));
  const dbPath = resolve(options.dbPath ?? TASK_DB_DEFAULT);
  const host = options.host ?? '127.0.0.1';
  // 端口由进程环境（PM2 通过 env 提供 STUDIO_WORKBENCH_PORT）决定，非法值回退 6888。
  const envPort = Number(process.env.STUDIO_WORKBENCH_PORT);
  const port = options.port ?? (Number.isInteger(envPort) && envPort >= 1 && envPort <= 65535 ? envPort : 6888);
  // 分镜草稿写入默认关闭（4A2 方案）：仅 STUDIO_WORKBENCH_WRITE=1 启用，不接受选项覆盖。
  const writeEnabled = process.env.STUDIO_WORKBENCH_WRITE === '1';
  const onRequest = (req, res) => {
    const accepted=handle(req, res, ctx).catch(err => {
      // 根链接悬空之外的盘故障（扫描/读取途中 EIO、EBUSY）同样按断盘处理。
      // 任务库缺失或被占用按 503 说明原因，不掩盖。
      if (err instanceof DriveOfflineError || err instanceof TaskDbError || err.code === 'EIO' || err.code === 'EBUSY') {
        return sendError(res, 503, err.message);
      }
      console.error('工作台请求处理失败：', req.method, req.url, err);
      if (!res.headersSent) sendError(res, 500, '服务器内部错误。');
      else res.destroy();
    });
    // Track handlers separately from socket activity: a disconnected client does not cancel a write.
    ctx.requests.add(accepted);
    accepted.then(()=>ctx.requests.delete(accepted),()=>ctx.requests.delete(accepted));
  };
  const server = createServer(onRequest);
  const lan = options.lanAddress ? createServer(onRequest) : null;
  const ctx = {
    root, webDir, dbPath, aiDemo: options.aiDemo, executor: options.executor, digests: new Map(), busy: new Set(), eventStreams: new Set(),
    draft: createDraftStore({projectsRoot: root, writeEnabled}),
    renderTimeline: options.renderTimeline, exports: new Map(), requests:new Set(), renderJobs:options.renderJobs,
    closing: false, previews:createPreviewCache(),
    lanAddress: options.lanAddress,
  };
  if (options.cloudCLI && !ctx.aiDemo) {
    ctx.liveAI = liveSuggestions({
      projectPath: REPO_ROOT, sendJson, connect: options.cloudCLI.connect,
      async loadDraft(projectId) {
        if (!projectId || !ISSUE_RE.test(projectId)) return null;
        const rootReal = await openRoot(root);
        const knownProject = (await listProjects(rootReal)).some(project => project.id === projectId);
        const out = await handleStoryboardDraft({method:'GET'}, ctx.draft, rootReal, {projectId, knownProject});
        return out.body;
      },
    });
  }
  let closing = null;
  return {
    server, root, webDir, host, port, dbPath, writeEnabled,
    async start() {
      const listen = (listener, address, number) => new Promise((done, fail) => {
        listener.once('error', fail);
        listener.listen(number, address, () => {
          listener.removeListener('error', fail);
          done();
        });
      });
      await listen(server, host, port);
      if (options.iosId) {
        try {
          const readStatus = options.tailnetStatus ?? tailnetStatus;
          const pair = {...tailnetPair(await readStatus(), options.iosId), deviceId: options.iosId};
          const number = server.address().port;
          ctx.tailnet = createServer(onRequest);
          ctx.tailnet.on('connection', socket => {
            socket.deviceAllowed = allowTailnet(socket, pair, readStatus);
          });
          await listen(ctx.tailnet, pair.local, number);
          console.log('工作台 Tailscale 入口：http://' + pair.local + ':' + number);
        } catch (err) {
          console.error('Tailscale 入口未启用，请检查设备和本机服务。', err.name);
        }
      }
      if (lan) {
        try {
          ctx.lanPeers = lanPeers(ctx.lanAddress);
          await listen(lan, ctx.lanAddress, server.address().port);
          console.log('工作台局域网入口：http://' + ctx.lanAddress + ':' + server.address().port);
        } catch (err) {
          console.error('局域网入口启动失败，仅本机可用：', err.message);
        }
      }
    },
    close() {
      // 幂等，顺序固定：1) 标记停单（新请求 503）→ 2) 结束事件流 → 3) 等在途/排队
      // 草稿写结束 → 4) 停止监听并等在途请求 → 5) 最后释放草稿写锁。
      closing ??= (async () => {
        ctx.closing = true;
        for (const stream of ctx.eventStreams) stream.end();
        // Mark closing before stopping admission, then wait all handlers (including disconnected clients)
        // so no render start/import/generation can race manager shutdown or release draft ownership.
        await Promise.allSettled(ctx.requests);
        await ctx.renderJobs?.close();
        await ctx.previews.close();
        await ctx.draft.whenDrained().catch(err => console.error('等待在途草稿写入结束失败：', err.name));
        // 客户端断线不能当作本地 FFmpeg 已停止，释放锁前仍等已接受的导出。
        await Promise.allSettled(ctx.exports.values());
        if (ctx.tailnet?.listening) await new Promise(done => ctx.tailnet.close(done));
        if (lan?.listening) await new Promise(done => lan.close(() => done()));
        await new Promise(done => server.close(() => done()));
        await Promise.resolve(ctx.draft.releaseAll())
          .catch(err => console.error('释放草稿写锁失败：', err.name));
      })();
      return closing;
    },
  };
}

async function main() {
  const {write, lanAddress, cloudCLI, iosId} = await workbenchSettings();
  process.env.STUDIO_WORKBENCH_WRITE = write ? '1' : '0';
  const workbench = createWorkbench({lanAddress, cloudCLI, iosId});
  try {
    await workbench.start();
  } catch (err) {
    if (err.code === 'EADDRINUSE') console.error(`127.0.0.1:${workbench.port} 已被占用：素材服务可能已在运行，先停掉旧进程再启动。`);
    else console.error('素材服务启动失败：', err);
    process.exitCode = 1;
    return;
  }
  console.log(`制作工作台素材服务已启动：http://127.0.0.1:${workbench.server.address().port}`);
  const shutdown = () => { workbench.close().finally(() => process.exit(0)); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
