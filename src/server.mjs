import { isSafeError } from './errors.mjs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { root, readConfig, modelIds, thinkingLevels, expectedModel } from './config.mjs';
import { JobQueue } from './queue.mjs';
import { createWorkbench } from '../tools/workbench.mjs';
import { flowKinds } from './flow.mjs';
import { listOptions } from './options.mjs';

const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
const prompt=z.string().min(1).max(30000).refine(s=>Boolean(s.trim()),'输入不能为空。');
const model=kind=>z.enum(modelIds(kind)).optional();
const inputFilename=z.string().min(1).max(200).refine(s=>![/[\/\\\0]/,/^\./].some(re=>re.test(s)));
const refs=z.array(inputFilename)
  .max(4).refine(names=>new Set(names).size===names.length).default([]);
const optionScalar=z.union([z.string().max(30000),z.number().finite(),z.boolean()]);
const optionsField=z.record(z.string().regex(/^[a-z][a-z0-9_]{0,47}$/),optionScalar).refine(x=>Object.keys(x).length<=32).optional();
const effective=z.object({
  modelId:z.string(),
  thinkingLevel:z.string().nullable(),
  timeoutMs:z.number().int(),
  downloadTimeoutMs:z.number().int(),
  temporaryChat:z.boolean(),
  options:z.record(z.string(),optionScalar),
});
const tools=['discuss','draw','tts','lyria',...flowKinds];
const jobOutput=z.object({
  job_id:id, kind:z.enum(tools),
  status:z.enum(['queued','preparing','submitted','complete','blocked','uncertain','paused']),
  pause_reason:z.literal('tab_capacity').optional(),
  blocking_request_ids:z.array(z.string()).optional(),
  resume_action:z.enum(['submit_same_request','job_retry_download']).optional(),
  effective, download_retryable:z.boolean().optional(), result:z.record(z.string(),z.unknown()).optional(), error:z.string().optional(),
});

const definitions={
  flow_image:['在原生 Flow 用 Nano Banana 3 生图。character 填已有角色名（省略 @），previous_request_id 引用同项目成功图片并继承角色。',z.strictObject({
    request_id:id,prompt,aspect_ratio:z.enum(['9:16','16:9','1:1']),
    character:z.string().trim().min(1).max(100).regex(/^[^@\x00-\x1f]+$/).optional(),
    previous_request_id:id.optional(),
  })],
  flow_video:['在已校准的 Google Flow 项目生成并下载一个视频；画幅、模型和时长必须在网页读回。',z.strictObject({
    request_id:id,prompt,model:z.string().trim().min(1).max(100),
    aspect_ratio:z.enum(['9:16','16:9']),duration_seconds:z.number().int().min(3).max(15),
    resolution:z.string().trim().min(1).max(40).optional(),
    start_frame:inputFilename.optional(),end_frame:inputFilename.optional(),
    track_result:z.boolean().optional().describe("追加唯一引用标记到提示词，允许恢复未确认的生成。"),
  })],
  flow_trim:['在已校准的 Flow Scenebuilder 裁剪指定片段（源片相对秒数），不重新生成。',z.strictObject({
    request_id:id,clip_id:z.string().min(1).max(200),
    start_seconds:z.number().finite().min(0),end_seconds:z.number().finite().positive(),
  })],
  discuss:['默认 Neon。同一会话接续；切换模型请使用新会话名。',z.strictObject({
    request_id:id,session:id,prompt,model:model('discuss'),thinking_level:z.enum(thinkingLevels).optional(),options:optionsField,
  })],
  draw:['在 AI Studio 网页生成并下载图片。同名会话接续。参考图可用 inputs 文件名或已完成的生图编号。',z.strictObject({
    request_id:id,session:id.optional(),prompt,model:model('draw'),references:refs,reference_jobs:z.array(id).max(4).optional(),options:optionsField,
  })],
  tts:['在 AI Studio 网页生成单人朗读音频。',z.strictObject({
    request_id:id,session:id.optional(),text:prompt,model:model('tts'),options:optionsField,
  })],
  lyria:['在 AI Studio 网页生成并下载音乐，默认 Lyria 3.5。',z.strictObject({
    request_id:id,session:id.optional(),prompt,model:model('lyria'),options:optionsField,
  })],
};
export const studioInputs=Object.fromEntries(['tts','lyria','draw'].map(kind=>[kind,definitions[kind][1]]));
export const flowInput=definitions.flow_video[1];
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

export function serve(dataRoot,config,open) {
  let state;
  let stopping=false;
  // Discovery can spawn a temporary SDK child process. Do not acquire the
  // workspace/browser lock or resume queued jobs during discovery.
  const queue=()=>{
    if (stopping) throw new Error('MCP 正在关闭。');
    return state ??= new JobQueue(dataRoot,config,open);
  };
  // Opt in to one HTTP server in this MCP process. Never create a queue for HTTP.
  const workbenchPort = process.env.STUDIO_WORKBENCH_PORT ?? '4173';
  const workbench = process.env.STUDIO_WORKBENCH === '1' && /^(?:0|[1-9]\d{0,4})$/.test(workbenchPort) && Number(workbenchPort) <= 65535
    ? createWorkbench({ port: Number(workbenchPort), dbPath: join(dataRoot, 'relay.sqlite'), executor: () => stopping ? undefined : state }) : undefined;
  if (process.env.STUDIO_WORKBENCH === '1' && !workbench) console.error('工作台端口无效。');
  const workbenchStarted = workbench?.start().then(() => {
    console.error(`工作台已启动：http://127.0.0.1:${workbench.server.address().port}`);
    return true;
  }, error => {
    console.error('工作台启动失败：', error.message);
    return false;
  });
  class LocalTransport extends StdioServerTransport {
    async close() {
      stopping=true;
      try { await super.close(); } finally { if (await workbenchStarted) await workbench.close(); await state?.close(); }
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

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  let config={};
  try { config=readConfig(); }
  catch (error) { if (error.code!=='ENOENT') throw error; }
  serve(root,config);
}
