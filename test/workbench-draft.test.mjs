// 工作台分镜草稿持久化（tools/workbench-draft.mjs，第四批 4A3）的 HTTP 契约验证：
// GET/PUT /api/projects/:id/storyboard-draft 与 POST .../storyboard-draft/unlock。
// 覆盖：写开关默认关闭（PUT 403）、GET 无草稿 404 附可编辑快照与来源指纹、首存/再存、
// 版本冲突 409、来源漂移 409、伪造字段与非法输入 400、锁定与独立解锁、错误不泄露路径、
// 回退（关闭开关）保留草稿、原始工程文件全程不变。全部使用 mkdtemp 临时目录与随机端口，
// 不读写真实 projects/.studio，不派发生成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbench } from '../tools/workbench.mjs';

const ISSUE = '第10期-测试十';
const ISSUE02 = '第02期-空期';
const DRAFT_JSON = {shots: [
  {id: 'shot-01', source: 'assets/a.mp4', start: 0, end: 4},
  {id: 'shot-02', source: 'assets/b.mp4', start: 4, end: 9},
], captions: [{start: 1, end: 3, text: '开场字幕'}]};
const PROJECT_JSON = {shots: [
  {id: 'shot-01', start: 0, end: 4, flow: {prompt: '低机位推近', duration_seconds: 5, start_frame: 'ref-01.png'}},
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
  await mkdir(join(projects, ISSUE02), {recursive: true});
  await mkdir(web, {recursive: true});
  await writeFile(join(projects, ISSUE, '制作/draft.json'), JSON.stringify(DRAFT_JSON));
  await writeFile(join(projects, ISSUE, '制作/project.json'), JSON.stringify(PROJECT_JSON));
  await writeFile(join(projects, ISSUE, '制作/production.json'), JSON.stringify(PRODUCTION_JSON));
  await writeFile(join(projects, ISSUE02, 'notes.md'), 'x');
  await writeFile(join(web, 'index.html'), '<!doctype html>工作台');
  return {projects, web};
}

async function withServer(projectsRoot, webRoot, run, {writeEnabled = false} = {}) {
  const workbench = createWorkbench({
    projectsRoot, staticDir: webRoot, dbPath: join(projectsRoot, 'missing-test-db.sqlite'),
    port: 0, host: '127.0.0.1', writeEnabled,
  });
  await workbench.start();
  const origin = `http://127.0.0.1:${workbench.server.address().port}`;
  try {
    return await run(origin, workbench);
  } finally {
    await workbench.close();
  }
}

const draftUrl = (origin, id, suffix = '') =>
  `${origin}/api/projects/${encodeURIComponent(id)}/storyboard-draft${suffix}`;
const getDraft = (origin, id) => fetch(draftUrl(origin, id));
const putDraft = (origin, id, payload, {contentType = 'application/json', originHeader = origin} = {}) =>
  fetch(draftUrl(origin, id), {
    method: 'PUT',
    headers: {'Content-Type': contentType, ...(originHeader ? {Origin: originHeader} : {})},
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
const unlock = (origin, id, payload) => fetch(draftUrl(origin, id, '/unlock'), {
  method: 'POST',
  headers: {'Content-Type': 'application/json', Origin: origin},
  body: JSON.stringify(payload),
});

// 服务端按自己的口径重建分镜；测试用同一套预期，避免依赖实现内部拼接顺序。
const expectedShots = () => [
  {id: 'shot-01', source: 'assets/a.mp4', start: 0, end: 4, duration: 5, captionTexts: ['开场字幕'],
    narration: '', prompt: '低机位推近', referenceIds: ['ref-01.png'], locked: false, candidateIds: ['V01']},
  {id: 'shot-02', source: 'assets/b.mp4', start: 4, end: 9, duration: 5, captionTexts: [],
    narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V02']},
];
const expectShotsEqual = (shots, note) => {
  assert.deepEqual(shots.map(shot => shot.id), ['shot-01', 'shot-02'], note);
  for (const [index, want] of expectedShots().entries()) {
    for (const key of Object.keys(want)) assert.deepEqual(shots[index][key], want[key], `${note} ${key}`);
  }
};
// 首存载荷：以快照为基础编辑 shot-01 旁白。所有用例从响应里现取 sources，保持基线一致。
const firstSavePayload = (snapshot, mutate = shots => {}) => {
  const shots = snapshot.storyboard.shots.map(shot => ({
    ...shot, captionTexts: [...shot.captionTexts], referenceIds: [...shot.referenceIds], candidateIds: [...shot.candidateIds],
  }));
  mutate(shots);
  return {
    baseVersion: 0,
    sources: snapshot.sources,
    doc: {projectId: snapshot.storyboard.projectId, shots, warnings: [...snapshot.storyboard.warnings]},
  };
};
const noAbsolutePaths = (body, base) => {
  const text = JSON.stringify(body);
  assert.ok(!text.includes(base), '错误响应不得包含服务器绝对路径');
};

test('写开关默认关闭：PUT 403 且不落盘，GET 快照标明只读；显式开启才可写', async () => {
  assert.equal(createWorkbench({}).writeEnabled, false, '默认只读');
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE = '1';
  try {
    assert.equal(createWorkbench({}).writeEnabled, true, 'STUDIO_WORKBENCH_WRITE=1 开启');
  } finally {
    if (previous === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
    else process.env.STUDIO_WORKBENCH_WRITE = previous;
  }

  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-off-'));
  const {projects, web} = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const put = await putDraft(origin, ISSUE, {baseVersion: 0, sources: {}, doc: {}});
    assert.equal(put.status, 403);
    const putBody = await put.json();
    assert.match(putBody.error, /写入未启用/);
    assert.deepEqual(putBody.writable, {enabled: false, reason: 'write_disabled'});
    noAbsolutePaths(putBody, base);
    const snapshot = await getDraft(origin, ISSUE);
    assert.equal(snapshot.status, 404);
    const body = await snapshot.json();
    assert.equal(body.draft, null);
    assert.deepEqual(body.writable, {enabled: false, reason: 'write_disabled'});
    expectShotsEqual(body.storyboard.shots, '写关闭时快照仍可编辑预览');
    assert.deepEqual(Object.keys(body.sources).sort(), ['draft', 'production', 'project']);
    for (const file of Object.values(body.sources)) {
      assert.deepEqual(Object.keys(file).sort(), ['bytes', 'sha256']);
      assert.match(file.sha256, /^[a-f0-9]{64}$/);
    }
    const files = await readdir(join(projects, ISSUE, '制作'));
    assert.deepEqual(files.filter(name => name.startsWith('workbench')), [], '未启用写入不产生任何草稿文件');
  });
  await rm(base, {recursive: true, force: true});
});

test('GET 无草稿 404 附快照与来源指纹，未知项目只有纯 404，缺制作目录可区分', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-get-'));
  const {projects, web} = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const known = await (await getDraft(origin, ISSUE)).json();
    expectShotsEqual(known.storyboard.shots, '快照来自服务端重建');
    assert.deepEqual(known.storyboard.warnings, [], '干净样例无告警');
    assert.equal(known.version, 0);
    assert.equal(known.draft, null);
    const badProject = await getDraft(origin, '第99期-不存在');
    assert.equal(badProject.status, 404);
    const badBody = await badProject.json();
    assert.match(badBody.error, /项目不存在/);
    assert.equal(badBody.storyboard, undefined, '未知项目不给快照');
    assert.equal(badBody.sources, undefined);
    const bare = await (await getDraft(origin, ISSUE02)).json();
    assert.deepEqual(bare.sources, {draft: null, project: null, production: null}, '缺制作目录按无来源处理');
    assert.deepEqual(bare.storyboard.shots, []);
    assert.ok(bare.storyboard.warnings.some(text => text.includes('分镜为空')));
    const empty = await getDraft(origin, '');
    assert.equal(empty.status, 404);
  });
  await rm(base, {recursive: true, force: true});
});

test('首存成功：PUT baseVersion 0 落盘 v1，GET 返回磁盘版号与内容，原三文件字节不变', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-save-'));
  const {projects, web} = await makeWorkspace(base);
  const sourceFiles = ['draft.json', 'project.json', 'production.json']
    .map(name => join(projects, ISSUE, '制作', name));
  const before = await Promise.all(sourceFiles.map(path => readFile(path)));
  await withServer(projects, web, async origin => {
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    const payload = firstSavePayload(snapshot, shots => { shots[0].narration = '第一版旁白'; });
    const saved = await putDraft(origin, ISSUE, payload);
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.version, 1, '首存版本为 1');
    assert.equal(savedBody.draft.shots[0].narration, '第一版旁白');
    assert.deepEqual(savedBody.writable, {enabled: true, reason: null});
    noAbsolutePaths(savedBody, base);

    const disk = JSON.parse(await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8'));
    assert.deepEqual(Object.keys(disk).sort(),
      ['doc', 'format', 'projectId', 'savedAt', 'sources', 'version'], '草稿文件为约定格式');
    assert.equal(disk.format, 1);
    assert.equal(disk.version, 1);
    assert.equal(disk.projectId, ISSUE);
    assert.equal(disk.doc.projectId, ISSUE);
    assert.equal(disk.doc.shots[0].narration, '第一版旁白');
    assert.deepEqual(disk.sources, snapshot.sources, '落盘基线为保存时的来源指纹');

    const shown = await getDraft(origin, ISSUE);
    assert.equal(shown.status, 200);
    const shownBody = await shown.json();
    assert.equal(shownBody.version, 1);
    assert.deepEqual(shownBody.draft, savedBody.draft);
    assert.deepEqual(shownBody.sources, snapshot.sources);
    assert.deepEqual(shownBody.writable, {enabled: true, reason: null});
    expectShotsEqual(shownBody.draft.shots.map(shot => ({...shot, narration: shot.narration === '第一版旁白' ? '' : shot.narration})),
      '除编辑字段外，草稿与快照一致');
  }, {writeEnabled: true});
  const after = await Promise.all(sourceFiles.map(path => readFile(path)));
  assert.deepEqual(after, before, '原始工程三文件全程不变');
  await rm(base, {recursive: true, force: true});
});

test('版本冲突：旧 baseVersion 与并发口径的 baseVersion 0 都 409 并带当前磁盘版本', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-version-'));
  const {projects, web} = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    const first = firstSavePayload(snapshot, shots => { shots[0].narration = 'v1'; });
    assert.equal((await putDraft(origin, ISSUE, first)).status, 200);
    const current = JSON.parse(await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8'));

    const second = {...first, baseVersion: 1, sources: undefined, doc: {...first.doc, shots: first.doc.shots.map((shot, index) => index === 0 ? {...shot, narration: 'v2'} : shot)}};
    const ok = await putDraft(origin, ISSUE, second);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).version, 2);

    const stale = await putDraft(origin, ISSUE, {...second, baseVersion: 1});
    assert.equal(stale.status, 409);
    const staleBody = await stale.json();
    assert.equal(staleBody.currentVersion, 2);
    assert.deepEqual(staleBody.sources, snapshot.sources);
    noAbsolutePaths(staleBody, base);

    const firstSave = await putDraft(origin, ISSUE, firstSavePayload(snapshot));
    assert.equal(firstSave.status, 409, '已有草稿时按首存提交同样 409');
    assert.equal((await firstSave.json()).currentVersion, 2);

    const disk = JSON.parse(await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8'));
    assert.equal(disk.version, 2, '冲突不动磁盘上一版');
    assert.equal(disk.doc.shots[0].narration, 'v2');
    assert.notDeepEqual(disk, current, '成功的保存已落盘');
  }, {writeEnabled: true});
  await rm(base, {recursive: true, force: true});
});

test('来源漂移 409：再存基线以磁盘草稿为准，首存基线以快照回执为准，均保留原稿', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-drift-'));
  const {projects, web} = await makeWorkspace(base);
  const productionPath = join(projects, ISSUE, '制作', 'production.json');
  const original = await readFile(productionPath);
  await withServer(projects, web, async origin => {
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    // 首存漂移：快照取得后来源变化，PUT 0 的过期回执同样 409，磁盘仍无草稿
    await writeFile(productionPath, JSON.stringify({videos: []}));
    const staleFirst = firstSavePayload(snapshot);
    const conflictFirst = await putDraft(origin, ISSUE, staleFirst);
    assert.equal(conflictFirst.status, 409);
    const conflictFirstBody = await conflictFirst.json();
    assert.equal(conflictFirstBody.currentVersion, 0, '尚无草稿时报当前版本 0');
    noAbsolutePaths(conflictFirstBody, base);

    // 正常首存后改 production.json：再存基线以磁盘草稿记录的指纹为准
    await writeFile(productionPath, original);
    const first = firstSavePayload(snapshot, shots => { shots[1].prompt = '新提示词'; });
    assert.equal((await putDraft(origin, ISSUE, first)).status, 200);
    await writeFile(productionPath, JSON.stringify({videos: [...PRODUCTION_JSON.videos, {video_id: 'V03', shot: 'shot-02'}]}));
    const drifted = firstSavePayload(snapshot, shots => { shots[0].narration = '不该落盘'; });
    drifted.baseVersion = 1;
    delete drifted.sources; // 再存不携带回执，来源基线以磁盘草稿为准
    const conflict = await putDraft(origin, ISSUE, drifted);
    assert.equal(conflict.status, 409);
    const conflictBody = await conflict.json();
    assert.equal(conflictBody.currentVersion, 1);
    assert.match(conflictBody.error, /来源/);
    assert.match(conflictBody.sources.production.sha256, /^[a-f0-9]{64}$/);
    assert.notEqual(conflictBody.sources.production.sha256, snapshot.sources.production.sha256, '返回重算后的新指纹');
    noAbsolutePaths(conflictBody, base);

    const disk = JSON.parse(await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8'));
    assert.equal(disk.version, 1, '漂移冲突保留原稿');
    assert.equal(disk.doc.shots[0].narration, '', '漂移冲突的编辑未落盘');
    assert.equal(disk.doc.shots[1].prompt, '新提示词', '漂移前的成功首存完整保留');
  }, {writeEnabled: true});
  await rm(base, {recursive: true, force: true});
});

test('伪造与非法输入一律 400 且不落盘：不可改原始字段/候选，严格字段校验', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-invalid-'));
  const {projects, web} = await makeWorkspace(base);
  const draftPath = join(projects, ISSUE, '制作', 'workbench-draft.json');
  await withServer(projects, web, async origin => {
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    const reject = async (payload, pattern, note) => {
      const res = await putDraft(origin, ISSUE, payload);
      assert.equal(res.status, 400, note);
      const body = await res.json();
      assert.match(body.error, pattern, note);
      noAbsolutePaths(body, base);
      await assert.rejects(() => stat(draftPath), '非法输入不落盘');
    };

    await reject(firstSavePayload(snapshot, shots => { shots[0].source = 'assets/forged.mp4'; }), /shot-01/, '改来源');
    await reject(firstSavePayload(snapshot, shots => { shots[0].candidateIds = ['V01', 'V99']; }), /shot-01/, '注入候选');
    await reject(firstSavePayload(snapshot, shots => { shots[1].start = 0; shots[1].end = 3; }), /shot-02/, '改原始时间');
    await reject(firstSavePayload(snapshot, shots => { shots[0].captionTexts = ['伪造字幕']; }), /shot-01/, '改字幕');
    await reject(firstSavePayload(snapshot, shots => { shots[0].extra = 1; }), /未知字段/, '镜头未知字段');
    await reject({...firstSavePayload(snapshot), doc: {...snapshot.storyboard, projectId: '第99期-不存在'}}, /projectId/, 'projectId 与路径不符');
    await reject(firstSavePayload(snapshot, shots => { shots.push(structuredClone(shots[0])); }), /重复/, '重号镜头');
    await reject({...firstSavePayload(snapshot), doc: {...snapshot.storyboard, shots: [...snapshot.storyboard.shots, {
      ...snapshot.storyboard.shots[0], id: '', source: null}] }}, /id/, '缺号镜头');
    await reject({baseVersion: 0, doc: snapshot.storyboard}, /sources/, '首存缺来源回执');
    await reject({baseVersion: -1, sources: snapshot.sources, doc: snapshot.storyboard}, /baseVersion/, '负版本');
    await reject({baseVersion: 1.5, sources: snapshot.sources, doc: snapshot.storyboard}, /baseVersion/, '非整数版本');
    await reject({baseVersion: 0, sources: snapshot.sources, doc: snapshot.storyboard, extra: 1}, /未知字段|无效/, '顶层未知字段');
    await reject({baseVersion: 0, sources: {...snapshot.sources, production: {bytes: 1, sha256: 'zz'}}, doc: snapshot.storyboard}, /sha256|无效/, '指纹格式非法');
    await reject({baseVersion: 1, sources: snapshot.sources, doc: snapshot.storyboard}, /sources/, '非首存不允许回执指纹');

    const badType = await putDraft(origin, ISSUE, '{"baseVersion":0}', {contentType: 'text/plain'});
    assert.equal(badType.status, 415);
    const broken = await putDraft(origin, ISSUE, '{not json');
    assert.equal(broken.status, 400);
    const big = await putDraft(origin, ISSUE, firstSavePayload(snapshot, shots => { shots[0].narration = 'x'.repeat(300 * 1024); }));
    assert.equal(big.status, 413, '请求体超上限 413');
    const noOrigin = await putDraft(origin, ISSUE, firstSavePayload(snapshot), {originHeader: null});
    assert.equal(noOrigin.status, 403, '写请求必须显式同源 Origin');
    const wrongOrigin = await putDraft(origin, ISSUE, firstSavePayload(snapshot), {originHeader: 'http://evil.example:80'});
    assert.equal(wrongOrigin.status, 403);
    const putUnknown = await putDraft(origin, '第99期-不存在', firstSavePayload(snapshot));
    assert.equal(putUnknown.status, 404, '未知项目不给快照也不落盘');
    assert.match((await putUnknown.json()).error, /项目不存在/);
    const unlockUnknown = await unlock(origin, '第99期-不存在', {shotId: 'shot-01', baseVersion: 0, confirmed: true});
    assert.equal(unlockUnknown.status, 404, '未知项目同样不可解锁');
  }, {writeEnabled: true});
  await assert.rejects(() => readFile(draftPath), '全程未产生草稿文件');
  await rm(base, {recursive: true, force: true});
});

test('方法与子路径：DELETE 405，unlock 仅接受 POST', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-method-'));
  const {projects, web} = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const deleted = await fetch(draftUrl(origin, ISSUE), {method: 'DELETE', headers: {Origin: origin}});
    assert.equal(deleted.status, 405);
    assert.equal(deleted.headers.get('allow'), 'GET, PUT');
    const putUnlock = await fetch(draftUrl(origin, ISSUE, '/unlock'), {
      method: 'PUT', headers: {'Content-Type': 'application/json', Origin: origin}, body: '{}',
    });
    assert.equal(putUnlock.status, 405);
    assert.equal(putUnlock.headers.get('allow'), 'POST');
    const getUnlock = await fetch(draftUrl(origin, ISSUE, '/unlock'), {headers: {Origin: origin}});
    assert.equal(getUnlock.status, 405);
    const unlockExtra = await fetch(draftUrl(origin, ISSUE, '/unlock/extra'), {
      method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin}, body: '{}',
    });
    assert.equal(unlockExtra.status, 405, 'unlock 之下的多余路径段不再是 unlock，按未知 API 路径处理');
    assert.equal(unlockExtra.headers.get('allow'), 'GET');
    const unlockExtraGet = await fetch(draftUrl(origin, ISSUE, '/unlock/extra'), {headers: {Origin: origin}});
    assert.equal(unlockExtraGet.status, 404);
  });
  await rm(base, {recursive: true, force: true});
});

test('锁定与解锁：锁定镜头禁止改写移动和解锁式保存，解锁须独立显式携带版本', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-lock-'));
  const {projects, web} = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    const copy = doc => ({...doc, shots: doc.shots.map(shot => ({...shot,
      captionTexts: [...shot.captionTexts], referenceIds: [...shot.referenceIds], candidateIds: [...shot.candidateIds]}))});
    // 首存即锁定 shot-01
    const first = firstSavePayload(snapshot, shots => {
      shots[0].narration = '已锁定版';
      shots[0].locked = true;
    });
    const saved = await putDraft(origin, ISSUE, first);
    assert.equal(saved.status, 200, '首存可带锁定状态');
    const version1 = (await saved.json()).version;
    assert.equal(version1, 1);

    const attempt = async (fn, note, {status = 400, pattern = /锁定/} = {}) => {
      const doc = copy(first.doc);
      fn(doc.shots);
      const res = await putDraft(origin, ISSUE, {baseVersion: version1, doc});
      assert.equal(res.status, status, note);
      const body = await res.json();
      if (status !== 200) {
        assert.match(body.error, pattern, note);
        noAbsolutePaths(body, base);
      }
      return body;
    };
    await attempt(shots => { shots[0].narration = '偷改'; }, '改锁定镜头旁白');
    await attempt(shots => { shots[0].duration = 9; }, '改锁定镜头时长');
    await attempt(shots => { shots[0].locked = false; }, '借保存解锁');
    await attempt(shots => shots.reverse(), '移动锁定镜头整次拒绝');
    // 锁定镜头不动、其余镜头正常编辑：通过
    const untouched = await attempt(shots => { shots[1].narration = '锁镜不动时的正常编辑'; }, '未触及锁定镜头的保存放行', {status: 200, pattern: /锁定/});
    assert.equal(untouched.draft.shots[0].narration, '已锁定版');
    assert.equal(untouched.draft.shots[1].narration, '锁镜不动时的正常编辑');
    const currentAfterEdit = untouched.version; // version1 + 1

    // 解锁：必须独立 POST、显式确认、携带当前持久化版本
    const noConfirm = await unlock(origin, ISSUE, {shotId: 'shot-01', baseVersion: currentAfterEdit, confirmed: false});
    assert.equal(noConfirm.status, 400);
    const wrongVersion = await unlock(origin, ISSUE, {shotId: 'shot-01', baseVersion: version1, confirmed: true});
    assert.equal(wrongVersion.status, 409);
    assert.equal((await wrongVersion.json()).currentVersion, currentAfterEdit, '解锁携带过期版本同样 409');
    const unknownShot = await unlock(origin, ISSUE, {shotId: 'shot-99', baseVersion: currentAfterEdit, confirmed: true});
    assert.equal(unknownShot.status, 400);
    const notLocked = await unlock(origin, ISSUE, {shotId: 'shot-02', baseVersion: currentAfterEdit, confirmed: true});
    assert.equal(notLocked.status, 400);
    assert.match((await notLocked.json()).error, /未锁定/);

    const released = await unlock(origin, ISSUE, {shotId: 'shot-01', baseVersion: currentAfterEdit, confirmed: true});
    assert.equal(released.status, 200);
    const releasedBody = await released.json();
    assert.equal(releasedBody.version, currentAfterEdit + 1, '解锁推进持久化版本');
    assert.equal(releasedBody.draft.shots.find(shot => shot.id === 'shot-01').locked, false);
    assert.equal(releasedBody.draft.shots[0].narration, '已锁定版', '解锁不改内容');

    // 解锁后可编辑；普通保存允许把未锁镜头加锁
    const doc = copy(releasedBody.draft);
    doc.shots[0].narration = '解锁后的编辑';
    doc.shots[1].locked = true;
    const edit = await putDraft(origin, ISSUE, {baseVersion: releasedBody.version, doc});
    assert.equal(edit.status, 200, '解锁后可编辑，未锁镜头可加锁');
    const editBody = await edit.json();
    assert.equal(editBody.draft.shots[0].narration, '解锁后的编辑');
    assert.equal(editBody.draft.shots[1].locked, true);
    const disk = JSON.parse(await readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8'));
    assert.equal(disk.version, editBody.version, '锁定状态随草稿落盘');
  }, {writeEnabled: true});
  await rm(base, {recursive: true, force: true});
});

test('回退：关闭写开关后草稿保留可读，写入 403，原文件不变', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-rollback-'));
  const {projects, web} = await makeWorkspace(base);
  const draftPath = join(projects, ISSUE, '制作', 'workbench-draft.json');
  const sourceFiles = ['draft.json', 'project.json', 'production.json'].map(name => join(projects, ISSUE, '制作', name));
  await withServer(projects, web, async origin => {
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    assert.equal((await putDraft(origin, ISSUE, firstSavePayload(snapshot, shots => { shots[0].prompt = '保留'; }))).status, 200);
  }, {writeEnabled: true});
  const savedDisk = await readFile(draftPath);
  const before = await Promise.all(sourceFiles.map(path => readFile(path)));
  await withServer(projects, web, async origin => {
    const shown = await getDraft(origin, ISSUE);
    assert.equal(shown.status, 200, '回退后草稿仍可读');
    const shownBody = await shown.json();
    assert.equal(shownBody.version, 1);
    assert.equal(shownBody.draft.shots[0].prompt, '保留');
    assert.deepEqual(shownBody.writable, {enabled: false, reason: 'write_disabled'});
    const put = await putDraft(origin, ISSUE, {baseVersion: 1, doc: shownBody.draft});
    assert.equal(put.status, 403);
    const unlockAttempt = await unlock(origin, ISSUE, {shotId: 'shot-01', baseVersion: 1, confirmed: true});
    assert.equal(unlockAttempt.status, 403);
  });
  assert.deepEqual(await readFile(draftPath), savedDisk, '回退保留草稿文件');
  assert.deepEqual(await Promise.all(sourceFiles.map(path => readFile(path))), before, '原文件不变');
  await rm(base, {recursive: true, force: true});
});

test('草稿文件损坏：不覆盖不冒充，GET 标明不可解析，保存与解锁 409', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-corrupt-'));
  const {projects, web} = await makeWorkspace(base);
  const draftPath = join(projects, ISSUE, '制作', 'workbench-draft.json');
  const garbage = '{"format": 1, "version": 1, 这是一段人工编辑到一半的 JSON';
  await writeFile(draftPath, garbage);
  await withServer(projects, web, async origin => {
    const shown = await getDraft(origin, ISSUE);
    assert.equal(shown.status, 404);
    const shownBody = await shown.json();
    assert.equal(shownBody.draft, null);
    assert.equal(shownBody.version, null);
    assert.deepEqual(shownBody.writable, {enabled: false, reason: 'draft_unreadable'});
    assert.ok(shownBody.storyboard.shots.length > 0, '源分镜快照仍可用');
    const snapshot = shownBody;
    const saved = await putDraft(origin, ISSUE, firstSavePayload(snapshot));
    assert.equal(saved.status, 409);
    const savedBody = await saved.json();
    assert.match(savedBody.error, /人工/);
    assert.equal(savedBody.currentVersion, null);
    noAbsolutePaths(savedBody, base);
    const lock = await unlock(origin, ISSUE, {shotId: 'shot-01', baseVersion: 1, confirmed: true});
    assert.equal(lock.status, 409);
  }, {writeEnabled: true});
  assert.equal(await readFile(draftPath, 'utf8'), garbage, '损坏的草稿文件原样保留');
  await rm(base, {recursive: true, force: true});
});
