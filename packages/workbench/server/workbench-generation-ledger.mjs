import {readWorkspaceManifest} from './workbench-workspaces.mjs';
import {candidateMediaHash} from './workbench-shot-candidates.mjs';
// The ledger is our explicit association, never a filename/order heuristic. Immutable
// records survive uncertain submit and process restart; a separate receipt pins output.
import {constants} from 'node:fs';
import {open,realpath,readdir,mkdir,link,unlink,lstat} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export const requestPattern=/^wb-flow-[a-f0-9]{64}$/;
export const ledgerName='workbench-generations';
export async function safeBytes(dir,relative,limit=80*1024*1024){
  if(typeof relative!=='string'||relative.split('/').some(s=>!s||s==='.'||s==='..'||s.includes('\\')||s.includes('\0')))return null;
  const p=join(dir,relative);let f;
  try{if(await realpath(p)!==p)return null;f=await open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const stat=await f.stat();if(!stat.isFile()||stat.size>limit)return null;const bytes=await f.readFile();const after=await f.stat();if(after.size!==stat.size||after.ctimeMs!==stat.ctimeMs||after.mtimeMs!==stat.mtimeMs)return null;return bytes;}
  catch(e){if(['ENOENT','ENOTDIR','ELOOP'].includes(e.code))return null;throw e;}finally{await f?.close();}
}
export async function safeDir(dir,relative){const p=join(dir,relative);await mkdir(p,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});if(await realpath(p)!==p)throw Error('目录非独立本地路径。');return p;}
export async function once(dir,relative,bytes){
  const p=join(dir,relative);if(await realpath(dirname(p))!==dirname(p))throw Error('不安全的素材目录。');
  const tmp=join(dirname(p),'.wb-'+randomUUID());let fd;
  try{fd=await open(tmp,'wx',0o600);await fd.writeFile(bytes);await fd.sync();await fd.close();fd=null;
    try{await link(tmp,p);}catch(e){if(e.code!=='EEXIST')throw e;const before=await safeBytes(dir,relative);if(!before?.equals(bytes))throw Error('既有记录或媒体不同，未覆盖。');}
  }finally{await fd?.close();await unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
const json=(bytes)=>{try{return JSON.parse(bytes);}catch{return null;}};
const validDigest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
// A bare root retains the old addressing scheme only for in-place migration
// and legacy internal callers. Registered workspaces never fall back to a path.
export async function taskOrigin(root) {
  const entry=await lstat(join(root,'workspace.json')).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  if(!entry)return root;
  const {id}=await readWorkspaceManifest(root);
  return {workspaceId:id};
}
export function migrationProof(origin,projectId,id,bytes){
  return {schemaVersion:1,workspaceId:origin.workspaceId,projectId,requestId:id,ledgerSha256:sha(bytes)};
}
export async function hasMigrationProof(dir,ledger,id,projectId,origin,bytes){
  if(!bytes||typeof origin==='string')return false;
  const proof=json(await safeBytes(dir,ledger+'/'+id+'.workspace',4096));
  const expected=migrationProof(origin,projectId,id,bytes);
  return Object.entries(expected).every(([k,v])=>proof?.[k]===v);
}
export function validRecord(record,id,projectId,rootReal,attested=false){
  const i=record?.inputs;
  return record?.format===1&&record.projectId===projectId&&typeof record.shotId==='string'&&Number.isSafeInteger(record.revision)&&record.revision>0&&record.requestId===id&&record.args?.request_id===id&&validDigest(record.digest)&&validDigest(record.inputDigest)&&id==='wb-flow-'+record.digest&&sha(JSON.stringify(record.args))===record.argsDigest&&i?.projectId===projectId&&i.shotId===record.shotId&&i.revision===record.revision&&sha(JSON.stringify(i))===record.inputDigest&&(attested||sha(JSON.stringify({rootReal,inputDigest:record.inputDigest}))===record.digest)&&sha(JSON.stringify({request_id:id,...i.args}))===record.argsDigest;
}
export async function generationRecords(dir,projectId,{strict=false}={}){
  const p=join(dir,ledgerName);
  if(await realpath(p).catch(()=>null)!==p){
    if(strict && await lstat(p).catch(e=>{if(e.code==='ENOENT')return null;throw e;}))throw Error('生成记录目录不可核对。');
    return [];
  }
  const origin=await taskOrigin(dirname(dirname(dir)));
  const records=[];for(const name of (await readdir(p)).filter(n=>requestPattern.test(n.slice(0,-5))&&n.endsWith('.json'))){const id=name.slice(0,-5),bytes=await safeBytes(dir,ledgerName+'/'+name,256*1024),record=json(bytes);if(validRecord(record,id,projectId,origin,await hasMigrationProof(dir,ledgerName,id,projectId,origin,bytes)))records.push(record);else if(strict)throw Error('生成记录不可核对。');}
  return records.sort((a,b)=>b.revision-a.revision||String(b.createdAt).localeCompare(String(a.createdAt)));
}
export async function generationReceipt(dir,record){
  const receipt=json(await safeBytes(dir,'jobs/'+record.requestId+'.json',256*1024));
  if(JSON.stringify(receipt?.args)!==JSON.stringify(record.args)||typeof receipt.clip_id!=='string'||!receipt.clip_id||!validDigest(receipt.sha256))return null;
  const source='assets/'+record.requestId+'.mp4';if(await candidateMediaHash(dir,source)!==receipt.sha256)return null;
  return {id:record.requestId,shotId:record.shotId,source,sha256:receipt.sha256,generationRevision:record.revision};
}
export async function workbenchCandidates(dir,projectId){
  const candidates=[];for(const record of await generationRecords(dir,projectId)){const candidate=await generationReceipt(dir,record);if(candidate)candidates.push(candidate);}return candidates;
}
