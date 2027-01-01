// These are deterministic measurement signals, not music. We create only
// colored test images and very low-level sine PCM in an isolated directory.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { PNG } from 'pngjs';

export function mediaFixtures(dir){
 mkdirSync(dir,{recursive:true});
 const image=(name,color)=>{const png=new PNG({width:270,height:480});
   for(let i=0;i<png.data.length;i+=4)png.data.set([...color,255],i);
   const p=join(dir,name);writeFileSync(p,PNG.sync.write(png));return p;};
 const wave=(name,time,freq,first)=>{
  const rate=48000,n=rate*time,buf=Buffer.alloc(44+n*2);
  buf.write('RIFF',0);buf.writeUInt32LE(buf.length-8,4);buf.write('WAVEfmt ',8);buf.writeUInt32LE(16,16);
  buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);buf.writeUInt32LE(rate,24);buf.writeUInt32LE(rate*2,28);
  buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(n*2,40);
  for(let i=0;i<n;i++){
    const t=i/rate,v=first&&t<.5?first:freq;
    buf.writeInt16LE(Math.round(3276*Math.sin(t*v*2*Math.PI)),44+i*2);
  }
  const p=join(dir,name);writeFileSync(p,buf);return p;
 };
 return {
   red:image('red.png',[178,35,35]),blue:image('blue.png',[31,69,181]),green:image('green.png',[27,164,65]),
   voice:wave('voice-measure.wav',4,440,110),bgm:wave('bed-measure.wav',10,660),
   sfx1:wave('effect-measure-a.wav',2,880),sfx2:wave('effect-measure-b.wav',2,1320),
   narration:wave('mock-tts-result.wav',2,330),
 };
}

const ff=(...args)=>execFileSync(process.env.FFMPEG||'ffmpeg',['-v','error','-nostdin',...args],
 {timeout:90_000,maxBuffer:16*1024*1024});
export function tones(file,start,seconds=.25,freqs=[110,330,440,660,880,1320]){
 const buf=ff('-ss',String(start),'-i',file,'-t',String(seconds),'-map','0:a:0','-ac','1','-ar','48000','-f','s16le','pipe:1');
 const n=buf.length/2,result={};
 // Measure known frequency magnitudes to separate individually overlapping tracks.
 // Apply a Hann window to suppress leakage between the six test frequencies.
 for(const freq of freqs){
  let x=0,y=0,wtotal=0;
  for(let i=0;i<n;i++){
    const val=buf.readInt16LE(i*2)/32768,w=.5-.5*Math.cos(2*Math.PI*i/Math.max(1,n-1)),phase=2*Math.PI*freq*i/48000;
    x+=val*w*Math.cos(phase);y+=val*w*Math.sin(phase);wtotal+=w;
  }
  result[freq]=2*Math.hypot(x,y)/wtotal;
 }
 return result;
}
export function subtitleBands(file,frame){
 const raw=ff('-i',file,'-vf',"select='eq(n,"+frame+")',scale=270:480",'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1');
 const hits=[0,0,0];
 for(let i=0;i<raw.length;i+=3){
  const r=raw[i],g=raw[i+1],b=raw[i+2],y=Math.floor(i/3/270);
  if(r>215&&g>215&&b>215)hits[Math.min(2,Math.floor(y/160))]++;
 }
 return hits;
}
