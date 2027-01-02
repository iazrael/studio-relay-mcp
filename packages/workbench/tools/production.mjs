// Run with a project manifest path. A plan is ordered: each step depends on earlier approvals.
import { execFileSync } from 'node:child_process';
import { batch,batchOptions } from './flow-batch.mjs';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createMcpClient } from '../backend/mcp-client.mjs';
import { readRemote,verifyBytes,projectAsset,storeAsset,artifactFormat,productionWire } from './production-wire.mjs';
import { z } from 'zod';

const key=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_]{0,27}$/);
const attempt=z.number().int().min(1).max(999).default(1);
const manifest=z.strictObject({episode:key,steps:z.array(z.strictObject({
  tool:z.enum(['draw','tts','lyria']),shot:key,attempt,video_attempt:attempt,
  role:z.enum(['card','character','scene']).optional(),card:key.optional(),
  refs:z.array(key).max(4).optional(),
  target_seconds:z.number().min(.1).max(86400).optional(),
  approved_sha256:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  args:z.record(z.string(),z.unknown()),timeout_ms:z.number().int().positive().max(86400000).default(900000)
})).nonempty(),videos:z.array(z.strictObject({
  shot:key,start_frame:key,end_frame:key.optional(),attempt,
})).nonempty().optional()});
const hash=data=>createHash('sha256').update(data).digest('hex');
const read=file=>JSON.parse(readFileSync(file,'utf8'));
const stepSession=step=>step.args.session!==undefined
  ? `${step.tool}:named:${step.args.session}`
  : `${step.tool}:model:${step.args.model ?? 'default'}`;
const PLATFORM_BLOCK_RE=/生成已暂停|配额或速率限制|异常活动|配额已用尽|人机验证|要求重新登录|尚未登录|条款或隐私|账号或用量限制|无法使用指定模型|模型请求被拒绝/;

function compile(input,managed) {
  const {episode,steps,videos}=manifest.parse(input);
  const cards=new Map(),draws=new Map(),seen=new Set(),sessions=new Set();
  const id=(kind,shot,n)=>[episode,kind,shot,'a'+String(n).padStart(2,'0')].join('-');
  const compiled=steps.map(step=>{
    const {tool,shot,role,card,refs}=step;
    if(seen.has(tool+'-'+shot)) throw new Error('重复镜头 '+shot);
    seen.add(tool+'-'+shot);
    const request_id=id(tool,shot,step.attempt);
    if('request_id' in step.args) throw new Error('任务编号由制作清单生成。');
    if((tool==='draw')!==Boolean(role) || Boolean(card)!==(role==='character'))
      throw new Error('生图须指定角色用途，人物镜头须关联角色卡。');
    if(refs && tool!=='draw') throw new Error('只有生图步骤可以指定 refs。');
    if(refs && new Set(refs).size!==refs.length) throw new Error('生图 refs 存在重复引用：'+shot);
    if((tool==='tts')!==(step.target_seconds!==undefined)) throw new Error('配音步骤须提供 target_seconds。');
    // Preserve existing receipt digests when moving the launcher. Provider validation
    // and policy live in generation_prepare, not a second copy of its input schema.
    const raw={request_id,...step.args};
    if(tool==='draw') raw.references??=[];
    const args=Object.fromEntries([...new Set(['request_id','session',tool==='tts'?'text':'prompt','model','references','reference_jobs','options',...Object.keys(raw)])]
      .filter(k=>Object.hasOwn(raw,k)).map(k=>[k,raw[k]]));
    if(managed) {
      args.session??=request_id;
      if(sessions.has(tool+':'+args.session)) throw new Error('托管浏览器跨审核不能接续，请为每步指定独立会话或省略 session。');
      sessions.add(tool+':'+args.session);
    }
    const deps=[];
    const refJobs=[];
    if(card) {
      const anchor=cards.get(card);
      if(!anchor) throw new Error('缺少前置角色卡 '+card);
      deps.push(anchor.request_id);
      if(!args.session || args.session!==anchor.session) refJobs.push(anchor.request_id);
    }
    for(const ref of refs ?? []) {
      const target=draws.get(ref);
      if(!target) throw new Error('缺少前置生图参考 '+ref);
      deps.push(target.request_id);
      refJobs.push(target.request_id);
    }
    if(refJobs.length) {
      args.reference_jobs=[...new Set([...refJobs,...args.reference_jobs??[]])];
      if(args.reference_jobs.length>4) throw new Error('生图最多可用四个参考任务。');
    }
    if(role==='card') cards.set(shot,args);
    if(tool==='draw') draws.set(shot,args);
    const uniqueDeps=[...new Set(deps)];
    return {...step,card:cards.get(card)?.request_id,deps:uniqueDeps,args,request_id,
      video_id:!videos && tool==='draw' && role!=='card'?id('video',shot,step.video_attempt):undefined};
  });
  let compiledVideos;
  if(videos) {
    const seenVideos=new Set();
    compiledVideos=videos.map(v=>{
      if(seenVideos.has(v.shot)) throw new Error('重复视频镜头 '+v.shot);
      seenVideos.add(v.shot);
      if(!draws.has(v.start_frame)) throw new Error('视频首帧缺少前置生图 '+v.start_frame);
      if(v.end_frame && !draws.has(v.end_frame)) throw new Error('视频尾帧缺少前置生图 '+v.end_frame);
      return {...v,video_id:id('video',v.shot,v.attempt),
        start_request_id:draws.get(v.start_frame).request_id,
        end_request_id:v.end_frame?draws.get(v.end_frame).request_id:undefined};
    });
  }
  return {steps:compiled,videos:compiledVideos};
}

export async function production(input,dir,mode,call,managed=false,continuous=false,{readBytes}={}) {
  const {steps}=compile(input,managed);
  z.enum(['run','resume','status']).parse(mode);
  const ledger=join(dir,'jobs','studio');
  if(mode!=='status') mkdirSync(ledger,{recursive:true});
  if(existsSync(ledger) && realpathSync(ledger)!==join(realpathSync(dir),'jobs','studio'))
    throw new Error('制作台账目录不能是软链接。');
  const rows=steps.map(({tool,shot,args,request_id,video_id,card,deps,role})=>{
    const file=join(ledger,request_id+'.json');
    const digest=hash(JSON.stringify({tool,args,card,role,...(deps.length && (deps.length>1 || deps[0]!==card)?{deps}:{})}));
    const prior=existsSync(file)?read(file):null;
    if(prior && prior.digest!==digest) throw new Error(request_id+' 参数变化，请核实原任务。');
    const row={shot,request_id,video_id,digest,job:prior?.job,sha256:prior?.sha256};
    if(mode==='status' && prior?.driver_error) row.driver_error=prior.driver_error;
    if(video_id && mode==='status') {
      const receipt=join(dir,'jobs',video_id+'.json'),file=join(dir,'assets',video_id+'.mp4');
      row.video_status=!existsSync(receipt)?'untracked':
        existsSync(file) && read(receipt).sha256===hash(readFileSync(file))?'verified':'check_required';
    }
    return row;
  });
  if(mode!=='status' && call.prepare) {
    for(const step of steps) {
      const prepared=await call.prepare(step.tool,step.args);
      step.sessionKey=prepared.plan?.sessionKey;
    }
  }
  const rowsById=new Map(rows.map(row=>[row.request_id,row]));
  const blockedSessions=new Map();
  let blockedPlatform=null;
  for(const [index,step] of steps.entries()) {
    const row=rows[index],{request_id,tool,args}=step;
    const file=join(ledger,request_id+'.json');
    const known=existsSync(file);
    if(!known && mode==='status') continue;
    const save=()=>{
      if(mode==='status') return;
      const tmp=file+'.'+process.pid;
      writeFileSync(tmp,JSON.stringify(row,null,2),{flag:'wx'});
      renameSync(tmp,file);
    };
    const invoke=async(name,input)=>{
      const job=await call(name,input);
      if(job?.job_id!==request_id || job.kind!==tool) throw new Error('任务身份不匹配 '+request_id);
      row.job=job;
      save();
    };
    let ownIntent=known;
    const submit=async()=>{
      // Stage is safe to retry. Only write the intent after staging succeeds.
      await call.stage?.(tool,args);
      if(!ownIntent) { writeFileSync(file,JSON.stringify(row),{flag:'wx'}); ownIntent=true; }
      await invoke(tool,args);
    };
    const query={request_id,expected_studio:{tool,args}};
    const session=step.sessionKey ?? stepSession(step);
    const unmetDep=mode!=='status' ? step.deps.find(id=>rowsById.get(id)?.review!=='approved') : undefined;
    const blocker=mode!=='status'
      ? (unmetDep ? {kind:'dep',request_id:unmetDep,status:rowsById.get(unmetDep)?.job?.status ?? 'skipped'} : blockedPlatform ?? blockedSessions.get(session))
      : null;
    if(blocker) {
      const reason=blocker.kind==='dep'
        ? (blocker.status==='complete'
          ? `前置依赖 ${blocker.request_id} 未通过审核，已跳过提交`
          : `前置依赖 ${blocker.request_id} 未完成（${blocker.status}），已跳过提交`)
        : blocker===blockedPlatform
          ? `同平台前置任务 ${blocker.request_id} 触发平台阻断（${blocker.error ?? blocker.status}），已跳过提交`
          : `同会话前置任务 ${blocker.request_id} 未完成（${blocker.status}${blocker.error?'：'+blocker.error:''}），已跳过提交`;
      if(!known) {
        row.skipped_reason=reason;
        if(!blockedSessions.has(session)) blockedSessions.set(session,{request_id,status:'skipped',error:reason});
        continue;
      }
      await invoke('job_status',query);
      if(row.job.status!=='complete') {
        row.skipped_reason=reason;
        if(!blockedSessions.has(session)) blockedSessions.set(session,{request_id,status:row.job.status,error:reason});
        continue;
      }
    }
    const deadline=Date.now()+step.timeout_ms;
    if(known) {
      if(!blocker) await invoke('job_status',query);
      if(!blocker && mode==='resume' && !row.sha256) {
        const {status,resume_action,download_retryable}=row.job;
        if(status==='paused' && resume_action==='submit_same_request') await submit();
        else if((status==='paused' && resume_action==='job_retry_download') || (status==='uncertain' && download_retryable))
          await invoke('job_retry_download',{request_id});
      }
    } else {
      // A lost generation reply must never cause a second submission.
      await submit();
    }
    for(let released=false;mode!=='status';released=true) {
      while(['queued','preparing','submitted'].includes(row.job.status)) {
        if(Date.now()>=deadline) { row.driver_error='timeout'; break; }
        await sleep(Math.min(2500,deadline-Date.now()));
        await invoke('job_status',query);
      }
      const job=row.job;
      if(released || managed || tool!=='draw' || (known && mode!=='resume') ||
        job.status!=='paused' || job.pause_reason!=='tab_capacity' ||
        job.resume_action!=='submit_same_request') break;
      const {tabs}=await call('browser_tabs',{});
      const idle=tabs.find(tab=>{
        if(tab.tool!=='draw' || tab.phase!=='bound' || tab.active!==false || tab.state!=='complete' ||
          !job.blocking_request_ids?.includes(tab.request_id)) return false;
        const prior=steps.findIndex(item=>item.request_id===tab.request_id);
        if(prior<0 || prior>=index || !rows[prior].sha256 || rows[prior].job.status!=='complete') return false;
        const session=steps[prior].args.session;
        return session && !steps.slice(index).some(item=>item.tool==='draw' && item.args.session===session);
      });
      if(!idle) break;
      // The server checks all original image fingerprints, page history and queued dependencies.
      const result=await call('browser_release_draw',{request_id:idle.request_id});
      if(result.status!=='released' || result.request_id!==idle.request_id) break;
      await submit();
    }
    if(row.job.status==='complete') {
      const result=row.job.result,format=artifactFormat(result,tool);
      const path=projectAsset(dir,request_id,format,{create:mode!=='status'});
      // The only local path used here is derived from this project + original id, never from MCP.
      const data=existsSync(path)?readFileSync(path):await (readBytes ?? ((id,r)=>readRemote(call,id,r)))(request_id,result);
      const sha256=verifyBytes(data,result,row.sha256);
      row.sha256=sha256;
      if(mode!=='status' && !existsSync(path)) storeAsset(path,data);
      if(tool==='tts') {
        const kit=fileURLToPath(new URL('./videokit.py',import.meta.url));
        let tmp;
        try {
          const probe=existsSync(path)?path:join(tmp=mkdtempSync(join(tmpdir(),'studio-probe-')),request_id+'.'+format);
          if(tmp) writeFileSync(probe,data,{flag:'wx',mode:0o600});
          row.seconds=JSON.parse(execFileSync('python3',['-B',kit,'probe',probe,'--target-seconds',String(step.target_seconds)])).audio;
        } finally { if(tmp) rmSync(tmp,{recursive:true}); }
      }
      row.review=step.approved_sha256===sha256?'approved':'required';
    }
    save();
    if(mode!=='status' && row.job.status!=='complete') {
      const info={request_id,status:row.job.status,error:row.job.error ?? row.driver_error};
      blockedSessions.set(session,info);
      if(PLATFORM_BLOCK_RE.test(row.job.error ?? '')) blockedPlatform ??= info;
    }
    // --continuous keeps submitting independent steps and leaves their review to the end of the batch.
    // Completed steps referenced by a later step (card or refs) still stop the run for approval first;
    // failed/paused steps are isolated via blockedSessions/unmetDep so independent sessions can proceed.
    const depended=steps.slice(index+1).some(later=>later.deps.includes(request_id));
    if(mode!=='status' && row.review!=='approved' && (!continuous || (depended && row.job.status==='complete'))) break;
  }
  return rows;
}

export async function syncVideoIds(input,dir,call) {
  const {steps,videos}=compile(input,false);
  const targets=videos
    ? new Map(videos.map(v=>[v.shot,v.video_id]))
    : new Map(steps.filter(step=>step.video_id).map(step=>[step.shot,step.video_id]));
  const file=join(dir,'project.json');
  if(!lstatSync(file).isFile()) throw new Error('工程必须是普通文件。');
  const original=readFileSync(file,'utf8'),project=JSON.parse(original);
  const changes=[];
  for(const shot of project.shots) {
    if(!shot.flow) continue;
    const next=targets.get(shot.id),old=shot.flow.request_id;
    targets.delete(shot.id);
    if(!next || typeof old!=='string' || !/^[a-zA-Z0-9_-]+-a\d{2,3}$/.test(old) ||
      old.replace(/-a\d+$/,'')!==next.replace(/-a\d+$/,'') ||
      shot.source!=='assets/'+old+'.mp4') throw new Error('镜头与原视频编号不一致，请核对 '+shot.id);
    if(old===next) continue;
    if(Number(old.split('-a').at(-1))>=Number(next.split('-a').at(-1)) ||
      existsSync(join(dir,'jobs',next+'.json')) || existsSync(join(dir,'assets',next+'.mp4')))
      throw new Error('请递增 attempt / video_attempt 并使用未占用的新编号。');
    const record=join(dir,'jobs',old+'.json');
    const prior=existsSync(record)?read(record):null;
    if(prior && prior.args?.request_id!==old) throw new Error('原视频台账不一致。');
    const job=await call('job_status',{request_id:old,expected_flow:prior?.args});
    if(job.job_id!==old || job.kind!=='flow_video' || !['complete','blocked'].includes(job.status))
      throw new Error(old+' 尚未确认，禁止换号。');
    changes.push({shot:shot.id,old,next});
    shot.flow.request_id=next;
    shot.source='assets/'+next+'.mp4';
  }
  if(videos && targets.size) throw new Error('工程缺少制作清单中的视频镜头。');
  if(changes.length) {
    if(readFileSync(file,'utf8')!==original) throw new Error('同步期间工程发生变化。');
    const backup=file+'.before-sync-'+hash(original).slice(0,16);
    if(!existsSync(backup)) writeFileSync(backup,original,{flag:'wx'});
    if(readFileSync(backup,'utf8')!==original) throw new Error('工程备份不一致。');
    const tmp=file+'.'+process.pid;
    writeFileSync(tmp,JSON.stringify(project,null,2)+'\n',{flag:'wx'});
    renameSync(tmp,file);
  }
  return changes;
}

export async function videoBatch(dir,rows,call,batchSize,cooldownMs,input) {
  const project=join(dir,'project.json'),base=realpathSync(dir)+sep;
  if(rows.some(row=>row.review!=='approved')) throw new Error('请先完成配音和首帧审核。');
  const checkLocalFrame=(relPath,expectedSha,label)=>{
    if(!relPath) throw new Error('缺少'+label+'或与审核清单不一致。');
    const abs=realpathSync(resolve(dir,relPath));
    if(!abs.startsWith(base) || hash(readFileSync(abs))!==expectedSha)
      throw new Error('视频编号或'+label+'与审核清单不一致。');
  };
  const shots=read(project).shots.filter(shot=>shot.flow);
  const compiledVideos=input ? compile(input,false).videos : undefined;
  if(compiledVideos) {
    const byRequest=new Map(rows.map(row=>[row.request_id,row]));
    const videoMap=new Map(compiledVideos.map(v=>[v.video_id,v]));
    for(const {id,flow} of shots) {
      const spec=videoMap.get(flow.request_id);
      if(!spec || spec.shot!==id) throw new Error('视频编号或首帧与审核清单不一致。');
      const startRow=byRequest.get(spec.start_request_id);
      if(!startRow?.sha256) throw new Error('视频编号或首帧与审核清单不一致。');
      checkLocalFrame(flow.start_frame,startRow.sha256,'首帧');
      if(spec.end_frame) {
        const endRow=byRequest.get(spec.end_request_id);
        if(!endRow?.sha256 || !flow.end_frame) throw new Error('视频编号或尾帧与审核清单不一致。');
        checkLocalFrame(flow.end_frame,endRow.sha256,'尾帧');
      } else if(flow.end_frame) {
        throw new Error('视频尾帧未在制作清单中声明。');
      }
      videoMap.delete(flow.request_id);
    }
    if(videoMap.size) throw new Error('工程缺少制作清单中的视频镜头。');
  } else {
    const frames=new Map(rows.filter(row=>row.video_id).map(row=>[row.video_id,row]));
    const approvedShas=new Set(rows.filter(row=>row.sha256 && row.review==='approved').map(row=>row.sha256));
    for(const {id,flow} of shots) {
      const frame=frames.get(flow.request_id);
      if(!frame || frame.shot!==id || !flow.start_frame ||
        !realpathSync(resolve(dir,flow.start_frame)).startsWith(base) ||
        hash(readFileSync(resolve(dir,flow.start_frame)))!==frame.sha256)
        throw new Error('视频编号或首帧与审核清单不一致。');
      if(flow.end_frame) {
        const endAbs=realpathSync(resolve(dir,flow.end_frame));
        if(!endAbs.startsWith(base) || !approvedShas.has(hash(readFileSync(endAbs))))
          throw new Error('视频尾帧与审核清单不一致。');
      }
      frames.delete(flow.request_id);
    }
  }
  // 静帧缓推、封面底图等本地素材步骤有 video_id 但没有 flow：只要求每个 flow 镜
  // 都对上已审核首帧（上方逐镜校验已覆盖编号错配与指纹），不要求消化全部 video_id。
  if(!shots.length) throw new Error('视频镜头清单不完整。');
  const release=fileURLToPath(new URL('./release.py',import.meta.url));
  execFileSync('python3',['-B',release,'preflight',project]);
  return batch(project,call,undefined,batchSize,cooldownMs);
}

// Read-only view of the driver ledger. Never open it through Store: its startup recovery rewrites job states.
const LEDGER_STATES={complete:'成功',uncertain:'未确认',submitted:'已点击待确认',download_queued:'待补下载',download_held:'待补下载',
  blocked:'提交前阻断',held:'暂停未提交',preparing:'进行中',queued:'排队中'};
const LEDGER_SUBMITTED=['complete','uncertain','submitted','download_queued','download_held'];
const seconds=ms=>ms===undefined?'':(ms/1000).toFixed(1);

export async function ledger(input,call,ownedIds) {
  const {episode}=manifest.parse(input),prefix=episode+'-';
  const rows=[],seen=new Set();
  const add=async id=>{
    if(!id.startsWith(prefix)||seen.has(id)) return;
    seen.add(id);
    const {job}=await call('job_detail',{request_id:id});
    if(!job && ownedIds) return; // persisted intent without a remote task
    if(job?.id!==id) throw new Error('驱动台账已变化，请重新查询。');
    rows.push(job);
  };
  if(ownedIds) {
    for(const id of ownedIds) await add(id);
  } else for(let offset=0;;) {
    const page=await call('job_list',{q:prefix,limit:100,offset});
    for(const item of page.tasks) await add(item.id);
    offset+=page.tasks.length;
    if(!page.tasks.length || offset>=page.total) break;
  }
  if(!rows.length) throw new Error('驱动台账里没有 '+prefix+'* 的任务。');
  rows.sort((a,b)=>String(a.created).localeCompare(String(b.created)));
  const cell=text=>String(text??'').replaceAll('|','\\|').replace(/\s*\n\s*/g,' ');
  const timings=row=>row.timings_ms ?? row.result?.timings_ms;
  const generate=row=>row.state==='complete'?timings(row)?.generate:undefined;
  const stageTotal=row=>{
    const t=timings(row);
    if(!t || typeof t!=='object') return undefined;
    const values=Object.values(t).filter(v=>typeof v==='number' && Number.isFinite(v));
    return values.length ? values.reduce((sum,v)=>sum+v,0) : undefined;
  };
  const count=(kind,states)=>rows.filter(row=>row.kind===kind&&states.includes(row.state)).length;
  const out=['## 任务台账','',`${prefix}* 共 ${rows.length} 个原号，由 \`node packages/workbench/tools/production.mjs ledger\` 从驱动台账生成，勿手改。`,'',
    '| 原号 | 工具 | 状态 | 创建 | 生成秒 | 阶段总秒 | 说明 |','| --- | --- | --- | --- | ---: | ---: | --- |'];
  for(const row of rows)
    out.push(`| ${row.id} | ${row.kind} | ${LEDGER_STATES[row.state]??row.state} | ${new Date(row.created).toLocaleString('sv-SE',{hour12:false}).slice(5)} | ${seconds(generate(row))} | ${seconds(stageTotal(row))} | ${cell(row.error)} |`);
  out.push('','| 工具 | 已提交 | 成功 | 未确认 | 提交前阻断 | 进行中 | 生成合计秒 |','| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for(const kind of new Set(rows.map(row=>row.kind)))
    out.push(`| ${kind} | ${count(kind,LEDGER_SUBMITTED)} | ${count(kind,['complete'])} | ${count(kind,LEDGER_SUBMITTED)-count(kind,['complete'])} | ${count(kind,['blocked','held'])} | ${count(kind,['preparing','queued'])} | ${seconds(rows.filter(row=>row.kind===kind&&row.state==='complete').reduce((sum,row)=>sum+(generate(row)??0),0))} |`);
  out.push('','已提交含未确认；提交前阻断没有点击生成，不计提交。生成秒只统计已成功的任务；阶段总秒统计驱动各阶段（校准/开页/准备/生成/下载，含阻断与未确认前耗时），人工排障与后期耗时未入库，须在制作记录单列。','');
  return out.join('\n');
}

// Registered workspaces share one MCP service, so their *new* task IDs must not collide.
// For an old plan only IDs with local intent receipts may be recovered; never discover ownership by remote prefix.
function workspaceScope(plan,dir,mode) {
  const episodeDir=dirname(dir),root=dirname(episodeDir),manifestFile=join(root,'workspace.json');
  const file=lstatSync(manifestFile,{throwIfNoEntry:false});
  if(!file) return;
  if(basename(dir)!=='制作' || !file.isFile() ||
     realpathSync(dir)!==join(realpathSync(root),basename(episodeDir),'制作')) throw Error('工作区制作清单路径无效');
  const ws=read(manifestFile),number=/^第([0-9]{2,})期-/.exec(basename(episodeDir))?.[1];
  if(ws?.schemaVersion!==1 || typeof ws.id!=='string' || !/^[a-z][a-z0-9_]{0,19}$/.test(ws.id||'') || !number)
    throw Error('工作区或期目录无效');
  if(readdirSync(root,{withFileTypes:true}).filter(p=>p.isDirectory() && Number(/^第([0-9]+)期-/.exec(p.name)?.[1])===Number(number)).length!==1)
    throw Error('工作区有相同期号，请先核对目录');
  const expected=ws.id+'_ep'+number;
  const scoped=new RegExp('^'+expected+'(?:r[0-9]+)?$').test(plan.episode);
  if(scoped && mode!=='ledger') return;
  if(!scoped && !new RegExp('^ep'+number+'(?:r[0-9]+)?$').test(plan.episode)) throw Error('本期任务编号应为 '+expected);
  const {steps,videos}=compile(plan,false),ids=new Set();
  function receipted(folder,id) {
    const file=join(dir,folder,id+'.json');
    if(!existsSync(file) || realpathSync(file)!==join(realpathSync(dir),folder,id+'.json')) return false;
    const receipt=read(file);
    if((folder==='jobs' ? receipt.args?.request_id : receipt.request_id)!==id) return false;
    ids.add(id);return true;
  }
  if(mode==='ledger'){
    // Include old attempts no longer in the current plan, but never enumerate the shared MCP by prefix.
    for(const folder of ['jobs','jobs/studio']){
      const path=join(dir,folder);
      if(!existsSync(path) || realpathSync(path)!==join(realpathSync(dir),folder)) continue;
      for(const file of readdirSync(path,{withFileTypes:true})){
        if(!file.isFile() || !file.name.startsWith(plan.episode+'-') || !file.name.endsWith('.json')) continue;
        receipted(folder,file.name.slice(0,-5));
      }
    }
    return ids;
  }
  for(const step of steps){
    if(!receipted('jobs/studio',step.request_id) && mode!=='status')
      throw Error('旧任务缺少本期原号凭证，新任务须使用 '+expected);
  }
  for(const id of videos?.map(v=>v.video_id) ?? steps.map(s=>s.video_id).filter(Boolean)){
    if(!receipted('jobs',id) && (mode==='video' || mode==='sync'))
      throw Error('旧视频缺少本期原号凭证，新任务须使用 '+expected);
  }
  if(!ids.size) throw Error('无本期旧任务凭证，新任务须使用 '+expected);
  return ids;
}


export function syncWorkbenchFields(input, dir) {
  const projFile = join(dir, 'project.json');
  if (!existsSync(projFile) || !lstatSync(projFile).isFile()) return { updated: false };
  // Never mutate project.json behind an active workbench-draft.json (would cause source_drift conflict)
  if (existsSync(join(dir, 'workbench-draft.json'))) return { updated: false, skipped: 'workbench_draft_present' };

  const { episode, steps } = manifest.parse(input);
  const original = readFileSync(projFile, 'utf8');
  const project = JSON.parse(original);
  if (!Array.isArray(project.shots)) return { updated: false };

  const draftFile = join(dir, 'draft.json');
  const draft = existsSync(draftFile) && lstatSync(draftFile).isFile() ? read(draftFile) : null;
  const scriptFile = join(dir, 'script.txt');
  const scriptGroups = existsSync(scriptFile) && lstatSync(scriptFile).isFile()
    ? readFileSync(scriptFile, 'utf8').trim().split(/\n\s*\n/).map(g => g.split(/\r?\n/).map(s => s.trim()).filter(Boolean).join('\n')).filter(Boolean)
    : [];

  // Map draw/lyria/tts steps -> latest active request_id, actual file in assets/, and prompt
  const assetsDir = join(dir, 'assets');
  const assetFiles = existsSync(assetsDir) ? readdirSync(assetsDir) : [];
  const drawMap = new Map();
  let latestBgm = null, latestTts = null;
  for (const s of steps) {
    const att = s.attempt ?? 1;
    const reqId = `${episode}-${s.tool}-${s.shot}-a${String(att).padStart(2, '0')}`;
    const found = assetFiles.find(f => f.startsWith(reqId + '.'));
    const relAsset = found ? `assets/${found}` : null;
    if (s.tool === 'draw') {
      drawMap.set(s.shot, { reqId, relAsset: relAsset ?? `assets/${reqId}.jpg`, hasFile: Boolean(found), prompt: typeof s.args?.prompt === 'string' ? s.args.prompt.trim() : '' });
    } else if (s.tool === 'lyria' && relAsset) {
      latestBgm = { shot: s.shot, relAsset };
    } else if (s.tool === 'tts' && relAsset) {
      latestTts = { shot: s.shot, relAsset };
    }
  }

  const drawRe = new RegExp(`^assets/${episode}-draw-([A-Za-z0-9_]+)-a\\d{2,3}\\.(?:png|jpe?g|webp)$`);
  const resolveDrawPath = rel => {
    if (typeof rel !== 'string') return { path: rel, shotKey: null };
    const m = drawRe.exec(rel);
    if (!m) return { path: rel, shotKey: null };
    const info = drawMap.get(m[1]);
    if (!info) return { path: rel, shotKey: m[1] };
    // Update path if new attempt file exists or old file does not exist
    if (info.hasFile || !existsSync(join(dir, rel))) return { path: info.relAsset, shotKey: m[1] };
    return { path: rel, shotKey: m[1] };
  };

  if (latestBgm && typeof project.bgm === 'string' && project.bgm.startsWith(`assets/${episode}-lyria-${latestBgm.shot}-a`)) {
    project.bgm = latestBgm.relAsset;
  }
  if (latestTts && typeof project.voiceover === 'string' && project.voiceover.startsWith(`assets/${episode}-tts-${latestTts.shot}-a`)) {
    project.voiceover = latestTts.relAsset;
  }

  const fullNarration = (typeof draft?.narration_text === 'string' && draft.narration_text.trim())
    || (scriptGroups.length ? scriptGroups.join('\n') : '');
  if (fullNarration && !project.narration_text) {
    project.narration_text = fullNarration;
  }

  const draftShots = Array.isArray(draft?.shots) ? draft.shots : [];
  project.shots.forEach((shot, idx) => {
    if (!shot || typeof shot !== 'object') return;
    const sRes = resolveDrawPath(shot.source);
    shot.source = sRes.path;
    if ('end_source' in shot && typeof shot.end_source === 'string') {
      shot.end_source = resolveDrawPath(shot.end_source).path;
    }
    if (shot.flow && typeof shot.flow === 'object') {
      if (typeof shot.flow.start_frame === 'string') shot.flow.start_frame = resolveDrawPath(shot.flow.start_frame).path;
      if (typeof shot.flow.end_frame === 'string') shot.flow.end_frame = resolveDrawPath(shot.flow.end_frame).path;
    }
    // Auto-fill shot.narration
    if (!shot.narration || !String(shot.narration).trim()) {
      const byId = draftShots.find(d => d?.id === shot.id && typeof d.narration === 'string' && d.narration.trim());
      const bySpan = !byId ? draftShots.find(d => Number.isFinite(d?.start) && d.start === shot.start && d.end === shot.end && typeof d.narration === 'string' && d.narration.trim()) : null;
      const fromScript = scriptGroups.length === project.shots.length ? scriptGroups[idx] : '';
      const chosen = byId?.narration?.trim() || bySpan?.narration?.trim() || fromScript;
      if (chosen) shot.narration = chosen;
    }
    // Auto-fill shot.prompt for keyframe/animatic shots when flow.prompt is not yet present
    if (!(shot.flow && typeof shot.flow.prompt === 'string' && shot.flow.prompt.trim())) {
      const drawKey = sRes.shotKey;
      const drawInfo = drawKey ? drawMap.get(drawKey) : null;
      if (drawInfo?.prompt && (!shot.prompt || !String(shot.prompt).trim())) {
        shot.prompt = drawInfo.prompt;
      }
    }
  });

  const updatedText = JSON.stringify(project, null, 2) + '\n';
  if (updatedText === original) return { updated: false };
  const tmp = projFile + '.meta.' + process.pid;
  writeFileSync(tmp, updatedText, { flag: 'wx' });
  renameSync(tmp, projFile);
  return { updated: true };
}

export async function main() {
  const {positionals:[mode,path],batchSize,cooldownMs,continuous}=batchOptions(2);
  if(mode!=='video' && (batchSize!==undefined || cooldownMs!==undefined)) throw new Error('--batch-size 和 --cooldown-ms 仅适用于 video。');
  if(continuous && !['run','resume'].includes(mode)) throw new Error('--continuous 仅适用于 run 和 resume。');
  const client=createMcpClient();
  try {
    const plan=read(path),dir=dirname(resolve(path));
    if(mode==='sync-meta') { console.log(JSON.stringify(syncWorkbenchFields(plan,dir))); return; }
    const owned=workspaceScope(plan,dir,mode),call=productionWire(client,dir);
    if(mode==='ledger') { console.log(await ledger(plan,call,owned)); return; }
    if(mode==='sync') {
      console.log(await syncVideoIds(plan,dir,call));
      syncWorkbenchFields(plan,dir);
    } else {
      const {managed}=await call('job_revision',{});
      if(typeof managed!=='boolean') throw new Error('服务未返回浏览器会话模式。');
      const rows=await production(plan,dir,mode==='video'?'status':mode,call,managed,continuous);
      if(mode==='run' || mode==='resume') syncWorkbenchFields(plan,dir);
      console.log(JSON.stringify(rows,null,2));
      if(mode==='video' && (await videoBatch(dir,rows,call,batchSize,cooldownMs,plan))?.paused) process.exitCode=3;
      if(mode!=='status' && rows.some(row=>row.review!=='approved')) process.exitCode=3;
    }
  } finally { await client.close(); }
}

const entry=process.argv[1];
if(import.meta.main ?? (entry && existsSync(entry) && realpathSync(entry)===fileURLToPath(import.meta.url))) await main();
