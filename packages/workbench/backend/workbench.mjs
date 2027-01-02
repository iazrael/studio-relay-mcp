// 制作工作台 · 素材服务（第一批 A）+ 任务中心（第二批 · 只读）。
// 契约见 docs/实施/制作工作台.md：GET /api/projects、GET /api/projects/:id/assets、
// GET|HEAD /media/:id（单段 Range），错误一律非 2xx + {error:中文}。
// 任务只通过 MCP 协议查询；不启动、管理或读取生成服务。
// workspaces/ 是外接盘符号链接（受信根，允许），其下的符号链接一律跳过；断盘返回 503 提示重连。
// 静态文件生产只限 frontend/dist 的 SPA 与产物。Fastify 承担 HTTP 路由，保留既有流式业务处理。
import {createPlaybackTraces,playbackId,errorClass} from './playback-trace.mjs';
import {createTimelinePreviews,previewError} from './workbench-timeline-preview.mjs';
import {createWorkbenchAuth} from './workbench-auth.mjs';
import {createWorkspaceRegistry,WorkspaceError} from './workbench-workspaces.mjs';
import {projectOwners,ownerSource,redactBlockerText,blockerTextIds,sanitizeTaskReferences,scopedList,publicMeta} from './workbench-ownership.mjs';
import {safeBytes,safeDir,once} from './workbench-generation-ledger.mjs';
import {createPreviewCache, previewKey} from './workbench-preview.mjs';
import {allowTailnet, tailnetPair, tailnetStatus} from './workbench-tailnet.mjs';
import { homedir, networkInterfaces } from 'node:os';
import { BlockList, isIPv4 } from 'node:net';
import Fastify from 'fastify';
import { Readable } from 'node:stream';
import { constants, createReadStream, existsSync, realpathSync } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import {createMcpClient,McpOffline,getJob,readArtifact} from './mcp-client.mjs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDraftStore, handleStoryboardDraft } from './workbench-draft.mjs';
import { workbenchSettings } from './workbench-cloudcli-check.mjs';
import { liveSuggestions } from './workbench-cloudcli.mjs';
import { readTimeline } from './workbench-timeline.mjs';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));
const REPO_ROOT = resolve(PACKAGE_ROOT,'../..');

import {scanAssets,MEDIA_TYPES,encodeId} from './workbench-asset-index.mjs';
const ISSUE_RE = /^第(\d+)期-/;
// 既有页面行为刻画测试专用静态白名单；生产不注册这些路径。
const STATIC_FILES = new Map([
  ['/playback-diagnostics.mjs','playback-diagnostics.mjs'],
  ['/workspace-entry.mjs','workspace-entry.mjs'],
  ['/browser.mjs', 'browser.mjs'],
  ['/', 'index.html'], ['/index.html', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css'],
  ['/ai.html', 'ai.html'], ['/ai.js', 'ai.js'], ['/ai.css', 'ai.css'],
  ['/tasks.html', 'tasks.html'], ['/tasks.js', 'tasks.js'], ['/tasks.css', 'tasks.css'],
  ['/storyboard.html', 'storyboard.html'], ['/storyboard.css', 'storyboard.css'], ['/storyboard.js', 'storyboard.js'],
  ['/timeline.mjs', 'timeline.mjs'], ['/timeline.css', 'timeline.css'],
  ['/timeline-authoring.mjs', 'timeline-authoring.mjs'],
  ['/timeline-editor.mjs', 'timeline-editor.mjs'], ['/timeline-model.mjs', 'timeline-model.mjs'],
  ['/web/timeline-model.mjs', 'timeline-model.mjs'], // 旧页面测试快照中的共享模型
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
  'playback-diagnostics.mjs':'text/javascript; charset=utf-8',
  'workspace-entry.mjs':'text/javascript; charset=utf-8',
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
  ['/tools/workbench-storyboard.mjs', 'shared/workbench-storyboard.mjs'],
  ['/tools/workbench-storyboard-edit.mjs', 'shared/workbench-storyboard-edit.mjs'],
  ['/tools/timeline-model.mjs','shared/timeline-model.mjs'],
]);
const MODULE_TYPES = {
  'shared/workbench-storyboard.mjs': 'text/javascript; charset=utf-8',
  'shared/workbench-storyboard-edit.mjs': 'text/javascript; charset=utf-8',
  'shared/timeline-model.mjs':'text/javascript; charset=utf-8',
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

// 受信根解析：workspaces/ 本身允许是外接盘链接，链接悬空即断盘。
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
// Browser-facing presentation is kept separate from authenticated MCP receipts.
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
  resume: '已挂起', active: '进行中', done: '已完成',history:'已重试',
};

const truncate = (text, limit) => (text.length > limit ? `${text.slice(0, limit)}…（已截断）` : text);
const parseJson = text => {
  try { return JSON.parse(text); } catch { return null; }
};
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

function taskListItem(row){
  const {id,kind,state,recovery,created,downloadRetryable=false,error}=row;
  return {id,kind,state,recovery,created,downloadRetryable,kindLabel:KIND_LABELS[kind]??kind,
    recoveryLabel:RECOVERY_LABELS[recovery],
    ...Object.fromEntries(['replacementId','previousRequestId','retryRootId'].filter(k=>row[k]).map(k=>[k,row[k]])),error:error?truncate(error,LIST_ERROR_LIMIT):null};
}
function publicTask(row){
  const p=row.plan??{};
  return {...taskListItem(row),recoveryHint:row.recoveryHint??null,
    ...(row.blockingRequestIds?{blockingRequestIds:redactValue(row.blockingRequestIds)}:{}),
    plan:{modelId:p.modelId??null,thinkingLevel:p.thinkingLevel??null,timeoutMs:p.timeoutMs??null,
      downloadTimeoutMs:p.downloadTimeoutMs??null,temporaryChat:p.temporaryChat===true,
      sessionKey:p.sessionKey??null,options:redactValue(p.options??{})},
    args:redactValue(row.args??{}),result:row.state==='complete'?redactValue(row.result??{}):null,
    unavailable:row.unavailable??null,error:row.error?truncate(row.error,ERROR_LIMIT):null,slots:row.slots??[],actions:[...(row.actions??[])],media:[]};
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

// Origins are an optional enhancement of local media. Never couple browsing or
// editing to an unhealthy generation service, including a hung series of batches.
async function mediaLinks(ctx, rootReal, projects, request_id, trace) {
  const budget=2000,deadline=performance.now()+budget,controller=new AbortController();
  let timer;
  const expired=new Promise(resolve=>{timer=setTimeout(()=>{trace?.('index-links-fallback',{code:'DEADLINE'});controller.abort();resolve(new Map());},budget);});
  const remaining=()=>Math.floor(deadline-performance.now());
  const pending=collectMediaLinks(ctx,rootReal,projects,request_id,remaining,controller.signal).catch(err=>{
    if(!controller.signal.aborted)trace?.('index-links-fallback',{code:err instanceof McpOffline?'MCP_OFFLINE':errorClass(err)});
    return new Map();
  });
  try{return await Promise.race([pending,expired]);}
  finally{clearTimeout(timer);}
}
async function attachVerifiedAssetGenerations(ctx, rootReal, projectId, assets, links) {
  const workDir = join(rootReal, projectId, '制作');
  let prodPlan = null;
  try {
    const raw = await safeBytes(workDir, 'production.json', 2 * 1024 * 1024);
    if (raw) prodPlan = JSON.parse(raw);
  } catch {}
  const stepByReqId = new Map();
  if (prodPlan && typeof prodPlan.episode === 'string' && Array.isArray(prodPlan.steps)) {
    const ep = prodPlan.episode.trim();
    for (const s of prodPlan.steps) {
      if (!s || typeof s !== 'object' || typeof s.tool !== 'string' || typeof s.shot !== 'string') continue;
      const att = Number.isInteger(s.attempt) && s.attempt >= 1 ? s.attempt : 1;
      const rid = `${ep}-${s.tool}-${s.shot}-a${String(att).padStart(2, '0')}`;
      stepByReqId.set(rid, s);
    }
  }

  // Index local verified studio & flow receipts by content sha256
  const localBySha = new Map();
  for (const [folder, kindHint] of [['jobs/studio', 'studio'], ['jobs', 'flow_video']]) {
    let entries = [];
    try {
      const p = join(workDir, folder);
      if (await realpath(p).catch(() => null) === p) entries = await readdir(p, { withFileTypes: true });
    } catch {}
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const rec = (() => { try { return null; } catch { return null; } })();
      let parsed = null;
      try {
        const b = await safeBytes(workDir, `${folder}/${entry.name}`, 256 * 1024);
        if (b) parsed = JSON.parse(b);
      } catch {}
      if (!parsed || typeof parsed.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.sha256)) continue;
      if (kindHint === 'flow_video' && parsed.args?.prompt) {
        localBySha.set(parsed.sha256, {
          requestId: parsed.args.request_id ?? entry.name.slice(0, -5),
          kind: 'flow_video',
          prompt: String(parsed.args.prompt).trim(),
        });
      } else if (kindHint === 'studio' && typeof parsed.request_id === 'string') {
        const step = stepByReqId.get(parsed.request_id);
        const effOpts = parsed.job?.effective?.options ?? step?.args?.options ?? {};
        const prompt = typeof step?.args?.prompt === 'string' ? step.args.prompt.trim() : '';
        const text = typeof step?.args?.text === 'string' ? step.args.text.trim() : '';
        localBySha.set(parsed.sha256, {
          requestId: parsed.request_id,
          kind: parsed.job?.kind ?? step?.tool ?? 'studio',
          ...(typeof parsed.shot === 'string' ? { shot: parsed.shot } : {}),
          ...(prompt ? { prompt } : {}),
          ...(text ? { text } : {}),
          ...(typeof effOpts?.voice === 'string' && effOpts.voice ? { voice: effOpts.voice } : {}),
          ...(typeof effOpts?.style === 'string' && effOpts.style ? { style: effOpts.style } : {}),
        });
      }
    }
  }

  // Fetch MCP job_detail for any asset that has a verified `result` link (fast local HTTP, bounded concurrency)
  const resultIds = new Set();
  for (const asset of assets) {
    for (const m of links.get(asset.id) ?? []) {
      if (m.role === 'result') resultIds.add(m.id);
    }
  }
  const mcpJobs = new Map();
  if (resultIds.size) {
    await Promise.all([...resultIds].slice(0, 64).map(async reqId => {
      try {
        const { job } = await ctx.mcp.call('job_detail', { request_id: reqId }, { timeout: 1200 });
        if (job && job.id === reqId) mcpJobs.set(reqId, job);
      } catch {}
    }));
  }

  for (const asset of assets) {
    if (!asset.path.startsWith('制作/assets/')) continue;
    const matches = links.get(asset.id) ?? [];
    const resMatch = matches.find(m => m.role === 'result');
    let meta = null;
    if (resMatch && mcpJobs.has(resMatch.id)) {
      const job = mcpJobs.get(resMatch.id);
      const a = job.args ?? {};
      const opts = a.options ?? {};
      const prompt = typeof a.prompt === 'string' ? a.prompt.trim() : '';
      const text = typeof a.text === 'string' ? a.text.trim() : '';
      if (prompt || text) {
        meta = {
          requestId: job.id,
          kind: job.kind,
          ...(prompt ? { prompt } : {}),
          ...(text ? { text } : {}),
          ...(typeof opts.voice === 'string' && opts.voice ? { voice: opts.voice } : {}),
          ...(typeof opts.style === 'string' && opts.style ? { style: opts.style } : {}),
        };
      }
    }
    if (!meta && localBySha.size) {
      try {
        const file = join(rootReal, projectId, asset.path);
        const info = await lstat(file);
        if (info.isFile()) {
          const sha = await digestFile(file, info, ctx.digests);
          const loc = localBySha.get(sha);
          if (loc && (loc.prompt || loc.text)) meta = loc;
        }
      } catch {}
    }
    if (meta && (meta.prompt || meta.text)) {
      asset.generation = meta;
    }
  }
}

async function collectMediaLinks(ctx, rootReal, projects, request_id, remaining, signal) {
  const bySize=new Map(),links=new Map();
  const owners=ctx.manifest?await ctx.owners():null;
  for(const project of projects)for(const asset of project.assets){
    if(!bySize.has(asset.bytes))bySize.set(asset.bytes,[]);
    bySize.get(asset.bytes).push({file:join(rootReal,project.id,asset.path),projectId:project.id,asset});
  }
  const sizes=[...bySize.keys()].filter(n=>Number.isSafeInteger(n)&&n>0&&n<=80*1024*1024);
  for(let i=0;i<sizes.length;i+=128){
    const time=remaining();if(time<=0||signal.aborted)return new Map();
    const reply=await ctx.mcp.call('job_media',{...(request_id?{request_id}:{}),sizes:sizes.slice(i,i+128)},{timeout:time,signal});
    for(const x of reply.links){
      if((request_id&&request_id!==x.request_id)||!['reference','result'].includes(x.role)||!bySize.has(x.bytes))continue;
      for(const {file,asset,projectId} of bySize.get(x.bytes)){
        if(owners&&ownerSource(owners,{id:x.request_id,retryRootId:x.retryRootId})?.projectId!==projectId)continue;
        if(remaining()<=0||signal.aborted)return new Map();
        try{
          const info=await lstat(file);
          if(!info.isFile()||info.size!==x.bytes||await digestFile(file,info,ctx.digests)!==x.sha256)continue;
          const list=links.get(asset.id)??[];links.set(asset.id,list);
          if(!list.some(v=>v.id===x.request_id&&v.role===x.role))list.push({id:x.request_id,role:x.role,asset});
        }catch(e){if(e.code!=='ENOENT')throw e;}
      }
    }
  }
  return links;
}
async function taskMedia(ctx,row){
  const a=row.args??{};
  if(!(row.state==='complete'&&row.result?.sha256)&&!a.start_frame&&!a.end_frame&&!a.references?.length&&!a.reference_jobs?.length)return [];
  let rootReal;
  try{rootReal=await openRoot(ctx.root);}catch(e){if(e instanceof DriveOfflineError)return [];throw e;}
  const projects=[];
  for(const p of await listProjects(rootReal))projects.push({id:p.id,assets:await scanAssets(rootReal,p.id)});
  const links=await mediaLinks(ctx,rootReal,projects,row.id);
  return [...links.values()].flat().map(({asset,role})=>({...asset,role}));
}

function sourceLink(source){
  if(!source)return null;
  const p=new URLSearchParams({project:source.projectId});
  if(source.shotId)p.set('shot',source.shotId);
  const hash={generation:'#generation',firstFrame:'#first-frame',narration:'#timeline',native:'#generation'}[source.type];
  if(hash)return {url:'/storyboard.html?'+p+hash,workflow:true,label:source.type==='narration'?'打开旁白编辑':'打开原镜头'};
  return {url:'/?'+new URLSearchParams({project:source.projectId}),workflow:false,label:'打开工程素材'};
}
const collectFormat=job=>job.state==='complete'&&/^[a-f0-9]{64}$/.test(job.result?.sha256??'')&&
  ['png','jpg','webp','wav','mp3','mp4'].includes(job.result?.format??'')?job.result.format:null;
async function collectStudioRetry(ctx,job,source){
  const fmt=collectFormat(job);
  if(!ctx.writeEnabled||source?.type!=='studio'||!job.retryRootId||!fmt)throw Error('本任务不能直接收录。');
  const root=await openRoot(ctx.root),dir=join(root,source.projectId,'制作');
  if(await realpath(dir)!==dir)throw Error('制作目录未连接。');
  const name=job.id+'.'+fmt;
  const bytes=await readArtifact(ctx.mcp,job.id,job.result,{expectedName:new RegExp('^'+job.id+'\\.'+fmt+'$')});
  const current=await getJob(ctx.mcp,job.id);
  if(!current||current.state!=='complete'||current.result?.sha256!==job.result.sha256||
    ownerSource(await ctx.owners(),current)?.projectId!==source.projectId)throw Error('任务或工程状态已改变，请刷新。');
  // Reuse the workbench import path's media decoding, same-directory
  // checks and exclusive link. Identical previously collected bytes are a
  // successful idempotent result, never overwrite an existing different file.
  await safeDir(dir,'jobs/studio-retries');
  // A portable intent records the exact MCP lineage and hash, even if a
  // subsequent copy fails. The presence of the hash-matched asset, not this
  // record alone, means collection succeeded.
  await once(dir,'jobs/studio-retries/'+job.id+'.json',Buffer.from(JSON.stringify({
    schemaVersion:1,requestId:job.id,previousRequestId:job.previousRequestId,
    retryRootId:job.retryRootId,kind:job.kind,asset:'assets/'+name,sha256:job.result.sha256,bytes:job.result.bytes,
  })));
  const stored=await safeBytes(dir,'assets/'+name);
  if(stored?.equals(bytes))return {message:'产物已收录到工程素材库。'};
  const stream=Readable.from([bytes]);stream.headers={'content-type':'application/octet-stream','content-length':String(bytes.length)};stream.complete=true;
  const {importAsset}=await import('./workbench-projects.mjs');
  await importAsset(stream,root,source.projectId,name);
  return {message:'已收录到工程素材库。'};
}
const sendJson = (res, status, body) => {
  const data = Buffer.from(JSON.stringify(body,res.workspaceId?((key,value)=>{
    if(!['url','mediaUrl'].includes(key)||typeof value!=='string'||!/^\/media\/[A-Za-z0-9_-]+(?:\?|$)/.test(value))return value;
    const url=new URL(value,'http://localhost');url.searchParams.set('workspace',res.workspaceId);return url.pathname+url.search;
  }):undefined), 'utf8');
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

async function serveMedia(req, res, rootReal, rawId, mode, previews, pinnedSha, trace) {
  const decoded = decodeAssetId(rawId);
  let file = await resolveMediaFile(rootReal, decoded);
  trace?.('asset-resolved',{found:!!file,kind:decoded?.mime.split('/')[0]??'unknown'});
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
      file = await previews.get(file, decoded.mime, mode, key, trace);
    } catch (err) {
      trace?.('preview-error',{code:errorClass(err)});
      console.error('预览生成失败', errorClass(err));
      return sendError(res, 503, '无法生成预览，请重试或查看原件。');
    }
    if(!res.hasHeader('Cache-Control'))res.setHeader('Cache-Control',mode==='thumb'?'private, max-age=3600':'private, no-cache');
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
    trace?.('read-error',{code:errorClass(err)});
    console.error('读取媒体失败：', errorClass(err));
    res.destroy();
  });
  res.once('close',()=>stream.destroy());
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
async function projectPreset(root,id){
  let data;try{data=JSON.parse(await safeBytes(join(root,id,'制作'),'project.json',8*1024*1024));}catch{}
  return data?.exportPreset==='enhanced'?'enhanced':'standard';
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
      !exactFields(body,['baseRevision','preset'])||!positiveRevision(body.baseRevision)||!['preview','standard','enhanced'].includes(body.preset)) return sendError(res,400,'导出操作参数无效。');
  }
  const project=await knownProjectFor(res,ctx,segments[2]);
  if(!project)return;
  const {root,projectId}=project;
  if(ctx.closing)return sendError(res,503,'服务正在关闭，请稍后重试。');
  if(req.method==='GET'){
    try{
      const manager=await getRenderManager(ctx);
      if(collection)return sendJson(res,200,{...(ctx.manifest?{defaultPreset:await projectPreset(root,projectId)}:{}),jobs:await Promise.all((await manager.list(projectId)).map(job=>publicRenderJob(root,projectId,job)))});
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
async function handleTimelinePreview(req,res,ctx,segments,url,trace){
  const create=segments.length===4,mediaRequest=segments.length===6&&segments[5]==='media',item=segments.length===5;
  if(!create&&!mediaRequest&&!item)return sendError(res,404,'未知路径。');
  const allow=create?'POST':mediaRequest?'GET, HEAD':'GET, DELETE';
  if(!allow.split(', ').includes(req.method))return methodError(res,allow);
  res.setHeader('Cache-Control','private, no-store');
  const pb=playbackId(url.searchParams);
  if(!pb)return sendError(res,400,'播放诊断编号无效。');
  const known=await knownProjectFor(res,ctx,segments[2]);if(!known)return;
  const {root,projectId}=known,scope=JSON.stringify([ctx.manifest?.id??'',root,projectId]);
  const owner=JSON.stringify([res.playbackOwner??'',pb]),manager=ctx.timelinePreviews;
  const publicJob=j=>({id:j.id,status:j.status,stage:j.stage,duration:j.prepared.duration,warnings:j.prepared.warnings,
    ...(j.error?{error:j.error}:{}),...(j.status==='ready'?{mediaUrl:'/api/projects/'+encodeURIComponent(projectId)+'/timeline-preview/'+j.id+'/media?workspace='+encodeURIComponent(ctx.manifest?.id??'')+'&pb='+pb}:{})});
  const bad=(status,code,message)=>sendJson(res,status,{error:{code,message}});
  try{
    if(create){
      if(!validActionHeaders(req,res))return;
      const input=await readActionJson(req,res,256*1024);if(input===undefined)return;
      if(!jsonObject(input)||Object.keys(input).some(k=>!['mode','baseRevision','sources','doc','mute'].includes(k))||
        !['original','draft'].includes(input.mode)||!jsonObject(input.mute)||Object.keys(input.mute).some(k=>!['voice','bgm','sfx','video'].includes(k))||
        ['voice','bgm','sfx'].some(k=>typeof input.mute[k]!=='boolean')||('video' in input.mute&&input.mute.video!==true)||
        (input.mode==='draft'&&(!Number.isSafeInteger(input.baseRevision)||input.baseRevision<0||!jsonObject(input.doc)))||
        (input.mode==='original'&&input.doc!==undefined))
        return bad(400,'PREVIEW_INVALID','预览参数无效。');
      const job=await manager.start(scope,owner,root,projectId,input,trace);
      if(res.destroyed){manager.cancel(scope,owner,job.id);return;}
      trace?.('timeline-preview',{status:job.status,stage:job.stage});
      return sendJson(res,job.status==='ready'?200:202,publicJob(job));
    }
    const id=segments[4];
    if(!/^[a-f0-9]{64}$/.test(id))return bad(400,'PREVIEW_INVALID','预览编号无效。');
    if(req.method==='DELETE'){
      if(!validActionHeaders(req,res))return;
      const j=manager.cancel(scope,owner,id);
      return j?sendJson(res,200,{id,status:'cancelled'}):bad(404,'PREVIEW_MISSING','预览不存在或已过期。');
    }
    const job=manager.get(scope,owner,id);
    if(!job)return bad(404,'PREVIEW_MISSING','预览不存在或已过期。');
    if(item)return sendJson(res,200,publicJob(job));
    if(job.status!=='ready'||!job.file)return bad(409,'PREVIEW_BUSY','预览尚未生成完成。');
    const range=parseRange(req.headers.range,job.file.size);
    if(range?.invalid){res.setHeader('Content-Range',`bytes */${job.file.size}`);return sendError(res,416,'请求的字节范围超出文件大小。');}
    const length=range?range.end-range.start+1:job.file.size;
    res.writeHead(range?206:200,{'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Length':String(length),
      ...(range?{'Content-Range':`bytes ${range.start}-${range.end}/${job.file.size}`}:{})});
    if(req.method==='HEAD')return res.end();
    job.readers++;
    const stream=createReadStream(job.file.abs,range?{start:range.start,end:range.end}:{});
    stream.once('error',err=>{trace?.('read-error',{code:errorClass(err)});res.destroy();});
    stream.once('close',()=>{job.readers--;});
    if(res.destroyed)stream.destroy();else {res.once('close',()=>stream.destroy());stream.pipe(res);}
  }catch(err){
    if(res.headersSent){res.destroy();return;}
    const error=previewError(err);
    trace?.('timeline-preview-error',{code:error.code});
    const status={PREVIEW_INVALID:422,PREVIEW_LIMIT:422,PREVIEW_CONFLICT:409,PREVIEW_BUSY:429,PREVIEW_UNAVAILABLE:503}[error.code]??500;
    return sendJson(res,status,{error});
  }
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
  const out=await handleShotGeneration({rootReal,projectId,shotId:shot.value,mcp:ctx.mcp,draftStore:ctx.draft,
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
  const manager=await getRenderManager(ctx);
  const available=await ctx.mcp.call('job_revision',{}).then(r=>r.available).catch(()=>false);
  return sendJson(res,200,await readProjectReadiness({rootReal,projectId,snapshot,
    getJob:available?id=>getJob(ctx.mcp,id):null,
    readReviews:()=>readProjectReviews({rootReal,projectId,snapshot}),
    readRenderJobs:async()=>Promise.all((await manager.list(projectId)).map(j=>publicRenderJob(rootReal,projectId,j)))}));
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
  const out=await handleFirstFrame({rootReal,projectId,shotId:shot.value,mcp:ctx.mcp,draftStore:ctx.draft,method:req.method,body,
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
  const out=await run({rootReal,projectId,method:req.method,body,mcp:ctx.mcp,draftStore:ctx.draft,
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
    if(!upload)return sendJson(res,201,await createProject(req,root,ctx.manifest));
    const result=await importAsset(req,root,projectId,url.searchParams.get('name'));
    const id=encodeId(projectId+'/'+result.path);
    if(!(await resolveMediaFile(root,decodeAssetId(id)))?.size)throw new Error('invalid uploaded asset');
    return sendJson(res,201,{...result,id,url:'/media/'+id});
  }catch(err){
    if(err instanceof ProjectRequestError)return sendError(res,err.status,err.message);
    throw err;
  }
}

const SPA_PAGES=new Set(['/','/index.html','/storyboard.html','/tasks.html','/ai.html','/projects','/editor','/tasks','/ai']);
const ASSET_TYPES={'.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.woff':'font/woff','.png':'image/png','.svg':'image/svg+xml','.webp':'image/webp','.jpg':'image/jpeg','.ico':'image/x-icon'};
async function serveStatic(res, webDir, rawPathname, isHead, liveAI, remote, registry, auth, buildLabel,legacyFixtureStatic=false) {
  if(!legacyFixtureStatic){
    let name='index.html',type='text/html; charset=utf-8';
    if(!SPA_PAGES.has(rawPathname)){
      if(!/^\/assets\/[A-Za-z0-9_.-]+$/.test(rawPathname))return sendError(res,404,'未知路径。');
      name=rawPathname.slice(1);type=ASSET_TYPES[extname(name)];
      if(!type)return sendError(res,404,'未知路径。');
    }
    let data;
    try{
      const file=join(webDir,name);
      if(!(await lstat(file)).isFile()||!(await realpath(file)).startsWith((await realpath(webDir))+'/'))throw Error('invalid static file');
      data=await readFile(file);
    }catch{return sendError(res,404,'页面文件缺失，请确认 frontend/dist 已构建。');}
    if(name==='index.html'){
      const flags=[['workbench-build',buildLabel],...(auth?[['workbench-auth','enabled']]:[]),...(registry?[['workspace-registry','v1']]:[]),...(remote?[['light-preview','enabled']]:[])];
      let html=data.toString().replace('</head>',flags.map(([key,value])=>'<meta name="'+key+'" content="'+value+'">').join('')+'</head>');
      if(liveAI)html=html.replace(/<html\b/,'<html data-cloudcli');
      data=Buffer.from(html);
      if(!res.hasHeader('Cache-Control'))res.setHeader('Cache-Control','no-cache');
    }else if(!res.hasHeader('Cache-Control'))res.setHeader('Cache-Control','public, max-age=31536000, immutable');
    res.writeHead(200,{'Content-Type':type,'Content-Length':String(data.length)});
    return res.end(isHead?undefined:data);
  }
  let name = STATIC_FILES.get(rawPathname);
  let base = webDir;
  if(name==='timeline-model.mjs'){base=join(PACKAGE_ROOT,'shared');}
  if (!name) {
    name = STATIC_MODULES.get(rawPathname);
    base = PACKAGE_ROOT;
  }
  if (!name) return sendError(res, 404, '未知路径。');
  let data;
  try { data = await readFile(join(base, name)); }
  catch {
    return sendError(res, 404, '测试页面文件缺失，请确认 legacy-web 测试快照完整。');
  }
  if(name.endsWith('.html')){
    data=Buffer.from(data.toString().replace('<head>','<head><meta name="workbench-build" content="'+buildLabel+'">'));
    if(!res.hasHeader('Cache-Control'))res.setHeader('Cache-Control','no-cache');
  }
  if(auth&&name.endsWith('.html'))data=Buffer.from(data.toString().replace('<head>', '<head><meta name="workbench-auth" content="enabled">'));
  if(registry&&name.endsWith('.html'))data=Buffer.from(data.toString().replace('<head>', '<head><meta name="workspace-registry" content="v1">'));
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

async function prepareRequest(req, res, ctx) {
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
  if(ctx.auth && await ctx.auth.handle(req,res,url)!==false)return;
  const segments = pathname.split('/').filter(part => part.length > 0);
  const isHead = req.method === 'HEAD';


  if(ctx.registry && pathname==='/api/workspaces')return {req,res,ctx,segments,url,pathname,isHead,remote};
  const reportRoute=pathname==='/api/playback-diagnostics';
  const mediaRoute=segments[0]==='media'&&segments.length===2;
  const unifiedRoute=segments[0]==='api'&&segments[1]==='projects'&&segments[3]==='timeline-preview';
  const indexRoute=segments[0]==='api'&&segments.length===4&&segments[1]==='projects'&&segments[3]==='assets';
  const pb=(reportRoute||mediaRoute||indexRoute||unifiedRoute)&&url.searchParams.has('pb')?playbackId(url.searchParams):null;
  const unifiedTrace=unifiedRoute&&(req.method==='POST'||segments.length===6&&segments[5]==='media');
  const track=!!pb&&(mediaRoute||indexRoute||unifiedTrace)&&(req.method==='GET'||((mediaRoute||unifiedTrace)&&isHead)||(unifiedTrace&&req.method==='POST'));
  // Preserve unrelated application diagnostics, but never log reversible media paths or pb.
  res.playbackRoute=reportRoute||mediaRoute||unifiedRoute||track;
  const scopeStart=track?performance.now():0;
  let available=true;
  if(ctx.registry&&['api','media'].includes(segments[0])){
    const selected=url.searchParams.getAll('workspace');
    if(selected.length!==1)return sendError(res,400,'请选择一个工作区。');
    const entry=await ctx.registry.get(selected[0],{allowOffline:reportRoute||track});
    ctx=ctx.scope(entry);res.workspaceId=entry.manifest.id;available=entry.available;
    // Keep pre-existing strict route-specific query allowlists (filename, revision, etc).
    url.searchParams.delete('workspace');
  }

  ctx=ctx.fixture??ctx;
  let trace=null;
  if(track){
    const mode=url.searchParams.get('preview');
    trace=ctx.playback.trace(req,res,{workspace:ctx.manifest?.id??'',owner:res.playbackOwner??'',pb,
      clientAssetTag:url.searchParams.get('pa'),asset:mediaRoute?segments[1]:unifiedRoute?segments[4]:null,
      resource:unifiedRoute?'timeline-preview':indexRoute?'asset-index':mode===null?'original':['thumb','proxy'].includes(mode)?mode:'unknown',start:scopeStart});
    res.playbackTrace=trace;
    trace('workspace-resolved',{available});
    if(!available)return sendError(res,503,'工作区未连接，请检查挂载和配置。');
  }
  return {req,res,ctx,segments,url,trace,pathname,isHead,remote,pb};
}

async function workspaceRoute(req,res,ctx,segments,url,trace) {

    res.setHeader('Cache-Control','no-store');
    if(req.method==='GET')return sendJson(res,200,await ctx.registry.list(ctx.writeEnabled));
    if(req.method!=='POST')return methodError(res,'GET, POST');
    if(!validActionHeaders(req,res))return;
    if(!ctx.writeEnabled)return sendError(res,403,'工作台处于只读模式。');
    const data=await readActionJson(req,res);if(data===undefined)return;
    return sendJson(res,201,{workspace:await ctx.registry.create(data)});
}

async function diagnosticsRoute(req,res,ctx,segments,url,trace,pb=playbackId(url.searchParams)) {

    res.setHeader('Cache-Control','private, no-store');
    if(req.method!=='GET')return methodError(res,'GET');
    if(!pb)return sendError(res,400,'播放诊断编号无效。');
    return sendJson(res,200,ctx.playback.read(ctx.manifest?.id??'',res.playbackOwner??'',pb));
}

async function taskActionRoute(req,res,ctx,segments,url,trace) {

      if (req.method !== 'POST') return methodError(res, 'POST');
      if (!validActionHeaders(req, res)) return;
      const id = decodeSegment(segments[2]);
      if (!id.ok || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id.value)) return sendError(res, 400, '任务编号无效。');
      const body = await readActionJson(req, res);
      if (body === undefined) return;
      const names = ['studio_reconcile', 'flow_reconcile', 'job_retry_download', 'flow_download', 'resume','resubmit','collect_retry'];
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['action','confirmed','fingerprint'].includes(k)) ||
          !names.includes(body.action) || body.confirmed !== true ||
          (body.fingerprint !== undefined && (body.action !== 'studio_reconcile' || typeof body.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(body.fingerprint)))) return sendError(res, 400, '操作参数无效。');
      let source=null,job=null;
      if(ctx.manifest){
        const owners=await ctx.owners();
        // Fetch the owner's public row only for lineage verification; no
        // detail, action or path is returned unless the root claim is unique.
        job=await getJob(ctx.mcp,id.value);
        source=ownerSource(owners,job);
        if(!source)return sendError(res,404,'任务不属于此工作区。');
        if(body.action==='resubmit'&&source.type!=='studio')return sendError(res,409,'请回到原制作流程重新确认。');
      }
      if(body.action==='collect_retry'&&!writeAllowed(req,res,ctx))return;
      if(body.action==='collect_retry'&&(!job||source?.type!=='studio'||!job.retryRootId))return sendError(res,409,'此任务不支持直接收录。');
      if (ctx.busy.has(id.value)) return sendError(res, 409, '该任务正在处理，请稍后刷新。');
      ctx.busy.add(id.value);
      try {
        if(body.action==='collect_retry')return sendJson(res,200,await collectStudioRetry(ctx,job,source));
        return sendJson(res, 200, await ctx.mcp.call('job_action',{request_id:id.value,action:body.action,...(body.fingerprint?{fingerprint:body.fingerprint}:{})}));
      } catch (err) {
        if(err instanceof McpOffline)return sendError(res,503,err.message);
        if(body.action==='resubmit'&&err.code==='RETRY_PLAN_CHANGED')return sendError(res,409,'当前生成配置与原任务不同，未重新提交。请回到原制作流程确认参数。');
        if(body.action==='resubmit'&&err.code==='RETRY_NOT_READY')return sendError(res,409,'原任务已变化，或生成服务尚未就绪。请刷新处理条件。');
        if (body.action === 'studio_reconcile' && body.fingerprint && err.code === 'RECONCILE_CHANGED') {
          return sendJson(res, 409, {error:'任务或网页产物已变化，请重新核对。',code:'RECONCILE_CHANGED'});
        }
        console.error('任务操作未完成：', err.name);
        return sendError(res, 409, '任务操作未完成，请刷新状态并检查原任务。');
      } finally { ctx.busy.delete(id.value); }
}

async function draftRoute(req,res,ctx,segments,url,trace) {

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

async function timelineRoute(req,res,ctx,segments,url,trace) {

      const id = decodeSegment(segments[2]);
      if (!id.ok || !ISSUE_RE.test(id.value)) return sendError(res, 404, '项目不存在。');
      const rootReal = await openRoot(ctx.root);
      if (!(await listProjects(rootReal)).some(project => project.id === id.value)) return sendError(res, 404, '项目不存在。');
      return sendJson(res, 200, await readTimeline(rootReal, id.value));
}

async function eventsRoute(req,res,ctx,segments,url,trace) {

      if(ctx.auth && !ctx.auth.trackEvent(req,res))return sendError(res,401,'请重新登录。');
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': ctx.auth ? 'no-store, no-transform' : 'no-cache, no-transform', Connection: 'keep-alive' });
      ctx.eventStreams.add(res);
      res.write(': connected\n\n');
      let version,lastRevision,lastCheck=0,reading=false;
      const tick=async()=>{
        if(reading||res.destroyed||res.writableEnded)return;
        reading=true;
        try{
          let next;
          try{
            const revision=(await ctx.mcp.call('job_revision',{})).revision;
            if(!ctx.manifest)next=revision;
            else if(version!=null&&revision===lastRevision&&performance.now()-lastCheck<15_000)next=version;
            else {
              // A change in another workspace must not invalidate this view.
              const {tasks}=await scopedList(ctx.mcp,await ctx.owners(),{limit:Number.MAX_SAFE_INTEGER});
              lastRevision=revision;lastCheck=performance.now();
              next=createHash('sha256').update(JSON.stringify(tasks)).digest('hex');
            }
          }catch{next=null;}
          if(!res.destroyed&&!res.writableEnded)res.write(next===version?': keepalive\n\n':'data: invalidate\n\n');
          version=next;
        }finally{reading=false;}
      };
      void tick();
      const timer=setInterval(tick,2000);
      res.on('close',()=>{clearInterval(timer);ctx.eventStreams.delete(res);});
      return;
}

async function projectsRoute(req,res,ctx,segments,url,trace) {

      const rootReal = await openRoot(ctx.root);
      return sendJson(res, 200, {
        projects: await Promise.all((await listProjects(rootReal)).map(async ({ id }) => ({ id, name: id,...(ctx.manifest?{exportPreset:await projectPreset(rootReal,id)}:{}) }))), writable:ctx.draft.writeEnabled,
      });
}

async function assetsRoute(req,res,ctx,segments,url,trace) {

      const id = decodeSegment(segments[2]);
      if (!id.ok) return sendError(res, 400, '请求路径编码无效。');
      if (!ISSUE_RE.test(id.value)) return sendError(res, 404, '项目不存在。');
      const rootReal = await openRoot(ctx.root);
      const projects = await listProjects(rootReal);
      if (!projects.some(project => project.id === id.value)) return sendError(res, 404, '项目不存在。');
      const assets = await scanAssets(rootReal, id.value);
      trace?.('index-scanned',{assetCount:assets.length});
      const links=await mediaLinks(ctx,rootReal,[{id:id.value,assets}],undefined,trace);
      trace?.('index-links-resolved',{linkedAssets:links.size});
      for (const asset of assets) {
        const matches = links.get(asset.id) ?? [];
        asset.taskIds = [...new Set(matches.map(match => match.id))];
        if (matches.length) asset.taskLinks = matches.map(({id, role}) => ({id, role}));
      }
      await attachVerifiedAssetGenerations(ctx, rootReal, id.value, assets, links);
      if (ctx.previews?.warm) {
        const candidates = assets.filter(a => a.kind === 'image' || a.kind === 'video').slice(0, 40);
        Promise.all(candidates.map(async a => {
          const decoded = decodeAssetId(a.id);
          const file = await resolveMediaFile(rootReal, decoded).catch(() => null);
          return file ? {file, mime: decoded.mime, mode: 'thumb'} : null;
        })).then(items => ctx.previews.warm(items.filter(Boolean))).catch(() => {});
      }
      return sendJson(res, 200, { assets });
}

async function tasksRoute(req,res,ctx,segments,url,trace) {

      const {searchParams:q}=url,args={};
      for(const k of ['q','state','class']){
        const value=q.get(k)?.trim();if(value&&value.length>(k==='q'?80:40))return sendError(res,400,'筛选条件过长。');
        if(value)args[k]=value;
      }
      for(const k of ['offset','limit']){const n=Number(q.get(k));if(Number.isSafeInteger(n)&&n>0)args[k]=k==='limit'?Math.min(n,2000):n;}
      const r=ctx.manifest?await scopedList(ctx.mcp,await ctx.owners(),args):await ctx.mcp.call('job_list',args);
      return sendJson(res,200,{...r,tasks:r.tasks.map(taskListItem)});
}

async function taskDetailRoute(req,res,ctx,segments,url,trace) {

      const id=decodeSegment(segments[2]);
      if(!id.ok||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id.value))return sendError(res,400,'任务编号无效。');
      const owners=ctx.manifest?await ctx.owners():null;

      const {job,meta}=await ctx.mcp.call('job_detail',{request_id:id.value});
      if(!job||job.id!==id.value)return sendError(res,404,'任务编号不存在。');
      const source=owners?ownerSource(owners,job):null;
      if(owners&&!source)return sendError(res,404,'任务不属于此工作区。');
      let task=publicTask(job);
      if(owners){
        const related=[task.replacementId,task.previousRequestId,task.retryRootId,
          ...(task.blockingRequestIds??[]),...blockerTextIds(task.error),...task.slots.flatMap(s=>blockerTextIds(s.reason))].filter(Boolean);
        // Related task visibility must use the same lineage-aware projection as
        // the list; a raw journal lookup misses retries and conflicting claims.
        const visible=related.length?new Set((await scopedList(ctx.mcp,owners,{limit:Number.MAX_SAFE_INTEGER})).tasks.map(t=>t.id)):new Set([task.id]);
        task=sanitizeTaskReferences(task,visible);
        if(job.replacementId&&!task.replacementId)task.unavailable='后续任务不在当前工作区的可见范围内。';
        if(task.blockingRequestIds){
          const n=task.blockingRequestIds.length;
          task.blockingRequestIds=task.blockingRequestIds.filter(other=>visible.has(other));
          if(task.blockingRequestIds.length<n)task.externalBlockers=true;
        }
        task.slots=task.slots.map(s=>({...s,reason:redactBlockerText(visible,s.reason)}));
      }
      if(source){
        task.sourceLink=sourceLink(source);
        if(source.type!=='studio'&&task.actions.includes('resubmit')){
          task.actions=task.actions.filter(a=>a!=='resubmit');
          task.unavailable='请在原制作流程确认参数后重新提交。';
        }
      }
      if(ctx.busy.has(id.value))task.actions=[];
      task.media=await taskMedia(ctx,job);
      if(source?.type==='studio'&&job.retryRootId&&collectFormat(job)&&!task.media.some(m=>m.role==='result')){
        if(ctx.writeEnabled&&!ctx.busy.has(id.value))task.actions.push('collect_retry');
        else task.unavailable='工程当前只读，启用写入后可收录产物。';
      }
      return sendJson(res,200,{task,meta:owners?publicMeta(meta):meta});
}

async function slotsRoute(req,res,ctx,segments,url,trace) {

      const [{tabs,legacy},{meta}]=await Promise.all([ctx.mcp.call('browser_tabs',{}),ctx.mcp.call('job_revision',{})]);
      const owners=ctx.manifest?await ctx.owners():null;
      const visible=t=>!owners||ownerSource(owners,{id:t.request_id,retryRootId:t.retryRootId});
      const ids=owners&&tabs.some(t=>visible(t)&&blockerTextIds(t.reason).length)?new Set((await scopedList(ctx.mcp,owners,{limit:Number.MAX_SAFE_INTEGER})).tasks.map(t=>t.id)):new Set();
      const slots=tabs.filter(visible).map(({request_id,state,reason,...v})=>({...v,reason:owners?redactBlockerText(ids,reason):reason,jobId:request_id,jobState:state??null}));
      return sendJson(res,200,{slots,legacy:legacy.filter(visible),meta:owners?publicMeta(meta):meta});
}

async function mediaRoute(req,res,ctx,segments,url,trace,isHead=req.method==='HEAD') {

    if (req.method !== 'GET' && !isHead) return methodError(res, 'GET, HEAD');
    const rootReal = await openRoot(ctx.root);
    return serveMedia(req, res, rootReal, segments[1], url.searchParams.get('preview'),
      ctx.previews, url.searchParams.get('sha256'),trace);
}

const getOnly = fn => (req,res,...args) => req.method==='GET'?fn(req,res,...args):methodError(res,'GET');
const unknownRoute=(req,res,ctx,segments)=>{
  if(segments[0]==='api'&&req.method!=='GET')return methodError(res,'GET');
  return sendError(res,404,'未知路径。');
};
const aiRoute=(req,res,ctx,segments)=>{
  if(!ctx.aiDemo&&!ctx.liveAI)return unknownRoute(req,res,ctx,segments);
  res.setHeader('Cache-Control','no-store');
  return (ctx.aiDemo??ctx.liveAI)(req,res);
};
const pageRoute=(req,res,ctx,segments,url,trace)=>{
  if(!['GET','HEAD'].includes(req.method))return methodError(res,'GET, HEAD');
  return serveStatic(res,ctx.webDir,url.pathname,req.method==='HEAD',ctx.liveAI||ctx.cloudCLI,
    req.socket.deviceAllowed!==undefined,ctx.registry,ctx.auth,ctx.playback.buildLabel,ctx.legacyFixtureStatic);
};

// Each public endpoint is registered explicitly. The raw HTTP reply is intentional:
// existing streaming, JSON size limits, range responses and SSE retain their contracts.
function createRouter(onRequest,legacyFixtureStatic) {
  const app=Fastify({logger:false,exposeHeadRoutes:false,routerOptions:{ignoreTrailingSlash:true,ignoreDuplicateSlashes:true,maxParamLength:4096}});
  const route=(path,handler)=>app.all(path,{onRequest:async(request,reply)=>{
    reply.hijack();await onRequest(request.raw,reply.raw,handler);
  }},()=>{});
  route('/api/workspaces',(req,res,ctx,...args)=>ctx.registry?workspaceRoute(req,res,ctx,...args):unknownRoute(req,res,ctx,...args));
  route('/api/playback-diagnostics',diagnosticsRoute);
  route('/api/tasks',getOnly(tasksRoute));
  route('/api/tasks/:id',getOnly(taskDetailRoute));
  route('/api/tasks/:id/actions',taskActionRoute);
  route('/api/slots',getOnly(slotsRoute));
  route('/api/events',getOnly(eventsRoute));
  route('/api/projects',(req,res,...args)=>req.method==='POST'?handleProjectWrite(req,res,...args):req.method==='GET'?projectsRoute(req,res,...args):methodError(res,'GET, POST'));
  route('/api/projects/:id/assets',getOnly(assetsRoute));
  route('/api/projects/:id/assets/import',handleProjectWrite);
  route('/api/projects/:id/storyboard-draft',draftRoute);
  route('/api/projects/:id/timeline',getOnly(timelineRoute));
  for(const suffix of ['', '/:previewId','/:previewId/media'])route('/api/projects/:id/timeline-preview'+suffix,handleTimelinePreview);
  route('/api/projects/:id/reviews',handleReviewsRoute);
  route('/api/projects/:id/readiness',handleReadiness);
  route('/api/projects/:id/narrations',handleNarrations);
  route('/api/projects/:id/export',(req,res,ctx,segments)=>handleExport(req,res,ctx,segments[2]));
  for(const suffix of ['', '/preflight','/:renderId','/:renderId/cancel'])route('/api/projects/:id/renders'+suffix,handleRenders);
  route('/api/projects/:id/shots/:shotId/first-frame',handleFirstFrameRoute);
  route('/api/projects/:id/shots/:shotId/generation',handleGeneration);
  for(const path of ['/capabilities','/suggestions','/suggestions/:id','/suggestions/:id/abort','/suggestions/:id/reject','/suggestions/:id/events','/demo-shot','/demo-scenario','/shot'])
    route('/api/ai'+path,aiRoute);
  route('/media/:id',mediaRoute);
  for(const path of ['/auth/login','/auth/logout'])route(path,unknownRoute);
  for(const path of SPA_PAGES)route(path,pageRoute);
  if(legacyFixtureStatic){
    for(const path of [...STATIC_FILES.keys(),...STATIC_MODULES.keys()])if(!SPA_PAGES.has(path))route(path,pageRoute);
  }else route('/assets/:file',pageRoute);
  app.all('/*',{onRequest:async(request,reply)=>{
    reply.hijack();await onRequest(request.raw,reply.raw,unknownRoute);
  }},()=>{});
  return app;
}

export function createWorkbench(options = {}) {
  const workspacesRoot = resolve((options.workspacesRoot ?? process.env.STUDIO_WORKBENCH_WORKSPACES_ROOT) || join(REPO_ROOT, 'workspaces'));
  const root = options.singleRootFixture && options.projectsRoot ? resolve(options.projectsRoot) : workspacesRoot;
  const webDir = resolve(options.staticDir ?? join(PACKAGE_ROOT, 'frontend/dist'));
  const legacyFixtureStatic=options.legacyFixtureStatic===true;
  const host = options.host ?? '127.0.0.1';
  // 端口由进程环境（PM2 通过 env 提供 STUDIO_WORKBENCH_PORT）决定，非法值回退 6888。
  const envPort = Number(process.env.STUDIO_WORKBENCH_PORT);
  const port = options.port ?? (Number.isInteger(envPort) && envPort >= 0 && process.env.STUDIO_WORKBENCH_PORT?.trim() && envPort <= 65535 ? envPort : 6888);
  // 分镜草稿写入默认关闭（4A2 方案）：仅 STUDIO_WORKBENCH_WRITE=1 启用，不接受选项覆盖。
  const writeEnabled = process.env.STUDIO_WORKBENCH_WRITE === '1';
  const onRequest = (req, res, handler) => {
    const accepted=prepareRequest(req,res,ctx).then(prepared=>prepared&&handler(req,res,prepared.ctx,prepared.segments,prepared.url,prepared.trace)).catch(err => {
      const code=err instanceof DriveOfflineError?'DRIVE_OFFLINE':err instanceof McpOffline?'MCP_OFFLINE':
        err instanceof WorkspaceError?'WORKSPACE_ERROR':errorClass(err);
      res.playbackTrace?.('handler-error',{code});
      // 根链接悬空之外的盘故障（扫描/读取途中 EIO、EBUSY）同样按断盘处理。
      // 任务库缺失或被占用按 503 说明原因，不掩盖。
      if(err instanceof WorkspaceError)return sendError(res,err.status,err.message);
      if (err instanceof DriveOfflineError || err instanceof McpOffline || err.code === 'EIO' || err.code === 'EBUSY') {
        return sendError(res, 503, err.message);
      }
      if(res.playbackRoute)console.error('播放请求处理失败：',req.method,code);
      else console.error('工作台请求处理失败：', req.method, req.url, err);
      if (!res.headersSent) sendError(res, 500, '服务器内部错误。');
      else res.destroy();
    });
    // Track handlers separately from socket activity: a disconnected client does not cancel a write.
    ctx.requests.add(accepted);
    accepted.then(()=>ctx.requests.delete(accepted),()=>ctx.requests.delete(accepted));
    return accepted;
  };
  const app=createRouter(onRequest,legacyFixtureStatic);
  const server=app.server;
  const lan=options.lanAddress?createRouter(onRequest,legacyFixtureStatic):null;
  const ctx = {root,webDir,legacyFixtureStatic,writeEnabled,cloudCLI:options.cloudCLI,mcp:options.mcp??createMcpClient(),
    auth:createWorkbenchAuth(process.env.STUDIO_WORKBENCH_USERS),playback:createPlaybackTraces(),timelinePreviews:createTimelinePreviews({renderTimeoutMs:options.timelinePreviewTimeoutMs}),requests:new Set(),eventStreams:new Set(),closing:false,lanAddress:options.lanAddress};
  const contexts=new Map();
  function scoped(entry){
    const {root,manifest}=entry;
    const key=JSON.stringify([manifest?.id,root]);
    if(contexts.has(key)){const c=contexts.get(key);c.manifest=manifest;return c;}
    const previewCacheDir = options.previewCacheDir !== undefined
      ? options.previewCacheDir
      : (process.env.STUDIO_WORKBENCH_PREVIEW_CACHE || join(homedir(), '.cache', 'studio-relay', 'previews'));
    const c=Object.assign(Object.create(ctx),{root,manifest,aiDemo:options.aiDemo,digests:new Map(),busy:new Set(),
      draft:createDraftStore({projectsRoot:root,writeEnabled}),renderTimeline:options.renderTimeline,exports:new Map(),
      renderJobs:options.renderJobs,previews:createPreviewCache({cacheDir:previewCacheDir})});
    contexts.set(key,c);
    c.owners=async()=>{
      const rootReal=await openRoot(root);const mine=await projectOwners(rootReal,await listProjects(rootReal));
      if(mine.size){
        // Historical standalone ledgers may have been copied to another workspace.
        // Shared ids have no unique owner; neither side may display or recover them.
        for(const w of await ctx.registry.available()){
          if(w.manifest.id===c.manifest.id)continue;
          const other=w.root;
          for(const id of (await projectOwners(other,await listProjects(other))).keys()){mine.delete(id);mine.excluded.add(id);}
        }
      }
      return mine;
    };
    if (options.cloudCLI && !c.aiDemo) {
      c.liveAI = liveSuggestions({
        workspaceId:manifest?.id, projectPath: REPO_ROOT, sendJson, connect: options.cloudCLI.connect,
        async loadDraft(projectId) {
          if (!projectId || !ISSUE_RE.test(projectId)) return null;
          const rootReal = await openRoot(root);
          const knownProject = (await listProjects(rootReal)).some(project => project.id === projectId);
          const out = await handleStoryboardDraft({method:'GET'}, c.draft, rootReal, {projectId, knownProject});
          return out.body;
        },
      });
    }
    return c;
  }
  if(options.singleRootFixture)ctx.fixture=scoped({root});
  else{
    ctx.registry=createWorkspaceRegistry({workspacesRoot});
    ctx.scope=scoped;
  }
  let closing = null;
  return {
    server, root, webDir, host, port, writeEnabled,
    async start() {
      await app.listen({host,port});
      if (options.iosId) {
        try {
          const readStatus = options.tailnetStatus ?? tailnetStatus;
          const pair = {...tailnetPair(await readStatus(), options.iosId), deviceId: options.iosId};
          const number = server.address().port;
          ctx.tailnet = createRouter(onRequest,legacyFixtureStatic);
          ctx.tailnet.server.on('connection', socket => {
            socket.deviceAllowed = allowTailnet(socket, pair, readStatus);
          });
          await ctx.tailnet.listen({host:pair.local,port:number});
          console.log('工作台 Tailscale 入口：http://' + pair.local + ':' + number);
        } catch (err) {
          console.error('Tailscale 入口未启用，请检查设备和本机服务。', err.name);
        }
      }
      if (lan) {
        try {
          ctx.lanPeers = lanPeers(ctx.lanAddress);
          await lan.listen({host:ctx.lanAddress,port:server.address().port});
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
        ctx.auth?.close();ctx.playback.close();
        for (const stream of ctx.eventStreams) stream.end();
        // Mark closing before stopping admission, then wait all handlers (including disconnected clients)
        // so no render start/import/generation can race manager shutdown or release draft ownership.
        await Promise.allSettled(ctx.requests);
        await ctx.timelinePreviews.close();
        for(const c of contexts.values()){await c.renderJobs?.close();await c.previews.close();}
        await ctx.mcp.close?.();
        for(const c of contexts.values())await c.draft.whenDrained().catch(err => console.error('等待在途草稿写入结束失败：', err.name));
        // 客户端断线不能当作本地 FFmpeg 已停止，释放锁前仍等已接受的导出。
        for(const c of contexts.values())await Promise.allSettled(c.exports.values());
        if(ctx.tailnet)await ctx.tailnet.close();
        if(lan)await lan.close();
        await app.close();
        for(const c of contexts.values())await Promise.resolve(c.draft.releaseAll())
          .catch(err => console.error('释放草稿写锁失败：', err.name));
      })();
      return closing;
    },
  };
}

export async function main() {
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

const entry=process.argv[1];
if (import.meta.main ?? (entry && existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href)) main();
