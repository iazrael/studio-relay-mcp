import { randomUUID } from 'node:crypto';

class RequestError extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
  }
}
const fail = (status, reason) => { throw new RequestError(status, reason); };
const token = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value);
const fields = ['requestId', 'projectId', 'shotId', 'baseVersion', 'intent', 'provider', 'model', 'effort', 'confirmed'];
const quotaStates = ['available', 'exhausted', 'limited', 'unknown', 'conflict'];
const summary = ({ id, state }) => ({ id, state });

async function readBody(req, create) {
  if (req.headers.origin !== 'http://' + req.headers.host) fail(403, 'origin');
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) fail(415, 'json');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) fail(413, 'size');
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    fail(400, 'invalid_json');
  }
  const keys = create ? fields : [];
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== keys.length || keys.some(k => !Object.hasOwn(body, k))) fail(400, 'fields');
  if (create && (body.confirmed !== true || fields.some(k => !['intent', 'confirmed'].includes(k) && !token(body[k])) ||
      typeof body.intent !== 'string' || !body.intent.trim() || body.intent.length > 1000 ||
      /[\x00-\x08\x0b-\x1f]/.test(body.intent))) fail(400, 'invalid_request');
  return body;
}

// 由本机工作台在 Host/Origin 检查后挂接。无默认身份、数据源或客户端。
export function createWorkbenchAI({ upstream, context, readShot, identify, allowZcodeBypass = false, now = Date.now, timeoutMs = 5000 } = {}) {
  const requestPrefix = randomUUID() + '.';
  const requests = new Map();
  const jobs = new Map();
  let paused;

  async function call(method, ...args) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    });
    try {
      return await Promise.race([upstream[method](...args), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  function move(job, state, reason = null) {
    if (job.state === state && job.reason === reason) return;
    job.state = state;
    job.reason = reason;
    if (state !== 'ready') delete job.suggestions;
    job.events.push({ seq: job.events.length + 1, at: now(), state, reason });
  }

  function pause(reason) {
    if (paused !== 'exhausted') paused = reason;
    for (const job of jobs.values()) {
      if (['running', 'paused_quota'].includes(job.state)) move(job, 'paused_quota', paused);
    }
  }

  function capabilities() {
    const policy = upstream?.capabilities();
    const quota = quotaStates.includes(policy?.quotaState) ? policy.quotaState : 'unknown';
    if (policy && quota !== 'available') pause(quota);
    const safe = context && readShot && identify && policy?.authenticated === true &&
      (policy.isolated === true || (allowZcodeBypass && policy.permissionMode === 'bypassPermissions')) && policy.exactModel === true && policy.exactEffort === true;
    const combinations = safe && Array.isArray(policy.combinations)
      ? policy.combinations.filter(c => c && (policy.isolated || (c.provider === 'zcode' && c.model === 'GLM-5.3-Flash' && c.effort === 'max')) && token(c.provider) && token(c.model) && token(c.effort))
        .map(({ provider, model, effort }) => ({ provider, model, effort })) : [];
    const reason = !combinations.length ? 'unavailable' : paused ? 'paused_quota' : null;
    return { enabled: !reason, reason, combinations, quotaState: paused ?? quota, requestPrefix };
  }

  async function snapshot(job) {
    const { projectId, shotId, baseVersion } = job.input;
    const shot = await readShot(projectId, shotId);
    const snap = shot && shot.projectId === projectId && shot.shotId === shotId ? context.snapshotOf(shot) : null;
    job.currentVersion = snap?.baseVersion ?? null;
    return shot?.locked === false && job.currentVersion === baseVersion ? snap : null;
  }

  function upstreamError(job, error) {
    if (error?.status === 429 || error?.quotaState) {
      pause(['limited', 'exhausted', 'conflict'].includes(error.quotaState) ? error.quotaState :
        error.status === 429 ? 'limited' : 'unknown');
    }
    if (job.state === 'running') move(job, 'needs_review', 'upstream_uncertain');
  }

  function checkModel({ provider, model, effort }) {
    const caps = capabilities();
    if (!caps.enabled) fail(503, caps.reason);
    if (!caps.combinations.some(c => c.provider === provider && c.model === model && c.effort === effort)) {
      fail(400, 'unsupported_combination');
    }
  }

  async function start(owner, input) {
    checkModel(input);
    const job = { owner, input, id: randomUUID(), events: [], cursor: 0 };
    move(job, 'pending');
    const snap = await snapshot(job);
    if (!snap) fail(409, 'stale');
    const { provider, model, effort, intent } = input;
    try {
      job.message = context.buildContext(snap, { requestId: randomUUID(), shotId: randomUUID(), intent });
    } catch {
      fail(400, 'invalid_context');
    }
    checkModel(input);
    job.unresolved = true;
    jobs.set(job.id, job);
    move(job, 'running');
    try {
      job.ref = await call('submit', { provider, model, effort, wait: false, message: structuredClone(job.message) });
      if (!job.ref?.sessionId || !job.ref.runId) move(job, 'needs_review', 'missing_mapping');
    } catch (error) {
      upstreamError(job, error);
    }
    return job;
  }

  async function submit(owner, input) {
    if (!input.requestId.startsWith(requestPrefix) || input.requestId === requestPrefix) fail(409, 'unknown_request');
    const key = JSON.stringify([owner, input.requestId]);
    const signature = JSON.stringify(fields.map(k => input[k]));
    const existing = requests.get(key);
    if (existing) {
      if (existing.signature !== signature) fail(409, 'conflict');
      const job = await existing.promise;
      await recheck(job);
      if (job.state === 'stale') fail(409, 'stale');
      return summary(job);
    }
    // 在第一次 await 前占号。只释放尚未派发的失败请求。
    const promise = start(owner, input);
    requests.set(key, { signature, promise });
    try {
      return summary(await promise);
    } catch (error) {
      requests.delete(key);
      throw error;
    }
  }

  async function recheck(job) {
    if (!['ready', 'running'].includes(job.state)) return;
    if (!await snapshot(job) && ['ready', 'running'].includes(job.state)) move(job, 'stale', 'shot_changed');
  }

  async function stop(job, approval = false) {
    if (job.stopping) return job.stopping;
    if (!['running', 'paused_quota'].includes(job.state)) return;
    move(job, approval ? 'waiting_approval' : 'needs_review', approval ? 'tools_blocked' : 'stopping');
    job.stopping = (async () => {
      try {
        if (job.ref?.sessionId) {
          try {
            await call('abort', job.ref);
          } catch (error) {
            // 中止冲突或超时后仍查原轮，不重复请求中止。
            upstreamError(job, error);
          }
          const status = await call('status', job.ref);
          if (status.runId === job.ref.runId && status.stopConfirmed === true && status.state === 'cancelled') {
            job.unresolved = false;
            move(job, 'cancelled');
            return;
          }
        }
      } catch (error) {
        upstreamError(job, error);
      }
      move(job, 'needs_review', 'stop_unconfirmed');
    })();
    return job.stopping;
  }

  async function replay(job) {
    let page;
    try {
      page = await call('events', job.ref, job.cursor);
    } catch (error) {
      if (error.status !== 404) throw error;
      job.cursor = 0;
      return true;
    }
    const gap = page.stale || (job.epoch !== undefined && job.epoch !== page.streamEpoch);
    job.epoch = page.streamEpoch;
    job.cursor = gap ? 0 : Math.max(job.cursor, page.lastSeq);
    const signals = page.events.map(event => event.quotaState).filter(Boolean);
    if (signals.includes('exhausted')) pause('exhausted');
    else if (new Set(signals).size > 1) pause('conflict');
    else if (signals.length && signals[0] !== 'available') {
      pause(quotaStates.includes(signals[0]) ? signals[0] : 'unknown');
    }
    if (page.events.some(event => event.state === 'waiting_approval')) await stop(job, true);
    return gap;
  }

  // 回放只提供线索。游标失效时也须核实原会话和原轮完整回复。
  async function poll(job, manual = false) {
    const expected = manual ? 'paused_quota' : 'running';
    if (job.state !== expected || !job.ref?.runId) return;
    try {
      const gap = !manual && await replay(job);
      if (job.state !== expected) return;
      const status = await call('status', job.ref);
      if (job.state !== expected) return;
      if (status.runId !== job.ref.runId) return move(job, 'needs_review', 'wrong_run');
      if (status.state === 'waiting_approval') return stop(job, true);
      if (['running', 'background'].includes(status.state) && !gap) return;
      const result = await call('result', job.ref);
      if (job.state !== expected) return;
      if (status.state !== 'idle' || result?.runId !== job.ref.runId || result.success !== true ||
          result.complete !== true || typeof result.reply !== 'string') {
        if (!manual) move(job, 'needs_review', 'unverified_result');
        return;
      }
      job.unresolved = false;
      const snap = await snapshot(job);
      if (job.state !== expected) return;
      if (!snap) return move(job, 'stale', 'shot_changed');
      try {
        job.suggestions = context.validateSuggestions(result.reply, job.message);
        move(job, 'ready');
      } catch {
        move(job, 'failed', 'invalid_suggestions');
      }
    } catch (error) {
      upstreamError(job, error);
    }
  }

  async function refresh(job) {
    if (job.state === 'running') {
      capabilities();
      job.polling ??= poll(job).finally(() => { job.polling = null; });
      await job.polling;
    }
    await recheck(job);
  }

  // 仅供模拟装置人工复核。没有 HTTP 恢复、续跑或补发入口。
  async function reviewQuota({ confirmed } = {}) {
    if (!paused || confirmed !== true || upstream.capabilities().quotaState !== 'available' ||
        !capabilities().combinations.length) return false;
    for (const job of jobs.values()) {
      if (job.state === 'paused_quota') await poll(job, true);
      // 本地拒绝或过期并不能证明上游停止。只查原轮，绝不恢复已隐藏的建议。
      if (job.unresolved && ['rejected', 'stale'].includes(job.state)) {
        if (!job.ref?.runId) return false;
        try {
          const status = await call('status', job.ref);
          if (status.runId !== job.ref.runId) return false;
          if (status.state === 'idle') {
            const result = await call('result', job.ref);
            if (result?.runId !== job.ref.runId || result.complete !== true || result.success !== true) return false;
          } else if (status.state !== 'cancelled' || status.stopConfirmed !== true) return false;
          job.unresolved = false;
        } catch (error) {
          upstreamError(job, error);
          return false;
        }
      }
    }
    if ([...jobs.values()].some(j => j.unresolved || ['paused_quota', 'needs_review', 'waiting_approval'].includes(j.state)) ||
        upstream.capabilities().quotaState !== 'available') return false;
    paused = undefined;
    return true;
  }

  async function route(req) {
    const url = new URL(req.url, 'http://localhost');
    const match = /^\/api\/ai\/(capabilities|suggestions)(?:\/([\w-]+)(?:\/(abort|reject|events))?)?$/.exec(url.pathname);
    if (!match || (match[1] === 'capabilities' && match[2])) fail(404, 'unknown');
    const [, resource, id, action] = match;
    const create = resource === 'suggestions' && !id;
    const post = create || action === 'abort' || action === 'reject';
    if (req.method !== (post ? 'POST' : 'GET')) fail(405, 'method');
    if (!identify && resource === 'capabilities') return [200, capabilities()];
    const owner = await identify?.(req);
    if (typeof owner !== 'string' || !owner) fail(403, 'unauthorized');
    const job = id && jobs.get(id);
    if (id && job?.owner !== owner) fail(404, 'unknown');
    const params = url.searchParams;
    if (params.size && (action !== 'events' || params.size !== 1 || !params.has('after'))) fail(400, 'query');
    if (resource === 'capabilities') return [200, capabilities()];
    const body = post && await readBody(req, create);
    if (create) return [202, await submit(owner, body)];
    if (action === 'abort') await stop(job);
    if (action === 'reject' && ['ready', 'running', 'paused_quota'].includes(job.state)) move(job, 'rejected');
    if (post) return [200, summary(job)];
    const after = params.get('after') ?? '0';
    if (!/^\d+$/.test(after) || !Number.isSafeInteger(+after)) fail(400, 'cursor');
    await refresh(job);
    if (action === 'events') {
      const nextAfter = job.events.length;
      const reset = +after > nextAfter;
      return [200, { events: job.events.slice(reset ? 0 : +after), nextAfter, reset }];
    }
    return [200, { ...summary(job), reason: job.reason, baseVersion: job.input.baseVersion,
      currentVersion: job.currentVersion, suggestions: job.state === 'ready' ? job.suggestions : undefined }];
  }

  async function handle(req, res) {
    let response;
    try {
      response = await route(req);
    } catch (error) {
      response = error instanceof RequestError ? [error.status, { error: error.message }] : [503, { error: 'unavailable' }];
    }
    res.writeHead(response[0], { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(response[1]));
  }

  return { handle, reviewQuota };
}
