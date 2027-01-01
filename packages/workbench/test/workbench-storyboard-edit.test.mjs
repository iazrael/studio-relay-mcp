// 分镜内存编辑与撤回的单元测试（第四批第1轮）。
// 全部使用临时模拟数据，不读写真实 projects/.studio，不派发生成。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WorkbenchEditError, EDITABLE_FIELDS,
  validateDoc, createSession, applyCommand,
  shotFingerprint, shotsFingerprint, sameFingerprint, diffShots,
} from '../server/workbench-storyboard-edit.mjs';

const shot = overrides => ({
  id: 'shot-1', source: 'assets/a.mp4', start: 0, end: 5, duration: 5,
  captionTexts: [], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: [],
  ...overrides,
});
const demoDoc = () => ({
  projectId: 'demo-10',
  shots: [
    shot({ id: 'shot-1', source: 'assets/a.mp4', start: 0, end: 5, duration: 5 }),
    shot({ id: 'shot-2', source: null, start: 5, end: 9, duration: 4, narration: '开场旁白', prompt: '清晨街道，低机位', referenceIds: ['mat-1'], captionTexts: ['字幕一'] }),
    shot({ id: 'shot-3', source: 'assets/c.mp4', start: 9, end: 12, duration: 3, locked: true, candidateIds: ['cand-9'] }),
  ],
  warnings: [],
});
const throwsCode = (fn, code) => {
  assert.throws(fn, error => error instanceof WorkbenchEditError && error.code === code, `应抛出 ${code}`);
};

test('validateDoc 校验结构：合法通过、拒绝未知字段与坏值、结果不与输入共享引用', () => {
  const raw = demoDoc();
  const doc = validateDoc(raw);
  assert.equal(doc.projectId, 'demo-10');
  assert.deepEqual(Object.keys(doc), ['projectId', 'shots', 'warnings']);
  doc.shots[1].referenceIds.push('x');
  assert.deepEqual(raw.shots[1].referenceIds, ['mat-1'], '校验结果不得与输入共享数组');

  throwsCode(() => validateDoc({ ...demoDoc(), extra: 1 }), 'UNKNOWN_FIELD');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [{ ...shot(), extra: 1 }] }), 'UNKNOWN_FIELD');
  throwsCode(() => validateDoc({ ...demoDoc(), projectId: '' }), 'INVALID_SHAPE');
  throwsCode(() => validateDoc({ ...demoDoc(), warnings: [1] }), 'INVALID_SHAPE');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [shot({ id: 'a' }), shot({ id: 'a', source: 'assets/b.mp4' })] }), 'INVALID_SHAPE', '分镜 id 重复应拒绝');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [shot({ duration: 0 })] }), 'INVALID_SHAPE');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [shot({ duration: -2 })] }), 'INVALID_SHAPE');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [shot({ duration: Infinity })] }), 'INVALID_SHAPE');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [shot({ duration: NaN })] }), 'INVALID_SHAPE');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [shot({ start: 6, end: 5 })] }), 'INVALID_SHAPE');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [shot({ source: 3 })] }), 'INVALID_SHAPE');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [shot({ locked: 'yes' })] }), 'INVALID_SHAPE');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [shot({ referenceIds: ['a', 'a'] })] }), 'INVALID_SHAPE');
  throwsCode(() => validateDoc({ ...demoDoc(), shots: [shot({ referenceIds: [''] })] }), 'INVALID_SHAPE');
  throwsCode(() => createSession({ ...demoDoc(), shots: 'no' }), 'INVALID_SHAPE');
});

test('编辑旁白/提示词/参考素材/时长：目标更新、其余镜头与原始字段保持、输入不被改写', () => {
  const raw = demoDoc();
  const s0 = createSession(raw);
  const rawSnapshot = JSON.stringify(raw);
  assert.deepEqual(EDITABLE_FIELDS, ['narration', 'prompt', 'referenceIds', 'duration']);

  const r1 = applyCommand(s0, { type: 'edit', shotId: 'shot-2', field: 'narration', value: '新的开场', baseRevision: 0 });
  assert.equal(r1.applied.changed, true);
  assert.equal(r1.session.revision, 1);
  assert.equal(r1.session.history.length, 1);
  assert.equal(r1.session.doc.shots[1].narration, '新的开场');
  assert.equal(r1.session.doc.shots[1].duration, 4, '未编辑字段保持');
  assert.equal(r1.session.doc.shots[1].source, null);
  assert.equal(r1.session.doc.shots[1].start, 5);
  assert.equal(r1.session.doc.shots[1].end, 9);
  assert.deepEqual(r1.session.doc.shots[0], s0.doc.shots[0], '其他镜头保持');
  assert.deepEqual(r1.session.doc.shots[2], s0.doc.shots[2], '其他镜头保持');
  assert.equal(JSON.stringify(raw), rawSnapshot, '输入文档不被改写');

  const r2 = applyCommand(r1.session, { type: 'edit', shotId: 'shot-2', field: 'prompt', value: '黄昏街道', baseRevision: 1 });
  assert.equal(r2.session.doc.shots[1].prompt, '黄昏街道');

  const refs = ['mat-7', 'mat-8'];
  const r3 = applyCommand(r2.session, { type: 'edit', shotId: 'shot-2', field: 'referenceIds', value: refs, baseRevision: 2 });
  assert.deepEqual(r3.session.doc.shots[1].referenceIds, ['mat-7', 'mat-8']);
  refs.push('late-mutation');
  assert.deepEqual(r3.session.doc.shots[1].referenceIds, ['mat-7', 'mat-8'], '命令传入的数组必须被拷贝');

  const r4 = applyCommand(r3.session, { type: 'edit', shotId: 'shot-1', field: 'duration', value: 6.5, baseRevision: 3 });
  assert.equal(r4.session.doc.shots[0].duration, 6.5, '时长是可编辑目标时长');
  assert.equal(r4.session.doc.shots[0].start, 0, '原始时间保持');
  assert.equal(r4.session.doc.shots[0].end, 5, '原始时间保持');
});

test('无效输入拒绝且状态不变：坏时长、无效编号、未知镜头、不可编辑字段、未知字段与类型', () => {
  const s0 = createSession(demoDoc());
  const snapshot = JSON.stringify(s0);
  const bad = (command, code, note) => {
    throwsCode(() => applyCommand(s0, command), code);
    assert.equal(JSON.stringify(s0), snapshot, `失败命令不得改状态：${note ?? code}`);
  };

  bad({ type: 'edit', shotId: 'shot-2', field: 'duration', value: 0, baseRevision: 0 }, 'INVALID_SHAPE', '时长为零');
  bad({ type: 'edit', shotId: 'shot-2', field: 'duration', value: -3, baseRevision: 0 }, 'INVALID_SHAPE', '时长为负');
  bad({ type: 'edit', shotId: 'shot-2', field: 'duration', value: Infinity, baseRevision: 0 }, 'INVALID_SHAPE', '时长无穷');
  bad({ type: 'edit', shotId: 'shot-2', field: 'duration', value: NaN, baseRevision: 0 }, 'INVALID_SHAPE', '时长 NaN');
  bad({ type: 'edit', shotId: 'shot-2', field: 'duration', value: '4', baseRevision: 0 }, 'INVALID_SHAPE', '时长为字符串');
  bad({ type: 'edit', shotId: 'shot-2', field: 'referenceIds', value: ['m1', ''], baseRevision: 0 }, 'INVALID_SHAPE', '空编号');
  bad({ type: 'edit', shotId: 'shot-2', field: 'referenceIds', value: ['m1', 'm1'], baseRevision: 0 }, 'INVALID_SHAPE', '重复编号');
  bad({ type: 'edit', shotId: 'shot-2', field: 'referenceIds', value: 'm1', baseRevision: 0 }, 'INVALID_SHAPE', '非数组编号');
  bad({ type: 'edit', shotId: 'shot-2', field: 'narration', value: 42, baseRevision: 0 }, 'INVALID_SHAPE', '旁白非字符串');
  bad({ type: 'edit', shotId: 'shot-x', field: 'narration', value: 'x', baseRevision: 0 }, 'SHOT_NOT_FOUND', '未知镜头编号');
  for (const field of ['id', 'source', 'start', 'end', 'captionTexts', 'locked', 'candidateIds']) {
    bad({ type: 'edit', shotId: 'shot-2', field, value: field === 'locked' ? true : 'x', baseRevision: 0 }, 'INVALID_SHAPE', `不可编辑字段 ${field}`);
  }
  bad({ type: 'edit', shotId: 'shot-2', field: 'narration', value: 'x', baseRevision: 0, extra: 1 }, 'UNKNOWN_FIELD', '命令未知字段');
  bad({ type: 'teleport', shotId: 'shot-2', baseRevision: 0 }, 'UNKNOWN_COMMAND', '未知命令类型');
  bad({ type: 'edit', shotId: 'shot-2', field: 'narration', value: 'x' }, 'INVALID_SHAPE', '缺 baseRevision');
});

test('锁定镜头不可改写、不可移动、不可被跨位挤动', () => {
  const s0 = createSession(demoDoc()); // shot-3 默认锁定
  const snapshot = JSON.stringify(s0);
  for (const field of EDITABLE_FIELDS) {
    const value = field === 'duration' ? 9 : field === 'referenceIds' ? ['m2'] : field === 'narration' ? 'x' : 'y';
    throwsCode(() => applyCommand(s0, { type: 'edit', shotId: 'shot-3', field, value, baseRevision: 0 }), 'LOCKED');
    assert.equal(JSON.stringify(s0), snapshot, '锁定拒绝后状态不变');
  }
  throwsCode(() => applyCommand(s0, { type: 'move', shotId: 'shot-3', toIndex: 0, baseRevision: 0 }), 'LOCKED');
  // shot-1 从 0 移到 2 会跨位挤动 shot-2 与 shot-3（锁定）→ 拒绝
  throwsCode(() => applyCommand(s0, { type: 'move', shotId: 'shot-1', toIndex: 2, baseRevision: 0 }), 'LOCKED');
  // 移到 1 只让 shot-2 让位（未锁定）→ 允许，锁定镜头位置不变
  const moved = applyCommand(s0, { type: 'move', shotId: 'shot-1', toIndex: 1, baseRevision: 0 });
  assert.deepEqual(moved.session.doc.shots.map(s => s.id), ['shot-2', 'shot-1', 'shot-3']);
  assert.equal(moved.session.doc.shots[2].locked, true);
  assert.equal(JSON.stringify(s0), snapshot, '入参 session 不被改写');
});

test('挤动锁定镜头必须拒绝：跨位区间含锁定镜头时命令失败', () => {
  const doc = demoDoc();
  doc.shots[0].locked = true; // 仅 shot-1 锁定
  doc.shots[2].locked = false;
  const s0 = createSession(doc);
  throwsCode(() => applyCommand(s0, { type: 'move', shotId: 'shot-2', toIndex: 0, baseRevision: 0 }), 'LOCKED');
  assert.deepEqual(s0.doc.shots.map(s => s.id), ['shot-1', 'shot-2', 'shot-3'], '拒绝后顺序不变');
  // shot-3 从 2 移到 1：区间只含自身与 shot-2（未锁定）→ 允许，shot-1 位置不变
  const moved = applyCommand(s0, { type: 'move', shotId: 'shot-3', toIndex: 1, baseRevision: 0 });
  assert.deepEqual(moved.session.doc.shots.map(s => s.id), ['shot-1', 'shot-3', 'shot-2']);
});

test('锁定与解锁是独立显式操作，重复操作拒绝', () => {
  const s0 = createSession(demoDoc());
  const r1 = applyCommand(s0, { type: 'lock', shotId: 'shot-2', baseRevision: 0 });
  assert.equal(r1.session.doc.shots[1].locked, true);
  assert.equal(r1.session.revision, 1);
  throwsCode(() => applyCommand(r1.session, { type: 'edit', shotId: 'shot-2', field: 'narration', value: 'x', baseRevision: 1 }), 'LOCKED');
  const r2 = applyCommand(r1.session, { type: 'unlock', shotId: 'shot-2', baseRevision: 1 });
  assert.equal(r2.session.doc.shots[1].locked, false);
  const r3 = applyCommand(r2.session, { type: 'edit', shotId: 'shot-2', field: 'narration', value: '解锁后可改', baseRevision: 2 });
  assert.equal(r3.session.doc.shots[1].narration, '解锁后可改');
  throwsCode(() => applyCommand(s0, { type: 'lock', shotId: 'shot-3', baseRevision: 0 }), 'ALREADY_LOCKED');
  throwsCode(() => applyCommand(s0, { type: 'unlock', shotId: 'shot-1', baseRevision: 0 }), 'ALREADY_UNLOCKED');
});

test('排序：move 到新下标、不改动字段，同位置为空操作，越界拒绝', () => {
  const doc = demoDoc();
  doc.shots[2].locked = false; // 全部解锁便于排序
  const s0 = createSession(doc);
  const r1 = applyCommand(s0, { type: 'move', shotId: 'shot-1', toIndex: 2, baseRevision: 0 });
  assert.deepEqual(r1.session.doc.shots.map(s => s.id), ['shot-2', 'shot-3', 'shot-1']);
  const r2 = applyCommand(r1.session, { type: 'move', shotId: 'shot-3', toIndex: 0, baseRevision: 1 });
  assert.deepEqual(r2.session.doc.shots.map(s => s.id), ['shot-3', 'shot-2', 'shot-1']);
  assert.equal(r2.session.revision, 2);
  assert.deepEqual(r2.session.doc.shots.find(s => s.id === 'shot-2'), s0.doc.shots[1], '排序不改动镜头字段');

  const noop = applyCommand(r2.session, { type: 'move', shotId: 'shot-2', toIndex: 1, baseRevision: 2 });
  assert.equal(noop.applied.changed, false);
  assert.equal(noop.session.revision, 2, '空操作不推进版本');
  assert.ok(noop.session.doc.warnings.length > r2.session.doc.warnings.length, '空操作记 warning');

  throwsCode(() => applyCommand(r2.session, { type: 'move', shotId: 'shot-2', toIndex: 3, baseRevision: 2 }), 'INVALID_SHAPE');
  throwsCode(() => applyCommand(r2.session, { type: 'move', shotId: 'shot-2', toIndex: -1, baseRevision: 2 }), 'INVALID_SHAPE');
});

test('输入不变（同值编辑）不产生新版本、不进历史，仅记 warning', () => {
  const s0 = createSession(demoDoc());
  const noopText = applyCommand(s0, { type: 'edit', shotId: 'shot-2', field: 'narration', value: '开场旁白', baseRevision: 0 });
  assert.equal(noopText.applied.changed, false);
  assert.equal(noopText.session.revision, 0);
  assert.equal(noopText.session.history.length, 0);
  assert.equal(noopText.session.doc.warnings.length, 1);
  assert.deepEqual(noopText.session.doc.shots, s0.doc.shots);
  const noopRefs = applyCommand(s0, { type: 'edit', shotId: 'shot-2', field: 'referenceIds', value: ['mat-1'], baseRevision: 0 });
  assert.equal(noopRefs.applied.changed, false);
  const noopDuration = applyCommand(s0, { type: 'edit', shotId: 'shot-2', field: 'duration', value: 4, baseRevision: 0 });
  assert.equal(noopDuration.applied.changed, false);
});

test('撤回上一步：LIFO 逐级恢复，撤回本身推进版本', () => {
  const s0 = createSession(demoDoc());
  const r1 = applyCommand(s0, { type: 'edit', shotId: 'shot-2', field: 'narration', value: '改过的旁白', baseRevision: 0 });
  const r2 = applyCommand(r1.session, { type: 'edit', shotId: 'shot-1', field: 'duration', value: 8, baseRevision: 1 });
  const u1 = applyCommand(r2.session, { type: 'undo', baseRevision: 2 });
  assert.equal(u1.applied.kind, 'undo');
  assert.equal(u1.session.doc.shots[0].duration, 5, '先撤回最近一次：时长恢复');
  assert.equal(u1.session.doc.shots[1].narration, '改过的旁白', '更早的修改保留');
  assert.equal(u1.session.revision, 3, '撤回本身推进版本');
  const u2 = applyCommand(u1.session, { type: 'undo', baseRevision: 3 });
  assert.equal(u2.session.doc.shots[1].narration, '开场旁白', '再撤回：旁白恢复原值');
  assert.equal(u2.session.history.length, 0);
  assert.deepEqual(u2.session.doc.shots, s0.doc.shots, '全部撤回后镜头与初始一致');
  throwsCode(() => applyCommand(u2.session, { type: 'undo', baseRevision: 4 }), 'EMPTY_HISTORY');
});

test('撤回锁定与参考素材修改：撤回恢复上一状态，不连带更早操作', () => {
  const s0 = createSession(demoDoc());
  const r1 = applyCommand(s0, { type: 'unlock', shotId: 'shot-3', baseRevision: 0 });
  const r2 = applyCommand(r1.session, { type: 'edit', shotId: 'shot-3', field: 'referenceIds', value: ['mat-9'], baseRevision: 1 });
  const u1 = applyCommand(r2.session, { type: 'undo', baseRevision: 2 });
  assert.deepEqual(u1.session.doc.shots[2].referenceIds, [], '参考素材恢复');
  assert.equal(u1.session.doc.shots[2].locked, false, '解锁状态保留（它是更早操作）');
  const u2 = applyCommand(u1.session, { type: 'undo', baseRevision: 3 });
  assert.equal(u2.session.doc.shots[2].locked, true, '撤回解锁操作本身');
});

test('旧版本命令与过期撤回被拒绝，不得覆盖新修改', () => {
  const s0 = createSession(demoDoc());
  const stale = { type: 'edit', shotId: 'shot-2', field: 'narration', value: '迟到的旧修改', baseRevision: 0 };
  const r1 = applyCommand(s0, stale);
  assert.equal(r1.session.doc.shots[1].narration, '迟到的旧修改');
  throwsCode(() => applyCommand(r1.session, stale), 'REVISION_CONFLICT', '同号命令重放基于旧版本');
  throwsCode(() => applyCommand(r1.session, { type: 'edit', shotId: 'shot-1', field: 'duration', value: 9, baseRevision: 0 }), 'REVISION_CONFLICT');
  assert.equal(r1.session.doc.shots[0].duration, 5, '拒绝后状态保持新修改');
  throwsCode(() => applyCommand(r1.session, { type: 'undo', baseRevision: 0 }), 'REVISION_CONFLICT', '过期撤回被拒');
  const u1 = applyCommand(r1.session, { type: 'undo', baseRevision: 1 });
  assert.equal(u1.session.doc.shots[1].narration, '开场旁白', '撤回恢复原旁白');
  throwsCode(() => applyCommand(u1.session, { type: 'edit', shotId: 'shot-2', field: 'narration', value: '再迟到的旧修改', baseRevision: 1 }), 'REVISION_CONFLICT', '撤回推进版本后，旧版本命令失效');
});

test('撤回遇新修改：版本比较不匹配时拒绝撤回（UNDO_CONFLICT）', () => {
  const s0 = createSession(demoDoc());
  const r1 = applyCommand(s0, { type: 'edit', shotId: 'shot-2', field: 'narration', value: '第一轮', baseRevision: 0 });
  // 白盒构造：绕过版本号直接改同一镜头且不留历史，模拟“待撤回操作之后又有新修改”。
  const tampered = {
    doc: validateDoc({ ...r1.session.doc, shots: r1.session.doc.shots.map(s => s.id === 'shot-2' ? { ...s, narration: '被别人又改过' } : s) }),
    revision: r1.session.revision,
    history: r1.session.history,
  };
  throwsCode(() => applyCommand(tampered, { type: 'undo', baseRevision: 1 }), 'UNDO_CONFLICT');
  // move 记录同样受版本比较保护
  const doc = demoDoc();
  doc.shots[2].locked = false;
  const m0 = createSession(doc);
  const m1 = applyCommand(m0, { type: 'move', shotId: 'shot-1', toIndex: 2, baseRevision: 0 });
  const mTampered = {
    doc: validateDoc({ ...m1.session.doc, shots: [...m1.session.doc.shots].reverse() }),
    revision: m1.session.revision,
    history: m1.session.history,
  };
  throwsCode(() => applyCommand(mTampered, { type: 'undo', baseRevision: 1 }), 'UNDO_CONFLICT');
});

test('版本比较覆盖顺序、时长、锁和编辑字段，忽略不可编辑字段', () => {
  const base = validateDoc(demoDoc());
  const reordered = validateDoc({ ...demoDoc(), shots: [...demoDoc().shots].reverse() });
  assert.equal(sameFingerprint(shotsFingerprint(base.shots), shotsFingerprint(reordered.shots)), false, '顺序变化可检出');
  assert.deepEqual(
    diffShots(base.shots, reordered.shots),
    [`顺序 ${JSON.stringify(['shot-1', 'shot-2', 'shot-3'])} → ${JSON.stringify(['shot-3', 'shot-2', 'shot-1'])}`],
    '顺序差异且无字段差异',
  );

  const untouched = validateDoc(demoDoc());
  untouched.shots[1].source = 'assets/other.mp4';
  untouched.shots[1].start = 5.5;
  untouched.shots[1].end = 9.5;
  untouched.shots[1].captionTexts = ['换字幕'];
  untouched.shots[1].candidateIds = ['c1'];
  assert.deepEqual(diffShots(base.shots, untouched.shots), [], '不可编辑字段不参与版本比较');
  assert.equal(sameFingerprint(shotsFingerprint(base.shots), shotsFingerprint(untouched.shots)), true);

  const edited = validateDoc(demoDoc());
  edited.shots[1].locked = true;
  edited.shots[1].duration = 4.5;
  edited.shots[1].narration = '旁白新';
  edited.shots[1].prompt = '提示词新';
  edited.shots[1].referenceIds = ['mat-2'];
  const diff = diffShots(base.shots, edited.shots);
  assert.equal(diff.length, 5);
  assert.ok(diff.some(t => t.includes('shot-2') && t.includes('锁定')));
  assert.ok(diff.some(t => t.includes('时长 4 → 4.5')));
  assert.ok(diff.some(t => t.includes('旁白')));
  assert.ok(diff.some(t => t.includes('提示词')));
  assert.ok(diff.some(t => t.includes('mat-2')));
  assert.deepEqual(shotFingerprint(edited.shots[1]), {
    id: 'shot-2', locked: true, duration: 4.5, narration: '旁白新', prompt: '提示词新', referenceIds: ['mat-2'],
  });
});

test('未知时长占位镜头可载入：其他镜头可编辑，可补正时长并撤回到未知', () => {
  const raw = demoDoc();
  raw.shots[1] = shot({ id: 'shot-2', source: null, start: 0, end: 0, duration: 0, narration: '开场旁白', prompt: '清晨街道，低机位' });
  const rawSnapshot = JSON.stringify(raw);
  const s0 = createSession(raw);
  assert.equal(s0.doc.shots[1].duration, 0, '未知时长占位载入');
  assert.ok(s0.doc.warnings.some(w => w.includes('shot-2') && w.includes('未知时长')), '载入时应有占位告警');
  assert.equal(JSON.stringify(raw), rawSnapshot, '载入不改输入');

  const r1 = applyCommand(s0, { type: 'edit', shotId: 'shot-1', field: 'narration', value: '别的镜头可改', baseRevision: 0 });
  assert.equal(r1.session.doc.shots[0].narration, '别的镜头可改', '占位不阻塞其他镜头');
  const r2 = applyCommand(r1.session, { type: 'edit', shotId: 'shot-2', field: 'prompt', value: '待定镜头', baseRevision: 1 });
  assert.equal(r2.session.doc.shots[1].prompt, '待定镜头', '占位镜头文本可编辑');

  const r3 = applyCommand(r2.session, { type: 'edit', shotId: 'shot-2', field: 'duration', value: 4, baseRevision: 2 });
  assert.equal(r3.session.doc.shots[1].duration, 4, '补正时长');
  assert.deepEqual(diffShots(r2.session.doc.shots, r3.session.doc.shots), ['分镜 shot-2 时长 0 → 4'], '补正进入版本比较');

  const u1 = applyCommand(r3.session, { type: 'undo', baseRevision: 3 });
  assert.equal(u1.session.doc.shots[1].duration, 0, '撤回恢复未知时长占位');
  assert.equal(u1.session.revision, 4, '撤回推进版本');

  throwsCode(() => applyCommand(u1.session, { type: 'edit', shotId: 'shot-1', field: 'duration', value: 0, baseRevision: 4 }), 'INVALID_SHAPE', '编辑目标仍严格正数');
  throwsCode(() => applyCommand(u1.session, { type: 'edit', shotId: 'shot-2', field: 'duration', value: 0, baseRevision: 4 }), 'INVALID_SHAPE', '不能改回未知');
  throwsCode(() => createSession({ ...demoDoc(), shots: [shot({ duration: 0 })] }), 'INVALID_SHAPE', '正常区间 duration=0 仍拒绝');
  throwsCode(() => createSession({ ...demoDoc(), shots: [shot({ start: 2, end: 2, duration: 0 })] }), 'INVALID_SHAPE', '零长区间 duration=0 仍拒绝');
  throwsCode(() => createSession({ ...demoDoc(), shots: [shot({ id: '' })] }), 'INVALID_SHAPE', '缺号仍拒绝');
  throwsCode(() => createSession({ ...demoDoc(), shots: [shot({ id: 'a' }), shot({ id: 'a', source: 'assets/b.mp4' })] }), 'INVALID_SHAPE', '重号仍拒绝');
});

test('普通 undo 不能解除锁定：提示显式 unlock，不跳过历史；撤回 unlock 仍恢复锁定', () => {
  const s0 = createSession(demoDoc());
  const r1 = applyCommand(s0, { type: 'edit', shotId: 'shot-1', field: 'narration', value: '改动一', baseRevision: 0 });
  const r2 = applyCommand(r1.session, { type: 'lock', shotId: 'shot-1', baseRevision: 1 });
  throwsCode(() => applyCommand(r2.session, { type: 'undo', baseRevision: 2 }), 'UNDO_LOCK_FORBIDDEN');
  assert.equal(r2.session.doc.shots[0].locked, true, '被拒后仍锁定');
  assert.equal(r2.session.revision, 2, '被拒不推进版本');
  assert.equal(r2.session.history.length, 2, '被拒不改历史');

  const r3 = applyCommand(r2.session, { type: 'unlock', shotId: 'shot-1', baseRevision: 2 });
  assert.equal(r3.session.doc.shots[0].locked, false);
  const u1 = applyCommand(r3.session, { type: 'undo', baseRevision: 3 });
  assert.ok(u1.applied.undone.includes('解锁'));
  assert.equal(u1.session.doc.shots[0].locked, true, '撤回 unlock 恢复锁定');
  assert.equal(u1.session.history.length, 2, '历史只剩编辑与锁定');

  throwsCode(() => applyCommand(u1.session, { type: 'undo', baseRevision: 4 }), 'UNDO_LOCK_FORBIDDEN', 'lock 再次构成屏障');
  assert.equal(u1.session.doc.shots[0].narration, '改动一', '编辑不得被跳过撤回');
  assert.equal(u1.session.revision, 4);

  const b1 = applyCommand(s0, { type: 'edit', shotId: 'shot-1', field: 'duration', value: 6, baseRevision: 0 });
  const b2 = applyCommand(b1.session, { type: 'lock', shotId: 'shot-2', baseRevision: 1 });
  throwsCode(() => applyCommand(b2.session, { type: 'undo', baseRevision: 2 }), 'UNDO_LOCK_FORBIDDEN', '他镜锁定同样构成屏障');
  assert.equal(b2.session.doc.shots[0].duration, 6, '屏障挡住后编辑保持');
});

test('命令 type 必须是命令表自有键的字符串，统一领域错误；空白参考编号拒绝', () => {
  const s0 = createSession(demoDoc());
  const snapshot = JSON.stringify(s0);
  // 不抛错（返回 undefined）或抛 TypeError 都会让 throwsCode 失败，必须恰好是 UNKNOWN_COMMAND 领域错误
  throwsCode(() => applyCommand(s0, { type: ['edit'], shotId: 'shot-2', field: 'narration', value: 'x', baseRevision: 0 }), 'UNKNOWN_COMMAND');
  throwsCode(() => applyCommand(s0, { type: 'constructor', shotId: 'shot-2', baseRevision: 0 }), 'UNKNOWN_COMMAND');
  throwsCode(() => applyCommand(s0, { type: 'toString', baseRevision: 0 }), 'UNKNOWN_COMMAND');
  throwsCode(() => applyCommand(s0, { type: ['undo'], baseRevision: 0 }), 'UNKNOWN_COMMAND');
  assert.equal(JSON.stringify(s0), snapshot, '非法命令不改状态');

  throwsCode(() => createSession({ ...demoDoc(), shots: [shot({ source: null, referenceIds: [' '] })] }), 'INVALID_SHAPE', '载入拒绝空白参考编号');
  throwsCode(() => applyCommand(s0, { type: 'edit', shotId: 'shot-2', field: 'referenceIds', value: ['m1', '\u3000'], baseRevision: 0 }), 'INVALID_SHAPE', '编辑拒绝空白参考编号');
  const ok = applyCommand(s0, { type: 'edit', shotId: 'shot-2', field: 'referenceIds', value: [' mat-9 '], baseRevision: 0 });
  assert.deepEqual(ok.session.doc.shots[1].referenceIds, [' mat-9 '], '仅纯空白拒绝，非空编号原样保留');
});
