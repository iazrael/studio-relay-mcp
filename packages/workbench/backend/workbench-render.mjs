// Explicit user-triggered, local-only render. Never enqueue a generation or write a source file.
import {constants,createWriteStream,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {open,mkdtemp,mkdir,rename,rm,writeFile,readFile,lstat,realpath} from 'node:fs/promises';
import {join,basename,extname,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buildTimeline,validateTimelineEdits} from '../shared/timeline-model.mjs';
import {scanAssets} from './workbench-asset-index.mjs';
import {timelineProjection} from './workbench-timeline.mjs';
const exec=promisify(execFile);
export const kit=fileURLToPath(new URL('../tools/videokit.py',import.meta.url));
const allowedImage=/^\.(png|jpe?g|webp)$/i;
const LOCAL_FORMATS='mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,png_pipe,jpeg_pipe,webp_pipe,image2,mp3,wav,aac,flac,ogg';
const allowedMedia=/^\.(png|jpe?g|webp|mp4|m4v|mov|webm|mkv|mp3|wav|m4a|aac|flac|ogg|opus)$/i;
const fail=m=>{throw Object.assign(Error(m),{code:'LOCAL_RENDER_INVALID'});};
export const RENDER_PRESETS=Object.freeze({preview:{width:720,height:1280,fps:24},standard:{width:1080,height:1920,fps:30},enhanced:{width:1080,height:1920,fps:60}});
const errorUnavailable=()=>Object.assign(Error('本地 Python 或 FFmpeg/ffprobe 不可用'),{code:'LOCAL_RENDER_UNAVAILABLE'});
const checkAbort=signal=>signal?.throwIfAborted();
const stage=async (onStage,name,signal)=>{checkAbort(signal);await onStage?.(name);checkAbort(signal);};

async function dir(path){
  const st=await lstat(path);if(!st.isDirectory()||st.isSymbolicLink())fail('工程或导出目录无效');return path;
}
export async function json(path, expected) {
  let handle;try{handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);}
  catch(e){if(e.code==='ENOENT'){if(expected)fail('制作源文件已移除，请重读草稿');return {};}throw e;}
  try{const st=await handle.stat();if(!st.isFile()||st.size>32*1024*1024)fail('原稿不是可读的项目文件');const buf=await handle.readFile();
    if(expected===null || (expected!==undefined && (buf.length!==expected.bytes||createHash('sha256').update(buf).digest('hex')!==expected.sha256))) fail('制作源文件与草稿版本不匹配，请重新读取');
    return JSON.parse(buf);}
  finally{await handle.close();}
}
export async function media(base,name){
  if(typeof name!=='string'||!name || /[\\:\x00-\x1f]/.test(name) || name.split('/').some(s=>!s||s==='.'||s==='..')||!allowedMedia.test(extname(name))) fail('不是有效的工程内素材');
  const path=join(base,name);
  try{if(await realpath(path)!==path || !(await lstat(path)).isFile())fail('素材缺失、越界或使用了符号链接：'+name);}
  catch(err){if(['ENOENT','ELOOP','ENOTDIR'].includes(err.code))fail('素材不存在或已被移动：'+name);throw err;}
}

export const identity=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');
export async function freezeMedia(base,cache,src,expectedHash,expectedStamp,signal){
  await media(base,src);
  const origin=join(base,src),dest=join(cache,src),h=await open(origin,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const before=await h.stat({bigint:true});
    if(!before.isFile())fail('不是普通素材文件');
    if(expectedStamp&&identity(before)!==expectedStamp)fail('预检后素材变化，请重新导出');
    checkAbort(signal);
    await mkdir(dirname(dest),{recursive:true});
    const hash=createHash('sha256');
    const tap=new Transform({transform(chunk,encoding,callback){hash.update(chunk);callback(null,chunk);}});
    await pipeline(h.createReadStream({autoClose:false}),tap,createWriteStream(dest,{flags:'wx',mode:0o600}),{signal});
    const digest=hash.digest('hex');
    if(expectedHash!==undefined&&digest!==expectedHash)throw Object.assign(Error('草稿采用的候选与生成回执不一致，请重新核对版本'),{code:'LOCAL_RENDER_CONFLICT'});
    if(identity(before)!==identity(await h.stat({bigint:true})))fail('复制过程中素材变化，请重试');
    return {origin,stamp:identity(before),source:src,sha256:digest};
  }finally{await h.close();}
}
export function makeRenderPlan({doc,project={},draft={},projection={},assets=[]}){
  const edits=validateTimelineEdits(doc.timeline,doc.shots);
  const cap=projection.captions??[];
  if(Object.keys(edits.captions??{}).some(i=>Number(i)>=cap.length))fail('字幕来源已变化，请重新读取草稿');
  const m=buildTimeline({shots:doc.shots,captions:cap,edits,assets,timing:projection.timing,mode:'draft'});
  if(!m.picture.length||m.unplaced.length)fail('尚有未定位的镜头，不能导出');
  const filmEnd=m.picture.at(-1).end;
  if(m.exportBlock)fail(m.exportBlock);
  if(m.captions.some(c=>c.end>filmEnd))fail('字幕超出画面，请调整绝对时间后再导出');
  const originalById=new Map([...(draft.shots??[]),...(project.shots??[])].map(s=>[s.id,s]));
  const model={...draft,...project}, manifest={};
  for(const k of ['overlays','sfx','bgm_drops','keywords','font','size','bgm_db','voiceover_db','effects_db','target_lufs','peak_db']) if(model[k]!==undefined) manifest[k]=model[k];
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
  manifest.captions=m.captions.map(({start,end,text,y,style})=>({start,end,text,...(y!==undefined?{y}:{}),...(style?{style}:{})})).sort((a,b)=>a.start-b.start);
  for(const [id,name] of [['voice','voiceover'],['bgm','bgm']]){
    if(projection[name]&&!edits.authored?.replaceLegacy?.includes(id)&&!edits.audio?.[id]?.muted){
      manifest[name]=projection[name];
      if(edits.audio?.[id]?.start)manifest[name+'_start']=edits.audio[id].start;
      if(id==='bgm'&&projection.bgmEnd)manifest.bgm_limit=projection.bgmEnd;
    }
  }
  const authored=[...m.voice,...m.bgm,...m.sfx].filter(c=>c.assetId);
  if(authored.length)manifest.audio_clips=authored.map(c=>({id:c.id,role:c.role,source:c.source,start:c.start,source_in:c.sourceIn,source_out:c.sourceOut,gain_db:c.gainDb,fade_in:c.fadeIn,fade_out:c.fadeOut}));
  return {manifest,duration:filmEnd,notes:m.notes,cuts:m.picture.map(s=>({shotId:s.id,part:s.part,start:s.start,end:s.end,localIn:s.localIn,localOut:s.localOut}))};
}

// Stable preflight plan and source fingerprints. Never accept a path or manifest
// from HTTP; only use the already-validated storyboard snapshot.
export async function prepareRender(root,projectId,{revision,doc,sources:expectedSources,candidateHashes={},audioHashes={},preset='preview',signal,probeMedia=false}){
  if(!Number.isSafeInteger(revision)||revision<=0||!projectId||projectId==='.'||projectId==='..'||/[\\/\x00-\x1f]/.test(projectId)||doc?.projectId!==projectId||!Object.hasOwn(RENDER_PRESETS,preset))fail('项目、已保存版本或规格无效');
  checkAbort(signal);
  const projectDir=await dir(join(await realpath(root),projectId));
  const base=await dir(join(projectDir,'制作'));
  const readSource=key=>json(join(base,key+'.json'),expectedSources?.[key]);
  const [project,draft]=await Promise.all([readSource('project'),readSource('draft'),readSource('production')]);
  const projection=timelineProjection(draft,project);
  const assets=doc.timeline?.authored?.audioClips?.length?await scanAssets(await realpath(root),projectId,{sourceAudioOnly:true}):[];
  const plan=makeRenderPlan({doc,project,draft,projection,assets}),p=plan.manifest;
  const pins={...candidateHashes},byId=new Map(assets.map(a=>[a.id,a]));
  for(const shot of doc.shots){
    if(shot.source&&/^wb-draw-[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(basename(shot.source))){
      const {firstFramePin}=await import('./workbench-first-frame.mjs');
      const pin=await firstFramePin(base,projectId,shot.source,shot.id);
      if(!pin)throw Object.assign(Error('首帧来源与本镜原任务凭据不符'),{code:'LOCAL_RENDER_CONFLICT'});
      pins[shot.source]=pin.sha256;
    }
  }
  for(const c of doc.timeline?.authored?.audioClips??[]){
    const a=byId.get(c.assetId),pin=Object.hasOwn(audioHashes,c.assetId)&&audioHashes[c.assetId];
    if(!a || !pin || !/^[a-f0-9]{64}$/.test(pin))throw Object.assign(Error('缺少已保存音频的素材指纹'),{code:'LOCAL_RENDER_CONFLICT'});
    pins[a.path.slice('制作/'.length)]=pin;
  }
  const sources=[...new Set([...p.shots.flatMap(s=>[s.source,s.end_source]),...(p.overlays??[]).map(o=>o.source),...(p.sfx??[]).map(x=>x.source),p.bgm,p.voiceover,...(p.audio_clips??[]).map(c=>c.source)].filter(Boolean))];
  const stamps={};
  for(const src of sources){checkAbort(signal);await media(base,src);Object.defineProperty(stamps,src,{value:identity(await lstat(join(base,src),{bigint:true})),enumerable:true});}
  if(probeMedia){
    const ff=process.env.FFMPEG??(existsSync('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg')?'/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg':'ffmpeg');
    try{
      const [,filters]=await Promise.all([exec('python3',['--version'],{signal,timeout:5000}),exec(ff,['-hide_banner','-filters'],{signal,timeout:5000})]);
      if(!filters.stdout.includes(' ass '))fail('FFmpeg 未启用字幕渲染支持');
    }catch(e){checkAbort(signal);if(e.code==='LOCAL_RENDER_INVALID')throw e;throw errorUnavailable();}
    for(const src of sources){
      checkAbort(signal);
      const abs=join(base,src),pinned=Object.hasOwn(pins,src)?pins[src]:undefined;
      try{
        if(pinned!==undefined){
          const hash=createHash('sha256'),h=await open(abs,constants.O_RDONLY|constants.O_NOFOLLOW);
          try{for await(const chunk of h.createReadStream({autoClose:false})){checkAbort(signal);hash.update(chunk);}}
          finally{await h.close();}
          if(hash.digest('hex')!==pinned)throw Object.assign(Error('已采用候选指纹变化'),{code:'LOCAL_RENDER_CONFLICT'});
        }
        const {stdout}=await exec('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-format_whitelist',LOCAL_FORMATS,'-show_entries','stream=codec_type,width,height,duration:format=duration','-of','json',abs],{signal,timeout:10000,maxBuffer:1024*1024});
        const info=JSON.parse(stdout),streams=info.streams??[];
        const clips=(p.audio_clips??[]).filter(c=>c.source===src);
        const sfxRefs=(p.sfx??[]).filter(x=>x.source===src);
        if(src===p.voiceover||src===p.bgm||clips.length||sfxRefs.length){
          const audio=streams.find(s=>s.codec_type==='audio'),duration=Number(audio?.duration??info.format?.duration);
          if(!audio||!Number.isFinite(duration)||duration<=0)fail('音轨无法解码');
          if(clips.some(c=>c.source_out>duration+.001))fail('音频片段出点超出素材时长');
          if(src===p.voiceover&&(p.voiceover_start??0)+duration>plan.duration+.02)fail('旁白会被截断');
        }else if(!streams.some(s=>s.codec_type==='video'&&s.width>0&&s.height>0))fail('画面素材无法解码');
      }catch(e){checkAbort(signal);if(['LOCAL_RENDER_INVALID','LOCAL_RENDER_CONFLICT'].includes(e.code))throw e;if(e.code==='ENOENT')throw errorUnavailable();fail('素材无法读取或解码：'+src);}
      await media(base,src);
      if(identity(await lstat(abs,{bigint:true}))!==stamps[src])fail('预检期间素材变化，请重试');
    }
    if(expectedSources)await Promise.all(['draft','project','production'].map(readSource));
  }
  return {base,plan,sources,stamps,pins,readSource,spec:{revision,preset,...RENDER_PRESETS[preset],duration:plan.duration,shots:p.shots.length,captions:p.captions.length,assets:sources.length,notes:plan.notes}};
}

// Abort the one owned process tree, not unrelated FFmpeg instances. On POSIX
// the detached group also contains VideoKit's probe/validation children.
export function runKit(args,{signal,onStage}){
  checkAbort(signal);
  return new Promise((resolve,reject)=>{
    const ownGroup=process.platform!=='win32',child=spawn('python3',args,{detached:ownGroup,stdio:['ignore','ignore','pipe'],env:{...process.env,STUDIO_RENDER_PHASES:'1'}});
    let stderr='',line='',stopping=false,timer,timeout,reason,stageWrite=Promise.resolve();
    const kill=sig=>{
      if(!child.pid)return;
      if(ownGroup){try{process.kill(-child.pid,sig);}catch(e){if(e.code!=='ESRCH')child.kill(sig);}return;}
      if(process.platform==='win32'){
        // taskkill is scoped strictly to the pid created above and its descendants.
        const stop=spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});stop.on('error',()=>child.kill());
      }else child.kill(sig);
    };
    const abort=error=>{if(stopping)return;stopping=true;reason=error;kill('SIGTERM');if(ownGroup)timer=setTimeout(()=>kill('SIGKILL'),1500);};
    const cancel=()=>abort(signal.reason??Error('任务已取消'));
    signal?.addEventListener('abort',cancel,{once:true});
    if(signal?.aborted)cancel();
    timeout=setTimeout(()=>abort(Error('渲染超时')),10*60*1000);
    child.stderr.on('data',chunk=>{
      const s=chunk.toString();stderr=(stderr+s).slice(-8192);line=(line+s).slice(-16384);
      const parts=line.split('\n');line=parts.pop();
      for(const l of parts)if(l.trim()==='STUDIO_RENDER_PHASE validating'){
        stageWrite=stageWrite.then(()=>onStage?.('verifying')).catch(e=>abort(e));
      }
    });
    child.on('error',error=>{reason=error;});
    child.once('close',async code=>{
      clearTimeout(timeout);clearTimeout(timer);signal?.removeEventListener('abort',cancel);
      // Main process may exit before a descendant handles SIGTERM.
      if(stopping&&ownGroup)kill('SIGKILL');
      await stageWrite;
      if(reason||stopping)return reject(reason??Error('任务已终止'));
      if(code!==0){const msg=stderr.trim().split('\n').at(-1).slice(0,500);return reject(Object.assign(Error(msg||'渲染失败'),{stderr}));}
      resolve();
    });
  });
}

export async function exportTimeline(root,projectId,options){
  const {revision,preset='preview',signal,onStage,jobId,prepared}=options;
  await stage(onStage,'preflight',signal);
  const {base,plan,sources,stamps,pins,readSource,spec}=prepared??await prepareRender(root,projectId,options);
  const p=plan.manifest;
  const renders=join(base,'renders');
  await mkdir(renders,{recursive:true});await dir(renders);
  const staging=await mkdtemp(join(renders,'.render-')), work=join(staging,'result');
  try{
    await stage(onStage,'freezing',signal);
    const frozen=join(staging,'media');await mkdir(frozen);
    const receipts=[];
    for(const src of sources) receipts.push(await freezeMedia(base,frozen,src,Object.hasOwn(pins,src)?pins[src]:undefined,stamps[src],signal));
    const input=join(staging,'timeline.json');
    await writeFile(input,JSON.stringify(p,null,2),{flag:'wx'});
    await stage(onStage,'rendering',signal);
    try{await runKit(['-B',kit,'render',input,work,'--preset',preset,'--asset-root',frozen],{signal,onStage});}
    catch(e){
      checkAbort(signal);
      const message=(e.stderr||e.message).trim().split('\n').at(-1).slice(0,500);
      if(message.startsWith('ValueError:'))fail('本地渲染失败：'+message);throw Error('本地渲染失败：'+message);
    }
    await stage(onStage,'verifying',signal);
    const report=JSON.parse(await readFile(join(work,'report.json'),'utf8'));
    if(!Number.isFinite(report.video)||Math.abs(report.video-plan.duration)>.1||report.width!==spec.width||report.height!==spec.height||report.fps!==spec.fps+'/1'||!Number.isSafeInteger(report.frames)||!/^[a-f0-9]{64}$/.test(report.sha256))fail('成片规格、时长或指纹验收失败');
    for(const {origin,stamp} of receipts) if(await realpath(origin)!==origin || identity(await lstat(origin,{bigint:true}))!==stamp)fail('导出期间素材已更换，请重新导出');
    if(options.sources) await Promise.all(['draft','project','production'].map(readSource));
    await rename(input,join(work,'timeline.json'));
    await writeFile(join(work,'timeline-cuts.json'),JSON.stringify({revision,expected:plan.duration,cuts:plan.cuts,notes:plan.notes,...(jobId?{renderId:jobId,preset,inputs:receipts.map(({source,sha256})=>({source,sha256}))}:{})},null,2),{flag:'wx'});
    // Publishing is the commit boundary; once reached, cancellation cannot
    // report success until the atomic rename creates the immutable result.
    await stage(onStage,'publishing',signal);
    const final=join(renders,'v'+revision+'-'+(jobId??basename(staging).slice('.render-'.length)));
    await rename(work,final);
    const directory='制作/renders/'+basename(final);
    return {revision,directory,file:directory+'/film.mp4',duration:report.video,shots:p.shots.length,captions:p.captions.length,width:spec.width,height:spec.height,fps:spec.fps,frames:report.frames,sha256:report.sha256,report:{audio:report.audio,loudness:report.loudness,peak:report.peak,review:report.review??[],reviewFrames:report.review_frames?.length??0,sourceOutTrimmed:report.source_out_trimmed??[]}};
  }finally{await rm(staging,{recursive:true,force:true});}
}
