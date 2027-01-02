import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,writeFileSync,mkdirSync,readFileSync,readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,dirname } from 'node:path';
import {fixtureCall} from './production-fixture.mjs';
import {mockMcp,makeRecord} from './mcp-fixture.mjs';
import { createHash } from 'node:crypto';
import { production as runProduction,videoBatch as runVideoBatch,syncVideoIds, syncWorkbenchFields,ledger } from '../tools/production.mjs';
const production=(input,dir,mode,call,managed,continuous)=>runProduction(input,dir,mode,fixtureCall(call),managed,continuous);
const videoBatch=(dir,rows,call,...rest)=>runVideoBatch(dir,rows,fixtureCall(call),...rest);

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

test('ledger 只读汇总本期原号，按工具对账并保留服务端脱敏截图路径',async t=>{
  const home=mkdtempSync(join(tmpdir(),'ledger-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const rows=new Map(),insert={run:(id,kind,args,plan,state,result,error,created)=>rows.set(id,{id,kind,args,plan,state,result,error,created})};
  const wire=mockMcp(()=>({rows,root:home}));
  const created='2026-12-15T16:21:14.254Z', local=new Date(created).toLocaleString('sv-SE',{hour12:false}).slice(5);
  insert.run('ep03-draw-cast-a01','draw','{}','{}','complete',JSON.stringify({timings_ms:{prepare:1000,generate:32970}}),null,created);
  insert.run('ep03-draw-s01-a01','draw','{}','{}','blocked','{}','.studio/debug/shot.png|x\n换行',created);
  insert.run('ep03-tts-voice-a01','tts','{}','{}','uncertain','{}','等待生成',created);
  insert.run('ep04-draw-other-a01','draw','{}','{}','complete','{}',null,created);
  const text=await ledger({episode:'ep03',steps:[{tool:'draw',shot:'cast',role:'card',args:{prompt:'host'}}]},wire.call.bind(wire));
  assert.match(text,/共 3 个原号/);
  assert.doesNotMatch(text,/ep04-/);
  const exact=await ledger({episode:'ep03',steps:[{tool:'draw',shot:'cast',role:'card',args:{prompt:'host'}}]},
    (name,args)=>{assert.equal(name,'job_detail');return wire.call(name,args);},new Set(['ep03-tts-voice-a01','ep03-draw-unsubmitted']));
  assert.match(exact,/共 1 个原号/);
  assert.doesNotMatch(exact,/ep03-draw-/);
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

test('refs 支持多参考图与同机位改态依赖，--continuous 对被依赖图自动停审',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'prod-refs-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const f1=join(dir,'c1.png'), f2=join(dir,'c2.png'), f3=join(dir,'i06.png'), f4=join(dir,'i07.png');
  for(const [f,c] of [[f1,'c1'],[f2,'c2'],[f3,'i6'],[f4,'i7']]) writeFileSync(f,c);
  const files={C01:f1,C02:f2,I06:f3,I07_end:f4};
  const plan={episode:'ep09',steps:[
    {shot:'C01',tool:'draw',role:'card',args:{prompt:'阿科'}},
    {shot:'C02',tool:'draw',role:'card',args:{prompt:'微观卡'}},
    {shot:'I06',tool:'draw',role:'scene',refs:['C02'],args:{prompt:'蓬松绒格'}},
    {shot:'I07_end',tool:'draw',role:'scene',refs:['C02','I06'],args:{prompt:'压扁绒格'}},
  ]};
  const calls=[];
  const call=async(name,args)=>{
    if(name==='draw') calls.push([args.request_id,args.reference_jobs]);
    const shot=args.request_id.split('-')[2];
    const p=files[shot];
    return {job_id:args.request_id,kind:'draw',status:'complete',result:{path:p,bytes:readFileSync(p).length}};
  };
  // C01 未被依赖，C02 被 I06 依赖 -> --continuous 停在 C02
  const r1=await production(plan,dir,'run',call,false,true);
  assert.deepEqual(calls.map(c=>c[0]),['ep09-draw-C01-a01','ep09-draw-C02-a01']);
  plan.steps[0].approved_sha256=r1[0].sha256;
  plan.steps[1].approved_sha256=r1[1].sha256;
  // I06 被 I07_end 依赖 -> --continuous 停在 I06
  const r2=await production(plan,dir,'resume',call,false,true);
  assert.deepEqual(calls.at(-1),['ep09-draw-I06-a01',['ep09-draw-C02-a01']]);
  plan.steps[2].approved_sha256=r2[2].sha256;
  await production(plan,dir,'resume',call,false,true);
  assert.deepEqual(calls.at(-1),['ep09-draw-I07_end-a01',['ep09-draw-C02-a01','ep09-draw-I06-a01']]);
  // 非法引用（未前置或非 draw）报错
  await assert.rejects(production({episode:'ep09',steps:[{shot:'bad',tool:'tts',target_seconds:5,refs:['C01'],args:{text:'hi'}}]},dir,'run',call),/refs/);
  await assert.rejects(production({episode:'ep09',steps:[{shot:'bad',tool:'draw',role:'scene',refs:['missing'],args:{prompt:'x'}}]},dir,'run',call),/缺少前置生图参考/);
});

test('videos 首尾帧映射支持共享过渡帧复用、尾帧指纹校验与 syncVideoIds 同步',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'prod-videos-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,'assets'));
  const files={I01:'i01.png',I02:'i02.png',I02_end:'i02e.png',H03a:'h03a.png'};
  const shas={};
  for(const [k,name] of Object.entries(files)) {
    writeFileSync(join(dir,'assets',name),k+'-bytes');
    shas[k]=createHash('sha256').update(k+'-bytes').digest('hex');
  }
  const plan={
    episode:'ep09',
    steps:Object.keys(files).map(shot=>({shot,tool:'draw',role:'scene',args:{prompt:shot},approved_sha256:shas[shot]})),
    videos:[
      {shot:'S01',start_frame:'I01',end_frame:'I02',attempt:1},
      {shot:'S02',start_frame:'I02',end_frame:'I02_end',attempt:1},
    ],
  };
  const rows=Object.keys(files).map(shot=>({shot,request_id:`ep09-draw-${shot}-a01`,review:'approved',sha256:shas[shot]}));
  // 合法共享帧：I02 同时是 S01 尾帧和 S02 首帧，H03a 是静帧不进 flow
  const projectFile=join(dir,'project.json');
  const makeProject=(s02End='assets/i02e.png')=>({
    target_lufs:-14,
    shots:[
      {id:'S01',start:0,end:6,source:'assets/ep09-video-S01-a01.mp4',
        flow:{request_id:'ep09-video-S01-a01',model:'Veo',aspect_ratio:'9:16',duration_seconds:8,
          start_frame:'assets/i01.png',end_frame:'assets/i02.png',prompt:'pull'}},
      {id:'S02',start:6,end:12,source:'assets/ep09-video-S02-a01.mp4',
        flow:{request_id:'ep09-video-S02-a01',model:'Veo',aspect_ratio:'9:16',duration_seconds:8,
          start_frame:'assets/i02.png',end_frame:s02End,prompt:'fluff'}},
      {id:'S03',start:12,end:15,source:'assets/h03a.png'},
    ],
  });
  // 尾帧指纹错配 -> 零提交拦截
  writeFileSync(projectFile,JSON.stringify(makeProject('assets/i01.png')));
  await assert.rejects(videoBatch(dir,rows,()=>assert.fail(),undefined,undefined,plan),/尾帧/);
  // 正常配置通过首尾帧校验（继续进入 preflight/batch，在假图片无法解码或 flow 调用阶段停下而非首尾帧报错）
  writeFileSync(projectFile,JSON.stringify(makeProject()));
  await assert.rejects(videoBatch(dir,rows,async()=>({job_id:'ep09-video-S01-a01',kind:'flow_video',status:'blocked'}),undefined,undefined,plan),
    err=>{assert.doesNotMatch(String(err.message),/视频编号|首帧|尾帧/);return true;});
  // syncVideoIds 只递增 S02 attempt 并忽略静帧 H03a
  plan.videos[1].attempt=2;
  const changes=await syncVideoIds(plan,dir,async(name,input)=>({job_id:input.request_id,kind:'flow_video',status:'blocked'}));
  assert.deepEqual(changes,[{shot:'S02',old:'ep09-video-S02-a01',next:'ep09-video-S02-a02'}]);
  assert.equal(JSON.parse(readFileSync(projectFile,'utf8')).shots[1].flow.request_id,'ep09-video-S02-a02');
  // videos 不允许空数组；未在 videos 中声明的 flow.end_frame 必须拒绝
  await assert.rejects(production({...plan,videos:[]},dir,'status',()=>assert.fail()),/too_small|>=1/);
  const noEndPlan={...plan,videos:[{shot:'S01',start_frame:'I01',attempt:1},{shot:'S02',start_frame:'I02',end_frame:'I02_end',attempt:2}]};
  await assert.rejects(videoBatch(dir,rows,()=>assert.fail(),undefined,undefined,noEndPlan),/未在制作清单中声明/);
});

test('--continuous 同会话受阻时跳过后续同会话步骤，允许独立会话推进且不虚报未尝试任务',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'prod-session-guard-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const f=join(dir,'ok.png');
  writeFileSync(f,'ok-bytes');
  const plan={episode:'ep10',steps:[
    {shot:'I05',tool:'draw',role:'scene',args:{session:'s1',prompt:'p1'}},
    {shot:'I13',tool:'draw',role:'scene',args:{session:'s1',prompt:'p2'}},
    {shot:'I08',tool:'draw',role:'scene',args:{session:'s2',prompt:'p3'}},
    {shot:'I14',tool:'draw',role:'scene',refs:['I13'],args:{session:'s3',prompt:'p4'}},
    {shot:'I15',tool:'draw',role:'scene',args:{session:'s3',prompt:'p5'}},
  ]};
  const calls=[];
  const call=async(name,args)=>{
    calls.push([name,args.request_id]);
    if(args.request_id==='ep10-draw-I05-a01') {
      return {job_id:args.request_id,kind:'draw',status:'blocked',error:'准备提交：参考图附件长时间未完成上传，未发送生成。'};
    }
    return {job_id:args.request_id,kind:'draw',status:'complete',result:{path:f,bytes:8}};
  };
  const rows=await production(plan,dir,'run',call,false,true);
  // I05 提交受阻 -> 同会话 I13 跳过 -> 独立会话 I08 正常完成 -> 依赖 I13 的 I14 跳过 -> 与 I14 同会话 s3 的 I15 也跳过
  assert.deepEqual(calls,[['draw','ep10-draw-I05-a01'],['draw','ep10-draw-I08-a01']]);
  assert.equal(rows[0].job.status,'blocked');
  assert.equal(rows[1].job,undefined);
  assert.match(rows[1].skipped_reason,/ep10-draw-I05-a01/);
  assert.equal(rows[2].job.status,'complete');
  assert.equal(rows[3].job,undefined);
  assert.match(rows[3].skipped_reason,/ep10-draw-I13-a01/);
  assert.equal(rows[4].job,undefined);
  assert.match(rows[4].skipped_reason,/ep10-draw-I14-a01/);
  // 未尝试的任务不得写入 intent 文件
  const ledgerFiles=readdirSync(join(dir,'jobs','studio')).sort();
  assert.deepEqual(ledgerFiles,['ep10-draw-I05-a01.json','ep10-draw-I08-a01.json']);
  // status 不应虚报未尝试任务为已提交
  const stCalls=[];
  const stRows=await production(plan,dir,'status',async(name,args)=>{
    stCalls.push([name,args.request_id]);
    return call(name,args);
  },false,false);
  assert.deepEqual(stCalls,[['job_status','ep10-draw-I05-a01'],['job_status','ep10-draw-I08-a01']]);
  assert.equal(stRows[1].job,undefined);
  assert.equal(stRows[3].job,undefined);
});

test('--continuous 遇平台限流/条款阻断时暂停同平台后续步骤，不写入未尝试 intent',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'prod-platform-guard-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const plan={episode:'ep10',steps:[
    {shot:'I01',tool:'draw',role:'scene',args:{session:'s1',prompt:'p1'}},
    {shot:'I02',tool:'draw',role:'scene',args:{session:'s2',prompt:'p2'}},
    {shot:'M01',tool:'lyria',args:{session:'m1',prompt:'music'}},
  ]};
  const calls=[];
  const call=async(name,args)=>{
    calls.push([name,args.request_id]);
    return {job_id:args.request_id,kind:'draw',status:'blocked',error:'准备提交：AI Studio 显示配额或速率限制。'};
  };
  const rows=await production(plan,dir,'run',call,false,true);
  assert.deepEqual(calls,[['draw','ep10-draw-I01-a01']]);
  assert.equal(rows[1].job,undefined);
  assert.match(rows[1].skipped_reason,/ep10-draw-I01-a01/);
  assert.equal(rows[2].job,undefined);
  assert.match(rows[2].skipped_reason,/ep10-draw-I01-a01/);
  assert.deepEqual(readdirSync(join(dir,'jobs','studio')),['ep10-draw-I01-a01.json']);
});

test('ledger 展示阶段总秒（含阻断任务耗时）并注明人工排障未入库',async t=>{
  const home=mkdtempSync(join(tmpdir(),'ledger-stages-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const rows=new Map(),insert={run:(id,kind,args,plan,state,result,error,created)=>rows.set(id,{id,kind,args,plan,state,result,error,created})};
  const wire=mockMcp(()=>({rows,root:home}));
  const created='2026-12-31T01:00:00.000Z';
  insert.run('ep10-draw-I05-a01','draw','{}','{}','blocked',JSON.stringify({timings_ms:{preflight:50,browser:450,prepare:90000}}),'上传超时',created);
  insert.run('ep10-draw-I06-a01','draw','{}','{}','uncertain',JSON.stringify({timings_ms:{preflight:50,generate:12000}}),'等待超时',created);
  const text=await ledger({episode:'ep10',steps:[{tool:'draw',shot:'I05',role:'scene',args:{prompt:'p'}}]},wire.call.bind(wire));
  assert.match(text,/阶段总秒/);
  assert.match(text,/90\.5/);
  // uncertain 任务不计入生成秒，只在阶段总秒展示耗时
  assert.match(text,/\| ep10-draw-I06-a01 \| draw \| 未确认 \| [^|]+ \|  \| 12\.1 \| 等待超时 \|/);
  assert.match(text,/人工排障/);
});

test('--continuous resume：uncertain 不重发且隔离同会话，paused 同号恢复成功后同会话继续',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'prod-resume-guard-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const f=join(dir,'ok.png');
  writeFileSync(f,'ok-bytes');
  const plan={episode:'ep10',steps:[
    {shot:'I01',tool:'draw',role:'scene',args:{session:'s1',prompt:'p1'}},
    {shot:'I02',tool:'draw',role:'scene',args:{session:'s1',prompt:'p2'}},
    {shot:'I03',tool:'draw',role:'scene',args:{session:'s2',prompt:'p3'}},
  ]};
  // 场景 A：I01 uncertain（无 download_retryable）-> resume 不重发 I01，继续跳过同会话 I02，推进独立会话 I03
  let calls=[];
  await production(plan,dir,'run',async(name,args)=>{
    calls.push([name,args.request_id]);
    if(args.request_id==='ep10-draw-I01-a01') return {job_id:args.request_id,kind:'draw',status:'uncertain',error:'等待生成：超时'};
    return {job_id:args.request_id,kind:'draw',status:'complete',result:{path:f,bytes:8}};
  },false,true);
  calls=[];
  const rUncertain=await production(plan,dir,'resume',async(name,args)=>{
    calls.push([name,args.request_id]);
    if(args.request_id==='ep10-draw-I01-a01') return {job_id:args.request_id,kind:'draw',status:'uncertain',error:'等待生成：超时'};
    return {job_id:args.request_id,kind:'draw',status:'complete',result:{path:f,bytes:8}};
  },false,true);
  assert.deepEqual(calls,[['job_status','ep10-draw-I01-a01'],['job_status','ep10-draw-I03-a01']]);
  assert.equal(rUncertain[1].job,undefined);
  assert.match(rUncertain[1].skipped_reason,/ep10-draw-I01-a01/);

  // 场景 B：paused(submit_same_request) -> resume 原号重试成功后，同会话后续 I02 正常提交
  const dir2=mkdtempSync(join(tmpdir(),'prod-resume-paused-'));
  t.after(()=>rmSync(dir2,{recursive:true,force:true}));
  const f2=join(dir2,'ok.png');
  writeFileSync(f2,'ok-bytes');
  let phase='paused';
  await production(plan,dir2,'run',async(name,args)=>{
    if(args.request_id==='ep10-draw-I01-a01' && phase==='paused')
      return {job_id:args.request_id,kind:'draw',status:'paused',resume_action:'submit_same_request'};
    return {job_id:args.request_id,kind:'draw',status:'complete',result:{path:f2,bytes:8}};
  },false,true);
  const resumeCalls=[];
  const rResumed=await production(plan,dir2,'resume',async(name,args)=>{
    resumeCalls.push([name,args.request_id]);
    if(name==='job_status' && args.request_id==='ep10-draw-I01-a01')
      return {job_id:args.request_id,kind:'draw',status:'paused',resume_action:'submit_same_request'};
    phase='ok';
    return {job_id:args.request_id,kind:'draw',status:'complete',result:{path:f2,bytes:8}};
  },false,true);
  assert.deepEqual(resumeCalls,[
    ['job_status','ep10-draw-I01-a01'],
    ['draw','ep10-draw-I01-a01'],
    ['draw','ep10-draw-I02-a01'],
    ['job_status','ep10-draw-I03-a01'],
  ]);
  assert.equal(rResumed[1].job.status,'complete');
});

for(const failStatus of ['blocked','uncertain','paused']) test(`--continuous 被下游依赖的步骤 ${failStatus} 时不中断独立会话，下游跳过且不写 intent`,async t=>{
  const dir=mkdtempSync(join(tmpdir(),`prod-dep-${failStatus}-`));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const f=join(dir,'ok.png');
  writeFileSync(f,'ok-bytes');
  const plan={episode:'ep10',steps:[
    {shot:'A',tool:'draw',role:'scene',args:{session:'failed',prompt:'A'}},
    {shot:'B',tool:'draw',role:'scene',args:{session:'independent',prompt:'B'}},
    {shot:'C',tool:'draw',role:'scene',refs:['A'],args:{session:'downstream',prompt:'C'}},
  ]};
  const makeFail=id=>failStatus==='paused'
    ? {job_id:id,kind:'draw',status:'paused',resume_action:'submit_same_request',error:'暂停'}
    : {job_id:id,kind:'draw',status:failStatus,error:failStatus==='blocked'?'准备提交：参考图上传超时，未生成':'等待生成：超时'};
  const calls=[];
  const call=async(name,args)=>{
    calls.push([name,args.request_id]);
    if(args.request_id==='ep10-draw-A-a01') return makeFail(args.request_id);
    return {job_id:args.request_id,kind:'draw',status:'complete',result:{path:f,bytes:8}};
  };
  const rows=await production(plan,dir,'run',call,false,true);
  assert.deepEqual(calls,[['draw','ep10-draw-A-a01'],['draw','ep10-draw-B-a01']]);
  assert.equal(rows[0].job.status,failStatus);
  assert.equal(rows[1].job.status,'complete');
  assert.equal(rows[2].job,undefined);
  assert.match(rows[2].skipped_reason,/ep10-draw-A-a01/);
  assert.deepEqual(readdirSync(join(dir,'jobs','studio')).sort(),['ep10-draw-A-a01.json','ep10-draw-B-a01.json']);

  // resume --continuous：uncertain/blocked 不重发 A，C 继续跳过；paused 仅原号重试一次，A 完成后因未审停下不消费到 C
  const resumeCalls=[];
  const resumed=await production(plan,dir,'resume',async(name,args)=>{
    resumeCalls.push([name,args.request_id]);
    if(args.request_id==='ep10-draw-A-a01') {
      if(failStatus==='paused' && name==='draw') return {job_id:args.request_id,kind:'draw',status:'complete',result:{path:f,bytes:8}};
      return makeFail(args.request_id);
    }
    return {job_id:args.request_id,kind:'draw',status:'complete',result:{path:f,bytes:8}};
  },false,true);
  if(failStatus==='paused') {
    // A 原号重试完成但未审核且被 C 依赖 -> 在 A 停审，不提交 C
    assert.deepEqual(resumeCalls,[['job_status','ep10-draw-A-a01'],['draw','ep10-draw-A-a01']]);
    assert.equal(resumed[0].job.status,'complete');
    assert.equal(resumed[0].review,'required');
    assert.equal(resumed[2].job,undefined);
  } else {
    assert.deepEqual(resumeCalls,[['job_status','ep10-draw-A-a01'],['job_status','ep10-draw-B-a01']]);
    assert.equal(resumed[2].job,undefined);
    assert.match(resumed[2].skipped_reason,/ep10-draw-A-a01/);
  }
  assert.deepEqual(readdirSync(join(dir,'jobs','studio')).sort(),['ep10-draw-A-a01.json','ep10-draw-B-a01.json']);

  // 非 continuous 模式行为不变：A 失败立即停下，不推进 B
  if(failStatus==='blocked') {
    const dir2=mkdtempSync(join(tmpdir(),'prod-noncont-dep-'));
    t.after(()=>rmSync(dir2,{recursive:true,force:true}));
    const ncCalls=[];
    await production(plan,dir2,'run',async(name,args)=>{
      ncCalls.push([name,args.request_id]);
      return makeFail(args.request_id);
    },false,false);
    assert.deepEqual(ncCalls,[['draw','ep10-draw-A-a01']]);
  }
});


test('注册区的制作 CLI 在连接 MCP 前拒绝无归属的旧号和其他主题的命名空间',t=>{
  const root=dirname(fixture(t).file),work=join(root,'第03期-示例','制作'),file=join(work,'production.json');
  mkdirSync(work,{recursive:true});
  writeFileSync(join(root,'workspace.json'),JSON.stringify({schemaVersion:1,id:'travel',name:'旅行'}));
  const cli=fileURLToPath(new URL('../tools/production.mjs',import.meta.url));
  for(const [episode,message] of [['ep03',/本期旧任务凭证|本期原号凭证/],['science_ep03',/应为 travel_ep03/]]){
    writeFileSync(file,JSON.stringify({episode,steps:[{tool:'draw',shot:'A',role:'scene',args:{prompt:'景色'}}]}));
    const run=spawnSync(process.execPath,[cli,'run',file],{encoding:'utf8',env:{...process.env,STUDIO_MCP_URL:'inaccessible'}});
    assert.notEqual(run.status,0);assert.match(run.stderr,message);
  }
});

test('syncWorkbenchFields 自动同步生图新 attempt 路径、提示词与逐镜口播，存在 workbench-draft.json 时安全跳过防漂移', t => {
  const {file} = fixture(t);
  const dir = join(file, '..');
  mkdirSync(join(dir, 'assets'), {recursive: true});
  writeFileSync(join(dir, 'assets/ep03-draw-s01-a02.jpg'), 'img');
  writeFileSync(join(dir, 'script.txt'), '第一句口播。\n\n第二句口播。\n');
  writeFileSync(join(dir, 'project.json'), JSON.stringify({
    shots: [
      {id: 'S01', source: 'assets/ep03-draw-s01-a01.jpg', start: 0, end: 4},
      {id: 'S02', source: 'assets/other.jpg', start: 4, end: 8},
    ],
  }));
  const plan = {
    episode: 'ep03',
    steps: [
      {tool: 'draw', shot: 's01', attempt: 2, role: 'scene', args: {prompt: '黏土阿科书桌前'}},
    ],
  };
  const res = syncWorkbenchFields(plan, dir);
  assert.equal(res.updated, true);
  const synced = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  assert.equal(synced.shots[0].source, 'assets/ep03-draw-s01-a02.jpg');
  assert.equal(synced.shots[0].prompt, '黏土阿科书桌前');
  assert.equal(synced.shots[0].narration, '第一句口播。');
  assert.equal(synced.shots[1].narration, '第二句口播。');
  assert.equal(synced.narration_text, '第一句口播。\n第二句口播。');

  // If workbench-draft.json exists, never mutate project.json behind its back
  writeFileSync(join(dir, 'workbench-draft.json'), '{}');
  plan.steps[0].args.prompt = '新提示词不应覆盖';
  const skipped = syncWorkbenchFields(plan, dir);
  assert.equal(skipped.updated, false);
  assert.equal(skipped.skipped, 'workbench_draft_present');
});
