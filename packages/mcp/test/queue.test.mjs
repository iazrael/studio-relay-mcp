import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { JobQueue } from '../src/queue.mjs';
import { resolveJobPlan } from '../src/config.mjs';
import { Store } from '../src/store.mjs';
import { config } from './fixture.mjs';
import { launchDouble } from './double.mjs';

test('重启后排队任务使用入队时模型与思考等级；新任务使用新配置',async()=>{
  const home=await mkdtemp(join(tmpdir(),'studio-relay-queue-'));
  let queue;
  try {
    const old={...config,discuss:{...config.discuss,modelId:'gemini-4-carbon',thinking:'#thinking',thinkingLevel:'medium'}};
    const next={...config,discuss:{...config.discuss,modelId:'gemini-4-neon',thinking:'#thinking',thinkingLevel:'high'}};
    const input={request_id:'old',session:'old-session',prompt:'use pinned options after restart'};
    const store=new Store(home);
    try { store.submit('discuss',input,()=>resolveJobPlan(old,'discuss',input)); }
    finally { store.close(); }
    queue=new JobQueue(home,next,launchDouble);
    const replay=queue.submit('discuss',input);
    assert.equal(replay.effective.modelId,'gemini-4-carbon');
    assert.equal(replay.effective.thinkingLevel,'medium');
    const fresh=queue.submit('discuss',{request_id:'new',session:'new-session',prompt:'use new defaults'});
    assert.equal(fresh.effective.modelId,'gemini-4-neon');
    // 拟人化提交带来真实节奏的停顿，等待预算相应放宽。
    for (let i=0;i<400 && queue.status('new').status!=='complete';i++) await sleep(30);
    const a=queue.status('old'),b=queue.status('new');
    assert.equal(a.status,'complete',a.error);
    assert.equal(a.result.modelId,'gemini-4-carbon');
    assert.equal(a.result.thinkingLevel,'Medium');
    assert.equal(b.status,'complete',b.error);
    assert.equal(b.result.modelId,'gemini-4-neon');
    assert.equal(b.result.thinkingLevel,'High');
  } finally { await queue?.close(); await rm(home,{recursive:true,force:true}); }
});

test('同编号重复查询不重新解析配置，变化的调用参数仍拒绝',()=>{
  const root=mkdtemp(join(tmpdir(),'studio-relay-plan-'));
  return root.then(async home=>{
    const store=new Store(home);
    const input={request_id:'same',prompt:'keep'};
    try {
      const original=store.submit('lyria',input,()=>({modelId:'lyria-3.5'}));
      assert.equal(store.submit('lyria',input,()=>assert.fail('used new defaults')).plan,original.plan);
      assert.throws(()=>store.submit('lyria',{...input,model:'lyria-3-clip-preview'},()=>assert.fail('used new plan')),/不同参数/);
    } finally { store.close(); await rm(home,{recursive:true,force:true}); }
  });
});

async function awaitTerminal(queue,id) {
  for (let i=0;i<140;i++) {
    const status=queue.status(id);
    if (['complete','blocked','uncertain'].includes(status.status)) return status;
    await sleep(25);
  }
  assert.fail('task did not settle: '+id);
}

test('坏产物和下载超时不会阻塞本地队列，也不重发',async()=>{
  const home=await mkdtemp(join(tmpdir(),'studio-relay-transfer-'));
  const q=new JobQueue(home,{...config,downloadTimeoutMs:150},launchDouble);
  try {
    q.submit('lyria',{request_id:'damaged',prompt:'TRUNCATED_MP3'});
    q.submit('tts',{request_id:'stalled',prompt:'STALL_DOWNLOAD'});
    q.submit('tts',{request_id:'after',session:'another-speech',prompt:'valid'});
    assert.match((await awaitTerminal(q,'damaged')).error,/音频数据不完整/);
    assert.match((await awaitTerminal(q,'stalled')).error,/下载传输超时/);
    assert.equal((await awaitTerminal(q,'after')).status,'complete');
    assert.equal(q.submit('tts',{request_id:'stalled',prompt:'STALL_DOWNLOAD'}).status,'uncertain');
  } finally { await q.close(); await rm(home,{recursive:true,force:true}); }
});

test('点击后 Chrome 断线，下一单重连',async()=>{
  const home=await mkdtemp(join(tmpdir(),'studio-relay-browser-'));
  const q=new JobQueue(home,config,launchDouble);
  try {
    q.submit('lyria',{request_id:'disconnected',prompt:'DISCONNECT_AFTER_CLICK'});
    q.submit('lyria',{request_id:'after',session:'another-music',prompt:'next generation'});
    assert.equal((await awaitTerminal(q,'disconnected')).status,'uncertain');
    assert.equal((await awaitTerminal(q,'after')).status,'complete');
  } finally { await q.close(); await rm(home,{recursive:true,force:true}); }
});

test('Chrome 在任务之间保持打开；忙时拒绝关闭，显式关闭后可按需再开',async()=>{
  const home=await mkdtemp(join(tmpdir(),'studio-relay-keep-open-'));
  let opens=0,closes=0;
  const q=new JobQueue(home,config,async(...args)=>{
    opens++;
    const context=await launchDouble(...args);
    const close=context.close.bind(context);
    context.close=async()=>{ closes++; await close(); };
    return context;
  });
  try {
    assert.deepEqual(await q.closeBrowser(),{status:'already_closed'});
    const submit=id=>q.submit('discuss',{request_id:id,session:'stay-open',prompt:id});
    submit('keep-a');
    assert.throws(()=>q.closeBrowser(),/排队或运行/);
    assert.equal((await awaitTerminal(q,'keep-a')).status,'complete');
    submit('keep-b');
    assert.equal((await awaitTerminal(q,'keep-b')).status,'complete');
    assert.equal(opens,1);
    assert.equal(closes,0);
    assert.deepEqual(await q.closeBrowser(),{status:'closed'});
    assert.equal(closes,1);
    assert.deepEqual(await q.closeBrowser(),{status:'already_closed'});
    assert.equal(q.status('keep-b').status,'complete');
    submit('keep-c');
    assert.equal((await awaitTerminal(q,'keep-c')).status,'complete');
    assert.equal(opens,2);
  } finally { await q.close(); await rm(home,{recursive:true,force:true}); }
});

test('外部 Chrome 不会被默认关闭；明确选择才关闭整个实例',async()=>{
  const home=await mkdtemp(join(tmpdir(),'studio-relay-external-'));
  let external=0,normal=0;
  const q=new JobQueue(home,config,async(...args)=>{
    const context=await launchDouble(...args);
    const close=context.close.bind(context);
    context.closeExternal=async()=>{ external++; await close(); };
    context.close=async()=>{ normal++; await close(); };
    return context;
  });
  try {
    q.submit('discuss',{request_id:'external',session:'external',prompt:'external'});
    assert.equal((await awaitTerminal(q,'external')).status,'complete');
    await assert.rejects(q.closeBrowser(),/close_external/);
    assert.equal(external,0);
    await q.closeBrowser(true);
    assert.equal(external,1);
    assert.equal(normal,0);
  } finally { await q.close(); await rm(home,{recursive:true,force:true}); }
});

test('网页检查被关闭打断也释放实例锁',async()=>{
  const home=await mkdtemp(join(tmpdir(),'relay-close-'));
  const q=new JobQueue(home,config,launchDouble);
  let stop;
  q.studio.inspectFlow=()=>new Promise((_,reject)=>{stop=reject;});
  const pending=assert.rejects(q.inspectFlow('flow_preflight',{}),/检查中断/);
  const closing=q.close();
  await sleep(10);
  stop(new Error('检查中断'));
  await pending;
  await closing;
  await new JobQueue(home,config,launchDouble).close();
  await rm(home,{recursive:true,force:true});
});

test('重启后按原证据核对 Flow，丢失文件可补下载，绝不调用生成',async()=>{
  const home=await mkdtemp(join(tmpdir(),'relay-flow-'));
  try {
    const cfg={flow_video:{ui:'google-flow',calibrated:true,projectUrl:'https://flow.google.com/project/test'}};
    const db=new Store(home);
    const input={request_id:'test',model:'lite',duration_seconds:8,aspect_ratio:'9:16'};
    db.submit('flow_video',input,()=>resolveJobPlan(cfg,'flow_video',input));
    db.set('test','submitted',{browserResult:{tag:'marker'}});
    db.close();
    for(const download of [false,true]) {
      const q=new JobQueue(home,cfg,launchDouble);
      try {
        q.studio.run=()=>assert.fail('不应生成');
        q.studio.runFlowJob=async(job,args,plan,mark,stage,confirm,proof)=>{
          assert.equal(proof.tag,'marker');
          assert.equal(Boolean(proof.clip_id),download);
          confirm({...proof,clip_id:'same'});
          return {clip_id:'same',path:join(home,'missing.mp4')};
        };
        assert.equal(q.status('test',input).job_id,'test');
        assert.throws(()=>q.status('test',{...input,model:'other'}),/参数不匹配/);
        if(!download) assert.throws(()=>q.recoverFlow('test',true),/缺少/);
        await q.recoverFlow('test',download);
        await q.worker;
        assert.equal(q.status('test').status,'complete');
        assert.equal(q.status('test').result.browserResult,undefined);
        assert.equal(JSON.parse(q.db.get('test').result).browserResult.clip_id,'same');
      } finally {await q.close();}
    }
  } finally {await rm(home,{recursive:true,force:true});}
});

test('Flow 续图固定项目、素材和角色，拒绝未知任务或换角',async()=>{
  const home=await mkdtemp(join(tmpdir(),'flow-image-'));
  const flow_video={calibrated:true,ui:'google-flow',projectUrl:'https://flow.google.com/project/demo'};
  const q=new JobQueue(home,{flow_video},launchDouble);
  try {
    const input={request_id:'first',prompt:'rain',aspect_ratio:'9:16',character:'Ada'};
    q.submit('flow_image',input);
    q.db.set('first','complete',{image_id:'pic',character:'Ada'});
    const next={request_id:'next',previous_request_id:'first',prompt:'sun',aspect_ratio:'9:16'};
    assert.throws(()=>q.submit('flow_image',{...next,previous_request_id:'unknown'}),/已完成/);
    assert.throws(()=>q.submit('flow_image',{...next,character:'Bob'}),/角色/);
    q.submit('flow_image',next);
    const plan=JSON.parse(q.db.get('next').plan);
    assert.equal(plan.previousImage,'pic');
    assert.equal(plan.character,'Ada');
    flow_video.projectUrl+='_other';
    assert.throws(()=>q.submit('flow_image',{...next,request_id:'another'}),/变更/);
    q.db.set('next','blocked');
  } finally {await q.close();await rm(home,{recursive:true,force:true});}
});
