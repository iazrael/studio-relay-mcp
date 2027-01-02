import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkbench} from '../server/workbench.mjs';
import {offlineMcp} from './mcp-fixture.mjs';
const users=JSON.stringify({alice:'test-password-A',bob:'test-password-B'});
const project='第01期-样片';
const media=Buffer.from(project+'/制作/assets/a.mp4').toString('base64url');
async function fixture(t,raw=users){
  const root=await mkdtemp(join(tmpdir(),'wb-auth-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,project,'制作/assets'),{recursive:true});
  await writeFile(join(root,'workspace.json'),JSON.stringify({schemaVersion:1,id:'science',name:'科普'}));
  await writeFile(join(root,'AGENTS.md'),'# 科普');
  await writeFile(join(root,project,'制作/assets/a.mp4'),'0123456789abcdef');
  const old=process.env.STUDIO_WORKBENCH_USERS;process.env.STUDIO_WORKBENCH_USERS=raw;
  let app;try{app=createWorkbench({projectsRoot:root,port:0,mcp:offlineMcp});}
  finally{if(old===undefined)delete process.env.STUDIO_WORKBENCH_USERS;else process.env.STUDIO_WORKBENCH_USERS=old;}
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
  for(const path of ['/api/workspaces','/api/projects?workspace=science','/api/events?workspace=science','/media/'+media+'?workspace=science','/app.js','/tools/workbench-storyboard.mjs']){
    const r=await req(path);assert.equal(r.status,401,path);
  }
  const unauthorized=await req('/api/workspaces',{method:'POST',headers:{origin:base,'Content-Type':'application/json'},body:'{}'});
  assert.equal(unauthorized.status,401);
  const bad=await login('alice','wrong');assert.equal(bad.status,401);assert.equal(bad.headers.get('set-cookie'),null);
  const a=await login('alice','test-password-A','/?workspace=science');
  assert.equal(a.status,303);assert.equal(a.headers.get('location'),'/?workspace=science');
  const header=a.headers.get('set-cookie');assert.match(header,/HttpOnly; SameSite=Strict/);
  const cookie=header.split(';')[0];
  const b=await login('bob','test-password-B','//example.com');assert.equal(b.status,303);assert.equal(b.headers.get('location'),'/');
  const other=b.headers.get('set-cookie').split(';')[0];assert.notEqual(other,cookie);
  for(const c of [cookie,other]){
    const list=await (await req('/api/workspaces',{headers:{cookie:c}})).json();assert.equal(list.workspaces[0].id,'science');
    const r=await req('/media/'+media+'?workspace=science',{headers:{cookie:c,range:'bytes=2-4'}});
    assert.equal(r.status,206);assert.equal(await r.text(),'234');assert.equal(r.headers.get('cache-control'),'no-store');
  }
  const forged=await req('/api/workspaces',{headers:{cookie:'studio_workbench_session='+'a'.repeat(64)}});assert.equal(forged.status,401);
  assert.equal((await req('/auth/logout',{method:'POST',headers:{cookie,origin:'http://untrusted.example'}})).status,403);
  const stream=await req('/api/events?workspace=science',{headers:{cookie}});assert.equal(stream.status,200);
  const reader=stream.body.getReader();await reader.read();
  const exit=await req('/auth/logout',{method:'POST',headers:{origin:base,cookie}});
  assert.equal(exit.status,303);assert.match(exit.headers.get('set-cookie'),/Max-Age=0/);
  let next;do{next=await reader.read();}while(!next.done);
  assert.equal((await req('/api/workspaces',{headers:{cookie}})).status,401);
  assert.equal((await req('/api/workspaces',{headers:{cookie:other}})).status,200);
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
