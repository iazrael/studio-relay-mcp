import {join,basename,extname,isAbsolute} from 'node:path';
import {realpath,unlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {flowPlan} from '../src/flow.mjs';
import {flowInput} from '../src/server.mjs';
import {artifactFingerprint} from '../src/artifact.mjs';
import {runExclusive,verifyLockOwnership} from './workbench-draft.mjs';
import {generationRecords,generationReceipt,ledgerName,once,requestPattern,safeBytes,safeDir,sha} from './workbench-generation-ledger.mjs';
const run=promisify(execFile), outcome=(status,body)=>({status,body});
const reject=(message,status=409)=>outcome(status,{error:message});
const digest=o=>sha(JSON.stringify(o));
const unique=items=>[...new Set(items)];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const active=new Set(['queued','preparing','submitted','uncertain','held','download_held','download_queued']);
const live=q=>q&&!q.closing&&!q.browserClosing;
class GenerationError extends Error{}
const message=e=>e instanceof GenerationError?e.message:'生成配置、媒体或任务凭据校验失败，请在项目或任务中心核对。';
async function frame(dir,source){
  let generatedPin;
  if(/^wb-draw-[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(basename(source))){
    const {firstFramePin}=await import('./workbench-first-frame.mjs');
    generatedPin=await firstFramePin(dir,basename(join(dir,'..')),source);
    if(!generatedPin)throw new GenerationError('首帧与原生图回执不符，请重新核对。');
  }
  const extension=extname(source).toLowerCase();if(!['.png','.jpeg','.jpg','.webp'].includes(extension))throw new GenerationError('首尾帧必须为本地图片。');
  const bytes=await safeBytes(dir,source,20*1024*1024);if(!bytes?.length)throw new GenerationError('首尾帧缺失或路径无效。');
  const h=sha(bytes);if(generatedPin&&generatedPin.sha256!==h)throw new GenerationError('首帧读取期间发生变化。');return {source,name:h+extension,sha256:h,bytes};
}
function availableFrames(shot){return unique([shot.source,...shot.referenceIds.map(v=>v.startsWith('制作/')?v.slice(3):v)].filter(v=>typeof v==='string'&&/\.(png|jpe?g|webp)$/i.test(v)));}
function validateSettings(raw){
  if(!raw||Array.isArray(raw)||typeof raw!=='object'||Object.keys(raw).some(k=>!['model','aspectRatio','startFrame','endFrame'].includes(k))||typeof raw.model!=='string'||raw.model.length>100||!raw.model.trim()||!['9:16','16:9'].includes(raw.aspectRatio)||typeof raw.startFrame!=='string'||!raw.startFrame||raw.startFrame.length>400||raw.endFrame!==undefined&&(typeof raw.endFrame!=='string'||raw.endFrame.length>400))throw new GenerationError('请选择明确的 Flow 模型、画幅及首帧。');
  return {model:raw.model,aspectRatio:raw.aspectRatio,startFrame:raw.startFrame,...(raw.endFrame?{endFrame:raw.endFrame}:{})};
}
async function derive({rootReal,projectId,shotId,queue,dir,snapshot,settings}){
  if(!snapshot?.draft||!snapshot.version||!snapshot.writable?.enabled||snapshot.conflict)throw new GenerationError('请先保存可写且无冲突的草稿。');
  const found=snapshot.draft.shots.filter(s=>s.id===shotId);if(found.length!==1||found[0].locked)throw new GenerationError('镜头不存在或已锁定。');const shot=found[0];
  const project=await safeBytes(dir,'project.json',4*1024*1024);if(project?sha(project)!==snapshot.sources.project?.sha256:snapshot.sources.project!==null)throw new GenerationError('项目来源已变化，请重新核对。');
  const source=(project?JSON.parse(project):{}).shots?.filter(s=>s.id===shotId);let flow;
  if(shot.draftAdded===true){
    if(!shot.source&&!shot.adoptedCandidate)throw new GenerationError('待准备镜头请先绑定素材并保存，再核对生成。');
    settings=validateSettings(settings);
    const allowed=availableFrames(shot);if(!allowed.includes(settings.startFrame)||settings.endFrame&&!allowed.includes(settings.endFrame))throw new GenerationError('首尾帧必须是当前保存镜头的明确图片引用。');
    flow={model:settings.model,aspect_ratio:settings.aspectRatio,start_frame:settings.startFrame,end_frame:settings.endFrame};
  }else{
    if(source?.length!==1||!source[0].flow?.model)throw new GenerationError('该镜头没有明确的 Flow 生成配置。');
    if(settings&&Object.keys(settings).length)throw new GenerationError('旧镜头按已保存 Flow 参数生成。');settings=undefined;
    flow=source[0].flow;const refs=unique([flow.start_frame,flow.end_frame].filter(Boolean));
    if(!same(refs,[...shot.referenceIds]))throw new GenerationError('首尾帧角色与原始 Flow 配置不同，请先核对，避免上传错误参考图。');
  }
  const frames={};for(const k of ['start_frame','end_frame'])if(flow[k])frames[k]=await frame(dir,flow[k]);
  // Do not invent a model, frame role or ratio; take them from the explicit project setup.
  const raw={prompt:shot.prompt,model:flow.model,aspect_ratio:flow.aspect_ratio,duration_seconds:shot.duration,...(flow.resolution?{resolution:flow.resolution}:{}),...Object.fromEntries(Object.entries(frames).map(([k,v])=>[k,v.name])),track_result:true};
  if(!live(queue))throw new GenerationError('执行服务未连接，当前只能查看。');
  const {request_id:_,...normalized}=flowInput.parse({request_id:'validation',...raw});
  const plan=flowPlan(queue.config,'flow_video',normalized);
  if(plan.flowUi!=='google-flow')throw new GenerationError('只支持已校准的原生 Flow 视频。');
  const inputs={projectId,shotId,revision:snapshot.version,sources:snapshot.sources,args:normalized,frames:Object.fromEntries(Object.entries(frames).map(([k,v])=>[k,{source:v.source,sha256:v.sha256}])),flowProject:plan.newUrl};
  const inputDigest=digest(inputs),confirmation=digest({rootReal,inputDigest});
  const args=flowInput.parse({request_id:'wb-flow-'+confirmation,...normalized});
  return {inputs,args,frames,digest:confirmation,inputDigest,revision:snapshot.version,settings};
}
function requireCurrentShot(snapshot,shotId){
  if(!snapshot?.draft||!Number.isSafeInteger(snapshot.version)||!snapshot.writable?.enabled||snapshot.conflict)throw new GenerationError('草稿不可写或来源已变化，请保留原任务并核对工程。');
  const shots=snapshot.draft.shots.filter(s=>s.id===shotId);
  if(shots.length!==1||shots[0].locked)throw new GenerationError('原镜头已移除、编号不唯一或已锁定，请在任务中心保留原结果。');
}
function jobFor(queue,record){
  const row=queue?.db?.get(record.requestId);if(!row)return null;
  if(row.kind!=='flow_video'||row.args!==JSON.stringify(record.args))throw new GenerationError('任务身份或原参数不符，禁止处理。');return row;
}
async function projectStatus(queue,dir,record){
  const candidate=await generationReceipt(dir,record);let state='unverified',collect=false;
  try{const job=jobFor(queue,record);if(job){state=job.state;collect=state==='complete'&&!candidate;}}
  catch{state='mismatch';}
  return {requestId:record.requestId,revision:record.revision,state,candidate,collect};
}
async function stage(queue,frames){
  const root=await realpath(queue.studio.root);await safeDir(root,'inputs');
  for(const f of Object.values(frames)){
    await once(root,'inputs/'+f.name,f.bytes);
    if(f.sha256!==(await artifactFingerprint(join(root,'inputs',f.name),{image:true}))?.sha256)throw new GenerationError('引用图像文件不完整。');
  }
}
async function collect(queue,dir,record,recheck){
  const row=jobFor(queue,record);if(row?.state!=='complete')throw new GenerationError('原任务未完成；请在任务中心核对或补下载。');
  const result=JSON.parse(row.result),root=await realpath(queue.studio.root),outputs=await realpath(join(root,'outputs'));
  if(outputs!==join(root,'outputs')||!isAbsolute(result.path)||await realpath(result.path)!==join(outputs,basename(result.path))||!new RegExp('^'+record.requestId+'(?:\\.recovered-[a-f0-9]{16}(?:-\\d+)?)?\\.mp4$').test(basename(result.path))||typeof result.clip_id!=='string'||!result.clip_id||result.browserResult?.clip_id!==result.clip_id)throw new GenerationError('原任务缺少可信视频下载凭据。');
  const p=join(outputs,basename(result.path)),proof=await artifactFingerprint(p,{mp4:true});
  if(!proof||proof.sha256!==result.sha256||proof.bytes!==result.bytes)throw new GenerationError('视频与原任务指纹不符；请按原号补下载。');
  // Validate locally and capture exact bytes, not an unverified output path.
  const bytes=await safeBytes(outputs,basename(p));if(!bytes||sha(bytes)!==proof.sha256)throw new GenerationError('原文件已变化。');
  await safeDir(dir,'assets');await safeDir(dir,'jobs');
  // Decode verified bytes before linking final output. Limit tool time; never upload here.
  const relative='assets/'+record.requestId+'.mp4';
  const scratch='workbench-generations/.verify-'+record.requestId+'.mp4';
  await once(dir,scratch,bytes);
  const verified=await safeBytes(dir,scratch);if(!verified||sha(verified)!==proof.sha256)throw new GenerationError('验证媒体发生变化。');
  try{const {stdout}=await run('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-show_entries','stream=codec_type,width,height,duration','-of','json',join(dir,scratch)],{timeout:20000,maxBuffer:1024*1024});if(!JSON.parse(stdout).streams?.some(v=>v.codec_type==='video'&&v.width>0&&v.height>0&&Number(v.duration)>0))throw new GenerationError('视频无有效画面时长。');await run('ffmpeg',['-v','error','-xerror','-protocol_whitelist','file,pipe','-i',join(dir,scratch),'-map','0:v:0','-f','null','-'],{timeout:60000,maxBuffer:1024*1024});}catch{throw new GenerationError('视频无法完整解码。');}finally{await unlink(join(dir,scratch)).catch(e=>{if(e.code!=='ENOENT')throw e;});}
  await recheck();await once(dir,relative,bytes);await once(dir,'jobs/'+record.requestId+'.json',Buffer.from(JSON.stringify({args:record.args,sha256:proof.sha256,clip_id:result.clip_id})));
  const candidate=await generationReceipt(dir,record);if(!candidate)throw new GenerationError('候选校验未完成，请检查本地素材。');return candidate;
}
export async function handleShotGeneration(options){
  const {rootReal,projectId,shotId,queue,method,body,draftStore,readDraft}=options;
  const dir=join(rootReal,projectId,'制作');
  if(await realpath(dir).catch(()=>null)!==dir)return reject('项目制作目录不可用。',404);
  if(method==='GET'){
    const snapshot=(await readDraft()).body,records=(await generationRecords(dir,projectId)).filter(r=>r.shotId===shotId);
    const shot=snapshot.draft?.shots.find(s=>s.id===shotId);const frameOptions=shot?.draftAdded?availableFrames(shot):null;
    let preview=null,reason=null;try{const d=await derive({...options,dir,snapshot});if(records.some(r=>r.requestId===d.args.request_id))reason='该输入已有原任务，刷新状态即可，不会重复生成。';else preview={digest:d.digest,requestId:d.args.request_id,revision:d.revision,prompt:d.args.prompt,model:d.args.model,aspectRatio:d.args.aspect_ratio,duration:d.args.duration_seconds,frames:d.inputs.frames};}catch(e){reason=message(e);}
    return outcome(200,{preview,reason,frameOptions,records:await Promise.all(records.map(r=>projectStatus(queue,dir,r)))});
  }
  if(method!=='POST')return reject('请求方法无效。',405);
  if(!draftStore.writeEnabled)return reject('草稿写入未启用。',403);
  if(!live(queue))return reject('执行服务未连接。',503);
  if(body?.confirmed!==true||!['submit','collect'].includes(body?.action)||Object.keys(body).some(k=>!(body.action==='submit'?['action','confirmed','digest','settings']:['action','confirmed','requestId']).includes(k)))return reject('请明确确认操作。',400);
  return runExclusive(draftStore,projectId,async()=>{try{
    if(!await verifyLockOwnership(draftStore,rootReal,projectId))return reject('另一工作台实例正在编辑该项目。',403);
    const snapshot=(await readDraft()).body;
    const records=await generationRecords(dir,projectId);
    if(body.action==='collect'){
      const r=records.find(r=>r.shotId===shotId&&r.requestId===body.requestId);
      if(!r||!requestPattern.test(body.requestId))return reject('生成记录不属于当前镜头。');
      // The provider result belongs to the immutable confirmed old revision. A later
      // edit never silently changes its input identity; a still-existing stable shot
      // may explicitly collect it as history, and adoption remains a separate action.
      requireCurrentShot(snapshot,shotId);
      return outcome(200,{candidate:await collect(queue,dir,r,async()=>{if(!await verifyLockOwnership(draftStore,rootReal,projectId))throw new GenerationError('草稿写锁已变化，未收录。');requireCurrentShot((await readDraft()).body,shotId);}),requestId:r.requestId});
    }
    const d=await derive({...options,dir,snapshot,settings:body.settings});
    if(body.digest!==d.digest)return reject('草稿、参数或首尾帧已变化，请重新确认。');
    const existing=records.find(r=>r.requestId===d.args.request_id);
    if(existing)return outcome(200,{record:await projectStatus(queue,dir,existing),message:'原任务已登记，未重复提交。'});
    if(records.some(r=>r.shotId===shotId&&(!jobFor(queue,r)||active.has(jobFor(queue,r).state))))return reject('该镜头有未核对原任务。请到任务中心处理，禁止重复生成。');
    if(queue.paused?.has('Flow')||queue.closing||queue.browserClosing)return reject('Flow 当前暂停或正在关闭。');
    if(queue.db.get(d.args.request_id))return reject('任务编号已存在但无本项目提交凭据，禁止接管。');
    await stage(queue,d.frames);
    await safeDir(dir,ledgerName);
    // Staging may take time. Re-read saved version and reference bytes under the same
    // draft write lock immediately before committing the intent and submitting.
    const recheck=await derive({...options,dir,settings:body.settings,snapshot:(await readDraft()).body});if(recheck.digest!==d.digest)return reject('输入已变化，未提交。');
    const record={format:1,projectId,shotId,revision:d.revision,requestId:d.args.request_id,digest:d.digest,inputDigest:d.inputDigest,inputs:d.inputs,args:d.args,argsDigest:digest(d.args),...(d.settings?{settings:d.settings}:{}),createdAt:new Date().toISOString()};
    await once(dir,ledgerName+'/'+record.requestId+'.json',Buffer.from(JSON.stringify(record)));
    try{queue.submit('flow_video',d.args);}catch{return reject('提交结果未确认；已保留原任务编号，禁止自动重发。');}
    return outcome(200,{record:await projectStatus(queue,dir,record)});
  }catch(e){return reject(message(e));}});
}
