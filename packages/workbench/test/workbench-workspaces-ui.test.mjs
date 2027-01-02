// Real registry/filesystem and Chromium. No Google, user folders or real MCP.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {createWorkbench} from '../server/workbench.mjs';
import {offlineMcp} from './mcp-fixture.mjs';

test('工作区：同名项目的跨页隔离、切换和新建；离线书签绝不改投其他工作区',async t=>{
  const root=await mkdtemp(join(tmpdir(),'workbench-registry-ui-'));
  const workspacesRoot=join(root,'themes'),projectsRoot=join(root,'old');await mkdir(workspacesRoot);await mkdir(projectsRoot);
  const old=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_WRITE='1';
  let app;
  try{app=createWorkbench({workspacesRoot,projectsRoot,port:0,host:'127.0.0.1',mcp:offlineMcp});}
  finally{if(old===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=old;}
  let browser;
  t.after(async()=>{await browser?.close();await app?.close();await rm(root,{recursive:true,force:true});});
  await app.start();const base='http://127.0.0.1:'+app.server.address().port;
  const post=(path,body)=>fetch(base+path,{method:'POST',headers:{origin:base,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const themes=[['science','科普短片'],['nature','雨林手记']];
  const project='第01期-同名短片';
  for(const [id,name] of themes){
    const created=await post('/api/workspaces',{id,name});assert.equal(created.status,201,await created.text());
    const p=await post('/api/projects?workspace='+id,{number:1,name:'同名短片'});assert.equal(p.status,201,await p.text());
    const blob=await readFile(new URL('../../../examples/demo/jiangnan-portrait.jpg',import.meta.url));
    const upload=await fetch(base+'/api/projects/'+encodeURIComponent(project)+'/assets/import?name='+id+'.jpg&workspace='+id,
      {method:'POST',headers:{origin:base,'Content-Type':'application/octet-stream'},body:blob});assert.equal(upload.status,201,await upload.text());
    const draftUrl=base+'/api/projects/'+encodeURIComponent(project)+'/storyboard-draft?workspace='+id;
    const {sources}=await (await fetch(draftUrl)).json();
    const shot={id:'shot-new-00000000-0000-4000-8000-000000000001',draftAdded:true,source:'assets/'+id+'.jpg',
      start:0,end:0,duration:2,captionTexts:[],narration:'',prompt:'',referenceIds:[],locked:false,candidateIds:[]};
    const saved=await fetch(draftUrl,{method:'PUT',headers:{origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({baseRevision:0,sources,doc:{projectId:project,shots:[shot],warnings:[]}})});
    assert.equal(saved.status,200,await saved.text());
  }
  browser=await chromium.launch();const issues=[];const evidence=process.env.WORKBENCH_SHOTS;
  if(evidence)await mkdir(evidence,{recursive:true});
  for(const [w,h] of [[393,852],[390,844],[1440,900]]){
    const ctx=await browser.newContext({viewport:{width:w,height:h},hasTouch:w<500});
    try{
      const page=await ctx.newPage();page.setDefaultTimeout(7000);page.on('pageerror',e=>issues.push(e.message));
      await page.goto(base+'/');await page.getByRole('heading',{name:'选择工作区',exact:true}).waitFor();
      if(evidence)await page.screenshot({path:join(evidence,'workspaces-'+w+'.png'),animations:'disabled'});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.getByRole('button',{name:/科普短片/}).click();
      await page.getByRole('button',{name:'切换工作区：科普短片'}).waitFor();
      await page.goto(base+'/');await page.getByRole('button',{name:'切换工作区：科普短片'}).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('workspace'),'science');
      await page.locator('#project-list').getByText(project,{exact:true}).click();
      const media=page.locator('.card__name',{hasText:'science.jpg'});await media.waitFor();
      const img=page.locator('#stage img').first();await img.waitFor();
      assert.equal(new URL(await img.getAttribute('src'),base).searchParams.get('workspace'),'science');
      // Incoming active page and a second tab can use identical ids independently.
      const other=await ctx.newPage();await other.goto(base+'/?workspace=nature&project='+encodeURIComponent(project));
      await other.locator('#stage').getByText('nature.jpg',{exact:true}).first().waitFor();
      assert.equal(await other.evaluate(()=>localStorage.getItem('workbench:last-workspace')),'science');
      const button=page.locator('#storyboard-link');
      const [readiness]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/readiness')),button.click()]);
      assert.equal(new URL(readiness.url()).searchParams.get('workspace'),'science');
      assert.ok(readiness.ok(),'制作进度必须可读');
      assert.equal(new URL(page.url()).searchParams.get('workspace'),'science');
      const loaded=await page.waitForFunction(()=>document.querySelector('#back-to-library')?.href.includes('workspace=science'));
      await loaded.dispose();
      await page.locator('#back-to-library').click();
      await page.locator('#stage').getByText('science.jpg',{exact:true}).first().waitFor();
      await page.reload();await page.locator('#stage').getByText('science.jpg',{exact:true}).first().waitFor();
      if(w===393){
        let release;const pending=new Promise(resolve=>{release=resolve;});
        const failDraft=async route=>{await pending;await route.fulfill({status:503,json:{error:'临时读取失败'}});};
        await page.route('**/storyboard-draft?workspace=science',failDraft);
        try{
          await page.locator('#storyboard-link').click();
          await page.locator('#back-to-library').waitFor();
          const header=new URL(await page.locator('#back-to-library').getAttribute('href'),base);
          assert.equal(header.searchParams.get('project'),project,'读取期间返回须保留工程');
          release();
          await page.locator('#load-back').click();
          assert.equal(new URL(page.url()).searchParams.get('project'),project,'读取失败返回须保留工程');
          await page.locator('#stage').getByText('science.jpg',{exact:true}).first().waitFor();
        }finally{release();await page.unroute('**/storyboard-draft?workspace=science',failDraft);}
      }
      const requests=[];page.on('request',r=>requests.push(new URL(r.url())));
      const slowTasks=async route=>{await new Promise(resolve=>setTimeout(resolve,800));await route.continue();};
      await page.route('**/tasks.js',slowTasks);
      try{
        const events=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/events');
        await page.locator('#project-tasks').click();
        await page.locator('#return-to-project').click();await events;
      }finally{await page.unroute('**/tasks.js',slowTasks);}
      assert.equal(new URL(page.url()).searchParams.get('workspace'),'science');
      assert.equal(new URL(page.url()).searchParams.get('project'),project);
      await page.locator('#stage').getByText('science.jpg',{exact:true}).first().waitFor();
      assert.ok(requests.some(u=>u.pathname==='/api/tasks'));assert.ok(requests.some(u=>u.pathname==='/api/events'));
      assert.ok(requests.filter(u=>u.pathname.startsWith('/api/')&&u.pathname!=='/api/workspaces').every(u=>u.searchParams.get('workspace')==='science'));
      await page.goto(base+'/?workspace=not-mounted&project='+encodeURIComponent(project));
      await page.getByRole('heading',{name:'工作区不可用'}).waitFor();
      assert.equal(await page.locator('#create-project').isVisible(),false);
      assert.equal(new URL(page.url()).searchParams.get('workspace'),'not-mounted');
      if(w===393){
        await page.getByRole('button',{name:'新建工作区'}).click();
        await page.getByLabel('工作区名称').fill('手作实验室');await page.getByLabel('目录标识').fill('craft');
        await page.getByText('新建视频的默认设置',{exact:true}).click();
        await page.getByLabel('制作风格').selectOption('tutorial');await page.getByLabel('导出规格').selectOption('enhanced');
        await page.getByRole('button',{name:'创建并打开'}).click();await page.getByRole('button',{name:'切换工作区：手作实验室'}).waitFor();
        assert.equal(new URL(page.url()).searchParams.get('workspace'),'craft');assert.equal(new URL(page.url()).searchParams.has('project'),false);
        assert.deepEqual(JSON.parse(await readFile(join(workspacesRoot,'craft','workspace.json'),'utf8')).defaults,{style:'tutorial',exportPreset:'enhanced'});
        if(evidence)await page.screenshot({path:join(evidence,'workspace-created-393.png'),animations:'disabled'});
      }
    }finally{await ctx.close();}
  }
  assert.deepEqual(issues,[]);
});
