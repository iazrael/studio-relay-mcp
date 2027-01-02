import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {JobQueue} from '../src/queue.mjs';
import {resolveJobPlan} from '../src/config.mjs';
import {availableActions,performAction} from '../src/queue-actions.mjs';
import {taskDetail,listTasks} from '../src/task-view.mjs';
import {config} from './fixture.mjs';
import {launchDouble} from './double.mjs';
import {setTimeout as sleep} from 'node:timers/promises';

test('never submitted retry is atomic, keeps old row and exact args/plan, survives restart; unknown or paused cannot re-submit',async t=>{
  const home=await mkdtemp(join(tmpdir(),'studio-retry-'));
  let q=new JobQueue(home,config,()=>assert.fail('must not launch provider'));
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  // Never let the mock worker consume fixtures; this checks real queue/store
  // mutation + scheduling boundary, separately from browser/provider generation.
  q.schedule=()=>{};
  const seed=(id,status,result=null)=>{
    const args={request_id:id,prompt:'original prompt',session:'test-session'};
    q.db.submit('draw',args,()=>resolveJobPlan(q.config,'draw',args));q.db.set(id,status,result);
  };
  seed('never','blocked',{timings_ms:{prepare:3}});
  seed('unknown','uncertain',{pending:{lease:'private'}});
  seed('anomalous','blocked',{browserResult:{proof:true}});
  assert.ok(availableActions(q.db.get('never'),q).includes('resubmit'));
  assert.ok(!availableActions(q.db.get('unknown'),q).includes('resubmit'));
  assert.ok(!availableActions(q.db.get('anomalous'),q).includes('resubmit'));
  q.paused.set('AI Studio','fixture paused');
  assert.ok(!availableActions(q.db.get('never'),q).includes('resubmit'));
  await assert.rejects(performAction(q,'never','resubmit'));
  q.paused.clear();
  const old=q.db.get('never');
  const [a,b]=await Promise.allSettled([performAction(q,'never','resubmit'),performAction(q,'never','resubmit')]);
  assert.equal(a.status,'fulfilled');assert.equal(b.status,'rejected');const id=a.value.replacementId;
  assert.equal(q.db.get('never').state,'blocked');assert.deepEqual(q.db.get('never'),old);
  const fresh=q.db.get(id);
  assert.equal(fresh.state,'queued');assert.deepEqual(JSON.parse(fresh.args),{...JSON.parse(old.args),request_id:id});
  assert.equal(fresh.plan,old.plan);
  assert.equal(taskDetail(q,'never').recovery,'history');
  assert.equal(taskDetail(q,'never').replacementId,id);
  assert.equal(taskDetail(q,id).retryRootId,'never');
  assert.equal(taskDetail(q,id).previousRequestId,'never');
  assert.equal(listTasks(q.db.db,{class:'history'}).tasks[0].id,'never');
  assert.ok(!listTasks(q.db.db,{class:'resubmit'}).tasks.some(x=>x.id==='never'));
  await q.close();q=new JobQueue(home,config,()=>assert.fail('no provider'));q.schedule=()=>{};
  assert.equal(q.db.get(id).state,'held');
  assert.equal(taskDetail(q,'never').replacementId,id);
  await assert.rejects(performAction(q,'never','resubmit'));
});

test('plan changed or preceding hold rolls back new row and leaves original retryable; no orphaned replacement',async t=>{
  const home=await mkdtemp(join(tmpdir(),'studio-retry-changed-'));
  const q=new JobQueue(home,config,()=>assert.fail('must not launch provider'));q.schedule=()=>{};
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  const args={request_id:'old',prompt:'original prompt'};
  q.db.submit('draw',args,()=>({...resolveJobPlan(config,'draw',args),timeoutMs:1}));
  q.db.set('old','blocked');
  await assert.rejects(performAction(q,'old','resubmit'),/生成计划已变化/);
  assert.equal(listTasks(q.db.db,{}).total,1);
  assert.equal(taskDetail(q,'old').replacementId,undefined);
  assert.ok(availableActions(q.db.get('old'),q).includes('resubmit'));
});

test('genuine queue through local provider double: retry crosses submit boundary once and produces the new-id artifact',async t=>{
  const home=await mkdtemp(join(tmpdir(),'studio-retry-click-'));
  const q=new JobQueue(home,config,launchDouble);
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  const args={request_id:'old',prompt:'A green forest',session:'original-session',references:[]};
  q.db.submit('draw',args,()=>resolveJobPlan(config,'draw',args));q.db.set('old','blocked');
  const {replacementId:id}=await performAction(q,'old','resubmit');
  await assert.rejects(performAction(q,'old','resubmit'));
  for(let i=0;i<200&&!['complete','blocked','uncertain'].includes(q.status(id).status);i++)await sleep(25);
  const result=q.status(id);assert.equal(result.status,'complete',result.error);
  assert.match(result.result.path,new RegExp(id+'\\.(png|jpg|webp)$'));
  const clicks=(await readFile(join(home,'clicks.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(clicks.length,1);assert.equal(clicks[0].input,args.prompt);
});

test('job blocked before a later same-session hold: tail retry remains unavailable and identifies the blocker',async t=>{
  const home=await mkdtemp(join(tmpdir(),'studio-retry-blocker-')),q=new JobQueue(home,config,()=>assert.fail('no provider'));
  q.schedule=()=>{};t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  const seed=(id,state)=>{const args={request_id:id,prompt:'x',session:'same'};q.db.submit('draw',args,()=>resolveJobPlan(config,'draw',args));q.db.set(id,state);};
  seed('blocked-before','blocked');seed('held-after','held');
  const detail=taskDetail(q,'blocked-before');
  assert.deepEqual(detail.actions,[]);assert.deepEqual(detail.blockingRequestIds,['held-after']);
  await assert.rejects(performAction(q,'blocked-before','resubmit'));
  assert.equal(listTasks(q.db.db,{class:'todo'}).total,2);
  assert.equal(listTasks(q.db.db,{}).total,2);
});
