import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkbench} from '../backend/workbench.mjs';
import {offlineMcp} from './mcp-fixture.mjs';
const users=JSON.stringify({alice:'test-password-A',bob:'test-password-B'});
const project='第01期-样片';
const media=Buffer.from(project+'/制作/assets/a.mp4').toString('base64url');
async function fixture(t,raw=users){
  const parent=await mkdtemp(join(tmpdir(),'wb-auth-'));const collection=join(parent,'workspaces'),disk=join(parent,'disk'),root=join(disk,'Counterintuitive-Science');t.after(()=>rm(parent,{recursive:true,force:true}));
  await mkdir(join(root,project,'制作/assets'),{recursive:true});
  await symlink(disk,collection,'dir');
  await writeFile(join(root,'workspace.json'),JSON.stringify({schemaVersion:1,id:'science',name:'科普'}));
  await writeFile(join(root,'AGENTS.md'),'# 科普');
  await writeFile(join(root,project,'制作/assets/a.mp4'),'0123456789abcdef');
  const old=process.env.STUDIO_WORKBENCH_USERS,oldWrite=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_USERS=raw;process.env.STUDIO_WORKBENCH_WRITE='1';
  let app;try{app=createWorkbench({workspacesRoot:collection,port:0,mcp:offlineMcp});}
  finally{if(old===undefined)delete process.env.STUDIO_WORKBENCH_USERS;else process.env.STUDIO_WORKBENCH_USERS=old;
    if(oldWrite===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=oldWrite;}
  await app.start();
  t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const req=(path,init={})=>fetch(base+path,{redirect:'manual',...init});
  const login=(username,password,next='/',origin=base)=>req('/auth/login',{method:'POST',headers:{origin,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username,password,next})});
  return {req,login,base};
}
test('共享工作台：所有业务入口必须登录，两个独立会话均读同一工作区',async t=>{
  const {req,login,base}=await fixture(t);
  const page=await req('/storyboard.html?workspace=science&project='+encodeURIComponent(project));
  assert.equal(page.status,303);assert.match(page.headers.get('location'),/^\/auth\/login\?next=/);
  const loginPage=await req(page.headers.get('location'));assert.equal(loginPage.status,200);
  assert.match(await loginPage.text(),/type="password"/);
  // Every current business route family crosses the same server-side gate,
  // including actions which would otherwise be accepted with write enabled.
  const ep='/api/projects/'+encodeURIComponent(project),job='/api/tasks/test-job',render=ep+'/renders/00000000-0000-4000-8000-000000000001';
  const reads=['/api/playback-diagnostics?pb='+'a'.repeat(32),'/api/workspaces','/api/projects',ep+'/assets',ep+'/storyboard-draft',ep+'/timeline',ep+'/readiness',ep+'/reviews',ep+'/narrations',
    ep+'/shots/shot-1/first-frame',ep+'/shots/shot-1/generation',ep+'/renders',render,job,'/api/tasks','/api/slots','/api/events',
    '/api/ai/shot','/api/ai/capabilities','/api/ai/suggestions/test','/api/ai/suggestions/test/events','/api/ai/demo-shot',
    '/media/'+media,'/media/'+media+'?preview=proxy','/app.js','/workspace-entry.mjs','/tools/workbench-storyboard.mjs'];
  const writes=['/api/workspaces','/api/projects',ep+'/assets/import?name=a.mp4',ep+'/reviews',ep+'/narrations',ep+'/shots/shot-1/first-frame',
    ep+'/shots/shot-1/generation',ep+'/renders',ep+'/renders/preflight',render+'/cancel',ep+'/export',job+'/actions',
    '/api/ai/suggestions','/api/ai/suggestions/test/abort','/api/ai/suggestions/test/reject','/api/ai/demo-scenario'];
  let checked=0;
  for(const [method,paths] of [['GET',reads],['POST',writes],['PUT',[ep+'/storyboard-draft']],['HEAD',['/media/'+media]]]){
    for(const path of paths){
      const url=new URL(path,base);url.searchParams.set('workspace','science');
      const r=await req(url.pathname+url.search,{method,headers:{origin:base,...(method==='HEAD'?{range:'bytes=0-1'}:{})}});
      assert.equal(r.status,401,method+' '+path);await r.arrayBuffer();checked++;
    }
  }
  t.diagnostic(checked+' protected route/method combinations rejected before business dispatch');
  const bad=await login('alice','wrong');assert.equal(bad.status,401);assert.equal(bad.headers.get('set-cookie'),null);
  const a=await login('alice','test-password-A','/?workspace=science');
  assert.equal(a.status,303);assert.equal(a.headers.get('location'),'/?workspace=science');
  const header=a.headers.get('set-cookie');assert.match(header,/HttpOnly; SameSite=Strict/);
  const cookie=header.split(';')[0];
  const b=await login('bob','test-password-B','//example.com');assert.equal(b.status,303);assert.equal(b.headers.get('location'),'/');
  const other=b.headers.get('set-cookie').split(';')[0];assert.notEqual(other,cookie);
  for(const c of [cookie,other]){
    const list=await (await req('/api/workspaces',{headers:{cookie:c}})).json();assert.deepEqual(list.workspaces.map(w=>w.id),['science']);
    const r=await req('/media/'+media+'?workspace=science',{headers:{cookie:c,range:'bytes=2-4'}});
    assert.equal(r.status,206);assert.equal(await r.text(),'234');assert.equal(r.headers.get('cache-control'),'no-store');
  }
  const pb='5'.repeat(32), query='?workspace=science&pb='+pb, report='/api/playback-diagnostics'+query;
  await (await req('/media/'+media+query,{headers:{cookie}})).arrayBuffer();
  assert.equal((await (await req(report,{headers:{cookie}})).json()).found,true);
  assert.equal((await (await req(report,{headers:{cookie:other}})).json()).found,false,'even a known trace id is isolated by login session');
  const forged=await req('/api/workspaces',{headers:{cookie:'studio_workbench_session='+'a'.repeat(64)}});assert.equal(forged.status,401);
  assert.equal((await req('/auth/logout',{method:'POST',headers:{cookie,origin:'http://untrusted.example'}})).status,403);
  const stream=await req('/api/events?workspace=science',{headers:{cookie}});assert.equal(stream.status,200);
  const reader=stream.body.getReader();await reader.read();
  const exit=await req('/auth/logout',{method:'POST',headers:{origin:base,cookie}});
  assert.equal(exit.status,303);assert.match(exit.headers.get('set-cookie'),/Max-Age=0/);
  let next;do{next=await reader.read();}while(!next.done);
  assert.equal((await req('/api/workspaces',{headers:{cookie}})).status,401);
  assert.equal((await req('/api/workspaces',{headers:{cookie:other}})).status,200);
  const restarted=await fixture(t);
  assert.equal((await restarted.req('/api/workspaces',{headers:{cookie:other}})).status,401,'旧服务会话不可用于新进程');
});
test('无效配置不允许服务启动，错误密码限流且跨域不能登录',async t=>{
  const old=process.env.STUDIO_WORKBENCH_USERS;
  try{for(const raw of ['', '{}','not-json','{"a":"short"}','[]']){process.env.STUDIO_WORKBENCH_USERS=raw;assert.throws(()=>createWorkbench({port:0}),/STUDIO_WORKBENCH_USERS/);}}
  finally{if(old===undefined)delete process.env.STUDIO_WORKBENCH_USERS;else process.env.STUDIO_WORKBENCH_USERS=old;}
  const {login}=await fixture(t);
  assert.equal((await login('alice','test-password-A','/','http://untrusted.example')).status,403);
  for(let n=0;n<10;n++){const r=await login('alice','wrong');assert.equal(r.status,401);await r.text();}
  const r=await login('alice','test-password-A');assert.equal(r.status,429);assert.equal(r.headers.get('Retry-After'),'60');
});
