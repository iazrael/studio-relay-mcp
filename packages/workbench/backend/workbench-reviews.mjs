// Local, append-only review evidence. Review is not adoption or an export gate.
import {join,extname} from 'node:path';
import {realpath,readdir,lstat} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {shotFingerprint} from '../shared/workbench-storyboard-edit.mjs';
import {validCandidatePath} from '../shared/workbench-storyboard.mjs';
import {candidateMediaHash} from './workbench-shot-candidates.mjs';
import {sha,safeBytes,safeDir,once} from './workbench-generation-ledger.mjs';
import {encodeId,MEDIA_TYPES} from './workbench-asset-index.mjs';
import {readTimeline} from './workbench-timeline.mjs';
import {runExclusive,verifyLockOwnership} from './workbench-draft.mjs';

const exec=promisify(execFile), ledger='.workbench-reviews', hex=/^[a-f0-9]{64}$/;
const digest=v=>sha(JSON.stringify(v));
const response=(status,body)=>({status,body});
const statuses=['approved','changes'];
const exact=(v,fields)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k));
const identifier=v=>typeof v==='string'&&v.length>0&&v.length<=128&&!/[\x00-\x1f]/.test(v);
const timeOK=v=>v===null||(Number.isFinite(v)&&v>=0);
const noteOK=v=>typeof v==='string'&&v.length<=2000;
const shape=['baseRevision','head','shotId','candidateId','stageDigest','status','note','time'];
export function validReviewRequest(v){
  return exact(v,shape)&&Number.isSafeInteger(v.baseRevision)&&v.baseRevision>0&&(v.head===null||typeof v.head==='string'&&hex.test(v.head))
    &&identifier(v.shotId)&&(v.candidateId===null||identifier(v.candidateId))
    &&typeof v.stageDigest==='string'&&hex.test(v.stageDigest)&&statuses.includes(v.status)&&noteOK(v.note)&&timeOK(v.time);
}
const recordFields=['projectId','revision','previous','shotId','candidateId','stageDigest','status','note','time','createdAt','id','sequence'];
async function readLedger(dir,projectId){
  const folder=join(dir,ledger);
  let stat;try{stat=await lstat(folder);}catch(e){if(e.code==='ENOENT')return [];throw e;}
  if(!stat.isDirectory()||stat.isSymbolicLink()||await realpath(folder)!==folder)throw Error('审片历史目录不可用。');
  const files=(await readdir(folder)).filter(n=>/^\d{8}-[a-f0-9]{64}\.json$/.test(n)).sort(),history=[];
  for(const filename of files){
    const bytes=await safeBytes(dir,ledger+'/'+filename,32*1024);
    let r;try{r=JSON.parse(bytes);}catch{throw Error('审片历史损坏。');}
    if(!exact(r,recordFields)||r.projectId!==projectId||r.sequence!==history.length+1||r.previous!==(history.at(-1)?.id??null)
      ||!validReviewRequest({baseRevision:r.revision,head:r.previous,shotId:r.shotId,candidateId:r.candidateId,stageDigest:r.stageDigest,status:r.status,note:r.note,time:r.time})
      ||typeof r.createdAt!=='string'||!Number.isFinite(Date.parse(r.createdAt)))throw Error('审片历史损坏。');
    const {id,...rest}=r;
    if(digest(rest)!==id||filename!==String(r.sequence).padStart(8,'0')+'-'+id+'.json')throw Error('审片历史指纹不符。');
    history.push(r);
  }
  return history;
}
const localFormats='mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,png_pipe,jpeg_pipe,webp_pipe,gif,image2';
const metadata=new Map();
async function mediaInfo(dir,source,expected,nominal){
  if(!validCandidatePath(source))return null;
  const kind=MEDIA_TYPES.get(extname(source).toLowerCase())?.[0];
  if(!['video','image'].includes(kind))return null;
  const hash=await candidateMediaHash(dir,source);
  if(!hash||expected&&hash!==expected)return null;
  let probe=metadata.get(hash);
  if(!probe){
    try{
      const {stdout}=await exec('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-format_whitelist',localFormats,'-show_entries','stream=codec_type,width,height,duration:format=duration','-of','json',join(dir,source)],{timeout:10000,maxBuffer:128*1024});
      const result=JSON.parse(stdout),video=result.streams?.find(s=>s.codec_type==='video'&&s.width>0&&s.height>0);
      if(!video)return null;
      probe={duration:Number(video.duration)||Number(result.format?.duration)||0,width:video.width,height:video.height};
      if(await candidateMediaHash(dir,source)!==hash)return null;
      if(metadata.size>=256)metadata.clear();
      metadata.set(hash,probe);
    }catch{return null;}
  }
  const duration=kind==='image'?nominal:probe.duration;
  if(!Number.isFinite(duration)||duration<=0)return null;
  return {kind,sha256:hash,duration,width:probe.width,height:probe.height};
}
const selected=(shot)=>shot.adoptedCandidate?.id??null;
export async function readProjectReviews({rootReal,projectId,snapshot}){
  const dir=join(rootReal,projectId,'制作');
  const empty={version:snapshot?.version??null,head:null,shots:[],history:[]};
  if(await realpath(dir).catch(()=>null)!==dir)return empty;
  const history=await readLedger(dir,projectId);
  const shots=snapshot?.draft?.shots??snapshot?.storyboard?.shots??[];
  const timing=(await readTimeline(rootReal,projectId)).timing??{};
  const originals=new Map();
  for(const name of ['project.json','draft.json']){
    const bytes=await safeBytes(dir,name,32*1024*1024);
    if(!bytes)continue;
    let doc;try{doc=JSON.parse(bytes);}catch{continue;}
    for(const r of doc.shots??[]) originals.set(r.id,r);
  }
  const candidates=snapshot?.storyboard?.candidates??[];
  const rows=[];
  for(const shot of shots){
    if(!identifier(shot.id)||shots.filter(s=>s.id===shot.id).length!==1)continue;
    const entries=[{id:null,source:shot.source},...candidates.filter(c=>c.shotId===shot.id)];
    const media=[];
    for(const c of entries){
      const pin=c.id===null?undefined:c.sha256;
      const adopted=selected(shot)!==null&&selected(shot)===c.id;
      const expected=adopted?snapshot.candidateHashes?.[c.source]??pin:pin;
      const info=await mediaInfo(dir,c.source,expected,shot.duration);
      if(!info)continue;
      const sourceWindow=c.id===null?timing[shot.id]??{}:{};
      const sourceIn=Number.isFinite(sourceWindow.source_in)?sourceWindow.source_in:0;
      const sourceOut=Number.isFinite(sourceWindow.source_out)?Math.min(sourceWindow.source_out,info.duration):info.duration;
      if(sourceIn<0||sourceOut<=sourceIn)continue;
      const clips=snapshot?.draft?.timeline?.clips?.[shot.id]??[{in:0,out:shot.duration}];
      const id=encodeId(projectId+'/制作/'+c.source);
      if(id.length>512)continue;
      media.push({candidateId:c.id,source:c.source,...info,url:'/media/'+id,sourceIn,sourceOut,clips});
    }
    const effective=media.find(m=>m.candidateId===selected(shot));
    const {adoptedCandidate,locked,...input}=shotFingerprint(shot);
    const raw=originals.get(shot.id)??{};
    const refs=[];
    for(const ref of shot.referenceIds){
      let path=ref;
      // Reference selections may use either project-relative file names or asset IDs.
      if(/^[A-Za-z0-9_-]+$/.test(ref)){
        const decoded=Buffer.from(ref,'base64url').toString('utf8');
        if(decoded.startsWith(projectId+'/制作/'))path=decoded.slice((projectId+'/制作/').length);
      }
      const hash=validCandidatePath(path)?await candidateMediaHash(dir,path):null;
      refs.push([ref,hash]);
    }
    for(const m of media){
      // Bind individual media bytes, source window and shot input. Choosing a
      // version later is not a content change; unrelated saves are not either.
      const effects=m.candidateId===null?Object.fromEntries(['motion','end_source','dissolve_at','dissolve_duration'].filter(k=>raw[k]!==undefined).map(k=>[k,raw[k]])):{};
      const endHash=validCandidatePath(effects.end_source)?await candidateMediaHash(dir,effects.end_source):null;
      m.stageDigest=digest({projectId,shot:input,refs,source:m.source,effects,endHash,
        timing:m.candidateId===null?timing[shot.id]??{}:{},clips:m.clips,sourceIn:m.sourceIn,sourceOut:m.sourceOut,
        candidateId:m.candidateId,mediaSha:m.sha256});
      m.currentReview=snapshot.conflict?null:history.findLast(r=>r.shotId===shot.id&&r.candidateId===m.candidateId&&r.stageDigest===m.stageDigest)??null;
    }
    rows.push({shotId:shot.id,media,effectiveCandidateId:selected(shot),effectiveReview:effective?.currentReview??null});
  }
  return {version:snapshot?.version??null,head:history.at(-1)?.id??null,shots:rows,history:history.map(r=>({...r,stale:!!snapshot.conflict||!rows.some(s=>s.shotId===r.shotId&&s.media.some(m=>m.candidateId===r.candidateId&&m.stageDigest===r.stageDigest))}))};
}
export async function handleReviews({rootReal,projectId,snapshot,readDraft,draftStore,method,body}){
  const read=async()=>{const s=await readDraft();return s.body;};
  try{
    if(method==='GET')return response(200,await readProjectReviews({rootReal,projectId,snapshot:snapshot??await read()}));
    if(!validReviewRequest(body))return response(400,{error:'审片参数不正确。'});
    if(body.status==='changes'&&!body.note.trim())return response(400,{error:'请选择需修改时，填写具体修改意见。'});
    if(!draftStore.writeEnabled)return response(403,{error:'工作台未启用写入。'});
    return await runExclusive(draftStore,projectId,async()=>{
      const check=async()=>{
        const snap=await read();
        if(!snap.draft||snap.version!==body.baseRevision||snap.conflict)return response(409,{error:'草稿版本或来源已改变，请重读后审片。'});
        if(!snap.writable?.enabled||!await verifyLockOwnership(draftStore,rootReal,projectId))return response(403,{error:'当前草稿只读。'});
        const view=await readProjectReviews({rootReal,projectId,snapshot:snap});
        const media=view.shots.find(s=>s.shotId===body.shotId)?.media.find(m=>m.candidateId===body.candidateId);
        if(view.head!==body.head||!media||media.stageDigest!==body.stageDigest)return response(409,{error:'已有新审片或素材已变化，请刷新后核对。'});
        if(body.time!==null&&body.time>media.sourceOut-media.sourceIn+.001)return response(400,{error:'审片时间超出素材范围。'});
        return {view};
      };
      const first=await check();if(!first.view)return first;
      const dir=join(rootReal,projectId,'制作');
      await safeDir(dir,ledger);
      const final=await check();if(!final.view)return final;
      const r={projectId,revision:body.baseRevision,previous:body.head,shotId:body.shotId,candidateId:body.candidateId,
        stageDigest:body.stageDigest,status:body.status,note:body.note,time:body.time,createdAt:new Date().toISOString(),sequence:final.view.history.length+1};
      r.id=digest(r);
      await once(dir,ledger+'/'+String(r.sequence).padStart(8,'0')+'-'+r.id+'.json',Buffer.from(JSON.stringify(r)));
      return response(201,{record:r,head:r.id});
    });
  }catch{return response(409,{error:'审片记录或可信媒体无法读取；请核对本机文件。'});}
}
