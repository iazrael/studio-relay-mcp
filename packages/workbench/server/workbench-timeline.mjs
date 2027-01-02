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
  async function readText(name) {
    let file;
    try { file = await open(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW); }
    catch (err) { if (err.code === 'ENOENT' || err.code === 'ELOOP') return null; throw err; }
    try { return await file.readFile('utf8'); }
    finally { await file.close(); }
  }
  const [draft, project, rawScript] = await Promise.all([read('draft.json'), read('project.json'), readText('script.txt')]);
  const proj = timelineProjection(draft, project);
  const scriptClean = typeof rawScript === 'string'
    ? rawScript.split(/\r?\n/).map(s => s.trim()).filter(Boolean).join('\n')
    : '';
  const narrationText = (typeof project?.narration_text === 'string' && project.narration_text.trim())
    || (typeof draft?.narration_text === 'string' && draft.narration_text.trim())
    || scriptClean;
  return narrationText ? {...proj, narrationText} : proj;
}
export function timelineProjection(draft, project){
  const raw = Array.isArray(project?.captions) && (project.captions.length || !Array.isArray(draft?.captions))
    ? project.captions
    : Array.isArray(draft?.captions) ? draft.captions : [];
  const captions = raw.filter(c => c && typeof c.text === 'string' && c.text.trim() && Number.isFinite(c.start) && Number.isFinite(c.end) && c.start >= 0 && c.end > c.start).map(({start,end,text,shotId,anchor,y}) => ({start,end,text,...(y!==undefined?{y}:{}),...(typeof shotId==='string' || shotId===null || anchor==='absolute' ? {shotId:shotId??null}: {})}));
  const path = value => typeof value === 'string' && value.trim() && !value.includes('\\') && !/^(?:\/|[a-z]:)/i.test(value) && !/(?:^|\/)\.\.(?:\/|$)/.test(value) ? value.trim() : null;
  const lastEnd = Array.isArray(project?.shots) ? project.shots.at(-1)?.end : null;
  const effectiveShots=new Map([...(Array.isArray(draft?.shots)?draft.shots:[]),...(Array.isArray(project?.shots)?project.shots:[])].filter(s=>typeof s?.id==='string').map(s=>[s.id,s]));
  const timing=Object.fromEntries([...effectiveShots.values()].filter(s=>s?.id && [s.source_in,s.source_out,s.hold_end,s.subtitle_y].some(v=>v!==undefined)).map(s=>[s.id,{...Object.fromEntries(['source_in','source_out','hold_end','subtitle_y'].filter(k=>s[k]!==undefined).map(k=>[k,s[k]]))}]));
  return {captions,...(Object.keys(timing).length?{timing}:{}), voiceover:path(project?.voiceover??draft?.voiceover), bgm:path(project?.bgm??draft?.bgm), bgmEnd: Number.isFinite(lastEnd) && lastEnd > 0 ? lastEnd : null};
}
