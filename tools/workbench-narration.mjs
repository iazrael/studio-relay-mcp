// Project-level narration: durable intent before submission, explicit collection, never automatic adoption.
import {dirname,join} from 'node:path';
import {mkdtemp,readdir,realpath,writeFile,rm,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {expectedModel,resolveJobPlan} from '../src/config.mjs';
import {encodeId} from './workbench-asset-index.mjs';
import {audioFormat} from '../src/audio.mjs';
import {studioInputs} from '../src/server.mjs';
import {runExclusive,verifyLockOwnership} from './workbench-draft.mjs';
import {once,safeBytes,safeDir,sha} from './workbench-generation-ledger.mjs';

const exec=promisify(execFile), ledger='.workbench-narrations';
const pattern=/^wb-tts-([a-f0-9]{64})$/, filename=/^(wb-tts-[a-f0-9]{64})\.(wav|mp3)$/;
const fingerprint=s=>sha(JSON.stringify(s));
const response=(status,body)=>({status,body});
class Problem extends Error {constructor(message,status=409){super(message);this.status=status;}}
const fail=(message,status)=>{throw new Problem(message,status);};
const error=e=>e instanceof Problem?e:new Problem('旁白文件或任务凭据未通过校验。请核对原任务，勿重复生成。');
const live=q=>q&&!q.closing&&!q.browserClosing;
const decode=b=>{try{return JSON.parse(b);}catch{return null;}};
function writable(s){
  if(!s?.draft||!Number.isSafeInteger(s.version)||s.version<=0||!s.writable?.enabled||s.conflict)
    fail('请先保存无冲突的可写草稿。');
}
function intent(rootReal,projectId,snapshot,queue){
  writable(snapshot);
  const text=snapshot.draft.timeline?.authored?.narrationText;
  if(typeof text!=='string'||!text.trim()||text.length>16000)fail('请先填写并保存旁白文稿。');
  if(!live(queue))fail('本地 AI Studio 执行服务未连接。请连接已校准的 MCP 实例，或导入本机录音。',503);
  if(queue.paused?.has('AI Studio'))fail('AI Studio 已暂停，请在任务中心核对。');
  let model,plan;
  try{
    model=expectedModel(queue.config.tts,'tts').id;
    studioInputs.tts.parse({request_id:'validation',text,model});
    plan=resolveJobPlan(queue.config,'tts',{prompt:text,model});
  }catch{fail('本机语音生成尚未完成校准，请校准 AI Studio 配音或导入录音。');}
  // Bind execution choices, not the mutable DB path, browser session or credentials.
  const input={projectId,revision:snapshot.version,sources:snapshot.sources,text,model,plan};
  const digest=fingerprint([rootReal,input]);
  return {input,digest,requestId:'wb-tts-'+digest};
}
const argsFor=r=>({request_id:r.requestId,prompt:r.input.text,model:r.input.model});
function valid(r,dir,projectId,id){
  return pattern.test(id)&&r?.format===1&&r.requestId===id&&r.input?.projectId===projectId
    &&Number.isSafeInteger(r.input.revision)&&r.input.revision>0&&typeof r.input.text==='string'
    &&r.input.plan?.modelId===r.input.model&&id==='wb-tts-'+fingerprint([dirname(dirname(dir)),r.input]);
}
async function records(dir,projectId){
  const path=join(dir,ledger);
  if(await realpath(path).catch(()=>null)!==path)return [];
  const out=[];
  for(const name of await readdir(path)){
    const id=name.slice(0,-5);
    if(!name.endsWith('.json')||!pattern.test(id))continue;
    const r=decode(await safeBytes(dir,ledger+'/'+name,256*1024));
    if(!valid(r,dir,projectId,id))fail('旁白意图记录已损坏，请先人工核对。');
    out.push(r);
  }
  return out.sort((a,b)=>b.input.revision-a.input.revision);
}
function rowFor(queue,r){
  const row=queue?.db?.get(r.requestId);
  if(!row)return null;
  if(row.id!==r.requestId||row.kind!=='tts'||row.args!==JSON.stringify(argsFor(r))||
     (row.plan&&fingerprint(decode(row.plan))!==fingerprint(r.input.plan)))fail('任务与原旁白输入不符。');
  return row;
}
async function readPin(dir,r){
  const pin=decode(await safeBytes(dir,ledger+'/'+r.requestId+'.receipt',4096));
  if(!pin||pin.requestId!==r.requestId||!['wav','mp3'].includes(pin.format)||!Number.isSafeInteger(pin.bytes)||pin.bytes<=0||
     !(Number.isFinite(pin.duration)&&pin.duration>0)||!(/^[a-f0-9]{64}$/.test(pin.sha256)))return null;
  return pin;
}
// The caller resolves the actual file within its project and compares the bytes to this original pin.
export async function narrationPin(dir,projectId,name){
  const m=filename.exec(name);
  if(!m)return null;
  const id=m[1],r=decode(await safeBytes(dir,ledger+'/'+id+'.json',256*1024));
  if(!valid(r,dir,projectId,id))return null;
  const p=await readPin(dir,r);
  return p?.format===m[2]?{sha256:p.sha256,bytes:p.bytes,duration:p.duration}:null;
}
function assetOf(projectId,p){
  const name=p.requestId+'.'+p.format,path='制作/assets/'+name;
  const id=encodeId(projectId+'/'+path);
  return {id,url:'/media/'+id,name,kind:'audio',path,sha256:p.sha256,bytes:p.bytes,duration:p.duration};
}
// History refreshes should not hash every long audio file on every poll. Keep only
// a bounded cache of already verified local snapshots, invalidated by inode/ctime.
// Render/draft adoption separately validate full source bytes against the original pin.
const verified=new Map();
async function matchesPin(dir,r,pin){
  const rel='assets/'+r.requestId+'.'+pin.format, path=join(dir,rel);
  if(await realpath(path).catch(()=>null)!==path)return false;
  const signature=async()=>{
    const s=await lstat(path,{bigint:true}).catch(()=>null);
    return s?.isFile()&&s.size===BigInt(pin.bytes)?[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs,pin.sha256].join(':'):null;
  };
  const before=await signature();if(!before)return false;
  if(verified.get(path)===before)return true;
  const bytes=await safeBytes(dir,rel);
  if(bytes?.length!==pin.bytes||sha(bytes)!==pin.sha256||await signature()!==before)return false;
  verified.set(path,before);
  if(verified.size>128)verified.delete(verified.keys().next().value);
  return true;
}
const abandoned=async(dir,id)=>(await safeBytes(dir,ledger+'/'+id+'.abandoned',128))?.toString()===id;
async function status(dir,r,queue){
  let state='unverified',collect=false,canAbandon=false,asset=null;
  const pin=await readPin(dir,r);
  if(pin&&await matchesPin(dir,r,pin))asset=assetOf(r.input.projectId,pin);
  try{
    const row=rowFor(queue,r);
    if(row){state=row.state;collect=!asset&&state==='complete';}
    else if(await abandoned(dir,r.requestId))state='abandoned';
    else canAbandon=Boolean(!asset&&live(queue));
  }catch{state='mismatch';}
  return {requestId:r.requestId,revision:r.input.revision,state,collect,canAbandon,asset};
}
async function verifyAudio(bytes,format){
  if(audioFormat(bytes)!==format)fail('真实音频格式与任务不符。');
  // Probe only the verified snapshot; force the local single-file demuxer, never a playlist or URL.
  const temp=await mkdtemp(join(tmpdir(),'relay-narration-'));
  try{
    const file=join(temp,'source.'+format);await writeFile(file,bytes,{flag:'wx',mode:0o600});
    const input=['-v','error','-protocol_whitelist','file','-f',format];
    const limits={timeout:60_000,maxBuffer:64*1024};
    const {stdout}=await exec('ffprobe',[...input,'-show_entries','stream=codec_type:format=duration','-of','json',file],limits);
    const data=JSON.parse(stdout),duration=Number(data.format?.duration);
    if(data.streams?.length!==1||data.streams[0].codec_type!=='audio'||!Number.isFinite(duration)||duration<=0)fail('未找到可用的单一音轨与时长。');
    await exec('ffmpeg',['-nostdin','-xerror',...input,'-i',file,'-map','0:a:0','-f','null','-'],limits);
    return duration;
  }finally{await rm(temp,{recursive:true,force:true});}
}
async function collect(dir,r,queue,recheck){
  const row=rowFor(queue,r);
  if(row?.state!=='complete')fail('原旁白任务未完成，请先在任务中心核对。');
  const result=decode(row.result);
  if(!result||!['wav','mp3'].includes(result.format)||!Number.isSafeInteger(result.bytes)||!(/^[a-f0-9]{64}$/.test(result.sha256))||
    !(/^[a-f0-9]{64}$/.test(result.browserResult?.audioKey)))fail('原任务缺少已确认的音频或下载时的文件指纹，不收录。');
  const name=r.requestId+'.'+result.format,root=await realpath(queue.studio.root),outputs=join(root,'outputs');
  if(await realpath(outputs)!==outputs||result.path!==join(outputs,name))fail('原任务的音频不在可信输出目录。');
  const bytes=await safeBytes(outputs,name);
  if(!bytes?.length||bytes.length!==result.bytes||sha(bytes)!==result.sha256)fail('原音频与下载时的指纹不符，请人工核对。');
  const duration=await verifyAudio(bytes,result.format);
  const pin={requestId:r.requestId,format:result.format,sha256:result.sha256,bytes:bytes.length,duration};
  const asset=assetOf(r.input.projectId,pin);
  if(asset.id.length>512)fail('当前项目名过长，无法生成可用素材编号。');
  await recheck();await safeDir(dir,'assets');
  await once(dir,ledger+'/'+r.requestId+'.receipt',Buffer.from(JSON.stringify(pin)));
  await once(dir,'assets/'+name,bytes);
  return asset;
}
export async function handleNarrations({rootReal,projectId,method,body,queue,draftStore,readDraft}){
  const dir=join(rootReal,projectId,'制作');
  if(await realpath(dir).catch(()=>null)!==dir)return response(404,{error:'项目制作目录不可用。'});
  try{
    if(method==='GET'){
      const snapshot=(await readDraft()).body,all=await records(dir,projectId);
      let preview=null,reason=null;
      try{
        const d=intent(rootReal,projectId,snapshot,queue);
        if(all.some(r=>r.requestId===d.requestId))reason='已有原任务，请刷新状态，无需重新提交。';
        else preview={requestId:d.requestId,digest:d.digest,revision:d.input.revision,text:d.input.text,model:d.input.model};
      }catch(e){reason=error(e).message;}
      const statuses=[];for(const r of all)statuses.push(await status(dir,r,queue));
      return response(200,{preview,reason,records:statuses});
    }
    if(method!=='POST'||body?.confirmed!==true||!['submit','collect','abandon'].includes(body.action))fail('请明确确认操作。',400);
    if(!draftStore.writeEnabled)fail('工作台未启用写入。',403);
    if(!live(queue))fail('本地 AI Studio 执行服务未连接。',503);
    return await runExclusive(draftStore,projectId,async()=>{
      const check=async()=>{
        if(!await verifyLockOwnership(draftStore,rootReal,projectId))fail('另一实例持有草稿写锁。',403);
        const snapshot=(await readDraft()).body;writable(snapshot);return snapshot;
      };
      const snapshot=await check(),all=await records(dir,projectId);
      if(body.action==='abandon'){
        const r=all.find(v=>v.requestId===body.requestId);
        if(!r||rowFor(queue,r)||await readPin(dir,r))fail('仅可核对并放弃无原任务记录的旁白登记。');
        // Explicit acknowledgment only. Never delete the original request, retry it,
        // claim a refund or cancel a potentially already submitted upstream operation.
        await check();
        await once(dir,ledger+'/'+r.requestId+'.abandoned',Buffer.from(r.requestId));
        return response(200,{record:await status(dir,r,queue)});
      }
      if(body.action==='collect'){
        const r=all.find(v=>v.requestId===body.requestId);
        if(!r)fail('这条旁白不是当前工程登记的任务。');
        const prior=await status(dir,r,queue);
        if(prior.asset)return response(200,{asset:prior.asset,requestId:r.requestId});
        const asset=await collect(dir,r,queue,async()=>{
          if((await check()).version!==snapshot.version)fail('收录期间草稿已改变，请重新确认。');
        });
        return response(200,{asset,requestId:r.requestId});
      }
      const d=intent(rootReal,projectId,snapshot,queue);
      if(body.digest!==d.digest)fail('文稿、版本或语音配置已变，请重新核对。');
      const previous=all.find(r=>r.requestId===d.requestId);
      if(previous)return response(200,{record:await status(dir,previous,queue)});
      for(const r of all){
        const row=rowFor(queue,r);
        if(!row&&await abandoned(dir,r.requestId))continue;
        if(!['complete','blocked'].includes(row?.state))fail('先核对未完成的原旁白；如任务中心查无原号，可手动放弃其登记。');
      }
      if(queue.db.get(d.requestId))fail('已有任务编号但缺少当前项目凭据。');
      await safeDir(dir,ledger);
      if(d.digest!==intent(rootReal,projectId,await check(),queue).digest)fail('输入发生变化，请重新确认。');
      const r={format:1,requestId:d.requestId,input:d.input};
      await once(dir,ledger+'/'+r.requestId+'.json',Buffer.from(JSON.stringify(r)));
      try{queue.submit('tts',argsFor(r));}catch{fail('提交结果不明。原编号已保留，请核对，勿重新发起。');}
      return response(200,{record:await status(dir,r,queue)});
    });
  }catch(e){const problem=error(e);return response(problem.status,{error:problem.message});}
}
