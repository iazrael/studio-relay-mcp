// 工作台分镜草稿持久化（tools/workbench-draft.mjs，第四批 4A3 返工）的 HTTP 契约验证：
// GET/PUT /api/projects/:id/storyboard-draft（解锁是同一路径上的独立 PUT 命令
// {action:'unlock',…}，不与 doc 打包）。写入仅认 STUDIO_WORKBENCH_WRITE=1。
// 覆盖：写开关 env-only 默认关闭、GET 无草稿 404 附快照与来源指纹、首存/再存、
// 版本冲突 409、来源漂移统一拦截所有写路径并在 GET 标明只读冲突（旧草稿+基线+
// 最新来源+重建分镜，不暗示刷新可解）、伪造字段与非法输入 400、锁定与独立解锁、
// 符号链接不跟随（制作目录/来源/草稿/写锁）、错误不泄露路径、回退保留草稿、
// 原始工程文件全程不变。全部使用 mkdtemp 临时目录与随机端口，不读写真实
// projects/.studio，不派发生成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbench as realWorkbench } from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});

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

// 写开关只在隔离环境里生效：进服务前设 STUDIO_WORKBENCH_WRITE，退出后恢复。
async function withServer(projectsRoot, webRoot, run, {write = false} = {}) {
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  if (write) process.env.STUDIO_WORKBENCH_WRITE = '1';
  const workbench = createWorkbench({
    projectsRoot, staticDir: webRoot, dbPath: join(projectsRoot, 'missing-test-db.sqlite'),
    port: 0, host: '127.0.0.1',
  });
  await workbench.start();
  const origin = `http://127.0.0.1:${workbench.server.address().port}`;
  try {
    return await run(origin, workbench);
  } finally {
    await workbench.close();
    if (previous === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
    else process.env.STUDIO_WORKBENCH_WRITE = previous;
  }
}

const draftUrl = (origin, id) => `${origin}/api/projects/${encodeURIComponent(id)}/storyboard-draft`;
const getDraft = (origin, id) => fetch(draftUrl(origin, id));
const putDraft = (origin, id, payload, {contentType = 'application/json', originHeader = origin} = {}) =>
  fetch(draftUrl(origin, id), {
    method: 'PUT',
    headers: {'Content-Type': contentType, ...(originHeader ? {Origin: originHeader} : {})},
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
const unlockShot = (origin, id, shotId, baseRevision, confirmed = true) =>
  putDraft(origin, id, {action: 'unlock', shotId, confirmed, baseRevision});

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
// 首存载荷：以快照为基础编辑 shot-01 旁白；sources 从响应现取，保持基线一致。
const firstSavePayload = (snapshot, mutate = shots => {}) => {
  const shots = snapshot.storyboard.shots.map(shot => ({
    ...shot, captionTexts: [...shot.captionTexts], referenceIds: [...shot.referenceIds], candidateIds: [...shot.candidateIds],
  }));
  mutate(shots);
  return {
    baseRevision: 0,
    sources: snapshot.sources,
    doc: {projectId: snapshot.storyboard.projectId, shots, warnings: [...snapshot.storyboard.warnings]},
  };
};
const readDiskDraft = projects =>
  readFile(join(projects, ISSUE, '制作', 'workbench-draft.json'), 'utf8').then(JSON.parse);
const noAbsolutePaths = (body, base) => {
  assert.ok(!JSON.stringify(body).includes(base), '错误响应不得包含服务器绝对路径');
};

test('写开关仅认 STUDIO_WORKBENCH_WRITE=1：默认与 options 均不开写，PUT 403 不落盘', async () => {
  assert.equal(createWorkbench({}).writeEnabled, false, '默认只读');
  assert.equal(createWorkbench({writeEnabled: true}).writeEnabled, false, 'options 不允许单独启用写入');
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
    const put = await putDraft(origin, ISSUE, {baseRevision: 0, sources: {}, doc: {}});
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
    assert.equal(body.conflict, null);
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

test('GET 快照区分未知项目与缺制作目录，可写状态准确反映只读', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-get-'));
  const {projects, web} = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const known = await (await getDraft(origin, ISSUE)).json();
    expectShotsEqual(known.storyboard.shots, '快照来自服务端重建');
    assert.deepEqual(known.storyboard.warnings, [], '干净样例无告警');
    assert.equal(known.version, 0);
    assert.equal(known.draft, null);
    assert.deepEqual(known.writable, {enabled: true, reason: null}, '干净项目可首存');
    const badProject = await getDraft(origin, '第99期-不存在');
    assert.equal(badProject.status, 404);
    const badBody = await badProject.json();
    assert.match(badBody.error, /项目不存在/);
    assert.equal(badBody.storyboard, undefined, '未知项目不给快照');
    assert.equal(badBody.sources, undefined);
    const bare = await (await getDraft(origin, ISSUE02)).json();
    assert.deepEqual(bare.sources, {draft: null, project: null, production: null}, '缺制作目录按无来源处理');
    assert.deepEqual(bare.storyboard.shots, []);
    assert.ok(bare.storyboard.warnings.some(text => text.includes('制作目录')));
    assert.deepEqual(bare.writable, {enabled: false, reason: 'draft_dir_missing'}, '缺制作目录标为不可写');
    const putBare = await putDraft(origin, ISSUE02, {baseRevision: 0, sources: bare.sources, doc: {
      projectId: ISSUE02, shots: [], warnings: [],
    }});
    assert.equal(putBare.status, 400, '缺制作目录拒绝保存');
  }, {write: true});
  await rm(base, {recursive: true, force: true});
});

test('首存成功：PUT baseRevision 0 落盘 v1，GET 返回磁盘版号与内容，原三文件字节不变', async () => {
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

    const shown = await (await getDraft(origin, ISSUE)).json();
    assert.equal(shown.version, 1);
    assert.deepEqual(shown.draft, savedBody.draft);
    assert.deepEqual(shown.sources, snapshot.sources);
    assert.deepEqual(shown.storyboard.shots.map(shot => shot.id), ['shot-01', 'shot-02'], 'GET 附重建分镜');
    assert.equal(shown.conflict, null, '无漂移时无冲突标记');
    assert.deepEqual(shown.writable, {enabled: true, reason: null});
    expectShotsEqual(shown.draft.shots.map(shot => ({...shot, narration: shot.narration === '第一版旁白' ? '' : shot.narration})),
      '除编辑字段外，草稿与快照一致');
  }, {write: true});
  const after = await Promise.all(sourceFiles.map(path => readFile(path)));
  assert.deepEqual(after, before, '原始工程三文件全程不变');
  await rm(base, {recursive: true, force: true});
});

test('版本冲突：旧 baseRevision 与并发口径的 baseRevision 0 都 409 并带当前磁盘版本', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-version-'));
  const {projects, web} = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    const first = firstSavePayload(snapshot, shots => { shots[0].narration = 'v1'; });
    assert.equal((await putDraft(origin, ISSUE, first)).status, 200);

    const second = {baseRevision: 1, doc: {...first.doc, shots: first.doc.shots.map((shot, index) => index === 0 ? {...shot, narration: 'v2'} : shot)}};
    const ok = await putDraft(origin, ISSUE, second);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).version, 2);

    const stale = await putDraft(origin, ISSUE, {...second, baseRevision: 1});
    assert.equal(stale.status, 409);
    const staleBody = await stale.json();
    assert.equal(staleBody.currentVersion, 2);
    assert.ok(staleBody.sources, '409 带重算来源指纹');
    noAbsolutePaths(staleBody, base);

    const firstSave = await putDraft(origin, ISSUE, firstSavePayload(snapshot));
    assert.equal(firstSave.status, 409, '已有草稿时按首存提交同样 409');
    assert.equal((await firstSave.json()).currentVersion, 2);

    const disk = await readDiskDraft(projects);
    assert.equal(disk.version, 2, '冲突不动磁盘上一版');
    assert.equal(disk.doc.shots[0].narration, 'v2');
  }, {write: true});
  await rm(base, {recursive: true, force: true});
});

test('来源漂移统一拦截所有写路径：GET 标只读冲突并保留旧草稿与基线，解锁同样 409', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-drift-'));
  const {projects, web} = await makeWorkspace(base);
  const productionPath = join(projects, ISSUE, '制作', 'production.json');
  await withServer(projects, web, async origin => {
    // 首存：编辑并锁定 shot-01，落盘 v1
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    const first = firstSavePayload(snapshot, shots => {
      shots[0].narration = '冲突前';
      shots[0].locked = true;
    });
    assert.equal((await putDraft(origin, ISSUE, first)).status, 200);
    const baseline = (await readDiskDraft(projects)).sources;

    // 来源变化：production.json 新增一条记录
    await writeFile(productionPath, JSON.stringify({videos: [...PRODUCTION_JSON.videos, {video_id: 'V03', shot: 'shot-02'}]}));

    // GET 标清只读冲突：旧草稿、旧基线、最新来源、重建分镜
    const shown = await (await getDraft(origin, ISSUE)).json();
    assert.equal(shown.version, 1, '磁盘仍是 v1');
    assert.equal(shown.draft.shots[0].narration, '冲突前', '旧草稿原样可读');
    assert.equal(shown.draft.shots[0].locked, true, '旧草稿锁定状态原样');
    assert.deepEqual(shown.conflict, {kind: 'source_drift', baseline}, '冲突标记带旧基线');
    assert.notEqual(shown.sources.production.sha256, baseline.production.sha256, 'sources 是最新重算指纹');
    assert.deepEqual(shown.storyboard.shots.find(shot => shot.id === 'shot-02').candidateIds, ['V02', 'V03'],
      '重建分镜按最新来源挂接，供人工比较');
    assert.deepEqual(shown.writable, {enabled: false, reason: 'source_drift'}, '漂移即只读冲突，不暗示刷新能解决');

    // 所有写路径统一 409：保存与解锁都不落盘、不换基线
    const save = await putDraft(origin, ISSUE, {baseRevision: 1, doc: {
      ...shown.draft, shots: shown.draft.shots.map(shot => ({...shot, narration: shot.id === 'shot-01' ? '不该落盘' : shot.narration}))}});
    assert.equal(save.status, 409, '保存被漂移拦截');
    const saveBody = await save.json();
    assert.equal(saveBody.currentVersion, 1);
    assert.match(saveBody.error, /只读冲突|来源/);
    noAbsolutePaths(saveBody, base);

    const unlock = await unlockShot(origin, ISSUE, 'shot-01', 1);
    assert.equal(unlock.status, 409, '解锁同样被漂移拦截');
    const unlockBody = await unlock.json();
    assert.equal(unlockBody.currentVersion, 1);
    assert.match(unlockBody.error, /只读冲突|来源/);

    const disk = await readDiskDraft(projects);
    assert.equal(disk.version, 1, '磁盘保持 v1');
    assert.equal(disk.doc.shots[0].narration, '冲突前', '漂移编辑未落盘');
    assert.equal(disk.doc.shots[0].locked, true, '锁定状态未被解锁改动');
    assert.deepEqual(disk.sources, baseline, '基线未被自动替换');
  }, {write: true});
  await rm(base, {recursive: true, force: true});
});

test('首存漂移：快照回执过期时 PUT 0 得 409 与当前版本 0，磁盘无草稿', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-drift1-'));
  const {projects, web} = await makeWorkspace(base);
  const productionPath = join(projects, ISSUE, '制作', 'production.json');
  await withServer(projects, web, async origin => {
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    await writeFile(productionPath, JSON.stringify({videos: []}));
    const staleFirst = await putDraft(origin, ISSUE, firstSavePayload(snapshot));
    assert.equal(staleFirst.status, 409);
    const body = await staleFirst.json();
    assert.equal(body.currentVersion, 0, '尚无草稿时报当前版本 0');
    assert.match(body.error, /只读冲突|来源/);
    noAbsolutePaths(body, base);
    await assert.rejects(() => lstat(join(projects, ISSUE, '制作', 'workbench-draft.json')), '首存漂移不落盘');
  }, {write: true});
  await rm(base, {recursive: true, force: true});
});

test('伪造与非法输入一律 400 且不落盘：不可改原始字段/候选，unlock 必须独立命令', async () => {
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
      await assert.rejects(() => lstat(draftPath).then(info => { if (!info.isFile()) throw new Error('not-file'); }), '非法输入不落盘');
    };

    await reject(firstSavePayload(snapshot, shots => { shots[0].source = 'assets/forged.mp4'; }), /shot-01/, '改来源');
    await reject(firstSavePayload(snapshot, shots => { shots[0].candidateIds = ['V01', 'V99']; }), /shot-01/, '注入候选');
    await reject(firstSavePayload(snapshot, shots => { shots[1].start = 0; shots[1].end = 3; }), /shot-02/, '改原始时间');
    await reject(firstSavePayload(snapshot, shots => { shots[0].captionTexts = ['伪造字幕']; }), /shot-01/, '改字幕');
    await reject(firstSavePayload(snapshot, shots => { shots[0].extra = 1; }), /未知字段/, '镜头未知字段');
    await reject({...firstSavePayload(snapshot), doc: {...snapshot.storyboard, projectId: '第99期-不存在'}}, /projectId/, 'projectId 与路径不符');
    await reject(firstSavePayload(snapshot, shots => { shots.push(structuredClone(shots[0])); }), /重复/, '重号镜头');
    await reject({baseRevision: 0, sources: snapshot.sources, doc: {projectId: ISSUE, shots: [], warnings: [], extra: 1}}, /未知字段/, 'doc 未知字段');
    await reject({baseRevision: 0, doc: snapshot.storyboard}, /sources/, '首存缺来源回执');
    await reject({baseRevision: -1, sources: snapshot.sources, doc: snapshot.storyboard}, /baseRevision/, '负版本');
    await reject({baseRevision: 1.5, sources: snapshot.sources, doc: snapshot.storyboard}, /baseRevision/, '非整数版本');
    await reject({baseRevision: 0, sources: snapshot.sources, doc: snapshot.storyboard, extra: 1}, /未知字段|无效/, '顶层未知字段');
    await reject({baseRevision: 0, sources: {...snapshot.sources, production: {bytes: 1, sha256: 'zz'}}, doc: snapshot.storyboard}, /sha256|无效/, '指纹格式非法');
    await reject({baseRevision: 1, sources: snapshot.sources, doc: snapshot.storyboard}, /sources/, '非首存不允许回执指纹');
    // unlock 命令形状：独立 PUT，不与 doc 打包
    await reject({action: 'unlock', shotId: 'shot-01', confirmed: true, baseRevision: 0, doc: snapshot.storyboard}, /未知字段/, '解锁不得携带 doc');
    await reject({action: 'lock', shotId: 'shot-01', confirmed: true, baseRevision: 0}, /action/, '不支持其他 action');
    await reject({action: 'unlock', shotId: 'shot-01', confirmed: false, baseRevision: 0}, /确认/, '解锁必须显式确认');
    await reject({action: 'unlock', shotId: '', confirmed: true, baseRevision: 0}, /shotId/, 'shotId 非空');
    await reject({action: 'unlock', shotId: 'shot-01', confirmed: true, baseRevision: -2}, /baseRevision/, '解锁版本非法');
    await reject({action: 'unlock', shotId: 'shot-01', confirmed: true}, /baseRevision/, '解锁必须携带版本');

    const badType = await putDraft(origin, ISSUE, '{"baseRevision":0}', {contentType: 'text/plain'});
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
    const unlockUnknown = await unlockShot(origin, '第99期-不存在', 'shot-01', 0);
    assert.equal(unlockUnknown.status, 404, '未知项目同样不可解锁');
  }, {write: true});
    await assert.rejects(() => readFile(draftPath), '全程未产生草稿文件');
  await rm(base, {recursive: true, force: true});
});

test('方法与路径：仅 GET/PUT storyboard-draft，POST 与 /unlock 子路径均已撤下', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-method-'));
  const {projects, web} = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const deleted = await fetch(draftUrl(origin, ISSUE), {method: 'DELETE', headers: {Origin: origin}});
    assert.equal(deleted.status, 405);
    assert.equal(deleted.headers.get('allow'), 'GET, PUT');
    const posted = await fetch(draftUrl(origin, ISSUE), {method: 'POST', headers: {Origin: origin}});
    assert.equal(posted.status, 405, 'unlock 不再用 POST');
    assert.equal(posted.headers.get('allow'), 'GET, PUT');
    const unlockPath = await fetch(`${draftUrl(origin, ISSUE)}/unlock`, {method: 'POST',
      headers: {'Content-Type': 'application/json', Origin: origin}, body: '{}'});
    assert.equal(unlockPath.status, 405, 'POST 子路径已撤下，按未知 API 路径处理');
    assert.equal(unlockPath.headers.get('allow'), 'GET');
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
      const res = await putDraft(origin, ISSUE, {baseRevision: version1, doc});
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
    const untouched = await attempt(shots => { shots[1].narration = '锁镜不动时的正常编辑'; },
      '未触及锁定镜头的保存放行', {status: 200, pattern: /锁定/});
    assert.equal(untouched.draft.shots[0].narration, '已锁定版');
    assert.equal(untouched.draft.shots[1].narration, '锁镜不动时的正常编辑');
    const currentAfterEdit = untouched.version; // version1 + 1

    // 解锁：独立 PUT 命令，显式确认并携带当前持久化版本
    const noConfirm = await unlockShot(origin, ISSUE, 'shot-01', currentAfterEdit, false);
    assert.equal(noConfirm.status, 400);
    const wrongVersion = await unlockShot(origin, ISSUE, 'shot-01', version1);
    assert.equal(wrongVersion.status, 409);
    assert.equal((await wrongVersion.json()).currentVersion, currentAfterEdit, '解锁携带过期版本同样 409');
    const unknownShot = await unlockShot(origin, ISSUE, 'shot-99', currentAfterEdit);
    assert.equal(unknownShot.status, 400);
    const notLocked = await unlockShot(origin, ISSUE, 'shot-02', currentAfterEdit);
    assert.equal(notLocked.status, 400);
    assert.match((await notLocked.json()).error, /未锁定/);

    const released = await unlockShot(origin, ISSUE, 'shot-01', currentAfterEdit);
    assert.equal(released.status, 200);
    const releasedBody = await released.json();
    assert.equal(releasedBody.version, currentAfterEdit + 1, '解锁推进持久化版本');
    assert.equal(releasedBody.draft.shots.find(shot => shot.id === 'shot-01').locked, false);
    assert.equal(releasedBody.draft.shots[0].narration, '已锁定版', '解锁不改内容');

    // 解锁后可编辑；普通保存允许把未锁镜头加锁
    const doc = copy(releasedBody.draft);
    doc.shots[0].narration = '解锁后的编辑';
    doc.shots[1].locked = true;
    const edit = await putDraft(origin, ISSUE, {baseRevision: releasedBody.version, doc});
    assert.equal(edit.status, 200, '解锁后可编辑，未锁镜头可加锁');
    const editBody = await edit.json();
    assert.equal(editBody.draft.shots[0].narration, '解锁后的编辑');
    assert.equal(editBody.draft.shots[1].locked, true);
    const disk = await readDiskDraft(projects);
    assert.equal(disk.version, editBody.version, '锁定状态随草稿落盘');
  }, {write: true});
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
  }, {write: true});
  const savedDisk = await readFile(draftPath);
  const before = await Promise.all(sourceFiles.map(path => readFile(path)));
  await withServer(projects, web, async origin => {
    const shown = await getDraft(origin, ISSUE);
    assert.equal(shown.status, 200, '回退后草稿仍可读');
    const shownBody = await shown.json();
    assert.equal(shownBody.version, 1);
    assert.equal(shownBody.draft.shots[0].prompt, '保留');
    assert.deepEqual(shownBody.writable, {enabled: false, reason: 'write_disabled'});
    const put = await putDraft(origin, ISSUE, {baseRevision: 1, doc: shownBody.draft});
    assert.equal(put.status, 403);
    const unlockAttempt = await unlockShot(origin, ISSUE, 'shot-01', 1);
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
    const lock = await unlockShot(origin, ISSUE, 'shot-01', 1);
    assert.equal(lock.status, 409);
  }, {write: true});
  assert.equal(await readFile(draftPath, 'utf8'), garbage, '损坏的草稿文件原样保留');
  await rm(base, {recursive: true, force: true});
});

test('符号链接不跟随：来源按缺失、草稿与制作目录与写锁按只读降级', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-links-'));
  const {projects, web} = await makeWorkspace(base);
  const outside = join(base, 'outside');
  await mkdir(outside, {recursive: true});
  await writeFile(join(outside, 'draft.json'), JSON.stringify(DRAFT_JSON));
  const productionPath = join(projects, ISSUE, '制作', 'production.json');
  // a) 来源是链接：不跟随，按缺失处理并告警，仍可基于降级分镜首存（基线 production=null）
  await rm(productionPath);
  await symlink(join(outside, 'draft.json'), productionPath);
  await withServer(projects, web, async origin => {
    const shown = await (await getDraft(origin, ISSUE)).json();
    assert.equal(shown.sources.production, null, '链接来源不读不指纹');
    assert.ok(shown.storyboard.warnings.some(text => text.includes('production.json') && text.includes('链接')), '告警不泄露绝对路径');
    const saved = await putDraft(origin, ISSUE, firstSavePayload(shown));
    assert.equal(saved.status, 200, '降级分镜可首存');
    const disk = await readDiskDraft(projects);
    assert.equal(disk.sources.production, null, '基线记录 null');
  }, {write: true});
  // b) 草稿文件是链接：不读不覆盖，GET 只读降级，PUT/unlock 拒绝
  const draftPath = join(projects, ISSUE, '制作', 'workbench-draft.json');
  await rm(draftPath);
  await symlink(join(outside, 'draft.json'), draftPath);
  await withServer(projects, web, async origin => {
    const shown = await getDraft(origin, ISSUE);
    assert.equal(shown.status, 404);
    const shownBody = await shown.json();
    assert.equal(shownBody.draft, null, '不通过链接读草稿');
    assert.deepEqual(shownBody.writable, {enabled: false, reason: 'draft_unsafe'});
    const saved = await putDraft(origin, ISSUE, firstSavePayload(shownBody));
    assert.equal(saved.status, 409, '草稿路径含链接拒绝写入');
    assert.match((await saved.json()).error, /链接|人工/);
    const lock = await unlockShot(origin, ISSUE, 'shot-01', 1);
    assert.equal(lock.status, 409);
  }, {write: true});
  assert.ok((await lstat(draftPath)).isSymbolicLink(), '链接本身未被破坏');
  // c) 制作目录是链接：整体只读降级，PUT 403
  const ISSUE_LINKED = '第11期-链接期';
  const linkedDir = join(projects, ISSUE_LINKED, '制作');
  await mkdir(join(projects, ISSUE_LINKED), {recursive: true});
  await mkdir(linkedDir, {recursive: true});
  await writeFile(join(linkedDir, 'draft.json'), JSON.stringify(DRAFT_JSON));
  await rename(linkedDir, join(outside, '制作-real'));
  await symlink(join(outside, '制作-real'), linkedDir);
  await withServer(projects, web, async origin => {
    const shown = await (await getDraft(origin, ISSUE_LINKED)).json();
    assert.deepEqual(shown.writable, {enabled: false, reason: 'draft_dir_unsafe'}, '链接制作目录标为不可写');
    assert.equal(shown.sources.draft, null, '不跟随目录链接读来源');
    const saved = await putDraft(origin, ISSUE_LINKED, {baseRevision: 1, doc: {projectId: ISSUE_LINKED, shots: [], warnings: []}});
    assert.equal(saved.status, 403, '链接制作目录拒绝写入');
    assert.match((await saved.json()).error, /链接|只读/);
  }, {write: true});
  // d) 写锁是链接（指向存在文件）：拒绝写入且不跟随
  await rm(draftPath);
  await rm(productionPath);
  await writeFile(productionPath, JSON.stringify(PRODUCTION_JSON));
  const lockPath = join(projects, ISSUE, '制作', 'workbench-draft.lock');
  await symlink(join(outside, 'draft.json'), lockPath);
  await withServer(projects, web, async origin => {
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    const put = await putDraft(origin, ISSUE, firstSavePayload(snapshot));
    assert.equal(put.status, 403, '写锁为链接时拒绝写入');
    assert.deepEqual((await put.json()).writable, {enabled: false, reason: 'write_locked'});
  }, {write: true});
  await rm(base, {recursive: true, force: true});
});

test('来源指纹按字段比对：回执键序不同不影响首存', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workbench-draft-order-'));
  const {projects, web} = await makeWorkspace(base);
  await withServer(projects, web, async origin => {
    const snapshot = await (await getDraft(origin, ISSUE)).json();
    const reordered = Object.fromEntries(Object.entries(snapshot.sources).map(([key, value]) =>
      [key, value === null ? null : {sha256: value.sha256, bytes: value.bytes}]));
    const payload = firstSavePayload(snapshot);
    payload.sources = reordered;
    const saved = await putDraft(origin, ISSUE, payload);
    assert.equal(saved.status, 200, '指纹按字段比对，不依赖 JSON 键序');
    assert.equal((await saved.json()).version, 1);
  }, {write: true});
  await rm(base, {recursive: true, force: true});
});
