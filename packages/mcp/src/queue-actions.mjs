// HTTP can only invoke these operations on the already-owned MCP queue.
const kinds = new Set(['discuss', 'draw', 'tts', 'lyria', 'flow_video', 'flow_image', 'flow_trim']);
const parse = value => { try { return JSON.parse(value ?? '{}'); } catch { return null; } };
const exactFlow = (kind, proof) => kind === 'flow_video' ? Boolean(proof?.clip_id)
  : kind === 'flow_image' ? proof?.kind === kind && Boolean(proof.image_id)
  : kind === 'flow_trim' && proof?.kind === kind && Boolean(proof.scene_id && proof.revision);

export function availableActions(job, queue) {
  if (!job || !kinds.has(job.kind) || queue?.closing || queue?.browserClosing) return [];
  const result = parse(job.result);
  if (!result || typeof result !== 'object' || Array.isArray(result)) return [];
  const proof = result.browserResult;
  const actions = [];
  if (queue?.canRetryBlocked?.(job)) actions.push('resubmit');
  if (job.state === 'held') {
    const args = parse(job.args);
    const plan = parse(job.plan);
    const provider = job.kind.startsWith('flow_') ? 'Flow' : 'AI Studio';
    if (args && !Array.isArray(args) && args.request_id === job.id && plan &&
        !queue?.paused?.has(provider) && !queue?.db.earlierHold(job.kind, plan.sessionKey, job.id)) actions.push('resume');
  }
  if (job.state === 'uncertain' && ['draw', 'tts', 'lyria'].includes(job.kind) && (result.pending || proof) && !queue?.worker && !queue?.db.next()) actions.push('studio_reconcile');
  if (job.kind === 'flow_video' && job.state === 'uncertain' && proof) actions.push('flow_reconcile');
  if (['uncertain', 'download_held'].includes(job.state) && proof &&
      (!job.kind.startsWith('flow_') || job.kind === 'flow_video' || exactFlow(job.kind, proof))) actions.push('job_retry_download');
  if (job.kind.startsWith('flow_') && ['uncertain', 'download_held', 'complete'].includes(job.state) && exactFlow(job.kind, proof)) actions.push('flow_download');
  return actions;
}

export async function performAction(queue, id, action, fingerprint) {
  const job = queue.db.get(id);
  if (!availableActions(job, queue).includes(action)) throw new Error('任务状态已变化或不允许此操作，请刷新后重试。');
  switch (action) {
    case 'studio_reconcile': {
      const result = await queue.reconcileStudio(id, fingerprint);
      return fingerprint ? { message: '已核对原任务并安排补下载。' }
        : { message: '请核对原页面后确认。', fingerprint: result.fingerprint, summary: `原任务 ${id}，结果序号 ${result.result_index}` };
    }
    case 'flow_reconcile': await queue.recoverFlow(id, false); break;
    case 'flow_download': await queue.recoverFlow(id, true); break;
    case 'job_retry_download': await queue.retryDownload(id); break;
    case 'resume': queue.submit(job.kind, JSON.parse(job.args)); break;
    case 'resubmit': {
      const replacement=queue.retryBlocked(id);
      return {message:'已使用原参数排队新任务。',replacementId:replacement.job_id};
    }
  }
  return { message: action === 'resume' ? '已按原编号和原参数恢复任务。' : '已处理原任务，请刷新状态。' };
}
