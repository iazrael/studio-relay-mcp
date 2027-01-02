import {McpOffline} from './mcp-client.mjs';
// 4AI1 隔离演示：第三批模拟 AI 服务 + 临时样例工程 + 分镜编辑区（docs/实施/制作工作台.md 4AI1）。
// 复用 createWorkbench / createWorkbenchAI / createMockCloudCLI 与 context 校验器；样例工程
// 写在 mkdtemp 临时目录，不读写真实 projects/.studio，不接真实模型。草稿写入只在工厂内
// 同步窗口对 createWorkbench 开启（STUDIO_WORKBENCH_WRITE=1，构造后立即恢复环境变量），
// 正常工作台默认仍只读。AI 通道使用 ASCII 别名 demo-ep90 指向临时工程：上游只收到别名、
// 随机关联号与临时镜头号，不传工程路径与真实编号。镜头快照 = 磁盘草稿（workbench-draft.json
// 优先，缺失或不可解析时按三来源重建）+ 演示内存覆盖（仅「模拟镜头变化」用，不改任何文件）。
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { createWorkbench } from './workbench.mjs';
import { createWorkbenchAI } from './workbench-ai.mjs';
import { createMockCloudCLI } from './workbench-ai-mock.mjs';
import { buildStoryboard } from '../shared/workbench-storyboard.mjs';
import * as context from './workbench-ai-context.mjs';

export const DEMO_ALIAS = 'demo-ep90';
export const DEMO_ISSUE = '第90期-AI演示牧场';

const DRAFT_JSON = {
  shots: [
    { id: 'shot-01', source: 'assets/shot-01.png', start: 0, end: 4 },
    { id: 'shot-02', source: 'assets/shot-02.png', start: 4, end: 8.5 },
    { id: 'shot-03', source: 'assets/shot-03.mp4', start: 8.5, end: 12 },
    { id: 'shot-04', start: 12, end: 15.5 },
    { id: 'shot-05', source: '' },
    { id: 'shot-06', source: 'audio/bird.wav', start: 16, end: 21 },
  ],
  captions: [
    { start: 0, end: 4, text: '开场字幕' },
    { start: 4, end: 11.5, text: '跨镜字幕：清晨的牧场' },
  ],
};
const PROJECT_JSON = {
  shots: [
    { id: 'shot-01', source: 'assets/shot-01.png', start: 0, end: 4 },
    { id: 'shot-02', source: 'assets/shot-02.png', start: 4, end: 8.5,
      flow: { prompt: '保留奶牛造型，顺光推近', duration_seconds: 5, start_frame: 'pasture-dawn.png' } },
    { id: 'shot-03', source: 'assets/shot-03.mp4', start: 8.5, end: 12, flow: { start_frame: 'shot-03-first.png' } },
    { id: 'shot-04', start: 12, end: 15.5 },
    { id: 'shot-05', source: '' },
    { id: 'shot-06', source: 'audio/bird.wav', start: 16, end: 21 },
  ],
};
// shot-02 有 V02、V03 两条记录 → 一镜多候选；shot-04、shot-05 无记录 → 无候选。
const PRODUCTION_JSON = { videos: [
  { id: 'V01', shot: 'shot-01' },
  { id: 'V02', shot: 'shot-02' },
  { id: 'V03', shot: 'shot-02' },
  { id: 'V06', shot: 'shot-06' },
] };

const pngBytes = (r, g, b) => {
  const png = new PNG({ width: 64, height: 40 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r; png.data[i + 1] = g; png.data[i + 2] = b; png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
};
// 8bit PCM 单声道 wav（与 test/workbench-storyboard-e2e.test.mjs 同款，Chromium 可解码）。
const wavBytes = (ms = 900) => {
  const rate = 8000;
  const data = Buffer.alloc(Math.floor(rate * ms / 1000));
  for (let i = 0; i < data.length; i += 1) data[i] = Math.round(100 * Math.sin(i * 0.2)) + 128;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24); header.writeUInt16LE(1, 32);
  header.writeUInt32LE(8, 34); header.write('data', 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
};

// 读临时工程的 JSON；缺文件按缺失处理，解析失败记日志后按缺失处理（演示样例不掩盖故障）。
function readJsonFile(file, name) {
  let raw;
  try { raw = readFileSync(file, 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') console.warn(`演示样例 ${name} 读取失败：`, err.code ?? err.message); return undefined; }
  try { return JSON.parse(raw); }
  catch { console.warn(`演示样例 ${name} 无法解析，按缺失处理`); return undefined; }
}

// AI 镜头快照的磁盘状态。草稿（workbench-draft.json）优先；草稿存在但损坏或形态不符
// 时返回 unavailable：快照整体停用，绝不回退到三来源重建的可带入原稿（那会掩盖「草稿
// 已存在但读不出」的事实，让旧建议落在一个无法核对的状态上）。
function readDiskState(dir) {
  let raw;
  try { raw = readFileSync(join(dir, 'workbench-draft.json'), 'utf8'); }
  catch (err) {
    if (err.code === 'ENOENT') {
      const built = buildStoryboard({
        projectId: DEMO_ISSUE,
        draft: readJsonFile(join(dir, 'draft.json'), 'draft.json'),
        project: readJsonFile(join(dir, 'project.json'), 'project.json'),
        production: readJsonFile(join(dir, 'production.json'), 'production.json'),
      });
      return { ok: true, shots: built.shots, diskVersion: 0 };
    }
    console.warn('演示草稿读取失败，AI 快照停用：', err.code ?? err.message);
    return { ok: false };
  }
  let disk;
  try { disk = JSON.parse(raw); }
  catch { console.warn('演示草稿无法解析，AI 快照停用（不回退原稿）'); return { ok: false }; }
  if (disk && typeof disk === 'object' && !Array.isArray(disk) && disk.projectId === DEMO_ISSUE &&
      Number.isSafeInteger(disk.version) && disk.version >= 1 && Array.isArray(disk.doc?.shots)) {
    return { ok: true, shots: disk.doc.shots, diskVersion: disk.version };
  }
  console.warn('演示草稿形态不符，AI 快照停用（不回退原稿）');
  return { ok: false };
}

function toAiShot(shot) {
  const list = value => Array.isArray(value) ? value.filter(item => typeof item === 'string').map(String) : [];
  return {
    projectId: DEMO_ALIAS,
    shotId: shot.id,
    prompt: typeof shot.prompt === 'string' ? shot.prompt : '',
    narration: typeof shot.narration === 'string' ? shot.narration : '',
    locked: shot.locked === true,
    referenceVersions: list(shot.referenceIds),
    constraints: [], // 工程文件没有独立约束字段，演示如实为空
  };
}

const SHOT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

// 隔离演示工厂。返回与 createDemo 同形的句柄：workbench 展开 + upstream/overrides/close。
export function createStoryboardDemo({staticDir}={}) {
  const root = mkdtempSync(join(tmpdir(), 'workbench-ai-sb-'));
  const dir = join(root, DEMO_ISSUE, '制作');
  mkdirSync(join(dir, 'assets'), { recursive: true });
  mkdirSync(join(dir, 'audio'), { recursive: true });
  writeFileSync(join(dir, 'draft.json'), JSON.stringify(DRAFT_JSON));
  writeFileSync(join(dir, 'project.json'), JSON.stringify(PROJECT_JSON));
  writeFileSync(join(dir, 'production.json'), JSON.stringify(PRODUCTION_JSON));
  writeFileSync(join(dir, 'assets/shot-01.png'), pngBytes(60, 110, 220));
  writeFileSync(join(dir, 'assets/shot-02.png'), pngBytes(235, 145, 40));
  writeFileSync(join(dir, 'assets/shot-03.mp4'), Buffer.from('not a real mp4 payload')); // 解码失败样例
  writeFileSync(join(dir, 'audio/bird.wav'), wavBytes());

  const upstream = createMockCloudCLI({ provider: 'mock', model: 'demo', effort: 'high' });
  const submit = upstream.submit;
  upstream.submit = async input => {
    const ref = await submit(input);
    const run = upstream.runs.find(item => item.runId === ref.runId);
    setTimeout(() => { if (run.status.state === 'running') run.finish(); }, 500);
    return ref;
  };
  const abort = upstream.abort;
  upstream.abort = async ref => {
    const result = await abort(ref);
    const run = upstream.runs.find(item => item.runId === ref.runId);
    run.status = { state: 'cancelled', runId: ref.runId, stopConfirmed: true };
    return result;
  };

  const overrides = new Map(); // shotId → 覆盖字段（仅「模拟镜头变化」，只存演示进程内存）
  let staleCount = 0;
  const readShot = async (projectId, shotId) => {
    if (projectId !== DEMO_ALIAS || !SHOT_ID_RE.test(shotId)) return null;
    const state = readDiskState(dir);
    if (!state.ok) return null; // 损坏草稿：快照停用，不回退原稿
    const index = state.shots.findIndex(item => item.id === shotId);
    if (index === -1) return null;
    const shot = state.shots[index];
    const base = toAiShot(shot);
    // 快照绑定磁盘状态（constraints 随 baseVersion 进哈希，随上下文明示）：磁盘版本、
    // 本镜时长与整期顺序任一变化都换版本 → 在途建议复核转 stale，带入必落在新状态上被拒。
    // 顺序只发指纹，不向上游送镜头列表与路径。
    const orderFingerprint = createHash('sha256')
      .update(state.shots.map(item => item.id).join('>')).digest('hex').slice(0, 16);
    base.constraints = [
      `磁盘版本=${state.diskVersion}`,
      `时长=${Number.isFinite(shot.duration) ? shot.duration : 0}`,
      `顺序指纹=${orderFingerprint}`,
    ];
    const override = overrides.get(shotId);
    return override ? { ...base, ...override } : base;
  };
  const ai = createWorkbenchAI({ upstream, context, readShot, identify: () => 'demo' });

  const aiDemo = (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (pathname === '/api/ai/demo-shot' && req.method === 'GET') {
      if (searchParams.size !== 2 || searchParams.get('project') !== DEMO_ISSUE || !SHOT_ID_RE.test(searchParams.get('shot') ?? '')) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ error: '演示镜头不存在。' }));
      }
      void (async () => {
        try {
          const shot = await readShot(DEMO_ALIAS, searchParams.get('shot'));
          if (!shot) throw Object.assign(new Error('missing'), { status: 404 });
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(context.snapshotOf(shot)));
        } catch {
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: '演示镜头不存在。' }));
        }
      })();
      return;
    }
    if (pathname === '/api/ai/demo-scenario' && req.method === 'POST') {
      if (req.headers.origin !== 'http://' + req.headers.host || req.headers['content-type'] !== 'application/json') {
        res.writeHead(403); return res.end();
      }
      const chunks = []; let size = 0;
      req.on('data', chunk => { size += chunk.length; if (size <= 256) chunks.push(chunk); });
      req.on('end', () => {
        let value;
        try { value = JSON.parse(Buffer.concat(chunks).toString()); } catch { res.writeHead(400); return res.end(); }
        const keys = Object.keys(value ?? {}).sort().join(',');
        const stale = value?.scenario === 'stale' && SHOT_ID_RE.test(value?.shot ?? '');
        if (size > 256 || !(value?.scenario === 'quota' ? keys === 'scenario' : stale && keys === 'scenario,shot')) {
          res.writeHead(400); return res.end();
        }
        if (value.scenario === 'stale') overrides.set(value.shot, { prompt: `模拟镜头已变化（第 ${++staleCount} 次）` });
        else upstream.policy.quotaState = 'exhausted';
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}');
      });
      return;
    }
    return ai.handle(req, res);
  };

  // 写开关只在构造同步窗口开启：演示进程内的草稿保存可用，环境变量随即恢复，
  // 不影响同进程内其他实例，也不改动正常工作台的默认只读。
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  process.env.STUDIO_WORKBENCH_WRITE = '1';
  let workbench;
  try {
    workbench = createWorkbench({ singleRootFixture:true,staticDir,legacyFixtureStatic:!!staticDir,port: 0, aiDemo, projectsRoot: root, mcp: {call:async()=>{throw new McpOffline();}} });
  } finally {
    if (previous === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
    else process.env.STUDIO_WORKBENCH_WRITE = previous;
  }
  return {
    ...workbench, upstream, overrides, demoDir: dir, demoRoot: root,
    async close() { await workbench.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

export async function main() {
  const demo = createStoryboardDemo();
  await demo.start();
  const base = `http://127.0.0.1:${demo.server.address().port}`;
  console.log(`4AI1 隔离演示（临时样例工程，进程内已开启草稿写入，不接真实上游）：`);
  console.log(`  ${base}/storyboard.html?project=${encodeURIComponent(DEMO_ISSUE)}&ai=1`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => demo.close().finally(() => process.exit()));
}

const entry=process.argv[1];
if (import.meta.main ?? (entry && existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href)) await main();
