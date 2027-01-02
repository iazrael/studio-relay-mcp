import {createHash} from 'node:crypto';
import {constants,openSync,closeSync,fstatSync,readSync,writeSync,fsyncSync,lstatSync,mkdirSync,mkdtempSync,realpathSync,linkSync,unlinkSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {join,basename,extname} from 'node:path';
import {artifactLimit,imageEnvelope} from './artifact.mjs';
import {audioFormat} from './audio.mjs';

export const digest=b=>createHash('sha256').update(b).digest('hex');
export const chunkSize=1024*1024;
const imageLimit=20*chunkSize;
export const stageIdleMs=15*60_000;
const invalid=()=>Error('媒体凭据或内容不匹配。');
const safeName=name=>typeof name==='string'&&name.length<=200&&!name.startsWith('.')&&!/[\\/\x00-\x1f]/.test(name);
const flags=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK;
function localDir(root,name){
  const p=join(root,name);
  mkdirSync(p,{recursive:true,mode:0o700});
  if(realpathSync(p)!==p||!lstatSync(p).isDirectory())throw invalid();
  return p;
}
function openFile(path,limit=artifactLimit){
  const fd=openSync(path,flags);
  try{
    const st=fstatSync(fd);
    if(!st.isFile()||st.size<=0||st.size>limit)throw invalid();
    return {fd,st};
  }catch(e){closeSync(fd);throw e;}
}
const stable=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
function fileHash(path,limit=artifactLimit,format){
  const {fd,st}=openFile(path,limit);
  try{
    const bytes=readFileSync(fd);
    if(bytes.length!==st.size||!stable(st,fstatSync(fd)))throw invalid();
    if(format&&(['wav','mp3'].includes(format)?audioFormat(bytes)!==format:imageEnvelope(bytes.subarray(0,16),bytes.subarray(-12),bytes.length)!==format))throw invalid();
    return {sha256:digest(bytes),bytes:bytes.length};
  }finally{closeSync(fd);}
}

export function createTransfers(queue,{now=Date.now}={}){
  const root=realpathSync(queue.studio.root);
  // Cleanup only our own temporary uploads while the single service lock is held.
  for(const name of readdirSync(root))if(/^stage-transfer-[A-Za-z0-9]{6}$/.test(name)){
    const p=join(root,name);
    if(lstatSync(p).isDirectory()&&realpathSync(p)===p)rmSync(p,{recursive:true,force:true});
  }
  const tmp=mkdtempSync(join(root,'stage-transfer-'));
  let closed=false;
  const partial=new Map();
  const fileName=(sha,format)=>sha+'.'+format;
  function clearExpired(){
    const time=now();
    for(const [name,row] of partial)if(time-row.last>=stageIdleMs){
      try{unlinkSync(row.path);}catch(e){if(e.code!=='ENOENT')throw e;}
      partial.delete(name);
    }
  }
  function stage({sha256,format,total_bytes,offset,data,name:requested}){
    if(closed)throw invalid();
    clearExpired();
    const bytes=Buffer.from(data,'base64');
    if(!bytes.length||bytes.length>chunkSize||bytes.toString('base64')!==data||total_bytes>imageLimit||offset+bytes.length>total_bytes)throw invalid();
    const name=requested??fileName(sha256,format);
    if(!safeName(name)||!(extname(name).toLowerCase()==='.'+format||(format==='jpg'&&extname(name).toLowerCase()==='.jpeg')))throw invalid();
    const dest=join(localDir(root,'inputs'),name);
    try{
      const existing=fileHash(dest,imageLimit,format);
      if(existing.sha256!==sha256||existing.bytes!==total_bytes)throw invalid();
      const {fd,st}=openFile(dest,imageLimit);
      try{const old=Buffer.alloc(bytes.length);if(readSync(fd,old,0,old.length,offset)!==old.length||!bytes.equals(old)||!stable(st,fstatSync(fd)))throw invalid();}
      finally{closeSync(fd);}
      return {name,complete:true,next_offset:total_bytes};
    }catch(e){if(e.code!=='ENOENT')throw e;}
    let row=partial.get(name);
    if(!row){
      if(offset!==0)throw Error('参考图暂存已过期或偏移无效，请从头上传。');
      if(partial.size>=16)throw Error('参考图暂存已达容量，请完成现有上传或等候未完成上传过期。');
      row={path:join(tmp,name),size:0,total:total_bytes,sha256,last:now()};
      closeSync(openSync(row.path,'wx',0o600));partial.set(name,row);
    }
    if(row.total!==total_bytes||row.sha256!==sha256||offset>row.size)throw invalid();
    const fd=openSync(row.path,constants.O_RDWR|constants.O_NOFOLLOW);
    try{
      if(offset<row.size){
        if(offset+bytes.length>row.size)throw invalid();
        const old=Buffer.alloc(bytes.length);
        if(readSync(fd,old,0,old.length,offset)!==old.length||!old.equals(bytes))throw invalid();
      }else{
        let done=0;while(done<bytes.length)done+=writeSync(fd,bytes,done,bytes.length-done,offset+done);
        fsyncSync(fd);row.size+=bytes.length;
      }
    }finally{closeSync(fd);}
    row.last=now();
    if(row.size===row.total){
      try{
        const identity=fileHash(row.path,imageLimit,format);
        if(identity.sha256!==sha256||identity.bytes!==total_bytes)throw invalid();
        try{linkSync(row.path,dest);}catch(e){if(e.code!=='EEXIST')throw e;const v=fileHash(dest,imageLimit,format);if(v.sha256!==sha256||v.bytes!==total_bytes)throw invalid();}
      }finally{unlinkSync(row.path);partial.delete(name);}
      return {name,complete:true,next_offset:total_bytes};
    }
    return {name,complete:false,next_offset:row.size};
  }
  const storedResult=job=>job?.state==='complete'?JSON.parse(job.result??'{}'):null;
  function output(job){
    const result=storedResult(job);
    if(!result||typeof result.path!=='string')return null;
    const filename=basename(result.path);
    const dir=join(root,'outputs');
    if(!safeName(filename)||!filename.startsWith(job.id+'.')||result.path!==join(queue.studio.root,'outputs',filename))throw invalid();
    if(realpathSync(dir)!==dir)throw invalid();
    return {result,filename,path:join(dir,filename)};
  }
  const checked=new Map();
  function read({request_id,sha256,offset}){
    const job=queue.db.get(request_id),saved=storedResult(job);
    if(!saved||saved.sha256&&saved.sha256!==sha256||saved.browserResult?.imageKey&&saved.browserResult.imageKey!==sha256)throw invalid();
    if(job.kind==='flow_video'&&(!saved.clip_id||saved.browserResult?.clip_id!==saved.clip_id))throw invalid();
    let o,opened;
    try{o=output(job);if(!o)throw invalid();opened=openFile(o.path);}
    catch(e){if(e.code==='ENOENT'&&saved.sha256===sha256)throw Object.assign(Error('已确认原产物文件缺失，请按原编号补下载。'),{code:'ARTIFACT_MISSING'});throw e;}
    const {result,filename,path}=o,{fd,st}=opened;
    try{
      if(st.size!==result.bytes||offset>=st.size)throw invalid();
      const prior=checked.get(path);
      if(!prior||!stable(prior.st,st)||prior.sha256!==sha256){
        const all=readFileSync(fd);
        if(all.length!==st.size||digest(all)!==sha256||!stable(st,fstatSync(fd)))throw invalid();
        if(!result.sha256&&!result.browserResult?.imageKey&&audioFormat(all)!==result.format)throw invalid();
        if(checked.size>=64)checked.clear();checked.set(path,{st,sha256});
      }
      const data=Buffer.alloc(Math.min(chunkSize,st.size-offset));
      if(readSync(fd,data,0,data.length,offset)!==data.length||!stable(st,fstatSync(fd)))throw invalid();
      return {request_id,sha256,bytes:st.size,format:result.format??extname(filename).slice(1),filename,offset,data:data.toString('base64'),eof:offset+data.length===st.size};
    }finally{closeSync(fd);}
  }
  function media({request_id,sizes}){
    const wanted=new Set(sizes),out=[],cache=new Map();
    const jobs=queue.db.db.prepare('SELECT j.id,j.kind,j.state,j.args,j.result,r.root_id AS retryRootId FROM jobs j LEFT JOIN job_retries r ON r.retry_id=j.id').all(),byId=new Map(jobs.map(j=>[j.id,j]));
    const add=(id,path,role,proof)=>{
      try{
        const st=lstatSync(path);if(!st.isFile()||!wanted.has(st.size))return;
        if(!cache.has(path))cache.set(path,fileHash(path,artifactLimit,proof&&!proof.sha256&&!proof.browserResult?.imageKey?proof.format:undefined));
        const v=cache.get(path);
        if(proof&&(proof.bytes!==v.bytes||proof.sha256&&proof.sha256!==v.sha256||proof.browserResult?.imageKey&&proof.browserResult.imageKey!==v.sha256))return;
        const retryRootId=byId.get(id)?.retryRootId;
        out.push({request_id:id,role,...v,...(retryRootId?{retryRootId}:{})});
      }catch{}
    };
    for(const job of jobs){
      if(request_id&&job.id!==request_id)continue;
      try{const o=output(job);if(o)add(job.id,o.path,'result',o.result);}catch{}
      const args=JSON.parse(job.args??'{}');
      const input=join(root,'inputs');
      for(const name of [...(args.references??[]),args.start_frame,args.end_frame]){
        if(!safeName(name))continue;
        try{if(realpathSync(input)===input)add(job.id,join(input,name),'reference');}catch{}
      }
      for(const id of args.reference_jobs??[])try{const o=output(byId.get(id));if(o)add(job.id,o.path,'reference',o.result);}catch{}
    }
    return {links:out};
  }
  function outputHash(id){
    try{
      const job=queue.db.get(id),o=output(job);
      if(!o)return null;
      const legacy=!o.result.sha256&&!o.result.browserResult?.imageKey;
      if(legacy&&!['wav','mp3'].includes(o.result.format))return null;
      const v=fileHash(o.path,artifactLimit,legacy?o.result.format:undefined);
      if(o.result.bytes!==v.bytes||o.result.sha256&&o.result.sha256!==v.sha256||o.result.browserResult?.imageKey&&o.result.browserResult.imageKey!==v.sha256)return null;
      return {...v,...(!o.result.sha256&&!o.result.browserResult?.imageKey?{legacy_fingerprint:true}:{})};
    }catch{return null;}
  }
  return {stage,read,media,outputHash,close(){closed=true;rmSync(tmp,{recursive:true,force:true});}};
}
