import {mockMcp} from './mcp-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {createWorkbench as realWorkbench} from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
test('saved-shot Flow generation confirms once and adopts only verified local receipt, across UI reload',async t=>{
  const temp=await realpath(await mkdtemp(join(tmpdir(),'relay-generation-')));t.after(()=>rm(temp,{recursive:true,force:true}));
  const root=join(temp,'projects'),studio=join(temp,'studio'),project='第11期-本地生成',dir=join(root,project,'制作');
  await mkdir(join(dir,'assets'),{recursive:true});await mkdir(join(studio,'outputs'),{recursive:true});
  const shot={id:'s1',source:'assets/frame.jpg',start:0,end:4,flow:{prompt:'自然光下江南院落',model:' Veo 3.1 - Lite ',aspect_ratio:'9:16',duration_seconds:4,start_frame:'assets/frame.jpg'}};
  const jpg=await readFile(new URL('../../../examples/demo/jiangnan-portrait.jpg',import.meta.url));await writeFile(join(dir,'assets/frame.jpg'),jpg);
  const original=Buffer.from(JSON.stringify({shots:[shot,{...shot,id:'s2',start:4,end:8}]}));await writeFile(join(dir,'project.json'),original);await writeFile(join(dir,'draft.json'),original);
  const rows=new Map();let submits=0,attached=true;
  const queue={config:{flow_video:{calibrated:true,ui:'google-flow',projectUrl:'https://flow.google.com/project/local-fixture'}},studio:{root:studio},rows,db:{get:id=>rows.get(id)},submit(kind,args){submits++;rows.set(args.request_id,{id:args.request_id,kind,args:JSON.stringify(args),state:'submitted',result:'{}'});}};
  const previous=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_WRITE='1';const workbench=createWorkbench({projectsRoot:root,port:0,mcp:mockMcp(()=>attached?queue:undefined),dbPath:join(temp,'does-not-exist')});if(previous===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=previous;
  await workbench.start();t.after(()=>workbench.close());const origin=`http://127.0.0.1:${workbench.server.address().port}`,base=origin+'/api/projects/'+encodeURIComponent(project),draft=base+'/storyboard-draft',generation=base+'/shots/s1/generation';
  const get=async url=>await(await fetch(url)).json(),post=(body,originHeader=origin)=>fetch(generation,{method:'POST',headers:{origin:originHeader,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const before=await get(draft);assert.equal((await get(generation)).preview,null);
  assert.equal((await fetch(draft,{method:'PUT',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({baseRevision:0,sources:before.sources,doc:{projectId:project,shots:before.storyboard.shots,warnings:[]}})})).status,200);
  const preview=(await get(generation)).preview;assert.ok(preview);assert.equal(preview.model,'Veo 3.1 - Lite');assert.equal(preview.frames.start_frame.sha256,hash(jpg));
  assert.equal((await post({action:'submit',confirmed:false,digest:preview.digest})).status,400);assert.equal((await post({action:'submit',confirmed:true,digest:'a'.repeat(64)})).status,409);assert.equal(submits,0);
  attached=false;assert.equal((await post({action:'submit',confirmed:true,digest:preview.digest})).status,503);attached=true;
  const browser=await chromium.launch(process.env.STUDIO_CHROMIUM?{executablePath:process.env.STUDIO_CHROMIUM}:{});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1200,height:820}});page.setDefaultTimeout(6000);
  await page.goto(origin+'/storyboard.html?project='+encodeURIComponent(project));await page.locator('.sb-shot').first().click();await page.locator('#shot-generation summary').click();
  await page.getByRole('button',{name:'核对生成',exact:true}).click();await page.getByText('仅提交 1 条视频任务',{exact:false}).waitFor();
  assert.ok(await page.getByRole('button',{name:'确认生成一次'}).isDisabled());
  if(process.env.RELAY_GENERATION_CAPTURE){await mkdir(process.env.RELAY_GENERATION_CAPTURE,{recursive:true});await page.locator('.generation-proposal').scrollIntoViewIfNeeded();await page.screenshot({path:join(process.env.RELAY_GENERATION_CAPTURE,'confirm-desktop.png')});await page.setViewportSize({width:390,height:844});if(await page.locator('#timeline').isVisible())await page.locator('.timeline-close').click();if(await page.locator('.sb-shot').first().isVisible())await page.locator('.sb-shot').first().click();await page.locator('.generation-proposal').scrollIntoViewIfNeeded();await page.screenshot({path:join(process.env.RELAY_GENERATION_CAPTURE,'confirm-mobile.png')});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.setViewportSize({width:1200,height:820});}
  await page.getByLabel('核对以上内容，同意提交一次生成').check();await page.getByRole('button',{name:'确认生成一次'}).click();
  await page.locator('.generation-record details summary').first().click();
  await page.getByText(preview.requestId,{exact:true}).waitFor();assert.equal(submits,1);
  if(process.env.RELAY_GENERATION_CAPTURE){await mkdir(process.env.RELAY_GENERATION_CAPTURE,{recursive:true});await page.screenshot({path:join(process.env.RELAY_GENERATION_CAPTURE,'submitted.png')});}
  assert.equal((await post({action:'submit',confirmed:true,digest:preview.digest})).status,200);assert.equal(submits,1);assert.equal((await get(generation)).preview,null);
  const wrongShot=await fetch(base+'/shots/s2/generation',{method:'POST',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({action:'collect',requestId:preview.requestId,confirmed:true})});assert.equal(wrongShot.status,409);
  attached=false;assert.equal((await get(generation)).records[0].requestId,preview.requestId);attached=true;
  const edit=await get(draft);edit.draft.shots[1].narration='其他镜头修改后保存';assert.equal((await fetch(draft,{method:'PUT',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({baseRevision:1,doc:edit.draft})})).status,200);
  const row=rows.get(preview.requestId),path=join(studio,'outputs',preview.requestId+'.mp4');row.state='complete';row.result=JSON.stringify({path,sha256:'0'.repeat(64),bytes:1,clip_id:'clip',browserResult:{clip_id:'clip'}});
  await writeFile(path,'invalid');assert.equal((await post({action:'collect',requestId:preview.requestId,confirmed:true})).status,409);assert.equal((await get(draft)).storyboard.candidates?.length??0,0);
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y','-loop','1','-i',join(dir,'assets/frame.jpg'),'-t','0.5','-vf','scale=180:-2','-pix_fmt','yuv420p','-an',path]);const bytes=await readFile(path);row.result=JSON.stringify({path,sha256:hash(bytes),bytes:bytes.length,clip_id:'clip',browserResult:{clip_id:'clip'}});
  // Another shot's save does not strand the original request. Even edits to this
  // shot are allowed to collect the immutable result as a visibly old candidate.
  assert.equal((await get(generation)).records[0].collect,true);
  const changed=await get(draft);changed.draft.shots[0].prompt='当前新输入，不被旧生成结果覆盖';assert.equal((await fetch(draft,{method:'PUT',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify({baseRevision:2,doc:changed.draft})})).status,200);
  await page.reload();await page.locator('.sb-shot').first().click();await page.locator('#shot-generation summary').click();await page.getByText('历史候选 · 原版本 1，不代表当前输入').waitFor();await page.getByRole('button',{name:'收录为候选',exact:true}).click();await page.getByText('已收录候选',{exact:true}).waitFor();
  const after=await get(draft),take=after.storyboard.candidates.find(c=>c.id===preview.requestId);assert.equal(take.sha256,hash(bytes));assert.equal(take.shotId,'s1');assert.equal(take.generationRevision,1);assert.equal(after.draft.shots[0].adoptedCandidate,undefined);
  assert.deepEqual(await readFile(join(dir,'project.json')),original);assert.deepEqual(await readFile(join(dir,'assets/frame.jpg')),jpg);
  await page.locator('#versions summary').click();await page.locator('.sb-version').filter({hasText:preview.requestId}).getByRole('button',{name:'采用此版本'}).click();await page.getByRole('button',{name:'保存草稿'}).click();
  await page.waitForFunction(()=>document.querySelector('#dirty')?.textContent.includes('已落盘版本 4'));const saved=await get(draft);assert.equal(saved.draft.shots[0].adoptedCandidate.id,preview.requestId);assert.equal(saved.version,4);assert.equal(saved.draft.shots[0].prompt,'当前新输入，不被旧生成结果覆盖');assert.equal(saved.draft.shots[1].narration,'其他镜头修改后保存');assert.equal(submits,1);
  if(process.env.RELAY_GENERATION_CAPTURE)await page.screenshot({path:join(process.env.RELAY_GENERATION_CAPTURE,'candidate-adopted.png')});
});
