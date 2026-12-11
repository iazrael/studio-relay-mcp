import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquire, Store } from './store.mjs';
import { root, readConfig, isAudio, modelIds, thinkingLevels } from './config.mjs';
import { Studio } from './studio.mjs';

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const idField={type:'string',pattern:ID.source,description:'调用方生成的唯一编号；查询或重连时须沿用。'};
const promptField={type:'string',minLength:1,maxLength:30000};
const schema=(properties,required)=>({type:'object',properties,required,additionalProperties:false});
const modelField=kind=>({type:'string',enum:modelIds(kind),description:'可选。覆盖本次任务的默认模型；不支持时不会自动回退。'});
const thinkingField={type:'string',enum:thinkingLevels,description:'可选。对话思考等级；须先校准 thinking 控件。'};
const definitions=[
  {name:'discuss',description:'用 AI Studio 的 Gemini 模型提问，默认 Neon；立即返回任务编号。临时对话或切换模型请使用新的 session。',inputSchema:schema({request_id:idField,session:idField,prompt:promptField,model:modelField('discuss'),thinking_level:thinkingField},['request_id','session','prompt'])},
  {name:'draw',description:'在 AI Studio 网页用 Nano Banana 3 生成并下载图片；立即返回任务编号。',inputSchema:schema({request_id:idField,prompt:promptField,model:modelField('draw'),references:{type:'array',maxItems:4,items:{type:'string',maxLength:200},description:'可选；.studio/inputs 中的图片文件名。'}},['request_id','prompt'])},
  {name:'tts',description:'用 Gemini 3.8 Flash TTS 将单人朗读稿转成音频；立即返回任务编号。',inputSchema:schema({request_id:idField,text:promptField,model:modelField('tts')},['request_id','text'])},
  {name:'lyria',description:'用 AI Studio 的音乐模型生成并下载音频，默认 Lyria 3.5；立即返回任务编号。',inputSchema:schema({request_id:idField,prompt:promptField,model:modelField('lyria')},['request_id','prompt'])},
  {name:'job_status',description:'按 request_id 查询任务和产物。uncertain 表示点击可能已发生，不要重发。',annotations:{readOnlyHint:true},inputSchema:schema({request_id:idField},['request_id'])}
];
function validate(name, raw) {
  const spec=definitions.find(d=>d.name===name)?.inputSchema;
  if (!spec || !raw || typeof raw!=='object' || Array.isArray(raw)) throw new Error('未知工具或参数格式不正确。');
  if (Object.keys(raw).some(k=>!Object.hasOwn(spec.properties,k))) throw new Error('存在不支持的参数。');
  const request_id=raw.request_id;
  if (typeof request_id!=='string'||!ID.test(request_id)) throw new Error('request_id 格式不正确。');
  if (name==='job_status') return {request_id};
  const field=name==='tts'?'text':'prompt';
  const prompt=raw[field];
  if (typeof prompt!=='string'||!prompt.trim()||prompt.length>30000) throw new Error(field+' 不能为空或超过 30000 字符。');
  if (raw.model!==undefined && !modelIds(name).includes(raw.model)) throw new Error('此工具不支持指定的模型。');
  const model=raw.model===undefined ? {} : {model:raw.model};
  if (name==='discuss') {
    const level=raw.thinking_level;
    if (level!==undefined && !thinkingLevels.includes(level)) throw new Error('不支持指定的思考等级。');
    const thinking=level===undefined ? {} : {thinking_level:level};
    if (typeof raw.session!=='string'||!ID.test(raw.session)) throw new Error('session 格式不正确。');
    return {request_id,session:raw.session,prompt,...model,...thinking};
  }
  if (isAudio(name)) return {request_id,prompt,...model};
  const references=raw.references===undefined ? [] : raw.references;
  if (!Array.isArray(references)||references.length>4||references.some(v=>typeof v!=='string'||!v||v.length>200||v.includes('/')||v.includes('\\')||v.includes('\0')||v.startsWith('.'))||new Set(references).size!==references.length) throw new Error('references 只接受最多 4 个不同的图片文件名。');
  return {request_id,prompt,references,...model};
}
const view = (job) => ({job_id:job.id,kind:job.kind,status:job.state,
  ...(job.error ? {error:job.error} : {}),...(job.result ? {result:JSON.parse(job.result)} : {})});
const wrap = (data,isError=false) => ({isError,structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}]});
const protocols = new Set(['2024-11-05','2025-03-26','2025-06-18','2025-11-25']);
const stages={preflight:'校准检查',browser:'打开网页',prepare:'准备提交',generate:'等待生成',download:'下载产物'};

export function serve(dataRoot,config,open) {
  const unlock=acquire(dataRoot);
  const db=new Store(dataRoot);
  const studio=new Studio(dataRoot,config,open);
  const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
  let pumping=false, closing=false, initialized=false;
  const send = (msg) => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
  async function pump() {
    if (pumping || closing) return;
    pumping=true;
    try {
      for (let job;!closing && (job=db.next());) {
        let submitted=false;
        let phase='preflight', started=performance.now();
        const timings={};
        const stage=(next)=>{
          const now=performance.now();
          timings[phase]=Math.round(now-started);
          phase=next; started=now;
        };
        db.set(job.id,'preparing');
        try {
          const result=await studio.run(job,JSON.parse(job.args),db,()=>{
            db.set(job.id,'submitted'); submitted=true;
          },stage);
          stage('complete');
          db.set(job.id,'complete',{...result,timings_ms:timings});
        } catch (error) {
          // Playwright 诊断可能包含网页内容、提示词、账号或路径，不能回传给 MCP。
          const message=error?.constructor===Error && !(error.message.includes('\n')) && /[\u4e00-\u9fff]/.test(error.message)
            ? error.message : '网页控件或浏览器操作未完成，请检查当前页面。';
          db.set(job.id,submitted?'uncertain':'blocked',null,stages[phase]+'：'+message);
        }
      }
    } finally { pumping=false; }
  }
  function schedule() { setImmediate(()=>pump().catch(err=>console.error('队列故障：'+err.name))); }
  let stopped=false;
  async function close() {
    if (stopped) return;
    stopped=true; closing=true; rl.close();
    const fallback=setTimeout(()=>process.exit(1),6000); fallback.unref();
    try { await studio.close(); }
    finally {
      unlock();
      process.exit(0);
    }
  }
  process.on('SIGTERM',close); process.on('SIGINT',close);
  rl.on('close',close);
  rl.on('line',line=>{
    let req;
    try { req=JSON.parse(line); }
    catch { send({id:null,error:{code:-32700,message:'Parse error'}}); return; }
    if (!req || req.jsonrpc!=='2.0'||typeof req.method!=='string') { send({id:null,error:{code:-32600,message:'Invalid Request'}}); return; }
    if (!Object.hasOwn(req,'id')) {
      if (req.method==='notifications/initialized') { initialized=true; schedule(); }
      return;
    }
    const reply = (result) => send({id:req.id,result});
    const error = (code,message) => send({id:req.id,error:{code,message}});
    if (req.method==='initialize') {
      const v=req.params?.protocolVersion;
      reply({protocolVersion:protocols.has(v)?v:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'ai-studio-web-mcp',version:'0.1.0'}}); return;
    }
    if (req.method==='ping') { reply({}); return; }
    if (!initialized) { error(-32000,'Server not initialized'); return; }
    if (req.method==='tools/list') { reply({tools:definitions}); return; }
    if (req.method==='tools/call') {
      try {
        const p=req.params;
        const args=validate(p?.name,p?.arguments);
        const job=p.name==='job_status' ? db.get(args.request_id) : db.submit(p.name,args);
        reply(job ? wrap(view(job)) : wrap({error:'没有找到这个任务。'},true));
        schedule();
      } catch (e) { reply(wrap({error:e.message},true)); }
      return;
    }
    error(-32601,'Method not found');
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let config={};
  try { config=readConfig(); }
  catch(err) { if (err.code!=='ENOENT') throw err; }
  serve(root,config);
}
