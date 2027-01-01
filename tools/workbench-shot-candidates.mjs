// Read-only evidence from Flow's own project snapshots, receipts and local files.
// A shared prefix, ordering, attempt number or a similarly named file is never proof.
import {constants} from 'node:fs';
import {open,readdir,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fingerprints=new Map();
async function localFile(dir, relative, read) {
  const path=join(dir,relative);
  if(await realpath(path).catch(()=>null)!==path) return null;
  let file;
  try {
    file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=await file.stat();if(!stat.isFile())return null;
    return await read(file,stat,path);
  } catch {return null;} finally {await file?.close();}
}
function jsonBytes(dir,path,max) { return localFile(dir,path,async(f,stat)=>stat.size<=max?f.readFile():null); }
export async function candidateMediaHash(dir,source){
  return localFile(dir,source,async(f,stat,path)=>{
    const version=[stat.dev,stat.ino,stat.size,stat.ctimeMs,stat.mtimeMs].join(':');
    let stored=fingerprints.get(path);
    if(stored?.version!==version){
      const hash=createHash('sha256');
      for await(const chunk of f.createReadStream({autoClose:false}))hash.update(chunk);
      const after=await f.stat();
      if([after.dev,after.ino,after.size,after.ctimeMs,after.mtimeMs].join(':')!==version)return false;
      if(fingerprints.size>=1024)fingerprints.clear();
      stored={version,sha:hash.digest('hex')};fingerprints.set(path,stored);
    }
    return stored.sha;
  });
}
export async function nativeCandidates(dir,project,shots) {
  if(!Array.isArray(project?.shots) || !project.shots.some(s=>s?.flow?.request_id))return [];
  const activeIds=new Set(), repeated=new Set();
  for(const s of shots) {if(activeIds.has(s.id))repeated.add(s.id);activeIds.add(s.id);}
  const claims=new Map(), collect=doc=>{
    if(!Array.isArray(doc?.shots))return;
    const ids=new Set(),dups=new Set();
    for(const s of doc.shots){if(ids.has(s?.id))dups.add(s?.id);ids.add(s?.id);}
    for(const s of doc.shots){
      const id=s?.flow?.request_id;
      if(typeof id!=='string'||!/^[A-Za-z0-9][\w-]{0,79}$/.test(id))continue;
      const bag=claims.get(id)??new Map();claims.set(id,bag);
      // An explicit source must be exactly the output location accepted by flow-batch.
      // This is a consistency check on two existing fields, not constructing a source.
      if(!activeIds.has(s.id)||repeated.has(s.id)||dups.has(s.id)||s.source!=='assets/'+id+'.mp4'){bag.set('invalid',null);continue;}
      bag.set(JSON.stringify([s.id,s.source]),{shotId:s.id,id,source:s.source});
    }
  };
  collect(project);
  for(const name of await readdir(dir)){
    const m=/^project\.json\.before-sync-([a-f0-9]{16})$/.exec(name);if(!m)continue;
    const raw=await jsonBytes(dir,name,4*1024*1024);if(!raw||digest(raw).slice(0,16)!==m[1])continue;
    try {collect(JSON.parse(raw));}catch{/* unreadable evidence cannot establish an association */}
  }
  const results=[];
  for(const [id,bag] of claims){
    const [c]=bag.values();if(bag.size!==1||!c)continue;
    const raw=await jsonBytes(dir,'jobs/'+id+'.json',512*1024);if(!raw)continue;
    let receipt;try {receipt=JSON.parse(raw);}catch{continue;}
    if(receipt?.args?.request_id!==id||typeof receipt.sha256!=='string'||!/^[a-f0-9]{64}$/.test(receipt.sha256))continue;
    if(await candidateMediaHash(dir,c.source)===receipt.sha256)results.push({...c,sha256:receipt.sha256});
  }
  return results;
}
