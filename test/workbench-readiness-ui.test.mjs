import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

test('手机进度以真实镜头按钮导航；落盘版本与未保存内容不混报',async t=>{
  const module=await readFile(new URL('../web/storyboard-readiness.mjs',import.meta.url));
  const css=await readFile(new URL('../web/storyboard-readiness.css',import.meta.url));
  const data={revision:2,shots:[{shotId:'s1',state:'prepare',issues:[{label:'待准备'}]},{shotId:'s2',state:'reconcile',issues:[{label:'原任务未知'}]},{shotId:'s3',state:'adopted'}],counts:{prepare:1,reconcile:1,adopted:1},proof:{state:'historical',revision:1},delivery:{state:'none'},render:{state:'ready'}};
  let requests=0;
  const server=createServer((req,res)=>{
    if(req.url==='/m.mjs'){res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(module);}
    if(req.url==='/css'){res.writeHead(200,{'Content-Type':'text/css'});return res.end(css);}
    if(req.url.startsWith('/api/projects/')){requests++;res.writeHead(200,{'Content-Type':'application/json'});return res.end(JSON.stringify(data));}
    res.writeHead(200,{'Content-Type':'text/html'});return res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/css"><section id="production-readiness" hidden></section><script type="module">import {createStoryboardReadiness} from '/m.mjs';window.hits=[];window.controller=createStoryboardReadiness({root:document.querySelector('section'),projectId:'project',onSelectShot:id=>hits.push(id)});await controller.refresh({revision:2});</script>`);
  });
  let browser;
  t.after(async()=>{try{await browser?.close();}finally{await new Promise(done=>server.close(done));}});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  browser=await chromium.launch();const page=await browser.newPage({viewport:{width:320,height:720}});page.setDefaultTimeout(4000);
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.getByRole('button',{name:'任务 1',exact:true}).click();
  await page.getByRole('button',{name:/镜头 2/}).click();
  assert.deepEqual(await page.evaluate(()=>window.hits),['s2']);
  assert.ok(await page.getByText('校样 · 历史记录').isVisible());
  assert.ok(await page.getByText('可预检',{exact:true}).isVisible());
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  await page.evaluate(()=>controller.refresh({revision:2,dirty:true}));
  assert.ok(await page.getByText('先保存更新进度').isVisible());
  assert.ok(await page.getByRole('button',{name:'任务 1',exact:true}).isDisabled());
  assert.equal(requests,1);
  await page.evaluate(()=>controller.refresh({revision:2}));
  await page.getByRole('button',{name:'刷新制作进度'}).click();
  await page.getByText('校样 · 历史记录').waitFor();
  assert.equal(requests,2);
});
