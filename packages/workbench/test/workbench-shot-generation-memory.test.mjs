import test from 'node:test';
import assert from 'node:assert/strict';
import { createShotGeneration, shotVersion, diffInputs, ShotGenerationError } from '../backend/workbench-shot-generation-memory.mjs';

const baseline = { id: 'shot-01', locked: false, prompt: '保留奶牛造型', narration: '清晨的牧场',
  referenceIds: ['ref-1'], duration: 5 };
const mergedOf = inputs => ({ prompt: '保留奶牛造型', narration: '清晨的牧场', referenceIds: ['ref-1'], duration: 5, ...inputs });

// 纯内存假执行者：submit 登记原单，测试直接改 run 状态与回执。
function fakeExecutor() {
  const calls = { submit: [], status: 0 };
  const runs = new Map();
  return {
    calls, runs,
    async submit(input) {
      calls.submit.push(structuredClone(input));
      const run = { state: 'running', result: null };
      runs.set(input.orderId, run);
      return run;
    },
    async status(orderId) {
      calls.status += 1;
      const run = runs.get(orderId);
      return run ? { state: run.state, result: run.result } : { state: 'unknown' };
    },
  };
}

function fixture({ shots, executor = fakeExecutor() } = {}) {
  const f = { executor, clicks: 0, clock: 1000, beforeShotRead: null };
  f.shots = shots ?? { 'shot-01': { ...baseline } };
  f.shot = () => f.shots['shot-01'];
  f.gen = createShotGeneration({ executor,
    readShot: async (projectId, shotId) => {
      if (f.beforeShotRead) await f.beforeShotRead(); // TOCTOU 测试的在途篡改点
      return f.shots[shotId] ?? null;
    },
    now: () => f.clock });
  f.request = (changes = {}) => {
    const shotId = changes.shotId ?? 'shot-01';
    return { clientKey: 'click-1', projectId: 'ep10', shotId,
      baseVersion: f.shots[shotId] ? shotVersion(f.shots[shotId]) : 'missing',
      model: 'veo-fast', count: 1, inputs: { prompt: '低机位推近，保留奶牛造型' }, ...changes };
  };
  // 便捷流程：预览 → 显式确认 → 执行者完成 → 刷新追加候选。每次自动换防重号。
  f.generate = async (changes = {}, refs = ['gen-a']) => {
    f.clicks += 1;
    const preview = await f.gen.preview(f.request({ clientKey: `click-${f.clicks}`, ...changes }));
    const order = await f.gen.confirm({ previewId: preview.previewId, confirmed: true });
    const run = f.executor.runs.get(order.orderId);
    run.state = 'complete';
    run.result = { videoRefs: refs };
    await f.gen.refresh(order.orderId);
    return order;
  };
  return f;
}

const failsWith = async (promise, code, details) => {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof ShotGenerationError, `期望 ShotGenerationError，得到 ${error}`);
    assert.equal(error.code, code);
    if (details !== undefined) assert.deepEqual(error.details, details);
    return true;
  });
};

test('版本指纹与输入差异口径', () => {
  const version = shotVersion(baseline);
  assert.equal(version, shotVersion({ ...baseline }));
  for (const changed of [
    { ...baseline, prompt: '改过' },
    { ...baseline, narration: '改过' },
    { ...baseline, locked: true },
    { ...baseline, referenceIds: ['ref-1', 'ref-2'] },
    { ...baseline, referenceIds: [] },
    { ...baseline, duration: 6 },
  ]) assert.notEqual(shotVersion(changed), version, JSON.stringify(changed));
  const diff = diffInputs(baseline, { prompt: '推近', duration: 6, narration: '清晨的牧场', referenceIds: ['ref-1'] });
  assert.deepEqual(diff, [
    { field: 'prompt', before: '保留奶牛造型', after: '推近' },
    { field: 'duration', before: 5, after: 6 },
  ]);
  const refs = diffInputs(baseline, { referenceIds: ['ref-2'] });
  refs[0].before.push('脏数据');
  assert.deepEqual(diffInputs(baseline, { referenceIds: ['ref-2'] })[0].before, ['ref-1']);
});

test('预览展示镜头、输入差异、模型、次数与消费提示，零派发', async () => {
  const f = fixture();
  const p = await f.gen.preview(f.request({ count: 2 }));
  assert.equal(p.state, 'pending');
  assert.equal(p.shot.id, 'shot-01');
  assert.equal(p.shot.locked, false);
  assert.deepEqual(p.shot.referenceIds, ['ref-1']);
  assert.equal(p.baseVersion, shotVersion(baseline));
  assert.deepEqual(p.diff, [{ field: 'prompt', before: '保留奶牛造型', after: '低机位推近，保留奶牛造型' }]);
  assert.equal(p.model, 'veo-fast');
  assert.equal(p.count, 2);
  assert.equal(p.consumption.count, 2);
  assert.equal(p.consumption.model, 'veo-fast');
  assert.match(p.consumption.hint, /2 次生成/);
  assert.match(p.consumption.hint, /veo-fast/);
  assert.match(p.consumption.hint, /消耗/);
  // 差异连同元素冻结：确认页改动不了订单审计记录
  assert.ok(Object.isFrozen(p.diff) && Object.isFrozen(p.diff[0]));
  assert.throws(() => p.diff.push('脏数据'));
  assert.equal(f.executor.calls.submit.length, 0);
  assert.equal(f.executor.calls.status, 0);
});

test('请求与输入的边界校验，镜头不可用即停', async () => {
  const f = fixture();
  for (const changes of [
    { extra: 1 },
    { clientKey: '' },
    { clientKey: '../escape' },
    { projectId: '有 空格' },
    { count: 0 },
    { count: 11 },
    { count: 1.5 },
    { model: '' },
    { baseVersion: '' },
  ]) await failsWith(f.gen.preview(f.request(changes)), 'INVALID_SHAPE');
  await failsWith(f.gen.preview(f.request({ inputs: {} })), 'NO_CHANGE');
  await failsWith(f.gen.preview(f.request({ inputs: { prompt: '保留奶牛造型' } })), 'NO_CHANGE');
  await failsWith(f.gen.preview(f.request({ inputs: { unknown: 'x' } })), 'INVALID_SHAPE');
  await failsWith(f.gen.preview(f.request({ inputs: { prompt: 5 } })), 'INVALID_SHAPE');
  await failsWith(f.gen.preview(f.request({ inputs: { referenceIds: ['ref-1', 'ref-1'] } })), 'INVALID_SHAPE');
  await failsWith(f.gen.preview(f.request({ inputs: { referenceIds: [' '] } })), 'INVALID_SHAPE');
  await failsWith(f.gen.preview(f.request({ inputs: { duration: 0 } })), 'INVALID_SHAPE');
  await failsWith(f.gen.preview(f.request({ inputs: null })), 'INVALID_SHAPE');
  await failsWith(f.gen.preview(f.request({ baseVersion: '0'.repeat(64) })), 'STALE', { currentVersion: shotVersion(baseline) });
  f.shots['shot-01'] = { ...baseline, locked: true };
  await failsWith(f.gen.preview(f.request()), 'LOCKED');
  f.shots['shot-01'] = { ...baseline, duration: '五秒' };
  await failsWith(f.gen.preview(f.request({ baseVersion: 'x' })), 'INVALID_SHAPE');
  f.shots['shot-01'] = { ...baseline, id: '另一个镜' };
  await failsWith(f.gen.preview(f.request()), 'NOT_FOUND');
  delete f.shots['shot-01'];
  await failsWith(f.gen.preview(f.request()), 'NOT_FOUND');
  const offline = fixture();
  offline.gen = createShotGeneration({ executor: offline.executor,
    readShot: async () => { throw new Error('disk offline'); }, now: () => 1 });
  await failsWith(offline.gen.preview(offline.request()), 'SHOT_UNAVAILABLE');
  assert.equal(f.executor.calls.submit.length, 0);
  assert.equal(offline.executor.calls.submit.length, 0);
  assert.throws(() => createShotGeneration({}), error => error instanceof ShotGenerationError && error.code === 'UNAVAILABLE');
  assert.throws(() => createShotGeneration({ executor: { submit: () => {} } }),
    error => error instanceof ShotGenerationError && error.code === 'UNAVAILABLE');
  assert.throws(() => createShotGeneration({ executor: fakeExecutor() }),
    error => error instanceof ShotGenerationError && error.code === 'INVALID_SHAPE');
});

test('显式确认才派发，执行者收到服务端关联号与合并内容', async () => {
  const f = fixture();
  const p = await f.gen.preview(f.request());
  await failsWith(f.gen.confirm({ previewId: p.previewId }), 'NOT_CONFIRMED');
  await failsWith(f.gen.confirm({ previewId: p.previewId, confirmed: false }), 'NOT_CONFIRMED');
  await failsWith(f.gen.confirm({ previewId: 'missing', confirmed: true }), 'NOT_FOUND');
  assert.equal(f.executor.calls.submit.length, 0);
  const order = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  assert.equal(order.state, 'running');
  assert.notEqual(order.orderId, 'click-1');
  assert.equal(order.shotId, 'shot-01');
  assert.equal(order.model, 'veo-fast');
  assert.equal(order.count, 1);
  assert.deepEqual(order.diff, p.diff);
  assert.equal(f.executor.calls.submit.length, 1);
  const [sent] = f.executor.calls.submit;
  assert.deepEqual(Object.keys(sent).sort(), ['content', 'count', 'model', 'orderId', 'projectId', 'shotId']);
  assert.equal(sent.orderId, order.orderId);
  assert.equal(sent.count, 1);
  assert.deepEqual(sent.content, mergedOf({ prompt: '低机位推近，保留奶牛造型' }));
  assert.equal(f.gen.order(order.orderId).state, 'running');
  assert.throws(() => f.gen.order('missing'), error => error instanceof ShotGenerationError && error.code === 'NOT_FOUND');
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 0);
});

test('确认前镜头被删、改版或加锁一律不派发，且不改入参', async () => {
  const cases = [
    [f => { delete f.shots['shot-01']; }, 'NOT_FOUND'],
    [f => { f.shots['shot-01'] = { ...baseline, prompt: '别人改过的提示词' }; }, 'STALE'],
    [f => { f.shots['shot-01'] = { ...baseline, locked: true }; }, 'LOCKED'],
  ];
  for (const [mutate, code] of cases) {
    const f = fixture();
    const before = JSON.stringify(f.shot());
    const p = await f.gen.preview(f.request());
    mutate(f);
    await failsWith(f.gen.confirm({ previewId: p.previewId, confirmed: true }), code);
    assert.equal(f.executor.calls.submit.length, 0);
  }
  const f = fixture();
  const p = await f.gen.preview(f.request());
  await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  assert.equal(JSON.stringify(f.shot()), JSON.stringify(baseline));
  assert.equal(f.executor.calls.submit[0].count, 1);
});

test('同号并发与重复点击只派一次，异参冲突', async () => {
  const f = fixture();
  const p = await f.gen.preview(f.request());
  const [a, b] = await Promise.all([
    f.gen.confirm({ previewId: p.previewId, confirmed: true }),
    f.gen.confirm({ previewId: p.previewId, confirmed: true }),
  ]);
  assert.equal(a.orderId, b.orderId);
  assert.equal(f.executor.calls.submit.length, 1);
  const again = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  assert.equal(again.orderId, a.orderId);
  assert.equal(again.state, a.state);
  assert.equal(f.executor.calls.submit.length, 1);
  const p2 = await f.gen.preview(f.request({ inputs: { duration: 6 } }));
  await failsWith(f.gen.confirm({ previewId: p2.previewId, confirmed: true }), 'CONFLICT');
  assert.equal(f.executor.calls.submit.length, 1);
});

test('未派发的失败释放防重号，人工处理后可重新确认', async () => {
  const f = fixture();
  const p = await f.gen.preview(f.request());
  f.shots['shot-01'] = { ...baseline, locked: true };
  await failsWith(f.gen.confirm({ previewId: p.previewId, confirmed: true }), 'LOCKED');
  f.shots['shot-01'] = { ...baseline };
  const order = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  assert.equal(order.state, 'running');
  assert.equal(f.executor.calls.submit.length, 1);
});

test('完成结果只追加候选，终态刷新不再核对也不重复追加', async () => {
  const f = fixture();
  const p = await f.gen.preview(f.request({ count: 2 }));
  const order = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  const [sent] = f.executor.calls.submit;
  assert.equal(sent.count, 2);
  assert.deepEqual(sent.content, mergedOf({ prompt: '低机位推近，保留奶牛造型' }));
  const run = f.executor.runs.get(order.orderId);
  run.state = 'complete';
  run.result = { videoRefs: ['gen-a', 'gen-b'] };
  const done = await f.gen.refresh(order.orderId);
  assert.equal(done.state, 'complete');
  assert.deepEqual(done.events.map(event => event.state), ['running', 'complete']);
  assert.deepEqual(done.events.map(event => event.at), [1000, 1000]);
  assert.deepEqual(done.events.map(event => event.seq), [1, 2]);
  const list = f.gen.candidates('ep10', 'shot-01');
  assert.equal(list.length, 2);
  assert.deepEqual(list.map(item => item.videoRef), ['gen-a', 'gen-b']);
  assert.ok(list.every(item => item.orderId === order.orderId && item.shotId === 'shot-01' && item.projectId === 'ep10'));
  assert.deepEqual(list[0].content, mergedOf({ prompt: '低机位推近，保留奶牛造型' }));
  assert.deepEqual(list[0].inputs, { prompt: '低机位推近，保留奶牛造型' });
  assert.ok(Object.isFrozen(list[0]));
  assert.deepEqual(done.candidateIds, list.map(item => item.candidateId));
  // 快照是副本：改快照不影响模块
  list.push('脏数据');
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 2);
  // 完成后再刷新：不再查状态、不再追加
  await f.gen.refresh(order.orderId);
  assert.equal(f.executor.calls.status, 1);
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 2);
  // 同号重放返回当前状态，不是派发时刻的旧快照
  const replay = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  assert.equal(replay.state, 'complete');
  assert.deepEqual(replay.candidateIds, done.candidateIds);
  assert.equal(f.executor.calls.submit.length, 1);
  await failsWith(f.gen.refresh('missing'), 'NOT_FOUND');
  assert.throws(() => f.gen.candidates('ep10', '../x'), error => error instanceof ShotGenerationError && error.code === 'INVALID_SHAPE');
  assert.deepEqual(f.gen.candidates('ep10', 'shot-99'), []);
});

test('回执个数、重复或非法编号按失败处理，不追加候选也不重派', async () => {
  for (const result of [
    { videoRefs: [] },
    { videoRefs: ['gen-a', 'gen-b'] },
    { videoRefs: ['gen-a', 'gen-a'] },
    { videoRefs: ['../escape'] },
    { videoRefs: 'gen-a' },
    {},
    { videoRefs: ['gen-a'], extra: 1 },
    null,
    undefined,
  ]) {
    const f = fixture();
    const p = await f.gen.preview(f.request());
    const order = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
    const run = f.executor.runs.get(order.orderId);
    run.state = 'complete';
    run.result = structuredClone(result);
    await f.gen.refresh(order.orderId);
    const view = f.gen.order(order.orderId);
    assert.equal(view.state, 'failed');
    assert.equal(view.reason, 'invalid_result');
    assert.equal(f.gen.candidates('ep10', 'shot-01').length, 0);
    assert.equal(f.executor.calls.submit.length, 1);
    assert.equal((await f.gen.refresh(order.orderId)).state, 'failed');
  }
  const f = fixture();
  const p = await f.gen.preview(f.request());
  const order = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  f.executor.runs.get(order.orderId).state = 'failed';
  const done = await f.gen.refresh(order.orderId);
  assert.equal(done.state, 'failed');
  assert.equal(done.reason, 'executor_failed');
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 0);
  assert.equal(f.executor.calls.submit.length, 1);
});

test('执行者未收到派发时保持待核对，不自动补发', async () => {
  const executor = fakeExecutor();
  executor.submit = async input => {
    executor.calls.submit.push(structuredClone(input));
    throw new Error('connection lost');
  };
  const f = fixture({ executor });
  const p = await f.gen.preview(f.request());
  const order = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  assert.equal(order.state, 'needs_review');
  assert.equal(order.reason, 'dispatch_uncertain');
  assert.equal(executor.calls.submit.length, 1);
  const view = await f.gen.refresh(order.orderId);
  assert.equal(view.state, 'needs_review');
  assert.equal(view.reason, 'dispatch_unverified');
  assert.equal(executor.calls.submit.length, 1);
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 0);
  // 同号再确认仍返回原单，不重派
  const again = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  assert.equal(again.orderId, order.orderId);
  assert.equal(executor.calls.submit.length, 1);
});

test('断线后按原单核对：在跑即恢复跟踪，完成只追加一次', async () => {
  const executor = fakeExecutor();
  const inner = executor.submit.bind(executor);
  executor.submit = async input => { await inner(input); throw new Error('connection lost'); };
  const f = fixture({ executor });
  const p = await f.gen.preview(f.request());
  const order = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  assert.equal(order.state, 'needs_review');
  // 并发核对共享一次状态查询
  const [a, b] = await Promise.all([f.gen.refresh(order.orderId), f.gen.refresh(order.orderId)]);
  assert.equal(a.state, 'running');
  assert.equal(b.state, 'running');
  assert.equal(executor.calls.status, 1);
  const run = executor.runs.get(order.orderId);
  run.state = 'complete';
  run.result = { videoRefs: ['gen-a'] };
  const done = await f.gen.refresh(order.orderId);
  assert.equal(done.state, 'complete');
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 1);
  assert.equal(executor.calls.submit.length, 1);
});

test('状态查询断线时维持待核对，恢复后按原单推进', async () => {
  const executor = fakeExecutor();
  const inner = executor.status.bind(executor);
  executor.offline = false;
  executor.status = async id => {
    if (executor.offline) throw new Error('offline');
    return inner(id);
  };
  const f = fixture({ executor });
  const p = await f.gen.preview(f.request());
  const order = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
  assert.equal(order.state, 'running');
  executor.offline = true;
  const stuck = await f.gen.refresh(order.orderId);
  assert.equal(stuck.state, 'needs_review');
  assert.equal(stuck.reason, 'reconcile_unavailable');
  executor.offline = false;
  const resumed = await f.gen.refresh(order.orderId);
  assert.equal(resumed.state, 'running');
  assert.equal(executor.calls.submit.length, 1);
});

test('状态回执异常值按待核对处理，不追加候选', async () => {
  for (const [status, reason] of [
    [{ state: 'weird' }, 'unknown_status'],
    [{ state: null }, 'dispatch_unverified'],
    [null, 'dispatch_unverified'],
    [undefined, 'dispatch_unverified'],
  ]) {
    const executor = fakeExecutor();
    const f = fixture({ executor });
    const p = await f.gen.preview(f.request());
    const order = await f.gen.confirm({ previewId: p.previewId, confirmed: true });
    executor.status = async () => status;
    const view = await f.gen.refresh(order.orderId);
    assert.equal(view.state, 'needs_review');
    assert.equal(view.reason, reason);
    assert.equal(f.gen.candidates('ep10', 'shot-01').length, 0);
    assert.equal(executor.calls.submit.length, 1);
  }
});

test('结算中途异常不丢不重：恢复后按已追加去重续齐', async () => {
  const executor = fakeExecutor();
  let clockCalls = 0;
  let broken = true;
  const gen = createShotGeneration({
    executor,
    readShot: async () => ({ ...baseline }),
    now: () => {
      clockCalls += 1;
      // 派发占 2 次（订单 createdAt + running 事件），第 4 次是第二个候选的 createdAt。
      if (broken && clockCalls > 3) throw new Error('clock broke');
      return 1000;
    },
  });
  const request = { clientKey: 'click-1', projectId: 'ep10', shotId: 'shot-01',
    baseVersion: shotVersion(baseline), model: 'veo-fast', count: 3, inputs: { prompt: '推近' } };
  const preview = await gen.preview(request);
  const order = await gen.confirm({ previewId: preview.previewId, confirmed: true });
  const run = executor.runs.get(order.orderId);
  run.state = 'complete';
  run.result = { videoRefs: ['gen-a', 'gen-b', 'gen-c'] };
  await assert.rejects(gen.refresh(order.orderId), /clock broke/);
  assert.deepEqual(gen.candidates('ep10', 'shot-01').map(item => item.videoRef), ['gen-a']);
  assert.equal(gen.order(order.orderId).state, 'running');
  broken = false;
  const done = await gen.refresh(order.orderId);
  assert.equal(done.state, 'complete');
  assert.deepEqual(gen.candidates('ep10', 'shot-01').map(item => item.videoRef), ['gen-a', 'gen-b', 'gen-c']);
  assert.equal(executor.calls.submit.length, 1);
});

test('采用显式确认，过期或锁定不能采用', async () => {
  const f = fixture();
  await f.generate({ inputs: { prompt: '推近' } }, ['gen-a']);
  const [c1] = f.gen.candidates('ep10', 'shot-01');
  const target = { projectId: 'ep10', shotId: 'shot-01', candidateId: c1.candidateId };
  await failsWith(f.gen.adopt({ ...target, baseVersion: shotVersion(f.shot()) }), 'NOT_CONFIRMED');
  await failsWith(f.gen.adopt({ ...target, candidateId: 'missing', baseVersion: shotVersion(f.shot()), confirmed: true }), 'NOT_FOUND');
  await failsWith(f.gen.adopt({ ...target, projectId: '../x', baseVersion: shotVersion(f.shot()), confirmed: true }), 'INVALID_SHAPE');
  await failsWith(f.gen.adopt({ ...target, extra: 1, baseVersion: shotVersion(f.shot()), confirmed: true }), 'INVALID_SHAPE');
  // 其他镜头的候选不能跨镜采用
  f.shots['shot-02'] = { ...baseline, id: 'shot-02' };
  await failsWith(f.gen.adopt({ projectId: 'ep10', shotId: 'shot-02', candidateId: c1.candidateId,
    baseVersion: shotVersion(f.shots['shot-02']), confirmed: true }), 'NOT_FOUND');
  // 锁定不能采用
  f.shots['shot-01'].locked = true;
  await failsWith(f.gen.adopt({ ...target, baseVersion: shotVersion(f.shot()), confirmed: true }), 'LOCKED');
  f.shots['shot-01'].locked = false;
  // 过期不能采用
  const staleVersion = shotVersion(f.shot());
  f.shots['shot-01'].prompt = '别人改过的提示词';
  await failsWith(f.gen.adopt({ ...target, baseVersion: staleVersion, confirmed: true }), 'STALE',
    { currentVersion: shotVersion(f.shot()) });
  f.shots['shot-01'].prompt = baseline.prompt;
  // 正常采用：采用前候选不变，采用后记录两版
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 1);
  const adopt1 = await f.gen.adopt({ ...target, baseVersion: shotVersion(f.shot()), confirmed: true });
  assert.equal(adopt1.before, null);
  assert.equal(adopt1.after.candidateId, c1.candidateId);
  assert.equal(adopt1.after.videoRef, 'gen-a');
  assert.deepEqual(adopt1.after.content, mergedOf({ prompt: '推近' }));
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 1);
  assert.deepEqual(f.gen.adoption('ep10', 'shot-01').current, adopt1.after);
  // 重复采用同一候选
  await failsWith(f.gen.adopt({ ...target, baseVersion: shotVersion(f.shot()), confirmed: true }), 'ALREADY_ADOPTED');
});

test('采用后可逐条撤回，两版保留可看，撤回受锁与过期限制', async () => {
  const f = fixture();
  await f.generate({ inputs: { prompt: '推近' } }, ['gen-a']);
  await f.generate({ inputs: { duration: 8 } }, ['gen-b']);
  const [c1, c2] = f.gen.candidates('ep10', 'shot-01');
  await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: c1.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true });
  const adopt2 = await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: c2.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true });
  assert.equal(adopt2.before.candidateId, c1.candidateId);
  assert.deepEqual(adopt2.after.content, mergedOf({ duration: 8 }));
  // 撤回必须显式确认
  await failsWith(f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01', baseVersion: shotVersion(f.shot()) }), 'NOT_CONFIRMED');
  await failsWith(f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01', baseVersion: shotVersion(f.shot()), confirmed: true, extra: 1 }), 'INVALID_SHAPE');
  // 锁定镜头禁止改写，不能撤回
  f.shots['shot-01'].locked = true;
  await failsWith(f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01', baseVersion: shotVersion(f.shot()), confirmed: true }), 'LOCKED');
  f.shots['shot-01'].locked = false;
  // 过期不撤
  const staleVersion = shotVersion(f.shot());
  f.shots['shot-01'].duration = 9;
  await failsWith(f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01', baseVersion: staleVersion, confirmed: true }), 'STALE');
  f.shots['shot-01'].duration = baseline.duration;
  // LIFO 撤回：先回到 c1 版，再回到基线；两版都保留可看
  const w1 = await f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01', baseVersion: shotVersion(f.shot()), confirmed: true });
  assert.equal(w1.withdrawn.candidateId, c2.candidateId);
  assert.equal(w1.current.candidateId, c1.candidateId);
  assert.deepEqual(w1.current.content, mergedOf({ prompt: '推近' }));
  const afterW1 = f.gen.adoption('ep10', 'shot-01');
  assert.equal(afterW1.current.candidateId, c1.candidateId);
  assert.deepEqual(afterW1.withdrawn.map(entry => entry.candidateId), [c2.candidateId]);
  assert.deepEqual(afterW1.withdrawn[0].content, mergedOf({ duration: 8 }));
  assert.deepEqual(afterW1.applied.map(entry => entry.candidateId), [c1.candidateId]);
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 2);
  const w2 = await f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01', baseVersion: shotVersion(f.shot()), confirmed: true });
  assert.equal(w2.withdrawn.candidateId, c1.candidateId);
  assert.equal(w2.current, null);
  assert.deepEqual(f.gen.adoption('ep10', 'shot-01').withdrawn.map(entry => entry.candidateId), [c2.candidateId, c1.candidateId]);
  await failsWith(f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01', baseVersion: shotVersion(f.shot()), confirmed: true }), 'NOT_FOUND');
  // 无记录的镜头撤回也是 NOT_FOUND
  await failsWith(f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-02', baseVersion: 'missing', confirmed: true }), 'NOT_FOUND');
  // 撤回后可重新采用同一候选
  const again = await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: c1.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true });
  assert.equal(again.after.candidateId, c1.candidateId);
  // 全程不改镜头入参
  assert.equal(JSON.stringify(f.shot()), JSON.stringify(baseline));
});

test('采用状态按镜头隔离', async () => {
  const shots = {
    'shot-01': { ...baseline },
    'shot-02': { ...baseline, id: 'shot-02', prompt: '另一个镜' },
  };
  const f = fixture({ shots });
  await f.generate({ inputs: { prompt: '推近' } }, ['gen-a']);
  await f.generate({ shotId: 'shot-02', inputs: { prompt: '横移' } }, ['gen-b']);
  const [c1] = f.gen.candidates('ep10', 'shot-01');
  const [c2] = f.gen.candidates('ep10', 'shot-02');
  await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: c1.candidateId,
    baseVersion: shotVersion(shots['shot-01']), confirmed: true });
  const other = f.gen.adoption('ep10', 'shot-02');
  assert.equal(other.current, null);
  assert.deepEqual(other.applied, []);
  assert.deepEqual(f.gen.adoption('ep10', 'shot-99'), { current: null, applied: [], withdrawn: [] });
  assert.equal(f.gen.candidates('ep10', 'shot-02').length, 1);
  assert.equal(c2.videoRef, 'gen-b');
});

test('旧候选不能采用到已改版镜头：可看，采用必须 STALE，当前记录不变', async () => {
  const f = fixture();
  await f.generate({ inputs: { prompt: '推近' } }, ['gen-a']);
  const [c1] = f.gen.candidates('ep10', 'shot-01');
  // 镜头被外部改版（生成基线 v1 → 当前 v2），调用方持最新版本号来采用旧候选
  f.shots['shot-01'].prompt = '外部新改的提示词';
  const currentVersion = shotVersion(f.shot());
  assert.notEqual(currentVersion, c1.baseVersion);
  await failsWith(f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: c1.candidateId,
    baseVersion: currentVersion, confirmed: true }), 'STALE');
  // 旧候选保留可看，采用记录不变
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 1);
  assert.equal(f.gen.adoption('ep10', 'shot-01').current, null);
  assert.deepEqual(f.gen.adoption('ep10', 'shot-01').applied, []);
});

test('外部改版后撤回被阻止，不用旧历史覆盖新镜头，当前记录不变', async () => {
  const f = fixture();
  await f.generate({ inputs: { prompt: '推近' } }, ['gen-a']);
  const [c1] = f.gen.candidates('ep10', 'shot-01');
  await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: c1.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true });
  // 采用后镜头被外部改版，再撤回会恢复旧基线内容
  f.shots['shot-01'].prompt = '外部新改的提示词';
  await failsWith(f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01',
    baseVersion: shotVersion(f.shot()), confirmed: true }), 'STALE');
  const state = f.gen.adoption('ep10', 'shot-01');
  assert.equal(state.current.candidateId, c1.candidateId);
  assert.deepEqual(state.withdrawn, []);
  assert.deepEqual(state.applied.map(entry => entry.candidateId), [c1.candidateId]);
});

test('撤回 B 恢复 A 跨版本被阻止：current/applied/withdrawn 不变，两候选保留', async () => {
  const f = fixture();
  await f.generate({ inputs: { prompt: '推近' } }, ['gen-a']); // A 基于 v1
  const [a] = f.gen.candidates('ep10', 'shot-01');
  await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: a.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true });
  f.shots['shot-01'].prompt = '外部新改的提示词'; // 外部改版 v1 → v2
  await f.generate({ inputs: { duration: 8 } }, ['gen-b']); // B 基于 v2
  const [, b] = f.gen.candidates('ep10', 'shot-01');
  await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: b.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true });
  // 撤回 B 会恢复 v1 的 A：被撤回项是 v2，但恢复目标已跨版本
  await failsWith(f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01',
    baseVersion: shotVersion(f.shot()), confirmed: true }), 'STALE');
  const state = f.gen.adoption('ep10', 'shot-01');
  assert.equal(state.current.candidateId, b.candidateId);
  assert.equal(state.current.content.prompt, '外部新改的提示词');
  assert.deepEqual(state.applied.map(entry => entry.candidateId), [a.candidateId, b.candidateId]);
  assert.deepEqual(state.withdrawn, []);
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 2);
});

test('v2 链上撤回 C 可恢复 v2 的 B，继续撤回 B（恢复 v1 的 A）被阻止', async () => {
  const f = fixture();
  await f.generate({ inputs: { prompt: '推近' } }, ['gen-a']); // A 基于 v1
  const [a] = f.gen.candidates('ep10', 'shot-01');
  await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: a.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true });
  f.shots['shot-01'].prompt = '外部新改的提示词'; // 外部改版 v1 → v2
  await f.generate({ inputs: { duration: 8 } }, ['gen-b']); // B 基于 v2
  await f.generate({ inputs: { narration: '新旁白' } }, ['gen-c']); // C 基于 v2
  const [, b, c] = f.gen.candidates('ep10', 'shot-01');
  await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: b.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true });
  await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: c.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true });
  // 撤回 C：恢复目标 B 是 v2，允许
  const w1 = await f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01',
    baseVersion: shotVersion(f.shot()), confirmed: true });
  assert.equal(w1.withdrawn.candidateId, c.candidateId);
  assert.equal(w1.current.candidateId, b.candidateId);
  assert.equal(w1.current.candidateBaseVersion, shotVersion(f.shot()));
  // 继续撤回 B：恢复目标 A 是 v1，阻止
  await failsWith(f.gen.withdraw({ projectId: 'ep10', shotId: 'shot-01',
    baseVersion: shotVersion(f.shot()), confirmed: true }), 'STALE');
  const state = f.gen.adoption('ep10', 'shot-01');
  assert.equal(state.current.candidateId, b.candidateId);
  assert.deepEqual(state.applied.map(entry => entry.candidateId), [a.candidateId, b.candidateId]);
  assert.deepEqual(state.withdrawn.map(entry => entry.candidateId), [c.candidateId]);
  assert.equal(f.gen.candidates('ep10', 'shot-01').length, 3);
});

test('adopt 在途篡改请求对象不影响已验证参数', async () => {
  const f = fixture();
  await f.generate({}, ['gen-a']);
  const [c1] = f.gen.candidates('ep10', 'shot-01');
  const req = { projectId: 'ep10', shotId: 'shot-01', candidateId: c1.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true };
  f.beforeShotRead = () => { req.candidateId = 'swapped'; };
  const adopt1 = await f.gen.adopt(req);
  assert.equal(adopt1.after.candidateId, c1.candidateId);
  assert.equal(adopt1.after.videoRef, 'gen-a');
});

test('withdraw 在途篡改版本号不影响已验证参数', async () => {
  const f = fixture();
  await f.generate({ inputs: { prompt: '推近' } }, ['gen-a']);
  const [c1] = f.gen.candidates('ep10', 'shot-01');
  await f.gen.adopt({ projectId: 'ep10', shotId: 'shot-01', candidateId: c1.candidateId,
    baseVersion: shotVersion(f.shot()), confirmed: true });
  const req = { projectId: 'ep10', shotId: 'shot-01', baseVersion: shotVersion(f.shot()), confirmed: true };
  f.beforeShotRead = () => { req.baseVersion = 'tampered'; };
  const w = await f.gen.withdraw(req);
  assert.equal(w.withdrawn.candidateId, c1.candidateId);
  assert.equal(f.gen.adoption('ep10', 'shot-01').current, null);
});

test('同号同参不同字段顺序返回原单，不算异参冲突', async () => {
  const f = fixture();
  const p1 = await f.gen.preview(f.request({ clientKey: 'click-1', inputs: { prompt: '推近', duration: 6 } }));
  const p2 = await f.gen.preview(f.request({ clientKey: 'click-1', inputs: { duration: 6, prompt: '推近' } }));
  assert.deepEqual(p1.diff, p2.diff);
  const order = await f.gen.confirm({ previewId: p1.previewId, confirmed: true });
  const replay = await f.gen.confirm({ previewId: p2.previewId, confirmed: true });
  assert.equal(replay.orderId, order.orderId);
  assert.equal(f.executor.calls.submit.length, 1);
});
