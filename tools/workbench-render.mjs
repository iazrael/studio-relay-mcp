// Explicit user-triggered, local-only render. Never enqueue a generation or write a source file.
import {constants,createWriteStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {open,mkdtemp,mkdir,rename,rm,writeFile,readFile,lstat,realpath} from 'node:fs/promises';
import {join,basename,extname,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {buildTimeline,validateTimelineEdits} from '../web/timeline-model.mjs';
import {timelineProjection} from './workbench-timeline.mjs';
const run=promisify(execFile);
const kit=fileURLToPath(new URL('./videokit.py',import.meta.url));
const allowedImage=/^\.(png|jpe?g|webp)$/i;
const allowedMedia=/^\.(png|jpe?g|webp|mp4|m4v|mov|webm|mkv|mp3|wav|m4a|aac|flac|ogg|opus)$/i;
const fail=m=>{throw Object.assign(Error(m),{code:'LOCAL_RENDER_INVALID'});};
async function dir(path){
  const st=await lstat(path);if(!st.isDirectory()||st.isSymbolicLink())fail('工程或导出目录无效');return path;
}
async function json(path, expected) {
  let handle;try{handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);}
  catch(e){if(e.code==='ENOENT'){if(expected)fail('制作源文件已移除，请重读草稿');return {};}throw e;}
  try{const st=await handle.stat();if(!st.isFile()||st.size>32*1024*1024)fail('原稿不是可读的项目文件');const buf=await handle.readFile();
    if(expected===null || (expected!==undefined && (buf.length!==expected.bytes||createHash('sha256').update(buf).digest('hex')!==expected.sha256))) fail('制作源文件与草稿版本不匹配，请重新读取');
    return JSON.parse(buf);}
  finally{await handle.close();}
}
async function media(base,name){
  if(typeof name!=='string'||!name || /[\\:\x00-\x1f]/.test(name) || name.split('/').some(s=>!s||s==='.'||s==='..')||!allowedMedia.test(extname(name))) fail('不是有效的工程内素材');
  const path=join(base,name);
  try{if(await realpath(path)!==path || !(await lstat(path)).isFile())fail('素材缺失、越界或使用了符号链接：'+name);}
  catch(err){if(['ENOENT','ELOOP','ENOTDIR'].includes(err.code))fail('素材不存在或已被移动：'+name);throw err;}
}

const identity=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
async function freezeMedia(base,cache,src,expectedHash){
  await media(base,src);
  const origin=join(base,src),dest=join(cache,src),h=await open(origin,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const before=await h.stat({bigint:true});
    if(!before.isFile())fail('不是普通素材文件');
    await mkdir(dirname(dest),{recursive:true});
    const hash=expectedHash===undefined?null:createHash('sha256');
    const tap=hash?new Transform({transform(chunk,encoding,callback){hash.update(chunk);callback(null,chunk);}}):null;
    await pipeline(h.createReadStream({autoClose:false}),...(tap?[tap]:[]),createWriteStream(dest,{flags:'wx',mode:0o600}));
    if(hash && hash.digest('hex')!==expectedHash)throw Object.assign(Error('草稿采用的候选与生成回执不一致，请重新核对版本'),{code:'LOCAL_RENDER_CONFLICT'});
    if(identity(before)!==identity(await h.stat({bigint:true})))fail('复制过程中素材变化，请重试');
    return {origin,stamp:identity(before)};
  }finally{await h.close();}
}
export function makeRenderPlan({doc,project={},draft={},projection={}}){
  const edits=validateTimelineEdits(doc.timeline,doc.shots);
  const cap=projection.captions??[];
  if(Object.keys(edits.captions??{}).some(i=>Number(i)>=cap.length))fail('字幕来源已变化，请重新读取草稿');
  const m=buildTimeline({shots:doc.shots,captions:cap,edits,timing:projection.timing,mode:'draft'});
  if(!m.picture.length||m.unplaced.length)fail('尚有未定位的镜头，不能导出');
  const filmEnd=m.picture.at(-1).end;
  if(m.captions.some(c=>c.end>filmEnd))fail('字幕超出画面，请调整绝对时间后再导出');
  const originalById=new Map([...(project.shots??[]),...(draft.shots??[])].map(s=>[s.id,s]));
  const model={...project,...draft}, manifest={};
  for(const k of ['overlays','keywords','font','size','bgm_db','voiceover_db','effects_db','target_lufs','peak_db']) if(model[k]!==undefined) manifest[k]=model[k];
  manifest.shots=m.picture.map((seg,index)=>{
    if(!seg.source)fail('缺少镜头素材：'+seg.id);
    const raw=seg.adoptedCandidate?{}:(originalById.get(seg.id)??{});
    // ID remains traceable even for a split. Prefix index prevents arbitrary IDs
    // from leaking into the renderer's output filenames.
    const out={id:'clip-'+String(index+1).padStart(3,'0'),start:seg.start,end:seg.end,source:seg.source};
    if(seg.subtitle_y!==undefined)out.subtitle_y=seg.subtitle_y;
    const trimmed=seg.localIn!==0 || seg.localOut!==seg.duration;
    if(allowedImage.test(extname(seg.source))){
      if(trimmed && (raw.end_source||raw.motion))fail(seg.id+' 含静帧运动或叠化，请先保持完整片段');
      for(const k of ['motion','end_source','dissolve_at','dissolve_duration']) if(raw[k]!==undefined)out[k]=raw[k];
    }else{
      for(const k of ['source_in','source_out','hold_end']) if(Number.isFinite(raw[k]))out[k]=raw[k];
      out.workbench_window={in:seg.localIn,out:seg.localOut,whole:seg.duration};
    }
    return out;
  });
  manifest.captions=m.captions.map(({start,end,text,y})=>({start,end,text,...(y!==undefined?{y}:{})})).sort((a,b)=>a.start-b.start);
  for(const [id,name] of [['voice','voiceover'],['bgm','bgm']]){
    if(projection[name]&&!edits.audio?.[id]?.muted){
      manifest[name]=projection[name];
      if(edits.audio?.[id]?.start)manifest[name+'_start']=edits.audio[id].start;
      if(id==='bgm'&&projection.bgmEnd)manifest.bgm_limit=projection.bgmEnd;
    }
  }
  return {manifest,duration:filmEnd,notes:m.notes,cuts:m.picture.map(s=>({shotId:s.id,part:s.part,start:s.start,end:s.end,localIn:s.localIn,localOut:s.localOut}))};
}

export async function exportTimeline(root,projectId,{revision,doc,sources:expectedSources,candidateHashes={}}){
  if(!Number.isSafeInteger(revision)||revision<=0||!projectId||projectId==='.'||projectId==='..'||/[\\/\x00-\x1f]/.test(projectId)||doc?.projectId!==projectId)fail('项目或已保存版本无效');
  const projectDir=await dir(join(await realpath(root),projectId));
  const base=await dir(join(projectDir,'制作'));
  const readSource=key=>json(join(base,key+'.json'),expectedSources?.[key]);
  const [project,draft]=await Promise.all([readSource('project'),readSource('draft'),readSource('production')]);
  const projection=timelineProjection(draft,project);
  const plan=makeRenderPlan({doc,project,draft,projection}),p=plan.manifest;
  const sources=new Set([...p.shots.flatMap(s=>[s.source,s.end_source]),...(p.overlays??[]).map(o=>o.source),p.bgm,p.voiceover].filter(Boolean));
  for(const src of sources)await media(base,src);
  const renders=join(base,'renders');
  await mkdir(renders,{recursive:true});await dir(renders);
  const staging=await mkdtemp(join(renders,'.render-')), work=join(staging,'result');
  try{
    const frozen=join(staging,'media');await mkdir(frozen);
    const receipts=[];
    for(const src of sources) receipts.push(await freezeMedia(base,frozen,src,Object.hasOwn(candidateHashes,src)?candidateHashes[src]:undefined));
    const input=join(staging,'timeline.json');
    await writeFile(input,JSON.stringify(p,null,2),{flag:'wx'});
    try{await run('python3',['-B',kit,'render',input,work,'--preset','preview','--asset-root',frozen],{timeout:10*60*1000,maxBuffer:8*1024*1024});}
    catch(e){const message=(e.stderr||e.message).trim().split('\n').at(-1).slice(0,500);
      if(message.startsWith('ValueError:'))fail('本地渲染失败：'+message);throw Error('本地渲染失败：'+message);}
    const report=JSON.parse(await readFile(join(work,'report.json'),'utf8'));
    if(!Number.isFinite(report.video)||Math.abs(report.video-plan.duration)>.1)fail('成片时长验收失败');
    for(const {origin,stamp} of receipts) if(await realpath(origin)!==origin || identity(await lstat(origin,{bigint:true}))!==stamp)fail('导出期间素材已更换，请重新导出');
    if(expectedSources) await Promise.all(['draft','project','production'].map(readSource));
    await rename(input,join(work,'timeline.json'));
    await writeFile(join(work,'timeline-cuts.json'),JSON.stringify({revision,expected:plan.duration,cuts:plan.cuts,notes:plan.notes},null,2),{flag:'wx'});
    const final=join(renders,'v'+revision+'-'+basename(staging).slice('.render-'.length));
    await rename(work,final);
    const directory='制作/renders/'+basename(final);
    return {revision,directory,file:directory+'/film.mp4',duration:report.video,shots:p.shots.length,captions:p.captions.length};
  }finally{await rm(staging,{recursive:true,force:true});}
}
