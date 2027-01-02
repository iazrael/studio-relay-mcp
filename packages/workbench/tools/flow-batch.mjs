import { parseArgs,isDeepStrictEqual } from 'node:util';
import { createMcpClient } from '../backend/mcp-client.mjs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, unlinkSync, mkdirSync, writeFileSync, realpathSync, renameSync } from 'node:fs';
import { resolve, join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { runBatchJob } from './flow-job.mjs';
import {digest as hash,productionWire,stageRemote,readRemote,verifyBytes,projectAsset,storeAsset} from './production-wire.mjs';


const read=path=>JSON.parse(readFileSync(path,'utf8'));
function local(dir,name) {
  const path=realpathSync(resolve(dir,name));
  if(!path.startsWith(dir+sep)) throw new Error('素材超出工程目录。');
  return path;
}
const IMAGE_EXTS=['png','jpg','jpeg','webp'];
function checkImage(path) {
  const ext=path.split('.').pop().toLowerCase();
  if(!IMAGE_EXTS.includes(ext)) throw new Error('静帧图片格式无效。');
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-show_streams','-of','json',path]));
  if(!probe.streams.some(s=>s.codec_type==='video' && Number(s.width)>0 && Number(s.height)>0)) throw new Error('未检测到有效图片。');
}
function checkVideo(path) {
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-show_streams','-of','json',path]));
  if(!probe.streams.some(s=>s.codec_type==='video' && Number(s.duration)>0)) throw new Error('未检测到有效视频。');
  execFileSync('ffmpeg',['-v','error','-xerror','-protocol_whitelist','file,pipe','-i',path,'-f','null','-']);
}
function checkMedia(path) {
  const ext=path.split('.').pop().toLowerCase();
  if(IMAGE_EXTS.includes(ext)) return checkImage(path);
  return checkVideo(path);
}

export function batchOptions(count) {
  const {values,positionals}=parseArgs({options:{'batch-size':{type:'string'},'cooldown-ms':{type:'string'},continuous:{type:'boolean'}},allowPositionals:true});
  const size=values['batch-size'], cooldown=values['cooldown-ms'];
  if(positionals.length!==count || (size!==undefined && (!/^[1-9]\d*$/.test(size) || !Number.isSafeInteger(Number(size)))))
    throw new Error('请检查命令参数，--batch-size 需为正整数。');
  if(cooldown!==undefined && (!/^\d+$/.test(cooldown) || !Number.isSafeInteger(Number(cooldown)) || Number(cooldown)>2147483647))
    throw new Error('请检查命令参数，--cooldown-ms 需为非负整数（上限 2147483647）。');
  return {positionals,batchSize:size===undefined?undefined:Number(size),cooldownMs:cooldown===undefined?undefined:Number(cooldown),continuous:values.continuous===true};
}

export async function batch(project,call,{stage,readBytes}={},batchSize=Infinity,cooldownMs=undefined) {
  const dir=dirname(realpathSync(project)), shots=read(project).shots;
  if(!Array.isArray(shots) || !shots.length) throw new Error('缺少 shots。');
  const jobs=join(dir,'jobs');
  mkdirSync(jobs,{recursive:true});

  mkdirSync(join(dir,'assets'),{recursive:true});
  for(const path of [jobs,join(dir,'assets')]) {
    if(realpathSync(path)!==path) throw new Error('工程输出目录不能是软链接。');
  }
  const requests=new Map();
  let submitted=0;
  const loadFrame=(relPath,jpeg,label)=>{
    const frame=local(dir,relPath);
    const ext=frame.split('.').pop().toLowerCase();
    if(!IMAGE_EXTS.includes(ext)) throw new Error(label+'格式无效。');
    if(statSync(frame).size>20*1024*1024) throw new Error(label+'超出 20 MiB 上限。');
    let data=readFileSync(frame);
    if(jpeg) {
      const fmt=execFileSync('ffprobe',['-v','error','-show_entries','stream=pix_fmt','-of','csv=p=0',frame],{encoding:'utf8'}).trim();
      if(!/^(rgb24|bgr24|gray|yuvj?\d+p)$/.test(fmt)) throw new Error('可能包含透明度，请关闭 jpeg。');
      data=execFileSync('ffmpeg',['-v','error','-i',frame,'-frames:v','1','-q:v','2','-f','mjpeg','-'],{maxBuffer:20*1024*1024});
    }
    const format=jpeg || ext==='jpeg'?'jpg':ext;
    const name=hash(data)+'.'+(jpeg?'jpg':ext);
    return {name,data,format};
  };
  for(const shot of shots) {
    if(!shot.flow) {
      checkMedia(local(dir,shot.source));
      if(shot.end_source) checkImage(local(dir,shot.end_source));
      continue;
    }
    const args={
      track_result:true,...shot.flow,
      start_frame:shot.flow.start_frame?.split('/').pop(),
      end_frame:shot.flow.end_frame?.split('/').pop(),
    };
    const id=args.request_id;
    if(typeof id!=='string' || !/^[a-zA-Z0-9][\w-]{0,79}$/.test(id) || requests.has(id)
      || shot.source!=='assets/'+id+'.mp4') throw new Error('请使用唯一请求号并指定 assets/<request_id>.mp4。');
    const frames=[];
    for(const [key,label] of [['start_frame','首帧'],['end_frame','尾帧']]) {
      if(!args[key]) continue;
      const load=()=>loadFrame(shot.flow[key],shot.jpeg,label);
      const {name}=load();args[key]=name;
      // Keep only the identity, not all frames of a full episode in memory.
      // Re-read and compare bytes immediately before upload.
      frames.push({name,load});
    }
    const record=join(jobs,id+'.json'), output=projectAsset(dir,id,'mp4');
    const prev=existsSync(record)?read(record):null;
    if(prev && !isDeepStrictEqual(prev.args,JSON.parse(JSON.stringify(args)))) throw new Error(id+' 参数有变化，请为新版本指定新编号。');
    if(existsSync(output)) {
      if(!prev?.sha256 || hash(readFileSync(output))!==prev.sha256) throw new Error('已有文件未通过校验：'+id);
      checkVideo(output);
    } else if(call.prepare && !prev) {
      await call.prepare('flow_video',args);
    }
    requests.set(id,{args,record,output,prev,frames});
  }
  // Resolve earlier interrupted work before submitting even a reordered shot.
  const ordered=[...requests].sort((a,b)=>Number(!!b[1].prev)-Number(!!a[1].prev));
  for(const [request_id,{args,record,output,prev,frames}] of ordered) {
    if(prev?.sha256 && existsSync(output)) continue;
    if(submitted>=batchSize) {
      console.log('本批已提交 '+submitted+' 段，已暂停。审核后用相同命令继续，下一单 '+request_id);
      return {paused:true,next:request_id};
    }
    let data;
    const fetchBytes=result=>(readBytes ?? ((id,r)=>readRemote(call,id,r)))(request_id,result);
    const job=await runBatchJob(args,prev,async(name,input)=>{
      if(name==='flow_video') {
        submitted++;
        if(!prev) writeFileSync(record,JSON.stringify({args}),{flag:'wx'});
      }
      return call(name,input);
    },{beforeSubmit:async()=>{
      for(const frame of frames) {
        const {name,data,format}=frame.load();
        if(name!==frame.name) throw new Error('待提交期间参考图已变动，请重新核对。');
        const staged=await (stage ?? ((bytes,fmt,n)=>stageRemote(call,bytes,fmt,n)))(data,format,name);
        if(staged!==name) throw new Error('MCP 参考图回执与工程不符。');
      }
      if(submitted) {
        // Serial generation already spaces submits by the clip length and the driver keeps a 20 s minimum.
        const delay=cooldownMs ?? 0;
        if(delay>0) await sleep(delay);
      }
    },checkOutput:async(result,receipt)=>{
      if(!result?.sha256 || !result?.bytes) return false;
      // Never convert an ambiguous wire error into a new download attempt.
      try { data=await fetchBytes(result); }
      catch(e) {
        // An explicit missing-file receipt authorizes one download of the known clip.
        // An auth, transport or integrity error does not.
        if(e.code==='ARTIFACT_MISSING') return false;
        throw e;
      }
      verifyBytes(data,result,receipt.sha256);
      return true;
    }});
    data??=await fetchBytes(job.result);
    const sha256=verifyBytes(data,job.result,prev?.sha256);
    const candidate=join(dirname(output),'.'+request_id+'.'+randomUUID()+'.mp4');
    writeFileSync(candidate,data,{flag:'wx',mode:0o600});
    try { checkVideo(candidate); } finally { unlinkSync(candidate); }
    const tmp=record+'.'+process.pid;
    writeFileSync(tmp,JSON.stringify({args,sha256,clip_id:job.result.clip_id},null,2),{flag:'wx'});
    renameSync(tmp,record);
    mkdirSync(dirname(output),{recursive:true});
    storeAsset(output,data);
    console.log(request_id,'complete',output);
  }
}

export async function main() {
  const {positionals:[project],batchSize,cooldownMs,continuous}=batchOptions(1);
  if(continuous) throw new Error('--continuous 仅适用于 production.mjs 的 run 和 resume。');
  const client=createMcpClient();
  try {
    const result=await batch(project,productionWire(client,dirname(resolve(project))),undefined,batchSize,cooldownMs);
    if(result?.paused) process.exitCode=3;
  } finally { await client.close(); }
}

const entry=process.argv[1];
if(import.meta.main ?? (entry && existsSync(entry) && realpathSync(entry)===fileURLToPath(import.meta.url))) await main();
