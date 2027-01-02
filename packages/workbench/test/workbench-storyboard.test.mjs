// 只读分镜构建（tools/workbench-storyboard.mjs）的模拟数据验证：第 10 期形态（13 镜头
// 对 12 条视频记录、缺 V04）、draft 缺失降级、字幕跨镜、缺文件、重复编号、异常时间、
// 来源不明、禁止按序号或同名猜、输入不变。全部使用内存模拟数据，不读写真实工程。
// 契约见 docs/实施/制作工作台.md 第四批 4A1 与 tools/workbench-storyboard.mjs 头注。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStoryboard } from '../server/workbench-storyboard.mjs';

// 第 10 期形态模拟样例：project 13 镜头（shot-01…shot-13），production 12 条视频记录
// （V01…V13 缺 V04）。时间取整点半秒，避免二进制浮点误差。字段形态参照仓库样例：
// videokit align 产出的 shots/captions、video.test.mjs 的 flow、production.mjs 的 videos。
function makeIssue10() {
  const shot = (id, extra = {}) => ({id, source: `assets/${id}.mp4`, ...extra});
  const project = {
    shots: [
      shot('shot-01', {start: 0, end: 4}),
      shot('shot-02', {start: 4, end: 8.5}),
      shot('shot-03', {start: 8.5, end: 13}),
      shot('shot-04', {start: 13, end: 17}),
      shot('shot-05', {start: 17, end: 21.5}),
      shot('shot-06', {start: 21.5, end: 26}),
      shot('shot-07', {start: 99, end: 3}), // 异常时间，草稿记录可救
      shot('shot-08', {}), // 无时间，草稿记录也不可用
      {id: 'shot-09', start: 30.5, end: 34.5}, // project 无来源，草稿记录显式为空 → 缺文件
      {id: 'shot-10', start: 34.5, end: 39}, // 草稿记录无来源键 → 来源不明
      shot('shot-11', {start: 39, end: 43}),
      shot('shot-12', {
        source: 'assets/shot-12.mp4', start: 43, end: 47.5,
        flow: {request_id: 'ep10-video-shot-12-a01', prompt: '保留奶牛造型，低机位缓慢推近',
          model: 'Lite', aspect_ratio: '9:16', duration_seconds: 8, start_frame: 'shot-12-first.png'},
      }),
      shot('shot-13', {source: '../outside.mp4', start: 47.5, end: 52}), // 不安全来源
    ],
    captions: [
      {start: 5, end: 12, text: '跨镜字幕'}, // 与 shot-02、shot-03 都相交
      {start: 0, end: 4, text: '首段'}, // 与 shot-02 起点贴边，只入 shot-01
      {start: 1, end: 3.5, text: '开场字幕'},
      {start: 27, end: 29, text: '中段'},
      {start: 20, end: 20.5, text: ''}, // 空文本：忽略
      {start: 'x', end: 9, text: '坏时间'}, // 时间非法：忽略
      {start: 100, end: 200, text: '框外'}, // 不与任何镜头相交
    ],
  };
  const draft = {
    shots: [
      shot('shot-01', {start: 0, end: 4}),
      shot('shot-02', {start: 4, end: 8.5}),
      shot('shot-03', {start: 8.5, end: 13}),
      shot('shot-04', {start: 13, end: 17}),
      shot('shot-05', {start: 17, end: 21.5}),
      shot('shot-06', {start: 21.5, end: 26}),
      shot('shot-06', {source: 'assets/shot-06-b.mp4', start: 21.5, end: 26}), // 编号重复
      shot('shot-07', {start: 26, end: 30.5}),
      shot('shot-08', {start: -1, end: 0}), // 时间同样异常
      shot('shot-09', {source: '', start: 30.5, end: 34.5}), // 显式记录缺文件
      {id: 'shot-10', start: 34.5, end: 39}, // 草稿记录无来源键 → 来源不明
      shot('shot-11', {start: 39, end: 43}),
      shot('shot-12', {start: 43, end: 47.5}),
      shot('shot-13', {start: 47.5, end: 52}),
      shot('shot-99', {start: 4, end: 8.5}), // source 与 shot-02 相同：同名不得参与关联
    ],
    captions: [{start: 0, end: 99, text: '草稿字幕不应出现'}], // project.captions 优先
  };
  const videos = [
    {id: 'V01', shot: 'shot-01'}, {id: 'V02', shot: 'shot-02'}, {id: 'V03', shot: 'shot-03'},
    // V04 缺失：shot-04 无候选
    {id: 'V05', shot: 'shot-05'}, {id: 'V06', shot: 'shot-06'}, {id: 'V07', shot: 'shot-07'},
    {id: 'V08', shot: 'shot-08'}, {id: 'V09', shot: 'shot-09'}, {id: 'V10', shot: 'shot-10'},
    {id: 'V11', shot: 'shot-11'}, {id: 'V12', shot: 'shot-12'}, {id: 'V13', shot: 'shot-13'},
    {shot: 'shot-01'}, // 缺记录编号，不挂接
    {id: 'V99', shot: 'shot-99'}, // 引用未知镜头
  ];
  return {projectId: '第10期-测试十', draft, project, production: {videos}};
}

const expectedShots = [
  {id: 'shot-01', source: 'assets/shot-01.mp4', start: 0, end: 4, duration: 4,
    captionTexts: ['首段', '开场字幕'], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V01']},
  {id: 'shot-02', source: 'assets/shot-02.mp4', start: 4, end: 8.5, duration: 4.5,
    captionTexts: ['跨镜字幕'], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V02']},
  {id: 'shot-03', source: 'assets/shot-03.mp4', start: 8.5, end: 13, duration: 4.5,
    captionTexts: ['跨镜字幕'], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V03']},
  {id: 'shot-04', source: 'assets/shot-04.mp4', start: 13, end: 17, duration: 4,
    captionTexts: [], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: []},
  {id: 'shot-05', source: 'assets/shot-05.mp4', start: 17, end: 21.5, duration: 4.5,
    captionTexts: [], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V05']},
  {id: 'shot-06', source: 'assets/shot-06.mp4', start: 21.5, end: 26, duration: 4.5,
    captionTexts: [], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V06']},
  {id: 'shot-07', source: 'assets/shot-07.mp4', start: 26, end: 30.5, duration: 4.5,
    captionTexts: ['中段'], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V07']},
  {id: 'shot-08', source: 'assets/shot-08.mp4', start: 0, end: 0, duration: 0,
    captionTexts: [], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V08']},
  {id: 'shot-09', source: null, start: 30.5, end: 34.5, duration: 4,
    captionTexts: [], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V09']},
  {id: 'shot-10', source: null, start: 34.5, end: 39, duration: 4.5,
    captionTexts: [], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V10']},
  {id: 'shot-11', source: 'assets/shot-11.mp4', start: 39, end: 43, duration: 4,
    captionTexts: [], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V11']},
  {id: 'shot-12', source: 'assets/shot-12.mp4', start: 43, end: 47.5, duration: 8,
    captionTexts: [], narration: '', prompt: '保留奶牛造型，低机位缓慢推近',
    referenceIds: ['shot-12-first.png'], locked: false, candidateIds: ['V12']},
  {id: 'shot-13', source: null, start: 47.5, end: 52, duration: 4.5,
    captionTexts: [], narration: '', prompt: '', referenceIds: [], locked: false, candidateIds: ['V13']},
];

test('第10期形态：13 镜头按序保留，来源、时间、字幕、候选按显式证据关联', () => {
  const {projectId, draft, project, production} = makeIssue10();
  const result = buildStoryboard({projectId, draft, project, production});
  assert.equal(result.projectId, projectId);
  assert.deepEqual(result.shots, expectedShots);
  assert.deepEqual(result.warnings, [
    '草稿镜头编号重复：shot-06',
    '时间异常，采用草稿记录时间：shot-07',
    '时间异常：shot-08',
    '缺文件：shot-09（显式来源为空）',
    '来源不明：shot-10',
    '来源不可用：shot-13（../outside.mp4）',
    '视频记录缺编号：第 13 项',
    '视频记录引用未知镜头：V99→shot-99',
    '无视频记录：shot-04',
  ]);
});

test('旁白不推断：即使字幕覆盖镜头也不写入 narration', () => {
  const {draft, project, production} = makeIssue10();
  const result = buildStoryboard({projectId: 'x', draft, project, production});
  for (const shot of result.shots) {
    assert.equal(shot.narration, '');
    assert.equal(shot.locked, false);
  }
});

test('project.shots 缺失时降级 draft.shots，字幕随 captions 降级', () => {
  const draft = {
    shots: [{id: 'shot-01', source: 'assets/a.mp4', start: 0, end: 4,
      flow: {prompt: '低机位', duration_seconds: 6, start_frame: 'first.png'}}],
    captions: [{start: 0, end: 2, text: '草稿字幕'}],
  };
  const result = buildStoryboard({projectId: 'p1', draft});
  assert.deepEqual(result.shots, [{id: 'shot-01', source: 'assets/a.mp4', start: 0, end: 4, duration: 6,
    captionTexts: ['草稿字幕'], narration: '', prompt: '低机位', referenceIds: ['first.png'], locked: false, candidateIds: []}]);
  assert.deepEqual(result.warnings, ['project.shots 缺失，使用 draft.shots']);
});

test('project.shots 为空数组：draft.shots 非空时降级，均为空数组时分镜为空且不告警', () => {
  const fallback = buildStoryboard({projectId: 'p1', draft: {shots: [{id: 's1', source: 'assets/a.mp4', start: 0, end: 4}]}, project: {shots: []}});
  assert.deepEqual(fallback.shots.map(s => s.id), ['s1']);
  assert.deepEqual(fallback.warnings, ['project.shots 为空，使用 draft.shots']);
  const bothEmpty = buildStoryboard({projectId: 'p1', draft: {shots: []}, project: {shots: []}});
  assert.deepEqual(bothEmpty.shots, []);
  assert.deepEqual(bothEmpty.warnings, []);
});

test('真实工程形态：draft 为对齐占位 shot-01，project 改号为 V01 且含真实视频时以 project 为准', () => {
  const draft = {match: 0.974, shots: [
    {id: 'shot-01', source: 'assets/shot-01.mp4', start: 0, end: 7.62},
    {id: 'shot-02', source: 'assets/shot-02.mp4', start: 7.62, end: 14.02},
  ], captions: [{start: 0, end: 3, text: '对齐字幕'}]};
  const project = {shots: [
    {id: 'V01', source: 'assets/ep11-video-V01-a03.mp4', start: 0, end: 7.62, flow: {prompt: '开场画面', duration_seconds: 8, start_frame: 'assets/I01.jpg'}},
    {id: 'V02', source: 'assets/ep11-video-V02-a01.mp4', start: 7.62, end: 14.02},
  ], captions: [{start: 0, end: 3, text: '定稿字幕'}]};
  const production = {videos: [{id: 'ep11-video-V01-a03', shot: 'V01'}, {id: 'ep11-video-V02-a01', shot: 'V02'}]};
  const result = buildStoryboard({projectId: '第11期-测试', draft, project, production});
  assert.deepEqual(result.shots.map(s => [s.id, s.source, s.candidateIds]), [
    ['V01', 'assets/ep11-video-V01-a03.mp4', ['ep11-video-V01-a03']],
    ['V02', 'assets/ep11-video-V02-a01.mp4', ['ep11-video-V02-a01']],
  ]);
  assert.deepEqual(result.shots[0].captionTexts, ['定稿字幕']);
  assert.equal(result.shots[0].prompt, '开场画面');
  assert.deepEqual(result.warnings, []);
});

test('一镜多候选：多条记录按序挂入 candidateIds，不告警', () => {
  const project = {shots: [{id: 's1', source: 'assets/a.mp4', start: 0, end: 4}]};
  const production = {videos: [{id: 'V02', shot: 's1'}, {id: 'V01', shot: 's1'}]};
  const result = buildStoryboard({projectId: 'p1', project, production});
  assert.deepEqual(result.shots[0].candidateIds, ['V02', 'V01']);
  assert.deepEqual(result.warnings, []);
});

test('禁止按序号、下标或同名猜：错位引用只挂到显式 shot，同名草稿记录不参与', () => {
  const project = {shots: [
    {id: 'shot-01', start: 0, end: 4},
    {id: 'shot-02', source: 'assets/shot-02.mp4', start: 4, end: 8},
    {id: 'shot-03', start: 8, end: 12},
  ]};
  const draft = {shots: [{id: 'other', source: 'assets/shot-01.mp4', start: 0, end: 4}]};
  const production = {videos: [{id: 'V05', shot: 'shot-03'}]}; // 编号故意错位
  const result = buildStoryboard({projectId: 'p1', draft, project, production});
  assert.deepEqual(result.shots.map(shot => shot.candidateIds), [[], [], ['V05']]);
  assert.deepEqual(result.shots.map(shot => shot.source), [null, 'assets/shot-02.mp4', null]);
  assert.deepEqual(result.shots.map(shot => shot.prompt), ['', '', '']);
  assert.deepEqual(result.warnings, ['来源不明：shot-01', '来源不明：shot-03', '无视频记录：shot-01', '无视频记录：shot-02']);
});

test('同候选编号引用不同镜头：歧义，两边都不挂接并告警，不先到先得', () => {
  const project = {shots: [
    {id: 'a', source: 'assets/a.mp4', start: 0, end: 4},
    {id: 'b', source: 'assets/b.mp4', start: 4, end: 8},
  ]};
  const production = {videos: [{id: 'V1', shot: 'a'}, {id: 'V1', shot: 'b'}]};
  const result = buildStoryboard({projectId: 'p1', project, production});
  assert.deepEqual(result.shots.map(shot => shot.candidateIds), [[], []]);
  assert.deepEqual(result.warnings, [
    '视频记录编号歧义，未挂接：V1→a、V1→b',
    '无视频记录：a',
    '无视频记录：b',
  ]);
});

test('同候选编号另一条引用未知镜头：同样歧义，已知名也不挂接', () => {
  const project = {shots: [{id: 'a', source: 'assets/a.mp4', start: 0, end: 4}]};
  const production = {videos: [{id: 'V1', shot: 'a'}, {id: 'V1', shot: 'zz'}]};
  const result = buildStoryboard({projectId: 'p1', project, production});
  assert.deepEqual(result.shots[0].candidateIds, []);
  assert.deepEqual(result.warnings, [
    '视频记录编号歧义，未挂接：V1→a、V1→zz',
    '无视频记录：a',
  ]);
});

test('同记录 id 与 video_id 冲突：不挂接并告警；一致时正常挂接', () => {
  const project = {shots: [
    {id: 's1', source: 'assets/a.mp4', start: 0, end: 4},
    {id: 's2', source: 'assets/b.mp4', start: 4, end: 8},
  ]};
  const production = {videos: [
    {id: 'x', video_id: 'y', shot: 's1'},
    {id: 'z', video_id: 'z', shot: 's2'},
  ]};
  const result = buildStoryboard({projectId: 'p1', project, production});
  assert.deepEqual(result.shots.map(shot => shot.candidateIds), [[], ['z']]);
  assert.deepEqual(result.warnings, [
    '视频记录编号冲突，未挂接：x≠y',
    '无视频记录：s1',
  ]);
});

test('同镜同编号去重：只保留一个候选；无显式编号记录不挂接', () => {
  const project = {shots: [{id: 's1', source: 'assets/a.mp4', start: 0, end: 4}]};
  const byId = buildStoryboard({projectId: 'p1', project,
    production: {videos: [{id: 'V1', shot: 's1'}, {id: 'V1', shot: 's1'}]}});
  assert.deepEqual(byId.shots[0].candidateIds, ['V1']);
  assert.deepEqual(byId.warnings, ['视频记录重复，已去重：V1→s1']);

  const withoutIds = buildStoryboard({projectId: 'p1', project,
    production: {videos: [{shot: 's1'}, {shot: 's1'}]}});
  assert.deepEqual(withoutIds.shots[0].candidateIds, []);
  assert.deepEqual(withoutIds.warnings,
    ['视频记录缺编号：第 1 项', '视频记录缺编号：第 2 项', '无视频记录：s1']);
});

test('shot 是镜头引用不是候选编号：无显式 id/video_id 一律缺编号不挂接，attempt 无关', () => {
  const project = {shots: [{id: 'V01', source: 'assets/v.mp4', start: 0, end: 2}]};
  const make = attempt => ({videos: [{shot: 'V01', start_frame: 'C01', attempt}]});
  for (const attempt of [1, 2]) {
    const result = buildStoryboard({projectId: 'p1', project, production: make(attempt)});
    assert.deepEqual(result.shots[0].candidateIds, []);
    assert.deepEqual(result.warnings, ['视频记录缺编号：第 1 项', '无视频记录：V01']);
  }
});

test('显式不同 video_id 的多份拍摄均保留，顺序同记录；不按 episode/shot/attempt 拼编号', () => {
  const project = {shots: [{id: 'V01', source: 'assets/v.mp4', start: 0, end: 2}]};
  const production = {videos: [
    {shot: 'V01', video_id: 'ep10-video-V01-a01', attempt: 1},
    {shot: 'V01', video_id: 'ep10-video-V01-a02', attempt: 2},
  ]};
  const result = buildStoryboard({projectId: 'p1', project, production});
  assert.deepEqual(result.shots[0].candidateIds, ['ep10-video-V01-a01', 'ep10-video-V01-a02']);
  assert.deepEqual(result.warnings, []);
});

test('真实结构：videos 只有 shot 编号（V01…缺 V04）、start_frame、attempt，不靠序号挂接', () => {
  const project = {shots: Array.from({length: 13}, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return {id: `shot-${n}`, source: `assets/shot-${n}.mp4`, start: i * 4, end: i * 4 + 4};
  })};
  const videoIds = ['V01', 'V02', 'V03', 'V05', 'V06', 'V07', 'V08', 'V09', 'V10', 'V11', 'V12', 'V13'];
  const production = {videos: videoIds.map(v => ({shot: v, start_frame: `first-${v}.png`, attempt: 1}))};
  assert.equal(production.videos.length, 12);
  const result = buildStoryboard({projectId: '第10期-测试十', project, production});
  assert.equal(result.shots.length, 13);
  // 记录无显式候选编号，shot 值是镜头引用：不按下标、数字后缀或同名猜，全部不挂接
  assert.deepEqual(result.shots.map(shot => shot.candidateIds), Array.from({length: 13}, () => []));
  assert.deepEqual(result.shots.map(shot => shot.source), project.shots.map(shot => shot.source));
  assert.deepEqual(result.warnings, [
    ...videoIds.map((v, i) => `视频记录缺编号：第 ${i + 1} 项`),
    ...Array.from({length: 13}, (_, i) => `无视频记录：shot-${String(i + 1).padStart(2, '0')}`),
  ]);
});

test('重复编号：草稿记录重复不关联，工程重复保留镜头且视频记录不挂接', () => {
  const project = {shots: [
    {id: 's1', source: 'assets/a.mp4', start: 0, end: 4},
    {id: 's1', source: 'assets/b.mp4', start: 4, end: 8},
  ]};
  const draft = {shots: [
    {id: 's1', source: 'assets/c.mp4', start: 0, end: 4, flow: {prompt: '不应带入'}},
    {id: 's1', source: 'assets/d.mp4', start: 0, end: 4},
  ]};
  const production = {videos: [{id: 'V1', shot: 's1'}]};
  const result = buildStoryboard({projectId: 'p1', draft, project, production});
  assert.equal(result.shots.length, 2);
  assert.deepEqual(result.shots.map(shot => shot.source), ['assets/a.mp4', 'assets/b.mp4']);
  assert.deepEqual(result.shots.map(shot => shot.prompt), ['', '']);
  assert.deepEqual(result.shots.map(shot => shot.candidateIds), [[], []]);
  assert.deepEqual(result.warnings, [
    '草稿镜头编号重复：s1',
    '工程镜头编号重复：s1',
    '镜头编号重复，视频记录未挂接：V1→s1',
    '无视频记录：s1',
    '无视频记录：s1',
  ]);
});

test('异常时间：缺草稿佐证时采用草稿记录，否则归零并告警', () => {
  const project = {shots: [
    {id: 'a', source: 'assets/a.mp4', start: 5, end: 3},
    {id: 'b', source: 'assets/b.mp4', start: NaN, end: 9},
    {id: 'c', source: 'assets/c.mp4', start: -2, end: 4},
    {id: 'd', source: 'assets/d.mp4'},
    {id: 'e', source: 'assets/e.mp4', start: '12', end: 20},
  ]};
  const draft = {shots: [
    {id: 'a', source: 'assets/a.mp4', start: 5, end: 9.5},
    {id: 'b', source: 'assets/b.mp4', start: 1, end: 0},
    {id: 'c', source: 'assets/c.mp4'},
    {id: 'd', source: 'assets/d.mp4', start: 0, end: -1},
    {id: 'e', source: 'assets/e.mp4', start: 2, end: 1},
  ]};
  const result = buildStoryboard({projectId: 'p1', draft, project, production: {videos: []}});
  assert.deepEqual(result.shots.map(shot => [shot.start, shot.end, shot.duration]), [
    [5, 9.5, 4.5], // project 异常 → 采用草稿记录
    [0, 0, 0], // 草稿记录也异常
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]);
  assert.deepEqual(result.warnings, [
    '时间异常，采用草稿记录时间：a',
    '时间异常：b',
    '时间异常：c',
    '时间异常：d',
    '时间异常：e',
    '无视频记录：a',
    '无视频记录：b',
    '无视频记录：c',
    '无视频记录：d',
    '无视频记录：e',
  ]);
});

test('来源证据分级：显式为空记缺文件，不安全不再降级，非字符串视为形态不明', () => {
  const project = {shots: [
    {id: 'a', source: '', start: 0, end: 4},
    {id: 'b', source: '/abs.mp4', start: 0, end: 4},
    {id: 'c', source: 'C:\\clip.mp4', start: 0, end: 4},
    {id: 'd', source: 'a/../b.mp4', start: 0, end: 4},
    {id: 'e', source: 42, start: 0, end: 4},
    {id: 'f', source: './clip.mp4', start: 0, end: 4},
    {id: 'g', source: 'assets/中文名.mp4', start: 0, end: 4},
  ]};
  const draft = {shots: [{id: 'b', source: 'assets/草稿记录.mp4', start: 0, end: 4}]};
  const result = buildStoryboard({projectId: 'p1', draft, project});
  assert.deepEqual(result.shots.map(shot => shot.source),
    [null, null, null, null, null, './clip.mp4', 'assets/中文名.mp4']);
  assert.deepEqual(result.warnings, [
    '缺文件：a（显式来源为空）',
    '来源不可用：b（/abs.mp4）', // 显式不安全，不用草稿记录来源替换
    '来源不可用：c（C:\\clip.mp4）',
    '来源不可用：d（a/../b.mp4）',
    '来源不可用：e（来源形态不明）',
  ]);
});

test('production 形态：接受顶层数组，缺失与形态不明分别告警', () => {
  const project = {shots: [{id: 's1', source: 'assets/a.mp4', start: 0, end: 4}]};
  const asArray = buildStoryboard({projectId: 'p1', project, production: [{id: 'V1', shot: 's1'}]});
  assert.deepEqual(asArray.shots[0].candidateIds, ['V1']);
  assert.deepEqual(asArray.warnings, []);

  const emptyObject = buildStoryboard({projectId: 'p1', project, production: {}});
  assert.deepEqual(emptyObject.shots[0].candidateIds, []);
  assert.deepEqual(emptyObject.warnings, ['production.videos 缺失或形态不明']);

  const junk = buildStoryboard({projectId: 'p1', project, production: 'junk'});
  assert.deepEqual(junk.warnings, ['production 形态不明，已忽略']);

  const absent = buildStoryboard({projectId: 'p1', project}); // 无 production 不告警
  assert.deepEqual(absent.warnings, []);
});

test('形态不明的条目跳过并告警，其余镜头与记录不受影响', () => {
  const project = {shots: [null, {id: 's1', source: 'assets/a.mp4', start: 0, end: 4}]};
  const draft = {shots: [{}, {id: 's1', source: 'assets/c.mp4', start: 0, end: 4}]};
  const production = {videos: [42, {id: 'V1', shot: 's1'}]};
  const result = buildStoryboard({projectId: 'p1', draft, project, production});
  assert.deepEqual(result.shots.map(shot => shot.candidateIds), [['V1']]);
  assert.deepEqual(result.warnings, [
    '草稿镜头缺编号，无法关联',
    '镜头形态不明：第 1 项，已忽略',
    '视频记录形态不明：第 1 项，已忽略',
  ]);
});

test('输入不变：深冻结后调用不抛错，输出与输入快照一致', () => {
  const input = makeIssue10();
  const deepFreeze = value => {
    if (value && typeof value === 'object') for (const key of Object.keys(value)) deepFreeze(value[key]);
    return Object.isFrozen(value) ? value : Object.freeze(value);
  };
  const snapshot = structuredClone(input);
  deepFreeze(input);
  const result = buildStoryboard(input);
  assert.deepEqual(input, snapshot);
  assert.deepEqual(result.shots, expectedShots);
});

test('projectId 非法：直接拒绝', () => {
  assert.throws(() => buildStoryboard({}), /projectId/);
  assert.throws(() => buildStoryboard({projectId: ''}), /projectId/);
  assert.throws(() => buildStoryboard({projectId: 42}), /projectId/);
});

test('flow 首尾帧参考：完整收集 start_frame 与 end_frame，保持起止顺序并对共享帧去重', () => {
  const draft = {shots: [
    {id: 's1', source: 'assets/s1.mp4', start: 0, end: 4},
    {id: 's2', source: 'assets/s2.mp4', start: 4, end: 8},
    {id: 's3', source: 'assets/s3.mp4', start: 8, end: 12},
  ]};
  const project = {shots: [
    {id: 's1', source: 'assets/s1.mp4', start: 0, end: 4, flow: {start_frame: 'assets/i01.jpg', end_frame: 'assets/i01_end.jpg'}},
    {id: 's2', source: 'assets/s2.mp4', start: 4, end: 8, flow: {end_frame: 'assets/i02_end.jpg'}},
    {id: 's3', source: 'assets/s3.mp4', start: 8, end: 12, flow: {start_frame: 'assets/same.jpg', end_frame: 'assets/same.jpg'}},
  ]};
  const result = buildStoryboard({projectId: 'p1', draft, project});
  assert.deepEqual(result.shots.map(s => s.referenceIds), [
    ['assets/i01.jpg', 'assets/i01_end.jpg'],
    ['assets/i02_end.jpg'],
    ['assets/same.jpg'],
  ]);
});

test('静帧预演与显式口播同步：不从字幕猜旁白，但自动读取镜头显式 narration、time-span 对齐 draft.narration 与 production.steps 生图提示词', () => {
  const draft = {
    shots: [
      {id: 'shot-01', source: 'assets/shot-01.mp4', start: 0, end: 6.06, narration: '第一镜口播原文'},
      {id: 'shot-02', source: 'assets/shot-02.mp4', start: 6.06, end: 13.6, narration: '第二镜口播原文'},
    ],
    captions: [{start: 0, end: 5.76, text: '字幕不等于旁白'}],
  };
  const project = {
    shots: [
      {id: 'S01', source: 'assets/science_ep12-draw-I01-a04.jpg', end_source: 'assets/science_ep12-draw-I01_end-a01.jpg', start: 0, end: 6.06},
      {id: 'S02', source: 'assets/science_ep12-draw-I02-a01.jpg', start: 6.06, end: 13.6, narration: '工程显式覆盖口播', prompt: '工程显式提示词'},
    ],
  };
  const production = {
    episode: 'science_ep12',
    steps: [
      {tool: 'draw', shot: 'I01', attempt: 4, role: 'scene', args: {prompt: '暖光书房阿科握霸王龙与剑龙'}},
      {tool: 'draw', shot: 'I02', attempt: 1, role: 'scene', args: {prompt: '生图提示词'}},
    ],
  };
  const result = buildStoryboard({projectId: '第12期-测试', draft, project, production});
  assert.equal(result.shots[0].narration, '第一镜口播原文');
  assert.equal(result.shots[0].prompt, '暖光书房阿科握霸王龙与剑龙');
  assert.deepEqual(result.shots[0].referenceIds, ['assets/science_ep12-draw-I01_end-a01.jpg']);
  assert.equal(result.shots[1].narration, '工程显式覆盖口播');
  assert.equal(result.shots[1].prompt, '工程显式提示词');
});
