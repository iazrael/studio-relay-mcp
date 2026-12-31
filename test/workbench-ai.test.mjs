import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchAI } from '../tools/workbench-ai.mjs';
import { createMockCloudCLI } from '../tools/workbench-ai-mock.mjs';

const combo = { provider: 'mock', model: 'small', effort: 'high' };
const original = { projectId: 'p1', shotId: 's1', prompt: '牧场', narration: '清晨',
  locked: false, referenceVersions: ['ref'], constraints: ['保留造型'] };
const context = {
  snapshotOf: shot => ({ ...shot, baseVersion: shot.referenceVersions[0] }),
  buildContext: ({ prompt, narration, constraints, baseVersion }, ids) =>
    ({ ...ids, prompt, narration, constraints, baseVersion }),
  validateSuggestions(raw, ctx) {
    const { requestId, shotId, baseVersion, suggestions } = JSON.parse(raw);
    assert.deepEqual([requestId, shotId, baseVersion], [ctx.requestId, ctx.shotId, ctx.baseVersion]);
    assert.equal(suggestions.length, 3);
    return suggestions.map(after => ({ id: after, reason: '构图', generationCount: 1,
      diff: [{ field: 'prompt', before: ctx.prompt, after }] }));
  },
};

async function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-ai-'));
  const file = join(dir, 'shot.json');
  writeFileSync(file, JSON.stringify(original));
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE jobs(id TEXT)');
  const f = { shot: JSON.parse(readFileSync(file, 'utf8')), time: 100, owner: 'alice' };
  const upstream = createMockCloudCLI(combo);
  const config = { upstream, context, identify: () => f.owner, now: () => f.time,
    readShot: async () => f.shot, ...options };
  f.restart = () => { f.ai = createWorkbenchAI(config); };
  f.restart();
  const server = createServer((req, res) => f.ai.handle(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  if (!t.localOrigins) {
    t.localOrigins = new Set();
    const localFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', (url, init) => {
      assert.ok(t.localOrigins.has(new URL(url).origin));
      return localFetch(url, { ...init, redirect: 'error' });
    });
  }
  t.localOrigins.add(origin);
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    try {
      assert.deepEqual(readdirSync(dir), ['shot.json']);
      assert.equal(readFileSync(file, 'utf8'), JSON.stringify(original));
      assert.deepEqual(db.prepare('SELECT * FROM jobs').all(), []);
      assert.equal(upstream.calls.generate, 0);
      assert.equal(upstream.calls.approve, 0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true });
    }
  });
  async function api(path, body, status = 200, source = origin) {
    const url = new URL('/api/ai/' + path, origin);
    assert.equal(url.origin, origin);
    const response = await fetch(url, { redirect: 'error', headers: { origin: source, 'content-type': 'application/json' },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body) });
    const raw = await response.text();
    assert.equal(response.status, status, raw);
    assert.doesNotMatch(raw, /private-upstream|raw-secret/);
    return JSON.parse(raw);
  }
  const caps = await api('capabilities');
  const body = { requestId: caps.requestPrefix + 'one', projectId: 'p1', shotId: 's1',
    baseVersion: 'ref', intent: '推近', confirmed: true, ...combo };
  const submit = (changes, status = 202) => api('suggestions', { ...body, ...changes }, status);
  const detail = (id, ...args) => api('suggestions/' + id, ...args);
  return Object.assign(f, { api, upstream, caps, body, submit, detail });
}

test('默认禁用，能力和输入不满足时零派发', async t => {
  const disabled = await fixture(t, { upstream: undefined });
  assert.equal(disabled.caps.enabled, false);
  await disabled.submit({}, 503);
  const { api, body, submit, upstream, shot, caps } = await fixture(t);
  assert.deepEqual(caps.combinations, [combo]);
  for (const changes of [{ confirmed: false }, { path: '/tmp' }, { projectId: '../p' },
    { effort: 'low' }, { model: 'other' }, { intent: '' }]) await submit(changes, 400);
  await api('suggestions', body, 403, 'http://localhost');
  shot.locked = true;
  await submit({}, 409);
  shot.locked = false;
  for (const key of ['authenticated', 'isolated', 'exactEffort', 'exactModel']) {
    upstream.policy[key] = false;
    await submit({}, 503);
    upstream.policy[key] = true;
  }
  upstream.policy.combinations = [];
  await submit({}, 503);
  assert.equal(upstream.calls.submit.length, 0);
});

test('并发同号、归属、最小上下文、回放和拒绝', async t => {
  const f = await fixture(t);
  const { submit, detail, upstream, body } = f;
  const [a, b] = await Promise.all([submit(), submit()]);
  assert.equal(a.id, b.id);
  assert.equal(upstream.calls.submit.length, 1);
  const [sent] = upstream.calls.submit;
  const { requestId, shotId } = sent.message;
  assert.notEqual(requestId, body.requestId);
  assert.notEqual(shotId, body.shotId);
  assert.deepEqual(sent, { ...combo, wait: false, message: context.buildContext(context.snapshotOf(original),
    { requestId, shotId, intent: body.intent }) });
  await submit({ intent: '平移' }, 409);
  f.owner = null;
  await submit({}, 403);
  f.owner = 'bob';
  for (const op of ['', '/events', '/abort', '/reject']) {
    await detail(a.id + op, ['/abort', '/reject'].includes(op) ? {} : undefined, 404);
  }
  f.owner = 'alice';
  const run = upstream.runs[0];
  run.finish();
  run.page.events = [{ seq: 2 }, { seq: 1 }, { seq: 2 }];
  const ready = await detail(a.id);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.suggestions[0].diff[0].before, '牧场');
  const page = await detail(a.id + '/events?after=0');
  assert.deepEqual(page.events.map(e => e.state), ['pending', 'running', 'ready']);
  assert.ok(page.events.every(e => e.at === 100));
  assert.deepEqual((await detail(a.id + '/events?after=' + page.nextAfter)).events, []);
  assert.equal((await detail(a.id + '/events?after=99')).reset, true);
  await detail(a.id + '/events?after=-1', undefined, 400);
  for (let i = 0; i < 2; i++) assert.equal((await detail(a.id + '/reject', {})).state, 'rejected');
  run.finish();
  assert.equal((await detail(a.id)).suggestions, undefined);
  f.restart();
  await detail(a.id, undefined, 404);
  await submit({}, 409);
});

test('收结果和读详情时重查版本、锁和删除', async t => {
  const f = await fixture(t);
  for (const [i, shot] of [null, { ...original, locked: true }, { ...original, referenceVersions: ['new'] }].entries()) {
    f.shot = structuredClone(original);
    const changes = { requestId: f.body.requestId + i };
    const { id } = await f.submit(changes);
    f.upstream.runs.at(-1).finish();
    if (i) assert.equal((await f.detail(id)).state, 'ready');
    f.shot = shot;
    const stale = await f.detail(id);
    assert.equal(stale.state, 'stale');
    assert.equal(stale.suggestions, undefined);
    assert.equal(stale.currentVersion, shot?.referenceVersions[0] ?? null);
    await f.submit(changes, 409);
  }
});

test('派发冲突、超时或断线不自动重发', async t => {
  for (const error of [{ status: 409 }, new Error('raw-secret'), { code: 'ETIMEDOUT' }]) {
    const f = await fixture(t);
    let count = 0;
    f.upstream.submit = async () => { count++; throw error; };
    const first = await f.submit();
    assert.equal(first.state, 'needs_review');
    assert.deepEqual(await f.submit(), first);
    assert.equal(count, 1);
  }
});

test('按原轮核验，回放缺口可查完整回复，空闲或尾段不算成功', async t => {
  const f = await fixture(t);
  const cases = [
    [r => { r.page.error = { status: 404 }; }, 'ready'],
    [r => { r.page.stale = true; }, 'ready'],
    [r => { r.page.streamEpoch++; }, 'ready'],
    [r => { r.page.error = new Error('raw-secret'); }, 'needs_review'],
    [r => { r.result = null; }, 'needs_review'],
    [r => { r.result.complete = false; }, 'needs_review'],
    [r => { r.result.runId = 'other'; }, 'needs_review'],
    [r => { r.result.reply = 'raw-secret'; }, 'failed'],
    [r => { r.result.reply = '{}'; }, 'failed'],
  ];
  for (const [i, [mutate, expected]] of cases.entries()) {
    const { id } = await f.submit({ requestId: f.body.requestId + i });
    const run = f.upstream.runs.at(-1);
    run.page.lastSeq = 1;
    assert.equal((await f.detail(id)).state, 'running');
    run.finish();
    mutate(run);
    assert.equal((await f.detail(id)).state, expected);
    assert.equal(f.upstream.calls.cursors.at(-1), 1);
  }
});

test('中止先冻结，晚到的完整回复无效，只有查证停止才 cancelled', async t => {
  for (const confirmed of [true, false]) {
    const { submit, detail, upstream } = await fixture(t);
    const { id } = await submit();
    const run = upstream.runs[0];
    run.finish();
    const started = Promise.withResolvers();
    const late = Promise.withResolvers();
    upstream.result = () => { started.resolve(); return late.promise; };
    const pending = detail(id);
    await started.promise;
    run.status.state = 'cancelled';
    run.status.stopConfirmed = confirmed;
    const expected = confirmed ? 'cancelled' : 'needs_review';
    const stops = await Promise.all([detail(id + '/abort', {}), detail(id + '/abort', {})]);
    assert.ok(stops.every(s => s.state === expected));
    late.resolve(run.result);
    assert.equal((await pending).state, expected);
    assert.equal(upstream.calls.abort.length, 1);
  }
});

test('工具请求只中止，保留等待审批事件', async t => {
  const { submit, detail, upstream } = await fixture(t);
  const { id } = await submit();
  upstream.runs[0].status.state = 'waiting_approval';
  const { events } = await detail(id + '/events');
  assert.deepEqual(events.slice(-2).map(e => e.state), ['waiting_approval', 'needs_review']);
  assert.equal(upstream.calls.abort.length, 1);
});

test('未知、冲突、耗尽均禁派，429 只标限流', async t => {
  for (const quotaState of ['unknown', 'conflict', 'exhausted']) {
    const f = await fixture(t);
    f.upstream.policy.quotaState = quotaState;
    await f.submit({}, 503);
    assert.equal(f.upstream.calls.submit.length, 0);
  }
  const f = await fixture(t);
  f.upstream.submit = async () => { throw { status: 429 }; };
  assert.equal((await f.submit()).state, 'paused_quota');
  assert.equal((await f.api('capabilities')).quotaState, 'limited');
  assert.equal(await f.ai.reviewQuota({ confirmed: true }), false);
});

test('耗尽冻结整队，不换档，手工核原单后复用迟到结果', async t => {
  const { submit, detail, upstream, ai, body } = await fixture(t);
  const a = await submit();
  const b = await submit({ requestId: body.requestId + 'b' });
  const [one, two] = upstream.runs;
  one.page.events.push({ seq: 1, quotaState: 'exhausted' });
  assert.equal((await detail(a.id)).state, 'paused_quota');
  one.finish();
  assert.equal((await detail(a.id)).suggestions, undefined);
  assert.equal((await detail(b.id)).state, 'paused_quota');
  await submit({ requestId: body.requestId + 'c', model: 'other' }, 503);
  assert.equal(await ai.reviewQuota(), false);
  assert.equal(await ai.reviewQuota({ confirmed: true }), false);
  two.finish();
  assert.equal(await ai.reviewQuota({ confirmed: true }), true);
  assert.equal((await detail(a.id)).state, 'ready');
  assert.equal((await detail(b.id)).state, 'ready');
  assert.equal(upstream.calls.submit.length, 2);
});

test('Execution 独立分页，核对审批号后只拒绝，不以尾段或取消响应认定成功', async () => {
  const { inspectMockExecution } = await import('../tools/workbench-ai-mock.mjs');
  const cursors = [], approvals = [];
  let cancelled = 0;
  const status = { state: 'waiting_approval', approvalId: 'wrong', responsePreview: 'tail' };
  const task = {
    approvalId: 'ok', status: async () => status, cancel: async () => { cancelled++; },
    events: async cursor => { cursors.push(cursor); return { hasMore: !cursor, cursor: 10 }; },
    approval: async value => approvals.push(value),
  };
  assert.equal(await inspectMockExecution(task), 'waiting_approval');
  assert.deepEqual(cursors, [0, 10]);
  assert.equal(approvals.length, 0);
  status.approvalId = 'ok';
  await inspectMockExecution(task);
  assert.deepEqual(approvals, [{ approvalId: 'ok', approved: false }]);
  status.state = 'completed';
  assert.equal(await inspectMockExecution(task), 'needs_review');
  status.state = 'cancelled';
  assert.equal(await inspectMockExecution(task, { cancel: true }), 'needs_review');
  assert.equal(cancelled, 1);
});

test('暂停中拒绝不能跳过原单复核，迟到结果不恢复已拒绝建议', async t => {
  const { submit, detail, upstream, ai } = await fixture(t);
  const { id } = await submit();
  upstream.policy.quotaState = 'exhausted';
  assert.equal((await detail(id)).state, 'paused_quota');
  await detail(id + '/reject', {});
  upstream.policy.quotaState = 'available';
  assert.equal(await ai.reviewQuota({ confirmed: true }), false);
  upstream.runs[0].finish();
  assert.equal(await ai.reviewQuota({ confirmed: true }), true);
  assert.equal((await detail(id)).state, 'rejected');
});

test('假上游一直不返回也转待核对，原号不重派', async t => {
  const { submit, upstream } = await fixture(t, { timeoutMs: 10 });
  let count = 0;
  upstream.submit = () => { count++; return new Promise(() => {}); };
  const first = await submit();
  assert.equal(first.state, 'needs_review');
  assert.deepEqual(await submit(), first);
  assert.equal(count, 1);
});

test('中止返回 409 仍核对原轮，工具事件优先于迟到成功', async t => {
  const { submit, detail, upstream } = await fixture(t);
  const { id } = await submit();
  const run = upstream.runs[0];
  run.finish();
  run.page.events.push({ seq: 3, state: 'waiting_approval' });
  run.page.lastSeq = 3;
  upstream.abort = async () => {
    run.status = { runId: run.runId, state: 'cancelled', stopConfirmed: true };
    throw { status: 409 };
  };
  const events = await detail(id + '/events');
  assert.deepEqual(events.events.slice(-2).map(e => e.state), ['waiting_approval', 'cancelled']);
  assert.equal((await detail(id)).suggestions, undefined);
});
