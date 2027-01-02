import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {createRegisteredWorkbench as createWorkbench} from './workbench-fixture.mjs';
import {offlineMcp} from './mcp-fixture.mjs';

test('iPhone 15 Pro 与桌面：真实登录、深链接、共用工作区、独立退出',async t=>{
  const collection=await mkdtemp(join(tmpdir(),'wb-auth-ui-'));const root=join(collection,'science');
  const project='第01期-样片';
  await mkdir(join(root,project,'制作/assets'),{recursive:true});
  await writeFile(join(root,'workspace.json'),JSON.stringify({schemaVersion:1,id:'science',name:'科普'}));
  await writeFile(join(root,'AGENTS.md'),'# 科普');
  const old=process.env.STUDIO_WORKBENCH_USERS;process.env.STUDIO_WORKBENCH_USERS=JSON.stringify({alice:'test-password-A',bob:'test-password-B'});
  let app,browser;
  try{app=createWorkbench({workspacesRoot:collection,port:0,mcp:offlineMcp,legacyFixtureStatic:false,staticDir:new URL('../frontend/dist',import.meta.url).pathname});}
  finally{if(old===undefined)delete process.env.STUDIO_WORKBENCH_USERS;else process.env.STUDIO_WORKBENCH_USERS=old;}
  t.after(async()=>{await browser?.close();await app?.close();await rm(collection,{recursive:true,force:true});});
  await app.start();const base='http://127.0.0.1:'+app.server.address().port;
  browser=await chromium.launch(process.env.TEST_CHROMIUM?{executablePath:process.env.TEST_CHROMIUM}:{});
  const contexts=await Promise.all([{width:393,height:852},{width:1440,height:900}].map(viewport=>browser.newContext({viewport})));
  const [a,b]=await Promise.all(contexts.map(c=>c.newPage()));
  const fill=async(page,username,password)=>{
    await page.getByLabel('账号').fill(username);
    await page.getByLabel('密码').fill(password);
    await page.getByRole('button',{name:'登录',exact:true}).click();
  };
  await a.goto(base+'/');
  assert.equal(new URL(a.url()).pathname,'/auth/login');
  assert.equal(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await fill(a,'alice','wrong');
  await a.getByRole('alert').waitFor();assert.equal(await a.getByRole('alert').textContent(),'账号或密码不正确。');
  await fill(a,'alice','test-password-A');
  await a.getByRole('heading',{name:'选择工作区',exact:true}).waitFor();
  assert.equal(new URL(a.url()).searchParams.get('workspace'),null);
  await a.getByRole('button',{name:'科普 ›'}).click();
  await a.getByRole('button',{name:project,exact:true}).waitFor();
  assert.equal(new URL(a.url()).searchParams.get('workspace'),'science');
  await b.goto(base+'/?workspace=science');
  assert.equal(new URL(b.url()).pathname,'/auth/login');
  await fill(b,'bob','test-password-B');
  await b.getByRole('button',{name:project,exact:true}).waitFor();
  await a.reload();await a.getByRole('button',{name:project,exact:true}).waitFor();
  await a.getByRole('button',{name:'切换工作区：科普'}).click();
  await a.getByRole('button',{name:'退出登录'}).click();
  await a.getByRole('button',{name:'登录',exact:true}).waitFor();
  await a.goto(base+'/?workspace=science');
  assert.equal(new URL(a.url()).pathname,'/auth/login');
  await b.reload();await b.getByRole('button',{name:project,exact:true}).waitFor();
});
