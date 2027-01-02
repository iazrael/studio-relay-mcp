// Bounded, process-local QoE flight recorder. Only called behind network/login/workspace guards.
import {createHmac,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const revision=/^[0-9a-f]{7,64}$/;
const limits=Object.freeze({maxEvents:192,maxBytes:48*1024,maxSessions:64,maxWorkspaceSessions:16,ttlMs:15*60_000});
export const playbackId = params => {
  const values=params.getAll('pb');
  return values.length===1&&/^[0-9a-f]{32}$/.test(values[0]) ? values[0] : null;
};
let build;
function runtime(){
  if(build)return build;
  let commit=process.env.STUDIO_WORKBENCH_BUILD;
  if(!revision.test(commit??''))try{
    commit=execFileSync('git',['rev-parse','HEAD'],{cwd:fileURLToPath(new URL('../../../',import.meta.url)),
      encoding:'utf8',timeout:400,stdio:['ignore','pipe','ignore']}).trim();
  }catch{commit=null;}
  let version=null;
  try{version=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;}catch{}
  return build={commit:revision.test(commit??'')?commit:null,version,platform:process.platform,node:process.versions.node};
}
function rangeShape(value){
  if(!value)return 'none';
  if(/^bytes=\d{1,16}-\d{1,16}$/.test(value))return 'bounded';
  if(/^bytes=\d{1,16}-$/.test(value))return 'open';
  if(/^bytes=-\d{1,16}$/.test(value))return 'suffix';
  return 'other';
}
// Never include native error messages, FFmpeg stderr, or user-supplied strings.
export function errorClass(err){
  return ['ENOENT','EACCES','EIO','EBUSY','EMFILE','ENOSPC','ECONNRESET','EPIPE','ETIMEDOUT'].includes(err?.code)?err.code:
    err?.killed?'PROCESS_KILLED':Number.isInteger(err?.code)?'PROCESS_EXIT':'UNKNOWN';
}
export function createPlaybackTraces({now=Date.now,config=limits}={}){
  const sessions=new Map(),secret=randomBytes(32),build=runtime();
  const key=(workspace,owner,pb)=>JSON.stringify([workspace,owner,pb]);
  function discard(k){const session=sessions.get(k);if(session)session.events.length=0;sessions.delete(k);}
  function expire(){
    const before=now()-config.ttlMs;
    for(const [k,s] of sessions)if(s.last<=before)discard(k);
  }
  const sweep=setInterval(expire,Math.min(60_000,config.ttlMs));sweep.unref();
  function read(workspace,owner,pb){
    expire();
    const s=sessions.get(key(workspace,owner,pb));
    return {schema:1,kind:'server-media',pb,build,limits:config,found:!!s,droppedEvents:s?.dropped??0,
      events:s?s.events.map(v=>v.event):[]};
  }
  function trace(req,res,{workspace,owner,pb,asset,resource,clientAssetTag,start=performance.now()}){
    if(!pb)return null;
    const k=key(workspace,owner,pb);
    expire();
    let s=sessions.get(k);
    if(!s){
      const same=[...sessions].filter(([,v])=>v.workspace===workspace);
      if(same.length>=config.maxWorkspaceSessions)discard(same[0][0]);
      if(sessions.size>=config.maxSessions)discard(sessions.keys().next().value);
      s={workspace,last:now(),events:[],bytes:0,dropped:0,next:0};
    }
    sessions.delete(k);sessions.set(k,s);
    const rid=++s.next,elapsed=()=>Math.max(0,Math.round(performance.now()-start));
    function record(type,fields={}){
      if(sessions.get(k)!==s)return; // An evicted/expired session cannot be resurrected by a slow response.
      const atMs=now();if(atMs-s.last>=config.ttlMs){discard(k);return;}
      s.last=atMs;
      const event={atMs,rid,type,elapsedMs:elapsed(),...fields};
      const bytes=Buffer.byteLength(JSON.stringify(event))+1;
      s.events.push({event,bytes});s.bytes+=bytes;
      while(s.events.length>config.maxEvents||s.bytes>config.maxBytes){s.bytes-=s.events.shift().bytes;s.dropped++;}
    }
    record('request',{resource,method:req.method,range:rangeShape(req.headers.range),
      ...(asset&&/^[0-9a-f]{12}$/.test(clientAssetTag??'')?{clientAssetTag}:{}),
      ...(asset?{assetTag:createHmac('sha256',secret).update(k).update('\0').update(asset).digest('hex').slice(0,16)}:{})});
    // Only traced responses get hooks. Count accepted user-space body writes, not bytes received or heard.
    let written=0,headSeen=false;
    const add=chunk=>{if(typeof chunk==='string')written+=Buffer.byteLength(chunk);else if(ArrayBuffer.isView(chunk))written+=chunk.byteLength;};
    const write=res.write,end=res.end,writeHead=res.writeHead;
    res.write=function(chunk,...args){const out=write.call(this,chunk,...args);add(chunk);return out;};
    res.end=function(chunk,...args){const out=end.call(this,chunk,...args);if(req.method!=='HEAD')add(chunk);return out;};
    res.writeHead=function(status,...args){
      const out=writeHead.call(this,status,...args);
      if(!headSeen){
        headSeen=true;
        const headers=args.find(a=>a&&typeof a==='object')??{};
        const h=name=>headers[name]??this.getHeader(name);
        const cr=String(h('Content-Range')??''),length=Number(h('Content-Length'));
        record('headers',{status,...(/^bytes (?:\d{1,16}-\d{1,16}|\*)\/\d{1,16}$/.test(cr)?{contentRange:cr}:{}),
          ...(Number.isSafeInteger(length)&&length>=0?{contentLength:length}:{})});
      }
      return out;
    };
    res.once('finish',()=>record('finish',{status:res.statusCode,serverBodyBytesWritten:written}));
    const aborted=()=>{if(!res.writableFinished)record('aborted',{headersSent:res.headersSent,serverBodyBytesWritten:written});};
    if(res.destroyed)aborted(); // Client may have disconnected during workspace discovery.
    else res.once('close',aborted);
    res.once('error',err=>record('response-error',{code:errorClass(err)}));
    return record;
  }
  return {trace,read,buildLabel:build.commit?.slice(0,12)??(/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]{1,32})?$/.test(build.version??'')?'v'+build.version:'unknown'),close(){clearInterval(sweep);for(const k of sessions.keys())discard(k);}};
}
