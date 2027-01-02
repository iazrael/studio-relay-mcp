import { isSafeError } from './errors.mjs';
import {join} from 'node:path';
import {existsSync,realpathSync} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import { listenMcp,mcpToken,mcpPort } from './http.mjs';
import { z } from 'zod';
import { root, readConfig, expectedModel,resolveJobPlan } from './config.mjs';
import { JobQueue } from './queue.mjs';
import {id,tools,jobOutput,definitions,flowInput,studioInputs} from './schemas.mjs';
export {flowInput,studioInputs} from './schemas.mjs';
import { flowKinds } from './flow.mjs';
import { listOptions } from './options.mjs';
import { taskMeta,taskDetail,listTasks } from './task-view.mjs';
import { performAction } from './queue-actions.mjs';
import { createTransfers,digest,chunkSize } from './transfer.mjs';

const wrap=(data,isError=false)=>({isError,structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}]});
const errorReply=error=>{
  const message=isSafeError(error)
    ? error.message : '本地任务操作失败，请检查配置与存储。';
  return wrap({error:message,...(['RECONCILE_CHANGED','ARTIFACT_MISSING','RETRY_NOT_READY','RETRY_PLAN_CHANGED'].includes(error?.code)?{code:error.code}:{})},true);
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

export function buildServer(queue,config={},closeBrowser=external=>queue().closeBrowser(external),extras) {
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
  if(extras){
    const readOnly={readOnlyHint:true,openWorldHint:false};
    const plain=(name,description,schema,call,annotations)=>server.registerTool(name,{description,inputSchema:schema,annotations},input=>safeReply(()=>call(input)));
    const generationInput=z.strictObject({tool:z.enum(tools),args:z.record(z.string(),z.unknown())});
    const hash=z.string().regex(/^[a-f0-9]{64}$/);
    const parseGeneration=({tool,args})=>{
      const check=definitions[tool][1].safeParse(args);
      if(!check.success)throw Error('生成请求参数无效。');
      const parsed=flowKinds.includes(tool)?check.data:normalize(tool,check.data);
      return {args:parsed,plan:resolveJobPlan(config,tool,parsed)};
    };
    const planHash=plan=>digest(JSON.stringify(plan));
    plain('generation_prepare','只核对原任务参数和校准计划，不执行生成。',generationInput,input=>{
      const {args,plan}=parseGeneration(input);
      const model=flowKinds.includes(input.tool)?{id:plan.modelId,label:plan.modelId}:expectedModel({...config[input.tool],modelId:plan.modelId},input.tool);
      return {args,plan,plan_sha256:planHash(plan),model};
    },readOnly);
    plain('generation_submit','按已确认计划提交生成，保持原 request_id 幂等。',generationInput.extend({plan_sha256:hash}),input=>{
      const {args,plan}=parseGeneration(input);
      if(planHash(plan)!==input.plan_sha256)throw Error('生成计划已改变，请重新确认。');
      return queue().submit(input.tool,args);
    });
    plain('job_list','按状态、恢复类型、编号查询任务。',z.strictObject({
      state:z.string().max(40).optional(),class:z.string().max(40).optional(),q:z.string().max(80).optional(),
      limit:z.number().int().min(1).max(2000).optional(),offset:z.number().int().min(0).optional(),
    }),input=>({...listTasks(queue().db.db,input),meta:taskMeta(queue())}),readOnly);
    plain('job_detail','按原编号只读查询任务与确认凭据。',z.strictObject({request_id:id}),({request_id})=>{
      const job=taskDetail(queue(),request_id);
      if(job?.result?.filename&&!job.result.sha256){const v=extras.transfer.outputHash(request_id);if(v)Object.assign(job.result,v);}
      return {job,meta:taskMeta(queue())};
    },readOnly);
    plain('job_revision','只读查询任务视图版本和生成服务状态。',z.strictObject({}),()=>({
      revision:extras.revision(),available:!queue().closing&&!queue().browserClosing,
      paused:[...queue().paused.keys()],managed:!config.chromeEndpoint,meta:taskMeta(queue()),
    }),readOnly);
    plain('job_action','恢复、核对或补下载原任务，重新检查可用操作。',z.strictObject({
      request_id:id,action:z.enum(['resume','studio_reconcile','flow_reconcile','job_retry_download','flow_download','resubmit']),fingerprint:hash.optional()
    }),({request_id,action,fingerprint})=>{
      if(fingerprint&&action!=='studio_reconcile')throw Error('核对凭据不适用。');
      return performAction(queue(),request_id,action,fingerprint);
    });
    plain('artifact_stage','将经过指纹校验的本地参考图分块暂存，绝不覆盖既有文件。',z.strictObject({
      sha256:hash,format:z.enum(['png','jpg','webp']),name:z.string().max(200).optional(),total_bytes:z.number().int().min(1).max(20*chunkSize),
      offset:z.number().int().min(0),data:z.string().min(4).max(Math.ceil(chunkSize/3)*4),
    }),v=>extras.transfer.stage(v));
    plain('job_artifact_read','读取已完成原任务的经验证产物块。',z.strictObject({
      request_id:id,sha256:hash,offset:z.number().int().min(0).max(80*chunkSize)
    }),v=>extras.transfer.read(v),readOnly);
    plain('job_media','按原任务和候选尺寸查已确认的产物及参考指纹。',z.strictObject({
      request_id:id.optional(),sizes:z.array(z.number().int().min(1).max(80*chunkSize)).max(10000)
    }),v=>extras.transfer.media(v),readOnly);
  }
  return server;
}

export async function serve(dataRoot,config,open,{port=mcpPort(),token=mcpToken()}={}) {
  // One process owns the persistent lock and job store. Store startup recovery
  // holds queued jobs but does not schedule them; discovery does not start Chrome.
  const state=new JobQueue(dataRoot,config,open);
  let reader,transfer,http,closing;
  try{
    reader=new DatabaseSync(join(dataRoot,'relay.sqlite'),{readOnly:true});
    reader.exec('PRAGMA busy_timeout=2000');
    transfer=createTransfers(state);
    const instance=randomUUID();
    const revision=()=>JSON.stringify([instance,reader.prepare('PRAGMA data_version').get().data_version,
      [...state.paused.keys()],Boolean(state.worker),Boolean(state.browserClosing),state.closing]);
    http=await listenMcp(()=>buildServer(()=>state,config,external=>state.closeBrowser(external),{revision,transfer}),{port,token});
  }catch(error){reader?.close();transfer?.close();await state.close();throw error;}
  const close=()=>closing??=(async()=>{
    state.closing=true;
    try{await http.close();}finally{reader.close();transfer.close();await state.close();}
  })();
  return {server:http.server,close};
}

export async function start(){
  let config={};
  try{config=readConfig();}catch(error){if(error.code!=='ENOENT')throw error;}
  const service=await serve(root,config);
  console.log('MCP listening http://127.0.0.1:'+service.server.address().port+'/mcp');
  const stop=()=>void service.close().catch(error=>{console.error('MCP shutdown:',error.name);process.exitCode=1;});
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  return service;
}
if(process.argv[1]&&existsSync(process.argv[1])&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))await start();
