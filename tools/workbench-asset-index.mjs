import {readdir,realpath,stat} from 'node:fs/promises';
import {extname,join} from 'node:path';
// 常用媒体后缀 → [kind, Content-Type]。扫描收录与按编号播放共用一份，保证“已收录”口径一致。
export const MEDIA_TYPES = new Map([
  ['.png', ['image', 'image/png']], ['.jpg', ['image', 'image/jpeg']], ['.jpeg', ['image', 'image/jpeg']],
  ['.webp', ['image', 'image/webp']], ['.gif', ['image', 'image/gif']],
  ['.mp4', ['video', 'video/mp4']], ['.mov', ['video', 'video/quicktime']],
  ['.webm', ['video', 'video/webm']], ['.m4v', ['video', 'video/x-m4v']],
  ['.wav', ['audio', 'audio/wav']], ['.mp3', ['audio', 'audio/mpeg']], ['.m4a', ['audio', 'audio/mp4']],
  ['.aac', ['audio', 'audio/aac']], ['.flac', ['audio', 'audio/flac']], ['.ogg', ['audio', 'audio/ogg']],
]);
// 素材编号 = “期数目录/当期相对路径”的 base64url，天然 URL 安全且可逆。
export const encodeId = rel => Buffer.from(rel, 'utf8').toString('base64url');

// 递归收录常用媒体。隐藏项、各级符号链接跳过；文件消失按“允许缺文件”跳过。
export async function scanAssets(rootReal, issue, {sourceAudioOnly=false}={}) {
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
      if (!media || (sourceAudioOnly && media[0]!=='audio')) continue;
      let firstFrame;
      if(/^wb-draw-[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(entry.name)){
        const {firstFramePin}=await import('./workbench-first-frame.mjs');
        if(!childRel.startsWith('制作/assets/'))continue;
        const pin=await firstFramePin(join(rootReal,issue,'制作'),issue,childRel.slice('制作/'.length));
        if(!pin)continue;
        firstFrame={shotId:pin.shotId,requestId:pin.requestId};
      }
      let bytes;
      try { bytes = (await stat(childAbs)).size; }
      catch { continue; }
      collected.push({ name: entry.name, path: childRel, kind: media[0], mime: media[1], bytes, ...(firstFrame?{firstFrame}:{}) });
    }
  };
  if(sourceAudioOnly) {
    const sub='制作/assets',folder=join(rootReal,issue,sub);
    // Never traverse a replaced project, production directory or assets symlink.
    try { if(await realpath(folder)!==folder) return []; }
    catch(e){ if(['ENOENT','ENOTDIR','ELOOP'].includes(e.code))return []; throw e; }
    await walk(folder,sub);
  } else await walk(join(rootReal, issue), '');
  collected.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return collected.map(file => {
    // 契约：path 相对当期（如 制作/assets/a.mp4）；编号仍编码期数内完整路径，播放时按编号定位。
    const id = encodeId(`${issue}/${file.path}`);
    return { id, name: file.name, path: file.path, kind: file.kind, bytes: file.bytes, url: `/media/${id}`, ...(file.firstFrame?{firstFrame:file.firstFrame}:{}) };
  });
}
