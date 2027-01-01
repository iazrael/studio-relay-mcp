// The workbench is a normal client of the local generation service. No secrets,
// service filesystem paths or MCP messages are forwarded to browser clients.
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

const CHUNK=1024*1024;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export class McpPaused extends Error {}
export class McpOffline extends Error {
  constructor(){super('MCP 执行服务未连接，请检查本地服务和连接凭证。');}
}
async function privateToken(file){
  const f=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=await f.stat();
    if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)||s.size>4096)throw new McpOffline();
    return (await f.readFile('utf8')).trim();
  }finally{await f.close();}
}
export function createMcpClient({url,token,tokenFile}={}){
  // Share a pinned client (including its first connection) across concurrent callers.
  // Retire broken transports without cancelling other in-flight calls. A mutation
  // that lost its reply is never replayed: only a subsequent call can reconnect.
  let current,closed=false;
  async function connect(){
    const dest=new URL(url??process.env.STUDIO_MCP_URL??'http://127.0.0.1:6889/mcp');
    if(dest.protocol!=='http:'||dest.hostname!=='127.0.0.1'||dest.username||dest.password||dest.pathname!=='/mcp'||dest.search||dest.hash)throw new McpOffline();
    const secret=token??process.env.STUDIO_MCP_TOKEN??await privateToken(tokenFile??join(homedir(),'.config/studio-relay/mcp.token'));
    if(!/^[a-zA-Z0-9_-]{32,256}$/.test(secret))throw new McpOffline();
    const c=new Client({name:'studio-workbench',version:'1.0.0'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
    const transport=new StreamableHTTPClientTransport(dest,{requestInit:{headers:{Authorization:'Bearer '+secret}},fetch:(input,init)=>{
      if(new URL(input instanceof Request?input.url:input).href!==dest.href)throw new McpOffline();
      return fetch(input,{...init,redirect:'error'});
    }});
    try{await c.connect(transport,{timeout:3000});return c;}
    catch(e){await c.close().catch(()=>{});throw e;}
  }
  const dispose=entry=>entry.disposed??=entry.ready.then(c=>c.close()).catch(()=>{});
  return {
    async call(tool,args={},options){
      if(closed)throw new McpOffline();
      const entry=current??={ready:connect(),users:0};entry.users++;
      let reply;
      try{
        const defaults=tool==='job_revision'?{timeout:3000}:tool==='job_media'?{timeout:2000}:undefined;
        reply=await (await entry.ready).callTool({name:tool,arguments:args},options??defaults);
      }
      catch{if(current===entry)current=null;throw new McpOffline();}
      finally{if(--entry.users===0&&current!==entry)await dispose(entry);}
      const value=reply.structuredContent;
      if(!value||typeof value!=='object')throw new Error('MCP 返回的结果无效。');
      if(reply.isError)throw Object.assign(new Error(value.error??'本地任务操作失败。'),{code:value.code});
      return value;
    },
    async close(){
      closed=true;const entry=current;current=null;
      if(entry&&!entry.users)await dispose(entry);
    }
  };
}
export async function generationReady(mcp,platform){
  const r=await mcp.call('job_revision',{});
  if(!r.available)throw new McpOffline();
  if(r.paused.includes(platform))throw new McpPaused(platform+' 已暂停，请在任务中心核对。');
}
export async function getJob(mcp,id){
  const {job}=await mcp.call('job_detail',{request_id:id});
  if(job===null)return null;
  if(!job||job.id!==id)throw Error('任务凭据编号不符。');
  return job;
}
export async function stageImage(mcp,bytes,format,requestedName){
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>20*CHUNK||!['png','jpg','webp'].includes(format))throw Error('引用图片无效。');
  const sha256=hash(bytes),name=requestedName??(sha256+'.'+format);
  if(typeof name!=='string'||name.length>200||name.startsWith('.')||/[\\/\x00-\x1f]/.test(name)||!(name.toLowerCase().endsWith('.'+format)||format==='jpg'&&name.toLowerCase().endsWith('.jpeg')))throw Error('参考图文件名无效。');
  let offset=0;
  while(offset<bytes.length){
    const end=Math.min(bytes.length,offset+CHUNK);
    const r=await mcp.call('artifact_stage',{sha256,format,...(requestedName?{name}:{}),total_bytes:bytes.length,offset,data:bytes.subarray(offset,end).toString('base64')});
    if(r.name!==name||r.complete&&r.next_offset!==bytes.length||!r.complete&&r.next_offset!==end)throw Error('参考图分块回执无效。');
    if(r.complete)return name;
    offset=end;
  }
  throw Error('参考图未核对完成。');
}
export async function readArtifact(mcp,id,result,{expectedName,maxBytes=80*CHUNK}={}){
  if(!result||!Number.isSafeInteger(result.bytes)||result.bytes<1||result.bytes>maxBytes||!/^[a-f0-9]{64}$/.test(result.sha256))throw Error('缺少原任务的文件指纹。');
  const output=Buffer.allocUnsafe(result.bytes);
  let offset=0,name;
  while(offset<result.bytes){
    const r=await mcp.call('job_artifact_read',{request_id:id,sha256:result.sha256,offset});
    if(r.sha256!==result.sha256)throw Error('原任务的分块指纹不符。');
    if(r.request_id!==id||r.bytes!==result.bytes||r.offset!==offset||
       typeof r.filename!=='string'||/[\/\\\0]/.test(r.filename)||name&&r.filename!==name||expectedName&&!expectedName.test(r.filename)||
       result.format&&r.format!==result.format||typeof r.data!=='string'||r.data.length>4*Math.ceil(CHUNK/3))throw Error('原任务的分块回执不符。');
    const bytes=Buffer.from(r.data,'base64');
    if(!bytes.length||bytes.length>CHUNK||bytes.toString('base64')!==r.data||offset+bytes.length>result.bytes||r.eof!==(offset+bytes.length===result.bytes))throw Error('原任务文件不完整。');
    bytes.copy(output,offset);name=r.filename;offset+=bytes.length;
  }
  if(hash(output)!==result.sha256)throw Error('原任务文件指纹不符。');
  return output;
}
