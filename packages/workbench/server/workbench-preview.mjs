import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, lstat, rm, unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const run = promisify(execFile);
const demuxers = {
  'video/mp4':'mov', 'video/quicktime':'mov', 'video/x-m4v':'mov', 'video/webm':'matroska',
  'image/png':'png_pipe', 'image/jpeg':'jpeg_pipe', 'image/webp':'webp_pipe', 'image/gif':'gif',
};

export function previewKey(file, mode) {
  return createHash('sha256').update(JSON.stringify([file.abs,file.size,file.ino,file.ctimeMs,mode])).digest('hex');
}

export function createPreviewCache() {
  let directory, bytes = 0;
  const ready = new Map(), pending = new Map();
  // Two serial queues bound CPU use. Completed files live only for this server session.
  const lanes = [Promise.resolve(), Promise.resolve()];
  let next = 0;
  async function generate(file, mime, mode, key) {
    const movie = mode === 'proxy' && mime.startsWith('video/');
    const side = mode === 'thumb' ? 384 : 1280;
    directory ??= mkdtemp(join(tmpdir(), 'studio-preview-')).catch(err => {
      directory = undefined;
      throw err;
    });
    const abs = join(await directory, key + (movie ? '.mp4' : '.jpg'));
    const scale = "scale=w='min(iw,"+side+")':h='min(ih,"+side+")':force_original_aspect_ratio=decrease:force_divisible_by=2";
    try {
      await run(process.env.FFMPEG || 'ffmpeg', ['-nostdin','-v','error','-protocol_whitelist','file','-f',demuxers[mime],
        '-threads','2','-i',file.abs,'-map','0:v:0','-map_metadata','-1','-vf',scale,
        ...(movie ? ['-map','0:a:0?','-c:v','libx264','-preset','veryfast','-threads','2','-crf','25',
          '-maxrate','1800k','-bufsize','3600k','-pix_fmt','yuv420p','-c:a','aac','-ac','2','-b:a','96k','-movflags','+faststart']
          : ['-frames:v','1','-q:v','4','-update','1']), abs], {timeout: 120000, killSignal:'SIGKILL'});
      const size = (await lstat(abs)).size;
      if (!size || size > 512*1024*1024 || previewKey({abs:file.abs,...await lstat(file.abs)}, mode) !== key)
        throw new Error('预览过大、为空或源文件已变化');
      const evicted = [];
      while (bytes + size > 512*1024*1024) {
        const [old, entry] = ready.entries().next().value;
        ready.delete(old);
        bytes -= entry.size;
        evicted.push(entry.abs);
      }
      const entry = {abs, size, mime:movie ? 'video/mp4' : 'image/jpeg'};
      ready.set(key, entry);
      bytes += size;
      for (const path of evicted) unlink(path).catch(err => console.error('清理旧预览失败',err.code));
      return entry;
    } catch (err) {
      await rm(abs,{force:true});
      throw err;
    }
  }
  return {
    get(file, mime, mode, key, trace) {
      if (ready.has(key)) {trace?.('preview-cache',{state:'hit'});return ready.get(key);}
      if (pending.has(key)) {trace?.('preview-cache',{state:'coalesced'});return pending.get(key);}
      if (pending.size >= 24) {trace?.('preview-cache',{state:'full'});throw new Error('预览队列已满');}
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
    },
    async close() {
      await Promise.all(lanes);
      if (directory) await rm(await directory,{recursive:true,force:true})
        .catch(err => console.error('清理预览目录失败',err.code));
    }
  };
}
