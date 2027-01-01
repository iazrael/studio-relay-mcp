// 工作台分镜草稿的并发与持久化验证（tools/workbench-draft.mjs，第四批 4A3 返工）：
// 按项目串行化后并发首存/同版两窗口只成功一个、第二实例只读、重启恢复与陈旧锁
// 原子接管（rename 到监狱路径互斥）、持锁失效即停止写（不凭内存放行）、写入中断
// 保留上一版、断盘 503、close 先停接单再排空在途写最后释放锁（幂等、无锁泄漏）。
// 全部使用 mkdtemp 临时目录与随机端口；并发接管用两个子进程做确定性验证。
// 不读写真实 projects/.studio，不派发生成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { createWorkbench as realWorkbench } from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'server');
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

// 写开关只在隔离环境里生效：进服务前设 STUDIO_WORKBENCH_WRITE，退出后恢复。
function spawnWorkbench(projectsRoot, webRoot) {
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE = '1';
  const workbench = createWorkbench({
    projectsRoot, staticDir: webRoot, dbPath: join(projectsRoot, 'missing-test-db.sqlite'),
    port: 0, host: '127.0.0.1',
  });
  const ready = workbench.start().then(() => `http://127.0.0.1:${workbench.server.address().port}`);
  return {
    ready,
    close: async () => {
      try { await workbench.close(); }
      finally {
        if (previous === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
        else process.env.STUDIO_WORKBENCH_WRITE = previous;
      }
    },
  };
}

const draftUrl = (origin, id) => `${origin}/api/projects/${encodeURIComponent(id)}/storyboard-draft`;
const getDraft = async (origin, id) => {
  const res = await fetch(draftUrl(origin, id));
  return {status: res.status, body: await res.json()};
};
const putDraft = (origin, id, payload) => fetch(draftUrl(origin, id), {
  method: 'PUT', headers: {'Content-Type': 'application/json', Origin: origin}, body: JSON.stringify(payload),
});
const payloadFor = (snapshotBody, narration) => ({
  baseRevision: 0,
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
// 以已落盘草稿为基础的再存载荷（baseRevision>0 不带 sources 回执）
const nextPayload = (draftBody, version, narration) => ({
  baseRevision: version,
  doc: {
    projectId: draftBody.draft.projectId,
    shots: draftBody.draft.shots.map((shot, index) => ({
      ...shot, captionTexts: [...shot.captionTexts], referenceIds: [...shot.referenceIds],
      candidateIds: [...shot.candidateIds],
      narration: index === 0 && narration !== undefined ? narration : shot.narration,
    })),
    warnings: [...draftBody.draft.warnings],
  },
});
const readDiskDraft = projects =>
  readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8').then(JSON.parse);
const lockPathOf = projects => join(projects, ISSUE, '制作', 'workbench-draft.lock');
const noAbsolutePaths = (body, base) =>
  assert.ok(!JSON.stringify(body).includes(base), '错误响应不得包含服务器绝对路径');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('并发首存：携带同一 baseRevision 0 的多个保存只有一个成功，其余 409', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-race1-'));
  const {projects, web} = await makeWorkspace(base);
  const instance = spawnWorkbench(projects, web);
  const origin = await instance.ready;
  try {
    const snapshot = await getDraft(origin, ISSUE);
    assert.equal(snapshot.status, 404);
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
    assert.deepEqual(files.filter(name => name.includes('.tmp') || name.includes('.jail')), [], '无临时与监狱文件残留');
  } finally {
    await instance.close();
  }
  const finalDisk = JSON.parse(await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8'));
  assert.equal(finalDisk.version, 1, '结束后磁盘仍是 v1');
  await rm(base, {recursive: true, force: true});
});

test('同版两窗口：并发携带同一 baseRevision 的再存只成功一个，败者 409 后可续存', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-race2-'));
  const {projects, web} = await makeWorkspace(base);
  const instance = spawnWorkbench(projects, web);
  const origin = await instance.ready;
  try {
    const snapshot = await getDraft(origin, ISSUE);
    assert.equal((await putDraft(origin, ISSUE, payloadFor(snapshot.body, '基线'))).status, 200);
    const shown = await getDraft(origin, ISSUE);
    const racers = ['甲窗口改', '乙窗口改'].map(narration =>
      putDraft(origin, ISSUE, nextPayload(shown.body, shown.body.version, narration)));
    const results = await Promise.all(racers.map(res => res.then(async r => ({status: r.status, body: await r.json()}))));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409], '同版并发只成功一个');
    const loser = results.find(r => r.status === 409);
    assert.equal(loser.body.currentVersion, 2);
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
    const unlockB = await putDraft(originB, ISSUE, {action: 'unlock', shotId: 'shot-01', confirmed: true, baseRevision: 1});
    assert.equal(unlockB.status, 403, 'B 的解锁同样 403');

    await first.close(); // A 关闭释放锁
    await assert.rejects(() => readFile(lockPathOf(projects)), '关闭后锁文件已释放');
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
  const lockPath = lockPathOf(projects);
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
    assert.deepEqual(files.filter(name => name.includes('.tmp') || name.includes('.jail')), [], '无半截文件残留');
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

test('确定性并发接管：两个进程同时接管死锁，恰好一个成功，另一个只读且无残留', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-takeover-'));
  const {projects, web} = await makeWorkspace(base);
  const lockPath = lockPathOf(projects);
  const deadPid = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', '']);
    child.on('exit', () => resolve(child.pid));
    child.on('error', reject);
  });
  await writeFile(lockPath, JSON.stringify({pid: deadPid, token: 'stale-lock', at: '2026-12-31T00:00:00.000Z'}));

  // 子进程各自完整走 GET 快照 → PUT 首存，同时启动制造接管竞争
  const childScript = `
    (async () => {
      const {createWorkbench} = await import(${JSON.stringify(pathToFileURL(join(SERVER_DIR, 'workbench.mjs')).href)});
      const ws = process.env.WS;
      const wb = createWorkbench({projectsRoot: ws + '/projects', staticDir: ws + '/web',
        dbPath: ws + '/db.sqlite', port: 0, host: '127.0.0.1'});
      await wb.start();
      const origin = 'http://127.0.0.1:' + wb.server.address().port;
      const p = encodeURIComponent(process.env.ISSUE);
      const snapshot = await (await fetch(origin + '/api/projects/' + p + '/storyboard-draft')).json();
      const payload = {baseRevision: 0, sources: snapshot.sources, doc: {
        projectId: snapshot.storyboard.projectId,
        shots: snapshot.storyboard.shots.map(s => ({...s})),
        warnings: [...snapshot.storyboard.warnings]}};
      const res = await fetch(origin + '/api/projects/' + p + '/storyboard-draft', {
        method: 'PUT', headers: {'Content-Type': 'application/json', Origin: origin},
        body: JSON.stringify(payload)});
      const body = await res.json();
      console.log(JSON.stringify({pid: process.pid, status: res.status,
        reason: body.writable ? body.writable.reason : null, version: body.version ?? null}));
      // 不关闭服务：父进程要在子进程仍持锁时读取锁文件，之后由父进程终止
    })().catch(error => { console.log(JSON.stringify({pid: process.pid, error: error.name})); process.exit(1); });
  `;
  const children = [1, 2].map(() => spawn(process.execPath, ['-e', childScript], {
    env: {...process.env, STUDIO_WORKBENCH_WRITE: '1', WS: base, ISSUE},
    stdio: ['ignore', 'pipe', 'inherit'],
  }));
  const killAll = () => { for (const child of children) child.kill('SIGKILL'); };
  let reports;
  try {
    reports = await Promise.all(children.map(child => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('子进程超时未完成')), 30000); // 有界等待
      let out = '';
      child.stdout.on('data', chunk => {
        out += chunk;
        if (!out.includes('\n')) return;
        clearTimeout(timer);
        resolve(JSON.parse(out.trim().split('\n')[0]));
      });
      child.on('exit', code => { clearTimeout(timer); reject(new Error(`子进程提前退出：${code}`)); });
    })));
  } finally {
    // 先读锁断言再终止子进程（SIGKILL 不触发释放逻辑，锁文件保持胜者内容）
    try {
      const winners = reports.filter(report => report.status === 200);
      const losers = reports.filter(report => report.status === 403);
      assert.equal(winners.length, 1, '恰好一个进程接管成功');
      assert.equal(losers.length, 1, '另一个进程只读 403');
      assert.equal(winners[0].version, 1);
      assert.equal(losers[0].reason, 'write_locked');
      const lock = JSON.parse(await readFile(lockPath, 'utf8'));
      assert.equal(lock.pid, winners[0].pid, '锁归胜者');
      const disk = await readDiskDraft(projects);
      assert.equal(disk.version, 1);
      const files = await readdir(join(projects, ISSUE, '制作'));
      assert.deepEqual(files.filter(name => name.includes('.tmp') || name.includes('.jail')), [], '接管不留监狱与临时文件');
    } finally {
      killAll();
      await Promise.all(children.map(child => new Promise(resolve => {
        const timer = setTimeout(resolve, 3000); // 有界等待退出
        child.on('exit', () => { clearTimeout(timer); resolve(); });
      })));
    }
  }
  await rm(base, {recursive: true, force: true});
});

test('持锁失效即停止写：锁文件被外部替换后 PUT 403，删除后可原子重取', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-invaluelock-'));
  const {projects, web} = await makeWorkspace(base);
  const lockPath = lockPathOf(projects);
  const instance = spawnWorkbench(projects, web);
  const origin = await instance.ready;
  try {
    const snapshot = await getDraft(origin, ISSUE);
    assert.equal((await putDraft(origin, ISSUE, payloadFor(snapshot.body, '持锁中'))).status, 200);
    // 锁文件被外部换成别人的内容：不得凭内存里的 heldLocks 继续放行
    await writeFile(lockPath, JSON.stringify({pid: process.pid, token: 'foreign-token', at: '2026-12-31T00:00:00.000Z'}));
    const shown = await getDraft(origin, ISSUE);
    assert.deepEqual(shown.body.writable, {enabled: false, reason: 'write_locked'}, 'GET 也不凭内存放行');
    const blocked = await putDraft(origin, ISSUE, nextPayload(shown.body, shown.body.version, '失效后偷写'));
    assert.equal(blocked.status, 403, '持锁失效后停止写');
    assert.match((await blocked.json()).error, /另一实例|只读/);
    const disk = await readDiskDraft(projects);
    assert.equal(disk.version, 1, '失效期间磁盘不变');

    // 锁被删除＝无人持有：原子重取后可继续写
    await rm(lockPath);
    const recovered = await getDraft(origin, ISSUE);
    assert.deepEqual(recovered.body.writable, {enabled: true, reason: null});
    const retry = await putDraft(origin, ISSUE, nextPayload(recovered.body, recovered.body.version, '重取后'));
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).version, 2);
  } finally {
    await instance.close();
  }
  await rm(base, {recursive: true, force: true});
});

test('在途关闭：close 先停接单，等在途保存结束，最后释放写锁；幂等且重启可用', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-close-'));
  const {projects, web} = await makeWorkspace(base);
  const instance = spawnWorkbench(projects, web);
  const origin = await instance.ready;
  const {port} = new URL(origin);
  const path = draftUrl(origin, ISSUE).slice(origin.length);
  try {
    const snapshot = await getDraft(origin, ISSUE);
    assert.equal((await putDraft(origin, ISSUE, payloadFor(snapshot.body, '关闭前'))).status, 200);

    // 在途 PUT：先发部分请求体，让服务端停在读取阶段（有界等待确认已开始处理）
    const payload = JSON.stringify(nextPayload((await getDraft(origin, ISSUE)).body, 1, '在途保存'));
    let slowStatus = null;
    let slowBody = '';
    const slow = request({host: '127.0.0.1', port, path, method: 'PUT',
      headers: {'Content-Type': 'application/json', Origin: origin,
        'Content-Length': Buffer.byteLength(payload)}}, res => {
      slowStatus = res.statusCode;
      res.on('data', chunk => { slowBody += chunk; });
    });
    slow.on('error', () => {}); // 停单路径下连接可能被销毁，不作为崩溃
    slow.write(payload.slice(0, 10));
    await new Promise(resolve => {
      slow.on('socket', socket => socket.on('connect', resolve));
    });
    await delay(100);

    const closing = instance.close(); // close 先停接单：期间新请求 503 或连接被拒，绝不允许写成功
    const during = await putDraft(origin, ISSUE, payloadFor(snapshot.body, '关闭中偷写'))
      .then(res => res.status)
      .catch(() => 'refused');
    assert.ok(during === 503 || during === 'refused', `关闭期间新请求被拒（得到 ${during}）`);

    slow.end(payload.slice(10)); // 补完在途保存；服务端在 server.close 等待窗口内处理
    await new Promise(resolve => {
      const timer = setInterval(() => { if (slowStatus !== null) { clearInterval(timer); resolve(); } }, 10);
      setTimeout(() => { clearInterval(timer); resolve(); }, 5000); // 有界等待
    });
    assert.ok(slowStatus === null || [200, 503].includes(slowStatus), `在途保存结果 ${slowStatus}`);

    await closing;
    await assert.rejects(() => readFile(lockPathOf(projects)), '关闭完成后写锁已释放');
    const disk = await readDiskDraft(projects);
    // 在途保存要么完成（v2），要么被停单拒绝（v1），磁盘必须与响应一致
    if (slowStatus === 200) {
      assert.equal(disk.version, 2, '在途保存完成落盘');
      assert.equal(disk.doc.shots[0].narration, '在途保存');
    } else {
      assert.equal(disk.version, 1, '在途保存被停单拒绝，磁盘保持 v1');
    }
    await instance.close(); // 幂等：重复调用安全
    const afterClose = await getDraft(origin, ISSUE).then(() => 'ok', error => error.cause?.code ?? error.code ?? 'refused');
    assert.notEqual(afterClose, 'ok', '关闭后不再受理请求');
  } finally {
    await instance.close();
  }

  // 重启：磁盘草稿可读，写锁已释放可继续写
  const second = spawnWorkbench(projects, web);
  const origin2 = await second.ready;
  try {
    const shown = await getDraft(origin2, ISSUE);
    assert.equal(shown.status, 200);
    const version = shown.body.version;
    assert.ok(version === 1 || version === 2, `重启读到磁盘版本 ${version}`);
    assert.deepEqual(shown.body.writable, {enabled: true, reason: null});
    const retry = await putDraft(origin2, ISSUE, nextPayload(shown.body, version, '重启后续存'));
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).version, version + 1);
  } finally {
    await second.close();
  }
  await rm(base, {recursive: true, force: true});
});

// 确定性双写者竞争：磁盘遗留死进程旧锁时，B 显式解锁与 C 同版本保存并发。
// 用 rename 调度钩子把两个实例停在旧代码的竞争窗口上（接管偷锁前 / 草稿落盘前），
// 修复后互斥路径会提前拒绝，钩子不触发、测试不挂起（全部有界等待）。
test('确定性接管竞争：旧锁上并发的同版本解锁与保存只能一个成功', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-mutex-'));
  const {projects, web} = await makeWorkspace(base);
  const lockPath = lockPathOf(projects);
  // 实例 A 保存 v1 并锁定 shot-01，正常关闭
  const first = spawnWorkbench(projects, web);
  const originA = await first.ready;
  const snapshot = await getDraft(originA, ISSUE);
  const lockPayload = payloadFor(snapshot.body, 'A 的基线');
  lockPayload.doc.shots[0].locked = true;
  assert.equal((await putDraft(originA, ISSUE, lockPayload)).status, 200);
  await first.close();
  // 模拟磁盘遗留死进程旧锁
  const deadPid = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', '']);
    child.on('exit', () => resolve(child.pid));
    child.on('error', reject);
  });
  await writeFile(lockPath, JSON.stringify({pid: deadPid, token: 'stale-lock', at: '2026-12-31T00:00:00.000Z'}));

  // rename 调度钩子：一次性截停「接管偷锁」与「草稿落盘」两个点位
  const require = createRequire(import.meta.url);
  const fsp = require('node:fs/promises');
  const realRename = fsp.rename;
  const gate = () => {
    const state = {};
    state.promise = new Promise(resolve => { state.fire = resolve; });
    return state;
  };
  const jailHit = gate(), jailHold = gate();
  const draftHit = gate(), draftHold = gate();
  let jailArmed = true, draftArmed = true;
  fsp.rename = async (src, dest) => {
    const s = String(src), d = String(dest);
    if (jailArmed && s.endsWith('workbench-draft.lock') && d.includes('.jail.')) {
      jailArmed = false; jailHit.fire(); await jailHold.promise;
    } else if (draftArmed && s.endsWith('.tmp') && d.endsWith('workbench-draft.json')) {
      draftArmed = false; draftHit.fire(); await draftHold.promise;
    }
    return realRename(src, dest);
  };
  syncBuiltinESMExports();

  const second = spawnWorkbench(projects, web); // B：解锁
  const third = spawnWorkbench(projects, web);  // C：同版保存
  const originB = await second.ready;
  const originC = await third.ready;
  const bounded = (promise, label, ms = 5000) => Promise.race([
    promise,
    delay(ms).then(() => { throw new Error(`有界等待超时：${label}`); }),
  ]);
  try {
    const unlockPromise = putDraft(originB, ISSUE, {action: 'unlock', shotId: 'shot-01', confirmed: true, baseRevision: 1})
      .then(async res => ({status: res.status, body: await res.json()}));
    unlockPromise.catch(() => {}); // 竞速超时先行结算时不产生未处理拒绝
    await bounded(jailHit.promise, 'B 未到达接管截停点');

    // C：同版本 PUT 原锁定文档（不改内容）；要么到达落盘截停点（旧时序），要么提前被拒（新互斥）
    const savePromise = putDraft(originC, ISSUE, nextPayload((await getDraft(originB, ISSUE)).body, 1))
      .then(async res => ({status: res.status, body: await res.json()}));
    savePromise.catch(() => {});
    const outcome = await new Promise(resolve => {
      const timer = setTimeout(() => resolve({kind: 'timeout'}), 5000);
      savePromise.then(
        r => { clearTimeout(timer); resolve({kind: 'done', r}); },
        () => { clearTimeout(timer); resolve({kind: 'timeout'}); },
      );
      draftHit.promise.then(() => { clearTimeout(timer); resolve({kind: 'paused'}); });
    });
    let unlockResult;
    let saveResult;
    if (outcome.kind === 'paused') {
      // 旧时序：C 停在落盘前，竞争窗口已形成。必须顺序放行：先放 B 的接管并等它
      // 完成解锁（B 偷走 C 的活锁、绕过其 readState），再放 C 落盘——旧代码会得到
      // 双 200（断言失败）。同时放行会让 C 的落盘 rename 先完成、B 的版本复核兜底
      // 409，掩盖缺陷。修复后 C 在接管互斥处提前被拒，不会进入本分支。
      jailHold.fire();
      unlockResult = await bounded(unlockPromise, 'B 解锁未完成');
      draftHold.fire();
      saveResult = await bounded(savePromise, 'C 保存未完成');
    } else {
      // 新互斥路径：C 在接管互斥处被提前拒绝（或超时兜底报错）。
      draftHold.fire(); // 预放行落盘停靠点：B 的接管放行后一路畅通，不再停靠
      jailHold.fire();
      unlockResult = await bounded(unlockPromise, 'B 解锁未完成');
      saveResult = await bounded(outcome.r === undefined ? Promise.reject(new Error('no result')) : outcome.r, 'C 保存未完成');
    }
    const results = [unlockResult, saveResult];

    // 验收：只能一个成功，另一方只读或冲突；胜者结果与写锁不丢
    const winners = results.filter(r => r.status === 200);
    assert.equal(winners.length, 1, `同版本并发写只能一个成功，实际 [${results.map(r => r.status)}]`);
    const loser = results.find(r => r.status !== 200);
    assert.ok([403, 409].includes(loser.status), `败者应只读或冲突，实际 ${loser.status}`);
    const winner = winners[0];
    assert.equal(winner.body.version, 2);
    const disk = await readDiskDraft(projects);
    assert.equal(disk.version, 2, '磁盘版本与胜者一致');
    assert.equal(disk.doc.shots[0].locked, winner.body.draft.shots[0].locked, '胜者结果未被覆盖');
    const lock = JSON.parse(await readFile(lockPath, 'utf8'));
    assert.equal(lock.pid, process.pid, '胜者写锁仍在');
  } finally {
    jailHold.fire();
    draftHold.fire();
    fsp.rename = realRename;
    syncBuiltinESMExports();
    await second.close();
    await third.close();
  }
  await rm(base, {recursive: true, force: true});
});

// 接管互斥锁残留：主锁与 .steal 同时残留（如接管者中途崩溃）时，任何实例都不得
// 自动移走已有 .steal，两方均只读并给出人工核对提示；GET 的 writable 相符；
// 不误报可写、不改盘、原残留字节不动。
test('接管互斥锁残留：双残留两方只读，不移走不改盘，GET 相符', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-residue-'));
  const {projects, web} = await makeWorkspace(base);
  const productionDir = join(projects, ISSUE, '制作');
  const lockPath = lockPathOf(projects);
  const mutexPath = `${lockPath}.steal`;
  // A 保存 v1 并锁定 shot-01，正常关闭
  const first = spawnWorkbench(projects, web);
  const originA = await first.ready;
  const snapshot = await getDraft(originA, ISSUE);
  const lockPayload = payloadFor(snapshot.body, '残留前');
  lockPayload.doc.shots[0].locked = true;
  assert.equal((await putDraft(originA, ISSUE, lockPayload)).status, 200);
  await first.close();
  // 手工放置双残留：主锁与接管互斥锁均为死进程遗留
  for (const path of [lockPath, mutexPath]) {
    await writeFile(path, JSON.stringify({pid: 99999999, token: 'stale', at: '2026-12-31T00:00:00.000Z'}));
  }
  const dirBefore = (await readdir(productionDir)).sort();
  const lockBefore = await readFile(lockPath, 'utf8');
  const mutexBefore = await readFile(mutexPath, 'utf8');
  const draftBefore = await readFile(join(productionDir, 'workbench-draft.json'), 'utf8');

  const second = spawnWorkbench(projects, web); // B：解锁
  const third = spawnWorkbench(projects, web);  // C：同版保存
  const originB = await second.ready;
  const originC = await third.ready;
  try {
    for (const [label, origin] of [['B', originB], ['C', originC]]) {
      const shown = await getDraft(origin, ISSUE);
      assert.deepEqual(shown.body.writable, {enabled: false, reason: 'steal_mutex_stale'}, `${label} GET 不误报可写`);
    }
    const shownB = (await getDraft(originB, ISSUE)).body;
    assert.equal(shownB.version, 1, '磁盘草稿保持 v1');
    const unlock = await putDraft(originB, ISSUE, {action: 'unlock', shotId: 'shot-01', confirmed: true, baseRevision: 1})
      .catch(err => ({status: `FETCH-ERR:${err.cause?.code ?? err.code}`, body: {error: 'fetch-failed', writable: null}}));
    assert.equal(unlock.status, 403, 'B 解锁被残留互斥拒绝');
    const unlockBody = await unlock.json();
    assert.match(unlockBody.error, /人工/);
    assert.deepEqual(unlockBody.writable, {enabled: false, reason: 'steal_mutex_stale'});
    const save = await putDraft(originC, ISSUE, nextPayload(shownB, 1))
      .catch(err => ({status: `FETCH-ERR:${err.cause?.code ?? err.code}`, body: {error: 'fetch-failed', writable: null}}));
    assert.equal(save.status, 403, 'C 同版保存被残留互斥拒绝');
    const saveBody = await save.json();
    assert.deepEqual(saveBody.writable, {enabled: false, reason: 'steal_mutex_stale'});
    noAbsolutePaths(saveBody, base);
  } finally {
    await second.close();
    await third.close();
  }
  // 两方均只读：不改盘、不移走、不新增文件；残留原样保留（release 只处理自己持有的）
  assert.deepEqual((await readdir(productionDir)).sort(), dirBefore, '制作目录文件集合不变');
  assert.equal(await readFile(lockPath, 'utf8'), lockBefore, '主锁残留未被移走');
  assert.equal(await readFile(mutexPath, 'utf8'), mutexBefore, '接管互斥残留未被移走');
  assert.equal(await readFile(join(productionDir, 'workbench-draft.json'), 'utf8'), draftBefore, '磁盘草稿未被改动');
  await rm(base, {recursive: true, force: true});
});

// 接管互斥锁残留的边界：主锁已被正常释放、仅 .steal 残留时，同样只读并提示人工
// 核对（残留说明上一次接管中断，状态不明），且不被任何实例自动移走。
test('接管互斥锁残留：主锁正常释放后仅剩 .steal 残留同样只读', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-residue1-'));
  const {projects, web} = await makeWorkspace(base);
  const productionDir = join(projects, ISSUE, '制作');
  const lockPath = lockPathOf(projects);
  const mutexPath = `${lockPath}.steal`;
  // A 正常保存 v1 后关闭：主锁随关闭释放，磁盘留下 v1 草稿
  const first = spawnWorkbench(projects, web);
  const originA = await first.ready;
  const snapshot = await getDraft(originA, ISSUE);
  assert.equal((await putDraft(originA, ISSUE, payloadFor(snapshot.body, '仅互斥残留'))).status, 200);
  await first.close();
  await assert.rejects(() => readFile(lockPath), '主锁已随关闭正常释放');
  await writeFile(mutexPath, JSON.stringify({pid: 99999999, token: 'stale', at: '2026-12-31T00:00:00.000Z'}));

  const second = spawnWorkbench(projects, web);
  const originB = await second.ready;
  try {
    const shown = await getDraft(originB, ISSUE);
    assert.equal(shown.status, 200, '草稿仍可读');
    assert.deepEqual(shown.body.writable, {enabled: false, reason: 'steal_mutex_stale'}, 'GET 不误报可写');
    const save = await putDraft(originB, ISSUE, nextPayload(shown.body, 1))
      .catch(err => ({status: `FETCH-ERR:${err.cause?.code ?? err.code}`, body: {error: 'fetch-failed', writable: null}}));
    assert.equal(save.status, 403, '残留互斥下拒绝写入');
    assert.deepEqual((await save.json()).writable, {enabled: false, reason: 'steal_mutex_stale'});
    assert.equal(await readFile(mutexPath, 'utf8'),
      JSON.stringify({pid: 99999999, token: 'stale', at: '2026-12-31T00:00:00.000Z'}), '残留互斥原样保留');
    const draft = JSON.parse(await readFile(join(productionDir, 'workbench-draft.json'), 'utf8'));
    assert.equal(draft.version, 1, '磁盘未改');
  } finally {
    await second.close();
  }
  await rm(base, {recursive: true, force: true});
});
