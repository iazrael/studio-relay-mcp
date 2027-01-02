import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startHttp} from './http-fixture.mjs';
const LONG_PROMPT='长'.repeat(700),SECRET_EPOCH='epoch-secret-abc',CAP_SECRET='cap-secret-xyz',FILLER_COUNT=2010;
async function seedTaskDb(root) {  mkdirSync(root, { recursive: true });
  const store = {db:new DatabaseSync(join(root,'relay.sqlite'))};
  const insertJob = store.db.prepare(
    "INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)",
  );
  const job = (id, kind, args, plan, state, result, error, created) =>
    insertJob.run(id, kind, JSON.stringify(args), JSON.stringify(plan), state,
      result === null ? null : JSON.stringify(result), error, created);

  // 旧待核对任务：created 最早，默认列表（前 2000）取不到，只能靠筛选/搜索直达
  job('t-review-noproof', 'flow_video',
    { request_id: 't-review-noproof', prompt: '无凭证视频', aspect_ratio: '9:16', duration_seconds: 8 },
    { options: { aspect_ratio: '9:16', duration: '8' }, timeoutMs: 240000 },
    'uncertain', null, '等待生成：中断后结果未知。', '2026-12-01T11:00:00.000Z');
  job('t-review-proof', 'draw',
    { request_id: 't-review-proof', prompt: LONG_PROMPT },
    { sessionKey: 'draw:named:ep1', modelId: 'gemini-nano-banana-3' },
    'uncertain',
    { browserResult: { resumable: 0, epoch: 'e2', tabId: 5, optionSnapshot: { unreadable: [] } } },
    '准备提交：点击后结果未确认。', '2026-12-01T12:00:00.000Z');
  // flow_video 有凭证但缺 clip_id：queue.canRetry 只要求有 browserResult，仍可补下载
  job('t-review-video', 'flow_video',
    { request_id: 't-review-video', prompt: '凭证缺 clip_id', aspect_ratio: '9:16', duration_seconds: 8 },
    { options: { aspect_ratio: '9:16', duration: '8' }, timeoutMs: 240000 },
    'uncertain', { browserResult: { epoch: 'e4', tabId: 8 } }, null, '2026-12-01T13:00:00.000Z');
  // flow_trim 的 proof.kind 必须等于任务 kind，且要有 scene_id 与 revision
  job('t-trim-bad', 'flow_trim',
    { request_id: 't-trim-bad', clip_id: 'c9', start_seconds: 0, end_seconds: 3 },
    { options: {} },
    'uncertain', { browserResult: { kind: 'flow_video', scene_id: 's1', revision: 'r1' } }, null, '2026-12-02T08:00:00.000Z');
  job('t-trim-good', 'flow_trim',
    { request_id: 't-trim-good', clip_id: 'c9', start_seconds: 0, end_seconds: 3 },
    { options: {} },
    'uncertain', { browserResult: { kind: 'flow_trim', scene_id: 's1', revision: 'r1' } }, null, '2026-12-02T09:00:00.000Z');

  job('t-blocked', 'draw',
    { request_id: 't-blocked', prompt: LONG_PROMPT },
    { sessionKey: 'draw:named:ep1', modelId: 'gemini-nano-banana-3' },
    'blocked', null, `${'校准检查：网页控件未完成，请检查当前页面。'.repeat(12)}（尾部证据）`, '2026-12-30T08:00:00.000Z');
  job('t-held', 'discuss',
    { request_id: 't-held', prompt: 'held 提示词', session: 'ep1-plot' },
    { sessionKey: 'discuss:named:ep1-plot', modelId: 'gemini-4-neon' },
    'held', null, '请先恢复同一会话中更早的任务。', '2026-12-30T09:00:00.000Z');
  // held 也可能因标签页容量挂起（queue.pump 的 TabCapacity 分支，retry=false）
  job('t-held-capacity', 'discuss',
    { request_id: 't-held-capacity', prompt: '容量挂起', session: 'ep1-plot' },
    { sessionKey: 'discuss:named:ep1-plot', modelId: 'gemini-4-neon' },
    'held', { capacity: ['blocker-9', 'blocker-8'] }, '标签页容量不足：仍有任务占用会话页。', '2026-12-30T09:30:00.000Z');
  job('t-download', 'tts',
    { request_id: 't-download', text: '下载失败台词' },
    { sessionKey: 'tts:model:gemini-3.8-flash-tts', modelId: 'gemini-3.8-flash-tts' },
    'download_held',
    { browserResult: { resumable: 1, epoch: 'e3', tabId: 7 }, capacity: [CAP_SECRET] },
    '下载产物：标签页容量不足，下载被挂起。', '2026-12-30T10:00:00.000Z');
  // download_queued 属进行中（补下载已排队，next() 会拾取），不是失败态
  job('t-dl-queued', 'tts',
    { request_id: 't-dl-queued', text: '补下载中台词' },
    { sessionKey: 'tts:model:gemini-3.8-flash-tts', modelId: 'gemini-3.8-flash-tts' },
    'download_queued',
    { browserResult: { resumable: 1, epoch: 'e5', tabId: 11 }, timings_ms: { recovery_ms: 10 } },
    null, '2026-12-30T10:30:00.000Z');
  job('t-complete', 'flow_video',
    { request_id: 't-complete', prompt: '完成视频', aspect_ratio: '9:16', duration_seconds: 8, model: 'veo-3.1-fast' },
    { options: { aspect_ratio: '9:16', duration: '8', model: 'veo-3.1-fast' }, timeoutMs: 240000 },
    'complete',
    { clip_id: 'clip-1', bytes: 1234, browserResult: { epoch: SECRET_EPOCH, tabId: 9, resumable: 1 }, timings_ms: { generate: 5 } },
    null, '2026-12-30T13:00:00.000Z');
  // 升级前未决任务：browserResult 存在但无 epoch，legacyPending 的动态分支应捕获
  job('t-legacy', 'draw',
    { request_id: 't-legacy', prompt: 'legacy' },
    { sessionKey: 'draw:named:legacy' },
    'submitted', { browserResult: { tabId: 3 } }, null, '2026-12-29T08:00:00.000Z');

  // 大量 filler：created 晚于旧待核对任务、早于 12-29，把旧任务挤出默认页
  store.db.exec('BEGIN');
  for (let i = 0; i < FILLER_COUNT; i += 1) {
    const id = `filler-${String(i).padStart(4, '0')}`;
    job(id, 'draw', { request_id: id, prompt: 'f' }, { sessionKey: 'draw:named:bulk' },
      'blocked', null, null, new Date(Date.UTC(2026, 11, 15, 0, i)).toISOString());
  }
  store.db.exec('COMMIT');

  const insertTab = store.db.prepare(
    'INSERT INTO studio_tabs(epoch,kind,slot,lease,session_key,target,phase,active,job_id,reason) VALUES(?,?,?,?,?,?,?,?,?,?)',
  );
  insertTab.run(SECRET_EPOCH, 'draw', 1, randomUUID(), 'draw:named:ep1', 'T1', 'bound', 1, 't-complete', null);
  insertTab.run('epoch-other', 'tts', 1, randomUUID(), 'tts:model:x', null, 'unknown', 0, 't-download', '上次开页或关闭中断，请人工核对原窗口');

  const dbPath = join(root, 'relay.sqlite');
  store.db.close();
  return { dbPath, bytes: await readFile(dbPath) };
}


test('owner task projection: pagination, recovery classification, proof redaction and slot visibility',async t=>{
  const home=await mkdtemp(join(tmpdir(),'studio-query-'));
  const c=await startHttp(home);
  t.after(async()=>{await c.close();await rm(home,{recursive:true,force:true});});
  await seedTaskDb(home); // synthetic fixture inserts into the owner's database, not via the consumer
  const call=async(name,args)=>{const r=await c.client.callTool({name,arguments:args});assert.equal(r.isError,false,JSON.stringify(r));return r.structuredContent;};
  const list=await call('job_list',{});
  assert.equal(list.total,2022);assert.equal(list.tasks.length,1000);assert.equal(list.truncated,true);
  assert.equal(list.tasks[0].id,'t-complete');
  assert.deepEqual(list.counts,{blocked:FILLER_COUNT+1,complete:1,download_held:1,download_queued:1,held:2,submitted:1,uncertain:5});
  assert.deepEqual(list.classCounts,{review:5,download:1,resubmit:FILLER_COUNT+1,resume:2,active:2,done:1});
  assert.ok(!JSON.stringify(list).includes(SECRET_EPOCH));assert.ok(!JSON.stringify(list).includes(CAP_SECRET));
  assert.equal(list.meta.source,'MCP');assert.equal(list.meta.serviceRunning,true);
  const found=await call('job_list',{class:'review',q:'NOPROOF'});
  assert.deepEqual(found.tasks.map(t=>t.id),['t-review-noproof']);
  const review=await call('job_list',{class:'review'});assert.equal(review.total,5);
  const page=await call('job_list',{limit:2,offset:2});assert.deepEqual(page.tasks.map(t=>t.id),list.tasks.slice(2,4).map(t=>t.id));
  for(const [id,retry] of [['t-review-proof',true],['t-review-noproof',false],['t-review-video',true],['t-trim-good',true],['t-trim-bad',false]]){
    const {job}=await call('job_detail',{request_id:id});assert.equal(job.downloadRetryable,retry);assert.equal(job.result,null);
  }
  const held=(await call('job_detail',{request_id:'t-held-capacity'})).job;
  assert.deepEqual(held.blockingRequestIds,['t-held','blocker-9','blocker-8']);assert.match(held.recoveryHint,/不会自动恢复/);
  const complete=(await call('job_detail',{request_id:'t-complete'})).job;
  assert.equal(complete.result.clip_id,'clip-1');assert.equal(complete.result.timings_ms.generate,5);
  assert.equal(complete.slots[0].instance,hashEpoch(SECRET_EPOCH));assert.equal(complete.slots[0].jobState,'complete');
  assert.ok(!JSON.stringify(complete).includes(SECRET_EPOCH));assert.equal(complete.result.browserResult.tabId,undefined);
  const tabs=await call('browser_tabs',{});assert.equal(tabs.tabs.length,2);assert.ok(tabs.legacy.some(t=>t.request_id==='t-legacy'));
  assert.equal((await call('job_detail',{request_id:'not-a-job'})).job,null);
  assert.equal(await readFile(join(home,'clicks.jsonl'),'utf8').catch(e=>e.code),'ENOENT');
});
const hashEpoch=s=>createHash('sha256').update(s).digest('hex').slice(0,12);
