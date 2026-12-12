import { acquire, Store } from './store.mjs';
import { resolveJobPlan } from './config.mjs';
import { Studio } from './studio.mjs';

const stages={preflight:'校准检查',browser:'打开网页',prepare:'准备提交',generate:'等待生成',download:'下载产物'};

const publicPlan=({modelId,thinkingLevel,timeoutMs,downloadTimeoutMs,temporaryChat,options})=>({modelId,thinkingLevel,timeoutMs,downloadTimeoutMs,temporaryChat,options:options ?? {}});
function view(job) {
  const {browserResult,...result}=JSON.parse(job.result ?? '{}');
  return {
    job_id:job.id,kind:job.kind,status:job.state==='download_queued'?'queued':job.state,
    effective:publicPlan(JSON.parse(job.plan)),
    ...(job.error ? {error:job.error} : {}),
    ...(browserResult && job.state==='uncertain' ? {download_retryable:true} : {}),
    ...(job.state==='complete' ? {result} : {}),
  };
}

export class JobQueue {
  constructor(root,config,open) {
    this.config=config;
    const unlock=acquire(root);
    this.unlock=unlock;
    try { this.db=new Store(root); }
    catch (error) { unlock(); throw error; }
    this.studio=new Studio(root,config,open);
    this.closing=false;
    this.schedule();
  }
  submit(kind,args) {
    if (this.browserClosing) throw new Error('Chrome 正在关闭，请等关闭完成后再提交新任务。');
    const job=this.db.submit(kind,args,()=>resolveJobPlan(this.config,kind,args));
    this.schedule();
    return view(job);
  }
  status(id) {
    const job=this.db.get(id);
    if (!job) throw new Error('没有找到这个任务。');
    return view(job);
  }
  retryDownload(id) {
    if (this.closing || this.browserClosing) throw new Error('MCP 或 Chrome 正在关闭。');
    const job=this.db.get(id);
    if (!job) throw new Error('没有找到这个任务。');
    if (['complete','download_queued'].includes(job.state) || (job.state==='submitted' && JSON.parse(job.result ?? '{}').browserResult)) return view(job);
    if (job.state!=='uncertain' || !JSON.parse(job.result ?? '{}').browserResult) throw new Error('没有已确认的网页产物可补下载。');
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
      let browserResult=retry ? JSON.parse(job.result).browserResult : undefined;
      if (retry) { submitted=true; this.db.set(job.id,'submitted',{browserResult}); }
      else this.db.set(job.id,'preparing');
      try {
        const args=JSON.parse(job.args);
        const plan=JSON.parse(job.plan);
        const result=retry
          ? await this.studio.retryDownload(job,args,plan,browserResult,stage)
          : await this.studio.run(job,args,plan,this.db,()=>{
            if (this.closing) throw new Error('MCP 正在关闭，未提交生成。');
            this.db.set(job.id,'submitted');
            submitted=true;
          },stage,confirmed=>{
            browserResult=confirmed;
            this.db.set(job.id,'submitted',{browserResult});
          });
        stage('complete');
        this.db.set(job.id,'complete',{...result,timings_ms:timings});
      } catch (error) {
        const message=error?.constructor===Error && !error.message.includes('\n') && /[\u4e00-\u9fff]/.test(error.message)
          ? error.message : '网页控件或浏览器操作未完成，请检查当前页面。';
        this.db.set(job.id,submitted?'uncertain':'blocked',browserResult?{browserResult}:null,stages[phase]+'：'+message);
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
