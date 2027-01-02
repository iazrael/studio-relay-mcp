// Opt-in synthetic media benchmark, not a provider test. All files under temp.
// node packages/workbench/test/benchmarks/timeline-preview.mjs
import {mkdtemp,mkdir,writeFile,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {createWorkbench} from '../../backend/workbench.mjs';
import {offlineMcp} from '../mcp-fixture.mjs';

const root=await mkdtemp(join(tmpdir(),'wb-preview-benchmark-'));
const ff=process.env.FFMPEG||'ffmpeg',episode='第01期-benchmark',ws=join(root,'alpha'),base=join(ws,episode,'制作'),assets=join(base,'assets');
let app,timer;
try{
 await mkdir(assets,{recursive:true});
 await writeFile(join(ws,'AGENTS.md'),'benchmark');await writeFile(join(ws,'workspace.json'),JSON.stringify({id:'alpha',name:'benchmark',schemaVersion:1}));
 const shots=[];let sourceBytes=0;const dimensions={};
 const startGenerate=performance.now();
 for(let i=0;i<30;i++){
  // 24 distinct moving HD clips, 6 distinct 4K clips. Different hue, test
  // patterns and scrolling time origins give differing encoded content.
  const size=i%5===0?'2160x3840':'1080x1920', seconds=i%2?2:1;
  const fn=`clip-${i}.mp4`,file=join(assets,fn),dynamic=i%3===0?'testsrc':'testsrc2';
  execFileSync(ff,['-v','error','-f','lavfi','-i',`${dynamic}=s=${size}:r=24:d=${seconds+.2}`,
    '-vf',`hue=h=${i*13}:s=1`,'-c:v','libx264','-preset','ultrafast','-threads','2','-pix_fmt','yuv420p',file],{stdio:['ignore','ignore','pipe']});
  sourceBytes+=(await stat(file)).size;
  const measured=execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','csv=p=0:s=x',file],{encoding:'utf8'}).trim();
  assert.equal(measured,size);dimensions[size]=(dimensions[size]??0)+1;
  const start=shots.at(-1)?.end??0;shots.push({id:'s'+i,start,end:start+seconds,source:'assets/'+fn});
 }
 execFileSync(ff,['-v','error','-f','lavfi','-i','sine=frequency=440:duration=45','-ac','1',join(assets,'voice.wav')]);
 execFileSync(ff,['-v','error','-f','lavfi','-i','sine=frequency=880:duration=45','-ac','1',join(assets,'bgm.wav')]);
 await writeFile(join(base,'project.json'),JSON.stringify({shots,voiceover:'assets/voice.wav',bgm:'assets/bgm.wav'}));
 console.log(JSON.stringify({sourceGenerateMs:Math.round(performance.now()-startGenerate),clips:shots.length,sourceBytes,dimensions,duration:shots.at(-1).end}));
 app=createWorkbench({workspacesRoot:root,port:0,mcp:offlineMcp});await app.start();
 const origin='http://127.0.0.1:'+app.server.address().port,path='/api/projects/'+encodeURIComponent(episode),pb='b'.repeat(32),q='?workspace=alpha&pb='+pb;
 const headers={origin,'content-type':'application/json'};
 const snapshot=await(await fetch(origin+path+'/storyboard-draft?workspace=alpha')).json();
 const input={mode:'original',baseRevision:0,sources:snapshot.sources,mute:{voice:false,bgm:false,sfx:false,video:true}};
 const start=()=>fetch(origin+path+'/timeline-preview'+q,{method:'POST',headers,body:JSON.stringify(input)});
 let maxRssKiB=null,maxChildren=null;
 // Optional POSIX process-tree RSS snapshot; values include Node + its own
 // Python/FFmpeg descendants and ps sampling subprocess, never other apps.
 if(process.platform!=='win32')timer=setInterval(()=>{
  try{
   const rows=execFileSync('ps',['-ax','-o','pid=,ppid=,rss='],{encoding:'utf8'}).trim().split('\n').map(s=>s.trim().split(/\s+/).map(Number));
   const ids=new Set([process.pid]);let changed=true;
   while(changed){changed=false;for(const [pid,ppid] of rows)if(ids.has(ppid)&&!ids.has(pid)){ids.add(pid);changed=true;}}
   maxRssKiB=Math.max(maxRssKiB??0,rows.filter(([pid])=>ids.has(pid)).reduce((n,row)=>n+row[2],0));
   maxChildren=Math.max(maxChildren??0,ids.size-1);
  }catch{}
 },125);
 const time=performance.now(),r=await start();let job=await r.json(),postMs=performance.now()-time;
 assert.ok([200,202].includes(r.status),JSON.stringify(job));
 do{
  if(job.status==='ready')break;
  assert.ok(['queued','running'].includes(job.status),JSON.stringify(job));await sleep(100);
  const reply=await fetch(origin+path+'/timeline-preview/'+job.id+q);assert.equal(reply.status,200);job=await reply.json();
 }while(performance.now()-time<135_000);
 const coldMs=performance.now()-time;clearInterval(timer);assert.equal(job.status,'ready',JSON.stringify(job));
 const againTime=performance.now(),againR=await start(),again=await againR.json(),cacheMs=performance.now()-againTime;
 assert.equal(againR.status,200);assert.equal(again.id,job.id);assert.equal(again.status,'ready');
 const data=Buffer.from(await (await fetch(origin+job.mediaUrl)).arrayBuffer()),file=join(root,'bench.mp4');
 await writeFile(file,data);
 const streams=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,width,height,duration,nb_frames','-of','json',file])).streams;
 console.log(JSON.stringify({coldMs:Math.round(coldMs),postMs:Math.round(postMs),cacheMs:Math.round(cacheMs),outputBytes:data.length,
   maxRssKiB,maxChildren,streams,warnings:job.warnings}));
 assert.deepEqual(streams.map(s=>s.codec_name),['h264','aac']);assert.equal(Number(streams[0].nb_frames),45*24);
 assert.ok(streams.every(s=>Math.abs(Number(s.duration)-45)<.1));
}finally{clearInterval(timer);await app?.close();await rm(root,{recursive:true,force:true});}
