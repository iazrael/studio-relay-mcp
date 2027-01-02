// The MCP queue is shared between workspaces. Local project journals are the
// authority; neither an ID prefix nor coincidentally identical media confer access.
import {readdir,realpath} from 'node:fs/promises';
import {join,basename} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {nativeCandidates} from './workbench-shot-candidates.mjs';
import {generationRecords,safeBytes} from './workbench-generation-ledger.mjs';
import {narrationRecords} from './workbench-narration.mjs';
import {firstFrameRecords} from './workbench-first-frame.mjs';
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const idOk=id=>/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id);
const json=bytes=>{try{return JSON.parse(bytes);}catch{return null;}};
async function studioJournalIds(dir){
  const ledger=join(dir,'jobs/studio');
  if(await realpath(ledger).catch(()=>null)!==ledger)return [];
  const ids=[];
  for(const entry of await readdir(ledger,{withFileTypes:true})){
    const id=entry.name.slice(0,-5);
    if(!entry.isFile()||!entry.name.endsWith('.json')||!idOk(id))continue;
    const row=json(await safeBytes(dir,'jobs/studio/'+entry.name,256*1024));
    if(row?.request_id===id && digest(row.digest) && typeof row.shot==='string' && (!row.job||row.job.job_id===id))ids.push(id);
  }
  return ids;
}
async function nativeFlowIds(dir){
  const doc=json(await safeBytes(dir,'project.json',4*1024*1024));
  if(!Array.isArray(doc?.shots))return [];
  const ids=new Set((await nativeCandidates(dir,doc,doc.shots)).map(c=>c.id));
  // In-flight CLI generations have an intent but not yet a media hash. Treat
  // the original explicit shot mapping + *exact* submitted arguments as proof.
  const counts=new Map();
  for(const s of doc.shots)if(s?.flow?.request_id)counts.set(s.flow.request_id,(counts.get(s.flow.request_id)??0)+1);
  for(const shot of doc.shots){
    const f=shot?.flow,id=f?.request_id;
    if(typeof id!=='string'||!idOk(id)||ids.has(id)||counts.get(id)!==1||shot.source!=='assets/'+id+'.mp4')continue;
    const row=json(await safeBytes(dir,'jobs/'+id+'.json',256*1024));
    if(!row||row.sha256!==undefined||row.clip_id!==undefined)continue;
    const args={track_result:true,...f};
    for(const key of ['start_frame','end_frame'])if(typeof args[key]==='string')args[key]=basename(args[key]);
    if(isDeepStrictEqual(args,row.args))ids.add(id);
  }
  return [...ids];
}
export async function projectOwners(root,projects){
  const map=new Map();
  for(const {id:project} of projects){
    const dir=join(root,project,'制作');
    if(await realpath(dir).catch(()=>null)!==dir)continue;
    const sources=await Promise.all([
      generationRecords(dir,project),narrationRecords(dir,project),firstFrameRecords(dir,project),
      nativeFlowIds(dir),studioJournalIds(dir),
    ]);
    for(const entry of sources.flat()){
      const id=typeof entry==='string'?entry:entry.requestId;
      map.set(id,!map.has(id)||map.get(id)===project?project:null);
    }
  }
  return map;
}
export async function scopedList(mcp,owners,{offset=0,limit=1000,q,state,class:klass}){
  const rows=new Map();let meta;
  // Protocol pagination precedes scoping; page all global rows, then compute
  // LOCAL counts, search and pagination. Never apply a workspace offset globally.
  for(let skip=0;owners.size;){
    const page=await mcp.call('job_list',{offset:skip,limit:2000});
    meta=page.meta;for(const row of page.tasks)if(owners.get(row.id))rows.set(row.id,row);
    skip+=page.tasks.length;if(!page.tasks.length||skip>=page.total||!page.truncated)break;
  }
  const counts={},classCounts={},matched=[];
  for(const row of rows.values()){
    counts[row.state]=(counts[row.state]??0)+1;classCounts[row.recovery]=(classCounts[row.recovery]??0)+1;
    if((!q||row.id.toLowerCase().includes(q.toLowerCase()))&&(!state||row.state===state)&&(!klass||row.recovery===klass))matched.push(row);
  }
  return {tasks:matched.slice(offset,offset+limit),total:matched.length,counts,classCounts,truncated:offset+limit<matched.length,meta:publicMeta(meta)};
}
export const publicMeta=meta=>meta?{source:meta.source,readAt:meta.readAt,serviceRunning:meta.serviceRunning}:null;
