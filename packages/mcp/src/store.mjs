import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, openSync, readFileSync, writeFileSync, closeSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

function lockHolderInfo(file) {
  try {
    const raw = readFileSync(file, 'utf8').trim();
    if (!/^[1-9]\d*$/.test(raw)) return '';
    const pid = Number(raw);
    if (!Number.isSafeInteger(pid) || pid > 2147483647) return '';
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err?.code === 'ESRCH') return `（锁文件记录 PID ${pid} 已不存在，可能为上次异常退出残留）`;
      if (err?.code !== 'EPERM') return '';
    }
    let detail = '';
    try {
      detail = execFileSync('ps', ['-p', String(pid), '-o', 'lstart=,comm='], {
        encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'],
      }).trim().replace(/\s+/g, ' ').slice(0, 140);
    } catch {}
    return detail ? `（持锁 PID ${pid} 运行中：${detail}）` : `（持锁 PID ${pid} 运行中）`;
  } catch {
    return '';
  }
}

export function acquire(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, 'server.lock');
  let fd;
  try { fd = openSync(file, 'wx', 0o600); }
  catch (err) {
    if (err.code !== 'EEXIST') throw err;
    throw new Error('实例已在运行或上次异常退出。确认原实例已停止后，再删除 .studio/server.lock。' + lockHolderInfo(file));
  }
  writeFileSync(fd, String(process.pid));
  closeSync(fd);
  return () => unlinkSync(file);
}
export class Store {
  constructor(root) {
    this.db = new DatabaseSync(join(root, 'relay.sqlite'));
    this.db.exec(`PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS jobs(
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, args TEXT NOT NULL, plan TEXT NOT NULL,
        state TEXT NOT NULL, result TEXT, error TEXT, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS job_retries(
        original_id TEXT PRIMARY KEY, retry_id TEXT NOT NULL UNIQUE, root_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(
        name TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE);
      -- One-time snapshot BEFORE startup recovery. Never infer legacy ownership
      -- from the absence of a slot later: a known target can legitimately vanish.
      CREATE TABLE IF NOT EXISTS legacy_tab_holds AS
        SELECT id FROM jobs WHERE kind IN ('discuss','draw','tts','lyria')
          AND state IN ('submitted','uncertain','download_queued','download_held')
          AND json_extract(result,'$.browserResult') IS NULL;
      CREATE TABLE IF NOT EXISTS studio_tabs(
        epoch TEXT NOT NULL, kind TEXT NOT NULL, slot INTEGER NOT NULL CHECK(slot IN (1,2)),
        lease TEXT NOT NULL UNIQUE, session_key TEXT NOT NULL, target TEXT,
        phase TEXT NOT NULL CHECK(phase IN ('reserved','bound','unknown','closing')),
        active INTEGER NOT NULL DEFAULT 0, job_id TEXT NOT NULL, reason TEXT,
        PRIMARY KEY(epoch,kind,slot), UNIQUE(epoch,target), UNIQUE(epoch,kind,session_key));
      UPDATE studio_tabs SET phase='unknown',reason='上次开页或关闭中断，请人工核对原窗口'
        WHERE phase IN ('reserved','closing') OR (phase='bound' AND job_id IN
          (SELECT id FROM jobs WHERE state='preparing'));
      -- Opening the DB for status/inspection must not authorise a previous process's work.
      UPDATE jobs SET state=CASE state WHEN 'queued' THEN 'held' ELSE 'download_held' END
        WHERE state IN ('queued','download_queued');
      UPDATE jobs SET state='blocked', error='上次中断发生在点击之前；请人工检查页面，再用新请求编号提交。' WHERE state='preparing';
      UPDATE jobs SET state='uncertain', error='上次中断发生在点击边界之后；不要重发，请在网页核对。' WHERE state='submitted';`);
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result=fn();
      this.db.exec('COMMIT');
      return result;
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
  }
  tabs(epoch=null,kind=null) {
    return this.db.prepare(`SELECT * FROM studio_tabs WHERE (? IS NULL OR epoch=?)
      AND (? IS NULL OR kind=?) ORDER BY epoch,kind,slot`).all(epoch,epoch,kind,kind);
  }
  reserveTab(epoch,kind,key,id) {
    return this.transaction(()=>{
      const rows=this.tabs(epoch,kind);
      const slot=[1,2].find(n=>!rows.some(row=>row.slot===n));
      if(!slot || rows.some(row=>row.session_key===key)) return;
      const lease=randomUUID();
      this.db.prepare(`INSERT INTO studio_tabs(epoch,kind,slot,lease,session_key,phase,job_id)
        VALUES(?,?,?,?,?,'reserved',?)`).run(epoch,kind,slot,lease,key,id);
      return this.db.prepare('SELECT * FROM studio_tabs WHERE lease=?').get(lease);
    });
  }
  bindTab(row,target) {
    if(!target || this.db.prepare("UPDATE studio_tabs SET phase='bound', target=? WHERE lease=? AND phase='reserved'")
      .run(target,row.lease).changes!==1) throw new Error('标签页预留失效，未提交。');
    return {...row,target,phase:'bound'};
  }
  tabPhase(row,phase,reason=null) {
    return this.db.prepare('UPDATE studio_tabs SET phase=?,reason=? WHERE lease=? AND phase=? AND target IS ?')
      .run(phase,reason,row.lease,row.phase,row.target).changes===1;
  }
  releaseInstance(epoch) {
    this.db.prepare('DELETE FROM studio_tabs WHERE epoch=?').run(epoch);
  }
  releaseGone(row) {
    return !!row.target && this.db.prepare('DELETE FROM studio_tabs WHERE lease=? AND target=? AND phase=?')
      .run(row.lease,row.target,row.phase).changes===1;
  }
  finishRetirement(row) {
    // Only our own verified, intentional close may end a default model session.
    // A missing target after disconnect or manual closure is NOT this evidence.
    return this.transaction(()=>{
      if(!this.releaseGone(row)) return false;
      if(row.session_key.startsWith(row.kind+':model:')) {
        this.db.prepare(`UPDATE jobs SET result=json_set(result,'$.browserResult.retired',json('true'))
          WHERE id=? AND state='complete' AND json_extract(result,'$.browserResult.resumable')=0
          AND json_extract(result,'$.browserResult.epoch')=? AND json_extract(result,'$.browserResult.tabId')=?`)
          .run(row.job_id,row.epoch,row.target);
      }
      return true;
    });
  }
  // The serial worker never points a lease at a later job before its predecessor
  // completes. Neither restart nor a write to jobs.result erases this association.
  submitTab(row,id,recovery=false,pending) {
    this.transaction(()=>{
      const job=this.get(id);
      if(job?.state!==(recovery?'submitted':'preparing') || job.kind!==row.kind ||
        JSON.parse(job.plan).sessionKey!==row.session_key) throw new Error('标签页任务状态不一致。');
      if(recovery) {
        if(row.job_id!==id || !this.tabs(row.epoch,row.kind).some(t=>t.lease===row.lease && t.target===row.target && t.phase==='bound' && t.job_id===id))
          throw new Error('原标签页绑定失效，无法恢复。');
        return;
      }
      this.db.prepare('UPDATE studio_tabs SET active=0 WHERE epoch=? AND kind=?').run(row.epoch,row.kind);
      const update=this.db.prepare(`UPDATE studio_tabs SET active=1,job_id=? WHERE lease=? AND target=?
        AND epoch=? AND kind=? AND session_key=? AND phase='bound' AND job_id=?`)
        .run(id,row.lease,row.target,row.epoch,row.kind,row.session_key,row.job_id);
      if(update.changes!==1) throw new Error('标签页绑定失效，未提交。');
      this.set(id,'submitted',pending?{pending}:null);
    });
  }
  markRerun(row,id) {
    const changed=this.db.prepare(`UPDATE jobs SET result=json_set(COALESCE(result,'{}'),'$.rerun',1)
      WHERE id=? AND state='submitted' AND (result IS NULL OR (json_extract(result,'$.pending') IS NOT NULL AND json_extract(result,'$.rerun') IS NULL)) AND EXISTS
      (SELECT 1 FROM studio_tabs WHERE lease=? AND target=? AND phase='bound' AND active=1 AND job_id=?)`)
      .run(id,row.lease,row.target,id).changes;
    if(changed!==1) throw new Error('无法确认当前轮的重试资格，已停止。');
  }
  drawReceipts(row) {
    return this.db.prepare(`SELECT id,args,result FROM jobs WHERE kind='draw' AND state='complete'
      AND json_extract(plan,'$.sessionKey')=? AND json_extract(result,'$.browserResult.epoch')=?
      AND json_extract(result,'$.browserResult.tabId')=? ORDER BY rowid`).all(row.session_key,row.epoch,row.target);
  }
  tabHold(row,endDraw=false) {
    if(row.phase!=='bound') return row.reason ?? '等待核实标签页';
    const job=this.get(row.job_id);
    if(job?.state!=='complete') return '原任务未完成，请核对原编号或补下载';
    const proof=JSON.parse(job.result ?? '{}').browserResult;
    if(!proof) return '缺少原网页凭证';
    if(proof.optionSnapshot?.unreadable?.length)
      return '无法只读核对选项 '+proof.optionSnapshot.unreadable.join(', ')+'，请在原窗口保存并手动结束会话';
    if(!(endDraw && row.kind==='draw') && !proof.resumable && row.session_key.startsWith(row.kind+':named:')) return '具名会话不能重开，请在原浏览器保存并手动结束';
    const queued=this.db.prepare(`SELECT id FROM jobs WHERE kind=? AND json_extract(plan,'$.sessionKey')=?
      AND state IN ('queued','held','preparing','submitted','uncertain','download_queued','download_held') LIMIT 1`)
      .get(row.kind,row.session_key);
    if(queued) return '仍有依赖此页的任务：'+queued.id;
  }
  legacyPending() {
    return this.db.prepare(`SELECT id,kind,json_extract(result,'$.browserResult.tabId') AS target FROM jobs
      WHERE kind IN ('draw','tts','lyria','discuss') AND state IN ('uncertain','download_held','download_queued','submitted')
      AND (id IN (SELECT id FROM legacy_tab_holds) OR (json_extract(result,'$.browserResult') IS NOT NULL
        AND json_extract(result,'$.browserResult.epoch') IS NULL))`).all();
  }
  tabDiagnostics() {
    const legacy=this.legacyPending().map(({id,kind})=>({request_id:id,tool:kind,reason:'升级前未决任务，请在原独立 Chrome 人工核对'}));
    return {legacy,tabs:this.tabs().map(row=>({
      instance:createHash('sha256').update(row.epoch).digest('hex').slice(0,12),
      ...(this.retryLink(row.job_id)?.retryRootId?{retryRootId:this.retryLink(row.job_id).retryRootId}:{}),
      tool:row.kind,slot:row.slot,phase:row.phase,active:Boolean(row.active),request_id:row.job_id,
      state:this.get(row.job_id)?.state,
      reason:this.tabHold(row) ?? (row.active?'当前活跃页，仅在后续提交后可自动退休':'关闭前仍需校验原页')
    }))};
  }
  get(id) { return this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id); }
  retryLink(id) {
    return this.db.prepare(`SELECT outgoing.retry_id AS replacementId,
      incoming.original_id AS previousRequestId,incoming.root_id AS retryRootId
      FROM jobs j LEFT JOIN job_retries outgoing ON outgoing.original_id=j.id
      LEFT JOIN job_retries incoming ON incoming.retry_id=j.id WHERE j.id=?`).get(id);
  }
  linkRetry(originalId,retryId){
    const prior=this.retryLink(originalId);
    this.db.prepare('INSERT INTO job_retries(original_id,retry_id,root_id) VALUES(?,?,?)')
      .run(originalId,retryId,prior?.retryRootId??originalId);
  }
  close() { this.db.close(); }
  submit(kind, args, preparePlan) {
    const id = args.request_id;
    const body = JSON.stringify(args);
    const prev = this.get(id);
    if (prev) {
      if (prev.kind !== kind || prev.args !== body) throw new Error('此 request_id 已用于不同参数。');
      return prev;
    }
    const plan=JSON.stringify(preparePlan());
    this.db.prepare("INSERT INTO jobs VALUES(?,?,?,?,'queued',NULL,NULL,?)").run(id,kind,body,plan,new Date().toISOString());
    return this.get(id);
  }
  next() { return this.db.prepare("SELECT * FROM jobs WHERE state IN ('queued','download_queued') ORDER BY state='download_queued' DESC, rowid LIMIT 1").get(); }
  set(id, state, result = null, error = null) {
    const next=result===null ? null : JSON.stringify(result);
    this.db.prepare(`UPDATE jobs SET state=?, result=CASE WHEN json_extract(result,'$.rerun')=1
      THEN json_set(COALESCE(?,'{}'),'$.rerun',1) ELSE ? END, error=? WHERE id=?`).run(state,next,next,error,id);
  }
  session(name) { return this.db.prepare('SELECT url FROM sessions WHERE name=?').get(name)?.url; }
  saveSession(name, url) {
    this.db.prepare('INSERT INTO sessions VALUES(?,?) ON CONFLICT(name) DO UPDATE SET url=excluded.url').run(name,url);
  }
  earlierHold(kind,key,id) {
    if (!key) return;
    return this.db.prepare(`SELECT id FROM jobs WHERE kind=? AND state IN ('held','download_held')
      AND json_extract(plan,'$.sessionKey')=? AND rowid<COALESCE((SELECT rowid FROM jobs WHERE id=?),9223372036854775807)
      ORDER BY rowid LIMIT 1`).get(kind,key,id);
  }
  checkSessionOrder(kind,key,id) {
    const prior=this.earlierHold(kind,key,id);
    if(prior) throw new Error('请先恢复同一会话中更早的任务：'+prior.id+'。');
  }
  latestSessionJob(kind,key,name,id) {
    return this.db.prepare(`SELECT * FROM jobs WHERE kind=? AND id<>?
      AND (json_extract(plan,'$.sessionKey')=? OR (kind='discuss' AND json_extract(plan,'$.sessionKey') IS NULL AND json_extract(args,'$.session')=?))
      AND state IN ('submitted','complete','uncertain','download_queued','download_held') ORDER BY rowid DESC LIMIT 1`).get(kind,id,key,name ?? null);
  }
}
