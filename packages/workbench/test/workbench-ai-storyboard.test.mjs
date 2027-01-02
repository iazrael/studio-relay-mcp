// 4AI1 隔离演示服务端测试（tools/workbench-ai-storyboard-demo.mjs）。
// 覆盖：临时样例工程与只读接口、AI 快照（别名/草稿优先/来源重建）、建议全流程
// （202 → ready → 三条差异 before 来自当前镜头）、模拟镜头变化 → stale、草稿首存后
// 快照改读草稿、磁盘再变化 → 旧单 stale、额度暂停、入参拒绝、来源文件字节不变、
// 写开关不外泄、close 后清理临时目录与写锁。全程只写演示自建临时目录。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createStoryboardDemo, DEMO_ALIAS, DEMO_ISSUE } from '../backend/workbench-ai-storyboard-demo.mjs';

const ISSUE = DEMO_ISSUE;
const draftUrl = origin => `${origin}/api/projects/${encodeURIComponent(ISSUE)}/storyboard-draft`;
const SOURCE_FILES = ['draft.json', 'project.json', 'production.json'];

async function snapshotSources(demoDir) {
  const files = {};
  for (const name of SOURCE_FILES) files[name] = await readFile(join(demoDir, name));
  return files;
}
async function json(res) { return res.json(); }
async function waitState(origin, id, want, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const body = await json(await fetch(`${origin}/api/ai/suggestions/${id}`, { headers: { Origin: origin } }));
    if (body.state === want) return body;
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error(`TIMEOUT: 等待建议状态 ${want}`);
}
const postSuggestion = (origin, body) => fetch(`${origin}/api/ai/suggestions`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: origin },
  body: JSON.stringify(body),
});
const demoShot = async (origin, shot, project = ISSUE) =>
  fetch(`${origin}/api/ai/demo-shot?project=${encodeURIComponent(project)}&shot=${encodeURIComponent(shot)}`,
    { headers: { Origin: origin } });
async function capabilities(origin) {
  return json(await fetch(`${origin}/api/ai/capabilities`, { headers: { Origin: origin } }));
}

test('演示工厂：临时工程可读、快照来自工程文件、静态资源可达、写开关不外泄', async t => {
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  const demo = createStoryboardDemo({staticDir:new URL("../web",import.meta.url).pathname});
  t.after(() => demo.close());
  assert.equal(process.env.STUDIO_WORKBENCH_WRITE, previous, '工厂构造后立即恢复环境变量');
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;

  // 项目与素材接口可达（中文编号经 URL 编码往返），媒体被收录
  const projects = await json(await fetch(`${origin}/api/projects`));
  assert.deepEqual(projects.projects.map(p => p.id), [ISSUE]);
  const assets = await json(await fetch(`${origin}/api/projects/${encodeURIComponent(ISSUE)}/assets`));
  assert.ok(assets.assets.some(a => a.path === '制作/assets/shot-01.png'));

  // 分镜草稿：尚无草稿 → 404 响应 + 版本 0 + 服务端重建快照（6 镜头，shot-02 多候选）
  const draft = await json(await fetch(draftUrl(origin)));
  assert.equal(draft.version, 0);
  assert.equal(draft.draft, null);
  assert.equal(draft.storyboard.shots.length, 6);
  const shot02 = draft.storyboard.shots.find(s => s.id === 'shot-02');
  assert.deepEqual(shot02.candidateIds, ['V02', 'V03']);
  assert.equal(shot02.prompt, '保留奶牛造型，顺光推近');
  assert.equal(draft.writable.enabled, true, '演示进程内开启草稿写入');

  // AI 快照：projectId 是 ASCII 别名，提示词/参考版本来自工程记录
  const snap = await json(await demoShot(origin, 'shot-02'));
  assert.equal(snap.projectId, DEMO_ALIAS);
  assert.equal(snap.shotId, 'shot-02');
  assert.equal(snap.prompt, '保留奶牛造型，顺光推近');
  assert.equal(snap.narration, '');
  assert.equal(snap.locked, false);
  assert.deepEqual(snap.referenceVersions, ['pasture-dawn.png']);
  assert.match(snap.baseVersion, /^[a-f0-9]{64}$/);

  // 静态白名单：面板模块可达，服务入口模块不公开
  const module = await fetch(`${origin}/storyboard-ai.js`);
  assert.equal(module.status, 200);
  assert.equal(module.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal((await fetch(`${origin}/tools/workbench-ai-storyboard-demo.mjs`)).status, 404);
  assert.equal((await fetch(`${origin}/ai.html`)).status, 200, '已有 AI 演示页面保留');
});

test('建议全流程：ready 三条差异 → 模拟镜头变化 stale → 首存草稿改读草稿 → 磁盘再变旧单 stale → 额度暂停', async t => {
  const demo = createStoryboardDemo({staticDir:new URL("../web",import.meta.url).pathname});
  t.after(() => demo.close());
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const before = await snapshotSources(demo.demoDir);

  const caps = await capabilities(origin);
  assert.equal(caps.enabled, true);
  assert.deepEqual(caps.combinations, [{ provider: 'mock', model: 'demo', effort: 'high' }]);

  // ① 发送 → ready：三条建议只改提示词，before 来自当前镜头快照
  const snap = await json(await demoShot(origin, 'shot-02'));
  const created = await postSuggestion(origin, {
    requestId: caps.requestPrefix + 'case-1', projectId: snap.projectId, shotId: snap.shotId,
    baseVersion: snap.baseVersion, intent: '调整景别', provider: 'mock', model: 'demo', effort: 'high', confirmed: true,
  });
  assert.equal(created.status, 202);
  const { id } = await json(created);
  const ready = await waitState(origin, id, 'ready');
  assert.equal(ready.suggestions.length, 3);
  assert.deepEqual([...new Set(ready.suggestions.map(s => s.diff[0].after))].sort(), ['中景', '近景', '远景'].sort());
  for (const item of ready.suggestions) {
    assert.equal(item.diff[0].field, 'prompt');
    assert.equal(item.diff[0].before, '保留奶牛造型，顺光推近');
  }

  // ② 模拟镜头变化 → 详情复核转 stale，建议隐藏；覆盖只存演示内存，文件不动
  const staleRes = await fetch(`${origin}/api/ai/demo-scenario`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ scenario: 'stale', shot: 'shot-02' }),
  });
  assert.equal(staleRes.status, 200);
  const stale = await waitState(origin, id, 'stale');
  assert.equal(stale.suggestions, undefined);
  assert.deepEqual(await snapshotSources(demo.demoDir), before, '模拟镜头变化不写文件');

  // 覆盖后快照变化：旧版本重发被拒，覆盖后的版本可重新发送
  const overridden = await json(await demoShot(origin, 'shot-02'));
  assert.notEqual(overridden.baseVersion, snap.baseVersion);
  assert.match(overridden.prompt, /^模拟镜头已变化/);
  const rejected = await postSuggestion(origin, {
    requestId: caps.requestPrefix + 'case-2', projectId: snap.projectId, shotId: snap.shotId,
    baseVersion: snap.baseVersion, intent: '调整景别', provider: 'mock', model: 'demo', effort: 'high', confirmed: true,
  });
  assert.equal(rejected.status, 409);

  // ③ 首存草稿（改未被覆盖的 shot-01 提示词）→ 快照改读草稿
  const get = await json(await fetch(draftUrl(origin)));
  assert.equal(get.version, 0);
  const doc = {
    projectId: get.storyboard.projectId,
    shots: get.storyboard.shots.map(s => ({ ...s })),
    warnings: [...get.storyboard.warnings],
  };
  doc.shots.find(s => s.id === 'shot-01').prompt = '已保存的新提示词';
  const put = await fetch(draftUrl(origin), {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ baseRevision: 0, sources: get.sources, doc }),
  });
  const saved = await json(put);
  assert.equal(put.status, 200, JSON.stringify(saved));
  assert.equal(saved.version, 1);
  const fromDraft = await json(await demoShot(origin, 'shot-01'));
  assert.equal(fromDraft.prompt, '已保存的新提示词');

  // ④ 新建议基于草稿；磁盘再次变化（保存 v2）后旧单复核转 stale
  const created2 = await postSuggestion(origin, {
    requestId: caps.requestPrefix + 'case-3', projectId: fromDraft.projectId, shotId: 'shot-01',
    baseVersion: fromDraft.baseVersion, intent: '调整景别', provider: 'mock', model: 'demo', effort: 'high', confirmed: true,
  });
  assert.equal(created2.status, 202);
  const { id: id2 } = await json(created2);
  const ready2 = await waitState(origin, id2, 'ready');
  assert.equal(ready2.suggestions[0].diff[0].before, '已保存的新提示词');

  const doc2 = { ...saved.draft, shots: saved.draft.shots.map(s => ({ ...s })) };
  doc2.shots.find(s => s.id === 'shot-01').prompt = '第二版提示词';
  const put2 = await fetch(draftUrl(origin), {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ baseRevision: saved.version, doc: doc2 }),
  });
  assert.equal(put2.status, 200);
  const gone = await waitState(origin, id2, 'stale');
  assert.equal(gone.suggestions, undefined);

  // ⑤ 额度耗尽：能力关闭、quotaState exhausted
  const quotaRes = await fetch(`${origin}/api/ai/demo-scenario`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ scenario: 'quota' }),
  });
  assert.equal(quotaRes.status, 200);
  const paused = await capabilities(origin);
  assert.equal(paused.enabled, false);
  assert.equal(paused.quotaState, 'exhausted');

  // ⑥ 来源文件字节不变；草稿落在临时工程内
  assert.deepEqual(await snapshotSources(demo.demoDir), before);
  assert.ok(existsSync(join(demo.demoDir, 'workbench-draft.json')));
});

test('入参拒绝：demo-shot 未知/错项目/错格式 404，demo-scenario 非法体 400，错误别名的建议 409', async t => {
  const demo = createStoryboardDemo({staticDir:new URL("../web",import.meta.url).pathname});
  t.after(() => demo.close());
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const caps = await capabilities(origin);

  assert.equal((await demoShot(origin, 'shot-99')).status, 404);
  assert.equal((await demoShot(origin, 'shot-01', '第10期-别的期')).status, 404);
  assert.equal((await demoShot(origin, '../etc/passwd')).status, 404);
  assert.equal((await fetch(`${origin}/api/ai/demo-shot?project=${encodeURIComponent(ISSUE)}`, { headers: { Origin: origin } })).status, 404);
  assert.equal((await demoShot(origin, 'shot-01', `${ISSUE}%2F..`)).status, 404);

  const scenario = body => fetch(`${origin}/api/ai/demo-scenario`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body),
  });
  assert.equal((await scenario({ scenario: 'stale' })).status, 400, 'stale 必须带 shot');
  assert.equal((await scenario({ scenario: 'stale', shot: 'shot-01', extra: 1 })).status, 400);
  assert.equal((await scenario({ scenario: 'nope' })).status, 400);
  assert.equal((await scenario({ scenario: 'quota', shot: 'shot-01' })).status, 400, 'quota 不接受额外键');

  // 别名不符 → readShot 返回 null → 服务端按过期拒绝，不派发
  const snap = await json(await demoShot(origin, 'shot-01'));
  const wrong = await postSuggestion(origin, {
    requestId: caps.requestPrefix + 'alias', projectId: 'other-project', shotId: 'shot-01',
    baseVersion: snap.baseVersion, intent: 'x', provider: 'mock', model: 'demo', effort: 'high', confirmed: true,
  });
  assert.equal(wrong.status, 409);
  assert.equal(demo.upstream.calls.submit.length, 0);
});

test('快照绑定磁盘状态：时长/顺序/磁盘版本变化即换版本；损坏草稿不回退原稿', async t => {
  const demo = createStoryboardDemo({staticDir:new URL("../web",import.meta.url).pathname});
  t.after(() => demo.close());
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  const caps = await capabilities(origin);

  // 基线：无草稿（磁盘版本 0），约束里带磁盘版本/时长/顺序指纹
  const snap0 = await json(await demoShot(origin, 'shot-02'));
  assert.match(snap0.constraints.join('，'), /磁盘版本=0/);
  assert.match(snap0.constraints.join('，'), /时长=5/);
  assert.match(snap0.constraints.join('，'), /顺序指纹=[a-f0-9]{16}/);

  // 仅改时长 5→6 首存 v1：baseVersion 必须变化（时长与磁盘版本都被快照绑定）
  const get = await json(await fetch(draftUrl(origin)));
  const doc = {
    projectId: get.storyboard.projectId,
    shots: get.storyboard.shots.map(s => ({ ...s })),
    warnings: [...get.storyboard.warnings],
  };
  doc.shots.find(s => s.id === 'shot-02').duration = 6;
  const put = await fetch(draftUrl(origin), {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ baseRevision: 0, sources: get.sources, doc }),
  });
  const saved1 = await json(put);
  assert.equal(put.status, 200, JSON.stringify(saved1));
  const snap1 = await json(await demoShot(origin, 'shot-02'));
  assert.notEqual(snap1.baseVersion, snap0.baseVersion, '时长与磁盘版本变化必须换快照版本');
  assert.equal(snap1.prompt, snap0.prompt, '提示词未变');
  assert.match(snap1.constraints.join('，'), /磁盘版本=1/);
  assert.match(snap1.constraints.join('，'), /时长=6/);

  // 基于 v1 保存 v2：仅交换 shot-03 与 shot-04 顺序（shot-02 下标不变）→ 顺序绑定仍换版本
  const doc2 = { ...saved1.draft, shots: saved1.draft.shots.map(s => ({ ...s })) };
  const index3 = doc2.shots.findIndex(s => s.id === 'shot-03');
  const index4 = doc2.shots.findIndex(s => s.id === 'shot-04');
  [doc2.shots[index3], doc2.shots[index4]] = [doc2.shots[index4], doc2.shots[index3]];
  const put2 = await fetch(draftUrl(origin), {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ baseRevision: saved1.version, doc: doc2 }),
  });
  const saved2 = await json(put2);
  assert.equal(put2.status, 200, JSON.stringify(saved2));
  const snap2 = await json(await demoShot(origin, 'shot-02'));
  assert.notEqual(snap2.baseVersion, snap1.baseVersion, '其他镜头排序也必须换快照版本');
  assert.match(snap2.constraints.join('，'), /磁盘版本=2/);

  // 草稿损坏（JSON 坏）：AI 快照整体停用，绝不回退到可带入的原稿重建
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(demo.demoDir, 'workbench-draft.json'), '{broken json');
  assert.equal((await demoShot(origin, 'shot-02')).status, 404, '损坏草稿不给快照');
  const broken = await postSuggestion(origin, {
    requestId: caps.requestPrefix + 'broken', projectId: snap2.projectId, shotId: 'shot-02',
    baseVersion: snap2.baseVersion, intent: 'x', provider: 'mock', model: 'demo', effort: 'high', confirmed: true,
  });
  assert.equal(broken.status, 409, '损坏草稿期间拒绝派发');
  assert.equal(demo.upstream.calls.submit.length, 0, '损坏草稿不派发、不回退原稿');
});

test('无真实写入泄漏：演示目录外不新增文件，close 后写锁释放', async t => {
  const demo = createStoryboardDemo({staticDir:new URL("../web",import.meta.url).pathname});
  t.after(() => demo.close());
  await demo.start();
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  // 首存再关闭：写锁文件应随 close 释放，目录里只剩样例与草稿
  const get = await json(await fetch(draftUrl(origin)));
  const put = await fetch(draftUrl(origin), {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({
      baseRevision: 0, sources: get.sources,
      doc: { projectId: get.storyboard.projectId, shots: get.storyboard.shots.map(s => ({ ...s })), warnings: [...get.storyboard.warnings] },
    }),
  });
  assert.equal(put.status, 200);
  await demo.close();
  assert.ok(!existsSync(demo.demoRoot), '临时工程目录已删除');
  const siblings = await readdir(join(demo.demoRoot, '..')).catch(() => []);
  assert.ok(!siblings.includes(DEMO_ISSUE), '上级临时目录不再残留当期目录');
});
