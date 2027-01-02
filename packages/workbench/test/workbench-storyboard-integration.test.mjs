// 分镜构建与内存编辑的跨模块回归（第四批第2轮，4A1 + 4A2 模拟编辑）。
// 用临时模拟数据串联两个真实模块：tools/workbench-storyboard.mjs 只读构建 →
// tools/workbench-storyboard-edit.mjs 内存编辑。覆盖：未知时长补正与撤回、锁定
// 与版本、缺号/重号只读预览、同镜多次生成缺候选编号不猜且不同显式候选保留、
// 原输入不变。全部使用内存模拟数据，不读写真实 projects/.studio，不接服务，
// 不派发生成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStoryboard } from '../server/workbench-storyboard.mjs';
import {
  WorkbenchEditError, createSession, applyCommand,
  shotsFingerprint, sameFingerprint,
} from '../server/workbench-storyboard-edit.mjs';

const throwsCode = (fn, code, note) => {
  assert.throws(fn, error => error instanceof WorkbenchEditError && error.code === code, `应抛出 ${code}：${note ?? ''}`);
};
const deepFreeze = value => {
  if (value && typeof value === 'object') for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
};

// 模拟一期（projectId mock-11）：shot-01 带工程 flow 佐证，shot-02 两级时间均异常
// （未知时长占位），shot-03 正常；字幕跨镜。production 里同镜两次生成缺显式候选
// 编号、两条显式 video_id 候选、一条 id 记录。缺号/重号模拟上游脏数据；
// fixUpstream 模拟人工在上游修正后重建（模块自身不自动修补，见 4A1 只读约定）。
function makeMockIssue({fixUpstream = false} = {}) {
  const draft = {shots: [
    {id: 'shot-01', source: 'assets/shot-01.mp4', start: 0, end: 4},
    {id: 'shot-02', source: 'assets/shot-02.mp4', start: -1, end: 2}, // 两级时间都异常 → 未知占位
    {id: 'shot-03', source: 'assets/shot-03.mp4', start: 8, end: 12},
  ], captions: [{start: 2, end: 6, text: '跨镜字幕'}]};
  const project = {shots: [
    {id: 'shot-01', start: 0, end: 4,
      flow: {prompt: '保留主体，低机位推近', duration_seconds: 6, start_frame: 'first-01.png'}},
    {id: 'shot-02', start: 9, end: 3}, // 时间同样异常
    {id: 'shot-03', start: 8, end: 12},
  ]};
  const videos = [
    {shot: 'shot-01', start_frame: 'C01', attempt: 1}, // 缺候选编号：不猜、不挂接
    {shot: 'shot-01', start_frame: 'C01', attempt: 2},
    {video_id: 'mock-shot-01-a01', shot: 'shot-01'}, // 显式候选，按记录顺序保留
    {video_id: 'mock-shot-01-a02', shot: 'shot-01'},
    {id: 'mock-shot-03', shot: 'shot-03'},
  ];
  if (!fixUpstream) {
    project.shots.push(
      {id: ''}, // 缺号：保持只读预览
      {id: 'shot-01', source: 'assets/shot-01-b.mp4', start: 12, end: 16}, // 重号
    );
  }
  return {projectId: 'mock-11', draft, project, production: {videos}};
}

test('缺号与重号保持只读预览：构建保留镜头并告警，载入编辑会话被拒，输入不变', () => {
  const input = makeMockIssue();
  const inputSnapshot = JSON.stringify(input);
  const built = buildStoryboard(deepFreeze(input));
  assert.equal(built.projectId, 'mock-11');
  assert.equal(built.shots.length, 5, '缺号与重号镜头保留在预览中');
  assert.deepEqual(built.shots.map(shot => shot.id), ['shot-01', 'shot-02', 'shot-03', '', 'shot-01']);
  assert.deepEqual(built.shots.map(shot => shot.candidateIds),
    [[], [], ['mock-shot-03'], [], []], '重号镜头候选全部不挂接，其余按显式证据挂接');
  assert.equal(built.shots[3].source, null, '缺号镜头可预览（来源待人工指定）');
  for (const key of [
    '镜头缺编号：第 4 项',
    '工程镜头编号重复：shot-01',
    '时间异常：shot-02',
    '来源不明：第 4 项（缺编号）',
    '视频记录缺编号：第 1 项',
    '视频记录缺编号：第 2 项',
    '镜头编号重复，视频记录未挂接：mock-shot-01-a01→shot-01',
    '镜头编号重复，视频记录未挂接：mock-shot-01-a02→shot-01',
    '无视频记录：shot-02',
    '无视频记录：第 4 项（缺编号）',
  ]) assert.ok(built.warnings.includes(key), `应有告警：${key}`);
  assert.equal(JSON.stringify(input), inputSnapshot, '构建不改输入');

  const builtSnapshot = JSON.stringify(built);
  throwsCode(() => createSession(built), 'INVALID_SHAPE', '缺号镜头不能载入编辑会话');
  const withoutBlank = {...built, shots: built.shots.filter(shot => shot.id)}; // 模拟缺号已在上游剔除
  throwsCode(() => createSession(withoutBlank), 'INVALID_SHAPE', '重号镜头不能载入编辑会话');
  assert.equal(JSON.stringify(built), builtSnapshot, '失败的载入尝试不改预览');
});

test('串联两模块：未知时长补正与撤回、锁定屏障、版本冲突、候选与输入不变', () => {
  const input = makeMockIssue({fixUpstream: true});
  const inputSnapshot = JSON.stringify(input);
  const built = buildStoryboard(deepFreeze(input));
  assert.deepEqual(built.warnings,
    ['时间异常：shot-02', '视频记录缺编号：第 1 项', '视频记录缺编号：第 2 项', '无视频记录：shot-02']);
  assert.deepEqual(built.shots.map(shot => shot.candidateIds),
    [['mock-shot-01-a01', 'mock-shot-01-a02'], [], ['mock-shot-03']],
    '缺显式编号的两次生成不猜不挂接，不同显式候选按记录顺序保留');
  assert.equal(built.shots[0].duration, 6, 'flow.duration_seconds 优先于 end-start');
  assert.deepEqual(built.shots[0].captionTexts, ['跨镜字幕'], '字幕跨镜按时间相交展示');
  assert.deepEqual(built.shots.map(shot => shot.narration), ['', '', ''], '字幕不推断为旁白');

  const s0 = createSession(built);
  assert.deepEqual(s0.doc.warnings,
    [...built.warnings, '分镜 shot-02 无可用时间，以未知时长（0）占位载入，可补正时长']);
  const builtSnapshot = JSON.stringify(built);
  assert.deepEqual([s0.doc.shots[1].start, s0.doc.shots[1].end, s0.doc.shots[1].duration], [0, 0, 0]);

  // 未知时长：占位载入 → 补正 → 撤回回到未知 → 再补正
  const r1 = applyCommand(s0, {type: 'edit', shotId: 'shot-02', field: 'duration', value: 3.5, baseRevision: 0});
  assert.equal(r1.session.doc.shots[1].duration, 3.5, '补正未知时长');
  assert.deepEqual([r1.session.doc.shots[1].start, r1.session.doc.shots[1].end], [0, 0], '原始时间不随补正变化');
  const u1 = applyCommand(r1.session, {type: 'undo', baseRevision: 1});
  assert.equal(u1.session.doc.shots[1].duration, 0, '撤回恢复未知时长占位');
  assert.equal(u1.session.revision, 2, '撤回本身推进版本');
  const r2 = applyCommand(u1.session, {type: 'edit', shotId: 'shot-02', field: 'duration', value: 3.5, baseRevision: 2});
  const r3 = applyCommand(r2.session, {type: 'edit', shotId: 'shot-01', field: 'narration', value: '配音稿旁白', baseRevision: 3});
  assert.equal(r3.session.revision, 4);

  // 锁定与版本：锁定是撤回屏障，旧版本命令不生效，撤回 unlock 恢复锁定
  const r4 = applyCommand(r3.session, {type: 'lock', shotId: 'shot-03', baseRevision: 4});
  assert.equal(r4.session.revision, 5);
  throwsCode(() => applyCommand(r4.session, {type: 'undo', baseRevision: 5}), 'UNDO_LOCK_FORBIDDEN', '普通撤回不得解除锁定');
  throwsCode(() => applyCommand(r4.session, {type: 'edit', shotId: 'shot-01', field: 'narration', value: '迟到的旧改动', baseRevision: 3}),
    'REVISION_CONFLICT', '旧版本命令不生效');
  throwsCode(() => applyCommand(r4.session, {type: 'edit', shotId: 'shot-03', field: 'duration', value: 5, baseRevision: 5}),
    'LOCKED', '锁定镜头禁止改写');
  const r5 = applyCommand(r4.session, {type: 'unlock', shotId: 'shot-03', baseRevision: 5});
  const u2 = applyCommand(r5.session, {type: 'undo', baseRevision: 6});
  assert.equal(u2.session.doc.shots[2].locked, true, '撤回 unlock 恢复锁定');
  assert.equal(u2.session.revision, 7);
  throwsCode(() => applyCommand(u2.session, {type: 'undo', baseRevision: 7}),
    'UNDO_LOCK_FORBIDDEN', '锁定再次构成屏障，更早的编辑不可跳过撤回');
  assert.equal(u2.session.doc.shots[1].duration, 3.5, '屏障挡住后补正保持');
  assert.equal(u2.session.doc.shots[0].narration, '配音稿旁白');

  // 候选、来源与输入不变：候选不可编辑，全程不动 candidateIds
  throwsCode(() => applyCommand(u2.session, {type: 'edit', shotId: 'shot-01', field: 'candidateIds', value: ['x'], baseRevision: 7}),
    'INVALID_SHAPE', '候选编号不可编辑');
  assert.deepEqual(u2.session.doc.shots.map(shot => shot.candidateIds),
    [['mock-shot-01-a01', 'mock-shot-01-a02'], [], ['mock-shot-03']], '候选全程保留');
  assert.equal(u2.session.doc.shots[0].source, 'assets/shot-01.mp4', '原始来源不变');
  assert.equal(JSON.stringify(built), builtSnapshot, '编辑会话不改构建输出');
  assert.equal(JSON.stringify(input), inputSnapshot, '全程不改原始输入');
});

test('无锁会话可完整撤回到初始：撤回后指纹一致，历史耗尽报 EMPTY_HISTORY', () => {
  const input = makeMockIssue({fixUpstream: true});
  const inputSnapshot = JSON.stringify(input);
  const built = buildStoryboard(deepFreeze(input));
  const builtSnapshot = JSON.stringify(built);
  const s0 = createSession(built);
  const r1 = applyCommand(s0, {type: 'edit', shotId: 'shot-01', field: 'prompt', value: '新提示词', baseRevision: 0});
  const r2 = applyCommand(r1.session, {type: 'edit', shotId: 'shot-02', field: 'duration', value: 3.5, baseRevision: 1});
  const r3 = applyCommand(r2.session, {type: 'edit', shotId: 'shot-03', field: 'referenceIds', value: ['mat-3'], baseRevision: 2});
  const u1 = applyCommand(r3.session, {type: 'undo', baseRevision: 3});
  const u2 = applyCommand(u1.session, {type: 'undo', baseRevision: 4});
  const u3 = applyCommand(u2.session, {type: 'undo', baseRevision: 5});
  assert.equal(u3.session.history.length, 0, '历史逐级清空');
  assert.equal(u3.session.revision, 6, '三次撤回各推进一版');
  assert.deepEqual(u3.session.doc.shots, s0.doc.shots, '全部撤回后镜头与初始一致');
  assert.equal(sameFingerprint(shotsFingerprint(s0.doc.shots), shotsFingerprint(u3.session.doc.shots)), true);
  assert.deepEqual(u3.session.doc.shots.map(shot => shot.candidateIds),
    [['mock-shot-01-a01', 'mock-shot-01-a02'], [], ['mock-shot-03']], '撤回不动候选');
  throwsCode(() => applyCommand(u3.session, {type: 'undo', baseRevision: 6}), 'EMPTY_HISTORY', '历史耗尽');
  assert.equal(JSON.stringify(built), builtSnapshot, '撤回不改构建输出');
  assert.equal(JSON.stringify(input), inputSnapshot, '全程不改原始输入');
});
