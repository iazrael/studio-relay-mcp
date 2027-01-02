// Public domain projection; only this service reads its private job store.
import {basename,join} from 'node:path';
import {statSync} from 'node:fs';
import {availableActions} from './queue-actions.mjs';
const TEXT_LIMIT = 600;
const ERROR_LIMIT = 400;
const LIST_ERROR_LIMIT = 160;
const KIND_LABELS = {
  discuss: '对话', draw: '生图', tts: '配音', lyria: '配乐',
  flow_video: '视频生成', flow_image: '图片生成', flow_trim: '片段裁剪',
};
const RECOVERY_LABELS = {
  review: '待核对', download: '下载失败', resubmit: '待人工确认',
  resume: '已挂起', active: '进行中', done: '已完成', history:'已重试',
};


const truncate = (text, limit) => (text.length > limit ? `${text.slice(0, limit)}…（已截断）` : text);
const parseJson = text => {
  try { return JSON.parse(text); } catch { return null; }
};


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
function recoveryOf(kind, state, result, replacementId) {
  if(replacementId)return {class:'history',hint:'已重新提交新任务，保留本次记录。'};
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
        hint: '本次未提交，不会产生新的生成结果。',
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
    ...Object.fromEntries(['replacementId','previousRequestId','retryRootId'].filter(k=>job[k]).map(k=>[k,job[k]])),
    error: job.error ? truncate(job.error, LIST_ERROR_LIMIT) : null,
  };
}

export function listTasks(db, query) {
  const rows = db.prepare('SELECT j.id, j.kind, j.state, j.result, j.error, j.created, outgoing.retry_id AS replacementId, incoming.original_id AS previousRequestId, incoming.root_id AS retryRootId FROM jobs j LEFT JOIN job_retries outgoing ON outgoing.original_id=j.id LEFT JOIN job_retries incoming ON incoming.retry_id=j.id ORDER BY j.created DESC, j.rowid DESC').all()
    .map(row => {
      const recovery = recoveryOf(row.kind, row.state, parseJson(row.result),row.replacementId);
      return { row, recovery };
    });
  const counts = {};
  const classCounts = {};
  for (const { row, recovery } of rows) {
    counts[row.state] = (counts[row.state] ?? 0) + 1;
    classCounts[recovery.class] = (classCounts[recovery.class] ?? 0) + 1;
  }
  let filtered = rows;
  const stateFilter = query.state;
  if (stateFilter) filtered = filtered.filter(({ row }) => row.state === stateFilter);
  const classFilter = query.class;
  if (classFilter) filtered = filtered.filter(({ recovery }) => classFilter==='todo'?['review','download','resubmit','resume'].includes(recovery.class):recovery.class===classFilter);
  // 编号子串搜索在服务端做：截断（total 超过 limit）时前端本地过滤会丢截断外的任务。
  const q = (query.q ?? '').trim().toLowerCase();
  if (q) filtered = filtered.filter(({ row }) => row.id.toLowerCase().includes(q));
  const limitParam = Number(query.limit);
  const limit = Number.isInteger(limitParam) && limitParam > 0 ? Math.min(limitParam, 2000) : 1000;
  // 分页 offset：在当前筛选结果内截取，total 不变；非法值按从头开始。
  const offsetParam = Number(query.offset);
  const offset = Number.isInteger(offsetParam) && offsetParam > 0 ? Math.min(offsetParam, filtered.length) : 0;
  return {
    total: filtered.length,
    counts,
    classCounts,
    truncated: filtered.length > offset + limit,
    tasks: filtered.slice(offset, offset + limit).map(({ row, recovery }) => taskListItem(row, recovery)),
  };
}


export function taskMeta(queue){
  const dbPath=join(queue.studio.root,'relay.sqlite');
  const meta={source:'MCP',readAt:new Date().toISOString(),serviceRunning:!queue.closing,servicePid:process.pid};
  try{meta.dbModified=statSync(dbPath).mtime.toISOString();}catch{}
  try{meta.walBytes=statSync(dbPath+'-wal').size;}catch{meta.walBytes=0;}
  return meta;
}
export function taskDetail(queue,id){
  const raw=queue.db.get(id);
  if(!raw)return null;
  const row={...raw,...queue.db.retryLink(id)};
  const result=parseJson(row.result);
  const recovery=recoveryOf(row.kind,row.state,result,row.replacementId);
  const earlier=['held','blocked'].includes(row.state)&&!row.replacementId&&queue.db.earlierHold(row.kind,parseJson(row.plan)?.sessionKey,row.state==='blocked'?'':id);
  if(earlier)recovery.blockingRequestIds=[...new Set([earlier.id,...(recovery.blockingRequestIds??[])])];
  const provider=row.kind.startsWith('flow_')?'Flow':'AI Studio';
  const actions=availableActions(row,queue);
  let unavailable=null;
  if(!actions.length&&['resubmit','review','download','resume'].includes(recovery.class)){
    if(queue.closing||queue.browserClosing)unavailable='服务正在关闭，请重启后刷新。';
    else if(queue.paused.has(provider)&&['resubmit','resume'].includes(recovery.class))unavailable=provider+' 生成已暂停。请先恢复平台状态并重启 MCP，再刷新。';
    else if(recovery.blockingRequestIds?.length)unavailable='先处理阻塞任务。';
    else if(row.state==='uncertain'&&(result?.pending||result?.browserResult)&&queue.worker)unavailable='等待当前生成任务结束，再刷新核对。';
    else if(row.state==='uncertain')unavailable='没有可自动核对的原网页凭证，无法安全重发。请核实原平台是否已有结果。';
    else unavailable='当前不满足安全操作条件。请查看错误后刷新。';
  }
  const {browserResult,recoveryFile,capacity,pending,path,...publicResult}=result??{};
  const proof=browserResult&&Object.fromEntries(['imageKey','audioKey','clip_id','image_id','kind'].filter(k=>browserResult[k]!==undefined).map(k=>[k,browserResult[k]]));
  const slots=queue.db.tabDiagnostics().tabs.filter(t=>t.request_id===id).map(({request_id,state,...t})=>({...t,jobState:state??null}));
  return {...taskListItem(row,recovery),recoveryHint:recovery.hint??null,
    ...(recovery.blockingRequestIds ? {blockingRequestIds:recovery.blockingRequestIds}:{}),
    args:parseJson(row.args),plan:parseJson(row.plan),timings_ms:result?.timings_ms??null,
    result:row.state==='complete'?{...publicResult,...(typeof path==='string'?{filename:basename(path)}:{}),...(proof?{browserResult:proof}:{})}:null,
    actions,unavailable,slots,error:row.error?truncate(row.error,ERROR_LIMIT):null};
}
