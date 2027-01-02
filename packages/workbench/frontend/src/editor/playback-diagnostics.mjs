
export function makePlaybackDiagnostics(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;
const {workspaceFetch,copyText,releaseMedia}=libs["browser"];
// Local player flight recorder. Only scalar values assembled at these call sites
// are recorded. Never pass a native event, Error.message, URL, shot ID or asset name.


const CAPACITY = 240, CAPTURE_SLOTS = 8;
const ring = new Array(CAPACITY), nodes = new WeakMap();
const origin = performance.now(), startedAt = new Date().toISOString();
const pb = (() => { try { return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join(''); } catch { return null; } })();
let written = 0, serial = 0, run = 0, lastLongTask = null, longTaskCount = 0;
// Issue sequential opaque aliases: no filename or reversible asset ID in reports.
const aliases=new Map();let aliasSequence=0;
function assetTag(path){
  if(!aliases.has(path)){
    if(aliases.size>=256)aliases.delete(aliases.keys().next().value);
    aliases.set(path,(++aliasSequence).toString(16).padStart(12,'0'));
  }
  return aliases.get(path);
}
const attempts=[],incidents=[];let symptom=null;
const counts = Object.create(null), safe = fn => { try { return fn(); } catch { /* diagnostics must not affect transport */ } };
const ms = () => Math.round(performance.now() - origin);
const number = n => Number.isFinite(n) ? Math.round(n * 1000) / 1000 : null;
const major = (() => { const ua=globalThis.navigator?.userAgent??'';
  for(const [re,name] of [[/Edg\/(\d+)/,'Edge'],[/(?:Chrome|CriOS)\/(\d+)/,'Chrome'],[/Firefox\/(\d+)/,'Firefox'],[/Version\/(\d+).*Safari/,'Safari']]) { const m=ua.match(re);if(m)return name+' '+m[1]; }
  return 'unknown';
})();
function note(type,data={}) {
  safe(()=>{
    counts[type]=(counts[type]??0)+1;
    const event={ms:ms(),run,type,...data};ring[written++ % CAPACITY]=event;
    if(['timeline.blocked','media.error','metadata.error','metadata.unindexed','play.rejected','audio.resume.rejected','preview.error'].includes(type)){
      incidents.push(event);if(incidents.length>12)incidents.shift();
    }
    const a=attempts.find(a=>a.id===event.run);if(!a)return;
    if(type==='media.playing'&&a.firstPlayingMs===null)a.firstPlayingMs=event.ms-a.startMs;
    if(type==='video.presented'&&a.firstObservedVideoFrameMs===null)a.firstObservedVideoFrameMs=event.ms-a.startMs;
    if(type==='timeline.wait.end'||(type==='media.wait.end'&&a.surface!=='timeline')){a.freezes++;a.freezeMs+=data.durationMs;}
    if(type==='native.outcome'){
      const outcomes=a.mediaOutcomes??(a.mediaOutcomes=[]),prior=outcomes.find(x=>x.element===data.element);
      if(prior){if(prior.outcome==='paused'&&['ended','error'].includes(data.outcome))prior.outcome=data.outcome;}
      else if(outcomes.length<CAPTURE_SLOTS)outcomes.push({element:data.element,role:data.role,outcome:data.outcome});
      // A/B is a shared run. Keep per-element evidence, never claim group
      // success based on only one member finishing.
      if(!data.grouped&&(!a.outcome||(a.outcome==='paused'&&['ended','error'].includes(data.outcome))))a.outcome=data.outcome;
    }
    if(type==='play.rejected')a.rejections++;
    if(type==='timeline.blocked'||((type==='timeline.ended'||type==='intent.pause')&&a.outcome!=='timeline.blocked'))a.outcome=type;
  });
}
function attempt(surface,head) { run++;attempts.push({id:run,surface,startMs:ms(),firstPlayingMs:null,firstObservedVideoFrameMs:null,freezes:0,freezeMs:0,rejections:0,outcome:null});if(attempts.length>8)attempts.shift();note('intent.play',{surface,head:number(head)}); }
function mediaUrl(value) {
  return safe(()=>{const u=new URL(value,location.href);
    if(!pb||u.origin!==location.origin||!/^\/(?:media\/[A-Za-z\d_-]+|api\/projects\/[^/]+\/timeline-preview\/[a-f0-9]{64}\/media)$/.test(u.pathname))return value;
    u.searchParams.set('pb',pb);u.searchParams.set('pa',assetTag(u.pathname));return u.pathname+u.search+u.hash;
  }) ?? value;
}
// Correlate only the read-only asset index. Caller owns/validates project and
// workspace as before; never add this marker to import or other write URLs.
function indexUrl(value) {
  return safe(()=>{const u=new URL(value,location.href);
    if(!pb||u.origin!==location.origin||!/^\/api\/projects\/[^/]+\/assets$/.test(u.pathname))return value;
    u.searchParams.set('pb',pb);return u.pathname+u.search+u.hash;
  }) ?? value;
}
// Preview commands keep workspace ownership and session correlation separate.
function previewRequestUrl(value) {
  return safe(()=>{const u=new URL(value,location.href);
    if(!pb||u.origin!==location.origin||!/^\/api\/projects\/[^/]+\/timeline-preview(?:\/[a-f0-9]{64})?$/.test(u.pathname))return value;
    u.searchParams.set('pb',pb);return u.pathname+u.search+u.hash;
  }) ?? value;
}
function bufferedAhead(n) {
  try {for(let i=0;i<n.buffered.length;i++)if(n.buffered.start(i)<=n.currentTime && n.currentTime<=n.buffered.end(i))return number(n.buffered.end(i)-n.currentTime);return 0;} catch{return null;}
}
function state(n) {
  return {current:number(n.currentTime),ready:n.readyState,network:n.networkState,bufferAhead:bufferedAhead(n),
    paused:n.paused,seeking:n.seeking,muted:n.muted,volume:number(n.volume),rate:number(n.playbackRate)};
}
const frameAttemptId = s => s.surface==='timeline'?run:s.nativeRun??run;
function resetFrameEvidence(n,s) {
  if(s.framePending!=null)safe(()=>n.cancelVideoFrameCallback?.(s.framePending));
  s.framePending=null;s.frameEpoch=(s.frameEpoch??0)+1;
  s.frames=s.dropped=s.presented=s.mediaTime=s.lastFrame=null;
  s.frameSource=n.currentSrc??null;s.frameAttempt=frameAttemptId(s);
}
function ensureFrameEpoch(n,s) {
  if(s.frameAttempt!==frameAttemptId(s)||s.frameSource!==(n.currentSrc??null))resetFrameEvidence(n,s);
}
function requestFrameEvidence(n,s){
  ensureFrameEpoch(n,s);
  if(s.framePending!=null||typeof n.requestVideoFrameCallback!=='function')return;
  const frameRun=frameAttemptId(s),epoch=s.frameEpoch;
  s.framePending=n.requestVideoFrameCallback((now,m)=>{
    if(nodes.get(n)!==s||epoch!==s.frameEpoch||frameRun!==frameAttemptId(s))return;
    s.framePending=null;
    if(n.paused||n.seeking)return;
    s.presented=m.presentedFrames;
    if(s.frameRun!==frameRun){s.frameRun=frameRun;note('video.presented',{element:s.id,role:s.role,run:frameRun});}
    s.mediaTime=number(m.mediaTime);s.lastFrame=now;
  });
}
function sample(n,s) {
  const v=state(n);
  if(n.tagName==='VIDEO'){
    ensureFrameEpoch(n,s);
    const q=safe(()=>n.getVideoPlaybackQuality?.());
    if(q){v.frames=q.totalVideoFrames;v.dropped=q.droppedVideoFrames;
      const validFrameDelta=s.frames!=null&&v.frames>=s.frames&&s.dropped!=null&&v.dropped>=s.dropped;
      v.frameDelta=validFrameDelta?v.frames-s.frames:null;v.dropDelta=validFrameDelta?v.dropped-s.dropped:null;
      s.frames=v.frames;s.dropped=v.dropped;
    }
    // One callback pending at most; never run a second render loop for telemetry.
    if(!n.paused)requestFrameEvidence(n,s);
    v.presented=s.presented??null;v.frameMediaTime=s.mediaTime??null;v.sinceFrameMs=s.lastFrame==null?null:Math.round(performance.now()-s.lastFrame);
  }
  return v;
}
function track(n,role,surface,clientAssetTag,{manualAttempt=false}={}) {
  if(nodes.has(n))return;
  const s={id:++serial,role,surface,clientAssetTag}, abort=new AbortController();s.abort=abort;nodes.set(n,s);
  const base={element:s.id,role,surface,clientAssetTag},isNative=surface!=='timeline';
  let timer=0, waitingSince=null, lastType=null;
  const stop=()=>{clearInterval(timer);timer=0;};
  s.stop=stop;
  const beginSamples=()=>{if(!isNative||timer)return;
    // Audio audition can intentionally play a detached new Audio(); its owner
    // calls unwatch. Only infer disposal for formerly attached elements.
    const wasInDocument=n.isConnected;
    timer=life.setInterval(()=>{
    if(wasInDocument&&!n.isConnected){unwatch(n);return;}safe(()=>note('media.sample',{...base,run:s.nativeRun??run,...sample(n,s)}));
  },1000);};
  let waitingRun=0;
  const endWait=reason=>{if(waitingSince!==null){note('media.wait.end',{...base,run:waitingRun,durationMs:ms()-waitingSince,reason});waitingSince=null;}};
  s.endWait=endWait;s.nativeOutcome=outcome=>{
    if(isNative&&s.nativeRun!=null)note('native.outcome',{...base,run:s.nativeRun,outcome,grouped:manualAttempt});
  };
  for(const type of ['emptied','loadstart','loadedmetadata','canplay','play','playing','pause','waiting','stalled','seeking','seeked','ended','error','volumechange','ratechange']){
    n.addEventListener(type,()=>safe(()=>{
      if(['loadstart','emptied'].includes(type)&&n.tagName==='VIDEO')resetFrameEvidence(n,s);
      if(type==='playing'&&n.tagName==='VIDEO')requestFrameEvidence(n,s);
      if(isNative&&type==='play'){
        if(!manualAttempt)attempt(surface,n.currentTime);
        s.nativeRun=run;beginSamples();
      }
      if(type==='waiting'&&!n.paused&&!n.seeking&&waitingSince===null){waitingSince=ms();waitingRun=frameAttemptId(s);}
      if(['playing','pause','ended','error','seeking'].includes(type))endWait(type);
      if(['pause','ended','error'].includes(type)){stop();s.nativeOutcome(type==='pause'?'paused':type);}
      if(type==='seeked'&&s.seekAt!=null){note('seek.done',{...base,current:number(n.currentTime),durationMs:ms()-s.seekAt});s.seekAt=null;}
      // Seeks and volume transitions can be scheduled at display frequency.
      // Preserve first evidence + count excess, not a ring of identical events.
      if(['seeking','seeked','volumechange'].includes(type)){
        const key='seen_'+type;if(s[key]!=null&&ms()-s[key]<1000){counts['coalesced.'+type]=(counts['coalesced.'+type]??0)+1;return;}s[key]=ms();
      }
      if(lastType===type&&['canplay','waiting','stalled'].includes(type))return;
      lastType=type;note('media.'+type,{...base,run:frameAttemptId(s),...state(n),...(type==='error'?{code:n.error?.code??null}:{})});
    }),{signal:abort.signal});
  }
  note('element.attach',{...base,kind:n.tagName.toLowerCase()});
}
// Assign returned URL AFTER the application's normal media/ownership validation.
function watch(n,url,role,surface,options) {
  const tagged=mediaUrl(url);
  safe(()=>{
    const u=new URL(tagged,location.href),id=u.searchParams.get('pa');
    track(n,role,surface,u.origin===location.origin && /^[0-9a-f]{12}$/.test(id??'')?id:null,options);
  });return tagged;
}
function unwatch(n) { safe(()=>{const s=nodes.get(n);if(!s)return;
  s.stop();s.endWait?.('released');s.nativeOutcome?.('released');s.abort.abort();if(s.framePending!=null)n.cancelVideoFrameCallback?.(s.framePending);
  note('element.release',{element:s.id,role:s.role});nodes.delete(n);
});}
// Preserve the main branch's explicit decoder teardown while ending observation first.
function releaseObservedMedia(root) {
  if (!root) return;
  const media = root.matches?.('video,audio') ? [root] : [...root.querySelectorAll('video,audio')];
  media.forEach(unwatch);
  releaseMedia(root);
}
function seekRequest(n,target,reason) { safe(()=>{
  const s=nodes.get(n);if(!s)return;
  if(s.lastSeek!=null&&ms()-s.lastSeek<1000){counts['coalesced.seek']=(counts['coalesced.seek']??0)+1;return;}
  s.lastSeek=s.seekAt=ms();note('seek.request',{element:s.id,role:s.role,reason,target:number(target),drift:number(target-n.currentTime)});
});}
const errorName = e => ['NotAllowedError','NotSupportedError','AbortError','InvalidStateError','SecurityError','NetworkError'].includes(e?.name)?e.name:'other';
function observePromise(n,promise,kind='play') {
  safe(()=>{const s=nodes.get(n),d={element:s?.id??null,role:s?.role??null},observedRun=run;
    if(s?.pending && kind==='play'){counts['coalesced.play']=(counts['coalesced.play']??0)+1;return;}
    if(s)s.pending=true;note(kind+'.request',d);
    Promise.resolve(promise).then(()=>{if(s)s.pending=false;note(kind+'.accepted',{...d,run:observedRun});},
      e=>{if(s)s.pending=false;note(kind+'.rejected',{...d,run:observedRun,error:errorName(e)});});
  });return promise;
}
function watchAudioContext(ctx) {
  safe(()=>{note('audio.context',{state:ctx.state});ctx.addEventListener?.('statechange',()=>note('audio.context',{state:ctx.state}));});
}
function mediaSample(n,expectedTime=null,expectedPlaying=null) {
  return safe(()=>{
    const s=nodes.get(n);if(!s)return null;
    const observed=sample(n,s);
    const drift=expectedPlaying&&!observed.paused&&!observed.seeking&&observed.ready>=1&&
      Number.isFinite(expectedTime)&&observed.current!=null&&!n.ended?number(observed.current-expectedTime):null;
    return {element:s.id,role:s.role,clientAssetTag:s.clientAssetTag,...observed,
      expectedTime:number(expectedTime),expectedPlaying,driftSeconds:drift};
  })??null;
}
const SAMPLE_LIMIT=CAPTURE_SLOTS;
let lastSample=-Infinity;
function timelineSample(build) {
  const t=performance.now();if(t-lastSample<1000)return;lastSample=t;
  safe(()=>note('timeline.sample',build()));
}
let longestRaf=0,lastRaf=null;
function tickFrame(t) { if(lastRaf!==null)longestRaf=Math.max(longestRaf,t-lastRaf);lastRaf=t; }
function resetFrames(){lastRaf=null;longestRaf=0;}
function frameGap(){const x=number(longestRaf);longestRaf=0;return x;}
const hasLongTasks=globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')??false;
if(hasLongTasks)safe(()=>observePerformance(list=>{for(const e of list.getEntries()){lastLongTask={ms:Math.round(e.startTime-origin),durationMs:number(e.duration)};longTaskCount++;}}).observe({type:'longtask'}));
if(globalThis.document&&globalThis.window)for(const type of ['visibilitychange','pagehide','pageshow','online','offline'])
  (type==='visibilitychange'?document:window).addEventListener(type,()=>note(type,{hidden:document.hidden,online:navigator.onLine}));

function snapshot() {
  const events=[];for(let i=Math.max(0,written-CAPACITY);i<written;i++)events.push(ring[i%CAPACITY]);
  return {schema:1,pb,startedAt,capturedAt:new Date().toISOString(),browser:major,build:globalThis.document?.querySelector('meta[name=workbench-build]')?.content??null,
    symptom:symptom?{...symptom}:null,attempts:attempts.map(a=>({...a,...(a.mediaOutcomes?{mediaOutcomes:a.mediaOutcomes.map(x=>({...x}))}:{})})),incidents:incidents.slice(),support:{videoQuality:typeof HTMLVideoElement.prototype.getVideoPlaybackQuality==='function',videoFrameCallback:typeof HTMLVideoElement.prototype.requestVideoFrameCallback==='function',longTasks:hasLongTasks},
    ringCapacity:CAPACITY,droppedEvents:Math.max(0,written-CAPACITY),counts:{...counts},longTasks:hasLongTasks?{count:longTaskCount,last:lastLongTask}:null,events};
}
async function report() {
  const data=snapshot(), controller=new AbortController(),timer=life.setTimeout(()=>controller.abort(),1800);
  try { if(!pb)throw Error();const res=await workspaceFetch('/api/playback-diagnostics?pb='+pb,{cache:'no-store',signal:controller.signal});
    if(!res.ok)throw Error();const server=await res.json();if(server.pb!==pb||server.kind!=='server-media'||!Array.isArray(server.events))throw Error();
    data.server=server;
  } catch { data.server={available:false}; } finally {clearTimeout(timer);}
  return JSON.stringify(data,null,2);
}
// Compact, screenshot-friendly view of the same bounded flight recorder.
// Unknown measurements remain unknown rather than being shown as zero.
const durationLabel=ms=>Number.isFinite(ms)?(ms/1000).toFixed(2)+' s':'—';
const latest=(events,test)=>events.findLast(test);
const stateLabel={original:'原稿',draft:'草稿预排',timeline:'时间轴',asset:'素材',review:'候选对比',storyboard:'单镜',playing:'播放中',paused:'已暂停',ready:'就绪',queued:'排队中',running:'准备中',failed:'失败','timeline.blocked':'播放受阻','timeline.ended':'已结束','intent.pause':'已暂停'};
function diagnosticSummary(s) {
  const run=s.attempts.at(-1),events=run?s.events.filter(e=>e.run===run.id):[];
  const shot=latest(events,e=>e.type==='timeline.sample');
  const frame=shot?.video??latest(events,e=>e.type==='media.sample'&&Number.isFinite(e.frames));
  const track=shot?.audio?.find(a=>a.role==='voice')?.actual??shot?.audio?.[0]?.actual;
  const backend=latest(events,e=>e.type==='preview.backend');
  const prepared=latest(events,e=>e.type==='preview.ready');
  const mode=shot?.mode??latest(events,e=>e.type==='timeline.tracks')?.mode;
  const now=latest(events,e=>e.type==='timeline.wait.begin'||e.type==='timeline.wait.end');
  const pending=now?.type==='timeline.wait.begin'?(performance.now()-origin-now.ms):0;
  const err=latest(s.incidents,e=>!run||e.run===run.id);
  const warning=latest(events,e=>e.type==='preview.warning');
  const label=err?.error??({play_failed:'浏览器拒播',buffer_timeout:'缓冲超时',audio_permission:'音频权限'}[err?.reason])??(err?.code!=null?'错误码 '+err.code:err?'媒体错误':'—');
  const clock=v=>Number.isFinite(v)?v.toFixed(2)+' s':'—';
  return [
    ['状态',stateLabel[run?.outcome]??stateLabel[run?.surface]??'未播放'],
    ['预览引擎',({'unified-mp4':'连续视频 · MP4',legacy:'旧预览（暂停浏览）'}[backend?.backend]??'—')],
    ['模式',stateLabel[mode]??'—'],
    ['准备耗时',durationLabel(prepared?.durationMs)],
    ['起播耗时',durationLabel(run?.firstPlayingMs)],
    ['首帧观测',durationLabel(run?.firstObservedVideoFrameMs)],
    ['累计等待（含准备）',run?durationLabel(run.freezeMs+pending):'—'],
    ['等待次数',run?String(run.freezes+Number(pending>0)):'—'],
    ['视频丢帧',frame?.frames!=null&&frame?.dropped!=null?frame.dropped+' / '+frame.frames:'—'],
    ['采样播放头',clock(shot?.head)],
    ['画面实际 / 期望',clock(frame?.current)+' / '+clock(frame?.expectedTime)],
    ['配音实际 / 期望',backend?.backend==='unified-mp4'?'单流，不单测':clock(track?.current)+' / '+clock(track?.expectedTime)],
    ['最近异常',label],
    ['素材降级',warning?.warning??'—'],
    ['版本',s.build??'未提供'],
    ['日志格式','v'+s.schema],
    ['本轮切镜',run?String(Math.max(0,events.filter(e=>e.type==='timeline.segment'&&e.shot>0).length-1)):'—'],
    ['距末次采样',shot?durationLabel(performance.now()-origin-shot.ms):'—'],
    ['诊断编号',s.pb?.slice(0,8)??'—'],
  ];
}
function summaryPanel(d) {
  const grid=document.createElement('dl');grid.className='playback-summary';grid.setAttribute('aria-label','播放诊断关键数据');
  function render(){
    const data=diagnosticSummary(snapshot());
    if(!grid.childNodes.length)for(const [label] of data){const cell=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;cell.append(dt,dd);grid.append(cell);}
    [...grid.children].forEach((cell,i)=>{const v=data[i][1];if(cell.lastElementChild.textContent!==v)cell.lastElementChild.textContent=v;});
  }
  let timer=0;const stop=()=>{clearInterval(timer);timer=0;};
  d.addEventListener('toggle',()=>{stop();if(d.open){render();timer=life.setInterval(()=>{if(!d.isConnected||!d.open){stop();return;}render();},1000);}});
  render();return grid;
}
function reportControls() {
  const d=document.createElement('details'),label=document.createElement('summary');label.textContent='播放诊断';d.className='playback-report';d.append(label,summaryPanel(d));
  const select=document.createElement('select');select.setAttribute('aria-label','问题现象（可选）');
  for(const [value,title] of [['','问题现象（可选）'],['silent','没有声音'],['audio_late','声音晚了'],['video_stutter','画面卡顿'],['other','其他']])select.add(new Option(title,value));
  select.value=symptom?.type??'';d.addEventListener('toggle',()=>{if(d.open)select.value=symptom?.type??'';});
  select.onchange=()=>{symptom=select.value?{type:select.value,markedMs:ms(),run}:null;if(symptom)note('user.marker',{symptom:select.value});};d.append(select);
  const output=document.createElement('span');output.setAttribute('role','status');
  for(const [action,caption] of [['save','下载诊断'],['copy','复制诊断']]){
    const b=document.createElement('button');b.type='button';b.className='btn compact-action';b.textContent=caption;
    b.onclick=async()=>{b.disabled=true;try{
      const pending=report();
      if(action==='copy'){
        // WebKit consumes user activation before the fetch resolves. Hand a
        // promise to the clipboard API *inside* the user's click.
        if(globalThis.ClipboardItem && navigator.clipboard?.write){
          try{await navigator.clipboard.write([new ClipboardItem({'text/plain':pending.then(json=>new Blob([json],{type:'text/plain'}))})]);}
          catch{await copyText(await pending);}
        }else await copyText(await pending);output.textContent='已复制';}
      else{const url=URL.createObjectURL(new Blob([await pending],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='playback-'+(pb?.slice(0,8)??'local')+'.json';host.append(a);a.click();a.remove();life.setTimeout(()=>URL.revokeObjectURL(url),30000);output.textContent='已请求下载';}
    }catch{output.textContent=action==='copy'?'复制失败，请下载诊断':'下载失败，请复制诊断';}finally{b.disabled=false;}};
    d.append(b);
  }
  d.append(output);return d;
}

return {note,attempt,mediaUrl,indexUrl,previewRequestUrl,watch,unwatch,releaseObservedMedia,seekRequest,observePromise,watchAudioContext,mediaSample,SAMPLE_LIMIT,timelineSample,tickFrame,resetFrames,frameGap,snapshot,reportControls};

}
