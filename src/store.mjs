import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, openSync, writeFileSync, closeSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export function acquire(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = join(root, 'server.lock');
  let fd;
  try { fd = openSync(file, 'wx', 0o600); }
  catch (err) {
    if (err.code !== 'EEXIST') throw err;
    throw new Error('实例已在运行或上次异常退出。确认原实例已停止后，再删除 .studio/server.lock。');
  }
  writeFileSync(fd, String(process.pid));
  closeSync(fd);
  return () => unlinkSync(file);
}
export class Store {
  constructor(root) {
    this.db = new DatabaseSync(join(root, 'relay.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS jobs(
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, args TEXT NOT NULL, plan TEXT NOT NULL,
        state TEXT NOT NULL, result TEXT, error TEXT, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(
        name TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE);
      -- Opening the DB for status/inspection must not authorise a previous process's work.
      UPDATE jobs SET state=CASE state WHEN 'queued' THEN 'held' ELSE 'download_held' END
        WHERE state IN ('queued','download_queued');
      UPDATE jobs SET state='blocked', error='上次中断发生在点击之前；请人工检查页面，再用新请求编号提交。' WHERE state='preparing';
      UPDATE jobs SET state='uncertain', error='上次中断发生在点击边界之后；不要重发，请在网页核对。' WHERE state='submitted';`);
  }
  get(id) { return this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id); }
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
    this.db.prepare('UPDATE jobs SET state=?, result=?, error=? WHERE id=?').run(state,result === null ? null : JSON.stringify(result),error,id);
  }
  session(name) { return this.db.prepare('SELECT url FROM sessions WHERE name=?').get(name)?.url; }
  saveSession(name, url) {
    this.db.prepare('INSERT INTO sessions VALUES(?,?) ON CONFLICT(name) DO UPDATE SET url=excluded.url').run(name,url);
  }
  checkSessionOrder(kind,key,id) {
    if (!key) return;
    const prior=this.db.prepare(`SELECT id FROM jobs WHERE kind=? AND state IN ('held','download_held')
      AND json_extract(plan,'$.sessionKey')=? AND rowid<COALESCE((SELECT rowid FROM jobs WHERE id=?),9223372036854775807)
      ORDER BY rowid LIMIT 1`).get(kind,key,id);
    if(prior) throw new Error('请先恢复同一会话中更早的任务：'+prior.id+'。');
  }
  latestSessionJob(kind,key,name,id) {
    return this.db.prepare(`SELECT * FROM jobs WHERE kind=? AND id<>?
      AND (json_extract(plan,'$.sessionKey')=? OR (kind='discuss' AND json_extract(plan,'$.sessionKey') IS NULL AND json_extract(args,'$.session')=?))
      AND state IN ('submitted','complete','uncertain','download_queued','download_held') ORDER BY rowid DESC LIMIT 1`).get(kind,id,key,name ?? null);
  }
}
