// A first frame is a local, explicitly collected candidate, never an automatic draft edit.
import {dirname,basename,join,extname} from 'node:path';
import {mkdtemp,readdir,realpath,writeFile,rm,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {expectedModel,resolveJobPlan} from '../src/config.mjs';
import {studioInputs} from '../src/server.mjs';
import {encodeId,scanAssets,MEDIA_TYPES} from './workbench-asset-index.mjs';
import {candidateMediaHash} from './workbench-shot-candidates.mjs';
import {runExclusive,verifyLockOwnership} from './workbench-draft.mjs';
import {once,safeBytes,safeDir,sha,generationRecords} from './workbench-generation-ledger.mjs';
const exec=promisify(execFile), ledger='.workbench-first-frames';
const idPattern=/^wb-draw-[a-f0-9]{64}$/;
const filePattern=/^(wb-draw-[a-f0-9]{64})\.(png|jpg|webp)$/;
const digest=value=>sha(JSON.stringify(value)), json=bytes=>{try{return JSON.parse(bytes);}catch{return null;}};
const reply=(status,body)=>({status,body}), live=q=>q&&!q.closing&&!q.browserClosing;
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const terminal=new Set(['complete','blocked']);
class Problem extends Error{constructor(message,status=409){super(message);this.status=status;}}
const fail=(message,status)=>{throw new Problem(message,status);};
const safeError=e=>e instanceof Problem?e:new Problem('首帧配置、素材或任务凭据未通过校验，请核对原任务。');
function currentShot(snapshot,id){
  if(!snapshot?.draft||!Number.isSafeInteger(snapshot.version)||snapshot.version<=0||!snapshot.writable?.enabled||snapshot.conflict)
    fail('请先保存无冲突的可写草稿。');
  const found=snapshot.draft.shots.filter(s=>s.id===id);
  if(found.length!==1||found[0].locked||!found[0].draftAdded||found[0].adoptedCandidate)fail('仅可为现有、自建、未锁定且未采用视频候选的镜头操作首帧。');
  return found[0];
}
const imageExtension=src=>({'.png':'png','.jpg':'jpg','.jpeg':'jpg','.webp':'webp'})[extname(src).toLowerCase()];
function argsOf(r){const a=r.input;return {request_id:r.requestId,session:a.session,prompt:a.prompt,references:a.references.map(x=>x.name),model:a.model,...(Object.keys(a.options).length?{options:a.options}:{})};}
function valid(r,dir,projectId,id){
  const a=r?.input;
  return idPattern.test(id)&&r?.format===1&&r.requestId===id&&a?.projectId===projectId&&typeof a.shotId==='string'&&Number.isSafeInteger(a.revision)&&a.revision>0
    &&(a.source===null?a.sourceSha===null:typeof a.source==='string'&&hash(a.sourceSha))&&typeof a.prompt==='string'&&Array.isArray(a.references)&&a.references.every(x=>typeof x.source==='string'&&hash(x.sha256)&&x.name===x.sha256+'.'+imageExtension(x.source))
    &&a.references.length<=4&&typeof a.session==='string'&&a.plan?.sessionKey==='draw:named:'+a.session&&a.plan.modelId===a.model
    &&a.options&&typeof a.options==='object'&&id==='wb-draw-'+digest([dirname(dirname(dir)),a]);
}
async function readRecord(dir,projectId,id) {
  const r=json(await safeBytes(dir,ledger+'/'+id+'.json',256*1024));
  return valid(r,dir,projectId,id)?r:null;
}
async function records(dir,projectId,shotId){
  const path=join(dir,ledger);if(await realpath(path).catch(()=>null)!==path)return [];
  const all=[];
  for(const name of await readdir(path)){
    const id=name.slice(0,-5);if(!name.endsWith('.json')||!idPattern.test(id))continue;
    const r=await readRecord(dir,projectId,id);
    if(!r)fail('首帧意图登记已损坏，请人工核对。');
    if(r.input.shotId===shotId)all.push(r);
  }
  return all.sort((a,b)=>b.input.revision-a.input.revision||String(b.createdAt).localeCompare(String(a.createdAt)));
}
function jobFor(queue,r){
  const row=queue?.db?.get(r.requestId);if(!row)return null;
  if(row.id!==r.requestId||row.kind!=='draw'||row.args!==JSON.stringify(argsOf(r))||!row.plan||digest(json(row.plan))!==digest(r.input.plan))fail('任务身份或原参数不符，请核对原号。');
  return row;
}
const abandoned=async(dir,id)=>(await safeBytes(dir,ledger+'/'+id+'.abandoned',128))?.toString()===id;
async function receipt(dir,r){
  const p=json(await safeBytes(dir,ledger+'/'+r.requestId+'.receipt',4096));
  if(!p||p.requestId!==r.requestId||!['png','jpg','webp'].includes(p.format)||!hash(p.sha256)||p.imageKey!==p.sha256||!Number.isSafeInteger(p.bytes)||p.bytes<=0||!Number.isInteger(p.width)||p.width<=0||!Number.isInteger(p.height)||p.height<=0)return null;
  return p;
}
export async function firstFramePin(dir,projectId,source,shotId){
  const m=filePattern.exec(basename(source));
  if(!m||source!=='assets/'+m[0])return null;
  const r=await readRecord(dir,projectId,m[1]);
  if(!r||(shotId!==undefined&&r.input.shotId!==shotId))return null;
  const p=await receipt(dir,r);
  if(!p||p.format!==m[2]||(await lstat(join(dir,source)).catch(()=>null))?.size!==p.bytes||await candidateMediaHash(dir,source)!==p.sha256)return null;
  return {...p,shotId:r.input.shotId};
}
async function sourceFingerprint(dir,projectId,shotId,source){
  if(source===null)return null;
  if(typeof source!=='string'||!source.startsWith('assets/')||source.split('/').some(v=>!v||v.startsWith('.')||/[\\\x00-\x1f]/.test(v))||!['image','video'].includes(MEDIA_TYPES.get(extname(source).toLowerCase())?.[0]))return null;
  if(filePattern.test(basename(source)))return (await firstFramePin(dir,projectId,source,shotId))?.sha256??null;
  return candidateMediaHash(dir,source);
}
// Collection can preserve history but a new adoption must still be from the
// exact saved shot and reference snapshot the operator confirmed.
export async function canBindFirstFrame(dir,projectId,source,prior,nextShot){
  const p=await firstFramePin(dir,projectId,source,nextShot.id);
  if(!p)return false;
  const old=prior?.doc.shots.find(s=>s.id===nextShot.id);
  if(old?.source===source)return true; // already adopted through a verified CAS save
  const r=await readRecord(dir,projectId,p.requestId);
  if(!old||old.locked||nextShot.locked||old.adoptedCandidate||nextShot.adoptedCandidate||
     prior.version!==r.input.revision||old.source!==r.input.source||digest(prior.sources)!==digest(r.input.sources)||
     ['duration','narration','prompt','referenceIds'].some(k=>digest(old[k])!==digest(nextShot[k])))return false;
  if(await sourceFingerprint(dir,projectId,old.id,old.source)!==r.input.sourceSha)return false;
  for(const ref of r.input.references)if(await candidateMediaHash(dir,ref.source)!==ref.sha256)return false;
  return true;
}
function assetOf(projectId,p,shotId){
  const name=p.requestId+'.'+p.format,source='assets/'+name,path='制作/'+source,id=encodeId(projectId+'/'+path);
  return {id,url:'/media/'+id,name,kind:'image',source,path,sha256:p.sha256,bytes:p.bytes,width:p.width,height:p.height,firstFrame:{shotId,requestId:p.requestId}};
}
async function status(dir,r,queue,snapshot){
  let state='unverified',collect=false,canAbandon=false,asset=null;
  const p=await receipt(dir,r);
  if(p&&await firstFramePin(dir,r.input.projectId,'assets/'+r.requestId+'.'+p.format,r.input.shotId))asset=assetOf(r.input.projectId,p,r.input.shotId);
  try{
    const row=jobFor(queue,r);
    if(row){state=row.state;collect=!asset&&state==='complete';}
    else if(asset)state='complete';
    else if(await abandoned(dir,r.requestId))state='abandoned';
    else canAbandon=Boolean(!p&&live(queue));
  }catch{state='mismatch';}
  const shot=snapshot?.draft?.shots?.find(s=>s.id===r.input.shotId);
  let current=Boolean(!snapshot?.conflict&&snapshot?.writable?.enabled&&snapshot?.version===r.input.revision&&digest(snapshot.sources)===digest(r.input.sources)&&shot?.source===r.input.source&&shot?.draftAdded&&!shot.locked&&!shot.adoptedCandidate);
  if(current&&await sourceFingerprint(dir,r.input.projectId,r.input.shotId,shot.source)!==r.input.sourceSha)current=false;
  if(current)for(const ref of r.input.references){if(await candidateMediaHash(dir,ref.source)!==ref.sha256){current=false;break;}}
  return {requestId:r.requestId,revision:r.input.revision,state,collect,canAbandon,asset,current};
}
async function verifyImage(bytes,format){
  const demux={png:'png_pipe',jpg:'jpeg_pipe',webp:'webp_pipe'}[format],codec={png:'png',jpg:'mjpeg',webp:'webp'}[format];
  if(!demux)fail('首帧不是支持的图像格式。');
  const tmp=await mkdtemp(join(tmpdir(),'relay-first-frame-'));
  try{
    const path=join(tmp,'frame.'+format);await writeFile(path,bytes,{flag:'wx',mode:0o600});
    const opts=['-v','error','-protocol_whitelist','file','-f',demux],limits={timeout:20_000,maxBuffer:64*1024};
    const {stdout}=await exec('ffprobe',[...opts,'-show_entries','stream=codec_type,codec_name,width,height','-of','json',path],limits);
    const streams=JSON.parse(stdout).streams, image=streams?.[0];
    if(streams?.length!==1||image.codec_type!=='video'||image.codec_name!==codec||!Number.isInteger(image.width)||!Number.isInteger(image.height)||image.width<=0||image.height<=0||image.width*image.height>60_000_000)fail('首帧图像格式或尺寸无效。');
    await exec('ffmpeg',['-nostdin','-xerror',...opts,'-i',path,'-map','0:v:0','-f','null','-'],limits);
    return {width:image.width,height:image.height};
  }catch(e){if(e instanceof Problem)throw e;fail('首帧图像无法完整解码。');}
  finally{await rm(tmp,{recursive:true,force:true});}
}
const images=assets=>assets.filter(a=>a.kind==='image'&&a.path.startsWith('制作/assets/')&&imageExtension(a.path)&&a.id.length<=512&&a.bytes>0&&a.bytes<=20*1024*1024);
async function derive({rootReal,projectId,shotId,queue,dir,snapshot,settings,referenceOptions}){
  const shot=currentShot(snapshot,shotId);
  if(!live(queue))fail('本地 AI Studio 执行服务未连接；可导入本机素材。',503);
  if(queue.paused?.has('AI Studio'))fail('AI Studio 已暂停，请在任务中心核对。');
  // The saved video references can include an independently prepared tail frame.
  // A draw reference must be explicitly selected for this particular request.
  const raw=settings??{prompt:shot.prompt,referenceIds:[]};
  if(!raw||Object.keys(raw).length!==2||typeof raw.prompt!=='string'||!raw.prompt.trim()||raw.prompt.length>4000||!Array.isArray(raw.referenceIds)||raw.referenceIds.length>4||new Set(raw.referenceIds).size!==raw.referenceIds.length||raw.referenceIds.some(r=>typeof r!=='string'||!r||r.length>512))fail('请输入有效首帧描述并选择不超过四张工程图片。',400);
  const sourceSha=await sourceFingerprint(dir,projectId,shotId,shot.source);
  if(shot.source!==null&&!sourceSha)fail('当前绑定画面缺失或不可信，请先核对素材。');
  const refs=[];
  for(const ref of raw.referenceIds){
    const a=referenceOptions.find(a=>a.id===ref||a.path===ref||a.path==='制作/'+ref);
    if(!a)fail('参考图片不属于当前工程的可信素材目录。');
    const source=a.path.slice('制作/'.length),format=imageExtension(source);
    const bytes=await safeBytes(dir,source,20*1024*1024);
    if(!bytes?.length)fail('参考图缺失、过大或路径不安全。');
    const value=sha(bytes);
    if(filePattern.test(basename(source))&&(await firstFramePin(dir,projectId,source))?.sha256!==value)fail('生成参考图与原生图回执不一致。');
    if(refs.some(x=>x.sha256===value))fail('参考图重复。');
    refs.push({source,sha256:value,name:value+'.'+format,bytes});
  }
  let model,plan,base;
  try{
    model=expectedModel(queue.config.draw,'draw');
    const prompt=raw.prompt.trim(),names=refs.map(x=>x.name);
    const basePlan=resolveJobPlan(queue.config,'draw',{request_id:'validation',prompt,model:model.id,references:names});
    // A fresh named session is derived from the complete immutable base plan,
    // independently of the final digest; it cannot inherit an earlier chat.
    base={projectId,shotId,revision:snapshot.version,sources:snapshot.sources,source:shot.source,sourceSha,prompt,model:model.id,options:basePlan.options,references:refs.map(({bytes,...v})=>v)};
    const session='wb-first-'+digest([rootReal,base,basePlan]);
    const args=studioInputs.draw.parse({request_id:'validation',session,prompt,model:model.id,references:names,...(Object.keys(basePlan.options).length?{options:basePlan.options}:{})});
    plan=resolveJobPlan(queue.config,'draw',args);
    base={...base,session,plan};
  }catch(e){fail('本地生图模型或网页参数尚未完成校准。');}
  const confirmation=digest([rootReal,base]);
  const r={format:1,requestId:'wb-draw-'+confirmation,input:base};
  return {r,confirmation,refs,model};
}
async function canSubmitFlow(dir,projectId,shotId,queue){
  for(const r of await generationRecords(dir,projectId,{strict:true})){
    if(r.shotId!==shotId)continue;
    const j=queue?.db?.get(r.requestId);
    if(!j||j.kind!=='flow_video'||j.args!==JSON.stringify(r.args)||!terminal.has(j.state))fail('该镜头有未核对的视频任务，请先在任务中心处理。');
  }
}
async function collect(dir,r,queue,recheck){
  const row=jobFor(queue,r);
  if(row?.state!=='complete')fail('原首帧任务未完成，请在任务中心核对。');
  const result=json(row.result);
  if(!result||!['png','jpg','webp'].includes(result.format)||!Number.isSafeInteger(result.bytes)||!hash(result.sha256)||!hash(result.browserResult?.imageKey))fail('任务缺少已确认的图片及下载时的指纹。');
  if(result.browserResult.imageKey!==result.sha256)fail('网页确认的图像与本地下载指纹不一致，请核对原任务；确认文件后可手动导入，勿自动重发。');
  const name=r.requestId+'.'+result.format,root=await realpath(queue.studio.root),outputs=join(root,'outputs');
  if(await realpath(outputs)!==outputs||result.path!==join(outputs,name))fail('原任务的图片不在可信输出目录。');
  const bytes=await safeBytes(outputs,name);
  if(!bytes?.length||bytes.length!==result.bytes||sha(bytes)!==result.sha256)fail('原图片与下载时的指纹不符。');
  const size=await verifyImage(bytes,result.format), pin={requestId:r.requestId,format:result.format,bytes:bytes.length,sha256:result.sha256,imageKey:result.browserResult.imageKey,...size};
  const asset=assetOf(r.input.projectId,pin,r.input.shotId);
  if(asset.id.length>512)fail('项目名过长，无法生成可用素材编号。');
  await recheck();
  const current=jobFor(queue,r);
  if(current?.state!=='complete'||current.result!==row.result)fail('收录期间原任务回执变化，请重新核对。');
  await safeDir(dir,'assets');
  await once(dir,ledger+'/'+r.requestId+'.receipt',Buffer.from(JSON.stringify(pin)));
  await once(dir,asset.source,bytes);
  return asset;
}
export async function handleFirstFrame({rootReal,projectId,shotId,method,body,queue,draftStore,readDraft}){
  const dir=join(rootReal,projectId,'制作');
  if(await realpath(dir).catch(()=>null)!==dir)return reply(404,{error:'项目制作目录不可用。'});
  const referenceOptions=()=>scanAssets(rootReal,projectId).then(images);
  const read=async(settings)=>{
    const snapshot=(await readDraft()).body,all=await records(dir,projectId,shotId),options=await referenceOptions();
    let preview=null,reason=null,modelOptions=[];
    if(live(queue))try{
      const model=expectedModel(queue.config.draw,'draw');
      resolveJobPlan(queue.config,'draw',{request_id:'validation',prompt:'validation',model:model.id,references:[]});
      modelOptions=[model];
    }catch{/* uncalibrated model is not an available selection */}
    try{
      const d=await derive({rootReal,projectId,shotId,queue,dir,snapshot,settings,referenceOptions:options});
      modelOptions=[d.model];const a=d.r.input;
      if(all.some(r=>r.requestId===d.r.requestId))reason='已有原任务，请核对状态，不会重复生成。';
      else {
        for(const r of all){if(!terminal.has(jobFor(queue,r)?.state)&&!(jobFor(queue,r)===null&&await abandoned(dir,r.requestId)))fail('该镜头有未核对的原首帧任务，请先核对原号。');}
      }
      if(!reason){await canSubmitFlow(dir,projectId,shotId,queue);preview={requestId:d.r.requestId,digest:d.confirmation,revision:a.revision,prompt:a.prompt,model:a.model,options:a.options,cost:'unknown',references:a.references.map(({name,...value})=>value)};}
    }catch(e){reason=safeError(e).message;}
    const list=[];for(const r of all)list.push(await status(dir,r,queue,snapshot));
    return reply(200,{preview,reason,records:list,referenceOptions:options,modelOptions});
  };
  try{
    if(method==='GET'||body?.action==='preview')return await read(body?.settings);
    if(method!=='POST'||body?.confirmed!==true||!['submit','collect','abandon'].includes(body.action))fail('请明确确认操作。',400);
    if(!draftStore.writeEnabled)fail('工作台未启用写入。',403);
    if(!live(queue))fail('本地 AI Studio 执行服务未连接。',503);
    return await runExclusive(draftStore,projectId,async()=>{
      const check=async()=>{
        if(!await verifyLockOwnership(draftStore,rootReal,projectId))fail('另一实例持有草稿写锁。',403);
        const s=(await readDraft()).body;currentShot(s,shotId);return s;
      };
      const snapshot=await check(),all=await records(dir,projectId,shotId);
      if(body.action==='abandon'){
        const r=all.find(r=>r.requestId===body.requestId);
        if(!r||jobFor(queue,r)||await receipt(dir,r))fail('只能明确放弃无原任务记录的首帧登记。');
        await check();await once(dir,ledger+'/'+r.requestId+'.abandoned',Buffer.from(r.requestId));
        return reply(200,{record:await status(dir,r,queue,snapshot)});
      }
      if(body.action==='collect'){
        const r=all.find(r=>r.requestId===body.requestId);if(!r)fail('首帧不属于当前镜头。');
        const old=await status(dir,r,queue,snapshot);
        const asset=old.asset??await collect(dir,r,queue,async()=>{if((await check()).version!==snapshot.version)fail('收录期间草稿变化，请重新核对。');});
        return reply(200,{asset,requestId:r.requestId,record:await status(dir,r,queue,snapshot)});
      }
      const make=async snapshot=>derive({rootReal,projectId,shotId,queue,dir,snapshot,settings:body.settings,referenceOptions:await referenceOptions()});
      const d=await make(snapshot),r=d.r;
      if(body.digest!==d.confirmation)fail('首帧描述、草稿版本或参考图已改变，请重新确认。');
      const old=all.find(r=>r.requestId===d.r.requestId);
      if(old)return reply(200,{record:await status(dir,old,queue,snapshot)});
      for(const v of all){if(!terminal.has(jobFor(queue,v)?.state)&&!(jobFor(queue,v)===null&&await abandoned(dir,v.requestId)))fail('先核对未完成的原首帧任务。');}
      await canSubmitFlow(dir,projectId,shotId,queue);
      if(queue.db.get(r.requestId))fail('任务编号已存在但缺少项目凭据。');
      if(d.refs.length){
        const root=await realpath(queue.studio.root);await safeDir(root,'inputs');
        for(const ref of d.refs){await verifyImage(ref.bytes,imageExtension(ref.source));await once(root,'inputs/'+ref.name,ref.bytes);}
      }
      await safeDir(dir,ledger);
      if((await make(await check())).confirmation!==d.confirmation)fail('输入已变化，未提交。');
      await canSubmitFlow(dir,projectId,shotId,queue);
      await once(dir,ledger+'/'+r.requestId+'.json',Buffer.from(JSON.stringify({...r,createdAt:new Date().toISOString()})));
      try{queue.submit('draw',argsOf(r));}catch{fail('提交结果不明；已保留原号，禁止重复发起。');}
      return reply(200,{record:await status(dir,r,queue,snapshot)});
    });
  }catch(e){const problem=safeError(e);return reply(problem.status,{error:problem.message});}
}
