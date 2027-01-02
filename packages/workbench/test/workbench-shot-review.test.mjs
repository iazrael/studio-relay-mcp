import {testFor} from './suite-profile.mjs';
const test=testFor('unit'), integrationTest=testFor('workbench');
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {PNG} from 'pngjs';
import {createWorkbench} from './workbench-fixture.mjs';

const project='第01期-候选审片', encoded=encodeURIComponent(project);
const shots=Array.from({length:10},(_,i)=>({id:'s'+(i+1),start:i*4,end:(i+1)*4,source:'assets/original.png'}));
const candidate={id:'Take B',source:'assets/lilac.png'};
function image(rgb, width=96, height=54) {
  const p=new PNG({width,height});
  for(let n=0;n<p.data.length;n+=4){p.data[n]=rgb[0];p.data[n+1]=rgb[1];p.data[n+2]=rgb[2];p.data[n+3]=255;}
  return PNG.sync.write(p);
}
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'relay-shot-review-')); t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,project,'制作');await mkdir(join(dir,'assets'),{recursive:true});
  const files={'draft.json':JSON.stringify({shots}),'project.json':JSON.stringify({shots:shots.map(s=>({...s,flow:{start_frame:'legacy-reference'}}))}),'production.json':JSON.stringify({videos:[
    {id:'Take B',shot:'s3',source:candidate.source},{id:'No media',shot:'s3'},
    {id:'Colliding',shot:'s3',source:candidate.source},{id:'Colliding',shot:'s3',source:'assets/original.png'},
    {id:'Off-project',shot:'s3',source:'../other.png'},{id:'Link',shot:'s3',source:'assets/link.png'},
  ]}),'assets/original.png':image([21,102,84]),'assets/lilac.png':image([148,92,175],54,96)};
  for(const [name,bytes] of Object.entries(files))await writeFile(join(dir,name),bytes);
  await symlink(join(dir,'assets/original.png'),join(dir,'assets/link.png'));
  const prev=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_WRITE='1';
  let server;try {server=createWorkbench({projectsRoot:root,port:0});}
  finally {if(prev===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=prev;}
  await server.start();t.after(()=>server.close());const origin='http://127.0.0.1:'+server.server.address().port;
  const url=origin+'/api/projects/'+encoded+'/storyboard-draft', get=async()=>await(await fetch(url)).json();
  const put=(payload)=>fetch(url,{method:'PUT',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(payload)});
  return {origin,dir,get,put,files,url};
}
// Check the actual replaced element, not just its wrapper: a portrait image/video
// must fit entirely within the comparison well instead of clipping its lower half.
async function assertComparisonFit(media) {
  const fit=await media.evaluate(node=>{
    const box=node.parentElement.getBoundingClientRect(),r=node.getBoundingClientRect();
    return {fit:getComputedStyle(node).objectFit,boxWidth:box.width,boxHeight:box.height,
      dx:Math.abs(r.left-box.left),dy:Math.abs(r.top-box.top),dw:Math.abs(r.width-box.width),dh:Math.abs(r.height-box.height)};
  });
  assert.equal(fit.fit,'contain');
  assert.ok(Math.abs(fit.boxWidth/fit.boxHeight-4/3)<0.02,JSON.stringify(fit));
  assert.ok(Math.max(fit.dx,fit.dy,fit.dw,fit.dh)<1,JSON.stringify(fit));
}
test('candidate adoption requires unique same-shot binding and local media; locked revision survives rejection',async t=>{
  const {get,put,dir}=await fixture(t),snap=await get();
  const doc={projectId:project,shots:snap.storyboard.shots,warnings:[]};
  const save=async(c,version=0)=>{doc.shots[2].adoptedCandidate=c;return put({doc,baseRevision:version,sources:snap.sources});};
  for(const bad of [{id:'Take B',source:'assets/original.png'},{id:'No media',source:candidate.source},{id:'Colliding',source:candidate.source},{id:'Link',source:'assets/link.png'},{id:'Off-project',source:'../other.png'}]){
    const r=await save(bad);assert.equal(r.status,400,JSON.stringify(bad));
  }
  doc.shots[2].locked=true;
  assert.equal((await save(candidate)).status,200);
  const disk=JSON.parse(await readFile(join(dir,'workbench-draft.json')));
  assert.equal(disk.format,2);assert.deepEqual(disk.doc.shots[2].adoptedCandidate,candidate);
  const copy=structuredClone(disk.doc);delete copy.shots[2].adoptedCandidate;
  assert.equal((await put({doc:copy,baseRevision:1})).status,400);
  assert.equal((await put({doc:disk.doc,baseRevision:0,sources:snap.sources})).status,409);
  assert.equal((await get()).version,1);
});
integrationTest('editor adopts real candidate with an unsaved duration, restores original, picks project reference and persists safely',async t=>{
  const {origin,url,get,dir,files}=await fixture(t);
  const browser=await chromium.launch(process.env.STUDIO_CHROMIUM?{executablePath:process.env.STUDIO_CHROMIUM}:{});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1200,height:670}});page.setDefaultTimeout(6000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/storyboard.html?project='+encoded);
  await page.locator('.sb-shot').nth(2).click();
  await page.fill('#f-duration','5');
  await page.locator('#versions summary').click();
  const take=page.locator('.sb-version').filter({hasText:'Take B'});
  const missing=page.locator('.sb-version').filter({hasText:'No media'});
  assert.equal(await missing.getByRole('button').isDisabled(),true);
  await take.locator('img').evaluate(img=>img.decode());
  await assertComparisonFit(take.locator('img'));
  await take.getByRole('button').click();
  assert.equal(await page.inputValue('#f-duration'),'5');
  await page.locator('#version-summary').getByText(/已采用 Take B/).waitFor();
  assert.equal((await get()).version,0);
  await page.locator('.sb-version').filter({hasText:'原始素材'}).getByRole('button').click();
  assert.match(await page.locator('#version-summary').innerText(),/使用原稿/);
  await take.getByRole('button').click();
  await page.click('#pick-ref');await page.fill('#ref-search','lilac');
  await page.locator('#ref-grid button').click();await page.locator('#ref-dialog').waitFor({state:'hidden'});
  const response=page.waitForResponse(r=>r.url()===url && r.request().method()==='PUT');
  await page.click('#save');assert.equal((await response).status(),200);
  const saved=await get();assert.equal(saved.draft.shots[2].duration,5);
  assert.equal(saved.draft.shots.reduce((n,s)=>n+s.duration,0),41);
  assert.deepEqual(saved.draft.shots[2].adoptedCandidate,candidate);assert.equal(saved.draft.shots[2].source,'assets/original.png');
  assert.deepEqual(saved.draft.shots[2].referenceIds,['legacy-reference','制作/assets/lilac.png']);
  await page.reload();await page.locator('.sb-shot').nth(2).click();await page.locator('#versions summary').click();
  assert.match(await page.locator('#version-summary').innerText(),/已采用 Take B/);
  const capture=process.env.RELAY_REVIEW_CAPTURE;
  if(capture){await mkdir(capture,{recursive:true});await page.screenshot({path:join(capture,'candidate-desktop.png')});}
  await page.setViewportSize({width:390,height:844});await page.locator('.sb-shot').nth(2).click();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if(!await page.locator('#versions').evaluate(node=>node.open))await page.locator('#versions summary').click();
  await assertComparisonFit(take.locator('img'));
  const peek=await page.locator('#version-grid').evaluate(grid=>{const next=grid.children[2].getBoundingClientRect(),r=grid.getBoundingClientRect();return next.left<r.right&&next.right>r.right;});
  assert.ok(peek,'mobile shows the edge of the next comparison card');
  if(capture)await page.screenshot({path:join(capture,'candidate-phone.png')});
  for(const [name,bytes] of Object.entries(files))assert.deepEqual(await readFile(join(dir,name)),Buffer.from(bytes));
  assert.deepEqual(errors,[]);
});

test('v1 migration preserves exact older user draft and refuses differing or symlink backups',async t=>{
  const {get,put,dir}=await fixture(t),src=await get();
  const doc={projectId:project,shots:src.storyboard.shots,warnings:['我的草稿']};
  doc.shots[0].narration='保留这一版的手写旁白';
  assert.equal((await put({baseRevision:0,sources:src.sources,doc})).status,200);
  const path=join(dir,'workbench-draft.json'), backup=path+'.v1-backup',old=await readFile(path);
  // Keep a non-canonical text representation. Migration must preserve exact older bytes.
  const bytes=Buffer.concat([old,Buffer.from('\n\n')]);await writeFile(path,bytes);
  doc.shots[2].adoptedCandidate=candidate;
  const save=()=>put({baseRevision:1,doc});
  await writeFile(backup,'别的备份');assert.equal((await save()).status,409);
  assert.deepEqual(await readFile(path),bytes);assert.equal(await readFile(backup,'utf8'),'别的备份');
  await rm(backup);await symlink(path,backup);assert.equal((await save()).status,409);
  await rm(backup);assert.equal((await save()).status,200);assert.deepEqual(await readFile(backup),bytes);
  delete doc.shots[2].adoptedCandidate;assert.equal((await put({baseRevision:2,doc})).status,200);
  assert.equal(JSON.parse(await readFile(path)).format,2,'do not oscillate formats or overwrite backup on subsequent edits');
  await writeFile(path,await readFile(backup));const restored=await get();
  assert.equal(restored.version,1);assert.equal(restored.draft.shots[0].narration,'保留这一版的手写旁白');assert.equal(restored.draft.shots[2].adoptedCandidate,undefined);
});
integrationTest('official sync-video-ids snapshot + actual receipt digests expose both attempts to an existing v1 draft',async t=>{
  const {createHash}=await import('node:crypto'),{syncVideoIds}=await import('../tools/production.mjs');
  const {execFileSync}=await import('node:child_process');
  const {get,put,dir,origin,url}=await fixture(t), old='ep01-video-s3-a01', next='ep01-video-s3-a02';
  const plan={episode:'ep01',steps:[{tool:'draw',shot:'start',role:'scene',args:{prompt:'湿润的晨光'}}],
    videos:[{shot:'s3',start_frame:'start',attempt:2}]};
  await writeFile(join(dir,'production.json'),JSON.stringify(plan));
  const projectDoc={shots:shots.map(s=>s.id==='s3'?{...s,source:'assets/'+old+'.mp4',flow:{request_id:old}}:s)};
  await writeFile(join(dir,'project.json'),JSON.stringify(projectDoc));
  await mkdir(join(dir,'jobs'));
  const makeReceipt=async(id,color)=>{
    const path=join(dir,'assets',id+'.mp4');
    execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','color=c='+color+':s=54x96:r=10','-t','0.5','-an','-c:v','libx264','-pix_fmt','yuv420p',path]);
    const sha256=createHash('sha256').update(await readFile(path)).digest('hex');
    await writeFile(join(dir,'jobs',id+'.json'),JSON.stringify({args:{request_id:id},sha256,clip_id:id}));};
  await makeReceipt(old,'red');
  await syncVideoIds(plan,dir,async(name,args)=>{assert.equal(name,'job_status');assert.equal(args.request_id,old);return{job_id:old,kind:'flow_video',status:'complete'};});
  await makeReceipt(next,'blue');const before=await get();
  assert.deepEqual(before.storyboard.shots[2].candidateIds,[],'historical immutable field stays empty');
  assert.deepEqual(before.storyboard.candidates.map(c=>c.id).sort(),[old,next]);
  const doc={projectId:project,shots:before.storyboard.shots,warnings:[]};doc.shots[2].narration='已有 v1 旁白';
  assert.equal((await put({baseRevision:0,sources:before.sources,doc})).status,200);
  const browser=await chromium.launch(process.env.STUDIO_CHROMIUM?{executablePath:process.env.STUDIO_CHROMIUM}:{});t.after(()=>browser.close());
  const p=await browser.newPage({viewport:{width:1200,height:670}});p.setDefaultTimeout(5000);
  await p.goto(origin+'/storyboard.html?project='+encoded);
  await p.locator('.sb-shot').nth(2).click();await p.click('#version-summary');
  const older=p.locator('.sb-version').filter({hasText:old}),newer=p.locator('.sb-version').filter({hasText:next});
  await older.locator('img').waitFor();await newer.locator('img').waitFor();
  assert.equal(await p.locator('.sb-version video').count(),0,'候选列表默认只展示缩略图，不提前挂载多个播放器');
  await older.locator('.sb-version__play').click();
  await older.locator('video').waitFor();
  await p.waitForFunction(()=>document.querySelector('.sb-version video')?.readyState>=1);
  assert.equal(await p.locator('.sb-version video').count(),1);
  await assertComparisonFit(older.locator('video'));
  await newer.locator('.sb-version__play').click();
  await newer.locator('video').waitFor();
  await p.waitForFunction(()=>document.querySelector('.sb-version video')?.readyState>=1);
  assert.equal(await older.locator('video').count(),0,'切换播放另一候选时旧候选回到缩略图');
  assert.equal(await newer.locator('video').count(),1);
  await assertComparisonFit(newer.locator('video'));
  await older.getByRole('button',{name:/采用|正在使用|恢复/}).click();
  const ok=p.waitForResponse(r=>r.url()===url && r.request().method()==='PUT');await p.click('#save');assert.equal((await ok).status(),200);
  const selected=await get();assert.equal(selected.draft.shots[2].adoptedCandidate.id,old);assert.equal(selected.draft.shots[2].narration,'已有 v1 旁白');
  await writeFile(join(dir,'assets',old+'.mp4'),'changed');assert.deepEqual((await get()).storyboard.candidates.map(c=>c.id),[next]);
  assert.equal((await put({baseRevision:2,doc:selected.draft})).status,400,'hash drift invalidates adoption on next save');
});

test('adopted file bytes are pinned on disk; swapping the media cannot silently refresh the saved digest',async t=>{
  const {createHash}=await import('node:crypto'),{get,put,dir}=await fixture(t),before=await get();
  const doc={projectId:project,shots:before.storyboard.shots,warnings:[]};
  doc.shots[2].adoptedCandidate=candidate;
  assert.equal((await put({baseRevision:0,sources:before.sources,doc})).status,200);
  const path=join(dir,candidate.source), hash=createHash('sha256').update(await readFile(path)).digest('hex');
  assert.equal((await get()).candidateHashes[candidate.source],hash);
  await writeFile(path,image([218,145,22]));doc.shots[0].narration='无关修改不能刷新指纹';
  assert.equal((await put({baseRevision:1,doc})).status,409);
  assert.equal((await get()).candidateHashes[candidate.source],hash);
  delete doc.shots[2].adoptedCandidate;assert.equal((await put({baseRevision:1,doc})).status,200);
  assert.equal((await get()).candidateHashes,undefined);
  doc.shots[2].adoptedCandidate=candidate;assert.equal((await put({baseRevision:2,doc})).status,200);
  assert.notEqual((await get()).candidateHashes[candidate.source],hash);
});
