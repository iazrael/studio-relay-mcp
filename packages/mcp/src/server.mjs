import { isSafeError } from './errors.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { root, readConfig, expectedModel } from './config.mjs';
import { JobQueue } from './queue.mjs';
import {id,tools,jobOutput,definitions,flowInput,studioInputs} from './schemas.mjs';
export {flowInput,studioInputs} from './schemas.mjs';
import { flowKinds } from './flow.mjs';
import { listOptions } from './options.mjs';

const wrap=(data,isError=false)=>({isError,structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}]});
const errorReply=error=>{
  const message=isSafeError(error)
    ? error.message : '本地任务操作失败，请检查配置与存储。';
  return wrap({error:message},true);
};
const safeReply=async call=>{
  try { return wrap(await call()); }
  catch (error) { return errorReply(error); }
};
function normalize(kind,{request_id,session,prompt,text,model,thinking_level,references,reference_jobs,options}) {
  return {
    request_id,
    ...(session===undefined?{}:{session}),
    prompt:kind==='tts'?text:prompt,
    ...(kind==='draw'?{references}:{}),
    ...(reference_jobs?.length?{reference_jobs}:{}),
    ...(model===undefined?{}:{model}),
    ...(thinking_level===undefined?{}:{thinking_level}),
    ...(options && Object.keys(options).length?{options:Object.fromEntries(Object.entries(options).sort(([a],[b])=>a.localeCompare(b,'en')))}:{}),
  };
}

export function buildServer(queue,config={},closeBrowser=external=>queue().closeBrowser(external)) {
  const server=new McpServer({name:'studio-relay-mcp',version:'0.2.0'});
  for (const [kind,[description,inputSchema]] of Object.entries(definitions)) {
    server.registerTool(kind,{description:description+' 返回任务编号，用 job_status 查看结果。',inputSchema,outputSchema:jobOutput},
      input=>safeReply(()=>queue().submit(kind,flowKinds.includes(kind)?input:normalize(kind,input))));
  }
  server.registerTool('job_status',{
    description:'查询任务和本地产物，不启动历史任务。paused 时按 resume_action 用原工具同号同参恢复，或只补下载。uncertain 表示可能已点击，不要重复生成。',
    inputSchema:z.strictObject({request_id:id,expected_flow:flowInput.optional(),
      expected_studio:z.discriminatedUnion('tool',Object.entries(studioInputs).map(([tool,args])=>
        z.strictObject({tool:z.literal(tool),args}))).optional()}),outputSchema:jobOutput,
  },({request_id,expected_flow,expected_studio})=>safeReply(()=>queue().status(request_id,expected_flow,
    expected_studio && {kind:expected_studio.tool,args:normalize(expected_studio.tool,expected_studio.args)})));
  server.registerTool('job_retry_download',{
    description:'只补取原编号已经确认的网页结果。不会再次生成。',
    inputSchema:z.strictObject({request_id:id}),outputSchema:jobOutput,
  },({request_id})=>safeReply(()=>queue().retryDownload(request_id)));
  server.registerTool('studio_reconcile',{
    description:'按原号检查未确认图像或音频。先省略 fingerprint，只读核实原页。人工核对后带回指纹，仅补下载，不生成。',
    inputSchema:z.strictObject({request_id:id,fingerprint:z.string().regex(/^[a-f0-9]{64}$/).optional()}),
  },({request_id,fingerprint})=>safeReply(()=>queue().reconcileStudio(request_id,fingerprint)));
  server.registerTool('list_options',{
    description:'查看本地已校准的网页选项名称、类型和默认值。不猜测账号当前可用的实际选项。',
    inputSchema:z.strictObject({tool:z.enum(tools),model:z.string().max(100).optional()}),
    annotations:{readOnlyHint:true},
  },({tool,model})=>safeReply(()=>{
    const r=config[tool] ?? (tool==='flow_image'?config.flow_video:undefined) ?? {};
    if (flowKinds.includes(tool)) return {tool,model:model??null,calibrated:r.calibrated===true && (tool!=='flow_image' || r.ui==='google-flow'),
      options:tool==='flow_video'?listOptions(r,model):[]};
    const chosen=expectedModel({...r,...(model?{modelId:model}:{})},tool);
    return {tool,model:chosen.id,calibrated:r.calibrated===true,options:listOptions(r,chosen.id)};
  }));
  server.registerTool('browser_tabs',{
    description:'只读查看受管 AI Studio 标签页登记、占槽任务与保护原因。不是浏览器实时列表，不打开窗口或恢复任务。',
    inputSchema:z.strictObject({}),annotations:{readOnlyHint:true,openWorldHint:false},
  },()=>safeReply(()=>queue().db.tabDiagnostics()));
  server.registerTool('browser_release_draw',{
    description:'显式结束 browser_tabs 中非活动的旧生图会话。仅在已完成、逐轮图片验真、原页核对且无依赖后关闭。临时会话关闭后无法接续。',
    inputSchema:z.strictObject({request_id:id}),annotations:{destructiveHint:true},
  },({request_id})=>safeReply(()=>queue().releaseDraw(request_id)));
  server.registerTool('browser_close',{
    description:'无排队、运行、保护或待核实任务时关闭 Chrome。任务状态和登录配置会保留。外部启动的 Chrome 仅在明确传 close_external: true 时关闭整个实例。',
    inputSchema:z.strictObject({close_external:z.boolean().optional()}),
    annotations:{destructiveHint:true,idempotentHint:true,openWorldHint:false},
  },async ({close_external})=>{
    try { return wrap(await closeBrowser(close_external===true)); }
    catch (error) { return errorReply(error); }
  });
  for(const [name,description] of Object.entries({
    flow_preflight:'只读检查原生 Flow 当前设置和草稿。',
    flow_list_assets:'列出原生 Flow 可见视频的临时缩略图指纹和生成状态。',
    flow_get_asset:'以临时指纹查看视频详情和提示词。',
  })) server.registerTool(name,{description,annotations:{readOnlyHint:true},
    inputSchema:z.strictObject(name==='flow_get_asset'?{thumbnail_key:z.string().regex(/^[0-9a-f]{64}$/)}:{})},
    async input=>{
      try { return wrap(await queue().inspectFlow(name,input)); }
      catch(error) { return errorReply(error); }
    });
  for(const name of ['flow_reconcile','flow_download']) server.registerTool(name,{
    description:name==='flow_reconcile'?'核对原任务跟踪标记或已确认 ID，匹配后下载，绝不生成。':'只补下载原 Flow 任务已确认的产物，不重新生成或编辑。',
    inputSchema:z.strictObject({request_id:id}),outputSchema:jobOutput,
  },({request_id})=>safeReply(()=>queue().recoverFlow(request_id,name==='flow_download')));
  return server;
}

export function serve(dataRoot,config,open,attachCompanion) {
  let state;
  let stopping=false;
  // Discovery can spawn a temporary SDK child process. Do not acquire the
  // workspace/browser lock or resume queued jobs during discovery.
  const queue=()=>{
    if (stopping) throw new Error('MCP 正在关闭。');
    return state ??= new JobQueue(dataRoot,config,open);
  };
  // Only the composition root can opt in to a companion. Peeking must never create a queue.
  const companion=attachCompanion?.({dataRoot,peek:()=>stopping ? undefined : state});
  class LocalTransport extends StdioServerTransport {
    async close() {
      stopping=true;
      try { await super.close(); } finally { await companion?.close(); await state?.close(); }
    }
  }
  const handle=serveStdio(()=>buildServer(queue,config,external=>{
    if (stopping) throw new Error('MCP 正在关闭。');
    return state?.closeBrowser(external) ?? {status:'already_closed'};
  }),{
    legacy:'reject',transport:new LocalTransport(),
    onerror:error=>console.error('MCP transport:',error.name),
  });
  function stop() {
    if (stopping) return;
    stopping=true;
    void handle.close().catch(error=>{
      console.error('MCP shutdown:',error.name);
      process.exitCode=1;
    });
  }
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
  // A crashed client only closes the stdio pipe without sending a signal;
  // treat EOF like SIGTERM so orphaned servers don't accumulate (25 leaked).
  process.stdin.once('end',stop);
  process.stdin.once('close',stop);
  return handle;
}

export function start(attachCompanion) {
  let config={};
  try { config=readConfig(); }
  catch (error) { if (error.code!=='ENOENT') throw error; }
  return serve(root,config,undefined,attachCompanion);
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) start();
