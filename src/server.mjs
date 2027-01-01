// Compatibility composition root. The MCP and HTTP packages never start each other.
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {serve as serveMcp,start as startMcp} from '@studio-relay/mcp/server';
import {workbenchExecutor} from '@studio-relay/mcp/workbench-port';
import {createWorkbench} from '@studio-relay/workbench';
export {buildServer,flowInput,studioInputs} from '@studio-relay/mcp/server';

function attachWorkbench({dataRoot,peek}) {
  if (process.env.STUDIO_WORKBENCH !== '1') return;
  const value=process.env.STUDIO_WORKBENCH_PORT ?? '6888';
  if (!/^(?:0|[1-9]\d{0,4})$/.test(value) || Number(value)>65535) {
    console.error('工作台端口无效。');
    return;
  }
  const workbench=createWorkbench({port:Number(value),dbPath:join(dataRoot,'relay.sqlite'),executor:workbenchExecutor(peek)});
  const started=workbench.start().then(()=>{
    console.error(`工作台已启动：http://127.0.0.1:${workbench.server.address().port}`);
    return true;
  },error=>{console.error('工作台启动失败：',error.message);return false;});
  return {async close(){if(await started) await workbench.close();}};
}
export function serve(dataRoot,config,open) { return serveMcp(dataRoot,config,open,attachWorkbench); }
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) startMcp(attachWorkbench);
