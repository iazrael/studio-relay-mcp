// Frozen measurement rules from 9454262 mobile-baseline.mjs. The
// acceptance may fail on a candidate: keep the findings and screenshots,
// not just the process exit code. iPhone 15 Pro uses CSS 393x852 / DPR3.
import {chromium} from 'playwright';
import {createWorkbench} from '../workbench-fixture.mjs';
import {mockMcp,makeRecord} from '../mcp-fixture.mjs';
import {makeFixture,issue} from './workbench-fixture.mjs';
import {existsSync,mkdtempSync,mkdirSync,copyFileSync,statSync,writeFileSync,readFileSync,rmSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const root=realpathSync(mkdtempSync(join(tmpdir(),'phase5-mobile-'))),projects=join(root,'projects'),studio=join(root,'fake-studio');mkdirSync(projects);mkdirSync(join(studio,'outputs'),{recursive:true});mkdirSync(join(studio,'inputs'),{recursive:true});const dir=makeFixture(projects);
const rows=new Map(),source=join(dir,'assets/moving.mp4'),output=join(studio,'outputs/local-audit-video.mp4');copyFileSync(source,output);
const hash=createHash('sha256').update(readFileSync(output)).digest('hex');
const created=new Date().toISOString();
for(const [id,state,result] of [['local-audit-video','complete',{path:output,bytes:statSync(output).size,sha256:hash,clip_id:'fixture',browserResult:{clip_id:'fixture'}}],['local-audit-unknown','uncertain',{pending:true}],['local-audit-running','submitted',{}]]){
 const row = {...makeRecord(id,'flow_video',{request_id:id,prompt:'纯测试视频',model:'fixture',duration_seconds:4},state,result),created};rows.set(row.id,row);
}
process.env.STUDIO_WORKBENCH_WRITE='1';const app=createWorkbench({projectsRoot:projects,mcp:mockMcp(()=>({rows,root:studio})),host:'127.0.0.1',port:0});await app.start();
const origin='http://127.0.0.1:'+app.server.address().port,id=encodeURIComponent(issue),api=origin+'/api/projects/'+id;
const before=await(await fetch(api+'/storyboard-draft')).json();const r=await fetch(api+'/storyboard-draft',{method:'PUT',headers:{origin,'content-type':'application/json'},body:JSON.stringify({baseRevision:0,sources:before.sources,doc:{projectId:issue,shots:before.storyboard.shots,warnings:[]}})});if(!r.ok)throw Error(await r.text());
const reports=[],paths=[],issues=[],external=[];
const scope=process.env.WORKBENCH_PHASE5_SCOPE??'all';
let browser;
const out=mkdtempSync(join(process.env.WORKBENCH_EVIDENCE_ROOT||tmpdir(),'studio-phase5-layout-'));
console.log('Evidence:',out);
const only=process.env.WORKBENCH_PHASE5_VIEWPORT?.split('x').map(Number);
const viewports=only?[only]:[[393,852],[320,640],[430,932],[852,393],[1440,900]];
const baseline={320:{home:531,library:202.5,asset:330.6,tasks:287,taskDetail:549,storyboard:334.5,shot:175.2,review:179.2,timeline:96},393:{home:743,library:449.5,asset:440.8,tasks:499,taskDetail:761.4,storyboard:484,shot:266.4,review:357.8,timeline:220}};
const budgets={320:{home:['.projects__list',531],library:['#stage',320],asset:['#preview img',330.6],tasks:['#stage',380],taskDetail:['.detail__scroll',549],storyboard:['.sb-shots',390],shot:['.sb-media',200],review:['.sb-review__media',200],timeline:['.timeline-tracks',176]},393:{home:['.projects__list',743],library:['#stage',520],asset:['#preview img',440.8],tasks:['#stage',560],taskDetail:['.detail__scroll',761],storyboard:['.sb-shots',520],shot:['.sb-media',266],review:['.sb-review__media',350],timeline:['.timeline-tracks',264]}};

const states={
 home:{chrome:['.topbar','.project-list-bar'],content:['.projects__list','.projects__list>li:first-child']},
 library:{chrome:['.topbar','.library__nav','.project-overview','.asset-tabs','.toolbar','#mobile-library-context'],content:['#stage','.card:first-child']},
 asset:{chrome:['.preview__bar','.preview__meta','.preview__actions'],content:['.preview','#preview img','#preview video']},
 tasks:{chrome:['.topbar','.task-context','.metabar','.task-diagnostics','#recovery-strip','.toolbar'],content:['#stage','.task-row:first-of-type']},
 taskDetail:{chrome:['.detail__bar','.banner','.task-actions'],content:['.detail__scroll','.media-item__body','.job-diagnostics']},
 storyboard:{chrome:['.topbar','.sb-list__head','.sb-prepare-next','#production-readiness','.sb-statusbar'],content:['.sb-shots','.sb-shot:first-of-type']},
 shot:{chrome:['.topbar','.sb-detail__bar','.sb-monitor__head','.sb-transport','.sb-statusbar'],content:['.sb-media','.sb-workspace','#editor']},
 review:{chrome:['.topbar','.sb-detail__bar','.sb-review>summary','.sb-review__switch','.sb-review__card label','.sb-review__controls','.sb-statusbar'],content:['.sb-review__media','.sb-review__form','.sb-workspace']},
 timeline:{chrome:['.topbar','.sb-monitor__head','.sb-transport','.timeline-bar','.timeline-inspector','.sb-statusbar','.timeline-note'],content:['.sb-media','.timeline-preview','.timeline-preview video','.timeline-preview img','.timeline-tracks','.timeline-picture','.timeline-captions']}
};
async function shot(p,state,width,mode='light'){
 await p.waitForTimeout(180);const expectedViewport=p.viewportSize();const m=await p.evaluate(({state,spec})=>{
  const H=innerHeight,W=innerWidth;
  const usable=e=>{const r=e.getBoundingClientRect();const s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'};
  function rect(e){if(!e||!usable(e))return null;const r=e.getBoundingClientRect();let t=Math.max(0,r.top),b=Math.min(H,r.bottom),l=Math.max(0,r.left),rr=Math.min(W,r.right);for(let n=e.parentElement;n&&n!==document.body;n=n.parentElement){const s=getComputedStyle(n),nr=n.getBoundingClientRect();if(['auto','scroll','hidden','clip'].includes(s.overflowY)){t=Math.max(t,nr.top);b=Math.min(b,nr.bottom);}if(['auto','scroll','hidden','clip'].includes(s.overflowX)){l=Math.max(l,nr.left);rr=Math.min(rr,nr.right);}}return {y:+r.y.toFixed(1),height:+r.height.toFixed(1),visibleHeight:+Math.max(0,b-t).toFixed(1),width:+r.width.toFixed(1),top:t,bottom:b,left:l,right:rr};}
  const find=sels=>Object.fromEntries(sels.map(sel=>[sel,[...document.querySelectorAll(sel)].map(rect).filter(q=>q&&q.visibleHeight>0)]));
  const chrome=find(spec.chrome),content=find(spec.content);
  const sumUnion=rows=>{const intervals=rows.filter(r=>r.bottom>r.top).map(r=>[r.top,r.bottom]).sort((a,b)=>a[0]-b[0]);let total=0,end=0;for(const [t,b] of intervals){if(b>end){total+=b-Math.max(t,end);end=b;}}return +total.toFixed(1);};
  const within=state==='taskDetail'?document.querySelector('#detail'):state==='asset'?document.querySelector('#preview'):document;
  const controls=[...within.querySelectorAll('button,a,input,select,summary,[role=button]')].map(e=>{let r=rect(e);if(!r||r.visibleHeight<=0||r.right<=r.left)return null;const center=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);if(center&&!e.contains(center)&&center!==e)return null;return {label:e.getAttribute('aria-label')||e.innerText||e.title||e.getAttribute('placeholder')||'',...r,disabled:e.disabled??false};}).filter(Boolean);
  const controlBands=sumUnion(controls);
  const targets=[...within.querySelectorAll('button,a.btn,a[role=button],select,summary,[role=button]')].map(e=>{
    if(!usable(e)||e.disabled||e.closest('[inert]'))return null;
    let hidden=e.closest('details:not([open])');if(hidden&&e!==hidden.querySelector(':scope>summary'))return null;
    const r=rect(e);if(!r||r.visibleHeight<=0||r.right<=r.left)return null;
    const hit=(x,y)=>{const actual=document.elementFromPoint(x,y);return !!actual&&(actual===e||e.contains(actual));};
    const center=hit((r.left+r.right)/2,(r.top+r.bottom)/2);if(!center)return null;
    const raw=e.getBoundingClientRect(),fully=Math.abs(raw.width-(r.right-r.left))<1&&Math.abs(raw.height-r.visibleHeight)<1;
    const pad=Math.min(7,(r.right-r.left)/4,r.visibleHeight/4);
    const samples=[[r.left+pad,r.top+pad],[r.right-pad,r.top+pad],[r.left+pad,r.bottom-pad],[r.right-pad,r.bottom-pad]].map(([x,y])=>hit(x,y));
    return {label:e.getAttribute('aria-label')||e.innerText||e.title||'',selector:e.id?'#'+e.id:e.className,width:r.width,height:r.height,visible:r.visibleHeight,fully,samples,center};
  }).filter(Boolean);
  const tracks=[...document.querySelectorAll('.timeline-tracks .timeline-row')].map(rect).filter(q=>q&&q.visibleHeight>=43.5);
  return {state,width:W,height:H,scrollY,scrollWidth:document.documentElement.scrollWidth,rootWidth:document.documentElement.clientWidth,rootHeight:document.documentElement.clientHeight,visualViewport:window.visualViewport?{width:visualViewport.width,height:visualViewport.height,scale:visualViewport.scale,offsetLeft:visualViewport.offsetLeft,offsetTop:visualViewport.offsetTop}:null,chrome,chromeUnion:sumUnion(Object.values(chrome).flat()),content,controlBands,controls,targets,visibleTracks:tracks.length};
 },{state,spec:states[state]});
 if((width<=430||width===852)&&['library','tasks'].includes(state)&&m.chromeUnion>96)issues.push({state,width,kind:'two-row top chrome exceeds 96px',actual:m.chromeUnion});
 m.expectedViewport=expectedViewport;
 // Mobile Chromium expands its layout viewport and reduces the visual
 // scale if the document overflows. Comparing scrollWidth to that already
 // expanded innerWidth hides the original overflow (Linux +16px).
 if(Math.abs(m.width-expectedViewport.width)>1||Math.abs(m.height-expectedViewport.height)>1||
    m.rootWidth>expectedViewport.width+1||m.rootHeight>expectedViewport.height+1||
    (width<1000&&(Math.abs(m.rootWidth-expectedViewport.width)>1||Math.abs(m.rootHeight-expectedViewport.height)>1))||
    (m.visualViewport&&(Math.abs(m.visualViewport.width-(width<1000?expectedViewport.width:m.rootWidth))>1||Math.abs(m.visualViewport.height-(width<1000?expectedViewport.height:m.rootHeight))>1||Math.abs(m.visualViewport.scale-1)>.005)))issues.push({state,width,kind:'viewport changed by layout overflow',expected:expectedViewport,actual:{innerWidth:m.width,innerHeight:m.height,rootWidth:m.rootWidth,rootHeight:m.rootHeight,visualViewport:m.visualViewport}});
 if(m.scrollWidth>Math.min(expectedViewport.width,m.rootWidth)+1)issues.push({state,width,kind:'page overflow',actual:m.scrollWidth});
 const target=budgets[width]?.[state];
 if(target){const [selector,min]=target;const actual=Math.max(0,...(m.content[selector]??[]).map(r=>r.visibleHeight));if(actual+1<min)issues.push({state,width,kind:'budget',selector,actual,min});m.budget={selector,min,actual,baseline:baseline[width][state],delta:Math.round((actual-baseline[width][state])*10)/10};if(state==='taskDetail'){const media=Math.max(0,...(m.content['.media-item__body']??[]).map(r=>r.visibleHeight));if(media+1<319)issues.push({state,width,kind:'task real media height',actual:media,min:319});}if(state==='timeline'&&m.visibleTracks<3)issues.push({state,width,kind:'complete visual tracks <3',actual:m.visibleTracks});}
 if(state==='timeline'&&m.width>m.height&&m.width<1000&&m.visibleTracks<1)issues.push({state,width,kind:'landscape visible full track',actual:m.visibleTracks});
 if(width<=430||width===852){
  for(const t of m.targets){
   if(!t.label)issues.push({state,width,kind:'unlabelled target',target:t});
   if(t.width<43.5||t.height<43.5)issues.push({state,width,kind:'target <44',target:t});
   else if(t.fully&&t.samples.some(h=>!h))issues.push({state,width,kind:'touch corners',target:t});
  }
 }
 m.mode=mode;m.dpr=await p.evaluate(()=>devicePixelRatio);reports.push(m);await p.screenshot({path:join(out,state+'-'+width+(mode==='dark'?'-dark-preference':'')+'.png'),animations:'disabled',scale:'device'});console.log(state,width,'chrome',m.chromeUnion,'controlBands',m.controlBands,'content',Object.fromEntries(Object.entries(m.content).map(([k,v])=>[k,v.map(r=>r.visibleHeight)])));
}
async function touch(p,locator,label){
 // The task list refreshes from actual read-only events and may replace row
 // DOM while a probe is being scheduled. Its geometry and corner hit test
 // are captured in shot(); use a real locator tap for the live row.
 const stableProbe=['open project','open actual image','select shot 3','open candidate review','review candidate B','open timeline'].includes(label);
 if(stableProbe){
  await locator.tap({trial:true});
  await locator.evaluate(e=>e.scrollIntoView({block:'center',inline:'nearest'}));
  await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 }
 // Real touch taps on the four inner corners of each ordinary navigation/
 // action target. Suppress its click only while probing to avoid submitting
 // an action four times; then the genuine center tap below executes it.
 const box=await locator.evaluate(e=>{
   const r=e.getBoundingClientRect();let t=Math.max(0,r.top),b=Math.min(innerHeight,r.bottom),x=Math.max(0,r.left),rr=Math.min(innerWidth,r.right);
   for(let n=e.parentElement;n&&n!==document.body;n=n.parentElement){const s=getComputedStyle(n),q=n.getBoundingClientRect();
    if(['auto','scroll','hidden','clip'].includes(s.overflowY)){t=Math.max(t,q.top);b=Math.min(b,q.bottom);}
    if(['auto','scroll','hidden','clip'].includes(s.overflowX)){x=Math.max(x,q.left);rr=Math.min(rr,q.right);}
   }
   return {x,y:t,width:Math.max(0,rr-x),height:Math.max(0,b-t)};
 }),viewport=p.viewportSize();
 if(stableProbe&&box&&box.width>=44&&box.height>=44&&box.x>=0&&box.y>=0&&box.x+box.width<=viewport.width+1&&box.y+box.height<=viewport.height+1){
  await locator.evaluate(el=>{
   window.__qaCornerResults=[];window.__qaProbeTarget=el;
   const key=n=>n?.id?'id:'+n.id:n?.dataset?.rowKey?'row:'+n.dataset.rowKey:n?.dataset?.id?'data:'+n.dataset.id:null;
   const expected=key(el);
   window.__qaPointerProbe=e=>{
     const actual=e.target.closest('[data-row-key],[data-id],button,a,summary,[role=button]');
     const identity=key(actual);
     // A refresh can replace a row while it represents exactly the same
     // stable shot/candidate. Prove that actual identity, not object address.
     const same=el===e.target||el.contains(e.target)||(expected!==null&&expected===identity);
     window.__qaCornerResults.push({same,pointer:e.pointerType,expected,actual:identity,oldConnected:el.isConnected,hit:e.target.tagName});
     e.stopImmediatePropagation();
   };
   window.__qaClickProbe=e=>{e.preventDefault();e.stopImmediatePropagation();};
   document.addEventListener('pointerup',window.__qaPointerProbe,true);
   document.addEventListener('click',window.__qaClickProbe,true);
  });
  try{
   for(const [x,y] of [[box.x+7,box.y+7],[box.x+box.width-7,box.y+7],[box.x+7,box.y+box.height-7],[box.x+box.width-7,box.y+box.height-7]])await p.touchscreen.tap(x,y);
   const results=await p.evaluate(()=>window.__qaCornerResults);
   assert.equal(results.length,4,label+' actual corner pointer count');
   if(results.some(r=>!r.same||r.pointer!=='touch'))issues.push({state:label,width:viewport.width,kind:'actual corner tap',results});
   paths.push({action:label+' real four-corner probe',results});
  }finally{await p.evaluate(()=>{document.removeEventListener('pointerup',window.__qaPointerProbe,true);document.removeEventListener('click',window.__qaClickProbe,true);});}
 }else if(stableProbe){paths.push({action:label+' scrollable corner probe',visibleBox:box,reason:'not fully exposed 44x44 at this scroll position'});}
 const before=await p.evaluate(()=>window.__qaTaps?.length??0);
 await locator.tap();
 const after=await p.evaluate(()=>window.__qaTaps??[]);
 assert.ok(after.length>before,'real touch did not reach target '+label);
 paths.push({action:label,target:after.at(-1)});
}
async function runViewport(width,height,mode='light'){
 const ctx=await browser.newContext({viewport:{width,height},deviceScaleFactor:width===393?3:1,isMobile:width<1000,hasTouch:true,serviceWorkers:'block',colorScheme:mode});
 await ctx.addInitScript(()=>{window.__qaTaps=[];document.addEventListener('pointerup',event=>{const e=event.target.closest('button,a,input,select,summary,[role=button]');window.__qaTaps.push({pointer:event.pointerType,target:e?.id||e?.getAttribute('aria-label')||e?.textContent?.trim().slice(0,70)||event.target.tagName});},true);});
 await ctx.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push(route.request().url());return route.abort();});
 const p=await ctx.newPage();p.setDefaultTimeout(10000);
 try{
  await p.goto(origin+'/');await p.locator('#project-list button').first().waitFor();await shot(p,'home',width,mode);
  await touch(p,p.getByRole('button',{name:issue,exact:true}),'open project');await p.locator('#stage .card').first().waitFor();await shot(p,'library',width,mode);
  if(width===393&&mode==='light'){
   const filter=p.getByRole('button',{name:'搜索与筛选',exact:true}), dialog=p.locator('#asset-filter-dialog');
   const beforeCards=await p.locator('#stage .card').count();
   assert.ok(beforeCards>1);assert.equal(await p.locator('#search').isVisible(),false);
   await touch(p,filter,'open asset filter');await dialog.waitFor();assert.equal(await p.locator('#search').count(),1);
   await p.locator('#search').fill('portrait.jpg');
   await touch(p,dialog.getByRole('button',{name:'图片',exact:true}),'filter pictures');
   await p.screenshot({path:join(out,'asset-filter-393.png'),scale:'device'});
   await touch(p,dialog.getByRole('button',{name:'完成筛选',exact:true}),'apply asset filter');
   await p.locator('#stage .card').filter({hasText:'portrait.jpg'}).waitFor();
   assert.equal(await p.locator('#stage .card').count(),1);
   await touch(p,filter,'reopen asset filter');assert.equal(await p.locator('#search').inputValue(),'portrait.jpg');
   await touch(p,dialog.getByRole('button',{name:'清除筛选',exact:true}),'clear asset filter');
   await touch(p,dialog.getByRole('button',{name:'完成筛选',exact:true}),'return to all assets');
   assert.equal(await p.locator('#stage .card').count(),beforeCards);
   const details=p.locator('#project-more-dialog');
   await touch(p,p.getByRole('button',{name:'更多项目操作',exact:true}),'open project context');
   await details.waitFor();assert.equal(await details.locator('#mobile-project-fullname').innerText(),issue);
   await p.screenshot({path:join(out,'project-more-393.png'),scale:'device'});
   await touch(p,details.getByRole('button',{name:'关闭更多项目操作',exact:true}),'close project context');
  }

  await touch(p,p.locator('#stage .card').filter({hasText:'portrait.jpg'}),'open actual image');await p.locator('#preview img').waitFor();await shot(p,'asset',width,mode);
  await p.goto(origin+'/tasks.html');await p.locator('.task-row').first().waitFor();await shot(p,'tasks',width,mode);
  if(width===393&&mode==='light'){
   const filter=p.getByRole('button',{name:'任务筛选',exact:true}),dialog=p.locator('#task-filter-dialog');
   assert.equal(await p.locator('#task-search').isVisible(),false);
   await touch(p,filter,'open task filter');await dialog.waitFor();
   await p.locator('#task-search').fill('local-audit-video');await touch(p,dialog.locator('#state-filter button[data-class=done]'),'filter completed task');
   await p.screenshot({path:join(out,'task-filter-393.png'),scale:'device'});
   await touch(p,dialog.getByRole('button',{name:'完成筛选',exact:true}),'apply task filter');
   assert.equal(await p.locator('.task-row').count(),1);assert.equal(await p.locator('.task-row').getAttribute('data-id'),'local-audit-video');
   await touch(p,filter,'reopen task filter');assert.equal(await p.locator('#task-search').inputValue(),'local-audit-video');
   await touch(p,dialog.getByRole('button',{name:'清除筛选',exact:true}),'clear task filter');
   await touch(p,dialog.getByRole('button',{name:'完成筛选',exact:true}),'return to task list');assert.equal(await p.locator('.task-row').count(),3);
   const details=p.locator('#task-more-dialog');
   await touch(p,p.getByRole('button',{name:'更多任务操作',exact:true}),'open task details context');
   await details.waitFor();assert.ok(await details.locator('#slots-toggle').isVisible());assert.ok(await details.locator('.task-diagnostics summary').isVisible());
   await touch(p,details.getByRole('button',{name:'关闭更多任务操作',exact:true}),'close task details context');
  }

  if(await p.locator('#state-filter [data-class=todo]').getAttribute('aria-pressed')==='true')await touch(p,p.getByRole('button',{name:'查看全部任务',exact:true}),'show task history');
  await touch(p,p.locator('.task-row[data-id="local-audit-video"]'),'open completed task');await p.locator('.detail__scroll .banner').waitFor();await shot(p,'taskDetail',width,mode);
  if(scope==='shell')return;
  await p.goto(origin+'/storyboard.html?project='+id);await p.locator('#shot-list button[data-id]').first().waitFor();
  if(width>=1000&&await p.locator('.timeline-close').isVisible())await p.locator('.timeline-close').click();
  await shot(p,'storyboard',width,mode);
  await touch(p,p.locator('#shot-list button[data-id]').nth(2),'select shot 3');await p.locator('#media video').waitFor();await shot(p,'shot',width,mode);
  await touch(p,p.locator('#shot-review summary').first(),'open candidate review');
  const b=p.getByRole('button',{name:'查看候选 B'});const cards=p.locator('#shot-review .sb-review__card');await cards.nth(1).waitFor({state:'attached'});
  if(await b.isVisible())await touch(p,b,'review candidate B');
  else {const select=p.locator('#shot-review').getByLabel('审片对象',{exact:true});if(await select.isVisible())await select.selectOption('B');}
  await p.locator('#shot-review').evaluate(e=>{const sc=document.querySelector('.sb-workspace');sc.scrollTop+=e.getBoundingClientRect().top-sc.getBoundingClientRect().top;});
  await shot(p,'review',width,mode);
  await touch(p,p.locator('#timeline-open'),'open timeline');
  const draft=p.getByRole('button',{name:'草稿预排',exact:true});if(await draft.getAttribute('aria-pressed')!=='true')await touch(p,draft,'draft preview');
  await p.locator('.timeline-picture').waitFor();await shot(p,'timeline',width,mode);
 if(width<=430){
   const more=p.getByRole('button',{name:'缩放与监听',exact:true});
   if(await more.isVisible()){
    await touch(p,more,'open zoom and monitoring');
    const zoom=p.getByRole('button',{name:'放大',exact:true});
    assert.ok(await zoom.isVisible(),'zoom control must remain reachable');
    paths.push({action:'zoom and monitoring opened',visible:true});
   }
  }
 }finally{await ctx.close();}
}
async function longNamesAndKeyboard(){
 const ctx=await browser.newContext({viewport:{width:393,height:852},deviceScaleFactor:3,isMobile:true,hasTouch:true,serviceWorkers:'block'});
 await ctx.route('**/*',route=>{if(new URL(route.request().url()).origin===origin)return route.continue();external.push(route.request().url());return route.abort();});
 const p=await ctx.newPage();p.setDefaultTimeout(10000);
 try{
  await p.goto(origin+'/');await p.locator('#create-project').tap();await p.locator('#project-number').fill('95');
  await p.locator('#project-name').fill('很长的工程名移动端OriginalProjectLongName');
  await p.getByRole('button',{name:'创建项目',exact:true}).tap();await p.locator('#import-assets').waitFor();
  const filename='超长原始画面文件名用于验证手机素材标题布局_OriginalFootageVeryLongFilenameForTesting.jpg';
  const file=join(root,filename);copyFileSync(join(dir,'assets','portrait.jpg'),file);
  const chooser=p.waitForEvent('filechooser');await p.locator('#import-assets').tap();await(await chooser).setFiles(file);
  await p.locator('#stage .card').filter({hasText:filename}).waitFor();
  await p.getByRole('button',{name:'搜索与筛选',exact:true}).tap();await p.locator('#search').tap();await p.keyboard.type('OriginalFootage');
  assert.equal(await p.locator('#search').inputValue(),'OriginalFootage');await p.setViewportSize({width:393,height:500});
  await p.waitForTimeout(160);const input=await p.locator('#search').boundingBox();
  assert.ok(input&&input.y>=0&&input.y+input.height<=500,'input visible with reduced viewport');
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await p.screenshot({path:join(out,'keyboard-reduced-393.png'),scale:'device'});
  await p.setViewportSize({width:393,height:852});await p.locator('#search').fill('');await p.getByRole('button',{name:'完成筛选',exact:true}).tap();await p.locator('#stage .card').filter({hasText:filename}).tap();
  await p.locator('#preview img').waitFor();assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await p.screenshot({path:join(out,'long-name-preview-393.png'),scale:'device'});
  paths.push({action:'long-name and reduced viewport keyboard test',scope:'Chromium simulated smaller view, not system iOS keyboard',passed:true});
 }finally{await ctx.close();}
}
try{
 browser=await chromium.launch({headless:true,channel:process.env.WORKBENCH_CHROME_CHANNEL||(!existsSync(chromium.executablePath())?'chrome':undefined)});
 for(const [width,height] of viewports)await runViewport(width,height);
 if(scope!=='shell'&&!only){
  // Preference check, not a claim of an implemented dark theme. The
  // current app explicitly opts into a light color-scheme.
  await runViewport(393,852,'dark');
  await longNamesAndKeyboard();
 }
}finally{
 writeFileSync(join(out,'metrics.json'),JSON.stringify(reports,null,2));writeFileSync(join(out,'paths.json'),JSON.stringify(paths,null,2));writeFileSync(join(out,'findings.json'),JSON.stringify({baseline:'9454262',browser:browser?.version(),issues,external},null,2));await browser?.close();await app.close();rmSync(root,{recursive:true,force:true});
 console.log('findings',JSON.stringify(issues));console.log('external',external.length);
}
assert.deepEqual(external,[]);
// Budget failures remain explicit even if other states continue for evidence.
if(issues.length)process.exitCode=1;
