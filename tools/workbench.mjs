// 制作工作台 · 素材服务（第一批 A）。只读浏览 projects/ 下第NN期的常用媒体。
// 契约见 docs/实施/制作工作台.md：GET /api/projects、GET /api/projects/:id/assets、
// GET|HEAD /media/:id（单段 Range），错误一律非 2xx + {error:中文}。
// projects/ 是外接盘符号链接（受信根，允许），其下的符号链接一律跳过；断盘返回 503 提示重连。
// 静态文件只限 web/index.html、web/app.js、web/style.css。仅用 Node 内置模块。
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

// 常用媒体后缀 → [kind, Content-Type]。扫描收录与按编号播放共用一份，保证“已收录”口径一致。
const MEDIA_TYPES = new Map([
  ['.png', ['image', 'image/png']], ['.jpg', ['image', 'image/jpeg']], ['.jpeg', ['image', 'image/jpeg']],
  ['.webp', ['image', 'image/webp']], ['.gif', ['image', 'image/gif']],
  ['.mp4', ['video', 'video/mp4']], ['.mov', ['video', 'video/quicktime']],
  ['.webm', ['video', 'video/webm']], ['.m4v', ['video', 'video/x-m4v']],
  ['.wav', ['audio', 'audio/wav']], ['.mp3', ['audio', 'audio/mpeg']], ['.m4a', ['audio', 'audio/mp4']],
  ['.aac', ['audio', 'audio/aac']], ['.flac', ['audio', 'audio/flac']], ['.ogg', ['audio', 'audio/ogg']],
]);
const ISSUE_RE = /^第(\d+)期-/;
// 约定静态文件白名单：B 批页面三件，其余路径一律 404。
const STATIC_FILES = new Map([
  ['/', 'index.html'], ['/index.html', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css'],
]);
const STATIC_TYPES = {
  'index.html': 'text/html; charset=utf-8',
  'app.js': 'text/javascript; charset=utf-8',
  'style.css': 'text/css; charset=utf-8',
};
const OFFLINE_MESSAGE = '外接盘未连接，请重新连接外接盘后刷新重试。';
const UNKNOWN_MEDIA = '素材编号不存在或不可访问。';

class DriveOfflineError extends Error {
  constructor() { super(OFFLINE_MESSAGE); this.name = 'DriveOfflineError'; }
}

// 素材编号 = “期数目录/当期相对路径”的 base64url，天然 URL 安全且可逆。
const encodeId = rel => Buffer.from(rel, 'utf8').toString('base64url');

// 编号 → 相对路径。逐项按“扫描收录”同款规则校验：期数目录开头、无隐藏段、无点段、媒体后缀。
export function decodeAssetId(id) {
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(id)) return null;
  let rel;
  try { rel = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(id, 'base64url')); }
  catch { return null; }
  if (rel.length > 400) return null;
  const parts = rel.split('/');
  if (parts.length < 2 || parts.length > 12) return null;
  if (!ISSUE_RE.test(parts[0])) return null;
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.')) return null;
  }
  const media = MEDIA_TYPES.get(extname(parts.at(-1)).toLowerCase());
  if (!media) return null;
  return { rel, parts, mime: media[1] };
}

// 单段 Range 解析。返回 {start,end}；返回 null 表示按 RFC 忽略（含多段、格式不符），整文件 200；
// 返回 {invalid:true} 表示语法合规但无法满足，回 416。
export function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, first, last] = match;
  if (first === '' && last === '') return null;
  if (first === '') {
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return { invalid: true };
    const len = Math.min(suffix, size);
    return { start: size - len, end: size - 1 };
  }
  const start = Number(first);
  if (start >= size) return { invalid: true };
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  if (start > end) return { invalid: true };
  return { start, end };
}

// 受信根解析：projects/ 本身允许是外接盘链接，链接悬空即断盘。
async function openRoot(root) {
  try { return await realpath(root); }
  catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EIO' || err.code === 'EBUSY') throw new DriveOfflineError();
    throw err;
  }
}

// 只列第NN期开头的真实目录；链接、隐藏项、非期数条目（角色库/品牌/Inbox 等）全部跳过。
async function listProjects(rootReal) {
  let entries;
  try { entries = await readdir(rootReal, { withFileTypes: true }); }
  catch (err) {
    if (err.code === 'ENOENT') throw new DriveOfflineError();
    throw err;
  }
  const found = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    const match = ISSUE_RE.exec(entry.name);
    if (!match || !entry.isDirectory()) continue;
    found.push({ num: Number(match[1]), id: entry.name });
  }
  found.sort((a, b) => b.num - a.num || (a.id < b.id ? -1 : b.id < a.id ? 1 : 0));
  return found;
}

// 递归收录常用媒体。隐藏项、各级符号链接跳过；文件消失按“允许缺文件”跳过。
async function scanAssets(rootReal, issue) {
  const collected = [];
  const walk = async (dir, rel) => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childAbs = join(dir, entry.name);
      if (entry.isDirectory()) { await walk(childAbs, childRel); continue; }
      if (!entry.isFile()) continue;
      const media = MEDIA_TYPES.get(extname(entry.name).toLowerCase());
      if (!media) continue;
      let bytes;
      try { bytes = (await stat(childAbs)).size; }
      catch { continue; }
      collected.push({ name: entry.name, path: childRel, kind: media[0], mime: media[1], bytes });
    }
  };
  await walk(join(rootReal, issue), '');
  collected.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return collected.map(file => {
    // 契约：path 相对当期（如 制作/assets/a.mp4）；编号仍编码期数内完整路径，播放时按编号定位。
    const id = encodeId(`${issue}/${file.path}`);
    return { id, name: file.name, path: file.path, kind: file.kind, bytes: file.bytes, url: `/media/${id}` };
  });
}

const sendJson = (res, status, body) => {
  const data = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(data.length),
  });
  res.end(data);
};
const sendError = (res, status, message) => sendJson(res, status, { error: message });
const methodError = (res, allow) => {
  res.setHeader('Allow', allow);
  sendError(res, 405, '不支持的请求方法。');
};

// Host 必须是本机回环加当前端口（防 DNS 重绑定）；带 Origin 时必须同源，否则视为跨域读取。
const checkHost = (header, port) => header === `127.0.0.1:${port}` || header === `localhost:${port}`;
const checkOrigin = (origin, port) =>
  !origin || origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;

const decodeSegment = raw => {
  try { return { ok: true, value: decodeURIComponent(raw) }; }
  catch { return { ok: false }; }
};

async function serveMedia(req, res, rootReal, rawId) {
  const decoded = decodeAssetId(rawId);
  if (!decoded) return sendError(res, 404, UNKNOWN_MEDIA);
  let file = { abs: rootReal };
  for (const [index, part] of decoded.parts.entries()) {
    file.abs = join(file.abs, part);
    let info;
    try { info = await lstat(file.abs); }
    catch (err) {
      if (err.code === 'ENOENT') return sendError(res, 404, UNKNOWN_MEDIA);
      throw err;
    }
    if (info.isSymbolicLink() || (index < decoded.parts.length - 1 && !info.isDirectory())) {
      return sendError(res, 404, UNKNOWN_MEDIA);
    }
    if (index === decoded.parts.length - 1 && !info.isFile()) return sendError(res, 404, UNKNOWN_MEDIA);
    file.size = info.size;
  }
  const range = parseRange(req.headers.range, file.size);
  if (range?.invalid) {
    res.setHeader('Content-Range', `bytes */${file.size}`);
    return sendError(res, 416, '请求的字节范围超出文件大小。');
  }
  const length = range ? range.end - range.start + 1 : file.size;
  res.writeHead(range ? 206 : 200, {
    'Content-Type': decoded.mime,
    'Accept-Ranges': 'bytes',
    'Content-Length': String(length),
    ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${file.size}` } : {}),
  });
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(file.abs, range ? { start: range.start, end: range.end } : {});
  stream.on('error', err => {
    console.error('读取媒体失败：', file.abs, err.message);
    res.destroy();
  });
  stream.pipe(res);
}

async function serveStatic(res, webDir, rawPathname, isHead) {
  const name = STATIC_FILES.get(rawPathname);
  if (!name) return sendError(res, 404, '未知路径。');
  let data;
  try { data = await readFile(join(webDir, name)); }
  catch {
    return sendError(res, 404, '页面文件缺失，请确认 web/ 目录完整。');
  }
  res.writeHead(200, { 'Content-Type': STATIC_TYPES[name], 'Content-Length': String(data.length) });
  res.end(isHead ? undefined : data);
}

async function handle(req, res, ctx) {
  const port = ctx.actualPort();
  if (!checkHost(req.headers.host, port)) return sendError(res, 403, '仅限本机访问。');
  if (!checkOrigin(req.headers.origin, port)) return sendError(res, 403, '禁止跨域读取。');
  const { pathname } = new URL(req.url, 'http://localhost');
  const segments = pathname.split('/').filter(part => part.length > 0);
  const isHead = req.method === 'HEAD';

  if (segments[0] === 'api') {
    if (req.method !== 'GET') return methodError(res, 'GET');
    if (segments.length === 2 && segments[1] === 'projects') {
      const rootReal = await openRoot(ctx.root);
      return sendJson(res, 200, {
        projects: (await listProjects(rootReal)).map(({ id }) => ({ id, name: id })),
      });
    }
    if (segments.length === 4 && segments[1] === 'projects' && segments[3] === 'assets') {
      const id = decodeSegment(segments[2]);
      if (!id.ok) return sendError(res, 400, '请求路径编码无效。');
      if (!ISSUE_RE.test(id.value)) return sendError(res, 404, '项目不存在。');
      const rootReal = await openRoot(ctx.root);
      const projects = await listProjects(rootReal);
      if (!projects.some(project => project.id === id.value)) return sendError(res, 404, '项目不存在。');
      return sendJson(res, 200, { assets: await scanAssets(rootReal, id.value) });
    }
    return sendError(res, 404, '未知路径。');
  }
  if (segments[0] === 'media' && segments.length === 2) {
    if (req.method !== 'GET' && !isHead) return methodError(res, 'GET, HEAD');
    const rootReal = await openRoot(ctx.root);
    return serveMedia(req, res, rootReal, segments[1]);
  }
  if (!STATIC_FILES.has(pathname)) return sendError(res, 404, '未知路径。');
  if (req.method !== 'GET' && !isHead) return methodError(res, 'GET, HEAD');
  return serveStatic(res, ctx.webDir, pathname, isHead);
}

export function createWorkbench(options = {}) {
  const root = resolve(options.projectsRoot ?? join(REPO_ROOT, 'projects'));
  const webDir = resolve(options.staticDir ?? join(REPO_ROOT, 'web'));
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4173;
  const server = createServer((req, res) => {
    handle(req, res, ctx).catch(err => {
      // 根链接悬空之外的盘故障（扫描/读取途中 EIO、EBUSY）同样按断盘处理。
      if (err instanceof DriveOfflineError || err.code === 'EIO' || err.code === 'EBUSY') {
        return sendError(res, 503, OFFLINE_MESSAGE);
      }
      console.error('工作台请求处理失败：', req.method, req.url, err);
      if (!res.headersSent) sendError(res, 500, '服务器内部错误。');
      else res.destroy();
    });
  });
  const ctx = {
    root, webDir,
    actualPort: () => server.address()?.port ?? port,
  };
  return {
    server, root, webDir, host, port,
    start() {
      return new Promise((done, fail) => {
        server.once('error', fail);
        server.listen(port, host, () => {
          server.removeListener('error', fail);
          done();
        });
      });
    },
    close() {
      return new Promise(done => server.close(done));
    },
  };
}

async function main() {
  const workbench = createWorkbench();
  try {
    await workbench.start();
  } catch (err) {
    if (err.code === 'EADDRINUSE') console.error('127.0.0.1:4173 已被占用：素材服务可能已在运行，先停掉旧进程再启动。');
    else console.error('素材服务启动失败：', err);
    process.exitCode = 1;
    return;
  }
  console.log(`制作工作台素材服务已启动：http://127.0.0.1:${workbench.server.address().port}`);
  const shutdown = () => { workbench.close().finally(() => process.exit(0)); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
