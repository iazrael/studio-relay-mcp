import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, writeFileSync, realpathSync, renameSync } from 'node:fs';
import { resolve, join, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { runBatchJob } from './flow-job.mjs';
import { artifactFingerprint } from '../src/artifact.mjs';
import { flowInput } from '../contracts.mjs';
import { root } from '../src/config.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
const read=path=>JSON.parse(readFileSync(path,'utf8'));
function local(dir,name) {
  const path=realpathSync(resolve(dir,name));
  if(!path.startsWith(dir+sep)) throw new Error('素材超出工程目录。');
  return path;
}
function storeOnce(path,data) {
  if(!existsSync(path)) writeFileSync(path,data,{flag:'wx'});
  if(hash(readFileSync(path))!==hash(data)) throw new Error('素材冲突，保留原文件：'+path);
}
const IMAGE_EXTS=['png','jpg','jpeg','webp'];
function checkImage(path) {
  const ext=path.split('.').pop().toLowerCase();
  if(!IMAGE_EXTS.includes(ext)) throw new Error('静帧图片格式无效。');
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',path]));
  if(!probe.streams.some(s=>s.codec_type==='video' && Number(s.width)>0 && Number(s.height)>0)) throw new Error('未检测到有效图片。');
}
function checkVideo(path) {
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',path]));
  if(!probe.streams.some(s=>s.codec_type==='video' && Number(s.duration)>0)) throw new Error('未检测到有效视频。');
  execFileSync('ffmpeg',['-v','error','-xerror','-i',path,'-f','null','-']);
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

export async function batch(project,call,inputs=join(root,'inputs'),batchSize=Infinity,cooldownMs=undefined) {
  const dir=dirname(realpathSync(project)), shots=read(project).shots;
  if(!Array.isArray(shots) || !shots.length) throw new Error('缺少 shots。');
  const jobs=join(dir,'jobs');
  mkdirSync(jobs,{recursive:true});
  mkdirSync(inputs,{recursive:true});
  mkdirSync(join(dir,'assets'),{recursive:true});
  for(const path of [jobs,join(dir,'assets')]) {
    if(realpathSync(path)!==path) throw new Error('工程输出目录不能是软链接。');
  }
  const requests=new Map();
  let submitted=0;
  const stageFrame=(relPath,jpeg,label)=>{
    const frame=local(dir,relPath);
    const ext=frame.split('.').pop().toLowerCase();
    if(!IMAGE_EXTS.includes(ext)) throw new Error(label+'格式无效。');
    let data=readFileSync(frame);
    if(jpeg) {
      const fmt=execFileSync('ffprobe',['-v','error','-show_entries','stream=pix_fmt','-of','csv=p=0',frame],{encoding:'utf8'}).trim();
      if(!/^(rgb24|bgr24|gray|yuvj?\d+p)$/.test(fmt)) throw new Error('可能包含透明度，请关闭 jpeg。');
      data=execFileSync('ffmpeg',['-v','error','-i',frame,'-frames:v','1','-q:v','2','-f','mjpeg','-'],{maxBuffer:20*1024*1024});
    }
    const name=hash(data)+'.'+(jpeg?'jpg':ext);
    storeOnce(join(inputs,name),data);
    return name;
  };
  for(const shot of shots) {
    if(!shot.flow) {
      checkMedia(local(dir,shot.source));
      if(shot.end_source) checkImage(local(dir,shot.end_source));
      continue;
    }
    const args=flowInput.parse({
      track_result:true,...shot.flow,
      start_frame:shot.flow.start_frame?.split('/').pop(),
      end_frame:shot.flow.end_frame?.split('/').pop(),
    });
    const id=args.request_id;
    if(typeof id!=='string' || !/^[a-zA-Z0-9][\w-]{0,79}$/.test(id) || requests.has(id)
      || shot.source!=='assets/'+id+'.mp4') throw new Error('请使用唯一请求号并指定 assets/<request_id>.mp4。');
    if(args.start_frame) args.start_frame=stageFrame(shot.flow.start_frame,shot.jpeg,'首帧');
    if(args.end_frame) args.end_frame=stageFrame(shot.flow.end_frame,shot.jpeg,'尾帧');
    const record=join(jobs,id+'.json'), output=join(dir,shot.source);
    const prev=existsSync(record)?read(record):null;
    if(prev && JSON.stringify(prev.args)!==JSON.stringify(args)) throw new Error(id+' 参数有变化，请为新版本指定新编号。');
    if(existsSync(output)) {
      if(!prev?.sha256 || hash(readFileSync(output))!==prev.sha256) throw new Error('已有文件未通过校验：'+id);
      checkVideo(output);
    }
    requests.set(id,{args,record,output,prev});
  }
  // Resolve earlier interrupted work before submitting even a reordered shot.
  const ordered=[...requests].sort((a,b)=>Number(!!b[1].prev)-Number(!!a[1].prev));
  for(const [request_id,{args,record,output,prev}] of ordered) {
    if(prev?.sha256 && existsSync(output)) continue;
    if(submitted>=batchSize) {
      console.log('本批已提交 '+submitted+' 段，已暂停。审核后用相同命令继续，下一单 '+request_id);
      return {paused:true,next:request_id};
    }
    const job=await runBatchJob(args,prev,async(name,input)=>{
      if(name==='flow_video') {
        submitted++;
        if(!prev) writeFileSync(record,JSON.stringify({args}),{flag:'wx'});
      }
      return call(name,input);
    },{beforeSubmit:async()=>{
      if(submitted) {
        // Serial generation already spaces submits by the clip length and the driver keeps a 20 s minimum.
        const delay=cooldownMs ?? 0;
        if(delay>0) await sleep(delay);
      }
    },checkOutput:async(result,receipt)=>{
      const actual=await artifactFingerprint(result?.path,{mp4:true});
      const expected=result?.sha256 ?? receipt.sha256;
      return Boolean(actual && (!expected || actual.sha256===expected));
    }});
    checkVideo(job.result.path);
    const data=readFileSync(job.result.path), sha256=hash(data);
    if((job.result.sha256!==undefined && job.result.sha256!==sha256) || (prev?.sha256 && prev.sha256!==sha256)) throw new Error('原结果指纹改变。');
    const tmp=record+'.'+process.pid;
    writeFileSync(tmp,JSON.stringify({args,sha256,clip_id:job.result.clip_id},null,2),{flag:'wx'});
    renameSync(tmp,record);
    mkdirSync(dirname(output),{recursive:true});
    storeOnce(output,data);
    console.log(request_id,'complete',output);
  }
}

export async function main() {
  const {positionals:[project],batchSize,cooldownMs,continuous}=batchOptions(1);
  if(continuous) throw new Error('--continuous 仅适用于 production.mjs 的 run 和 resume。');
  const client=new Client({name:'video-director',version:'1.0.0'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
  try {
    await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('../src/server.mjs',import.meta.url))],
      env:{STUDIO_HOME:root,STUDIO_CONFIG:resolve(process.env.STUDIO_CONFIG||'studio.json')}}));
    const result=await batch(project,async(name,args)=>{
      const r=await client.callTool({name,arguments:args});
      if(r.isError || !r.structuredContent) throw new Error(r.structuredContent?.error??'MCP 调用失败，请检查原任务。');
      return r.structuredContent;
    },undefined,batchSize,cooldownMs);
    if(result?.paused) process.exitCode=3;
  } finally { await client.close(); }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main();
