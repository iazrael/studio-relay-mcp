import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

test('手机进度以真实镜头按钮导航；落盘版本与未保存内容不混报',async t=>{
  const module=await readFile(new URL('./fixtures/legacy-web/storyboard-readiness.mjs',import.meta.url));
  const css=await readFile(new URL('./fixtures/legacy-web/storyboard-readiness.css',import.meta.url));
  const data={revision:2,shots:[{shotId:'s1',state:'prepare',issues:[{label:'待准备'}]},{shotId:'s2',state:'reconcile',issues:[{label:'原任务未知'}]},{shotId:'s3',state:'adopted'}],counts:{prepare:1,reconcile:1,adopted:1},proof:{state:'historical',revision:1},delivery:{state:'none'},render:{state:'ready'}};
  let requests=0;
  const server=createServer((req,res)=>{
    if(req.url==='/m.mjs'){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(module);}
    if(req.url==='/css'){res.writeHead(200,{'Content-Type':'text/css'});return res.end(css);}
    if(req.url.startsWith('/api/projects/')){requests++;res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(data));}
    res.writeHead(200,{'Content-Type':'text/html'});return res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/css"><button id="compact" hidden></button><section id="production-readiness" hidden></section><script type="module">import {createStoryboardReadiness} from '/m.mjs';window.hits=[];window.opens=0;window.controller=createStoryboardReadiness({root:document.querySelector('section'),projectId:'project',compactButton:document.querySelector('#compact'),onOpen:()=>window.opens++,onSelectShot:id=>hits.push(id)});await controller.refresh({revision:2});</script>`);
  });
  let browser;
  t.after(async()=>{try{await browser?.close();}finally{await new Promise(done=>server.close(done));}});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  browser=await chromium.launch();const page=await browser.newPage({viewport:{width:320,height:720}});page.setDefaultTimeout(4000);
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.getByRole('button',{name:'待核对 1',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.hits),['s2']);
  await page.getByRole('button',{name:'任务 1',exact:true}).click();
  await page.getByRole('button',{name:/镜头 2/}).click();
  assert.deepEqual(await page.evaluate(()=>window.hits),['s2','s2']);
  assert.ok(await page.getByText('校样 · 历史记录').isVisible());
  assert.ok(await page.getByText('可预检',{exact:true}).isVisible());
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  await page.evaluate(()=>controller.refresh({revision:2,dirty:true}));
  assert.ok(await page.getByText('先保存更新进度').isVisible());
  assert.ok(await page.getByRole('button',{name:'任务 1',exact:true}).isDisabled());
  assert.equal(requests,1);
  await page.getByRole('button',{name:'进度待核对',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.opens),1);
  assert.deepEqual(await page.evaluate(()=>window.hits),['s2','s2']);
  await page.evaluate(()=>controller.refresh({revision:2}));
  await page.getByRole('button',{name:'刷新制作进度'}).click();
  await page.getByText('校样 · 历史记录').waitFor();
  assert.equal(requests,2);
});

test('旧 production 明确关联但无原始SHA的真实图片候选可审；仅采信当前审片媒体身份',async t=>{
  const {mkdtemp,mkdir,writeFile,rm,realpath}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {PNG}=await import('pngjs');
  const {readProjectReviews}=await import('../backend/workbench-reviews.mjs');
  const {readProjectReadiness}=await import('../backend/workbench-readiness.mjs');
  const rootReal=await realpath(await mkdtemp(join(tmpdir(),'readiness-old-candidate-')));
  t.after(()=>rm(rootReal,{recursive:true,force:true}));
  const projectId='第01期-旧候选',dir=join(rootReal,projectId,'制作');
  await mkdir(join(dir,'assets'),{recursive:true});
  const art=new PNG({width:16,height:16});art.data.fill(255);
  const bytes=PNG.sync.write(art);
  await writeFile(join(dir,'assets','old.png'),bytes);
  await writeFile(join(dir,'assets','candidate.png'),bytes);
  const shot={id:'old',source:'assets/old.png',duration:4,start:0,end:4,referenceIds:[],narration:'',prompt:'',locked:false,captionTexts:[],candidateIds:['V01']};
  const candidate={id:'V01',shotId:'old',source:'assets/candidate.png'};
  const snapshot={version:1,draft:{projectId,shots:[shot]},storyboard:{candidates:[candidate]}};
  let review=await readProjectReviews({rootReal,projectId,snapshot});
  const proof=review.shots[0].media.find(m=>m.candidateId==='V01');
  assert.ok(proof?.sha256,'原有明确关联候选通过本机媒体探测');
  const read=()=>readProjectReadiness({rootReal,projectId,snapshot,readReviews:()=>review});
  // Original and candidate have the same bytes but different explicit identities.
  let result=await read();assert.equal(result.shots[0].state,'review');
  // Explicit pinned generation identities cannot be repaired by review metadata.
  candidate.sha256='0'.repeat(64);
  result=await read();assert.equal(result.shots[0].state,'adopted');
  delete candidate.sha256;
  // A previous draft's successful probe is not current evidence.
  review.version=0;result=await read();assert.equal(result.shots[0].state,'adopted');
  review.version=1;
  shot.adoptedCandidate={id:'V01',source:candidate.source};
  snapshot.candidateHashes={[candidate.source]:proof.sha256};
  review=await readProjectReviews({rootReal,projectId,snapshot});
  result=await read();assert.equal(result.shots[0].state,'adopted');
  await writeFile(join(dir,'assets','candidate.png'),'new non-image bytes');
  result=await read();assert.equal(result.shots[0].state,'unknown');
});
