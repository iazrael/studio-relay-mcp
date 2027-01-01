// Durable local render journal. Only explicit requests create a render. Reading
// history cannot create, resume, cancel or delete one.
import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,mkdir,realpath,open,link,unlink,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {safeBytes} from './workbench-generation-ledger.mjs';
import {exportTimeline,prepareRender,RENDER_PRESETS} from './workbench-render.mjs';

export const RENDER_ID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const activeStatus=status=>status==='queued'||status==='running';
const activeOwners=new Set(); // distinguishes two workbench instances in one node process
const error=(code,message)=>Object.assign(Error(message),{code});
const busy=()=>error('LOCAL_RENDER_BUSY','该项目已有本地渲染任务，请等待完成或取消。');
const invalid=()=>error('LOCAL_RENDER_INVALID','项目、版本或规格无效。');
const unavailable=()=>error('LOCAL_RENDER_CONFLICT','任务不属于当前服务或已进入终态，请刷新查看。');
const now=()=>new Date().toISOString();
function alive(pid,owner,id){
  if(pid===process.pid)return activeOwners.has(owner+':'+id);
  if(!Number.isSafeInteger(pid)||pid<=0)return false;
  try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}
}
function view(row,projectId){
  const data=row.data;
  if(data.id!==row.id||data.projectId!==projectId||data.status!==row.status)throw Error('渲染记录不一致');
  if(activeStatus(row.status)&&!alive(row.pid,row.owner,row.id))
    return {...data,status:'interrupted',stage:'done',error:{code:'LOCAL_RENDER_INTERRUPTED',message:'上次服务异常退出，未自动重试。请核对素材后重新创建任务。'}};
  return data;
}
async function checkedDir(path,create=false){
  if(create)await mkdir(path,{recursive:false}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  const s=await lstat(path);
  if(!s.isDirectory()||s.isSymbolicLink())throw invalid();
  return path;
}
export const JOURNAL_NAME='.jobs.json';
const LOCK_NAME='.jobs.lock';
const stat=path=>lstat(path).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
const broken=()=>error('LOCAL_RENDER_INVALID','渲染记录不可核对，请检查文件或完成旧日志转换。');
export function validateRenderJournal(journal,projectId){
  if(journal?.schemaVersion!==1||!Array.isArray(journal.jobs))throw broken();
  const ids=new Set();let active=0;
  for(const row of journal.jobs){
    if(!row||typeof row.id!=='string'||!RENDER_ID_RE.test(row.id)||ids.has(row.id)||
       !['queued','running','completed','cancelled','failed','interrupted'].includes(row.status)||
       !Number.isSafeInteger(row.pid)||row.pid<=0||typeof row.owner!=='string'||!row.owner||
       row.data?.id!==row.id||row.data.projectId!==projectId||row.data.status!==row.status)throw broken();
    ids.add(row.id);if(activeStatus(row.status)&&++active>1)throw broken();
  }
  return journal;
}
async function journalDir(root,projectId,create=false){
  if(typeof projectId!=='string'||projectId==='.'||projectId==='..'||!/^[^/\\\x00-\x1f]+$/.test(projectId))throw invalid();
  const base=await checkedDir(join(await checkedDir(join(await realpath(root),projectId)),'制作'));
  try{return await checkedDir(join(base,'renders'),create);}catch(e){if(!create&&e.code==='ENOENT')return null;throw e;}
}
// A writer publishes a complete journal by renaming a new file over the
// old one. A concurrent reader can hold the old inode: Linux/macOS decrement
// its link count and change its ctime, without changing its bytes. Validate a
// complete snapshot, not the identity of the currently published pathname.
// This exception applies only to the replace-only render journal; the shared
// immutable media/receipt reader and the owner locks remain unchanged.
async function journalBytes(dir){
  const path=join(dir,JOURNAL_NAME);
  let fd;
  try{
    if(await realpath(path)!==path)throw broken();
    fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const before=await fd.stat({bigint:true});
    if(!before.isFile()||before.size>80n*1024n*1024n)throw broken();
    const bytes=await fd.readFile(),after=await fd.stat({bigint:true});
    if(after.size!==before.size||BigInt(bytes.length)!==before.size||after.mtimeNs!==before.mtimeNs)throw broken();
    if(after.ctimeNs!==before.ctimeNs){
      const current=await lstat(path,{bigint:true});
      if(before.nlink!==1n||after.nlink!==0n||!current.isFile()||
         (current.dev===after.dev&&current.ino===after.ino))throw broken();
    }
    return bytes;
  }finally{await fd?.close();}
}
async function readJournal(dir,projectId){
  if(!dir)return {schemaVersion:1,jobs:[]};
  if(!await stat(join(dir,JOURNAL_NAME))){
    if(await stat(join(dir,'.jobs.sqlite')))throw broken();
    return {schemaVersion:1,jobs:[]};
  }
  return validateRenderJournal(JSON.parse(await journalBytes(dir)),projectId);
}
// The owner lock is installed with an atomic link, so readers never encounter a
// half-written owner. Stale takeover is serialized; a crashed takeover mutex
// is deliberately left for manual inspection, rather than risking two writers.
async function syncDir(dir){const fd=await open(dir,'r');try{await fd.sync();}finally{await fd.close();}}
async function withTemp(dir,bytes,operation){
  if(await realpath(dir)!==dir)throw broken();
  const file=join(dir,'.jobs.tmp-'+randomUUID());
  let fd;
  try{
    fd=await open(file,'wx',0o600);await fd.writeFile(bytes);await fd.sync();await fd.close();fd=null;
    return await operation(file);
  }finally{await fd?.close();await unlink(file).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
async function atomicLink(dir,name,bytes){
  return withTemp(dir,bytes,async tmp=>{try{await link(tmp,join(dir,name));return true;}catch(e){if(e.code==='EEXIST')return false;throw e;}});
}
async function ownerAt(dir,name){
  const bytes=await safeBytes(dir,name,4096);
  if(!bytes){if(await stat(join(dir,name)))throw broken();return null;}
  const v=JSON.parse(bytes);
  if(!v||!Number.isSafeInteger(v.pid)||v.pid<=0||typeof v.owner!=='string'||!v.owner||!RENDER_ID_RE.test(v.id??''))throw broken();
  return v;
}
const sameOwner=(a,b)=>a?.id===b.id&&a.owner===b.owner&&a.pid===b.pid;
async function acquire(dir,claim){
  const bytes=Buffer.from(JSON.stringify(claim));
  if(!await atomicLink(dir,LOCK_NAME,bytes)){
    const current=await ownerAt(dir,LOCK_NAME);
    if(current&&alive(current.pid,current.owner,current.id))throw busy();
    const mutex=LOCK_NAME+'.steal';
    if(!await atomicLink(dir,mutex,bytes))throw busy();
    try{
      const latest=await ownerAt(dir,LOCK_NAME);
      if(latest){
        if(alive(latest.pid,latest.owner,latest.id))throw busy();
        await unlink(join(dir,LOCK_NAME));
      }
      if(!await atomicLink(dir,LOCK_NAME,bytes))throw busy();
    }finally{if(sameOwner(await ownerAt(dir,mutex),claim))await unlink(join(dir,mutex));}
  }
  return {
    async write(journal){
      if(!sameOwner(await ownerAt(dir,LOCK_NAME),claim))throw broken();
      const existing=await stat(join(dir,JOURNAL_NAME));if(existing&&!existing.isFile())throw broken();
      await withTemp(dir,JSON.stringify(journal),tmp=>rename(tmp,join(dir,JOURNAL_NAME)));
      await syncDir(dir);
    },
    async close(){if(sameOwner(await ownerAt(dir,LOCK_NAME),claim))await unlink(join(dir,LOCK_NAME));}
  };
}
function safely(e){
  if(e?.code==='LOCAL_RENDER_CONFLICT')return {code:e.code,message:'已采用素材指纹已变化，请重新确认并保存。'};
  if(e?.code==='LOCAL_RENDER_INVALID')return {code:e.code,message:'请核对素材是否存在、时间点、字幕或音轨范围。'};
  return {code:'LOCAL_RENDER_FAILED',message:'本地渲染未完成，请检查磁盘、FFmpeg 和媒体后重试。'};
}

export function createRenderJobs({root,renderTimeline=exportTimeline}){
  const owner=randomUUID(),running=new Map();
  let closed=false,closing;
  const validate=(projectId,options)=>{
    if(!options||!Object.hasOwn(RENDER_PRESETS,options.preset)||options.doc?.projectId!==projectId||
       !Number.isSafeInteger(options.revision)||options.revision<1)throw invalid();
  };
  async function list(projectId){
    const journal=await readJournal(await journalDir(root,projectId),projectId);
    return [...journal.jobs].reverse().map(row=>view(row,projectId));
  }
  async function get(projectId,id){
    if(!RENDER_ID_RE.test(id??''))throw invalid();
    const journal=await readJournal(await journalDir(root,projectId),projectId),row=journal.jobs.find(row=>row.id===id);
    return row?view(row,projectId):null;
  }
  async function preflight(projectId,options){
    validate(projectId,options);
    const prepared=await prepareRender(root,projectId,{...options,probeMedia:true});
    return prepared.spec;
  }
  async function execute(ticket,lock,journal,row,job,options,prepared){
    const {controller}=ticket;
    const update=async patch=>{Object.assign(job,patch,{updatedAt:now()});row.status=job.status;await lock.write(journal);};
    try{
      const result=await renderTimeline(root,job.projectId,{...options,jobId:job.id,prepared,signal:controller.signal,
        onStage:async stage=>{
          controller.signal.throwIfAborted();
          await update({status:'running',stage});
        }});
      await update({status:'completed',stage:'done',result});
    }catch(e){
      if(controller.signal.aborted)await update({status:ticket.stop??'cancelled',stage:'done',error:ticket.stop==='interrupted'?
        {code:'LOCAL_RENDER_INTERRUPTED',message:'服务关闭，渲染已停止；没有自动重试。'}:
        {code:'LOCAL_RENDER_CANCELLED',message:'渲染已取消；没有发布新成片。'}});
      else await update({status:'failed',stage:'done',error:safely(e)});
    }finally{try{await lock.close();}finally{activeOwners.delete(owner+':'+job.id);}}
  }
  async function start(projectId,options){
    validate(projectId,options);
    if(closed||running.has(projectId))throw busy();
    const controller=new AbortController();
    let resolveDone;
    const ticket={controller,done:new Promise(resolve=>{resolveDone=resolve;})};
    running.set(projectId,ticket);
    let lock,claim,accepted=false;
    const release=()=>{if(running.get(projectId)===ticket)running.delete(projectId);resolveDone();};
    try{
      const frozen=structuredClone(options);
      const prepared=await prepareRender(root,projectId,{...frozen,signal:controller.signal,probeMedia:true});
      controller.signal.throwIfAborted();
      if(closed)throw busy();
      const dir=await journalDir(root,projectId,true);
      controller.signal.throwIfAborted();
      const job={id:randomUUID(),projectId,revision:frozen.revision,preset:frozen.preset,status:'queued',stage:'queued',createdAt:now(),updatedAt:now()};
      claim={id:job.id,pid:process.pid,owner};activeOwners.add(owner+':'+job.id);
      lock=await acquire(dir,claim);
      const journal=await readJournal(dir,projectId);
      const current=journal.jobs.find(row=>activeStatus(row.status));
      if(current){
        if(alive(current.pid,current.owner,current.id))throw busy();
        current.data=view(current,projectId);current.status=current.data.status;
      }
      const row={...claim,status:job.status,data:job};journal.jobs.push(row);
      controller.signal.throwIfAborted();
      await lock.write(journal);
      ticket.job=job;
      accepted=true;
      // Do not await rendering or retain an HTTP request; persistence owns it.
      execute(ticket,lock,journal,row,job,frozen,prepared).catch(e=>console.error('本地渲染日志写入失败：',e.name)).finally(release);
      return structuredClone(job);
    }finally{
      if(!accepted){try{await lock?.close();}finally{if(claim)activeOwners.delete(owner+':'+claim.id);release();}}
    }
  }
  async function cancel(projectId,id){
    if(!RENDER_ID_RE.test(id??''))throw invalid();
    const ticket=running.get(projectId);
    if(!ticket?.job||ticket.job.id!==id){
      const job=await get(projectId,id);if(!job)return null;
      throw unavailable();
    }
    if(ticket.job.stage==='publishing'||!activeStatus(ticket.job.status))throw unavailable();
    if(!ticket.controller.signal.aborted){ticket.stop='cancelled';ticket.controller.abort(Error('任务已取消'));}
    await ticket.done;
    return get(projectId,id);
  }
  return {start,list,get,cancel,preflight,busy:projectId=>running.has(projectId),
    close(){
      closed=true;
      return closing??=(async()=>{
        for(const ticket of running.values())if(ticket.job?.stage!=='publishing'&&!ticket.controller.signal.aborted){
          ticket.stop='interrupted';ticket.controller.abort(Error('服务关闭'));
        }
        await Promise.allSettled([...running.values()].map(ticket=>ticket.done));
      })();
    }};
}
