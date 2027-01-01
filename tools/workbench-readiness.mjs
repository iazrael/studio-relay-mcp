// Read only. Stored facts remain in the saved draft, the generation ledger/task DB,
// media fingerprints, review ledger and render journal. Never submit, recover, or write.
import {join,extname,basename} from 'node:path';
import {realpath,lstat} from 'node:fs/promises';
import {candidateMediaHash} from './workbench-shot-candidates.mjs';
import {generationRecords,generationReceipt,safeBytes,sha} from './workbench-generation-ledger.mjs';
import {MEDIA_TYPES} from './workbench-asset-index.mjs';
import {prepareRender} from './workbench-render.mjs';

const sourcePath=p=>typeof p==='string'&&p.split('/').every(s=>s&&!s.startsWith('.')&&!/[\\\x00-\x1f]/.test(s));
const digest=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const active=new Set(['queued','preparing','submitted','download_queued']);
const terminal=new Set(['failed','blocked','discarded','cancelled']);
const labels={prepare:'待准备',generate:'待生成',pending:'进行中',reconcile:'待核对',review:'候选待审',adopted:'已采用',unknown:'未知'};
const unknown=()=>({state:'unknown',revision:null});
const json=bytes=>{try{return bytes?JSON.parse(bytes):null;}catch{return null;}};
const safe=async fn=>{try{return await fn();}catch{return null;}};
const reviewStatus=r=>r?.status==='approved'||r?.decision==='passed'?'passed':r?.status==='changes'||r?.decision==='changes'?'changes':null;

export async function readProjectReadiness({rootReal,projectId,snapshot,db=null,readReviews,readRenderJobs}){
  const dir=join(rootReal,projectId,'制作');
  if(await realpath(dir).catch(()=>null)!==dir)throw Error('制作目录不可用。');
  // At most a single hash per source per projection. The existing hash cache
  // invalidates on inode/size/ctime/mtime changes across requests.
  const hashes=new Map();
  const hash=p=>{
    if(!sourcePath(p))return Promise.resolve(null);
    if(!hashes.has(p))hashes.set(p,safe(()=>candidateMediaHash(dir,p)));
    return hashes.get(p);
  };
  const media=async(p,kinds)=>{
    if(!sourcePath(p)||!kinds.includes(MEDIA_TYPES.get(extname(p).toLowerCase())?.[0]))return null;
    return safe(async()=>{
      const path=join(dir,p);
      if(await realpath(path)!==path)return null;
      const s=await lstat(path);if(!s.isFile()||s.size<=0)return null;
      return hash(p);
    });
  };
  const version=snapshot?.version??null;
  const conflict=!!snapshot?.conflict;
  const saved=!!snapshot?.draft&&Number.isSafeInteger(version)&&version>0;
  const document=saved?snapshot.draft:snapshot?.storyboard;
  const [ledger,reviews,renders,projectBytes]=await Promise.all([
    safe(()=>generationRecords(dir,projectId)),readReviews?safe(readReviews):null,
    readRenderJobs?safe(readRenderJobs):null,safe(()=>safeBytes(dir,'project.json',4*1024*1024))
  ]);
  const project=projectBytes&&sha(projectBytes)===snapshot?.sources?.project?.sha256?json(projectBytes):null;
  const idCounts=new Map();for(const s of document?.shots??[])idCounts.set(s.id,(idCounts.get(s.id)??0)+1);
  let getJob;
  try{getJob=db?.prepare('SELECT id,kind,state,args FROM jobs WHERE id=?');}catch{/* unavailable */}
  const peeks=new Map();
  function job(id,args){
    if(!getJob)return null;
    if(!peeks.has(id))peeks.set(id,(()=>{try{return getJob.get(id)??null;}catch{return null;}})());
    const row=peeks.get(id);
    if(!row||row.kind!=='flow_video')return null;
    if(args&&row.args!==JSON.stringify(args))return null;
    if(!args&&json(Buffer.from(row.args??''))?.request_id!==id)return null;
    return row;
  }
  const reviewRows=reviews?.version===version?reviews.shots??[]:[];
  const candidates=new Map();
  for(const c of snapshot?.storyboard?.candidates??[]){
    // Native/generation receipts carry their own pinned hash. A legacy production
    // candidate can lack that field: only the exact project/shot/candidate/source
    // association verified by readProjectReviews' local probe can fill this gap.
    // Never replace a mismatching pinned hash with a newly observed one.
    const matching=reviewRows.filter(s=>s.shotId===c.shotId).flatMap(s=>s.media??[])
      .filter(m=>m.candidateId===c.id&&m.source===c.source);
    const expected=c.sha256===undefined&&matching.length===1?matching[0].sha256:c.sha256;
    if(digest(expected)&&await media(c.source,['video','image'])===expected){
      const bag=candidates.get(c.shotId)??[];bag.push({...c,sha256:expected});candidates.set(c.shotId,bag);
    }
  }
  const counts=Object.fromEntries(Object.keys(labels).map(k=>[k,0]));
  const shots=[];
  for(const shot of document?.shots??[]){
    const valid=typeof shot.id==='string'&&shot.id&&idCounts.get(shot.id)===1;
    const issues=[];
    const issue=(code,label,target='shot')=>issues.push({code,label,target});
    const associated=candidates.get(shot.id)??[];
    const selected=shot.adoptedCandidate??null;
    const effectiveSource=selected?.source??shot.source;
    let fileHash=await media(effectiveSource,['image','video']);
    if(fileHash&&/^wb-draw-[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(basename(effectiveSource))){
      const {firstFramePin}=await import('./workbench-first-frame.mjs');
      if(!await firstFramePin(dir,projectId,effectiveSource,shot.id))fileHash=null;
    }
    const pin=selected&&Object.hasOwn(snapshot?.candidateHashes??{},selected.source)?snapshot.candidateHashes[selected.source]:null;
    const adopted=!!fileHash&&valid&&(!selected||(fileHash===pin&&associated.some(c=>c.id===selected.id&&c.source===selected.source&&c.sha256===pin)));
    const source=adopted?'verified':effectiveSource?'unknown':'missing';
    const reviewRow=reviewRows.find(s=>s.shotId===shot.id);
    const effectiveReviewMedia=reviewRow?.media?.find(m=>m.candidateId===(selected?.id??null)&&m.source===effectiveSource&&m.sha256===fileHash);
    const currentReview=adopted&&effectiveReviewMedia?reviewStatus(effectiveReviewMedia.currentReview):null;
    const stale=reviews?.version===version&&reviews.history?.some(r=>r.shotId===shot.id&&r.stale);
    let review=currentReview??(reviewRow?stale?'stale':'unreviewed':'unknown');
    let generation=ledger===null||!getJob?'unknown':'none';
    const states=[];
    if(valid)for(const rec of ledger??[]){
      if(rec.shotId!==shot.id)continue;
      const receipt=await safe(()=>generationReceipt(dir,rec));
      if(receipt){states.push('collected');continue;}
      const row=job(rec.requestId,rec.args);
      states.push(!row?'needs_check':active.has(row.state)?'active':terminal.has(row.state)?'none':'needs_check');
    }
    // Native tasks are only linked by the explicit original project request id,
    // not by filenames or inferred shot ordering. A missing DB row is uncertainty.
    const original=project?.shots?.filter(s=>s.id===shot.id)??[];
    const req=original.length===1?original[0].flow?.request_id:null;
    if(valid&&typeof req==='string'&&/^[A-Za-z0-9][\w-]{0,79}$/.test(req)&&!states.length){
      if(associated.some(c=>c.id===req))states.push('collected');
      else {const row=job(req);states.push(!row?'needs_check':active.has(row.state)?'active':terminal.has(row.state)?'none':'needs_check');}
    }
    generation=states.includes('needs_check')?'needs_check':states.includes('active')?'active':states.includes('collected')||associated.length?'collected':generation;
    const unused=associated.filter(c=>!(adopted&&c.source===effectiveSource&&c.sha256===fileHash));
    const candidateReviews=unused.map(c=>reviewStatus(reviewRow?.media?.find(m=>m.candidateId===c.id&&m.source===c.source&&m.sha256===c.sha256)?.currentReview));
    if(!adopted&&unused.length)review=candidateReviews.includes('passed')?'passed':candidateReviews.includes(null)?reviewRow?'unreviewed':'unknown':'changes';
    const candidateLabel=candidateReviews.includes(null)?'候选待审':candidateReviews.includes('passed')?'候选通过，待采用':'候选需修改';
    const refs=Array.isArray(shot.referenceIds)?shot.referenceIds:[];
    const frameSources=[...(shot.source&&MEDIA_TYPES.get(extname(shot.source).toLowerCase())?.[0]==='image'?[shot.source]:[]),...refs.map(r=>typeof r==='string'&&r.startsWith('制作/')?r.slice(3):r)];
    const inputsReady=typeof shot.prompt==='string'&&!!shot.prompt.trim()&&Number.isFinite(shot.duration)&&shot.duration>0&&frameSources.length>0&&
      (await Promise.all(frameSources.map(r=>media(r,['image'])))).every(Boolean);
    let state;
    if(!valid||conflict||!saved){state='unknown';issue(!saved?'unsaved':'identity_unknown',!saved?'请先保存草稿':'草稿或镜头来源待核对');}
    else if(effectiveSource&&!adopted){state='unknown';issue('source_unknown','画面文件或采用凭据待核对');}
    else if(generation==='needs_check'||ledger===null){state='reconcile';issue('generation_unknown','原任务待核对','generation');}
    else if(generation==='active'){state='pending';issue('generation_active','原任务进行中','generation');}
    else if(unused.length){state='review';issue('candidate_review',candidateLabel,'review');}
    else if(adopted&&(review==='changes'||review==='stale')){state='review';issue('review_changed',review==='changes'?'采用画面需修改':'采用画面需复核','review');}
    else if(adopted){state='adopted';}
    else if(inputsReady){state='generate';issue('generate',generation==='unknown'?'引用已就绪，任务库未知；生成前须核对原任务':'引用已就绪，生成前仍需核对参数','generation');}
    else{state='prepare';issue('prepare','补充画面或生成所需引用');}
    counts[state]++;
    shots.push({shotId:shot.id,plannedDuration:shot.duration,state,source,generation,review,adopted,issues});
  }
  // Reuse the canonical render planner without spawning FFmpeg. Its source
  // list and manifest are also the identity of a completed render.
  const reasons=[];
  if(!saved||conflict)reasons.push('草稿未保存或来源已变化');
  if(!shots.length||shots.some(s=>!s.adopted))reasons.push('画面来源未全部核实');
  let prepared=null;
  if(!reasons.length){
    prepared=await safe(()=>prepareRender(rootReal,projectId,{revision:version,doc:document,sources:snapshot.sources,candidateHashes:snapshot.candidateHashes,audioHashes:snapshot.audioHashes}));
    if(!prepared)reasons.push('剪辑范围或素材需核对');
    else for(const path of Object.keys(prepared.pins)){
      if(await hash(path)!==prepared.pins[path]){reasons.push('采用素材指纹已变化');prepared=null;break;}
    }
  }
  if(!snapshot?.writable?.enabled)reasons.push('草稿当前只读');
  async function identity(j){
    if(j.revision!==version)return 'historical';
    if(!prepared||conflict||!digest(j.result?.sha256))return 'unknown';
    const prefix='制作/renders/';
    const directory=j.result.directory;
    if(typeof directory!=='string'||!directory.startsWith(prefix)||!sourcePath(directory)||directory.split('/').length!==3||j.result.file!==directory+'/film.mp4')return 'unknown';
    const rel=directory.slice('制作/'.length);
    const [cuts,manifest]=await Promise.all([safe(()=>safeBytes(dir,rel+'/timeline-cuts.json',4*1024*1024)),safe(()=>safeBytes(dir,rel+'/timeline.json',4*1024*1024))]);
    const receipt=json(cuts);
    if(receipt?.revision!==version||receipt.renderId!==j.id||receipt.preset!==j.preset||!Array.isArray(receipt.inputs)||receipt.inputs.length!==prepared.sources.length||!json(manifest))return 'unknown';
    if(JSON.stringify(json(manifest))!==JSON.stringify(prepared.plan.manifest))return 'historical';
    const map=new Map(receipt.inputs.map(i=>[i.source,i.sha256]));
    if(map.size!==prepared.sources.length)return 'unknown';
    for(const p of prepared.sources){const expected=map.get(p),actual=await hash(p);if(!digest(expected)||!actual)return 'unknown';if(actual!==expected)return 'historical';}
    return await media(rel+'/film.mp4',['video'])===j.result.sha256?'current':'unknown';
  }
  const history=[];
  for(const j of (renders??[]).filter(j=>j.status==='completed'||j.status==='queued'||j.status==='running').slice(0,30)){
    const status=j.status==='completed'?await identity(j):j.revision===version&&!conflict?'in_progress':'historical';
    history.push({id:j.id,preset:j.preset,revision:j.revision,identity:status,status:j.status});
  }
  function renderFor(preset){
    if(renders===null)return unknown();
    const list=history.filter(j=>j.preset===preset);
    const row=list.find(j=>j.identity==='in_progress')??list.find(j=>j.identity==='current')??list[0];
    return row?{state:row.identity,revision:row.revision}:{state:'none',revision:null};
  }
  const dimensions={source:{},generation:{},review:{},adopted:{true:0,false:0}};
  for(const shot of shots)for(const key of Object.keys(dimensions))dimensions[key][shot[key]]=(dimensions[key][shot[key]]??0)+1;
  return {revision:version,conflict,writable:!!snapshot?.writable?.enabled,shots,counts,dimensions,
    proof:renderFor('preview'),delivery:renderFor('standard'),export:{blocked:!!reasons.length,reasons},
    render:{state:reasons.length?'not_ready':'ready',history}};
}
