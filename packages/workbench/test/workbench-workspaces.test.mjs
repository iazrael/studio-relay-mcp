import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readdir,readFile,writeFile,rename,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createWorkbench} from '../server/workbench.mjs';
import {validateWorkspace} from '../server/workbench-workspaces.mjs';

const project='第01期-相同';
async function fixture(t,{writable=true,missing=false,media=[]}={}){
  const parent=await mkdtemp(join(tmpdir(),'studio-ws-http-'));t.after(()=>rm(parent,{recursive:true,force:true}));
  const collection=join(parent,'workspaces');if(!missing)await mkdir(collection);
  const calls=[],rows=['global','b','orphan','a2','a1'].map(id=>({id,kind:'tts',state:'held',recovery:'resume',created:1}));
  const mcp={async call(name,args){
    calls.push([name,args]);
    if(name==='job_list'){
      const tasks=rows.slice(args.offset,args.offset+Math.min(2,args.limit));
      return {tasks,total:rows.length,truncated:args.offset+tasks.length<rows.length,counts:{global:99},meta:{source:'MCP',serviceRunning:true}};
    }
    if(name==='job_detail'){return {job:{...rows.find(r=>r.id===args.request_id),blockingRequestIds:['global','a2'],actions:['resume']},meta:{}};}
    if(name==='job_action')return {message:'OK'};
    if(name==='browser_tabs')return {tabs:rows.map(r=>({request_id:r.id,state:'held'})),legacy:rows.map(r=>({request_id:r.id}))};
    if(name==='job_revision')return {revision:2,meta:{}};
    if(name==='job_media')return {links:media};throw Error(name);
  }};
  let server,origin;
  async function start(){
    const old=process.env.STUDIO_WORKBENCH_WRITE;
    process.env.STUDIO_WORKBENCH_WRITE=writable?'1':'0';
    try{server=createWorkbench({projectsRoot:join(parent,'offline-old'),workspacesRoot:collection,port:0,mcp});}
    finally{if(old===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=old;}
    await server.start();origin='http://127.0.0.1:'+server.server.address().port;
  }
  await start();t.after(()=>server.close());
  return {collection,calls,get:path=>fetch(origin+path),post:(path,body)=>fetch(origin+path,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)}),restart:async()=>{await server.close();await start();}};
}
test('工作区从受信目录发现；建立两区同名工程并快照默认值，重启后不串素材',async t=>{
  const {get,post,collection,restart}=await fixture(t);
  assert.equal((await get('/api/projects')).status,400);
  assert.equal((await get('/api/projects?workspace=aa&workspace=bb')).status,400);
  assert.equal((await post('/api/workspaces',{id:'escape',name:'错',root:'/other'})).status,400);
  for(const id of ['aa','bb']){
    const defaults=id==='aa'?{style:'travel',exportPreset:'enhanced'}:{style:'tutorial'};
    assert.equal((await post('/api/workspaces',{id,name:id,defaults})).status,201);
    assert.equal((await post('/api/projects?workspace='+id,{number:1,name:'相同'})).status,201);
    const dir=join(collection,id,project,'制作');
    const p=JSON.parse(await readFile(join(dir,'project.json')));
    assert.equal(p.exportPreset,id==='aa'?'enhanced':'standard');assert.equal(p.bgm_db,id==='aa'?-14:-22);
    assert.equal(JSON.parse(await readFile(join(dir,'production.json'))).episode,id+'_ep01');
    await writeFile(join(dir,'assets','clip.png'),id);
    assert.equal((await post('/api/projects?workspace='+id,{number:1,name:'另一个名字'})).status,409);
  }
  const draft=await(await get('/api/projects/'+encodeURIComponent(project)+'/storyboard-draft?workspace=aa')).json();
  assert.deepEqual(draft.storyboard.warnings,[]);
  await restart();
  const w=await(await get('/api/workspaces')).json();assert.deepEqual(w.workspaces.map(v=>v.id),['aa','bb']);assert.equal(w.canCreate,true);
  for(const id of ['aa','bb']){
    const assets=await(await get('/api/projects/'+encodeURIComponent(project)+'/assets?workspace='+id)).json();
    const url=assets.assets.find(i=>i.name==='clip.png').url;assert.match(url,new RegExp('workspace='+id));
    assert.equal(await(await get(url)).text(),id);
    assert.equal((await get(url.split('?')[0])).status,400);
  }
  await rename(join(collection,'aa'),join(collection,'.unplugged'));
  assert.equal((await get('/api/projects?workspace=aa')).status,503);
  assert.equal((await(await get('/api/workspaces')).json()).workspaces.find(w=>w.id==='aa').available,false);
});
test('分页、统计、详情、占槽和补救均从本工作区的项目台账判定，不采用全局队列/编号前缀',async t=>{
  const {get,post,collection,calls}=await fixture(t);
  async function ledger(ws,id){
    const dir=join(collection,ws,project,'制作','jobs','studio');
    await mkdir(dir,{recursive:true});await writeFile(join(dir,id+'.json'),JSON.stringify({request_id:id,shot:'s1',digest:'a'.repeat(64)}));
  }
  for(const ws of ['aa','bb']){
    await post('/api/workspaces',{id:ws,name:ws});await post('/api/projects?workspace='+ws,{number:1,name:'相同'});
  }
  await ledger('aa','a1');await ledger('aa','a2');await ledger('bb','b');
  const orphanDir=join(collection,'aa',project,'制作','jobs');
  await writeFile(join(orphanDir,'orphan.json'),JSON.stringify({args:{request_id:'orphan'},clip_id:'clip',sha256:'a'.repeat(64)}));
  const [page,detail,slots]=await Promise.all(['/api/tasks?workspace=aa&limit=1&offset=1','/api/tasks/a1?workspace=aa','/api/slots?workspace=aa'].map(async url=>(await get(url)).json()));
  assert.equal(page.total,2);assert.deepEqual(page.counts,{held:2});assert.deepEqual(page.classCounts,{resume:2});assert.deepEqual(page.tasks.map(x=>x.id),['a1']);
  assert.deepEqual(detail.task.blockingRequestIds,['a2']);assert.deepEqual(slots.slots.map(t=>t.jobId),['a2','a1']);assert.equal(slots.legacy.length,2);
  const attempt=id=>post('/api/tasks/'+id+'/actions?workspace=aa',{action:'resume',confirmed:true});
  for(const id of ['orphan','b','global']){
    assert.equal((await get('/api/tasks/'+id+'?workspace=aa')).status,404);
    assert.equal((await attempt(id)).status,404);
  }
  assert.equal((await attempt('a1')).status,200);
  await ledger('bb','a1');assert.equal((await attempt('a1')).status,404);
  assert.equal(calls.filter(([n])=>n==='job_action').length,1);
});
test('素材内容即使完全相同，也只返回本区本项目的产出和引用记录',async t=>{
  const bytes=Buffer.from('shared'),sha256=createHash('sha256').update(bytes).digest('hex');
  const media=['out','reader','otherWs','otherProject','untracked'].map((request_id,i)=>({
    request_id,role:i===0?'result':'reference',bytes:bytes.length,sha256,
  }));
  const {get,post,collection}=await fixture(t,{media});
  for(const [ws,number,ids] of [['aa',1,['out','reader']],['bb',1,['otherWs']],['aa',2,['otherProject']]]){
    if(number===1)await post('/api/workspaces',{id:ws,name:ws});
    await post('/api/projects?workspace='+ws,{number,name:'相同'});
    const dir=join(collection,ws,`第0${number}期-相同`,'制作');
    await writeFile(join(dir,'assets','sample.png'),bytes);
    const ledger=join(dir,'jobs','studio');await mkdir(ledger,{recursive:true});
    for(const id of ids)await writeFile(join(ledger,id+'.json'),JSON.stringify({request_id:id,shot:'s1',digest:'a'.repeat(64)}));
  }
  for(const [ws,number,expected] of [['aa',1,['out','reader']],['bb',1,['otherWs']],['aa',2,['otherProject']]]){
    const r=await get('/api/projects/'+encodeURIComponent(`第0${number}期-相同`)+'/assets?workspace='+ws);
    assert.equal(r.status,200);
    const asset=(await r.json()).assets.find(a=>a.name==='sample.png');
    assert.deepEqual(asset.taskIds,expected);
    assert.deepEqual(asset.taskLinks,expected.map(id=>({id,role:id==='out'?'result':'reference'})));
  }
});
test('无挂载、只读或目录冲突不自动新建、不覆盖、不跟随工作区子目录链接',async t=>{
  const {get,post,collection}=await fixture(t,{missing:true});
  assert.equal((await(await get('/api/workspaces')).json()).canCreate,false);
  assert.equal((await post('/api/workspaces',{id:'test',name:'示例'})).status,503);
  await assert.rejects(readdir(collection),{code:'ENOENT'});
  await mkdir(collection);await mkdir(join(collection,'test'));
  assert.equal((await post('/api/workspaces',{id:'test',name:'1'})).status,409);
  await symlink(tmpdir(),join(collection,'external'));assert.deepEqual((await(await get('/api/workspaces')).json()).workspaces,[]);
  const ro=await fixture(t,{writable:false});assert.equal((await ro.post('/api/workspaces',{id:'ok',name:'只读'})).status,403);
});
test('manifest: 机器可判定版本与有界 id、相对引用和枚举',()=>{
  for(const x of [{id:'not-ok'},{id:'A'},{guide:'../notes.md'},{watermarkConfig:'/private/x'},{defaults:{style:'unknown'}},{schemaVersion:2}]){
    assert.throws(()=>validateWorkspace({schemaVersion:1,id:'film_1',name:'视频',...x}));
  }
});
