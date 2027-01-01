import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
export async function startHttp(home,extra={}){
  const token=randomBytes(32).toString('hex');
  const child=spawn(process.execPath,[fileURLToPath(new URL('./start.mjs',import.meta.url))],{env:{...process.env,STUDIO_HOME:home,STUDIO_MCP_TOKEN:token,STUDIO_MCP_PORT:'0',...extra},stdio:['ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',b=>stderr+=b);
  const exited=once(child,'exit');
  const lines=createInterface({input:child.stdout});
  let timer;
  const url=await Promise.race([
    new Promise((res,reject)=>{lines.on('line',v=>{const m=/^MCP listening (http:\/\/127\.0\.0\.1:\d+\/mcp)$/.exec(v);if(m)res(m[1]);});timer=setTimeout(()=>reject(Error('MCP startup timeout '+stderr)),10000);}),
    exited.then(([code])=>{throw Error('MCP exited '+code+' '+stderr);})
  ]).finally(()=>clearTimeout(timer)).catch(e=>{child.kill();throw e;});
  const client=new Client({name:'studio-relay-test',version:'1.0.0'},{versionNegotiation:{mode:{pin:'2026-07-28'}}});
  let closed;
  const close=()=>closed??=(async()=>{
    try{await client.close();}finally{
      if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
      let timer;try{await Promise.race([exited,new Promise(r=>{timer=setTimeout(()=>{child.kill('SIGKILL');r();},10000);})]);}finally{clearTimeout(timer);}
      lines.close();
    }
  })();
  try{await client.connect(new StreamableHTTPClientTransport(new URL(url),{requestInit:{headers:{Authorization:'Bearer '+token}}}));}
  catch(e){await close();throw e;}
  return {client,close,url,token};
}
