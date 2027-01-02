import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdtemp,mkdir,rename,rm,truncate,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {createWorkbench} from '../backend/workbench.mjs';
import {createPlaybackTraces} from '../backend/playback-trace.mjs';
import {offlineMcp} from './mcp-fixture.mjs';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'pb-http-')),project='第01期-secret',name='private-video.mp4';
  const relative=project+'/制作/assets/'+name;
  for(const ws of ['alpha','beta']){
    const dir=join(root,ws);
    await mkdir(join(dir,project,'制作/assets'),{recursive:true});
    await writeFile(join(dir,'workspace.json'),JSON.stringify({schemaVersion:1,id:ws,name:ws}));
    await writeFile(join(dir,'AGENTS.md'),'test');await writeFile(join(dir,relative),'0123456789');
  }
  const app=createWorkbench({workspacesRoot:root,port:0,mcp:offlineMcp});
  await app.start();t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+app.server.address().port;
  const pb='f'.repeat(32),query='?workspace=alpha&pb='+pb,raw=Buffer.from(relative).toString('base64url');
  return {dir:join(root,'alpha',relative),report:async(q=query)=>(await fetch(origin+'/api/playback-diagnostics'+q)).json(),
    root,raw,origin,pb,query,project,url:origin+'/media/'+raw};
}

test('Range/HEAD/errors correlate without file paths or playback changes; workspace and origin fenced',async t=>{
  const {raw,url,origin,query,pb,project,report,root}=await fixture(t);
  for(const [method,range,status] of [['GET',undefined,200],['HEAD','bytes=2-4',206],['GET','bytes=2-4',206],['GET','bytes=100-',416]]){
    const init={method,headers:{...(range?{range}:{}),'user-agent':'test-private-agent'}};
    const baseline=await fetch(url+'?workspace=alpha',init);
    const sampled=await fetch(url+query+'&pa=00000000cafe&secret=never-export',init);
    assert.equal(sampled.status,status);assert.equal(sampled.status,baseline.status);
    assert.equal(sampled.headers.get('content-range'),baseline.headers.get('content-range'));
    assert.deepEqual(await sampled.arrayBuffer(),await baseline.arrayBuffer());
  }
  assert.equal((await fetch(origin+'/media/bad'+query)).status,404);
  const a=await report();assert.equal(a.schema,1);assert.equal(a.found,true);assert.equal(a.droppedEvents,0);
  for(const hidden of [raw,root,'private-video','never-export','test-private-agent','secret','/media/'])assert.ok(!JSON.stringify(a).includes(hidden),hidden);
  const requests=a.events.filter(e=>e.type==='request');assert.equal(requests.length,5);
  assert.equal(requests[0].assetTag,requests[3].assetTag);assert.equal(requests[0].clientAssetTag,'00000000cafe');
  assert.equal(requests[2].range,'bounded');
  const events=id=>a.events.filter(e=>e.rid===requests[id].rid);
  assert.equal(events(1).at(-1).serverBodyBytesWritten,0);
  assert.equal(events(2).find(e=>e.type==='headers').contentRange,'bytes 2-4/10');
  assert.equal(events(2).at(-1).serverBodyBytesWritten,3);
  assert.equal(events(3).find(e=>e.type==='headers').contentRange,'bytes */10');
  assert.equal(events(4).find(e=>e.type==='headers').status,404);
  assert.equal((await report('?workspace=beta&pb='+pb)).found,false);
  assert.equal((await fetch(origin+'/api/playback-diagnostics?pb='+pb)).status,400);
  assert.equal((await fetch(origin+'/api/playback-diagnostics'+query+'&pb='+pb)).status,400);
  assert.equal((await fetch(origin+'/api/playback-diagnostics'+query,{headers:{origin:'https://elsewhere.invalid'}})).status,403);
  assert.equal((await fetch(origin+'/api/projects/'+encodeURIComponent(project)+'/assets'+query)).status,200);
  const indexed=await report();assert.ok(indexed.events.some(e=>e.type==='index-scanned'&&e.assetCount>=1));
  assert.ok(indexed.events.some(e=>e.type==='index-links-fallback'&&e.code==='MCP_OFFLINE'));
  await rename(join(root,'alpha'),join(root,'.alpha-unmounted'));
  assert.equal((await fetch(url+query)).status,503);
  const offline=await report();assert.equal(offline.found,true,'recording remains readable for an already known disconnected workspace');
  assert.ok(offline.events.some(e=>e.type==='workspace-resolved'&&!e.available));
});

test('cancel a real incomplete response: aborted is not finished or client receipt',async t=>{
  const {url,query,dir,report}=await fixture(t);await truncate(dir,64*1024*1024);
  await new Promise((done,fail)=>{
    const r=http.get(url+query,res=>{res.once('data',()=>{res.destroy();done();});});
    r.on('error',fail);
  });
  let aborted,events;
  for(let i=0;i<60&&!aborted;i++){events=(await report()).events;aborted=events.find(e=>e.type==='aborted');if(!aborted)await sleep(15);}
  assert.ok(aborted);assert.ok(aborted.serverBodyBytesWritten>0&&aborted.serverBodyBytesWritten<64*1024*1024);
  assert.ok(!events.some(e=>e.type==='finish'));
});

test('flight recorder enforces bytes, count, workspace/global capacity, expiry; report reads do not extend life',()=>{
  let tick=1;
  const store=createPlaybackTraces({now:()=>tick,config:{maxEvents:7,maxBytes:340,maxWorkspaceSessions:2,maxSessions:3,ttlMs:100}});
  const emit=(workspace,pb)=>{const res=new EventEmitter();res.write=()=>{};res.end=()=>{};res.writeHead=()=>{};
    return store.trace({method:'GET',headers:{}},res,{workspace,owner:'',pb,resource:'original'});};
  try{
    const a=emit('w','a');for(let i=0;i<20;i++)a('asset-resolved',{found:true});
    const data=store.read('w','','a');assert.ok(data.droppedEvents>0);
    assert.ok(data.events.length<=7&&Buffer.byteLength(JSON.stringify(data.events))<=342);
    emit('w','b');emit('w','c');assert.equal(store.read('w','','a').found,false);
    a('finish');assert.equal(store.read('w','','a').found,false);
    emit('x','d');emit('y','e');assert.equal(store.read('w','','b').found,false);
    tick+=99;assert.equal(store.read('y','','e').found,true);
    tick++;assert.equal(store.read('y','','e').found,false);
  }finally{store.close();}
});

test('asset index filesystem failure is recorded without changing its HTTP outcome', {
  skip:process.platform==='win32'||process.getuid?.()===0
},async t=>{
  const {root,project,origin,query,report}=await fixture(t);
  const dir=join(root,'alpha',project,'制作');
  await chmod(dir,0o000);
  const logged=[];t.mock.method(console,'error',(...args)=>logged.push(args));
  try{
    const path=origin+'/api/projects/'+encodeURIComponent(project)+'/assets';
    const baseline=await fetch(path+'?workspace=alpha');
    const traced=await fetch(path+query);
    assert.equal(baseline.status,500);assert.equal(traced.status,500);
    assert.deepEqual(await baseline.json(),await traced.json());
    const data=await report();
    assert.ok(data.events.some(e=>e.type==='handler-error'&&e.code==='EACCES'));
    assert.ok(!JSON.stringify(data).includes(root));
    assert.equal(logged.length,2);
    assert.ok(logged[0].some(v=>v instanceof Error&&v.code==='EACCES'),'ordinary request retains native error context');
    assert.deepEqual(logged[1],['播放请求处理失败：','GET','EACCES']);
  }finally{await chmod(dir,0o700);}
});
