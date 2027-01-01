import { ProviderError } from './errors.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkNative, runNativeImage, runNativeVideo, runNativeTrim } from './flow-native.mjs';
import { applyOptions, verifyOptions, optionBindings, resolveOptions } from './options.mjs';

const wait=7000;
const required=['mode','model','aspect_ratio','duration','outputs'];
export {flowKinds} from './model-catalog.mjs';
import {flowKinds} from './model-catalog.mjs';
export function flowUrl(value,{home=false,scene=false}={}) {
  const url=URL.parse(value);
  if (typeof value!=='string' || !url || url.origin!=='https://flow.google.com' || url.username || url.password ||
      !(home && url.pathname==='/' || /^\/project\/[a-z\d_-]+\/?$/i.test(url.pathname)
        || scene && /^\/project\/[a-z\d_-]+\/scene\/[a-z\d_-]+\/?$/i.test(url.pathname)))
    throw new Error('需要 Flow 官方网页的项目地址：https://flow.google.com/project/…');
  return url;
}
const sel=(r,key)=>{
  if (typeof r[key]!=='string' || !r[key].trim()) throw new Error('未校准 Flow 网页定位：'+key+'。');
};
export function flowRecipe(config,kind,args,plan) {
  const r=config[kind] ?? (kind==='flow_image'?config.flow_video:undefined);
  if(kind==='flow_image' && r?.ui!=='google-flow') throw new Error('生图仅支持原生 Flow。');
  if (r?.calibrated!==true) throw new Error('Flow 网页未校准，参见 docs/flow.md。');
  const url=flowUrl(r.projectUrl).href;
  if (plan && plan.newUrl!==url) throw new Error('Flow 项目配置已变更，未重定向任务。');
  if(plan?.flowUi && plan.flowUi!==(r.ui==='google-flow'?'google-flow':'custom'))
    throw new Error('Flow 网页操作模式已变更，请检查原配置。');
  if (r.ui==='google-flow') {
    const fps=r.fps??24;
    if(!Number.isInteger(fps)||fps<1||fps>60) throw new Error('Flow 时间码帧率无效。');
    if(kind==='flow_trim' && r.sceneRevision!==undefined) sel(r,'sceneRevision');
    if(kind==='flow_trim' && plan?.trimFps!==undefined && plan.trimFps!==fps)
      throw new Error('Flow 裁剪帧率已变更，请检查原配置。');
    return {...r,url,fps};
  }
  for (const key of ['ready','blocker',...(kind==='flow_video'
    ? ['prompt','run','results','receipt','pending','done','download','resultError']
    : ['scene','openScene','clips','start','end','savedStart','savedEnd',...(r.trimCommit==='immediate'?[]:['save'])])]) sel(r,key);
  if (kind==='flow_video' && !/^[a-z][a-z0-9-]*$/.test(r.resultIdAttribute??''))
    throw new Error('请配置稳定的 Flow 结果卡片 ID 属性。');
  if (kind==='flow_trim' && !/^[a-z][a-z0-9-]*$/.test(r.clipIdAttribute??''))
    throw new Error('请配置稳定的时间线片段 ID 属性。');
  if (kind==='flow_trim') {
    if (!['draft','immediate'].includes(r.trimCommit)) throw new Error('必须确认 Flow 裁剪是草稿保存或即时保存。');
    if (r.trimStep!==undefined && (!Number.isFinite(r.trimStep) || r.trimStep<=0)) throw new Error('Flow 裁剪步进无效。');
  }
  return {...r,url};
}
const timeout=(value,d)=>{
  const ms=value??d;
  if (!Number.isInteger(ms) || ms<1 || ms>2147483647) throw new Error('Flow 超时必须是正整数毫秒。');
  return ms;
};
export function flowPlan(config,kind,args) {
  const r=flowRecipe(config,kind,args);
  const chosen=kind==='flow_image'?'Nano Banana 3':kind==='flow_video'?args.model:'scenebuilder';
  let options={};
  if(kind==='flow_image') {
    options={mode:'Image',model:chosen,aspect_ratio:args.aspect_ratio,outputs:'1'};
  } else if (kind==='flow_video') {
    const duration=String(args.duration_seconds);
    if (typeof args.model!=='string' || !args.model.trim() ||
        !['9:16','16:9'].includes(args.aspect_ratio) || !Number.isInteger(args.duration_seconds) ||
        args.duration_seconds<3 || args.duration_seconds>15) throw new Error('Flow 模型、画幅或生成时长无效。');
    const uiLabel=(key,value)=>{
      const label=r.labels?.[key]?.[value]??value;
      if (typeof label!=='string' || !label.trim()) throw new Error('Flow 选项标签无效：'+key+'。');
      return label;
    };
    if(args.track_result && r.ui!=='google-flow') throw new Error('结果跟踪仅支持原生 Flow。');
    if((args.start_frame || args.end_frame) && r.ui!=='google-flow')
      throw new Error(args.end_frame?'当前 Flow 配置未启用首帧或尾帧上传。':'当前 Flow 配置未启用首帧上传。');
    if(r.ui==='google-flow' && args.resolution && !/^\d{3,4}p$/.test(args.resolution)) throw new Error('Flow 分辨率必须使用网页标签，例如 720p。');
    if(r.ui==='google-flow') options={
      mode:(args.start_frame || args.end_frame)?'Frames':'Video',model:chosen,aspect_ratio:args.aspect_ratio,duration,outputs:'1',
      ...(args.resolution ? {resolution:args.resolution} : {}),
    };
    else options=resolveOptions(r,chosen,{
      mode:uiLabel('mode','Video'), model:uiLabel('model',chosen),
      aspect_ratio:uiLabel('aspect_ratio',args.aspect_ratio),
      duration:uiLabel('duration',duration),outputs:uiLabel('outputs','1'),
      ...(args.resolution ? {resolution:uiLabel('resolution',args.resolution)} : {}),
    });
  } else if (!Number.isFinite(args.start_seconds) || !Number.isFinite(args.end_seconds) ||
       args.start_seconds<0 || args.end_seconds<=args.start_seconds) {
    throw new Error('裁剪范围无效，结束秒数必须大于起点。');
  }
  return {modelId:chosen,thinkingLevel:null,temporaryChat:false,newUrl:r.url,options,
    flowUi:r.ui==='google-flow'?'google-flow':'custom',
    ...(kind==='flow_trim' && r.ui==='google-flow'?{trimFps:r.fps}:{}),
    timeoutMs:timeout(r.timeoutMs??config.timeoutMs,480000),downloadTimeoutMs:timeout(config.downloadTimeoutMs,90000)};
}
const norm=s=>String(s??'').trim().replace(/\r\n/g,'\n');
const visible=(scope,selector)=>scope.locator(selector).filter({visible:true});
async function single(scope,selector) {
  const found=visible(scope,selector);
  await found.first().waitFor({state:'visible',timeout:wait});
  if (await found.count()!==1) throw new Error('Flow 网页控件不唯一，已停止。');
  return found;
}
const click=control=>control.click({timeout:wait});
const label=control=>control.evaluate(el=>typeof el.value==='string'?el.value:el.innerText,undefined,{timeout:wait});
async function assertPage(page,r) {
  if (URL.parse(page.url())?.hostname==='accounts.google.com') throw new Error('请先在专用 Chrome 手动登录 Flow。');
  if (flowUrl(page.url()).href!==r.url) throw new Error('Flow 网页已离开指定项目。');
  if (await visible(page,r.blocker).count()) throw new ProviderError('PROVIDER_RESTRICTED','Flow 显示验证、套餐限制或错误；已停止。');
}
async function cards(scope,selector,attribute) {
  const group=visible(scope,selector);
  const entries=new Map();
  for (const card of await group.all()) {
    const id=await card.getAttribute(attribute,{timeout:wait});
    if (!id?.trim() || entries.has(id)) throw new Error('无法唯一识别 Flow 网页中的片段。');
    entries.set(id,card);
  }
  return entries;
}
const assertStill=async(page,r)=>{await assertPage(page,r); await single(page,r.ready);};
async function scopedScene(page,r,{enter=true}={}) {
  if (enter && !await visible(page,r.scene).count()) {
    await click(await single(page,r.openScene));
    await assertPage(page,r);
  }
  return single(page,r.scene);
}
export async function flowCheck(page,r,kind) {
  if(r.ui==='google-flow') return checkNative(page,r,kind);
  await assertStill(page,r);
  if (kind==='flow_video') {
    await single(page,r.prompt); await single(page,r.run);
    await cards(page,r.results,r.resultIdAttribute);
  } else {
    const scene=await scopedScene(page,r,{enter:false});
    if (!(await cards(scene,r.clips,r.clipIdAttribute)).size) throw new Error("请先在测试场景中加入一个片段。");
  }
}
export async function runFlow({recovery,confirmResult,page,r,kind,args,plan,markSubmitted,afterSubmit,protect,stage,signal,saveVideo,saveImage,frame,endFrame}) {
  if(!recovery && typeof markSubmitted!=='function') throw new Error('缺少补下载证据，不能重新生成或剪辑。');
  if(recovery && r.ui!=='google-flow') throw new Error('仅可在原生 Flow 中恢复。');
  if(kind==='flow_image') return runNativeImage({page,r,args,plan,markSubmitted,afterSubmit,protect,stage,signal,saveImage,recovery,confirmResult});
  if(r.ui==='google-flow') return (kind==='flow_video'?runNativeVideo:runNativeTrim)({recovery,confirmResult,page,r,args,plan,markSubmitted,afterSubmit,protect,stage,signal,saveVideo,frame,endFrame});
  await assertStill(page,r);
  stage('prepare');
  if (kind==='flow_trim') {
    const scene=await scopedScene(page,r);
    const readClip=async()=>{
      const clip=(await cards(scene,r.clips,r.clipIdAttribute)).get(args.clip_id);
      if (!clip) throw new Error('未找到同一场景中的指定时间线片段。');
      return clip;
    };
    // All trim controls are scoped to this clip, never the whole scene.
    const clip=await readClip();
    const number=async selector=>{
      const val=norm(await label(await single(await readClip(),selector)));
      return val!=='' && Number.isFinite(Number(val)) ? Number(val) : null;
    };
    const match=async(start,end)=>await number(start)===args.start_seconds && await number(end)===args.end_seconds;
    if (await match(r.savedStart,r.savedEnd)) return {clip_id:args.clip_id,start_seconds:args.start_seconds,end_seconds:args.end_seconds,unchanged:true};
    const controlInfo=async(selector,target)=>{
      const control=await single(clip,selector);
      const props=await control.evaluate(e=>{
        if (e instanceof HTMLInputElement && e.type==='number') return {type:'number',min:e.min,max:e.max,now:e.value};
        const native=e instanceof HTMLInputElement && e.type==='range';
        if (!native && e.getAttribute('role')!=='slider') return null;
        return {type:'slider',min:native?e.min:e.getAttribute('aria-valuemin'),
          max:native?e.max:e.getAttribute('aria-valuemax'),now:native?e.value:e.getAttribute('aria-valuenow'),
          step:native?e.step:null};
      },undefined,{timeout:wait});
      if (!props || !props.now || !Number.isFinite(Number(props.now))) throw new Error('Flow 裁剪控件没有可验证的秒数。');
      const step=Number(props.step||r.trimStep);
      const now=Number(props.now);
      const steps=(target-now)/step;
      const qualified=[props.min,props.max].every(v=>v!==null && v!=='');
      if (props.type==='slider' && (!qualified || !Number.isFinite(steps) || step<=0 ||
          Math.abs(steps-Math.round(steps))>1e-7 || Math.abs(steps)>180)) {
        throw new Error('Flow 裁剪手柄无法精确到指定秒数；不会猜坐标。');
      }
      if (props.min && target<Number(props.min) || props.max && target>Number(props.max))
        throw new Error('裁剪值超出该网页控件范围。');
      return {control,...props,now,steps:Math.round(steps),step,target};
    };
    async function set(info) {
      if (info.now===info.target) return;
      if (info.type==='number') {
        await info.control.fill(String(info.target),{timeout:wait});
        return;
      }
      const direction=Math.sign(info.steps);
      for (let i=1;i<=Math.abs(info.steps);i++) {
        await info.control.press(direction>0?'ArrowRight':'ArrowLeft',{timeout:wait});
        const raw=await info.control.evaluate(e=>e instanceof HTMLInputElement?e.value:e.getAttribute('aria-valuenow'));
        if (raw===null || raw==='' || !Number.isFinite(Number(raw)) ||
            Math.abs(Number(raw)-(info.now+direction*i*info.step))>1e-7)
          throw new Error('Flow 裁剪手柄步进和读回不一致；已停止。');
      }
    }
    const start=await controlInfo(r.start,args.start_seconds), end=await controlInfo(r.end,args.end_seconds);
    if (r.trimCommit==='immediate') {markSubmitted(); protect(); stage('generate');}
    if (start.target>=end.now) {await set(end); await set(start);}
    else {await set(start); await set(end);}
    await assertStill(page,r);
    if (r.trimCommit==='draft') {
      // Draft changes must not persist until the explicitly calibrated save button.
      const current=await single(await readClip(),r.start);
      const finish=await single(await readClip(),r.end);
      const value=async c=>Number(await c.evaluate(e=>e instanceof HTMLInputElement?e.value:e.getAttribute('aria-valuenow')));
      if (!(Math.abs(await value(current)-args.start_seconds)<=1e-7 && Math.abs(await value(finish)-args.end_seconds)<=1e-7))
        throw new Error('Flow 裁剪草稿读回与请求不一致。');
      const save=await single(await readClip(),r.save);
      if (!await save.isEnabled({timeout:wait})) throw new Error('Flow 裁剪保存按钮不可用。');
      markSubmitted(); protect(); stage('generate'); await save.click({timeout:wait,steps:10});
    }
    const deadline=Date.now()+plan.timeoutMs;
    while (Date.now()<deadline) {
      await assertPage(page,r);
      if (await match(r.savedStart,r.savedEnd)) return {clip_id:args.clip_id,start_seconds:args.start_seconds,end_seconds:args.end_seconds};
      await sleep(250,undefined,{signal});
    }
    throw new Error('Flow 裁剪保存未确认；请核对网页，勿自动重发。');
  }

  const prompt=await single(page,r.prompt);
  if (norm(await label(prompt))) throw new Error('Flow 已有草稿，未覆盖。');
  const current=()=>cards(page,r.results,r.resultIdAttribute);
  if (await visible(page,r.pending).count()) throw new Error('Flow 项目已有生成任务，请等它结束。');
  const previous=await current();
  const bindings=optionBindings(r,plan.modelId);
  const options=Object.fromEntries([...new Set([...required,...Object.keys(plan.options??{})])]
    .map(key=>[key,plan.options?.[key]]));
  await applyOptions(page,bindings,options);
  await assertStill(page,r);
  if (norm(await label(prompt))) throw new Error('Flow 输入框出现其他草稿，未覆盖。');
  await prompt.fill(args.prompt,{timeout:wait});
  await verifyOptions(page,bindings,options);
  await assertStill(page,r);
  if (norm(await label(prompt))!==norm(args.prompt)) throw new Error('Flow 提示词与本次请求不一致。');
  const before=await current();
  if (await visible(page,r.pending).count() || before.size!==previous.size || [...before.keys()].some(id=>!previous.has(id)))
    throw new Error('Flow 结果列表已经变化，未提交。');
  const button=await single(page,r.run);
  if (!await button.isEnabled({timeout:wait})) throw new Error('Flow 生成按钮不可用。');
  markSubmitted(); protect(); stage('generate');
  try { await button.click({timeout:wait,steps:10}); }
  finally { afterSubmit?.(); }
  const deadline=Date.now()+plan.timeoutMs;
  while (Date.now()<deadline) {
    await assertPage(page,r);
    if (await visible(page,r.resultError).count()) throw new Error('Flow 网页返回生成错误；请核对项目，不自动重发。');
    const additions=[...(await current())].filter(([id])=>!before.has(id));
    if (additions.length>1) throw new Error('Flow 出现多个新结果，不能确认归属。');
    if (additions.length===1) {
      const [[clip_id,card]]=additions;
      if (await visible(card,r.done).count()===1 && await visible(page,r.pending).count()===0) {
        if (norm(await label(await single(card,r.receipt)))!==norm(args.prompt))
          throw new Error('Flow 结果提示词不能与本次请求唯一匹配。');
        stage('download');
        return {clip_id,model:plan.modelId,...await saveVideo(card,r)};
      }
    }
    await sleep(250,undefined,{signal});
  }
  throw new Error('Flow 提交后未确认结果；检查原任务，不自动重发。');
}
