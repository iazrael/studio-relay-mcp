import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,writeFileSync,mkdirSync,readFileSync,readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { production,videoBatch,syncVideoIds,ledger } from '../tools/production.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'production-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'card.png');
  writeFileSync(file,'picture');
  const plan={episode:'ep03',steps:[
    {shot:'cast',tool:'draw',role:'card',args:{session:'s',prompt:'host'}},
    {shot:'s01',tool:'draw',role:'character',card:'cast',args:{session:'s',prompt:'host smiles'}}]};
  const run=(call,mode='run')=>production(plan,dir,mode,call);
  const complete=id=>({job_id:id,kind:'draw',status:'complete',result:{path:file,bytes:7}});
  return {run,plan,complete,file};
}

test('暂停保留阻塞信息，只在明确续跑时恢复一次，不执行依赖镜头',async t=>{
  const {run}=fixture(t);
  const calls=[];
  const call=async(name,args)=>{
    calls.push(name);
    return {kind:'draw',job_id:args.request_id,status:'paused',blocking_request_ids:['other'],resume_action:'submit_same_request'};
  };
  const [row]=await run(call);
  assert.deepEqual(row.job.blocking_request_ids,['other']);
  await run(call,'resume');
  assert.deepEqual(calls,['draw','job_status','draw']);
});

test('审核绑定实际文件，同一镜头可使用垫图，变更内容禁止继续',async t=>{
  const {run,plan,complete,file}=fixture(t);
  const calls=[];
  const call=async(name,args)=>{calls.push([name,args]);return complete(args.request_id);};
  const [row]=await run(call);
  assert.equal(calls.length,1);
  plan.steps[0].approved_sha256=row.sha256;
  plan.steps[1].args.session='new';
  const rows=await run(call,'resume');
  assert.deepEqual(calls.at(-1)[1].reference_jobs,['ep03-draw-cast-a01']);
  assert.equal(rows[1].video_id,'ep03-video-s01-a01');
  writeFileSync(file,'changed');
  await assert.rejects(run(call,'resume'),/指纹/);
});

test('超时保留原状态，未知任务禁止重发，预检拒绝丢失的角色卡',async t=>{
  const {run,plan}=fixture(t);
  plan.steps[0].timeout_ms=1;
  const [row]=await run(async(name,args)=>{
    await new Promise(resolve=>setTimeout(resolve,5));
    return {kind:'draw',job_id:args.request_id,status:'submitted'};
  });
  assert.equal(row.job.status,'submitted');
  assert.equal(row.driver_error,'timeout');
  plan.steps[1].card='missing';
  await assert.rejects(run(()=>assert.fail()),/角色卡/);
});

test('同会话更换角色卡版本后不能沿用已审核的旧图',async t=>{
  const {run,plan,complete}=fixture(t);
  const call=async(name,args)=>{
    if(name==='job_status') assert.equal(args.expected_studio.args.prompt,'host');
    return complete(args.request_id);
  };
  plan.steps[0].approved_sha256=(await run(call))[0].sha256;
  await run(call,'resume');
  plan.steps[0].attempt=2;
  await assert.rejects(run(()=>assert.fail(),'resume'),/参数变化/);
});

test('配音缺目标时长拒绝执行，视频错用首帧时零提交',async t=>{
  const {run,plan,file}=fixture(t);
  plan.steps.unshift({tool:'tts',shot:'voice',args:{text:'voice'}});
  await assert.rejects(run(()=>assert.fail()),/target_seconds/);
  const dir=join(file,'..');
  writeFileSync(join(dir,'project.json'),JSON.stringify({shots:[{flow:{request_id:'s01',start_frame:'card.png'}}]}));
  await assert.rejects(videoBatch(dir,[{video_id:'s01',review:'approved',sha256:'bad'}],()=>assert.fail()),/首帧/);
});

// 2026-12-16 第六期：静帧缓推/封面底图是合法的 production 步骤（有 video_id 无 flow），
// 不应再要求全部 video_id 被 flow 消化；flow 镜仍须逐一对上已审核首帧。
test('无 flow 的静帧步骤不阻塞视频批次，flow 镜仍校验首帧',async t=>{
  const {file}=fixture(t);
  const dir=join(file,'..');
  const sha=createHash('sha256').update('picture').digest('hex');
  const rows=[
    {shot:'s01',video_id:'s01',review:'approved',sha256:sha},
    {shot:'h03',video_id:'h03',review:'approved',sha256:'still'},
  ];
  writeFileSync(join(dir,'project.json'),JSON.stringify({shots:[
    {id:'s01',flow:{request_id:'s01',start_frame:'card.png'}},
  ]}));
  // 静帧 h03 未被 flow 消化：不再报“视频镜头清单不完整”，而是进入后续 preflight
  await assert.rejects(videoBatch(dir,rows,()=>assert.fail()),
    err=>{assert.doesNotMatch(String(err.message),/视频镜头清单不完整/);return true;});
  // flow 镜编号错配仍然拒绝
  writeFileSync(join(dir,'project.json'),JSON.stringify({shots:[
    {id:'s01',flow:{request_id:'h03',start_frame:'card.png'}},
  ]}));
  await assert.rejects(videoBatch(dir,rows,()=>assert.fail()),/视频编号或首帧/);
});

test('托管浏览器每步使用独立会话，跨审核的人物图绑定原卡',async t=>{
  const {plan,complete,file}=fixture(t);
  const dir=join(file,'..');
  const calls=[];
  const call=async(name,args)=>{calls.push(args);return complete(args.request_id);};
  await assert.rejects(production(plan,dir,'run',call,true),/独立会话/);
  for(const step of plan.steps) delete step.args.session;
  plan.steps[0].approved_sha256=(await production(plan,dir,'run',call,true))[0].sha256;
  await production(plan,dir,'resume',call,true);
  assert.notEqual(calls[0].session,calls.at(-1).session);
  assert.deepEqual(calls.at(-1).reference_jobs,[calls[0].request_id]);
});

test('两镜互换视频编号和对应的首帧时不提交',async t=>{
  const {file,run,plan,complete}=fixture(t);
  const dir=join(file,'..');
  const call=async(name,args)=>complete(args.request_id);
  const [card]=await run(call);
  plan.steps[0].approved_sha256=card.sha256;
  plan.steps[1].approved_sha256=card.sha256;
  plan.steps.push({...plan.steps[1],shot:'s02'});
  const rows=await run(call,'resume');
  const shots=rows.slice(1).map((row,i)=>({id:rows[2-i].shot,flow:{request_id:row.video_id,start_frame:'card.png'}}));
  writeFileSync(join(dir,'project.json'),JSON.stringify({shots}));
  await assert.rejects(videoBatch(dir,rows,()=>assert.fail()),/首帧/);
});

test('同步只改编号及来源，拒绝跳过未决请求并保留原工程',async t=>{
  const {plan,file}=fixture(t);
  const dir=join(file,'..'),project=join(dir,'project.json'),old='ep03-video-s01-a01';
  const original=JSON.stringify({shots:[{id:'s01',flow:{request_id:old,prompt:'hello'},source:'assets/'+old+'.mp4'}]});
  writeFileSync(project,original);
  mkdirSync(join(dir,'jobs'));
  writeFileSync(join(dir,'jobs',old+'.json'),JSON.stringify({args:{request_id:old}}));
  plan.steps[1].video_attempt=2;
  const sync=status=>syncVideoIds(plan,dir,async(name,input)=>{
    assert.equal(name,'job_status');
    assert.equal(input.expected_flow.request_id,old);
    return {job_id:old,kind:'flow_video',status};
  });
  await assert.rejects(sync('uncertain'),/未确认/);
  assert.equal(readFileSync(project,'utf8'),original);
  const [{next}]=await sync('blocked');
  assert.equal(next,'ep03-video-s01-a02');
  assert.deepEqual(JSON.parse(readFileSync(project)),JSON.parse(original.replaceAll(old,next)));
  assert.equal(readFileSync(join(dir,readdirSync(dir).find(n=>n.includes('before-sync'))),'utf8'),original);
  assert.deepEqual(await sync(),[]);
});

test('--continuous 越过独立步骤的审核，角色卡未审时仍停下',async t=>{
  const {plan,complete,file}=fixture(t);
  const dir=join(file,'..');
  plan.steps.push({shot:'s02',tool:'draw',role:'scene',args:{prompt:'空镜'}});
  const calls=[];
  const call=async(name,args)=>{calls.push(name==='draw'?args.request_id:null);return complete(args.request_id);};
  const [card]=await production(plan,dir,'run',call,false,true);
  assert.deepEqual(calls,['ep03-draw-cast-a01']);
  plan.steps[0].approved_sha256=card.sha256;
  const rest=await production(plan,dir,'resume',call,false,true);
  assert.deepEqual(calls.slice(1).filter(Boolean),['ep03-draw-s01-a01','ep03-draw-s02-a01']);
  assert.ok(rest.slice(1).every(row=>row.review==='required'));

  const plain=fixture(t);
  plain.plan.steps.push({shot:'s02',tool:'draw',role:'scene',args:{prompt:'空镜'}});
  const seen=[];
  const plainCall=async(name,args)=>{seen.push(name==='draw'?args.request_id:null);return plain.complete(args.request_id);};
  plain.plan.steps[0].approved_sha256=(await plain.run(plainCall))[0].sha256;
  await plain.run(plainCall,'resume');
  assert.deepEqual(seen.filter(Boolean),['ep03-draw-cast-a01','ep03-draw-s01-a01']);
});

test('ledger 只读汇总本期原号，按工具对账并缩短截图路径',t=>{
  const home=mkdtempSync(join(tmpdir(),'ledger-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const db=new DatabaseSync(join(home,'relay.sqlite'));
  db.exec('CREATE TABLE jobs(id TEXT PRIMARY KEY,kind TEXT NOT NULL,args TEXT NOT NULL,plan TEXT NOT NULL,state TEXT NOT NULL,result TEXT,error TEXT,created TEXT NOT NULL)');
  const insert=db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)');
  const created='2026-12-15T16:21:14.254Z', local=new Date(created).toLocaleString('sv-SE',{hour12:false}).slice(5);
  insert.run('ep03-draw-cast-a01','draw','{}','{}','complete',JSON.stringify({timings_ms:{prepare:1000,generate:32970}}),null,created);
  insert.run('ep03-draw-s01-a01','draw','{}','{}','blocked','{}',`${join(home,'debug','shot.png')}|x\n换行`,created);
  insert.run('ep03-tts-voice-a01','tts','{}','{}','uncertain','{}','等待生成',created);
  insert.run('ep04-draw-other-a01','draw','{}','{}','complete','{}',null,created);
  db.close();
  const text=ledger({episode:'ep03',steps:[{tool:'draw',shot:'cast',role:'card',args:{prompt:'host'}}]},home);
  assert.match(text,/共 3 个原号/);
  assert.doesNotMatch(text,/ep04-/);
  assert.match(text,new RegExp(`${local.replaceAll('.','\\.')} \\| 33\\.0 \\|`));
  assert.match(text,/\.studio\/debug\/shot\.png\\\|x 换行/);
  assert.match(text,/\| draw \| 1 \| 1 \| 0 \| 1 \| 0 \| 33\.0 \|/);
  assert.match(text,/\| tts \| 1 \| 0 \| 1 \| 0 \| 0 \| 0\.0 \|/);
});

test('本地视频台账丢失时仍查询原号，拒绝跳过未决生成',async t=>{
  const {plan,file}=fixture(t);
  const dir=join(file,'..'),old='ep03-video-s01-a01';
  plan.steps[1].video_attempt=2;
  writeFileSync(join(dir,'project.json'),JSON.stringify({shots:[{id:'s01',source:'assets/'+old+'.mp4',flow:{request_id:old}}]}));
  await assert.rejects(syncVideoIds(plan,dir,async(name,input)=>{
    assert.equal(name,'job_status');
    assert.equal(input.request_id,old);
    return {job_id:old,kind:'flow_video',status:'uncertain'};
  }),/未确认/);
});

test('槽位不足只释放已完成且后续不再接力的本期闲置会话，原号续跑',async t=>{
  for(const protect of ['active','reuse','none']) {
    const {run,plan,complete}=fixture(t);
    const [card]=await run((name,args)=>complete(args.request_id));
    plan.steps[0].approved_sha256=card.sha256;
    if(protect!=='reuse') plan.steps[1].args.session='next';
    const calls=[];
    const [_,shot]=await run(async(name,args)=>{
      calls.push(name);
      if(name==='browser_tabs') return {tabs:[{tool:'draw',state:'complete',phase:'bound',request_id:card.request_id,active:protect==='active'}]};
      if(name==='browser_release_draw') return {status:'released',request_id:args.request_id};
      if(name==='job_status'||calls.includes('browser_release_draw')) return complete(args.request_id);
      return {kind:'draw',job_id:args.request_id,status:'paused',pause_reason:'tab_capacity',
        resume_action:'submit_same_request',blocking_request_ids:[card.request_id]};
    });
    assert.equal(shot.job.status,protect==='none'?'complete':'paused');
    assert.equal(calls.includes('browser_release_draw'),protect==='none');
  }
});
