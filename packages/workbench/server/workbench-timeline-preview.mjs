// Playback proxy: one local mixed A/V stream, kept outside source workspaces.
import {createHmac,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {realpath,lstat,mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {buildTimeline} from '../web/timeline-model.mjs';
import {playbackSnapshot} from './workbench-draft.mjs';
import {timelineProjection} from './workbench-timeline.mjs';
import {scanAssets} from './workbench-asset-index.mjs';
import {json,media,identity,freezeMedia,runKit,kit} from './workbench-render.mjs';

const exec=promisify(execFile);
const fps=24,maxDuration=15*60,maxInput=2*1024*1024*1024,maxOutput=128*1024*1024,ttl=15*60_000;
const fail=(code,message)=>{throw Object.assign(Error(message),{code});};
const invalid=()=>fail('PREVIEW_INVALID','时间轴或媒体范围无法预览，请检查素材。');
const probe=async(path,signal)=>{
  try{
    const {stdout}=await exec('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-format_whitelist',
      'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,wav,aac,flac,ogg',
      '-show_entries','stream=codec_type,duration:format=duration','-of','json',path],
      {timeout:10_000,signal,maxBuffer:128*1024});
    const data=JSON.parse(stdout),audio=data.streams?.find(x=>x.codec_type==='audio');
    const seconds=Number(audio?.duration??data.format?.duration);
    if(!audio||!Number.isFinite(seconds)||seconds<=0)invalid();
    return seconds;
  }catch(e){if(e.code==='ENOENT')fail('PREVIEW_UNAVAILABLE','本地 FFmpeg/ffprobe 未安装。');throw e;}
};

async function prepare(root,project,input,signal){
  const snapshot=await playbackSnapshot(root,project,input);
  signal.throwIfAborted();
  const {doc,sources:expected}=snapshot;
  const base=join(await realpath(root),project,'制作');
  if(await realpath(base)!==base)invalid();
  const [draft,projectData]=await Promise.all(['draft','project','production'].map(k=>json(join(base,k+'.json'),expected[k])));
  const projection=timelineProjection(draft,projectData);
  const stamp=Object.create(null),finger=Object.create(null),warnings=new Set();
  let bytes=0; const register=async(source,hash,optional=false)=>{
    if(!source)return false;
    if(!Object.hasOwn(stamp,source)){
      try{await media(base,source);}
      catch(e){if(optional&&e.code==='LOCAL_RENDER_INVALID')return false;throw e;}
      const st=await lstat(join(base,source),{bigint:true});
      if((bytes+=Number(st.size))>maxInput)invalid();
      stamp[source]=identity(st);
    }
    if(hash)finger[source]=hash;
    return true;
  };
  const legacy={};
  for(const [role,k] of [['voice','voiceover'],['bgm','bgm']]){
    const source=projection[k];
    // Legacy track duration remains part of the ruler even when monitor-muted.
    if(!source)continue;
    if(!await register(source,null,true)){warnings.add('missing-'+role);continue;}
    const mediaDuration=await probe(join(base,source),signal);
    const end=role==='bgm'&&projection.bgmEnd?Math.min(mediaDuration,projection.bgmEnd):mediaDuration;
    legacy[role]=[{start:0,end,source,sourceIn:0,gainDb:0,mediaDuration}];
  }
  const assets=doc.timeline?.authored?.audioClips?.length?await scanAssets(root,project,{sourceAudioOnly:true}):[];
  const model=buildTimeline({mode:input.mode,shots:doc.shots,captions:projection.captions,timing:projection.timing,edits:doc.timeline??{},assets,...legacy});
  if(!model.picture.length||model.unbound?.length||model.end<=0||model.end>maxDuration||model.picture.length>128)invalid();
  const duration=Math.ceil(model.end*fps-1e-7)/fps;
  const frames=Math.round(duration*fps),boundary=t=>Math.round(t*fps);
  // Resolve overlap by existing first matching shot priority, then insert black gap
  // and postroll frames. Timeline edit source offsets stay on the parent clock.
  const points=[...new Set([0,frames,...model.picture.flatMap(s=>[boundary(s.start),boundary(s.end)])])].sort((a,b)=>a-b);
  const segments=[];
  for(let i=0;i+1<points.length;i++){
    const start=points[i],end=points[i+1];if(end<=start)continue;
    const seg=model.picture.find(s=>boundary(s.start)<=start&&start<boundary(s.end));
    const previous=segments.at(-1);
    if(previous&&previous.seg===seg){previous.end=end;continue;}
    segments.push({start,end,seg});
  }
  if(segments.length>256)invalid();
  const shots=[];
  for(const {start,end,seg} of segments){
    const source=seg?.source;
    const pin=source?snapshot.candidateHashes[source]:undefined;
    if(!await register(source,pin,true)){
      if(seg)warnings.add('missing-picture');
      shots.push({start,end,blank:true});continue;
    }
    if(source&&/^wb-draw-[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(source.split('/').at(-1))){
      const {firstFramePin}=await import('./workbench-first-frame.mjs');
      const p=await firstFramePin(base,project,source,seg.id);
      if(!p)fail('PREVIEW_CONFLICT','首帧来源已变化。');
      finger[source]=p.sha256;
    }
    const out={source,start,end,offset:Math.max(0,start/fps-seg.start+(seg.localIn??0)),whole:seg.duration??seg.end-seg.start};
    for(const k of ['source_in','source_out','hold_end'])if(Number.isFinite(seg[k]))out[k]=seg[k];
    shots.push(out);
  }
  const audio=[];
  for(const role of ['voice','bgm','sfx'])for(const c of model[role]??[]){
    if(input.mute[role])continue;
    if(!await register(c.source,c.assetId?snapshot.audioHashes[c.assetId]:undefined,true)){warnings.add('missing-'+role);continue;}
    audio.push({source:c.source,start:c.start,sourceIn:c.sourceIn??0,sourceOut:c.sourceOut??c.end-c.start,
      gainDb:c.gainDb??0,fadeIn:c.fadeIn??0,fadeOut:c.fadeOut??0});
  }
  // Muted/removed legacy source can affect ruler duration but is not copied.
  const used=new Set([...shots.map(s=>s.source),...audio.map(c=>c.source)].filter(Boolean));
  const stamps=Object.fromEntries([...used].sort().map(s=>[s,stamp[s]]));
  const manifest={shots,audio,frames,fps};
  return {base,sources:expected,manifest,stamps,pins:finger,duration:model.end,warnings:[...warnings]};
}

async function render(job,staging){
  const {prepared:p,controller}=job,signal=controller.signal;
  const frozen=join(staging,'media'),input=join(staging,'timeline.json'),output=join(staging,'result');
  await mkdir(frozen);
  const receipts=[];
  const stage=name=>setStage(job,name);
  stage('freezing');
  for(const [src,stamp] of Object.entries(p.stamps))
    receipts.push(await freezeMedia(p.base,frozen,src,Object.hasOwn(p.pins,src)?p.pins[src]:undefined,stamp,signal));
  await writeFile(input,JSON.stringify(p.manifest),{flag:'wx'});
  stage('rendering');
  await runKit(['-B',kit,'playback',input,output,'--asset-root',frozen],{signal,onStage:stage});
  signal.throwIfAborted();
  stage('verifying');
  for(const {origin,stamp} of receipts)if(await realpath(origin)!==origin||identity(await lstat(origin,{bigint:true}))!==stamp)
    fail('PREVIEW_CONFLICT','预览生成期间素材发生变化，请重试。');
  for(const k of ['draft','project','production'])await json(join(p.base,k+'.json'),p.sources[k]);
  const abs=join(output,'film.mp4'),file=await lstat(abs);
  if(!file.isFile()||file.size<=0||file.size>maxOutput)invalid();
  await rm(frozen,{recursive:true,force:true});
  await rm(input,{force:true});
  return {abs,size:file.size};
}

const setStage=(job,name)=>{job.stage=name;for(const trace of job.traces.values())trace?.('timeline-preview-stage',{stage:name,status:job.status});};
const messages={
  PREVIEW_INVALID:'时间轴或媒体无法预览，请检查素材。',
  PREVIEW_CONFLICT:'项目或素材已变化，请刷新后重试。',
  PREVIEW_BUSY:'本地预览任务已满，请稍后重试。',
  PREVIEW_UNAVAILABLE:'本地预览依赖或存储暂不可用。',
  PREVIEW_FAILED:'预览生成失败，请导出播放诊断后重试。',
  PREVIEW_CANCELLED:'预览生成已取消。',
  PREVIEW_MISSING:'预览不存在或已过期，请重新生成。',
};
export function previewError(err){
  let code=err?.code;
  if(!Object.hasOwn(messages,code))code=err?.status===409||code==='LOCAL_RENDER_CONFLICT'?'PREVIEW_CONFLICT':
    err?.status===400||code==='INVALID_SHAPE'||code==='LOCAL_RENDER_INVALID'?'PREVIEW_INVALID':
    ['ENOENT','ENOSPC','EACCES','EIO','LOCAL_RENDER_UNAVAILABLE'].includes(code)?'PREVIEW_UNAVAILABLE':'PREVIEW_FAILED';
  return {code,message:messages[code]};
}

export function createTimelinePreviews(){
  const secret=randomBytes(32),jobs=new Map();let directory,active=null,closing=false,preparing=0;
  const digest=(scope,p)=>createHmac('sha256',secret).update(JSON.stringify(['playback-v1',scope,p.manifest,p.stamps,p.pins,p.duration,p.warnings])).digest('hex');
  const touch=j=>{j.last=Date.now();};
  const remove=async j=>{jobs.delete(j.id);if(j.dir)await rm(j.dir,{recursive:true,force:true});};
  const terminal=j=>['ready','failed','cancelled'].includes(j.status);
  const prune=async()=>{
    for(const j of [...jobs.values()])if(terminal(j)&&!j.readers&&Date.now()-j.last>ttl)await remove(j);
    for(const j of [...jobs.values()].sort((a,b)=>a.last-b.last))if(terminal(j)&&!j.readers&&jobs.size>=4)await remove(j);
  };
  const pump=()=>{
    if(active||closing)return;
    const job=[...jobs.values()].find(j=>j.status==='queued');if(!job)return;
    job.status='running';touch(job);setStage(job,'running');
    active=(async()=>{
      try{
        directory??=await mkdtemp(join(tmpdir(),'studio-timeline-playback-'));
        job.dir=await mkdtemp(join(directory,'job-'));
        job.file=await render(job,job.dir);job.status='ready';
      }catch(e){
        job.error=previewError(job.controller.signal.aborted?{code:'PREVIEW_CANCELLED'}:e);
        job.status=job.controller.signal.aborted?'cancelled':'failed';
        for(const trace of job.traces.values())trace?.('timeline-preview-error',{code:job.error.code});
        if(job.dir)await rm(job.dir,{recursive:true,force:true}).catch(()=>{});
        // Detail stays local; never log paths, text or media command args.
        console.error('统一预览失败',job.error.code);
      }finally{setStage(job,'done');job.traces.clear();touch(job);active=null;pump();}
    })();
  };
  const visible=(scope,owner,id)=>{
    const j=jobs.get(id);
    if(!j||j.scope!==scope||!j.owners.has(owner)||terminal(j)&&!j.readers&&Date.now()-j.last>ttl)return null;
    touch(j);return j;
  };
  const sweep=setInterval(()=>{for(const j of jobs.values())if(terminal(j)&&!j.readers&&Date.now()-j.last>ttl)
    void remove(j).catch(()=>console.error('清理过期预览失败'));},60_000);sweep.unref();
  return {
    async start(scope,owner,root,project,input,trace){
      if(closing||preparing>=2)fail('PREVIEW_BUSY',messages.PREVIEW_BUSY);
      preparing++;
      try{
        const p=await prepare(root,project,input,AbortSignal.timeout(60_000));
        if(closing)fail('PREVIEW_BUSY',messages.PREVIEW_BUSY);
        const id=digest(scope,p);let old=jobs.get(id);
        if(old&&(old.status==='failed'||old.status==='cancelled')){await remove(old);old=jobs.get(id);}
        if(old){
          if(old.owners.size>=32&&!old.owners.has(owner))fail('PREVIEW_BUSY',messages.PREVIEW_BUSY);
          if(old.controller.signal.aborted)fail('PREVIEW_BUSY',messages.PREVIEW_BUSY);
          old.owners.add(owner);if(!terminal(old))old.traces.set(owner,trace);touch(old);return old;
        }
        await prune();
        // Recheck after any async eviction to deduplicate simultaneous admissions.
        const concurrent=jobs.get(id);if(concurrent){
          if(concurrent.controller.signal.aborted||concurrent.owners.size>=32&&!concurrent.owners.has(owner))fail('PREVIEW_BUSY',messages.PREVIEW_BUSY);
          concurrent.owners.add(owner);if(!terminal(concurrent))concurrent.traces.set(owner,trace);return concurrent;
        }
        if(jobs.size>=4||[...jobs.values()].filter(j=>!terminal(j)).length>=2)fail('PREVIEW_BUSY',messages.PREVIEW_BUSY);
        const job={id,scope,owners:new Set([owner]),traces:new Map([[owner,trace]]),prepared:p,status:'queued',stage:'queued',controller:new AbortController(),last:Date.now(),readers:0};
        jobs.set(id,job);setStage(job,'queued');pump();return job;
      }finally{preparing--;}
    },
    get:visible,
    cancel(scope,owner,id){
      const job=visible(scope,owner,id);if(!job)return null;
      if(!terminal(job)){
        job.owners.delete(owner);job.traces.delete(owner);
        if(!job.owners.size){
          job.controller.abort();if(job.status==='queued'){job.status='cancelled';setStage(job,'done');}
        }
      }
      return job;
    },
    async close(){
      closing=true;clearInterval(sweep);for(const j of jobs.values())if(!terminal(j))j.controller.abort();
      await active;if(directory)await rm(directory,{recursive:true,force:true});
    }
  };
}
