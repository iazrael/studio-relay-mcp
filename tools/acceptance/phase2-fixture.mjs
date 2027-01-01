import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';

export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const fileSha = path => sha(readFileSync(path));
const ff = (...args) => execFileSync(process.env.FFMPEG || 'ffmpeg',
 ['-v','error','-nostdin',...args], {timeout:90_000,maxBuffer:8*1024*1024});

export function inputMedia(dir) {
  mkdirSync(dir,{recursive:true});
  const still=(name,rgb)=>{
    const png=new PNG({width:270,height:480});
    for(let i=0;i<png.data.length;i+=4) png.data.set([...rgb,255],i);
    const path=join(dir,name);writeFileSync(path,PNG.sync.write(png));return path;
  };
  const moving=(name,color,withTone)=>{
    const path=join(dir,name);
    ff('-f','lavfi','-i','color=c='+color+':s=270x480:r=30',
      ...(withTone?['-f','lavfi','-i','sine=frequency=440:sample_rate=48000']:[]),
      '-t','4','-c:v','libx264','-pix_fmt','yuv420p',...(withTone?['-c:a','aac']:[]),
      '-movflags','+faststart',path);
    return path;
  };
  return {red:still('first-red.png',[202,32,38]),blue:moving('second-blue.mp4','0x2448c8',true),
    green:still('third-green.png',[30,196,72]),generated:moving('generated-yellow.mp4','0xe1c322',false)};
}

export function filmMetrics(path, seconds, preset='standard'){
  const size=preset==='standard'?[1080,1920]:[720,1280],fps=preset==='standard'?30:24;
  const read=(...args)=>JSON.parse(execFileSync(process.env.FFPROBE||'ffprobe',
    ['-v','error',...args,'-of','json',path],{timeout:150_000,maxBuffer:16*1024*1024}));
  const general=read('-show_format','-show_streams');
  const v=general.streams.find(s=>s.codec_type==='video');
  const frames=read('-select_streams','v:0','-show_frames','-show_entries','frame=best_effort_timestamp_time').frames;
  const timestamps=frames.map(f=>Number(f.best_effort_timestamp_time));
  return {expected:{size,fps,seconds},size:[v.width,v.height],fps:v.avg_frame_rate,seconds:Number(v.duration),
    containerSeconds:Number(general.format.duration),frames:timestamps.length,last:timestamps.at(-1),
    continuous:timestamps.every((x,i)=>Math.abs(x-i/fps)<0.001),audio:general.streams.some(s=>s.codec_type==='audio')};
}

export function samples(path,indices,width=1080,height=1920){
  const select=indices.map(n=>'eq(n,'+n+')').join('+');
  const data=ff('-i',path,'-vf',
    "select='"+select+"',crop=48:48:"+Math.round(width/2-24)+':'+Math.round(height/3)+',scale=1:1',
    '-fps_mode','vfr','-pix_fmt','rgb24','-f','rawvideo','pipe:1');
  return Array.from({length:data.length/3},(_,i)=>Array.from(data.subarray(i*3,i*3+3)));
}
export function rms(path,start,duration){
 const pcm=ff('-ss',String(start),'-i',path,'-t',String(duration),'-map','0:a:0','-ar','16000','-ac','1','-f','s16le','pipe:1');
 let sum=0;for(let i=0;i<pcm.length;i+=2)sum+=(pcm.readInt16LE(i)/32768)**2;
 return {samples:pcm.length/2,energy:Math.sqrt(sum/(pcm.length/2))};
}
