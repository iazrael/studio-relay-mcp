import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, symlink, rm, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createWorkbench as realWorkbench } from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});
import { execFileSync } from 'node:child_process';
const root=fileURLToPath(new URL('..',import.meta.url));
const fixture=join(root,'../../examples/demo/jiangnan-portrait.jpg');
const id='第01期-新片';
const author=async(t,enabled=true)=>{
  const dir=await mkdtemp(join(tmpdir(),'studio-authoring-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const projects=join(dir,'projects'); await mkdir(projects);
  const old=process.env.STUDIO_WORKBENCH_WRITE;
  if(enabled)process.env.STUDIO_WORKBENCH_WRITE='1';else delete process.env.STUDIO_WORKBENCH_WRITE;
  const app=createWorkbench({projectsRoot:projects,staticDir:join(root,'web'),port:0,host:'127.0.0.1',dbPath:join(dir,'unused.sqlite')});
  if(old===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=old;
  await app.start();t.after(()=>app.close());return {dir,projects,origin:'http://127.0.0.1:'+app.server.address().port};
};
const post=(origin,url,data,headers={})=>fetch(origin+url,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify(data)});
test('创建/导入 HTTP 安全边界；同名与错误媒体不写旧内容',async t=>{
  const {origin,projects}=await author(t);
  assert.equal((await post(origin,'/api/projects',{number:1,name:'../外部'})).status,400);
  assert.equal((await post(origin,'/api/projects',{number:1,name:'新片'},{origin:'http://example.invalid'})).status,403);
  assert.equal((await post(origin,'/api/projects',{number:1,name:'新片'})).status,201);
  assert.equal((await post(origin,'/api/projects',{number:1,name:'新片'})).status,409);
  const send=async(name,data)=>fetch(origin+'/api/projects/'+encodeURIComponent(id)+'/assets/import?name='+encodeURIComponent(name),{method:'POST',headers:{origin,'content-type':'application/octet-stream'},body:data});
  const data=await readFile(fixture);
  assert.equal((await send('图.jpg',data)).status,201);
  assert.equal((await send('图.jpg',Buffer.from('fake'))).status,409);
  assert.equal((await send('坏.jpg',Buffer.from('fake'))).status,415);
  assert.equal((await send('文件.txt',data)).status,415);
  assert.equal((await send('../bad.jpg',data)).status,400);
  const folder=join(projects,id,'制作/assets');assert.deepEqual(await readFile(join(folder,'图.jpg')),data);
  assert.deepEqual(await readdir(folder),['图.jpg']);
  const concurrent=await Promise.all([send('并发.jpg',data),send('并发.jpg',data)]);
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[201,409]);
  assert.deepEqual(await readFile(join(folder,'并发.jpg')),data);
  assert.equal((await readdir(folder)).some(n=>n.startsWith('.import-')),false);
  const link=join(folder,'指向.jpg');await symlink(fixture,link);
  assert.equal((await send('指向.jpg',data)).status,409);
});
test('默认只读不能创建项目',async t=>{
  const {origin,projects}=await author(t,false);
  assert.equal((await post(origin,'/api/projects',{number:1,name:'新片'})).status,403);
  assert.deepEqual(await readdir(projects),[]);
});
for(const viewport of [{width:390,height:844},{width:1440,height:900}])
test(`浏览器 ${viewport.width} 空目录→导入媒体→添加/撤回/保存三个镜头→刷新`,async t=>{
  const {origin,dir,projects}=await author(t);
  const video=join(dir,'视频.mp4');
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-loop','1','-i',fixture,'-t','2','-vf','scale=270:360','-pix_fmt','yuv420p','-movflags','+faststart',video]);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport});p.setDefaultTimeout(10000);
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.goto(origin);await p.locator('#create-project').click();
  assert.equal(await p.locator('#project-write-note').textContent(),'本机 · 可制作');
  await p.locator('#project-number').fill('1');await p.locator('#project-name').fill('新片');
  await p.getByRole('button',{name:'创建项目',exact:true}).click();
  await p.locator('#current-project',{hasText:id}).waitFor();
  const evidence=process.env.WORKBENCH_SHOTS;
  const snap=async name=>{if(!evidence)return;await mkdir(evidence,{recursive:true});await p.waitForTimeout(350);await p.screenshot({path:join(evidence,`${viewport.width}-${name}.png`),animations:'disabled'});};
  await snap('created');
  await p.locator('#asset-files').setInputFiles([fixture,video]);
  await p.locator('#import-status',{hasText:'已导入 2 个素材'}).waitFor();
  await snap('assets');
  const output=join(projects,id,'制作'),original=await readFile(join(output,'draft.json'));
  await p.locator('#storyboard-link').click();
  for (const name of ['jiangnan-portrait.jpg','视频.mp4','jiangnan-portrait.jpg']){
    if(await p.locator('#back-to-list').isVisible())await p.locator('#back-to-list').click();
    await p.locator('#add-shot').click();
    await p.locator('#shot-source').selectOption({label:name});
    await p.locator('#shot-duration').fill('2');
    await p.locator('#confirm-add-shot').click();
  }
  assert.equal(await p.locator('#shot-list button[data-id]').count(),3);
  await p.locator('#undo').click();
  assert.equal(await p.locator('#shot-list button[data-id]').count(),2);
  if(await p.locator('#back-to-list').isVisible())await p.locator('#back-to-list').click();
  await p.locator('#add-shot').click();await p.locator('#shot-source').selectOption({label:'jiangnan-portrait.jpg'});await p.locator('#shot-duration').fill('2');
  await p.locator('#confirm-add-shot').click();
  const res=p.waitForResponse(r=>r.url().endsWith('/storyboard-draft')&&r.request().method()==='PUT');
  await p.locator('#save').click();assert.ok((await res).ok());
  await snap('three-shots');
  await p.reload();await p.locator('#shot-count',{hasText:'3 个镜头'}).waitFor();
  const shots=await p.locator('#shot-list button[data-id]').evaluateAll(a=>a.map(b=>b.dataset.id));
  assert.equal(new Set(shots).size,3);assert.ok(shots.every(id=>id.startsWith('shot-new-')));
  assert.deepEqual(await readFile(join(output,'draft.json')),original);
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  assert.deepEqual(errors,[]);
});

test('新增镜头经草稿版本校验；伪造路径、移动锁镜和并发旧版不落盘',async t=>{
  const {origin,projects}=await author(t);
  assert.equal((await post(origin,'/api/projects',{number:1,name:'新片'})).status,201);
  const upload=await fetch(origin+'/api/projects/'+encodeURIComponent(id)+'/assets/import?name=source.jpg',{method:'POST',headers:{origin,'content-type':'application/octet-stream'},body:await readFile(fixture)});
  assert.equal(upload.status,201);
  const url=origin+'/api/projects/'+encodeURIComponent(id)+'/storyboard-draft';
  const loaded=await (await fetch(url)).json();
  const make=(n,source='assets/source.jpg')=>({id:'shot-new-00000000-0000-4000-8000-'+String(n).padStart(12,'0'),draftAdded:true,source,start:0,end:0,duration:4,captionTexts:[],narration:'',prompt:'',referenceIds:[],locked:false,candidateIds:[]});
  const doc=shots=>({projectId:id,shots,warnings:[]});
  const save=(version,shots)=>fetch(url,{method:'PUT',headers:{origin,'content-type':'application/json'},body:JSON.stringify({baseRevision:version,...(!version?{sources:loaded.sources}:{}),doc:doc(shots)})});
  const first=make(1),second=make(2);
  assert.equal((await save(0,[make(3,'assets/missing.jpg')])).status,400);
  assert.equal((await save(0,[make(3,'../outside.jpg')])).status,400);
  const disk=join(projects,id,'制作','workbench-draft.json');
  await assert.rejects(readFile(disk),err=>err.code==='ENOENT');
  assert.equal((await save(0,[first])).status,200);
  assert.equal((await save(1,[{...first,source:'assets/missing.jpg'}])).status,400);
  const locked={...first,locked:true};assert.equal((await save(1,[locked])).status,200);
  const snapshot=await readFile(disk);
  assert.equal((await save(2,[second,locked])).status,400);
  assert.equal((await save(2,[second])).status,400);
  assert.deepEqual(await readFile(disk),snapshot);
  const race=await Promise.all([save(2,[locked,second]),save(2,[locked,make(4)])]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const current=await (await fetch(url)).json();
  assert.equal(current.draft.shots.length,2);
  assert.deepEqual(current.draft.shots[0],locked);
});

test('首页写入状态：未回执不显示可写，兼容只读与读取失败',async t=>{
  const {origin}=await author(t,false);
  const browser=await chromium.launch();t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1440,height:900}});
  await p.goto(origin);
  await p.locator('#project-write-note',{hasText:'本机 · 只读'}).waitFor();
  assert.equal(await p.locator('#create-project').isHidden(),true);
  for(const response of [{status:200,body:JSON.stringify({projects:[]})},{status:503,body:JSON.stringify({error:'测试目录暂不可用'})}]){
    let finish;
    const hold=new Promise(resolve=>{finish=resolve;});
    await p.route('**/api/projects',async route=>{await hold;await route.fulfill({...response,contentType:'application/json'});});
    await p.reload({waitUntil:'domcontentloaded'});
    try{
      assert.equal(await p.locator('#project-write-note').textContent(),'本机 · 正在读取');
      assert.equal(await p.locator('#create-project').isHidden(),true);
    }finally{finish();}
    const expected=response.status===200?'本机 · 只读':'本机 · 权限未确认';
    await p.locator('#project-write-note',{hasText:expected}).waitFor();
    assert.equal(await p.locator('#create-project').isHidden(),true);
    assert.equal(await p.locator('#import-assets').isHidden(),true);
    await p.unroute('**/api/projects');
  }
});

test('手机空工程可立即选择导入，失败反馈仅属于素材库',async t=>{
  const {origin}=await author(t); await post(origin,'/api/projects',{number:1,name:'新片'});
  const browser=await chromium.launch(); t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:393,height:852},isMobile:true,hasTouch:true});
  await p.goto(origin+'/?project='+encodeURIComponent(id));
  const primary=p.getByRole('button',{name:'从文件导入',exact:true});
  await primary.waitFor();
  assert.ok((await primary.boundingBox()).height>=44);
  const [chooser]=await Promise.all([p.waitForEvent('filechooser'),primary.click()]);
  await chooser.setFiles(fixture);
  await p.locator('#import-status',{hasText:'已导入 1 个素材'}).waitFor();
  await p.locator('#asset-files').setInputFiles({name:'bad.jpg',mimeType:'image/jpeg',buffer:Buffer.from('bad')});
  await p.locator('#import-status',{hasText:'bad.jpg'}).waitFor();
  await p.locator('#asset-tabs [data-view=outputs]').click();
  assert.equal(await p.locator('#import-status').isVisible(),false);
  await p.getByText('尚无成片',{exact:true}).waitFor();
  await p.getByRole('button',{name:'查看素材'}).click();
  await p.locator('#import-status',{hasText:'bad.jpg'}).waitFor();
});
