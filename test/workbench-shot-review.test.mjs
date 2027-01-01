import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,symlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {PNG} from 'pngjs';
import {createWorkbench} from '../tools/workbench.mjs';

const project='第01期-候选审片', encoded=encodeURIComponent(project);
const shots=Array.from({length:10},(_,i)=>({id:'s'+(i+1),start:i*4,end:(i+1)*4,source:'assets/original.png'}));
const candidate={id:'Take B',source:'assets/lilac.png'};
function image(rgb) {
  const p=new PNG({width:96,height:54});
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
  ]}),'assets/original.png':image([21,102,84]),'assets/lilac.png':image([148,92,175])};
  for(const [name,bytes] of Object.entries(files))await writeFile(join(dir,name),bytes);
  await symlink(join(dir,'assets/original.png'),join(dir,'assets/link.png'));
  const prev=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_WRITE='1';
  let server;try {server=createWorkbench({projectsRoot:root,port:0,dbPath:join(root,'nonexistent.sqlite')});}
  finally {if(prev===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=prev;}
  await server.start();t.after(()=>server.close());const origin='http://127.0.0.1:'+server.server.address().port;
  const url=origin+'/api/projects/'+encoded+'/storyboard-draft', get=async()=>await(await fetch(url)).json();
  const put=(payload)=>fetch(url,{method:'PUT',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(payload)});
  return {origin,dir,get,put,files,url};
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
test('editor adopts real candidate with an unsaved duration, restores original, picks project reference and persists safely',async t=>{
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
  if(capture)await page.screenshot({path:join(capture,'candidate-phone.png')});
  for(const [name,bytes] of Object.entries(files))assert.deepEqual(await readFile(join(dir,name)),Buffer.from(bytes));
  assert.deepEqual(errors,[]);
});

test('production candidate may join the real project Flow source only on exact shot and request ID',async()=>{
  const {buildStoryboard}=await import('../tools/workbench-storyboard.mjs');
  const input={projectId:'ep',draft:{shots},project:{shots:shots.map(s=>({...s,flow:{request_id:'production-take'}}))},
    production:{videos:[{id:'production-take',shot:'s3'}]}};
  const candidate={shotId:'s3',id:'production-take',source:shots[2].source};
  assert.deepEqual(buildStoryboard(input).candidates,[candidate]);
  input.production.videos[0].source='assets/ambiguous.png';
  assert.equal(buildStoryboard(input).candidates,undefined,'disagreeing explicit paths disable adoption');
  delete input.production.videos[0].source;
  input.project.shots[2].flow.request_id='unrelated';
  assert.equal(buildStoryboard(input).candidates,undefined,'same request ID on other shots never supplies a file');
});
