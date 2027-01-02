import {createHash, randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, mkdir, readdir, rename, lstat, rm, unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const run = promisify(execFile);
const MAX_CACHE_BYTES = 512 * 1024 * 1024;
const MAX_PENDING = 256;
const CACHE_FILE_RE = /^([a-f0-9]{64})\.(jpg|mp4)$/;
const demuxers = {
  'video/mp4':'mov', 'video/quicktime':'mov', 'video/x-m4v':'mov', 'video/webm':'matroska',
  'image/png':'png_pipe', 'image/jpeg':'jpeg_pipe', 'image/webp':'webp_pipe', 'image/gif':'gif',
};

export function previewKey(file, mode) {
  return createHash('sha256').update(JSON.stringify([file.abs,file.size,file.ino,file.ctimeMs,mode])).digest('hex');
}

export function createPreviewCache(options = {}) {
  const persistentDir = typeof options.cacheDir === 'string' && options.cacheDir.trim() ? options.cacheDir.trim() : null;
  let directory, bytes = 0, closed = false;
  const ready = new Map(), pending = new Map();
  // Two serial queues bound CPU use. Persistent caches survive restarts;
  // ephemeral caches (tests) live in tmpdir and are removed on close().
  const lanes = [Promise.resolve(), Promise.resolve()];
  let next = 0;

  async function initDirectory() {
    if (persistentDir) {
      await mkdir(persistentDir, {recursive: true, mode: 0o700});
      const existing = [];
      for (const name of await readdir(persistentDir).catch(() => [])) {
        if (name.startsWith('.tmp-')) { unlink(join(persistentDir, name)).catch(() => {}); continue; }
        const match = CACHE_FILE_RE.exec(name);
        if (!match) continue;
        const abs = join(persistentDir, name);
        const info = await lstat(abs).catch(() => null);
        if (!info?.isFile() || info.isSymbolicLink() || !info.size) continue;
        existing.push({key: match[1], abs, size: info.size, mtimeMs: info.mtimeMs, mime: match[2] === 'mp4' ? 'video/mp4' : 'image/jpeg'});
      }
      existing.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const item of existing) {
        if (ready.has(item.key)) continue;
        ready.set(item.key, {abs: item.abs, size: item.size, mime: item.mime});
        bytes += item.size;
      }
      evictOverflow();
      return persistentDir;
    }
    return mkdtemp(join(tmpdir(), 'studio-preview-'));
  }

  function ensureDir() {
    directory ??= initDirectory().catch(err => {
      directory = undefined;
      throw err;
    });
    return directory;
  }

  function evictOverflow(extraSize = 0) {
    const evicted = [];
    while (bytes + extraSize > MAX_CACHE_BYTES && ready.size > 0) {
      const [old, entry] = ready.entries().next().value;
      ready.delete(old);
      bytes -= entry.size;
      evicted.push(entry.abs);
    }
    for (const path of evicted) unlink(path).catch(err => { if (err.code !== 'ENOENT') console.error('清理旧预览失败', err.code); });
  }

  async function generate(file, mime, mode, key) {
    const dir = await ensureDir();
    if (ready.has(key)) return ready.get(key);
    const movie = mode === 'proxy' && mime.startsWith('video/');
    const side = mode === 'thumb' ? 384 : 1280;
    const ext = movie ? '.mp4' : '.jpg';
    const abs = join(dir, key + ext);
    const temp = join(dir, `.tmp-${key.slice(0, 12)}-${randomBytes(4).toString('hex')}${ext}`);
    const scale = "scale=w='min(iw,"+side+")':h='min(ih,"+side+")':force_original_aspect_ratio=decrease:force_divisible_by=2";
    try {
      await run(process.env.FFMPEG || 'ffmpeg', ['-nostdin','-v','error','-protocol_whitelist','file','-f',demuxers[mime],
        '-threads','2','-i',file.abs,'-map','0:v:0','-map_metadata','-1','-vf',scale,
        ...(movie ? ['-map','0:a:0?','-c:v','libx264','-preset','veryfast','-threads','2','-crf','25',
          '-maxrate','1800k','-bufsize','3600k','-pix_fmt','yuv420p','-c:a','aac','-ac','2','-b:a','96k','-movflags','+faststart']
          : ['-frames:v','1','-q:v','4','-update','1']), temp], {timeout: 120000, killSignal:'SIGKILL'});
      const size = (await lstat(temp)).size;
      if (!size || size > MAX_CACHE_BYTES || previewKey({abs:file.abs,...await lstat(file.abs)}, mode) !== key)
        throw new Error('预览过大、为空或源文件已变化');
      await rename(temp, abs);
      evictOverflow(size);
      const prev = ready.get(key);
      if (prev) { ready.delete(key); bytes -= prev.size; }
      const entry = {abs, size, mime:movie ? 'video/mp4' : 'image/jpeg'};
      ready.set(key, entry);
      bytes += size;
      return entry;
    } catch (err) {
      await rm(temp,{force:true});
      throw err;
    }
  }

  async function get(file, mime, mode, key, trace) {
    if (!ready.has(key) && persistentDir && !directory) {
      trace?.('preview-cache-init-start');
      await ensureDir();
      trace?.('preview-cache-init-ready');
    }
    if (ready.has(key)) {
      trace?.('preview-cache',{state:'hit'});
      const entry = ready.get(key);
      // Touch LRU order.
      ready.delete(key);
      ready.set(key, entry);
      return entry;
    }
    if (pending.has(key)) {trace?.('preview-cache',{state:'coalesced'});return pending.get(key);}
    if (pending.size >= MAX_PENDING) {trace?.('preview-cache',{state:'full'});throw new Error('预览队列已满');}
    trace?.('preview-cache',{state:'miss',pending:pending.size});
    const i = next++ % lanes.length;
    const job = lanes[i].then(async () => {
      trace?.('preview-generation-start');
      const entry=await generate(file,mime,mode,key);trace?.('preview-generation-ready');return entry;
    });
    pending.set(key, job);
    const done = () => pending.delete(key);
    lanes[i] = job.then(done,done);
    return job;
  }

  // Low-priority background warm-up: skip when busy or closed; ignore per-file errors.
  function warm(items) {
    if (closed || !Array.isArray(items) || !items.length) return;
    Promise.resolve().then(async () => {
      if (closed) return;
      await ensureDir().catch(() => null);
      for (const item of items) {
        if (closed || pending.size >= 8) break;
        const {file, mime, mode = 'thumb'} = item ?? {};
        if (!file?.abs || !demuxers[mime]) continue;
        const key = previewKey(file, mode);
        if (ready.has(key) || pending.has(key)) continue;
        await get(file, mime, mode, key).catch(() => {});
      }
    }).catch(() => {});
  }

  return {
    get,
    warm,
    async close() {
      closed = true;
      await Promise.all(lanes);
      if (!persistentDir && directory) await rm(await directory,{recursive:true,force:true})
        .catch(err => console.error('清理预览目录失败',err.code));
    }
  };
}
