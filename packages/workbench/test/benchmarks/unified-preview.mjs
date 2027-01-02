// Standalone transport experiment, no real project/media or production changes.
// npm install --prefix "$DEPS" --ignore-scripts playwright-core@1.61.0 hls.js@1.7.5
import {mkdtemp, readFile, stat, writeFile, readdir} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {tmpdir,platform,arch,cpus} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';

const deps=resolve(process.env.DEPS??'/tmp/studio-preview-bench-deps');
const {chromium}=await import(pathToFileURL(join(deps,'node_modules/playwright-core/index.mjs')));
const ffmpeg=process.env.FFMPEG??'/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg';
const chrome=process.env.TEST_CHROMIUM??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dir=await mkdtemp(join(tmpdir(),'preview-benchmark-'));
const times={};
const shotSeconds=Number(process.env.SHOT_SECONDS??12), duration=shotSeconds*3;
assert(Number.isInteger(shotSeconds)&&shotSeconds>=6&&shotSeconds%2===0);
function run(name,args) {
  const start=performance.now();
  const res=spawnSync(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y',...args],{cwd:dir,encoding:'utf8'});
  assert.equal(res.status,0,res.stderr);
  times[name]=Math.round(performance.now()-start);
}
// 6s 24fps landscape source, 6s still, 6s 60fps portrait with different codec/profile.
run('sourceA',['-f','lavfi','-i',`testsrc2=s=1280x720:r=24:d=${shotSeconds}`,'-c:v','libx264','-threads','4','-pix_fmt','yuv420p','a.mp4']);
run('sourceStill',['-f','lavfi','-i','smptebars=s=720x1280','-frames:v','1','b.png']);
run('sourceC',['-f','lavfi','-i',`testsrc2=s=720x1280:r=60:d=${shotSeconds}`,'-c:v','libx265','-threads','4','-pix_fmt','yuv420p','c.mp4']);
// Full timeline test-tone track only (440Hz pulses 0.15s every 2s, starting at 1s).
run('sourceVoice',['-f','lavfi','-i',`aevalsrc=if(between(mod(t\\,2)\\,1\\,1.15)\\,0.4*sin(2*PI*440*t)\\,0):s=48000:d=${duration}`,'-c:a','pcm_s16le','voice.wav']);
const normalize='scale=360:640:force_original_aspect_ratio=decrease,pad=360:640:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p,setpts=PTS-STARTPTS';
const base=['-i','a.mp4','-loop','1','-framerate','30','-t',String(shotSeconds),'-i','b.png','-i','c.mp4','-i','voice.wav',
 '-filter_complex',`[0:v]${normalize}[a];[1:v]${normalize}[b];[2:v]${normalize}[c];[a][b][c]concat=n=3:v=1:a=0,drawbox=x=0:y=0:w=48:h=48:c=black:t=fill,drawbox=x=0:y=0:w=48:h=48:c=white:t=fill:enable='between(mod(t,2),1,1.15)'[v]`,
 '-map','[v]','-map','3:a','-t',String(duration),'-c:v','libx264','-preset','veryfast','-threads','4','-pix_fmt','yuv420p','-g','60','-keyint_min','60','-sc_threshold','0','-b:v','600k','-maxrate','700k','-bufsize','1200k','-c:a','aac','-b:a','96k','-ac','1'];
run('mp4Generate',[...base,'-movflags','+faststart','preview.mp4']);
// Same elementary streams, independent HLS packaging, not a lower-quality comparison.
run('hlsPackage',['-i','preview.mp4','-c','copy','-hls_time','2','-hls_playlist_type','vod','-hls_segment_type','fmp4','-hls_flags','independent_segments','-hls_segment_filename','part%03d.m4s','preview.m3u8']);
// A direct alternative measures the HLS end-to-end encoding path (separate run).
// EVENT playlist permits incremental publication; time a valid init+first media
// segment being listed before ENDLIST. This is availability, not proof of
// actual browser playback before the encode finishes.
{
 const start=performance.now();
 const child=spawn(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y',...base,'-hls_time','2','-hls_playlist_type','event','-hls_segment_type','fmp4','-hls_flags','independent_segments+temp_file','-hls_fmp4_init_filename','direct-init.mp4','-hls_segment_filename','direct%03d.m4s','direct.m3u8'],{cwd:dir,stdio:['ignore','ignore','pipe']});
 let error='';child.stderr.on('data',c=>error+=c.toString());
 const poll=setInterval(async()=>{
   if(times.hlsFirstPublished!==undefined)return;
   try{
    const manifest=await readFile(join(dir,'direct.m3u8'),'utf8');
    if(!manifest.includes('direct000.m4s'))return;
    if((await stat(join(dir,'direct-init.mp4'))).size>0&&(await stat(join(dir,'direct000.m4s'))).size>0)
      times.hlsFirstPublished??=Math.round(performance.now()-start);
   }catch{}
 },20);
 const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
 clearInterval(poll);assert.equal(code,0,error);times.hlsDirectGenerate=Math.round(performance.now()-start);
}

const hlsJs=await readFile(join(deps,'node_modules/hls.js/dist/hls.min.js'));
const serverEvents=[];
const pageHTML=`<!doctype html><html><head><meta name=viewport content="width=device-width,initial-scale=1"><script src="/hls.js"></script></head><body><video width=360 height=640 playsinline preload="none"></video><button id=play>Play</button><button id=seek>Seek ${shotSeconds*2-1}s</button><script>
const v=document.querySelector('video');
const mode=new URL(location.href).searchParams.get('mode');
const r=window.result={mode,capability:{mse:!!window.MediaSource,nativeHLS:v.canPlayType('application/vnd.apple.mpegurl'),rvfc:!!v.requestVideoFrameCallback},events:[],frames:[],audio:[],seeks:[],first:null};
const t=()=>performance.now();
let start,seekAt=null,seekTarget=null,lastFrame,ctx,analyser,buffer,active=false,lastPulse=false;
let hls;
const ev=name=>r.events.push({name,t:t(),media:v.currentTime,state:v.readyState});
for(const name of ['loadstart','loadedmetadata','loadeddata','canplay','playing','waiting','stalled','seeking','seeked','pause','error','ended'])v.addEventListener(name,()=>ev(name));
function setupAudio(){
 ctx=new AudioContext();const source=ctx.createMediaElementSource(v);analyser=ctx.createAnalyser();
 analyser.fftSize=512;buffer=new Float32Array(analyser.fftSize);
 const gain=ctx.createGain();gain.gain.value=0;source.connect(analyser);analyser.connect(gain);gain.connect(ctx.destination);ctx.resume();
}
const c=document.createElement('canvas');c.width=c.height=1;const cc=c.getContext('2d',{willReadFrequently:true});
let lastVisual=false;
function frame(now,meta){
 if(active){
  if(r.first===null)r.first=now-start;
  if(seekAt!==null&&!v.seeking&&Math.abs(meta.mediaTime-seekTarget)<.3){r.seeks.push({ms:now-seekAt,actual:meta.mediaTime});seekAt=null;}
  cc.drawImage(v,10,10,1,1,0,0,1,1);
  const pixel=cc.getImageData(0,0,1,1).data[0]>180;
  const frame={t:now,media:meta.mediaTime,gap:lastFrame===undefined?null:now-lastFrame,delta:lastFrame===undefined?null:meta.mediaTime-r.frames.at(-1).media,presented:meta.presentedFrames,pulse:pixel&&!lastVisual};
  r.frames.push(frame);lastVisual=pixel;lastFrame=now;
 }
 if(v.requestVideoFrameCallback)v.requestVideoFrameCallback(frame);
}
if(v.requestVideoFrameCallback)v.requestVideoFrameCallback(frame);
function audio(){
 if(active&&analyser){analyser.getFloatTimeDomainData(buffer);const rms=Math.sqrt(buffer.reduce((s,x)=>s+x*x,0)/buffer.length);
 const pulse=rms>.05;if(pulse&&!lastPulse)r.audio.push({t:t(),media:v.currentTime,rms});lastPulse=pulse;}
 requestAnimationFrame(audio);
}
requestAnimationFrame(audio);
play.onclick=()=>{
 start=t();r.start=start;active=true;setupAudio();
 if(mode==='hls'&&Hls.isSupported()){
  hls=new Hls({autoStartLoad:true,maxBufferLength:12,backBufferLength:12});hls.on(Hls.Events.ERROR,(_,{fatal,type,details})=>r.events.push({name:'hlsError',fatal,type,details,t:t()}));hls.loadSource('/preview.m3u8');hls.attachMedia(v);
 } else v.src=mode==='hls'?'/preview.m3u8':'/preview.mp4';
 v.play().catch(e=>r.events.push({name:'playError',kind:e.name,t:t()}));
};
seek.onclick=()=>{seekAt=t();r.seekAt=seekAt;seekTarget=${shotSeconds*2-1};v.currentTime=seekTarget;};
window.finish=()=>{active=false;const q=v.getVideoPlaybackQuality();r.quality={dropped:q.droppedVideoFrames,total:q.totalVideoFrames,corrupted:q.corruptedVideoFrames};r.duration=v.duration;r.audioState=ctx.state;r.end=v.currentTime;v.pause();hls?.destroy();return r};
</script></body></html>`;
const types={'.html':'text/html','.m3u8':'application/vnd.apple.mpegurl','.m4s':'video/mp4','.mp4':'video/mp4'};
let trial='';
const server=createServer(async(req,res)=>{
 const p=new URL(req.url,'http://localhost').pathname;
 if(p==='/'){res.setHeader('Content-Type','text/html');return res.end(pageHTML);}
 if(p==='/hls.js'){res.setHeader('Content-Type','application/javascript');return res.end(hlsJs);}
 if(!/^\/(preview\.(mp4|m3u8)|part\d+\.m4s|init\.mp4)$/.test(p)){res.statusCode=404;return res.end();}
 const t=performance.now();const target=join(dir,p.slice(1));const size=(await stat(target)).size;
 const m=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range??'');
 const from=m?Number(m[1]):0,to=m&&m[2]?Math.min(Number(m[2]),size-1):size-1;
 const e={trial,path:p,range:m?[from,to]:null,status:m?206:200,expected:to-from+1,t};serverEvents.push(e);
 res.on('close',()=>Object.assign(e,{elapsed:performance.now()-t,complete:res.writableFinished}));
 res.setHeader('Content-Type',types[p.slice(p.lastIndexOf('.'))]);res.setHeader('Accept-Ranges','bytes');
 res.setHeader('Content-Length',String(to-from+1));res.setHeader('Cache-Control','no-store');
 if(m){res.statusCode=206;res.setHeader('Content-Range',`bytes ${from}-${to}/${size}`);}
 const stream=createReadStream(target,{start:from,end:to});stream.pipe(res);res.on('close',()=>stream.destroy());
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const {port}=server.address();
const browser=await chromium.launch({executablePath:chrome,headless:true});
const runs=[];
try {
 const rounds=Number(process.env.ROUNDS??2);
 for(const network of ['loopback','limited']){
  for(let i=0;i<rounds;i++)for(const mode of (i%2?['hls','mp4']:['mp4','hls'])){
   trial=`${network}/${i+1}/${mode}`;
   const context=await browser.newContext({viewport:{width:393,height:852},isMobile:true,deviceScaleFactor:1});
   try{
    const page=await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/?mode=${mode}`);
    if(network==='limited'){
     const cdp=await context.newCDPSession(page);
     await cdp.send('Network.enable');await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:90,downloadThroughput:200000,uploadThroughput:100000});
    }
    await page.locator('#play').click();
    await page.waitForFunction(target=>document.querySelector('video').currentTime>=target,shotSeconds+1.25,{timeout:45000});
    await page.locator('#seek').click();
    await page.waitForFunction(()=>document.querySelector('video').ended,{},{timeout:45000});
    const r=await page.evaluate(()=>window.finish());runs.push({trial,...r});
    console.log(trial,'first',r.first,'seek',r.seeks,'frames',r.quality,'audio pulses',r.audio.length);
   }catch(e){runs.push({trial,error:String(e)});console.error(trial,String(e));}
   finally{await context.close();}
  }
 }
 const files={};for(const file of await readdir(dir))files[file]=(await stat(join(dir,file))).size;
 const result={env:{platform:platform(),arch:arch(),cpu:cpus()[0]?.model,chrome:browser.version(),ffmpeg:spawnSync(ffmpeg,['-version'],{encoding:'utf8'}).stdout.split('\n')[0]},parameters:{shotSeconds,duration},times,files,runs,serverEvents};
 const output=resolve(process.env.OUT??'preview-benchmark-results.json');
 await writeFile(output,JSON.stringify(result,null,2));console.log('raw results',output,'fixture',dir);
}finally{await browser.close();await new Promise(r=>server.close(r));}
