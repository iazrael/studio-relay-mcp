// Independent public-wire test double. The fixture owns synthetic job records
// and files; no provider implementation, database, browser or credentials.
import {createHash} from 'node:crypto';
import {readFile,realpath,mkdir,writeFile,lstat} from 'node:fs/promises';
import {join,basename,extname} from 'node:path';
import {McpOffline} from '../backend/mcp-client.mjs';
export const offlineMcp={call:async()=>{throw new McpOffline();}};
const sha=b=>createHash('sha256').update(b).digest('hex');
const object=v=>typeof v==='string'?JSON.parse(v):v;
const fail=(message,code)=>{throw Object.assign(Error(message),{code});};
export const config={draw:{calibrated:true},tts:{calibrated:true},flow_video:{calibrated:true,ui:'google-flow',projectUrl:'https://flow.google.com/project/fixture'}};
const models={draw:['gemini-nano-banana-3','Nano Banana 3'],tts:['gemini-3.8-flash-tts','Gemini 3.8 Flash TTS'],lyria:['lyria-3.5','Lyria 3.5'],discuss:['gemini-4-neon','Gemini 4 Neon']};
export function resolveJobPlan(c,kind,args){
  if(kind==='flow_video')return {flowUi:'google-flow',newUrl:c.flow_video?.projectUrl??config.flow_video.projectUrl,modelId:args.model,options:{mode:args.start_frame?'Frames':'Video',model:args.model,aspect_ratio:args.aspect_ratio,duration:String(args.duration_seconds),outputs:'1'}};
  const modelId=args.model??models[kind]?.[0]??kind;
  return {modelId,sessionKey:kind+':'+(args.session?'named:'+args.session:'model:'+modelId),options:args.options??{},timeoutMs:9000,downloadTimeoutMs:90000,thinkingLevel:null,temporaryChat:false};
}
export const makeRecord=(id,kind,args,state,result,plan={})=>({id,kind,args:JSON.stringify(args),state,result:JSON.stringify(result),plan:JSON.stringify(plan),created:'2026-01-01T00:00:00Z'});
export function mockMcp(peek){
  let n=0;const stage=new Map();
  return {async call(tool,a={}){
    const s=peek();if(!s)throw new McpOffline();
    const rows=s.rows??new Map(),root=s.studio?.root??s.root;
    const meta={source:'.studio/relay.sqlite',serviceRunning:s.running??true,servicePid:null,readAt:new Date().toISOString()};
    const row=id=>rows.get(id);
    const detail=r=>r&&{...r,args:object(r.args),plan:r.plan?object(r.plan):resolveJobPlan(s.config??config,r.kind,object(r.args)),result:object(r.result??'null'),created:r.created??'2026-01-01T00:00:00Z',recovery:r.recovery??({complete:'done',blocked:'resubmit',held:'resume',uncertain:'review',download_held:'download'}[r.state]??'active'),downloadRetryable:r.downloadRetryable??false,actions:r.actions??[],slots:r.slots??[]};
    if(s.reply){const v=await s.reply(tool,a);if(v!==undefined)return v;}
    switch(tool){
      case 'job_revision':return {revision:sha(JSON.stringify([...rows.values()])+':'+(s.revision??n)),available:!s.closing,paused:[...(s.paused?.keys()??[])],meta};
      case 'job_list':{
        const list=[...rows.values()].map(detail).sort((a,b)=>b.created.localeCompare(a.created));
        const counts={},classCounts={};for(const r of list){counts[r.state]=(counts[r.state]??0)+1;classCounts[r.recovery]=(classCounts[r.recovery]??0)+1;}
        const filtered=list.filter(r=>(!a.state||a.state===r.state)&&(!a.class||(a.class==='todo'?['review','download','resubmit','resume'].includes(r.recovery):a.class===r.recovery))&&(!a.q||r.id.toLowerCase().includes(a.q.toLowerCase())));
        const offset=a.offset??0,limit=a.limit??1000;
        return {total:filtered.length,counts:s.counts??counts,classCounts:s.classCounts??classCounts,truncated:offset+limit<filtered.length,tasks:filtered.slice(offset,offset+limit).map(({id,kind,state,recovery,downloadRetryable,created,error,replacementId,previousRequestId,retryRootId})=>({id,kind,state,recovery,downloadRetryable,created,error:error??null,...(replacementId?{replacementId}:{}),...(previousRequestId?{previousRequestId}:{}),...(retryRootId?{retryRootId}:{})})),meta};
      }
      case 'job_detail':{
        const job=detail(row(a.request_id));
        if(!job)return {job:null,meta};
        if(job.result?.path){const {path,...receipt}=job.result;job.result={...receipt,filename:basename(path)};}
        return {job,meta};
      }
      case 'browser_tabs':return {tabs:(s.slots??[]).map(({jobId,jobState,...v})=>({...v,request_id:jobId,state:jobState})),legacy:s.legacy??[],meta};
      case 'generation_prepare':{
        const args={...a.args};if(typeof args.model==='string')args.model=args.model.trim();if(a.tool==='tts'&&args.text!==undefined){const {text,...rest}=args;Object.assign(args,rest,{prompt:text});delete args.text;}
        const [id,label]=models[a.tool]??[args.model,args.model];const model={id:args.model??id,label};
        const plan=resolveJobPlan(s.config??config,a.tool,args);
        return {args,plan,plan_sha256:sha(JSON.stringify(plan)),model};
      }
      case 'generation_submit':{
        const p=await this.call('generation_prepare',{tool:a.tool,args:a.args});if(p.plan_sha256!==a.plan_sha256)fail('生成计划已变化','PLAN_CHANGED');
        await s.submit?.(a.tool,p.args);const created=row(p.args.request_id);if(created&&!created.plan)created.plan=JSON.stringify(p.plan);n++;
        return {job_id:p.args.request_id,kind:a.tool,status:row(p.args.request_id)?.state??'queued'};
      }
      case 'artifact_stage':{
        const name=a.name??a.sha256+'.'+a.format,prior=stage.get(name)??Buffer.alloc(0),bytes=Buffer.from(a.data,'base64');
        if(prior.length!==a.offset)fail('unexpected offset');
        const data=Buffer.concat([prior,bytes]),complete=data.length===a.total_bytes;
        if(complete){if(sha(data)!==a.sha256)fail('素材 SHA 不符');await mkdir(join(root,'inputs'),{recursive:true});await writeFile(join(root,'inputs',name),data);stage.delete(name);}
        else stage.set(name,data);
        return {name,complete,next_offset:data.length};
      }
      case 'job_artifact_read':{
        const r=detail(row(a.request_id)),result=r?.result;if(r?.state!=='complete'||!result||result.sha256!==a.sha256)fail('产物凭证无效');
        const path=result.path;if(!path||basename(path)!==a.request_id+'.'+(result.format??extname(path).slice(1))||await realpath(path)!==join(await realpath(root),'outputs',basename(path))||(await lstat(path)).isSymbolicLink())fail('产物路径无效');
        const data=await readFile(path);if(sha(data)!==a.sha256||result.bytes!==data.length)fail('产物指纹不符');
        const offset=a.offset??0,chunk=data.subarray(offset,offset+1024*1024);
        return {request_id:a.request_id,sha256:a.sha256,bytes:data.length,format:result.format??extname(path).slice(1),filename:basename(path),offset,data:chunk.toString('base64'),eof:offset+chunk.length===data.length};
      }
      case 'job_media':{
        const links=[];for(const raw of rows.values()){const r=detail(raw);if(a.request_id&&r.id!==a.request_id)continue;
          for(const [role,path] of [['result',r.result?.path],...[...(r.args?.references??[]),r.args?.start_frame,r.args?.end_frame].filter(Boolean).map(name=>['reference',join(root,'inputs',name)])]){
            if(!path)continue;try{const b=await readFile(path);if(a.sizes.includes(b.length))links.push({request_id:r.id,role,sha256:sha(b),bytes:b.length,...(r.retryRootId?{retryRootId:r.retryRootId}:{})});}catch{}
          }
          for(const id of r.args?.reference_jobs??[]){const ref=detail(row(id));try{const b=await readFile(ref.result.path);if(a.sizes.includes(b.length))links.push({request_id:r.id,role:'reference',sha256:sha(b),bytes:b.length});}catch{}}
        }return {links};
      }
      default:throw Error('Unexpected public MCP call in workbench test: '+tool);
    }
  }};
}
