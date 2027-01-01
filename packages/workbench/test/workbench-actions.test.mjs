import {workbenchExecutor} from '@studio-relay/mcp/workbench-port';
import {testFor} from './suite-profile.mjs';
const test=testFor('unit'), integrationTest=testFor('workbench');
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobQueue } from '../../mcp/src/queue.mjs';
import { createWorkbench } from '../server/workbench.mjs';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-action-'));
  const data = join(dir, 'data'), projects = join(dir, 'projects');
  await mkdir(data); await mkdir(join(projects, '第01期-测试'), { recursive: true });
  const queue = new JobQueue(data, {});
  queue.schedule = () => {}; // no browser or generation in tests
  const insert = queue.db.db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)');
  const job = (id, kind, state, result = {}, args = { request_id: id }) => insert.run(id, kind, JSON.stringify(args), JSON.stringify({ sessionKey: kind + ':test', options: {} }), state, JSON.stringify(result), null, '2026-01-01');
  let owner = queue;
  const app = createWorkbench({ projectsRoot: projects, dbPath: join(data, 'relay.sqlite'), port: 0, executor: workbenchExecutor(() => owner) });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = (id, body, headers = {}) => fetch(`${base}/api/tasks/${id}/actions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body) });
  t.after(async () => { await app.close(); await queue.close(); await rm(dir, { recursive: true, force: true }); });
  return { data, projects, queue, job, base, post, disconnect: () => { owner = undefined; } };
}

test('原单核对两步、并发重复、过期指纹和只读降级', async t => {
  const { queue, job, base, post, disconnect } = await setup(t);
  job('draw1', 'draw', 'uncertain', { pending: { marker: 'old' } });
  let unblock, entered;
  const started = new Promise(resolve => { entered = resolve; });
  queue.studio.inspectStudio = async () => { entered(); await new Promise(resolve => { unblock = resolve; }); return { resultIndex: 1 }; };
  const first = post('draw1', { action: 'studio_reconcile', confirmed: true });
  await started;
  assert.equal((await post('draw1', { action: 'studio_reconcile', confirmed: true })).status, 409);
  unblock();
  const fingerprint = (await (await first).json()).fingerprint;
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  queue.studio.inspectStudio = async () => ({ resultIndex: 2 });
  const stale = await post('draw1', { action: 'studio_reconcile', confirmed: true, fingerprint });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'RECONCILE_CHANGED');
  assert.equal(queue.db.get('draw1').state, 'uncertain');
  queue.studio.inspectStudio = async () => ({ resultIndex: 1 });
  assert.equal((await post('draw1', { action: 'studio_reconcile', confirmed: true, fingerprint })).status, 200);
  assert.equal(queue.db.get('draw1').state, 'download_queued');
  assert.equal((await post('draw1', { action: 'studio_reconcile', confirmed: true, fingerprint })).status, 409);
  disconnect();
  assert.deepEqual((await (await fetch(`${base}/api/tasks/draw1`)).json()).task.actions, []);
  assert.equal((await post('draw1', { action: 'resume', confirmed: true })).status, 503);
});

test('原参恢复、Flow 核对与补下载只接受当前状态和固定动作', async t => {
  const { queue, job, base, post } = await setup(t);
  const args = { request_id: 'held1', session: 's', prompt: 'original' };
  job('held1', 'discuss', 'held', {}, args);
  job('flow1', 'flow_video', 'uncertain', { browserResult: { tag: 'original', before: [] } });
  job('down1', 'tts', 'download_held', { browserResult: { proof: true } });
  job('flow2', 'flow_image', 'uncertain', { browserResult: { kind: 'flow_image', image_id: 'img' } });
  job('flow3', 'flow_video', 'complete', { path: join(queue.studio.root, 'missing.mp4'), bytes: 123, browserResult: { clip_id: 'clip' } });
  job('paused1', 'discuss', 'held');
  queue.paused.set('AI Studio', 'paused');
  assert.deepEqual((await (await fetch(`${base}/api/tasks/paused1`)).json()).task.actions, []);
  assert.equal((await post('paused1', { action: 'resume', confirmed: true })).status, 409);
  queue.paused.clear();
  assert.deepEqual((await (await fetch(`${base}/api/tasks/held1`)).json()).task.actions, ['resume']);
  assert.equal((await post('held1', { action: 'resume', confirmed: true })).status, 200);
  assert.equal(queue.db.get('held1').state, 'queued');
  assert.deepEqual(JSON.parse(queue.db.get('held1').args), args);
  assert.equal((await post('held1', { action: 'resume', confirmed: true })).status, 409);
  assert.equal((await post('flow1', { action: 'flow_reconcile', confirmed: true })).status, 200);
  assert.equal(queue.db.get('flow1').state, 'download_queued');
  assert.equal((await post('down1', { action: 'job_retry_download', confirmed: true })).status, 200);
  assert.equal(queue.db.get('down1').state, 'download_queued');
  assert.equal((await post('flow2', { action: 'flow_download', confirmed: true })).status, 200);
  assert.equal(queue.db.get('flow2').state, 'download_queued');
  assert.equal((await post('flow3', { action: 'flow_download', confirmed: true })).status, 200);
  assert.equal(queue.db.get('flow3').state, 'download_queued');
  assert.equal((await fetch(`${base}/api/tasks/held1/actions`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  assert.equal((await fetch(`${base}/api/tasks/held1/actions`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: Buffer.from([0xff]) })).status, 400);
  assert.equal((await fetch(`${base}/api/tasks/held1/actions`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: 'x'.repeat(4097) })).status, 413);
  for (const body of [{ action: 'resume' }, { action: 'arbitrary', confirmed: true }, { action: 'resume', confirmed: true, path: '/tmp/x' }, { action: 'resume', confirmed: true, fingerprint: 'a'.repeat(64) }]) assert.equal((await post('held1', body)).status, 400);
  assert.equal((await post('held1', { action: 'resume', confirmed: true }, { Origin: 'http://example.com' })).status, 403);
  assert.equal((await post('held1', { action: 'resume', confirmed: true }, { 'Content-Type': 'text/plain' })).status, 415);
});

test('素材仅按明确路径和参考任务编号关联，不按名称猜测', async t => {
  const { projects, job, base } = await setup(t);
  const project = join(projects, '第01期-测试');
  const file = join(project, 'result.png');
  await writeFile(file, 'result'); await writeFile(join(project, 'same.png'), 'other');
  job('source', 'draw', 'complete', { path: file, format: 'png' });
  job('reference', 'draw', 'held', {}, { request_id: 'reference', reference_jobs: ['source'], references: ['same.png'] });
  const detail = (await (await fetch(`${base}/api/tasks/source`)).json()).task;
  assert.equal(detail.media.length, 1); assert.equal(detail.media[0].role, 'result');
  const referenced = (await (await fetch(`${base}/api/tasks/reference`)).json()).task;
  assert.equal(referenced.media.length, 1); assert.equal(referenced.media[0].role, 'reference');
  const assets = (await (await fetch(`${base}/api/projects/${encodeURIComponent('第01期-测试')}/assets`)).json()).assets;
  assert.deepEqual(assets.find(a => a.name === 'result.png').taskIds.sort(), ['reference', 'source']);
  assert.deepEqual(assets.find(a => a.name === 'same.png').taskIds, []);
});

test('项目副本按内容关联产物和输入，跳过同名同大小异内容文件，替换后失效', async t => {
  const { projects, data, job, base } = await setup(t);
  const project = join(projects, '第01期-测试');
  for (const dir of ['outputs', 'inputs']) await mkdir(join(data, dir));
  const file = join(data, 'outputs', 'out.png');
  await writeFile(file, 'data');
  await writeFile(join(data, 'inputs', 'ref.png'), 'data');
  await writeFile(join(project, 'out.png'), 'fake');
  const copy = join(project, 'renamed.png');
  await writeFile(copy, 'data');
  job('out', 'draw', 'complete', { path: file, bytes: 4 });
  job('use', 'draw', 'held', {}, { request_id: 'use', references: ['ref.png'] });
  const list = async () => (await (await fetch(base+'/api/projects/'+encodeURIComponent('第01期-测试')+'/assets')).json()).assets;
  assert.deepEqual((await list()).map(a => a.taskIds.sort()), [[], ['out', 'use']]);
  assert.equal((await (await fetch(base+'/api/tasks/out')).json()).task.media[0].name, 'renamed.png');
  await writeFile(copy, 'else');
  assert.deepEqual((await list()).map(a => a.taskIds), [[], []]);
});

integrationTest('工作台联调：真实页面两步确认后仅在原队列安排补下载', async t => {
  const { chromium } = await import('playwright');
  const { queue, job, base } = await setup(t);
  job('inspect1', 'draw', 'uncertain', { pending: { marker: 'prior' } });
  queue.studio.inspectStudio = async () => ({ resultIndex: 3 });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(base + '/tasks.html');
    await page.click('.task-row[data-id="inspect1"]');
    await page.click('[data-action="studio_reconcile"]');
    await page.click('#action-dialog-confirm');
    await page.locator('#action-dialog-fingerprint code').waitFor();
    assert.equal(queue.db.get('inspect1').state, 'uncertain');
    await page.click('#action-dialog-confirm');
    await page.locator('.action-status--ok').waitFor();
    assert.equal(queue.db.get('inspect1').state, 'download_queued');
    assert.equal(queue.db.db.prepare('SELECT COUNT(*) n FROM jobs').get().n, 1);
  } finally {
    await browser.close();
  }
});
