// 工作台分镜草稿的并发与持久化验证（tools/workbench-draft.mjs，第四批 4A3）：
// 按项目串行化后并发首存/同版两窗口只成功一个、第二实例只读、重启恢复与陈旧锁接管、
// 写入中断保留上一版、断盘 503、关闭释放锁、原工程文件全程不变。
// 全部使用 mkdtemp 临时目录与随机端口，不读写真实 projects/.studio，不派发生成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbench } from '../tools/workbench.mjs';

const ISSUE = '第10期-测试十';
const DRAFT_JSON = {shots: [
  {id: 'shot-01', source: 'assets/a.mp4', start: 0, end: 4},
  {id: 'shot-02', source: 'assets/b.mp4', start: 4, end: 9},
], captions: []};
const PROJECT_JSON = {shots: [
  {id: 'shot-01', start: 0, end: 4, flow: {prompt: '推近', duration_seconds: 5}},
  {id: 'shot-02', start: 4, end: 9},
]};
const PRODUCTION_JSON = {videos: [
  {video_id: 'V01', shot: 'shot-01'},
  {video_id: 'V02', shot: 'shot-02'},
]};

async function makeWorkspace(base) {
  const projects = join(base, 'projects');
  const web = join(base, 'web');
  await mkdir(join(projects, ISSUE, '制作/assets'), {recursive: true});
  await mkdir(web, {recursive: true});
  await writeFile(join(projects, ISSUE, '制作/draft.json'), JSON.stringify(DRAFT_JSON));
  await writeFile(join(projects, ISSUE, '制作/project.json'), JSON.stringify(PROJECT_JSON));
  await writeFile(join(projects, ISSUE, '制作/production.json'), JSON.stringify(PRODUCTION_JSON));
  await writeFile(join(web, 'index.html'), '<!doctype html>工作台');
  return {projects, web};
}

function spawnWorkbench(projectsRoot, webRoot) {
  const workbench = createWorkbench({
    projectsRoot, staticDir: webRoot, dbPath: join(projectsRoot, 'missing-test-db.sqlite'),
    port: 0, host: '127.0.0.1', writeEnabled: true,
  });
  const closed = workbench.start().then(() => `http://127.0.0.1:${workbench.server.address().port}`);
  return {
    ready: closed,
    close: () => workbench.close(),
  };
}

const draftUrl = (origin, id, suffix = '') =>
  `${origin}/api/projects/${encodeURIComponent(id)}/storyboard-draft${suffix}`;
const getDraft = async (origin, id) => {
  const res = await fetch(draftUrl(origin, id));
  return {status: res.status, body: await res.json()};
};
const putDraft = (origin, id, payload) => fetch(draftUrl(origin, id), {
  method: 'PUT', headers: {'Content-Type': 'application/json', Origin: origin}, body: JSON.stringify(payload),
});
const payloadFor = (snapshotBody, narration) => ({
  baseVersion: 0,
  sources: snapshotBody.sources,
  doc: {
    projectId: snapshotBody.storyboard.projectId,
    shots: snapshotBody.storyboard.shots.map((shot, index) => ({
      ...shot, captionTexts: [...shot.captionTexts], referenceIds: [...shot.referenceIds],
      candidateIds: [...shot.candidateIds], narration: index === 0 ? narration : shot.narration,
    })),
    warnings: [...snapshotBody.storyboard.warnings],
  },
});
// 以已落盘草稿为基础的再存载荷（baseVersion>0 不带 sources 回执）
const nextPayload = (draftBody, version, narration) => ({
  baseVersion: version,
  doc: {
    ...draftBody.draft,
    shots: draftBody.draft.shots.map((shot, index) => ({
      ...shot, captionTexts: [...shot.captionTexts], referenceIds: [...shot.referenceIds],
      candidateIds: [...shot.candidateIds], narration: index === 0 ? narration : shot.narration,
    })),
  },
});
const readDiskDraft = projects =>
  readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8').then(JSON.parse);
const noAbsolutePaths = (body, base) =>
  assert.ok(!JSON.stringify(body).includes(base), '错误响应不得包含服务器绝对路径');

test('并发首存：携带同一 baseVersion 0 的多个保存只有一个成功，其余 409', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-race1-'));
  const {projects, web} = await makeWorkspace(base);
  const instance = spawnWorkbench(projects, web);
  const origin = await instance.ready;
  try {
    const snapshot = await getDraft(origin, ISSUE);
    const racers = ['甲窗口', '乙窗口', '丙窗口'].map(narration => putDraft(origin, ISSUE, payloadFor(snapshot.body, narration)));
    const results = await Promise.all(racers.map(res => res.then(async r => ({status: r.status, body: await r.json()}))));
    const winners = results.filter(r => r.status === 200);
    assert.equal(winners.length, 1, '并发首存只成功一个');
    assert.equal(winners[0].body.version, 1);
    for (const loser of results.filter(r => r.status === 409)) {
      assert.equal(loser.body.currentVersion, 1, '败者拿到当前磁盘版本');
      noAbsolutePaths(loser.body, base);
    }
    const disk = await readDiskDraft(projects);
    assert.equal(disk.version, 1);
    assert.equal(winners[0].body.draft.shots[0].narration, disk.doc.shots[0].narration, '磁盘内容与胜者一致');
    const files = await readdir(join(projects, ISSUE, '制作'));
    assert.deepEqual(files.filter(name => name.includes('.tmp')), [], '无临时文件残留');
  } finally {
    await instance.close();
  }
  const finalDisk = JSON.parse(await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8'));
  assert.equal(finalDisk.version, 1, '结束后磁盘仍是 v1');
  await rm(base, {recursive: true, force: true});
});

test('同版两窗口：并发携带同一 baseVersion 的再存只成功一个，败者 409 后磁盘可续存', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-race2-'));
  const {projects, web} = await makeWorkspace(base);
  const instance = spawnWorkbench(projects, web);
  const origin = await instance.ready;
  try {
    const snapshot = await getDraft(origin, ISSUE);
    assert.equal((await putDraft(origin, ISSUE, payloadFor(snapshot.body, '基线'))).status, 200);
    const shown = await getDraft(origin, ISSUE);
    const racers = ['甲窗口改', '乙窗口改'].map(narration => putDraft(origin, ISSUE, nextPayload(shown.body, shown.body.version, narration)));
    const results = await Promise.all(racers.map(res => res.then(async r => ({status: r.status, body: await r.json()}))));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409], '同版并发只成功一个');
    const loser = results.find(r => r.status === 409);
    assert.equal(loser.body.currentVersion, 2);
    // 败者按提示重读后可基于新版本续存
    const fresh = await getDraft(origin, ISSUE);
    const retry = await putDraft(origin, ISSUE, nextPayload(fresh.body, fresh.body.version, '乙窗口改'));
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).version, 3);
  } finally {
    await instance.close();
  }
  await rm(base, {recursive: true, force: true});
});

test('双实例单写者：第二个实例 PUT 403 只读，前者关闭后锁释放、后者可接管写入', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-writer-'));
  const {projects, web} = await makeWorkspace(base);
  const first = spawnWorkbench(projects, web);
  const second = spawnWorkbench(projects, web);
  const originA = await first.ready;
  const originB = await second.ready;
  try {
    const snapshot = await getDraft(originA, ISSUE);
    assert.equal((await putDraft(originA, ISSUE, payloadFor(snapshot.body, 'A 写入'))).status, 200, 'A 首存成功并持有写权');
    const files = await readdir(join(projects, ISSUE, '制作'));
    assert.deepEqual(files.filter(name => name.startsWith('workbench')).sort(),
      ['workbench-draft.json', 'workbench-draft.lock'], '仅草稿与写锁两个新文件');

    const putB = await putDraft(originB, ISSUE, payloadFor(snapshot.body, 'B 偷写'));
    assert.equal(putB.status, 403, 'B 取不到写锁');
    const putBody = await putB.json();
    assert.match(putBody.error, /另一实例|只读/);
    assert.deepEqual(putBody.writable, {enabled: false, reason: 'write_locked'});
    noAbsolutePaths(putBody, base);
    const readB = await getDraft(originB, ISSUE);
    assert.equal(readB.status, 200, 'B 仍可只读草稿');
    assert.deepEqual(readB.body.writable, {enabled: false, reason: 'write_locked'});
    const unlockB = await fetch(draftUrl(originB, ISSUE, '/unlock'), {
      method: 'POST', headers: {'Content-Type': 'application/json', Origin: originB},
      body: JSON.stringify({shotId: 'shot-01', baseVersion: 1, confirmed: true}),
    });
    assert.equal(unlockB.status, 403, 'B 的解锁同样 403');

    await first.close(); // A 关闭释放锁
    await assert.rejects(() => readFile(join(projects, ISSUE, '制作', 'workbench-draft.lock')), '关闭后锁文件已释放');
    const shownB = await getDraft(originB, ISSUE);
    assert.deepEqual(shownB.body.writable, {enabled: true, reason: null}, '锁释放后 B 可写');
    const retryB = await putDraft(originB, ISSUE, nextPayload(shownB.body, shownB.body.version, 'B 接管写入'));
    assert.equal(retryB.status, 200);
    assert.equal((await retryB.json()).version, 2);
  } finally {
    await first.close();
    await second.close();
  }
  await rm(base, {recursive: true, force: true});
});

test('重启恢复：草稿跨实例持久；陈旧写锁（持有进程已死）被新实例安全接管', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-restart-'));
  const {projects, web} = await makeWorkspace(base);
  const lockPath = join(projects, ISSUE, '制作', 'workbench-draft.lock');
  const first = spawnWorkbench(projects, web);
  const originA = await first.ready;
  const snapshot = await getDraft(originA, ISSUE);
  assert.equal((await putDraft(originA, ISSUE, payloadFor(snapshot.body, '重启前'))).status, 200);
  await first.close();

  // 伪造陈旧锁：持有进程已退出
  const deadPid = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', '']);
    child.on('exit', () => resolve(child.pid));
    child.on('error', reject);
  });
  await writeFile(lockPath, JSON.stringify({pid: deadPid, token: 'stale-lock', at: '2026-12-31T00:00:00.000Z'}));

  const second = spawnWorkbench(projects, web);
  const originB = await second.ready;
  try {
    const shown = await getDraft(originB, ISSUE);
    assert.equal(shown.status, 200, '重启后草稿从磁盘恢复');
    assert.equal(shown.body.version, 1);
    assert.equal(shown.body.draft.shots[0].narration, '重启前');
    assert.deepEqual(shown.body.writable, {enabled: true, reason: null}, '死进程锁视为可接管');
    const retry = await putDraft(originB, ISSUE, nextPayload(shown.body, shown.body.version, '重启后'));
    assert.equal(retry.status, 200, '陈旧锁接管后可写');
    assert.equal((await retry.json()).version, 2);
    const lock = JSON.parse(await readFile(lockPath, 'utf8'));
    assert.equal(lock.pid, process.pid, '接管后锁记录当前进程');
    const disk = await readDiskDraft(projects);
    assert.equal(disk.version, 2);
    assert.equal(disk.doc.shots[0].narration, '重启后');
  } finally {
    await second.close();
  }
  await rm(base, {recursive: true, force: true});
});

test('写入中断：目录不可写时保存失败保留上一版，无临时文件残留；恢复后可续存', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-crash-'));
  const {projects, web} = await makeWorkspace(base);
  const productionDir = join(projects, ISSUE, '制作');
  const instance = spawnWorkbench(projects, web);
  const origin = await instance.ready;
  try {
    const snapshot = await getDraft(origin, ISSUE);
    assert.equal((await putDraft(origin, ISSUE, payloadFor(snapshot.body, '中断前'))).status, 200);
    const beforeDisk = await readFile(join(productionDir, 'workbench-draft.json'));
    await chmod(productionDir, 0o555); // 模拟只读盘/权限收窄导致的写入中断
    const shown = await getDraft(origin, ISSUE);
    const blocked = await putDraft(origin, ISSUE, nextPayload(shown.body, shown.body.version, '中断时'));
    assert.equal(blocked.status, 503, '写入失败按服务不可用返回');
    const blockedBody = await blocked.json();
    assert.match(blockedBody.error, /保存失败|暂不可写/);
    noAbsolutePaths(blockedBody, base);
    await chmod(productionDir, 0o755);
    assert.deepEqual(await readFile(join(productionDir, 'workbench-draft.json')), beforeDisk, '失败保留上一版');
    const files = await readdir(productionDir);
    assert.deepEqual(files.filter(name => name.includes('.tmp') || name.endsWith('.tmp')), [], '无半截文件残留');
    const after = await putDraft(origin, ISSUE, nextPayload(shown.body, shown.body.version, '恢复后'));
    assert.equal(after.status, 200, '恢复可写后续存成功');
    assert.equal((await after.json()).version, 2);
  } finally {
    await instance.close();
  }
  await rm(base, {recursive: true, force: true});
});

test('断盘：projects 根链接悬空时草稿读写都 503 提示重连', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-offline-'));
  const volume = join(base, 'volume');
  const projects = join(base, 'projects');
  const web = join(base, 'web');
  await mkdir(join(volume, ISSUE, '制作/assets'), {recursive: true});
  await mkdir(web, {recursive: true});
  await writeFile(join(volume, ISSUE, '制作/draft.json'), JSON.stringify(DRAFT_JSON));
  await writeFile(join(volume, ISSUE, '制作/project.json'), JSON.stringify(PROJECT_JSON));
  await writeFile(join(volume, ISSUE, '制作/production.json'), JSON.stringify(PRODUCTION_JSON));
  await writeFile(join(web, 'index.html'), '<!doctype html>工作台');
  await symlink(volume, projects);
  const instance = spawnWorkbench(projects, web);
  const origin = await instance.ready;
  try {
    const snapshot = await getDraft(origin, ISSUE);
    assert.equal(snapshot.status, 404);
    assert.equal((await putDraft(origin, ISSUE, payloadFor(snapshot.body, '断盘前'))).status, 200);
    await rm(volume, {recursive: true, force: true}); // 模拟拔盘
    const gone = await getDraft(origin, ISSUE);
    assert.equal(gone.status, 503);
    assert.match(gone.body.error, /外接盘|重新连接/);
    const put = await putDraft(origin, ISSUE, payloadFor(snapshot.body, '断盘时'));
    assert.equal(put.status, 503);
  } finally {
    await instance.close();
  }
  await rm(base, {recursive: true, force: true});
});
