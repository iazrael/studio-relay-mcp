import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

// 固定读取已有工程文件，且与草稿读取一样不跟随制作目录和文件链接。
export async function readTimeline(root, projectId) {
  const dir = join(root, projectId, '制作');
  let info;
  try { info = await lstat(dir); }
  catch (err) { if (err.code === 'ENOENT') return {captions:[], voiceover:null, bgm:null}; throw err; }
  if (!info.isDirectory() || info.isSymbolicLink()) return {captions:[], voiceover:null, bgm:null};
  async function read(name) {
    let file;
    try { file = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW); }
    catch (err) { if (err.code === 'ENOENT' || err.code === 'ELOOP') return null; throw err; }
    try {
      const raw = await file.readFile('utf8');
      try { return JSON.parse(raw); } catch (err) { if (err instanceof SyntaxError) return null; throw err; }
    } finally { await file.close(); }
  }
  const [draft, project] = await Promise.all([read('draft.json'), read('project.json')]);
  const raw = Array.isArray(draft?.captions) ? draft.captions : Array.isArray(project?.captions) ? project.captions : [];
  const captions = raw.filter(c => c && typeof c.text === 'string' && c.text.trim() && Number.isFinite(c.start) && Number.isFinite(c.end) && c.start >= 0 && c.end > c.start).map(({start,end,text}) => ({start,end,text}));
  const path = value => typeof value === 'string' && value.trim() && !value.includes('\\') && !/^(?:\/|[a-z]:)/i.test(value) && !/(?:^|\/)\.\.(?:\/|$)/.test(value) ? value.trim() : null;
  const lastEnd = Array.isArray(project?.shots) ? project.shots.at(-1)?.end : null;
  return {captions, voiceover:path(project?.voiceover), bgm:path(project?.bgm), bgmEnd: Number.isFinite(lastEnd) && lastEnd > 0 ? lastEnd : null};
}
