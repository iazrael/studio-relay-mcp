// 任务中心（第二批 · 只读）的临时目录验证：任务列表/筛选/详情/槽位接口、
// 脱敏（私有执行内部与长文本）、缺库 503、静态三件套、只读不落盘，
// 以及恢复分类与 src/queue.mjs 语义一致（held 原号重提、download_queued 属进行中、
// download_held 容量阻塞、canRetry 同口径）和超过 limit 截断后的筛选/搜索一致性。
// 契约见 docs/实施/制作工作台.md 第二批。测试库写在临时目录，绝不触碰生产 .studio/relay.sqlite。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createWorkbench as realWorkbench } from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});
import {mockMcp,offlineMcp} from './mcp-fixture.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

// 被 workbench-tasks-ui.test.mjs 导入时只取装置不重复注册用例
const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
const defineTest = isMain ? test : (name, fn) => { void name; void fn; };

const LONG_PROMPT = '长'.repeat(700);                       // 超过 600 截断阈值的提示词
const SECRET_EPOCH = 'epoch-secret-abc';                    // 只应出现 sha256 前 12 位
const CAP_SECRET = 'cap-secret-xyz';                        // TabCapacity 阻塞详情，不应外泄原始键
const FILLER_COUNT = 2010;                                  // 让任务总数超过默认 limit=2000

// UI 测试（workbench-tasks-ui.test.mjs）复用同一套临时库与服务装置
// Frozen baseline public responses, never the MCP database. Large synthetic
// filler rows exercise paging controls without consulting any generation service.
export async function seedTaskDb(root) {
  const frozen=JSON.parse(await readFile(new URL('./task-wire-fixture.json',import.meta.url),'utf8'));
  const rows=new Map(Object.values(frozen.details).map(r=>[r.id,r]));
  for(let i=0;i<FILLER_COUNT;i++){
    const id='filler-'+String(i).padStart(4,'0');
    rows.set(id,{id,kind:'draw',args:{request_id:id,prompt:'f'},state:'blocked',recovery:'resubmit',created:new Date(Date.UTC(2026,11,15,0,i)).toISOString(),result:null});
  }
  const state={...frozen,rows,running:false,root};
  const mcp=mockMcp(()=>state),snapshot=()=>JSON.stringify([...rows.values()]);
  return {mcp,snapshot,bytes:snapshot()};
}

export async function makeWeb(base) {
  const web = join(base, 'web');
  await mkdir(web, { recursive: true });
  await mkdir(join(base, 'projects'), { recursive: true });
  await writeFile(join(web, 'index.html'), '<!doctype html>工作台');
  await writeFile(join(web, 'app.js'), 'console.log(1)');
  await writeFile(join(web, 'style.css'), 'body{}');
  await writeFile(join(web, 'tasks.html'), '<!doctype html>任务中心');
  await writeFile(join(web, 'tasks.js'), 'console.log(2)');
  await writeFile(join(web, 'tasks.css'), 'body{}');
  return web;
}

export async function withServer(base, mcp, run) {
  const workbench = createWorkbench({
    projectsRoot: join(base, 'projects'),
    staticDir: join(base, 'web'),
    mcp,
    port: 0,
    host: '127.0.0.1',
  });
  await workbench.start();
  const origin = `http://127.0.0.1:${workbench.server.address().port}`;
  try {
    return await run(origin, workbench);
  } finally {
    await workbench.close();
  }
}

const rawRequest = (port, path, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path, method, headers }, res => {
    const chunks = [];
    res.on('data', chunk => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  req.on('error', reject);
  req.end();
});

const TOTAL = 12 + FILLER_COUNT;                            // 12 条具名 + filler


defineTest('任务列表：最新在前、截断说明、分类计数、字段收敛与脱敏', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-tasks-'));
  const web = await makeWeb(base);
  const { mcp, bytes, snapshot } = await seedTaskDb(join(base, 'studio'));
  await withServer(base, mcp, async origin => {
    const res = await fetch(`${origin}/api/tasks`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, TOTAL);
    assert.equal(body.tasks.length, 1000);                   // 默认 limit=1000
    assert.equal(body.truncated, true);
    assert.equal(body.tasks[0].id, 't-complete');
    const ids = new Set(body.tasks.map(task => task.id));
    // 旧待核对任务排在截断之外：默认列表取不到
    for (const stale of ['t-review-proof', 't-review-noproof', 't-review-video', 't-trim-bad', 't-trim-good']) {
      assert.ok(!ids.has(stale), `默认列表不含 ${stale}`);
    }
    for (const task of body.tasks) {
      assert.deepEqual(Object.keys(task).sort(), [
        'created', 'downloadRetryable', 'error', 'id', 'kind', 'kindLabel', 'recovery', 'recoveryLabel', 'state',
      ]);
    }
    assert.deepEqual(body.counts, {
      blocked: FILLER_COUNT + 1, complete: 1, download_held: 1, download_queued: 1,
      held: 2, submitted: 1, uncertain: 5,
    });
    // 与 queue 语义一致：download_queued 属进行中，held 两条都是挂起
    assert.deepEqual(body.classCounts, {
      review: 5, download: 1, resubmit: FILLER_COUNT + 1, resume: 2, active: 2, done: 1,
    });
    const byId = Object.fromEntries(body.tasks.map(task => [task.id, task]));
    assert.equal(byId['t-download'].recovery, 'download');
    assert.equal(byId['t-blocked'].recovery, 'resubmit');
    assert.equal(byId['t-held'].recovery, 'resume');
    assert.equal(byId['t-held-capacity'].recovery, 'resume');
    assert.equal(byId['t-complete'].recovery, 'done');
    // 脱敏：列表不含结果、内部键值、原始实例号与完整长文本
    const text = JSON.stringify(body);
    assert.ok(!text.includes('browserResult'), '列表不暴露 browserResult');
    assert.ok(!text.includes(SECRET_EPOCH), '列表不暴露原始实例号');
    assert.ok(!text.includes(CAP_SECRET), '列表不暴露容量阻塞详情');
    assert.ok(!text.includes(LONG_PROMPT), '长提示词已截断');
    assert.match(byId['t-blocked'].error, /已截断/);
    // 元信息：来源、读取时间、服务状态
    assert.match(body.meta.source, /relay\.sqlite$/);
    assert.equal(body.meta.serviceRunning, false);
    assert.ok(!Number.isNaN(Date.parse(body.meta.readAt)));
    // 只读：一轮请求后任务库字节不变
    assert.equal(snapshot(),bytes,'查询不改变协议双工记录');
  });
  await rm(base, { recursive: true, force: true });
});

defineTest('筛选：class 与 state 双口径可组合，截断后旧任务经筛选仍可达', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-tasks-filter-'));
  const web = await makeWeb(base);
  const { mcp } = await seedTaskDb(join(base, 'studio'));
  await withServer(base, mcp, async origin => {
    const review = await (await fetch(`${origin}/api/tasks?class=review`)).json();
    assert.equal(review.total, 5);
    assert.equal(review.truncated, false);                   // 服务端先筛再截：单类不会被 2000 挤掉
    assert.deepEqual(review.tasks.map(task => task.id), [
      't-trim-good', 't-trim-bad', 't-review-video', 't-review-proof', 't-review-noproof',
    ]);
    const download = await (await fetch(`${origin}/api/tasks?class=download`)).json();
    assert.deepEqual(download.tasks.map(task => task.id), ['t-download']);
    const active = await (await fetch(`${origin}/api/tasks?class=active`)).json();
    assert.deepEqual(active.tasks.map(task => task.id), ['t-dl-queued', 't-legacy']);
    const held = await (await fetch(`${origin}/api/tasks?state=held`)).json();
    assert.deepEqual(held.tasks.map(task => task.id), ['t-held-capacity', 't-held']);
    const dlQueued = await (await fetch(`${origin}/api/tasks?state=download_queued`)).json();
    assert.deepEqual(dlQueued.tasks.map(task => task.id), ['t-dl-queued']);
    const both = await (await fetch(`${origin}/api/tasks?state=uncertain&class=download`)).json();
    assert.equal(both.total, 0);
    assert.equal(both.classCounts.review, 5);                // 计数始终是全局口径
    const limit = await (await fetch(`${origin}/api/tasks?limit=2`)).json();
    assert.equal(limit.total, TOTAL);
    assert.equal(limit.tasks.length, 2);
    assert.equal(limit.truncated, true);
  });
  await rm(base, { recursive: true, force: true });
});

defineTest('搜索：编号子串大小写不敏感，截断外的旧任务可直接搜到', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-tasks-search-'));
  const web = await makeWeb(base);
  const { mcp } = await seedTaskDb(join(base, 'studio'));
  await withServer(base, mcp, async origin => {
    const q = async params => (await (await fetch(`${origin}/api/tasks?${params}`)).json());
    const stale = await q('q=t-review-proof');
    assert.deepEqual(stale.tasks.map(task => task.id), ['t-review-proof']);
    assert.equal(stale.total, 1);
    const upper = await q('q=NOPROOF');
    assert.deepEqual(upper.tasks.map(task => task.id), ['t-review-noproof']);
    const combined = await q('class=review&q=noproof');
    assert.deepEqual(combined.tasks.map(task => task.id), ['t-review-noproof']);
    const filler = await q('q=filler-2009');
    assert.deepEqual(filler.tasks.map(task => task.id), ['filler-2009']);
    const noHit = await q('q=不存在-xyz');
    assert.equal(noHit.total, 0);
  });
  await rm(base, { recursive: true, force: true });
});

defineTest('详情：恢复指引与 queue 语义一致（held 原号重提、容量阻塞、补下载口径）', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-tasks-detail-'));
  const web = await makeWeb(base);
  const { mcp } = await seedTaskDb(join(base, 'studio'));
  await withServer(base, mcp, async origin => {
    const proof = await (await fetch(`${origin}/api/tasks/t-review-proof`)).json();
    assert.equal(proof.task.recovery, 'review');
    assert.equal(proof.task.downloadRetryable, true);
    assert.match(proof.task.recoveryHint, /只补下载/);
    assert.match(proof.task.recoveryHint, /不要重新生成/);
    const noproof = await (await fetch(`${origin}/api/tasks/t-review-noproof`)).json();
    assert.equal(noproof.task.downloadRetryable, false);
    assert.match(noproof.task.recoveryHint, /不要用同一编号重发/);
    // flow_video 有凭证即可补下载（queue.canRetry 口径，不要求 clip_id）
    const video = await (await fetch(`${origin}/api/tasks/t-review-video`)).json();
    assert.equal(video.task.downloadRetryable, true);
    // flow_trim 的 proof.kind 必须等于任务 kind，且要有 scene_id 与 revision
    const trimGood = await (await fetch(`${origin}/api/tasks/t-trim-good`)).json();
    assert.equal(trimGood.task.downloadRetryable, true);
    const trimBad = await (await fetch(`${origin}/api/tasks/t-trim-bad`)).json();
    assert.equal(trimBad.task.downloadRetryable, false);
    assert.ok(proof.task.args.prompt.endsWith('…（已截断）'));
    assert.equal(proof.task.result, null);                   // uncertain 无结果可展示
    assert.ok(proof.task.plan.sessionKey, 'draw:named:ep1');
    assert.equal(proof.task.plan.timeoutMs, null);           // plan 缺字段时投影为 null

    const complete = await (await fetch(`${origin}/api/tasks/t-complete`)).json();
    assert.equal(complete.task.plan.timeoutMs, 240000);
    assert.equal(complete.task.result.clip_id, 'clip-1');
    assert.equal(complete.task.result.timings_ms.generate, 5);
    assert.ok(!('browserResult' in complete.task.result), '结果不暴露 browserResult');
    assert.equal(complete.task.slots.length, 1);
    const slot = complete.task.slots[0];
    assert.equal(slot.instance,
      createHash('sha256').update(SECRET_EPOCH).digest('hex').slice(0, 12));
    assert.equal(slot.tool, 'draw');
    assert.equal(slot.jobState, 'complete');
    assert.equal(slot.active, true);
    assert.equal(JSON.stringify(complete).includes(SECRET_EPOCH), false);

    // held：先处理挂起原因，再用原工具、原编号和相同参数重新提交；重启不会自动恢复
    const held = await (await fetch(`${origin}/api/tasks/t-held`)).json();
    assert.equal(held.task.recovery, 'resume');
    assert.match(held.task.recoveryHint, /不会自动恢复/);
    assert.match(held.task.recoveryHint, /重新提交/);
    assert.match(held.task.recoveryHint, /原编号/);
    assert.match(held.task.recoveryHint, /更早的任务|挂起原因/);
    // held 因容量挂起：给出阻塞任务编号
    const heldCap = await (await fetch(`${origin}/api/tasks/t-held-capacity`)).json();
    assert.deepEqual(heldCap.task.blockingRequestIds, ['blocker-9', 'blocker-8']);
    assert.match(heldCap.task.recoveryHint, /容量/);
    assert.match(heldCap.task.recoveryHint, /不会自动恢复/);
    // download_held 因容量挂起：先等容量，再补下载，不重新生成
    const download = await (await fetch(`${origin}/api/tasks/t-download`)).json();
    assert.equal(download.task.recovery, 'download');
    assert.deepEqual(download.task.blockingRequestIds, [CAP_SECRET]);
    assert.match(download.task.recoveryHint, /job_retry_download/);
    assert.match(download.task.recoveryHint, /容量|空出/);
    assert.match(download.task.recoveryHint, /不会重新生成/);
    // download_queued 属进行中：不引导再次补下载
    const dlQueued = await (await fetch(`${origin}/api/tasks/t-dl-queued`)).json();
    assert.equal(dlQueued.task.recovery, 'active');
    assert.ok(!/job_retry_download/.test(dlQueued.task.recoveryHint ?? ''), '不提示再次补下载');
    assert.match(dlQueued.task.recoveryHint ?? '', /补下载/);
    assert.deepEqual(dlQueued.task.slots, []);

    const blocked = await (await fetch(`${origin}/api/tasks/t-blocked`)).json();
    assert.equal(blocked.task.recovery, 'resubmit');
    assert.match(blocked.task.recoveryHint, /新的请求编号/);

    const missing = await fetch(`${origin}/api/tasks/no-such-id`);
    assert.equal(missing.status, 404);
    assert.match((await missing.json()).error, /任务编号/);
    const badEncode = await fetch(`${origin}/api/tasks/%E7%AC`);
    assert.equal(badEncode.status, 400);
    const post = await rawRequest(new URL(origin).port, '/api/tasks', { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, 'GET');
  });
  await rm(base, { recursive: true, force: true });
});

defineTest('分页：offset 截取当前筛选结果，截断外旧任务经翻页可达', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-tasks-page-'));
  const web = await makeWeb(base);
  const { mcp } = await seedTaskDb(join(base, 'studio'));
  await withServer(base, mcp, async origin => {
    const q = async params => (await (await fetch(`${origin}/api/tasks?${params}`)).json());
    const first = await q('limit=1000');
    assert.equal(first.tasks.length, 1000);
    assert.equal(first.truncated, true);
    const second = await q('limit=1000&offset=1000');
    assert.equal(second.total, TOTAL);                       // total 不随 offset 变
    assert.equal(second.tasks.length, 1000);
    assert.equal(second.tasks[0].id, 'filler-1016');         // 与首页无缝衔接
    const tail = await q('limit=2000&offset=2017');
    assert.deepEqual(tail.tasks.map(task => task.id), [
      't-trim-good', 't-trim-bad', 't-review-video', 't-review-proof', 't-review-noproof',
    ]);
    const end = await q('limit=1000&offset=2022');
    assert.deepEqual(end.tasks, []);
    assert.equal(end.total, TOTAL);
    // offset 与筛选组合：单类超上限时同样可翻页
    const resubmitPage2 = await q('class=resubmit&limit=2000&offset=2000');
    assert.equal(resubmitPage2.total, FILLER_COUNT + 1);
    assert.equal(resubmitPage2.tasks.length, FILLER_COUNT + 1 - 2000);
    assert.equal(resubmitPage2.tasks[0].id, 'filler-0010');
    assert.equal(resubmitPage2.truncated, false);
    // 非法 offset 按从头开始
    const bad = await q('offset=-3');
    assert.equal(bad.tasks[0].id, 't-complete');
    const junk = await q('offset=abc');
    assert.equal(junk.tasks[0].id, 't-complete');
  });
  await rm(base, { recursive: true, force: true });
});

defineTest('槽位：实例哈希、挂起原因与升级前未决任务', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-tasks-slots-'));
  const web = await makeWeb(base);
  const { mcp } = await seedTaskDb(join(base, 'studio'));
  await withServer(base, mcp, async origin => {
    const res = await fetch(`${origin}/api/slots`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.slots.length, 2);
    const bound = body.slots.find(slot => slot.jobId === 't-complete');
    const stale = body.slots.find(slot => slot.jobId === 't-download');
    assert.ok(bound && stale, '两个槽位都在');
    assert.equal(bound.instance,
      createHash('sha256').update(SECRET_EPOCH).digest('hex').slice(0, 12));
    assert.equal(bound.tool, 'draw');
    assert.equal(bound.active, true);
    assert.equal(bound.jobState, 'complete');
    assert.equal(bound.reason, '仍有依赖此页的任务：t-review-proof');  // 同会话仍有未决任务（tabHold 口径）
    assert.equal(stale.phase, 'unknown');
    assert.match(stale.reason, /人工核对原窗口/);
    assert.deepEqual(body.legacy.map(row => row.request_id), ['t-legacy']);
    assert.match(body.legacy[0].reason, /原独立 Chrome/);
    const text = JSON.stringify(body);
    assert.ok(!text.includes(SECRET_EPOCH), '槽位不暴露原始实例号');
    assert.match(body.meta.source, /relay\.sqlite$/);
  });
  await rm(base, { recursive: true, force: true });
});

defineTest('缺库与占用：任务接口 503 中文说明，不影响静态页面', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-tasks-nodb-'));
  const web = await makeWeb(base);
  const missing = join(base, 'not-yet', 'relay.sqlite');
  await withServer(base, offlineMcp, async origin => {
    const tasks = await fetch(`${origin}/api/tasks`);
    assert.equal(tasks.status, 503);
    assert.match((await tasks.json()).error, /MCP 执行服务未连接/);
    const detail = await fetch(`${origin}/api/tasks/any-id`);
    assert.equal(detail.status, 503);
    const slots = await fetch(`${origin}/api/slots`);
    assert.equal(slots.status, 503);
    assert.match((await slots.json()).error, /MCP 执行服务未连接/);
    const page = await fetch(`${origin}/tasks.html`);
    assert.equal(page.status, 200);
  });
  await rm(base, { recursive: true, force: true });
});

defineTest('静态：任务页三件套按约定类型返回，白名单外仍 404', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-tasks-static-'));
  const web = await makeWeb(base);
  const { mcp } = await seedTaskDb(join(base, 'studio'));
  await withServer(base, mcp, async origin => {
    const port = new URL(origin).port;
    for (const [path, type, snippet] of [
      ['/tasks.html', 'text/html; charset=utf-8', '任务中心'],
      ['/tasks.js', 'text/javascript; charset=utf-8', 'console.log(2)'],
      ['/tasks.css', 'text/css; charset=utf-8', 'body{}'],
    ]) {
      const res = await fetch(origin + path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get('content-type'), type, path);
      assert.ok((await res.text()).includes(snippet), path);
    }
    const head = await rawRequest(port, '/tasks.html', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    const leaked = await fetch(`${origin}/tasks.mjs`);
    assert.equal(leaked.status, 404);
  });
  await rm(base, { recursive: true, force: true });
});
