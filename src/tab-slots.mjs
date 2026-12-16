import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

// A managed launch owns a fresh browser process. CDP attaches instead identify
// the lifetime of Chrome's debugger socket, not its reusable localhost port.
export function tabIdentity(context,socketPath,timeoutMs=7000) {
  // Race only read-only work. Late CDP replies (including detach) have no
  // access to the ledger and cannot release/rebind a slot after the deadline.
  async function bounded(read) {
    const stop=new AbortController();
    try {
      return await Promise.race([read,sleep(timeoutMs,null,{signal:stop.signal}).then(()=>{
        throw new Error('无法及时核实 Chrome 标签页，请检查连接。');
      })]);
    } finally { stop.abort(); }
  }
  const epoch=socketPath ? createHash('sha256').update(socketPath).digest('hex') : randomUUID();
  async function pageId(page) {
    const session=await context.newCDPSession(page);
    try { return (await session.send('Target.getTargetInfo')).targetInfo.targetId; }
    finally { await session.detach(); }
  }
  async function targetPage(id) {
    const browser=context.browser();
    if(!browser?.isConnected()) throw new Error('无法确认 Chrome 实例。');
    for(const page of context.pages()) if(await pageId(page)===id) return page;
    // A local page cache miss, navigation, or disconnected session does not
    // prove target destruction. Ask the actual browser before releasing a slot.
    const session=await browser.newBrowserCDPSession();
    try {
      const {targetInfos}=await session.send('Target.getTargets');
      if(!browser.isConnected() || targetInfos.some(info=>info.targetId===id))
        throw new Error('无法确认原标签页状态。');
      return null;
    } finally { await session.detach(); }
  }
  return {epoch,pageId:page=>bounded(pageId(page)),targetPage:id=>bounded(targetPage(id))};
}

export class TabCapacity extends Error {
  constructor(rows) {
    super('标签页容量或归属待核实。请用 browser_tabs 检查原任务，补下载或在原窗口保存并手动结束旧会话后恢复。');
    this.blockers=rows.map(row=>row.job_id);
  }
}

export class TabSlots {
  constructor(db,verify,pristine) {
    this.pristine=pristine;
    this.db=db;
    this.verify=verify;
  }
  async locate(context,row) {
    if(!row.target || context.epoch!==row.epoch) return;
    let page;
    try { page=await context.targetPage(row.target); }
    catch(error) {
      console.warn('无法核实标签页，保留登记',row.kind,row.slot,error.name);
      return;
    }
    if(page===null) this.db.releaseGone(row);
    return page;
  }
  async retire(context,row,page,candidateUrl=null,receipts=null) {
    const endDraw=Boolean(receipts);
    const candidate=candidateUrl!==null;
    if(!page || row.phase!=='bound' || context.epoch!==row.epoch) return false;
    if(!candidate && (row.active || this.db.tabHold(row,endDraw))) return false;
    let verified;
    try {
      // verify returns the URL it confirmed, which may be a delayed draw save.
      if(!candidate) verified=await this.verify(page,this.db.get(row.job_id),receipts,row);
      if(await context.pageId(page)!==row.target || page.isClosed()) return false;
      if(candidate && page.url()!==candidateUrl) return false;
      if(!candidate && (this.db.tabHold(row,endDraw) || page.url()!==verified)) return false;
      if(!this.db.tabPhase(row,'closing','正在确认原标签页已关闭')) return false;
      const stop=new AbortController();
      try {
        await Promise.race([page.close(),sleep(5000,null,{signal:stop.signal}).then(()=>{throw new Error('关闭超时');})]);
        if(await context.targetPage(row.target)===null) {
          const closing={...row,phase:'closing'};
          return candidate ? this.db.releaseGone(closing) : this.db.finishRetirement(closing);
        }
      } finally { stop.abort(); }
    } catch {
      // Readback failed before the closing transition: never infer a clean page.
      if(!candidate) this.db.tabPhase(row,'unknown','原页内容或身份校验失败，请在浏览器核对');
    }
    this.db.tabPhase({...row,phase:'closing'},'unknown','未能确认关闭，请在原窗口核对');
    return false;
  }
  async reconcile(context,kind,exceptKey) {
    for(const row of this.db.tabs(context.epoch,kind)) {
      const page=await this.locate(context,row);
      if(page && row.session_key!==exceptKey) await this.retire(context,row,page);
    }
  }
  async acquire(context,job,key,proof,url,owner) {
    const {epoch}=context;
    const rows=()=>this.db.tabs(epoch,job.kind);
    await this.reconcile(context,job.kind,key);
    const current=rows().find(row=>row.session_key===key);
    if(current) {
      const page=await this.locate(context,current);
      if(!page || current.phase!=='bound' || current.job_id!==owner) throw new TabCapacity(rows());
      // sessionPage checks the URL before focusing this target, including delayed draw saves.
      return {page,row:current};
    }
    // Before the ledger existed, the only evidence for a download was its
    // exact target + URL + content proof. Never adopt or auto-close that page.
    if(job.state==='download_queued' && proof?.tabId && !proof.epoch
      && !this.db.tabs(epoch).some(row=>row.target===proof.tabId)) {
      const page=await context.targetPage(proof.tabId);
      if(page && page.url()===url) return {page,row:{target:proof.tabId,legacy:true}};
      if(page!==null) throw new Error('原标签页已变化，无法安全补下载。');
    }
    if(proof && !proof.resumable) throw new Error('原会话标签页已关闭，无法接续。请使用新的会话名。');
    let row=this.db.reserveTab(epoch,job.kind,key,job.id);
    if(!row) throw new TabCapacity(rows());
    let page;
    try {
      page=await context.newPage();
      context.preservePage?.(page);
      row=this.db.bindTab(row,await context.pageId(page));
    } catch(error) {
      this.db.tabPhase(row,'unknown','未确认新页身份；请核对原窗口，必要时保存后结束专用实例');
      if(error?.constructor===Error && !error.message.includes('\n') && /[\u4e00-\u9fff]/.test(error.message)) throw error;
      throw new Error('创建新标签页或读取页面身份失败。',{cause:error});
    }
    this.candidate={context,row,page,url,recovery:job.state==='download_queued'};
    try {
      await page.goto(url,{waitUntil:'domcontentloaded',timeout:20000});
    } catch(error) {
      if(error?.constructor===Error && !error.message.includes('\n') && /[\u4e00-\u9fff]/.test(error.message)) throw error;
      const timedOut=error?.name==='TimeoutError' || /timeout/i.test(error?.message ?? '');
      throw new Error(timedOut ? '打开目标网页超时（20s），请检查网络或代理连接。' : '打开目标网页失败，页面导航未完成。',{cause:error});
    }
    this.candidate.navigated=true;
    return {page,row};
  }
  async finish(context,job) {
    const candidate=this.candidate;
    this.candidate=undefined;
    const state=this.db.get(job.id).state;
    // A retry carries an old receipt, so its job stays uncertain on failure.
    // Only the newly allocated, still-empty page is eligible for rollback.
    const retryInit=state==='uncertain' && candidate?.recovery && !candidate.accepted;
    if(candidate && candidate.row.job_id===job.id && (state==='blocked' || retryInit)) {
      const {row,page,url}=candidate;
      const expected=page.url();
      let clean=!candidate.navigated && expected==='about:blank';
      if(expected===url) {
        try { clean=await this.pristine(page,job,candidate.baseline,{allowUnrendered:!retryInit}); }
        catch(error) { console.warn('候选页内容无法核实，保留页面',row.kind,row.slot,error.name); }
      }
      if(clean && await this.retire(candidate.context,row,page,expected)) return;
      if(!retryInit || page.url()!==url) this.db.tabPhase(row,'unknown','候选页初始化未完成，请人工核实');
    }
    if(context && state==='complete') await this.reconcile(context,job.kind);
  }
  async guardClose(context) {
    for(const {target} of this.db.legacyPending()) {
      if(!target || await context.targetPage(target)!==null) throw new Error('历史任务仍待核对，不能关闭 Chrome。');
    }
    for(const row of this.db.tabs(context.epoch)) {
      const page=await this.locate(context,row);
      if(page===null) continue;
      if(!page || this.db.tabHold(row)) throw new Error('存在受保护或待核实的标签页，请先用 browser_tabs 核对。');
      await this.verify(page,this.db.get(row.job_id),undefined,row);
    }
  }
}
