// Render compact machine-readable statistics from the raw benchmark output.
import {readFileSync} from 'node:fs';
const d=JSON.parse(readFileSync(process.argv[2],'utf8'));
const round=n=>typeof n==='number'?Math.round(n*10)/10:null;
const quantile=(values,p=.5)=>{
 const a=values.filter(Number.isFinite).sort((a,b)=>a-b);
 return a.length?round(a[Math.ceil(p*a.length)-1]):null;
};
const s=(values)=>({p50:quantile(values),p95:quantile(values,.95),max:quantile(values,1)});
const rows=d.runs.map(r=>{
 if(r.error)return {trial:r.trial,error:r.error};
 const frames=r.frames.filter(f=>f.delta!==null&&f.delta>=0&&f.delta<.5);
 const vp=r.frames.filter(f=>f.pulse);
 const pairs=vp.flatMap(v=>{
  const a=r.audio.find(a=>Math.abs(a.media-v.media)<.35);
  return a?[{marker:Math.round(v.media),dt:a.t-v.t}]:[];
 });
 let waitingAt=null,rebuffers=0,rebufferMs=0,seenPlaying=false,inSeek=false;
 for(const e of r.events){
  if(e.name==='seeking'){inSeek=true;waitingAt=null;}
  if(e.name==='waiting'&&seenPlaying&&!inSeek&&waitingAt===null)waitingAt=e.t;
  if(e.name==='playing'){
   if(waitingAt!==null){rebuffers++;rebufferMs+=e.t-waitingAt;waitingAt=null;}
   seenPlaying=true;inSeek=false;
  }
 }
 const requests=d.serverEvents.filter(e=>e.trial===r.trial);
 const cutMs=[1,2].map(i=>{
  if(!d.parameters)return null;
  const t=i*d.parameters.shotSeconds;
  const f=frames.find(f=>f.media>=t&&f.media<t+.12&&f.media-f.delta<t);return f?.gap??null;
 });
 return {trial:r.trial,start:round(r.first),seek:round(r.seeks[0]?.ms),cutMs:cutMs.map(round),gaps:s(frames.map(f=>f.gap)),dropped:r.quality?.dropped??null,total:r.quality?.total??null,rebuffers,rebufferMs:round(rebufferMs),visualMarkers:vp.length,audioMarkers:r.audio.length,matched:pairs.length,pulseDelta:s(pairs.map(p=>Math.abs(p.dt))),requests:requests.length,incompleteRequests:requests.filter(e=>!e.complete).length,ended:r.end,duration:r.duration,errors:r.events.filter(e=>e.name.toLowerCase().includes('error'))};
});
console.log(JSON.stringify({env:d.env,parameters:d.parameters,times:d.times,mp4Bytes:d.files['preview.mp4'],hlsBytes:Object.entries(d.files).filter(([p])=>p==='preview.m3u8'||p==='init.mp4'||p.startsWith('part')).reduce((s,[,v])=>s+v,0),rows},null,2));
