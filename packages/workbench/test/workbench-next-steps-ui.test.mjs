// Behavioral gate through the real app and local synthetic fixture. Auth/Google
// are not invoked. Deep links reveal controls, never perform a generation.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {chromium} from 'playwright';
import {startNextStepsFixture} from './independent/next-steps-fixture.mjs';

test('production next actions guide first-use, missing picture recovery, and exact task links',async t=>{
  const oldWrite=process.env.STUDIO_WORKBENCH_WRITE;
  t.after(()=>{if(oldWrite===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=oldWrite;});
  const f=await startNextStepsFixture({spa:true});t.after(()=>f.close());
  const browser=await chromium.launch(process.env.TEST_CHROMIUM?{headless:true,executablePath:process.env.TEST_CHROMIUM}:{headless:true,channel:process.env.WORKBENCH_CHROME_CHANNEL||(!existsSync(chromium.executablePath())?'chrome':undefined)});
  t.after(()=>browser.close());
  const ctx=await browser.newContext({viewport:{width:393,height:852},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const external=[];await ctx.route('**/*',r=>{if(new URL(r.request().url()).origin===f.origin)return r.continue();external.push(r.request().url());return r.abort();});
  const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);
  const project=id=>f.origin+'/?project='+encodeURIComponent(id);
  const draft=id=>f.request('/api/projects/'+encodeURIComponent(id)+'/storyboard-draft');
  const storyboard=(id,shot,hash='')=>f.origin+'/storyboard.html?project='+encodeURIComponent(id)+(shot?'&shot='+encodeURIComponent(shot):'')+hash;
  const evidence=process.env.WORKBENCH_NEXT_EVIDENCE;
  const snap=async name=>{if(evidence){await mkdir(evidence,{recursive:true});await page.screenshot({path:join(evidence,name+'.png'),animations:'disabled'});}};
  const visibleCTA=()=>page.locator('.project-next-card');
  const fit=async selector=>{const box=page.locator(selector);assert.ok(await box.isVisible(),selector);const r=await box.boundingBox();assert.ok(r.width>=44&&r.height>=44&&r.x>=-1&&r.x+r.width<=page.viewportSize().width+1,JSON.stringify(r));};

  await page.goto(project(f.empty));
  await page.locator('#stage').getByRole('link',{name:'写分镜',exact:true}).click();
  await page.locator('#planning-dialog[open]').waitFor();
  await snap('01-empty-direct-plan');
  assert.equal((await draft(f.empty)).version,0,'navigation cannot create a draft');
  await page.locator('#planning-dialog .modal-close').click();

  await page.goto(project(f.partial));
  await visibleCTA().getByRole('link',{name:'补画面',exact:true}).waitFor();
  await fit('.project-next-card__action');await snap('02-partial-next-action');
  const partialBefore=await draft(f.partial);
  const missing=partialBefore.draft.shots[1].id;
  await visibleCTA().getByRole('link',{name:'补画面',exact:true}).click();
  const bind=page.locator('#bind-source-dialog[open]');await bind.waitFor();
  assert.match(await page.locator('#detail-title').textContent(),/镜头 2/);
  await snap('03-exact-binding');
  await bind.locator('.modal-close').click();
  assert.equal((await draft(f.partial)).version,partialBefore.version);

  // Exact task entry goes to generation UI, no generation or writes on arrival.
  await page.goto(storyboard(f.partial,missing,'#generation'));await page.reload();
  await page.locator('#shot-generation[open]').waitFor();
  await page.getByRole('button',{name:'先绑定画面',exact:true}).waitFor();await snap('04-generation-deeplink');
  const nav=await page.locator('.editor-surface > .topbar').boundingBox();assert.ok(nav.y>=-1&&nav.y+nav.height<=page.viewportSize().height,'deep link must not scroll the navigation off-screen');
  await page.getByRole('button',{name:'先绑定画面',exact:true}).click();await bind.waitFor();await bind.locator('.modal-close').click();
  assert.match(await page.locator('#detail-title').textContent(),/镜头 2/);
  await page.goto(storyboard(f.partial,missing,'#first-frame'));await page.reload();
  await page.locator('#bind-source-dialog[open] .first-frame-panel:not([hidden])').waitFor();
  await snap('05-first-frame-deeplink');
  assert.equal(f.submissions.length,0);
  await page.locator('#bind-source-dialog .modal-close').click();
  await page.goto(storyboard(f.partial,partialBefore.draft.shots[0].id,'#review'));
  await page.locator('#shot-review details.sb-review[open]').waitFor();
  assert.match(await page.locator('#detail-title').textContent(),/镜头 1/);
  await page.goto(storyboard(f.partial,'obsolete-shot','#generation'));
  await page.locator('#shot-list button[data-id]').first().waitFor();
  assert.equal(await page.locator('body').getAttribute('data-view'),'list');
  assert.equal(await page.locator('#shot-generation').evaluate(d=>d.open),false);

  // User can get back from a blocked timeline without abandoning saved media.
  await page.goto(project(f.partial));
  await page.locator('#project-edit').click();
  await page.locator('.timeline-note--resolve').getByRole('button',{name:'补画面'}).click();
  await bind.waitFor();await bind.getByRole('button',{name:'second-blue.mp4',exact:true}).click();
  await bind.getByRole('button',{name:'应用画面',exact:true}).click();await bind.waitFor({state:'hidden'});
  assert.equal((await draft(f.partial)).draft.shots[1].source,null,'apply affects the draft session until explicit save');
  await page.getByRole('button',{name:'保存草稿',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#dirty')?.textContent.includes('已落盘'));
  const after=await draft(f.partial);assert.equal(after.draft.shots[1].source,'assets/second-blue.mp4');
  assert.equal(after.draft.shots[0].source,partialBefore.draft.shots[0].source);
  assert.equal(after.draft.shots[2].source,partialBefore.draft.shots[2].source);
  assert.equal(after.version,partialBefore.version+1);
  await page.goto(project(f.partial));
  await visibleCTA().getByRole('link',{name:'进入剪辑'}).waitFor();

  // Fully ready pictures lead to editing and an explicit export entry.
  await page.goto(project(f.complete));
  await visibleCTA().getByRole('link',{name:'进入剪辑'}).click();
  await page.getByRole('button',{name:'导出成片',exact:true}).waitFor();
  await snap('06-ready-to-export');
  assert.equal((await f.request('/api/projects/'+encodeURIComponent(f.complete)+'/renders')).jobs?.length??0,0);
  await page.getByRole('button',{name:'导出成片',exact:true}).click();
  const jobDialog=page.locator('#timeline-render-jobs[open]');
  await jobDialog.waitFor();
  assert.ok(await jobDialog.getByRole('button',{name:'预检',exact:true}).isEnabled());
  await snap('07-export-preflight-entry');

  // Desktop recommendations work with the same routes and no horizontal overflow.
  await page.setViewportSize({width:1440,height:1000});
  await page.goto(project(f.complete));
  await visibleCTA().getByRole('link',{name:'进入剪辑'}).waitFor();
  await snap('08-desktop-next-action');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.goto(f.origin+'/ai.html?project='+encodeURIComponent(f.partial));
  await page.getByRole('link',{name:'继续制作分镜'}).waitFor();await snap('09-ai-unavailable-exit');
  await page.getByRole('link',{name:'继续制作分镜'}).click();
  assert.equal(new URL(page.url()).searchParams.get('project'),f.partial);
  assert.equal(f.submissions.length,0);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
});
