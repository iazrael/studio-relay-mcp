// Durable local render journal. Only explicit requests create a render. Reading
// history cannot create, resume, cancel or delete one.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {lstat,mkdir,realpath} from 'node:fs/promises';
import {join} from 'node:path';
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
  const data=JSON.parse(row.data);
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
async function openJournal(root,projectId,{create=false,write=false}={}){
  if(typeof projectId!=='string'||projectId==='.'||projectId==='..'||!/^[^/\\\x00-\x1f]+$/.test(projectId))throw invalid();
  const base=await checkedDir(join(await checkedDir(join(await realpath(root),projectId)),'制作'));
  let renders;
  try{renders=await checkedDir(join(base,'renders'),create);}catch(e){if(!create&&e.code==='ENOENT')return null;throw e;}
  const path=join(renders,'.jobs.sqlite');
  try{const s=await lstat(path);if(!s.isFile()||s.isSymbolicLink())throw invalid();}
  catch(e){if(e.code!=='ENOENT')throw e;if(!create)return null;}
  const db=new DatabaseSync(path,{readOnly:!write});
  try{
    db.exec('PRAGMA busy_timeout=3000');
    if(write)db.exec(`CREATE TABLE IF NOT EXISTS jobs(
      id TEXT PRIMARY KEY,status TEXT NOT NULL,pid INTEGER NOT NULL,owner TEXT NOT NULL,data TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_render ON jobs((1)) WHERE status IN ('queued','running');`);
    return db;
  }catch(e){db.close();throw e;}
}
function write(db,job){
  const out=db.prepare('UPDATE jobs SET status=?,data=? WHERE id=?').run(job.status,JSON.stringify(job),job.id);
  if(out.changes!==1)throw Error('渲染记录丢失');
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
    const db=await openJournal(root,projectId);
    if(!db)return [];
    try{return db.prepare('SELECT * FROM jobs ORDER BY rowid DESC').all().map(row=>view(row,projectId));}finally{db.close();}
  }
  async function get(projectId,id){
    if(!RENDER_ID_RE.test(id??''))throw invalid();
    const db=await openJournal(root,projectId);if(!db)return null;
    try{const row=db.prepare('SELECT * FROM jobs WHERE id=?').get(id);return row?view(row,projectId):null;}finally{db.close();}
  }
  async function preflight(projectId,options){
    validate(projectId,options);
    const prepared=await prepareRender(root,projectId,{...options,probeMedia:true});
    return prepared.spec;
  }
  async function execute(ticket,db,job,options,prepared){
    const {controller}=ticket;
    const update=patch=>{Object.assign(job,patch,{updatedAt:now()});write(db,job);};
    try{
      const result=await renderTimeline(root,job.projectId,{...options,jobId:job.id,prepared,signal:controller.signal,
        onStage:async stage=>{
          controller.signal.throwIfAborted();
          update({status:'running',stage});
        }});
      update({status:'completed',stage:'done',result});
    }catch(e){
      if(controller.signal.aborted)update({status:ticket.stop??'cancelled',stage:'done',error:ticket.stop==='interrupted'?
        {code:'LOCAL_RENDER_INTERRUPTED',message:'服务关闭，渲染已停止；没有自动重试。'}:
        {code:'LOCAL_RENDER_CANCELLED',message:'渲染已取消；没有发布新成片。'}});
      else update({status:'failed',stage:'done',error:safely(e)});
    }finally{activeOwners.delete(owner+':'+job.id);db.close();}
  }
  async function start(projectId,options){
    validate(projectId,options);
    if(closed||running.has(projectId))throw busy();
    const controller=new AbortController();
    let resolveDone;
    const ticket={controller,done:new Promise(resolve=>{resolveDone=resolve;})};
    running.set(projectId,ticket);
    let db,accepted=false;
    const release=()=>{if(running.get(projectId)===ticket)running.delete(projectId);resolveDone();};
    try{
      const frozen=structuredClone(options);
      const prepared=await prepareRender(root,projectId,{...frozen,signal:controller.signal,probeMedia:true});
      controller.signal.throwIfAborted();
      if(closed)throw busy();
      db=await openJournal(root,projectId,{create:true,write:true});
      controller.signal.throwIfAborted();
      const job={id:randomUUID(),projectId,revision:frozen.revision,preset:frozen.preset,status:'queued',stage:'queued',createdAt:now(),updatedAt:now()};
      db.exec('BEGIN IMMEDIATE');
      try{
        const current=db.prepare("SELECT * FROM jobs WHERE status IN ('queued','running')").get();
        if(current){
          if(alive(current.pid,current.owner,current.id))throw busy();
          write(db,view(current,projectId));
        }
        db.prepare('INSERT INTO jobs VALUES (?,?,?,?,?)').run(job.id,job.status,process.pid,owner,JSON.stringify(job));
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
      ticket.job=job;activeOwners.add(owner+':'+job.id);
      accepted=true;
      // Do not await rendering or retain an HTTP request; persistence owns it.
      execute(ticket,db,job,frozen,prepared).catch(e=>console.error('本地渲染日志写入失败：',e.name)).finally(release);
      return structuredClone(job);
    }finally{
      if(!accepted){db?.close();release();}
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
