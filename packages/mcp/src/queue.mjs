import { ProviderError, isSafeError } from './errors.mjs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import { flowRecipe } from './flow.mjs';
import { artifactFingerprint } from './artifact.mjs';
import { acquire, Store } from './store.mjs';
import { resolveJobPlan } from './config.mjs';
import { TabCapacity } from './tab-slots.mjs';
import { Studio } from './studio.mjs';

const stages={preflight:'校准检查',browser:'打开网页',prepare:'准备提交',generate:'等待生成',download:'下载产物'};

const isFlow=kind=>kind.startsWith('flow_');
const service=kind=>isFlow(kind)?'Flow':'AI Studio';
function exactFlowArtifact(kind,proof) {
  if(kind==='flow_video') return Boolean(proof?.clip_id);
  if(kind==='flow_image') return proof?.kind===kind && Boolean(proof.image_id);
  if(kind==='flow_trim') return proof?.kind===kind && Boolean(proof.scene_id && proof.revision);
  return false;
}
const canRetry=(kind,proof)=>Boolean(proof)
  && (!isFlow(kind) || kind==='flow_video' || exactFlowArtifact(kind,proof));

const publicPlan=({modelId,thinkingLevel,timeoutMs,downloadTimeoutMs,temporaryChat,options})=>({modelId,thinkingLevel,timeoutMs,downloadTimeoutMs,temporaryChat,options:options ?? {}});
function view(job) {
  const {browserResult,recoveryFile,capacity,pending,...result}=JSON.parse(job.result ?? '{}');
  const resume=job.state==='held'?'submit_same_request':job.state==='download_held'?'job_retry_download':null;
  return {
    job_id:job.id,kind:job.kind,status:resume?'paused':job.state==='download_queued'?'queued':job.state,
    ...(resume?{resume_action:resume}:{}),
    ...(resume && capacity?{pause_reason:'tab_capacity',blocking_request_ids:capacity}:{}),
    effective:publicPlan(JSON.parse(job.plan)),
    ...(job.error ? {error:job.error} : {}),
    ...(canRetry(job.kind,browserResult) && job.state==='uncertain' ? {download_retryable:true} : {}),
    ...(job.state==='complete' ? {result} : {}),
  };
}

export class JobQueue {
  constructor(root,config,open) {
    this.config=config;
    this.paused=new Map();
    const unlock=acquire(root);
    this.unlock=unlock;
    try { this.db=new Store(root); }
    catch (error) { unlock(); throw error; }
    this.studio=new Studio(root,config,open,this.db);
    this.closing=false;
  }
  submit(kind,args,{schedule=true}={}) {
    if (this.closing) throw new Error('MCP 正在关闭。');
    if (this.browserClosing) throw new Error('Chrome 正在关闭，请等关闭完成后再提交新任务。');
    const paused=this.paused.get(service(kind));
    if(paused && !this.db.get(args.request_id)) throw new Error(paused);
    let job=this.db.submit(kind,args,()=>{
      const plan=resolveJobPlan(this.config,kind,args);
      this.db.checkSessionOrder(kind,plan.sessionKey,args.request_id);
      if(kind==='flow_image' && args.previous_request_id) {
        const previous=this.db.get(args.previous_request_id);
        if(previous?.kind!=='flow_image' || previous.state!=='complete') throw new Error('续图需要已完成的 Flow 图片任务。');
        flowRecipe(this.config,kind,args,JSON.parse(previous.plan));
        const {image_id,character}=JSON.parse(previous.result);
        if(!image_id || character && args.character && character!==args.character) throw new Error('续图素材缺失或角色不一致。');
        plan.previousImage=image_id;
        plan.character=character;
      }
      return plan;
    });
    if(kind==='flow_video' || kind==='flow_image') flowRecipe(this.config,kind,args,JSON.parse(job.plan));
    if(job.state==='held') {
      // Store.submit already matched kind, request_id and all original arguments.
      if(paused) throw new Error(paused);
      this.db.checkSessionOrder(kind,JSON.parse(job.plan).sessionKey,job.id);
      this.db.set(job.id,'queued');
      job=this.db.get(job.id);
    }
    if(schedule)this.schedule();
    return view(job);
  }
  canRetryBlocked(job){
    if(!job || job.state!=='blocked' || this.closing || this.browserClosing ||
      this.paused.has(service(job.kind)) || this.db.retryLink(job.id)?.replacementId) return false;
    try{
      const result=JSON.parse(job.result??'{}');
      const args=JSON.parse(job.args),plan=JSON.parse(job.plan);
      // blocked is the queue's durable pre-submit state; any evidence of a
      // submission boundary or previous rerun disqualifies an anomalous row.
      return !!(result && typeof result==='object' && !Array.isArray(result) &&
        !result.browserResult && !result.pending && !result.rerun && !result.recoveryFile &&
        args?.request_id===job.id && plan && typeof plan==='object' && !Array.isArray(plan) &&
        !this.db.earlierHold(job.kind,plan.sessionKey,''));
    }catch{return false;}
  }
  retryBlocked(id){
    const next=this.db.transaction(()=>{
      const original=this.db.get(id);
      if(!this.canRetryBlocked(original))throw Object.assign(Error('原任务不再具备重新提交资格，请刷新。'),{code:'RETRY_NOT_READY'});
      const request_id='retry-'+randomUUID();
      const args={...JSON.parse(original.args),request_id};
      const receipt=this.submit(original.kind,args,{schedule:false});
      const created=this.db.get(request_id);
      if(!isDeepStrictEqual(JSON.parse(created.plan),JSON.parse(original.plan)))
        throw Object.assign(Error('生成计划已变化，请回到原制作流程重新确认。'),{code:'RETRY_PLAN_CHANGED'});
      // Queue insertion and lineage are one transaction. Lost HTTP replies,
      // double-clicks and process restarts cannot spawn two replacements.
      this.db.linkRetry(id,request_id);
      return receipt;
    });
    this.schedule();
    return next;
  }
  status(id,expectedFlow,expectedStudio) {
    const job=this.db.get(id);
    if (!job) throw new Error('没有找到这个任务。');
    if(expectedStudio && (job.kind!==expectedStudio.kind || job.args!==JSON.stringify(expectedStudio.args)))
      throw new Error('原任务参数不匹配。');
    if(expectedFlow) {
      if(job.kind!=='flow_video' || job.args!==JSON.stringify(expectedFlow)) throw new Error('原任务参数不匹配。');
      flowRecipe(this.config,job.kind,expectedFlow,JSON.parse(job.plan));
    }
    return view(job);
  }
  async inspectFlow(tool,input) {
    if(this.closing || this.browserClosing || this.worker || this.db.next()) throw new Error('请等队列空闲后检查 Flow。');
    const inspection=this.studio.inspectFlow(tool,input);
    this.worker=Promise.allSettled([inspection]);
    try { return await inspection; }
    finally { this.worker=undefined; this.schedule(); }
  }
  async releaseDraw(id) {
    if(this.closing || this.browserClosing || this.worker || this.db.next()) throw new Error('请等队列空闲后再释放。');
    const row=this.db.tabs(null,'draw').find(t=>t.job_id===id);
    if(!row || row.active) throw new Error('只能释放非活动的已登记生图页。');
    const reason=this.db.tabHold(row,true);
    if(reason) throw new Error(reason);
    const receipts=this.db.drawReceipts(row);
    if(receipts.at(-1)?.id!==id) throw new Error('原生图任务与标签页不匹配。');
    const release=(async()=>{
      for(const [index,receipt] of receipts.entries()) {
        const {path,format,bytes,browserResult}=JSON.parse(receipt.result);
        if(browserResult.resultIndex!==index || !['jpg','png','webp'].includes(format) ||
          path!==join(this.studio.root,'outputs',receipt.id+'.'+format))
          throw new Error('原页生图记录不完整，已保留页面。');
        const file=await artifactFingerprint(path,{image:true});
        if(!file || file.bytes!==bytes || file.sha256!==browserResult.imageKey)
          throw new Error('本地图片指纹未通过，已保留页面。');
      }
      const context=await this.studio.browserContext();
      const page=context.epoch===row.epoch && await context.targetPage(row.target);
      if(!page || !await this.studio.slots.retire(context,row,page,null,receipts))
        throw new Error('无法安全确认原生图页关闭，请核对 browser_tabs。');
      return {request_id:id,status:'released'};
    })();
    this.worker=Promise.allSettled([release]);
    try { return await release; }
    finally { this.worker=undefined; this.schedule(); }
  }
  async reconcileStudio(id,fingerprint) {
    if(this.closing || this.browserClosing || this.worker || this.db.next()) throw new Error('请等队列空闲后核对原页。');
    const job=this.db.get(id);
    const stored=JSON.parse(job?.result??'{}');
    let pending=stored.pending;
    if(!pending && stored.browserResult && job?.state==='uncertain' && ['draw','tts','lyria'].includes(job.kind)) {
      const br=stored.browserResult;
      const plan=JSON.parse(job.plan), args=JSON.parse(job.args);
      const row=this.db.tabs(br.epoch,job.kind).find(t=>t.job_id===job.id);
      if(row && row.phase==='bound' && row.target===br.tabId && row.session_key===plan.sessionKey && br.url && br.optionSnapshot) {
        const previous=this.db.latestSessionJob(job.kind,plan.sessionKey,args.session,job.id);
        const prior=previous?.state==='complete' ? JSON.parse(previous.result??'{}').browserResult : null;
        const beforeResult=prior?.resultIndex!==undefined ? prior.resultIndex+1 : 0;
        if(br.resultIndex===beforeResult || (['tts','lyria'].includes(job.kind) && br.resultIndex===Math.max(0,beforeResult-1))) {
          pending={url:br.url,epoch:br.epoch,tabId:br.tabId,lease:row.lease,beforeResult,
            ...(prior?.audioKey?{oldAudioKey:prior.audioKey}:{}),optionSnapshot:br.optionSnapshot};
        }
      }
    }
    if(!pending || job.state!=='uncertain' || !['draw','tts','lyria'].includes(job.kind))
      throw new Error('仅支持保留提交现场的未确认图像或音频任务。');
    const inspection=this.studio.inspectStudio(job,pending);
    this.worker=Promise.allSettled([inspection]);
    try {
      const browserResult=await inspection;
      const digest=createHash('sha256').update(JSON.stringify([id,pending,browserResult])).digest('hex');
      if(!fingerprint) return {request_id:id,tool:job.kind,result_index:browserResult.resultIndex,fingerprint:digest};
      const current=this.db.get(id);
      if(this.closing || current.state!==job.state || current.result!==job.result || digest!==fingerprint)
        throw Object.assign(new Error('任务或网页产物已变化，请重新核对。'),{code:'RECONCILE_CHANGED'});
      this.db.set(id,'download_queued',{browserResult,pending,...(stored.timings_ms?{timings_ms:stored.timings_ms}:{})});
      return view(this.db.get(id));
    } finally { this.worker=undefined; this.schedule(); }
  }
  recoverFlow(id,downloadOnly) {
    const job=this.db.get(id);
    if(!job || !isFlow(job.kind) || (!downloadOnly && job.kind!=='flow_video'))
      throw new Error(downloadOnly?'需要原 Flow 任务编号。':'需要原 Flow 视频任务编号。');
    const {browserResult}=JSON.parse(job.result??'{}');
    if(downloadOnly && job.state==='complete') return this.repairCompleted(job);
    if(downloadOnly && !exactFlowArtifact(job.kind,browserResult))
      throw new Error('原任务缺少已确认的 Flow 产物证据，请先核对原任务。');
    return this.retryDownload(id);
  }
  async repairCompleted(job) {
    if(this.closing || this.browserClosing) throw new Error('MCP 或 Chrome 正在关闭。');
    const {path,bytes,sha256,browserResult}=JSON.parse(job.result);
    let local;
    try { local=await artifactFingerprint(path,{mp4:job.kind!=='flow_image',image:job.kind==='flow_image'}); }
    catch { throw new Error('无法读取原产物，请检查本地文件权限。'); }
    if(this.closing || this.browserClosing) throw new Error('MCP 或 Chrome 正在关闭。');
    const current=this.db.get(job.id);
    // Hashing is asynchronous. A second recovery may have already enqueued or
    // completed this same job; never queue another download from a stale row.
    if(current.state!==job.state || current.result!==job.result) return view(current);
    if(local && (bytes===undefined || bytes===local.bytes) && (!sha256 || sha256===local.sha256)) {
      // Legacy jobs have no cryptographic receipt. Report presence only; do
      // not turn verification of that legacy file into original provenance.
      return view(job);
    }
    if(!exactFlowArtifact(job.kind,browserResult)) throw new Error('原任务缺少已确认的 Flow 产物证据，不能补下载。');
    this.db.set(job.id,'download_queued',{browserResult,recoveryFile:{sha256,bytes}});
    this.schedule();
    return this.status(job.id);
  }
  retryDownload(id) {
    if (this.closing || this.browserClosing) throw new Error('MCP 或 Chrome 正在关闭。');
    const job=this.db.get(id);
    if (!job) throw new Error('没有找到这个任务。');
    if(job.state==='complete' && isFlow(job.kind)) return this.repairCompleted(job);
    const {browserResult}=JSON.parse(job.result ?? '{}');
    if (['complete','download_queued'].includes(job.state) || (job.state==='submitted' && browserResult)) return view(job);
    if (!['uncertain','download_held'].includes(job.state) || !canRetry(job.kind,browserResult)) throw new Error('没有已确认的网页产物可补下载。');
    this.db.set(id,'download_queued',JSON.parse(job.result));
    this.schedule();
    return this.status(id);
  }
  schedule() {
    if (this.closing || this.worker || !this.db.next()) return;
    this.worker=new Promise(resolve=>setImmediate(resolve))
      .then(()=>this.pump())
      .catch(error=>console.error('队列故障：'+error.name))
      .finally(()=>{this.worker=undefined;});
  }
  async pump() {
    for (let job;!this.closing && (job=this.db.next());) {
      let submitted=false, phase='preflight', started=performance.now();
      const timings={};
      const stage=next=>{
        const now=performance.now();
        timings[phase]=Math.round(now-started);
        phase=next; started=now;
      };
      const retry=job.state==='download_queued';
      const provider=service(job.kind);
      if(!retry && this.paused.has(provider)) {
        this.db.set(job.id,'blocked',null,this.paused.get(provider));
        continue;
      }
      const {browserResult:previousProof,recoveryFile,pending:savedPending,timings_ms:savedTimings}=retry ? JSON.parse(job.result) : {};
      let browserResult=previousProof,pending=savedPending;
      const mergeTimings=()=>{
        timings[phase]=Math.round(performance.now()-started);
        if(!savedTimings) return timings;
        const delta=Object.values(timings).reduce((sum,v)=>sum+v,0);
        return {...savedTimings,recovery_ms:(savedTimings.recovery_ms ?? 0)+delta};
      };
      const privateResult=()=>({browserResult,recoveryFile,...(pending?{pending}:{}),...(savedTimings?{timings_ms:savedTimings}:{})});
      if (retry) { submitted=true; this.db.set(job.id,'submitted',privateResult()); }
      else this.db.set(job.id,'preparing');
      try {
        const args=JSON.parse(job.args);
        const plan=JSON.parse(job.plan);
        if(!retry && !isFlow(job.kind)) {
          const earlier=this.db.earlierHold(job.kind,plan.sessionKey,job.id);
          if(earlier) {
            this.db.set(job.id,'held',null,'请先恢复同一会话中更早的任务：'+earlier.id+'。');
            continue;
          }
        }
        // 在页面准备前等待，避免沿用等待前的控件、坐标和历史快照。
        const generate=!retry && job.kind!=='flow_trim';
        if(generate) await this.studio.waitForSubmit(provider);
        const confirm=confirmed=>{
          browserResult=confirmed;
          this.db.set(job.id,'submitted',privateResult());
        };
        const result=retry && isFlow(job.kind)
          ? await this.studio.runFlowJob(job,args,plan,undefined,stage,confirm,browserResult,recoveryFile)
          : retry
          ? await this.studio.retryDownload(job,args,plan,browserResult,stage)
          : await this.studio.run(job,args,plan,this.db,(proof,tab,baseline)=>{
            if (this.closing) throw new Error('MCP 正在关闭，未提交生成。');
            if(tab) { pending=baseline; this.db.submitTab(tab,job.id,false,pending); }
            else if(proof) confirm(proof);
            else this.db.set(job.id,'submitted');
            submitted=true;
            if(generate) this.studio.recordSubmit(provider);
          },stage,confirm);
        this.db.set(job.id,'complete',{...result,...(isFlow(job.kind)?{browserResult}:{}),timings_ms:mergeTimings()});
      } catch (error) {
        const recordedTimings=mergeTimings();
        if(error instanceof TabCapacity && (retry || !submitted)) {
          this.db.set(job.id,retry?'download_held':'held',{...privateResult(),capacity:error.blockers,timings_ms:recordedTimings},error.message);
          continue;
        }
        const message=isSafeError(error)
          ? error.message : '网页控件或浏览器操作未完成，请检查当前页面。';
        if(error instanceof ProviderError && error.pauseProvider) {
          this.paused.set(provider,provider+' 生成已暂停，本单未提交。请人工检查平台限制，解除后重启 MCP。');
        }
        this.db.set(job.id,submitted?'uncertain':'blocked',{...(browserResult?privateResult():pending?{pending}:{}),timings_ms:recordedTimings},stages[phase]+'：'+message);
      } finally {
        if(!isFlow(job.kind)) await this.studio.slots.finish(this.studio.context,job);
      }
    }
  }
  closeBrowser(closeExternal=false) {
    if (this.closing) throw new Error('MCP 正在关闭。');
    if (this.browserClosing) return this.browserClosing;
    if (this.worker || this.db.next()) throw new Error('还有任务在排队或运行，等完成后再关闭 Chrome。');
    this.browserClosing=this.studio.closeBrowser(closeExternal)
      .finally(()=>{this.browserClosing=undefined;});
    return this.browserClosing;
  }
  close() {
    if (this.shutdown) return this.shutdown;
    this.closing=true;
    this.shutdown=(async()=>{
      try {
        await this.browserClosing?.catch(()=>{});
        await this.studio.close();
      }
      finally {
        await this.worker;
        try { this.db.close(); } finally { this.unlock(); }
      }
    })();
    return this.shutdown;
  }
}
