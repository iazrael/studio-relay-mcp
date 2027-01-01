import test from 'node:test';
import assert from 'node:assert/strict';
import { flowPlan, flowRecipe, flowUrl, runFlow } from '../src/flow.mjs';
import { nativeRoute, nativeSubUrl, timecodeFrames } from '../src/flow-native.mjs';
const url='https://flow.google.com/project/approved';
const options=Object.fromEntries(['mode','model','aspect_ratio','duration','outputs'].map(k=>[k,{type:'select',control:k}]));
const video={calibrated:true,projectUrl:url,ready:'ready',blocker:'blocker',prompt:'prompt',run:'run',
  results:'result',resultIdAttribute:'data-id',receipt:'receipt',pending:'pending',done:'done',download:'download',
  resultError:'error',options,timeoutMs:50};
const trim={calibrated:true,projectUrl:url,ready:'ready',blocker:'blocker',scene:'scene',openScene:'open-scene',
  clips:'clip',clipIdAttribute:'data-id',start:'start',end:'end',save:'save',savedStart:'saved-start',savedEnd:'saved-end',
  trimCommit:'draft'};
const config={flow_video:video,flow_trim:trim};
const args={prompt:'hello',model:'Omni Flash 1.2',aspect_ratio:'9:16',duration_seconds:10};
const trimArgs={clip_id:'b',start_seconds:1.5,end_seconds:5};
class HTMLInputElement {constructor(type,value,min='',max='',step=''){Object.assign(this,{type,value,min,max,step});}}
function mock({locked=false,wrong=false,noNew=false,drift=false}={}){
  const tree=(value,children={},attrs={})=>({dom:{value},children,attrs});
  const list=n=>({
    filter(){return this;},first(){return list(n.slice(0,1));},
    async waitFor(){if(!n.length)throw Error('mock missing');},async count(){return n.length;},
    async all(){return n.map(x=>list([x]));},
    locator(x){return list(n.flatMap(e=>e.children[x]??[]));},
    async getAttribute(x){return n[0].attrs[x]??null;},
    async evaluate(fn,arg){const h=globalThis.HTMLInputElement;globalThis.HTMLInputElement=HTMLInputElement;try{return fn(n[0].dom,arg);}finally{globalThis.HTMLInputElement=h;}},
    async fill(v){n[0].dom.value=v;n[0].onFill?.();},
    async selectOption({label}){n[0].dom.selectedOptions=[{label}];},
    async isEnabled(){return true;},
    async click(){n[0].onClick?.();}
  });
  const result=(id,prompt)=>tree('',{receipt:[tree(prompt)],done:[tree('done')],download:[tree('download')]},{'data-id':id});
  let clicks=0, saves=0;
  const children={ready:[tree('ready')],prompt:[tree('')],run:[tree('run')],result:[result('old',args.prompt)]};
  if(locked) children.blocker=[tree('locked')];
  for(const k of Object.keys(options)) children[k]=[{...tree(''),dom:{tagName:'SELECT',selectedOptions:[{label:'old'}]}}];
  if(drift) children.prompt[0].onFill=()=>{children.model[0].dom.selectedOptions=[{label:'wrong'}];};
  children.run[0].onClick=()=>{clicks++;if(!noNew)children.result.unshift(result('new',wrong?'different':args.prompt));};
  const clip=id=>{
    const start={...tree(''),dom:new HTMLInputElement('number','0','0','8')};
    const end={...tree(''),dom:new HTMLInputElement('number','8','0','8')};
    const a=tree('0'), b=tree('8'), save=tree('save');
    save.onClick=()=>{saves++;a.dom.value=start.dom.value;b.dom.value=end.dom.value;};
    return tree('',{start:[start],end:[end],'saved-start':[a],'saved-end':[b],save:[save]},{'data-id':id});
  };
  const first=clip('a'), second=clip('b');
  children.scene=[tree('',{clip:[first,second]})];
  const body=list([tree('',children)]);
  return {page:{url:()=>url,locator:s=>body.locator(s)}, counts:()=>[clicks,saves],
    first:()=>['saved-start','saved-end'].map(k=>first.children[k][0].dom.value)};
}
async function run(m,kind,input,trace){
  const plan=flowPlan(config,kind,input),r=flowRecipe(config,kind,input,plan);
  return runFlow({page:m.page,r,kind,args:input,plan,
    markSubmitted:()=>trace.push('mark'),protect:()=>trace.push('protect'),stage:s=>trace.push(s),
    signal:new AbortController().signal,
    saveVideo:async card=>({path:await card.getAttribute('data-id')+'.mp4'}),
  });
}
test('rejects foreign project host and changed queued project',()=>{
  assert.throws(()=>flowUrl('https://flow.google.com.bad/project/approved'),/官方网页/);
  assert.throws(()=>flowRecipe(config,'flow_video',args,{newUrl:url+'2'}),/变更/);
});
test('generation refuses a model setting without a calibrated binding',()=>{
  assert.throws(()=>flowPlan(config,'flow_video',{...args,resolution:'720p'}),/resolution/);
});
test('generation marks before single submit, attributes result to this job',async()=>{
  const m=mock(),t=[];
  assert.deepEqual(await run(m,'flow_video',args,t),{clip_id:'new',model:args.model,path:'new.mp4'});
  assert.deepEqual(t,['prepare','mark','protect','generate','download']);assert.deepEqual(m.counts(),[1,0]);
});
test('blocker and settings drift both prevent submission',async()=>{
  for(const [cfg,reason] of [[{locked:true},/已停止/],[{drift:true},/model/]]){
    const m=mock(cfg),t=[];await assert.rejects(run(m,'flow_video',args,t),reason);
    assert.deepEqual(m.counts(),[0,0]);assert.ok(!t.includes('mark'));
  }
});
test('wrong prompt is never downloaded',async()=>{
  const m=mock({wrong:true}),t=[];await assert.rejects(run(m,'flow_video',args,t),/不能与本次请求/);
  assert.deepEqual(m.counts(),[1,0]);assert.ok(!t.includes('download'));
});
test('old identical prompt cannot be mistaken for newly generated media',async()=>{
  const m=mock({noNew:true}),t=[];await assert.rejects(run(m,'flow_video',args,t),/未确认结果/);
  assert.deepEqual(m.counts(),[1,0]);assert.ok(!t.includes('download'));
});
test('trim only saves the selected clip, and same bounds are a no-op',async()=>{
  const m=mock(),t=[];assert.deepEqual(await run(m,'flow_trim',trimArgs,t),trimArgs);
  assert.deepEqual(m.first(),['0','8']);assert.deepEqual(m.counts(),[0,1]);
  assert.deepEqual(await run(m,'flow_trim',trimArgs,t),{...trimArgs,unchanged:true});
  assert.equal(t.filter(x=>x==='mark').length,1);
});

test('native Flow URL, recipe, plan, route and timecode validation',()=>{
  const sceneUrl=url+'/scene/scene_01';
  assert.equal(flowUrl(sceneUrl,{scene:true}).href,sceneUrl);
  assert.throws(()=>flowUrl(sceneUrl),/官方网页/);
  assert.throws(()=>flowUrl('https://flow.google.com/project/approved/scene/bad/extra',{scene:true}),/官方网页/);
  assert.throws(()=>flowUrl('https://user:pass@flow.google.com/project/approved/scene/s1',{scene:true}),/官方网页/);

  const nativeCfg={
    flow_video:{calibrated:true,ui:'google-flow',projectUrl:url,fps:24},
    flow_trim:{calibrated:true,ui:'google-flow',projectUrl:url,fps:24},
  };
  assert.throws(()=>flowPlan(config,'flow_video',{...args,start_frame:'hook.png'}),/未启用首帧/);
  assert.throws(()=>flowPlan(config,'flow_video',{...args,end_frame:'tail.png'}),/未启用首帧或尾帧/);
  assert.throws(()=>flowPlan({flow_video:{...nativeCfg.flow_video,fps:0}},'flow_video',args),/帧率无效/);
  assert.throws(()=>flowPlan(nativeCfg,'flow_video',{...args,resolution:'HD'}),/720p/);
  const framePlan=flowPlan(nativeCfg,'flow_video',{...args,duration_seconds:8,resolution:'720p',start_frame:'hook.png'});
  assert.equal(framePlan.options.mode,'Frames');
  assert.equal(framePlan.options.outputs,'1');
  assert.equal(framePlan.options.resolution,'720p');
  const endFramePlan=flowPlan(nativeCfg,'flow_video',{...args,duration_seconds:8,resolution:'720p',start_frame:'hook.png',end_frame:'tail.png'});
  assert.equal(endFramePlan.options.mode,'Frames');
  assert.equal(flowPlan(nativeCfg,'flow_video',{...args,duration_seconds:8,resolution:'720p',end_frame:'tail.png'}).options.mode,'Frames');

  assert.equal(timecodeFrames('00:00:00',24),0);
  assert.equal(timecodeFrames('00:05:21',24),141);
  assert.equal(timecodeFrames('00:06:00',24),144);
  assert.equal(timecodeFrames('00:05:24',24),null);
  assert.equal(timecodeFrames('00:60:00',24),null);
  assert.equal(timecodeFrames('bad',24),null);

  const r={url};
  assert.equal(nativeRoute({url:()=>url+'/scene/sc-1'},r,'scene'),'sc-1');
  assert.equal(nativeRoute({url:()=>url+'/edit/ed-2'},r,'edit'),'ed-2');
  assert.equal(nativeSubUrl({url:url+'/?hl=en#frag'},'edit','ed-2'),url+'/edit/ed-2?hl=en');
  assert.equal(nativeSubUrl({url:url+'?hl=en&pli=1'},'scene','sc-1'),url+'/scene/sc-1?hl=en&pli=1');
  assert.throws(()=>nativeRoute({url:()=>'https://accounts.google.com/signin'},r,'scene'),/手动登录/);
  assert.throws(()=>nativeRoute({url:()=>'https://flow.google.com/project/other/scene/sc-1'},r,'scene'),/未打开指定项目/);
  assert.throws(()=>nativeRoute({url:()=>url+'/edit/ed-2'},r,'scene'),/未打开指定项目/);
});

test('Flow 恢复拒绝空证据、跨任务证据和未校准的裁剪版本',async()=>{
  const binding={calibrated:true,ui:'google-flow',projectUrl:url,fps:24};
  const local={flow_trim:binding,flow_video:binding};
  const plan=flowPlan(local,'flow_trim',trimArgs);
  const r=flowRecipe(local,'flow_trim',trimArgs,plan);
  assert.equal(plan.trimFps,24);
  assert.throws(()=>flowRecipe(config,'flow_trim',trimArgs,plan),/模式已变更/);
  assert.throws(()=>flowRecipe({flow_trim:{...binding,fps:30}},'flow_trim',trimArgs,plan),/帧率已变更/);
  assert.throws(()=>flowRecipe({flow_trim:{...binding,sceneRevision:''}},'flow_trim',trimArgs,plan),/sceneRevision/);
  const input={r,kind:'flow_trim',args:trimArgs,plan,stage:()=>{}};
  for(const kind of ['flow_image','flow_trim','flow_video']) {
    for(const recovery of [null,undefined]) await assert.rejects(runFlow({...input,kind,recovery}),/缺少补下载证据/);
  }
  await assert.rejects(runFlow({...input,recovery:{}}),/证据不匹配/);
  await assert.rejects(runFlow({...input,recovery:{kind:'flow_trim',clip_id:'b',scene_id:'old'}}),/证据不匹配/);
  await assert.rejects(runFlow({...input,kind:'flow_image',recovery:{image_id:'old'}}),/证据不匹配/);
  await assert.rejects(runFlow({...input,kind:'flow_image',recovery:{}}),/缺少已确认的图片/);
  await assert.rejects(runFlow({...input,r:{...r,ui:'legacy'},recovery:{}}),/仅可在原生/);
});
