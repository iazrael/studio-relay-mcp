import {testFor} from './suite-profile.mjs';
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {startRecoveryFixture} from './task-recovery-fixture.mjs';
const test=testFor('unit'),browserTest=testFor('workbench'),mediaTest=testFor('media');

test('real HTTP: retry follows explicit lineage, rejects stale/foreign and keeps history',async t=>{
  const f=await startRecoveryFixture();t.after(f.close);
  const api=(id,ws='demo')=>f.base+'/api/tasks/'+id+'?workspace='+ws;
  const list=async(ws)=>await(await fetch(f.base+'/api/tasks?workspace='+ws)).json();
  const act=(id,action,ws='demo')=>f.post('/api/tasks/'+id+'/actions?workspace='+ws,{action,confirmed:true});
  assert.equal((await fetch(api('scene-01-replacement'))).status,200);
  assert.equal((await fetch(api('scene-01-replacement','other'))).status,404);
  const pending=await(await fetch(f.base+'/api/tasks?workspace=demo&class=todo&limit=2')).json();
  assert.equal(pending.total,7);assert.equal(pending.tasks.length,2);assert.ok(pending.truncated);
  const nextPage=await(await fetch(f.base+'/api/tasks?workspace=demo&class=todo&limit=2&offset=2')).json();assert.ok(nextPage.tasks.every(x=>!pending.tasks.some(y=>y.id===x.id)));
  const current=await list('demo');assert.ok(current.tasks.some(x=>x.id==='scene-01-replacement'));assert.ok(!current.tasks.some(x=>x.id==='other-workspace-job'));
  assert.equal(current.classCounts.history,1);
  const paused=await(await fetch(api('voice-paused'))).json();assert.deepEqual(paused.task.actions,[]);assert.ok(paused.task.unavailable);
  assert.equal((await act('voice-paused','resubmit')).status,409);
  assert.equal((await act('scene-06-unknown','resubmit')).status,409);
  const blocked=await(await fetch(api('scene-03-held'))).json();assert.deepEqual(blocked.task.blockingRequestIds,['scene-02-earlier']);assert.equal(blocked.task.externalBlockers,true);
  assert.ok(!JSON.stringify(blocked).includes('other-workspace-job'));
  const [a,b]=await Promise.all([act('scene-07-not-sent','resubmit'),act('scene-07-not-sent','resubmit')]);assert.deepEqual([a.status,b.status].sort(),[200,409]);
  const {replacementId}=await(a.ok?a:b).json();
  const after=await list('demo');assert.equal(after.classCounts.history,2);assert.equal(after.classCounts.resubmit,1);
  assert.ok(after.tasks.some(x=>x.id===replacementId));assert.equal((await act(replacementId,'collect_retry','other')).status,404);
  assert.equal(f.calls.filter(x=>x[1]==='resubmit').length,1);
  // A held retry is visible as a blocker through its verified root lineage.
  const child=f.rows.get('scene-01-replacement');child.state='held';
  const dependent=f.rows.get('scene-03-held');
  dependent.blockingRequestIds=['scene-01-replacement','other-workspace-job'];
  dependent.error='请先恢复同一会话中更早的任务：scene-01-replacement。';
  const visible=await(await fetch(api('scene-03-held'))).json();
  assert.deepEqual(visible.task.blockingRequestIds,['scene-01-replacement']);
  assert.match(visible.task.error,/scene-01-replacement/);
  // A conflicting journal in the other workspace makes this retry invisible,
  // including backlinks and error text on its original task.
  await writeFile(join(f.workspaces,'other',f.project,'制作','jobs','studio','scene-01-replacement.json'),JSON.stringify({request_id:'scene-01-replacement',shot:'s1',digest:'b'.repeat(64)}));
  const hidden=await(await fetch(api('scene-03-held'))).json();
  assert.deepEqual(hidden.task.blockingRequestIds,[]);assert.ok(hidden.task.externalBlockers);
  assert.ok(!hidden.task.error.includes('scene-01-replacement'));
  const historical=await(await fetch(api('scene-01-old'))).json();
  assert.equal(historical.task.replacementId,undefined);
  assert.equal((await fetch(api('scene-01-replacement'))).status,404);
  const rows=await list('demo');assert.equal(rows.tasks.find(x=>x.id==='scene-01-old').replacementId,undefined);
});

mediaTest('real HTTP: completed retry explicitly collects decoded hash-matched media and portable lineage',async t=>{
  const f=await startRecoveryFixture();t.after(f.close);
  const api=id=>f.base+'/api/tasks/'+id+'?workspace=demo';
  const act=(id,action)=>f.post('/api/tasks/'+id+'/actions?workspace=demo',{action,confirmed:true});
  const sent=await act('scene-07-not-sent','resubmit');assert.equal(sent.status,200);
  const {replacementId}=await sent.json();
  for(let i=0;i<40&&f.rows.get(replacementId).state!=='complete';i++)await new Promise(r=>setTimeout(r,50));
  assert.equal(f.rows.get(replacementId).state,'complete');
  const before=await(await fetch(api(replacementId))).json();assert.ok(before.task.actions.includes('collect_retry'));
  assert.equal((await act(replacementId,'collect_retry')).status,200);
  const saved=await readFile(join(f.workspaces,'demo',f.project,'制作','assets',replacementId+'.png'));
  assert.deepEqual(saved,f.output);
  const receipt=JSON.parse(await readFile(join(f.workspaces,'demo',f.project,'制作','jobs','studio-retries',replacementId+'.json'),'utf8'));
  assert.equal(receipt.retryRootId,'scene-07-not-sent');assert.equal(receipt.previousRequestId,'scene-07-not-sent');
  assert.equal(receipt.asset,'assets/'+replacementId+'.png');
  const result=await(await fetch(api(replacementId))).json();assert.ok(result.task.media.some(x=>x.role==='result'));assert.ok(!result.task.actions.includes('collect_retry'));
  assert.equal(f.calls.filter(x=>x[1]==='resubmit').length,1);
});
browserTest('phone: visible recovery choice above references, cancellation, replacement and collect, blocker navigation',async t=>{
  const f=await startRecoveryFixture();t.after(f.close);
  const {chromium}=await import('playwright');
  const browser=await chromium.launch(process.env.TEST_CHROMIUM?{executablePath:process.env.TEST_CHROMIUM}:{});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:393,height:852},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(10000);
  await page.goto(f.url);
  await page.locator('.task-row[data-id="scene-07-not-sent"]').waitFor();
  assert.equal(await page.locator('.task-row[data-id="scene-01-old"]').count(),0);
  assert.equal(await page.locator('.task-row[data-id="scene-01-replacement"]').count(),0);
  assert.equal(await page.locator('#state-filter [data-class=todo]').getAttribute('aria-pressed'),'true');
  await page.getByRole('button',{name:'查看全部任务',exact:true}).click();
  await page.locator('.task-row[data-id="scene-01-old"]').waitFor();
  await page.getByRole('button',{name:'查看待处理任务',exact:true}).click();
  assert.equal(await page.locator('.task-row[data-id="scene-01-old"]').count(),0);
  await page.locator('.task-row[data-id="scene-07-not-sent"]').scrollIntoViewIfNeeded();
  const listScrollBefore=await page.locator('#stage').evaluate(n=>n.scrollTop);
  await page.locator('.task-row[data-id="scene-07-not-sent"]').click();
  const retry=page.locator('[data-action=resubmit]');await retry.waitFor();
  const tech=page.locator('.job-diagnostics'),reason=page.locator('.task-error-details');
  assert.equal(await tech.count(),1);
  assert.equal(await reason.count(),1);
  await reason.locator('summary').click();
  assert.equal(await reason.evaluate(n=>n.open),true);
  assert.equal(await tech.evaluate(n=>n.open),false);
  await reason.locator('summary').click();

  assert.ok((await retry.boundingBox()).y<(await page.locator('.detail__media').boundingBox()).y);
  assert.ok(await retry.isVisible());
  if(process.env.WORKBENCH_SHOTS){await mkdir(process.env.WORKBENCH_SHOTS,{recursive:true});await page.screenshot({path:join(process.env.WORKBENCH_SHOTS,'task-recovery-phone.png'),animations:'disabled'});}
  await retry.click();await page.locator('#action-dialog-cancel').click();assert.equal(f.calls.length,0);
  await retry.click();await page.locator('#action-dialog-confirm').click();
  await page.locator('.action-status--ok').waitFor();
  await page.getByRole('link',{name:'查看新任务',exact:true}).first().click();
  await page.locator('[data-action=collect_retry]').waitFor({timeout:15000});
  await page.locator('[data-action=collect_retry]').click();
  await page.locator('#action-dialog-confirm').click();
  await page.locator('.media-item__role--result').waitFor();
  assert.equal(f.calls.filter(x=>x[1]==='resubmit').length,1);
  assert.equal(page.url(),f.url,'internal replacement navigation does not replace queue context');
  await page.locator('.detail__close').click();
  await page.waitForFunction(()=>document.body.dataset.detail==='closed');
  assert.equal(await page.locator('#state-filter [data-class=todo]').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#task-search').inputValue(),'');
  assert.equal(await page.locator('.task-row').count(),6);
  const scrollAfter=await page.locator('#stage').evaluate(n=>({top:n.scrollTop,max:n.scrollHeight-n.clientHeight}));
  assert.ok(Math.abs(scrollAfter.top-Math.min(listScrollBefore,scrollAfter.max))<2,'keeps previous list scroll, clamped only when a row disappears');
  // A blocker outside the user's current search can be inspected without
  // replacing that search. Closing comes back to the exact same filtered list.
  await page.locator('#task-filter-toggle').click();
  await page.locator('#task-search').fill('scene-03-held');
  await page.locator('#task-filter-done').click();
  await page.waitForFunction(()=>document.querySelectorAll('.task-row').length===1);
  await page.locator('.task-row[data-id="scene-03-held"]').click();
  await page.getByRole('link',{name:'处理阻塞任务：scene-02-earlier'}).click();
  await page.locator('[data-action=resume]').waitFor();
  assert.equal(page.url(),f.url);
  await page.locator('.detail__close').click();await page.waitForFunction(()=>document.body.dataset.detail==='closed');
  assert.equal(await page.locator('#task-search').inputValue(),'scene-03-held');
  assert.equal(await page.locator('#state-filter [data-class=todo]').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('.task-row').count(),1);
  assert.equal(await page.locator('.task-row[data-id="scene-03-held"]').evaluate(n=>document.activeElement===n),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1),false);
  // Bookmarked/copied route still opens a historical task without the new
  // default pending filter hiding it.
  await page.goto(f.url+'&task=scene-01-old');
  await page.getByRole('link',{name:'查看新任务',exact:true}).waitFor();
  assert.equal(await page.locator('#state-filter [data-class=all]').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#task-search').inputValue(),'scene-01-old');
  await page.setViewportSize({width:1280,height:900});
  await page.goto(f.url);
  await page.locator('.task-row[data-id="voice-paused"]').click();
  await page.locator('.task-action-note').filter({hasText:'AI Studio 生成已暂停'}).waitFor();
  assert.equal(await page.locator('#meta-text').textContent(),'MCP 服务运行中');
  assert.ok(!(await page.locator('#service-diagnostics').textContent()).includes('PID undefined'));

});
