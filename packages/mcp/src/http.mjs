import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {constants,openSync,closeSync,readFileSync,writeFileSync,fstatSync,mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {createMcpHandler} from '@modelcontextprotocol/server';

export function mcpToken(env=process.env){
  const validate=token=>{
    if(typeof token!=='string'||! /^[A-Za-z0-9_-]{32,256}$/.test(token)) throw Error('MCP token 无效。');
    return token;
  };
  if(env.STUDIO_MCP_TOKEN!==undefined)return validate(env.STUDIO_MCP_TOKEN);
  const dir=join(homedir(),'.config','studio-relay'),path=join(dir,'mcp.token');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const read=()=>{
    const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const st=fstatSync(fd);
      if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o777)!==0o600||st.size>512)throw Error('MCP token 文件权限不安全。');
      return validate(readFileSync(fd,'utf8').trim());
    }finally{closeSync(fd);}
  };
  try{return read();}catch(e){if(e.code!=='ENOENT')throw e;}
  try{writeFileSync(path,randomBytes(32).toString('hex')+'\n',{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}
  return read();
}
export function mcpPort(value=process.env.STUDIO_MCP_PORT??'6889'){
  if(!/^(?:0|[1-9]\d{0,4})$/.test(String(value))||Number(value)>65535)throw Error('MCP 端口无效。');
  return Number(value);
}
export async function listenMcp(factory,{token,port}){
  const expected=Buffer.from('Bearer '+token);
  const handler=createMcpHandler(factory,{legacy:'reject',responseMode:'auto',onerror:e=>console.error('MCP HTTP:',e.name)});
  const server=createServer(async(req,res)=>{
    const deny=status=>{res.writeHead(status,{'Cache-Control':'no-store'});res.end();};
    const host='127.0.0.1:'+server.address().port;
    if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==host||req.headers.origin!==undefined)return deny(403);
    if(req.url!=='/mcp')return deny(404);
    const received=Buffer.from(req.headers.authorization??'');
    if(received.length!==expected.length||!timingSafeEqual(expected,received))return deny(401);
    const abort=new AbortController();
    res.on('close',()=>abort.abort());
    try{
      const init={method:req.method,headers:new Headers(req.headers),signal:abort.signal};
      if(!['GET','HEAD'].includes(req.method))Object.assign(init,{body:Readable.toWeb(req),duplex:'half'});
      const reply=await handler.fetch(new Request('http://'+host+'/mcp',init));
      res.writeHead(reply.status,Object.fromEntries(reply.headers));
      if(reply.body){const body=Readable.fromWeb(reply.body);body.on('error',()=>res.destroy());res.on('close',()=>body.destroy());body.pipe(res);}
      else res.end();
    }catch(e){if(!res.headersSent)deny(500);else res.destroy();}
  });
  try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});}
  catch(e){await handler.close();throw e;}
  let closing;
  return {server,close:()=>closing??=(async()=>{const closed=new Promise(r=>server.close(r));server.closeAllConnections();await handler.close();await closed;})()};
}
