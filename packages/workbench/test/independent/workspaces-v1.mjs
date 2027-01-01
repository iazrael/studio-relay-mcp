// Integration drill. Supply a separate pristine baseline checkout at 2e21c4c.
// Uses temporary test projects and locally generated pixels only; never a user's workspace.
import assert from 'node:assert/strict';
import {execFileSync as exec} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {PNG} from 'pngjs';
import {chromium} from 'playwright';
import {mockMcp,config} from '../mcp-fixture.mjs';
import {createWorkbench} from '../../server/workbench.mjs';

const here=fileURLToPath(new URL('../../',import.meta.url)), legacy=process.argv[2];
if(!legacy || exec('git',['-C',legacy,'rev-parse','--short=7','HEAD'],{encoding:'utf8'}).trim()!=='2e21c4c') throw Error('Pass baseline 2e21c4c checkout path');
const old=(await import(pathToFileURL(join(resolve(legacy),'packages/workbench/test/workbench-fixture.mjs')))).createWorkbench;
const temp=realpathSync(mkdtempSync(join(tmpdir(),'workspaces-v1-qa-'))), evidence=join(temp,'report'),collection=join(temp,'collection'), original=join(temp,'original-science'), studio=join(temp,'fake-service'), moved=join(collection,'science');
const mkdir=p=>mkdirSync(p,{recursive:true}), put=(p,v)=>{mkdir(dirname(p));writeFileSync(p,typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(v,null,2)+'\n');};
[original,collection,join(studio,'outputs'),evidence].forEach(mkdir);
const sha=b=>createHash('sha256').update(b).digest('hex'), read=p=>JSON.parse(readFileSync(p));
const env={...process.env,STUDIO_WORKBENCH_PROJECTS_ROOT:original,STUDIO_WORKBENCH_WORKSPACES_ROOT:collection};
process.env.STUDIO_WORKBENCH_WRITE='1';process.env.STUDIO_WORKBENCH_PROJECTS_ROOT=original;process.env.STUDIO_WORKBENCH_WORKSPACES_ROOT=collection;
const project='第01期-样片', projectApi='/api/projects/'+encodeURIComponent(project), shot='shot-new-00000000-0000-4000-8000-00000000000a', first=projectApi+'/shots/'+shot+'/first-frame';
const red=png(190,35,45), blue=png(30,60,195);
function png(r,g,b){const p=new PNG({width:144,height:256});for(let i=0;i<p.data.length;i+=4)p.data.set([r,g,b,255],i);return PNG.sync.write(p);}
const snapshots=p=>Object.fromEntries(readdirSync(p,{recursive:true,withFileTypes:true}).filter(x=>x.isFile()).map(x=>{const f=join(x.parentPath,x.name);return[f.slice(p.length+1),sha(readFileSync(f))];}).sort(([a],[b])=>a.localeCompare(b)));
const rows=new Map(),calls=[],actions=[];
const queue={rows,config,studio:{root:studio},paused:new Map(),submit(kind,args){calls.push(args.request_id);assert.ok(!rows.has(args.request_id));rows.set(args.request_id,{id:args.request_id,kind,state:'queued',args:JSON.stringify(args)});},reply(tool,data){if(tool==='job_action'){actions.push({...data});return {ok:true};}}};
let connected=true;const mcp=mockMcp(()=>connected?queue:null);
const report={commit:exec('git',['-C',here,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),browser:null,checks:[],screenshots:[],requestsOutside:[],limits:['Synthetic 12-episode layout, not private video files.','Real Chrome; 393×852 touch emulation is not physical Safari.','Fake generation service, no Google login or billable calls.']};
let service,browser,origin,legacyId,legacyReceipt,oldFilmFrames,oldRenderId,oldRenderSHA;
const writeReport=()=>put(join(evidence,'report.json'),report);
async function check(name,fn){try{const detail=await fn();report.checks.push({name,status:'PASS',detail});console.log('PASS',name);return true;}catch(e){report.checks.push({name,status:'FAIL',error:String(e.stack||e)});console.log('FAIL',name,String(e.message).slice(0,1250));return false;}finally{writeReport();}}
async function start(which,roots){service=which({projectsRoot:roots,workspacesRoot:collection,host:'127.0.0.1',port:0,mcp});await service.start();origin='http://127.0.0.1:'+service.server.address().port;}
async function stop(){if(service){await service.close();service=null;}}
async function req(path,scope,body,method=body===undefined?'GET':'POST'){
 const url=new URL(path,origin);if(scope)url.searchParams.set('workspace',scope);
 const res=await fetch(url,{method,headers:{origin,...(body===undefined?{}:{'content-type':Buffer.isBuffer(body)?'application/octet-stream':'application/json'})},body:body===undefined?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body)});
 const data=(res.headers.get('content-type')??'').includes('json')?await res.json():Buffer.from(await res.arrayBuffer());return {status:res.status,data};
}
async function ok(path,scope,body,method){const r=await req(path,scope,body,method);assert.ok(r.status>=200&&r.status<300,method+' '+path+' '+scope+' '+r.status+' '+JSON.stringify(r.data).slice(0,800));return r.data;}
async function saveShot(scope,source,api=projectApi){
 const initial=await req(api+'/storyboard-draft',scope);assert.ok([200,404].includes(initial.status));const snap=initial.data;
 const doc={projectId:project,warnings:snap.storyboard.warnings,shots:[{id:shot,draftAdded:true,source,start:0,end:0,duration:1,narration:'',prompt:'测试镜头',referenceIds:[],candidateIds:[],captionTexts:[],locked:false}]};
 return ok(api+'/storyboard-draft',scope,{baseRevision:0,sources:snap.sources,doc},'PUT');
}
const cli=(file,args,opts={})=>exec(file,args,{cwd:temp,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:90000,...opts});
const migration=(...args)=>cli(process.execPath,[join(here,'tools/register-workspace.mjs'),'--root',original,'--id','science','--name','科普工作区',...args]);
async function seed(){
 for(let i=1;i<=12;i++){
   const name=i===1?project:'第'+String(i).padStart(2,'0')+'期-留档'+i,dir=join(original,name,'制作');
   mkdir(join(dir,'assets'));put(join(dir,'project.json'),{shots:[],captions:[]});put(join(dir,'draft.json'),{shots:[],captions:[]});put(join(dir,'production.json'),{videos:[]});put(join(original,name,'策划稿.md'),'# 第'+i+'期原稿\n');
 }
 for(const dir of ['Inbox','品牌','角色库','音效库'])put(join(original,dir,'fixture.md'),dir+' must survive unchanged');
 for(const file of ['README.md','反常识科普.md','工程规范.md','.gitignore'])put(join(original,file),'# '+file);
 for(const s of ['watermarks.json','watermarks.all.json','watermarks.example.json'])put(join(original,s),{science:{name:'SCIENCE',id:'LAB'}});
 put(join(original,project,'制作/assets/same.png'),red);
 await start(old,original);await saveShot(null,'assets/same.png');
 const settings={prompt:'历史回执测试，单次',referenceIds:[]}, {preview}=await ok(first,null,{action:'preview',settings});
 await ok(first,null,{action:'submit',confirmed:true,digest:preview.digest,settings});legacyId=preview.requestId;
 const path=join(studio,'outputs',legacyId+'.png');put(path,red);
 Object.assign(rows.get(legacyId),{state:'complete',result:JSON.stringify({path,format:'png',bytes:red.length,sha256:sha(red),browserResult:{imageKey:sha(red)}})});
 legacyReceipt=await ok(first,null,{action:'collect',confirmed:true,requestId:legacyId});assert.ok(legacyReceipt.asset?.sha256);
 // Baseline rendered pixels, not just expected high-level JSON or encoded file size.
 const proof=await ok(projectApi+'/export',null,{baseRevision:1});
 const film=join(original,project,proof.file);
 oldFilmFrames=exec(process.env.FFMPEG||'ffmpeg',['-v','error','-i',film,'-map','0:v','-vf','scale=32:48,format=rgb24','-f','rawvideo','pipe:1']);
 const job=await ok(projectApi+'/renders',null,{baseRevision:1,preset:'standard'});let j=job;
 for(let i=0;i<140&&!['completed','failed','cancelled'].includes(j.status);i++){await delay(250);j=await ok(projectApi+'/renders/'+job.id);}
 assert.equal(j.status,'completed',JSON.stringify(j));oldRenderId=job.id;oldRenderSHA=j.result.sha256;
 await stop();assert.deepEqual(calls,[legacyId]);assert.ok(existsSync(join(original,project,'制作/renders/.jobs.sqlite')),'Expected actual legacy render history');
}
async function run(){
 if(!await check('真实旧版登记前：12 期 + 普通库 + 已收录的首帧回执',seed))return;
 const before=snapshots(original);
 if(!await check('dry-run 不改变任何文件；apply 后可重跑，保留原始业务文件',async()=>{
   migration();assert.deepEqual(snapshots(original),before);migration('--apply');const after=snapshots(original);migration('--apply');assert.deepEqual(snapshots(original),after);
   for(const [p,h] of Object.entries(before))assert.equal(after[p],h,p);
   assert.equal(read(join(original,'workspace.json')).id,'science');assert.ok(readFileSync(join(original,'AGENTS.md'),'utf8').length>20);
   return {filesBefore:Object.keys(before).length,filesAfter:Object.keys(after).length,legacyId};
 }))return;
 renameSync(original,moved);const dummy=join(temp,'unregistered');mkdir(dummy);
 await start(createWorkbench,dummy);
 if(!await check('工作区发现、不同主题下创建同名期号，无需数据库',async()=>{
   assert.ok((await ok('/api/workspaces')).workspaces.some(w=>w.id==='science'&&w.available));
   await ok('/api/workspaces',null,{id:'travel',name:'旅行工作区',defaults:{style:'travel',exportPreset:'enhanced'}});
   await ok('/api/projects','travel',{number:1,name:'样片'});let ls=await ok('/api/projects','science');assert.equal(ls.projects.length,12);
   assert.equal((await ok('/api/projects','travel')).projects.length,1);assert.equal((await req('/api/projects','missing')).status>=400,true);
   const tr=join(collection,'travel',project,'制作'),conf=read(join(tr,'project.json'));assert.deepEqual([conf.size,conf.bgm_db,conf.effects_db,conf.exportPreset],[72,-14,-9,'enhanced']);assert.equal(read(join(tr,'production.json')).episode,'travel_ep01');assert.equal((await req('/api/projects','travel',{number:1,name:'重号'})).status,409);
   return {project,travelConfig:conf};
 }))return;
 await check('相同期名和路径、不同像素：上传、返回的素材链接、旧回执、任务归属',async()=>{
  const upload=await ok(projectApi+'/assets/import?name=same.png','travel',blue);assert.equal(new URL(upload.url,origin).searchParams.get('workspace'),'travel');assert.equal(sha((await ok(upload.url)).valueOf()),sha(blue));
  const science=(await ok(projectApi+'/assets','science')).assets.find(a=>a.name==='same.png');assert.ok(science);assert.equal(new URL(science.url,origin).searchParams.get('workspace'),'science');assert.equal(sha(await ok(science.url)),sha(red));
  const old=(await ok(first,'science')).records.find(r=>r.requestId===legacyId);assert.ok(old?.asset?.sha256===sha(red),JSON.stringify(old));
  assert.deepEqual(calls,[legacyId]);
  connected=false;
  try{const copy=(await ok(first,'science')).records.find(r=>r.requestId===legacyId);assert.ok(copy?.asset);assert.equal(sha(await ok(copy.asset.url)),sha(red));assert.equal(copy.collect,false);}finally{connected=true;}
  const history=await ok(projectApi+'/renders/'+oldRenderId,'science');assert.equal(history.status,'completed');assert.equal(history.result.sha256,oldRenderSHA);assert.equal(sha(await ok(history.result.mediaUrl)),oldRenderSHA);
  assert.equal((await req(projectApi+'/renders/'+oldRenderId,'travel')).status,404);
  const own=await ok('/api/tasks','science'),other=await ok('/api/tasks','travel');assert.ok(own.tasks.some(t=>t.id===legacyId),JSON.stringify(own));assert.ok(!other.tasks.some(t=>t.id===legacyId));
  assert.equal((await req('/api/tasks/'+legacyId,'travel')).status,404);assert.ok((await req('/api/tasks/'+legacyId+'/actions','travel',{action:'resume',confirmed:true})).status>=400);assert.equal(actions.length,0);assert.deepEqual(calls,[legacyId]);
  return {shaScience:sha(red),shaTravel:sha(blue),oldId:legacyId,submissionCount:calls.length};
 });
 await check('停服直接编辑 → 重启打开同一草稿 → 各自正式导出',async()=>{
  await stop();
  const travelRoot=join(collection,'travel');
  const trManifest=read(join(travelRoot,'workspace.json'));put(join(travelRoot,'workspace.json'),{...trManifest,defaults:{style:'tutorial',exportPreset:'standard'}});
  const dir=join(travelRoot,project,'制作'),conf=read(join(dir,'project.json'));assert.deepEqual([conf.size,conf.bgm_db,conf.effects_db,conf.exportPreset],[72,-14,-9,'enhanced']);
  // This mirrors an agent editing an untouched project, rather than bypassing an active draft revision lock.
  put(join(dir,'project.json'),{...conf,shots:[{id:'direct',source:'assets/same.png',start:0,end:1,narration:'离线创作'}],captions:[]});
  put(join(dir,'draft.json'),{shots:[{id:'direct',source:'assets/same.png',start:0,end:1}],captions:[]});
  await start(createWorkbench,dummy);await ok('/api/projects','travel',{number:2,name:'新设置'});
  const fresh=read(join(travelRoot,'第02期-新设置','制作/project.json'));assert.deepEqual([fresh.size,fresh.bgm_db,fresh.effects_db,fresh.exportPreset],[80,-22,-24,'standard']);
  const loaded=await req(projectApi+'/storyboard-draft','travel');assert.ok([200,404].includes(loaded.status));const live=loaded.data;assert.ok(live.storyboard.shots.some(s=>s.source==='assets/same.png'));assert.ok(!live.storyboard.warnings.some(w=>w.includes('production.videos')),live.storyboard.warnings.join(' '));assert.equal(live.storyboard.shots[0].id,'direct','未加载离线添加的镜头');
  const doc={projectId:project,shots:live.storyboard.shots,warnings:live.storyboard.warnings};const saved=await ok(projectApi+'/storyboard-draft','travel',{baseRevision:0,sources:live.sources,doc},'PUT');
  for (const [scope,revision,expected] of [['science',1,'red'],['travel',saved.version,'blue']]){
    const preset=(await ok(projectApi+'/renders',scope)).defaultPreset;assert.equal(preset,scope==='travel'?'enhanced':'standard');
    const render=await ok(projectApi+'/renders',scope,{baseRevision:revision,preset});let state=render;
    for(let i=0;i<150&&!['failed','completed','interrupted','cancelled'].includes(state.status);i++){await delay(400);state=await ok(projectApi+'/renders/'+render.id,scope);}
    assert.equal(state.status,'completed',JSON.stringify(state));assert.equal(state.result.frames,scope==='travel'?60:30);const film=join(collection,scope,project,state.result.file);
    assert.equal(new URL(state.result.mediaUrl,origin).searchParams.get('workspace'),scope);assert.equal(sha(await ok(state.result.mediaUrl)),sha(readFileSync(film)));
    const rgb=exec(process.env.FFMPEG||'ffmpeg',['-v','error','-i',film,'-vf','crop=40:40:500:600,scale=1:1','-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
    assert.ok(expected==='red'?rgb[0]>rgb[2]*2:rgb[2]>rgb[0]*2,'exported opposite workspace pixels: '+rgb.toJSON().data);
    if(scope==='science'){
      const verify=await ok(projectApi+'/export','science',{baseRevision:revision});
      const pixels=exec(process.env.FFMPEG||'ffmpeg',['-v','error','-i',join(moved,project,verify.file),'-map','0:v','-vf','scale=32:48,format=rgb24','-f','rawvideo','pipe:1']);
      assert.equal(sha(pixels),sha(oldFilmFrames),'迁移前后同一草稿校样解码像素不同');
    }
    assert.equal((await req(projectApi+'/renders/'+render.id,scope==='travel'?'science':'travel')).status,404);
  }
  const oldDb='制作/renders/.jobs.sqlite';
  assert.equal(sha(readFileSync(join(moved,project,oldDb))),before[project+'/'+oldDb]);assert.ok(!existsSync(join(collection,'travel',project,oldDb)));assert.ok(existsSync(join(collection,'travel',project,'制作/renders/.jobs.json')));
  return {runs:2,framesPerRun:[30,60],presets:['standard','enhanced'],decodedColors:['red','blue']};
 });
 await check('同一输入和全局 fallback，水印取各自工作区文件',async()=>{
  const tr=join(collection,'travel'),manifest=read(join(tr,'workspace.json'));put(join(tr,'brand','local.json'),{travel:{name:'TRAVEL',id:'WALK'}});
  put(join(tr,'workspace.json'),{...manifest,watermarkConfig:'brand/local.json'});
  const ff=process.env.FFMPEG||'ffmpeg';let src;
  for(const ws of ['science','travel']){
   const dir=join(collection,ws,project,'制作');mkdir(join(dir,'renders','watermarkQA'));
   const film=join(dir,'renders','watermarkQA','film.mp4');if(src)copyFileSync(src,film);else{cli(ff,['-v','error','-f','lavfi','-i','color=c=navy:s=270x480:r=24','-t','1','-c:v','libx264','-pix_fmt','yuv420p',film]);src=film;}
   const out=join(dir,'renders','qa-wm');
   cli(process.env.PYTHON||'python3',[join(here,'tools/videokit.py'),'watermark',film,out,'--all','--seed','17']);
   const receipt=read(join(out,'watermarks.json'));const expected=join(collection,ws,ws==='science'?'watermarks.json':'brand/local.json');assert.equal(receipt.config,sha(readFileSync(expected)),JSON.stringify(receipt));assert.ok(existsSync(join(out,ws+'.mp4')));assert.ok(!existsSync(join(out,(ws==='science'?'travel':'science')+'.mp4')));
  }return {science:'science.mp4',travel:'travel.mp4'};
 });
 await check('真 Chrome：同浏览器设备两个窗口分别锁定范围、工作台/分镜/刷新和移动端',async()=>{
  const opts={headless:true};if(process.env.TEST_CHROMIUM)opts.executablePath=process.env.TEST_CHROMIUM;
  browser=await chromium.launch(opts);report.browser=browser.version();const errors=[];
  for (const [w,h] of [[1440,900],[393,852]]){
   const c=await browser.newContext({viewport:{width:w,height:h},isMobile:w===393,hasTouch:w===393,serviceWorkers:'block'});
   await c.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==origin){report.requestsOutside.push(u.href);return route.abort();}return route.continue();});
   const a=await c.newPage(),b=await c.newPage();for(const [p,ws] of [[a,'science'],[b,'travel']]){
    p.setDefaultTimeout(10000);p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{const u=new URL(r.url());const expected=new URL(p.url()).searchParams.get('workspace')||ws;if((u.pathname.startsWith('/api/')&&u.pathname!=='/api/workspaces'||u.pathname.startsWith('/media/'))&&u.searchParams.get('workspace')!==expected)errors.push('wrong scope '+u.pathname+'?'+u.searchParams);});
    await p.goto(origin+'/?workspace='+ws);await p.getByRole('button',{name:project,exact:true}).click();await p.locator('#current-project',{hasText:project}).waitFor();await p.locator('#storyboard-link').waitFor();
    const url=await p.locator('#storyboard-link').getAttribute('href');assert.equal(new URL(url,origin).searchParams.get('workspace'),ws);
   }
   for(const [p,ws] of [[b,'travel'],[a,'science']]){
    await p.locator('#storyboard-link').click();await p.locator('#shot-list button[data-id]').first().waitFor();await p.reload();await p.locator('#shot-list button[data-id]').first().waitFor();assert.equal(new URL(p.url()).searchParams.get('workspace'),ws);
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    const s=join(evidence,w+'-'+ws+'.png');await p.screenshot({path:s,animations:'disabled'});report.screenshots.push(basename(s));
   }
   // Switch one tab using the actual selector; the other must remain on its previously opened workspace.
   await b.goto(origin+'/?workspace=travel');await b.getByRole('button',{name:/切换工作区/}).click();const chooser=b.getByRole('dialog');
   await chooser.getByRole('button',{name:/科普工作区/}).click();await b.waitForURL(u=>u.searchParams.get('workspace')==='science');
   assert.equal(new URL(a.url()).searchParams.get('workspace'),'science');
   await c.close();
  }assert.deepEqual(errors,[]);assert.deepEqual(report.requestsOutside,[]);return {viewports:['1440x900','393x852'],sameBrowserTabs:true};
 });
}
try{console.log('Evidence:',evidence);await run();}catch(e){console.error(e);report.checks.push({name:'Harness',status:'FAIL',error:String(e.stack)});}finally{try{await browser?.close();await stop();}finally{report.outcome=report.checks.length===7&&report.checks.every(c=>c.status==='PASS')?'PASS':'FAIL';writeReport();console.log(report.outcome,evidence);if(report.outcome!=='PASS')process.exitCode=1;}}
