// Cross-service acceptance: only public HTTP + the official MCP client.
// The provider process is the MCP-owned fake, never real Google or browser login.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {PNG} from 'pngjs';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';

const repo=fileURLToPath(new URL('../../',import.meta.url));
const ownerEntry=join(repo,'packages/mcp/test/start.mjs');
const workbenchEntry=join(repo,'packages/workbench/server/workbench.mjs');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const picture=()=>PNG.sync.write({width:32,height:48,data:Buffer.alloc(32*48*4,255)});

async function until(fn,{timeout=25000,label='condition'}={}){
  const deadline=Date.now()+timeout;
  let last;
  do {
    last=await fn();
    if(last)return last;
    await wait(100);
  } while(Date.now()<deadline);
  assert.fail('Timed out waiting for '+label);
}
async function startProcess(entry,cwd,env,ready){
  const child=spawn(process.execPath,[entry],{cwd,env,stdio:['ignore','pipe','pipe']});
  const closed=once(child,'exit');
  let log='';
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  for(const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>{log=(log+chunk).slice(-65536);});
  async function stop(){
    if(child.exitCode===null&&child.signalCode===null){
      child.kill('SIGTERM');
      const timeout=AbortSignal.timeout(5000);
      if(!await Promise.race([closed.then(()=>true),once(timeout,'abort').then(()=>false)])){
        child.kill('SIGKILL');await closed;
        assert.fail('Service did not exit after SIGTERM: '+log);
      }
    }
  }
  try{
    const match=await until(()=>{
      if(child.exitCode!==null||child.signalCode!==null)assert.fail(entry+' exited: '+log);
      return log.match(ready);
    },{timeout:15000,label:entry+' listening; '+log});
    return {url:match[1],stop,log:()=>log,child};
  }catch(error){await stop();throw error;}
}
const minimalEnv=home=>({PATH:process.env.PATH??'',HOME:home,TMPDIR:home,TMP:home,TEMP:home,
  // Never inherit credentials, live provider options, production config, or automation flags.
  NODE_NO_WARNINGS:'1',TEST_BROWSER:'0',FLOW_BROWSER_TEST:'0',STUDIO_SLOT_CDP_TEST:'0'});
async function makeEnv(t){
  const root=await mkdtemp(join(tmpdir(),'studio-service-contract-'));
  const owner=join(root,'owner'),work=join(root,'workbench'),projects=join(work,'projects'),collection=join(work,'workspaces'),travel=join(collection,'travel');
  for(const p of [owner,work,projects,collection,travel])await mkdir(p);
  for(const [path,id,name] of [[projects,'science','科普'],[travel,'travel','旅行']]){
    await writeFile(join(path,'workspace.json'),JSON.stringify({schemaVersion:1,id,name}));
    await writeFile(join(path,'AGENTS.md'),'# 制作工作区\n');
  }
  const token=randomBytes(32).toString('hex'),clients=[],services=[];
  const ownerRoot=join(owner,'data'),unused=join(work,'must-not-be-used-studio-home');
  const clicks=async()=>{
    const contents=await readFile(join(ownerRoot,'clicks.jsonl'),'utf8').catch(error=>{
      if(error.code==='ENOENT')return '';throw error;
    });
    return contents.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
  };
  t.after(async()=>{
    try{
      await Promise.allSettled(clients.map(client=>client.close()));
      for(const service of services.reverse())await service.stop();
    }finally{await rm(root,{recursive:true,force:true});}
  });
  return {ownerRoot,unused,projects,token,clicks,
    async owner(port=0,extra={}){
      const child=await startProcess(ownerEntry,owner,{...minimalEnv(owner),STUDIO_HOME:ownerRoot,
        STUDIO_CONFIG:join(owner,'absent.json'),STUDIO_MCP_PORT:String(port),STUDIO_MCP_TOKEN:token,...extra},
        /MCP listening (http:\/\/127\.0\.0\.1:\d+\/mcp)/);
      services.push(child);return child;
    },
    async workbench(endpoint){
      const child=await startProcess(workbenchEntry,work,{...minimalEnv(work),
        STUDIO_HOME:unused,STUDIO_CONFIG:join(work,'absent.json'),STUDIO_WORKBENCH_PROJECTS_ROOT:projects,STUDIO_WORKBENCH_WORKSPACES_ROOT:collection,
        STUDIO_WORKBENCH_WRITE:'1',STUDIO_WORKBENCH_PORT:'0',STUDIO_MCP_URL:endpoint,STUDIO_MCP_TOKEN:token},
        /制作工作台素材服务已启动：(http:\/\/127\.0\.0\.1:\d+)/);
      services.push(child);return child;
    },
    async connect(endpoint){
      const c=new Client({name:'services-blackbox',version:'1.0.0'},
        {versionNegotiation:{mode:{pin:'2026-07-28'}}});
      clients.push(c);
      await c.connect(new StreamableHTTPClientTransport(new URL(endpoint),{
        requestInit:{headers:{Authorization:'Bearer '+token},redirect:'error'}
      }));
      return c;
    }
  };
}
async function tool(client,name,args={}){
  const result=await client.callTool({name,arguments:args});
  assert.ok(!result.isError,name+': '+JSON.stringify(result));
  assert.ok(result.structuredContent,name+' returned no structured result');
  return result.structuredContent;
}
const job=(client,id)=>tool(client,'job_status',{request_id:id});
async function finalJob(client,id,state){
  const value=await until(async()=>{
    const r=await job(client,id);
    return ['blocked','uncertain','complete'].includes(r.status)?r:null;
  },{label:id+' terminal state'});
  assert.equal(value.status,state,JSON.stringify(value));
  return value;
}
function http(origin, workspace='science'){
  return async(path,{method='GET',body,status=200,headers={}}={})=>{
    const url=new URL(path,origin);
    if(workspace && url.pathname!=='/api/workspaces')url.searchParams.set('workspace',workspace);
    const res=await fetch(url,{method,redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{origin,...(body!==undefined?{'content-type':'application/json'}:{}),...headers},
      body:body===undefined?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body)});
    if(![].concat(status).includes(res.status))assert.fail(method+' '+path+': '+res.status+' '+await res.text());
    return res;
  };
}
const json=async(p)=> (await p).json();

test('real standard MCP clients share one durable owner; authorization and client detach do not restart generation',async t=>{
  const f=await makeEnv(t),owner=await f.owner();
  // HTTP auth must precede protocol processing, including discovery.
  assert.equal((await fetch(owner.url,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})})).status,401);
  const a=await f.connect(owner.url),b=await f.connect(owner.url);
  const toolsA=await a.listTools(),toolsB=await b.listTools();
  assert.deepEqual(toolsA,toolsB);
  assert.ok(toolsA.tools.some(x=>x.name==='draw'));
  assert.deepEqual(await f.clicks(),[]);
  const input={request_id:'wire-draw-01',prompt:'同一队列独立会话',session:'wire-first'};
  const [r1,r2]=await Promise.all([tool(a,'draw',input),tool(b,'draw',input)]);
  assert.equal(r1.job_id,input.request_id);assert.equal(r2.job_id,input.request_id);
  await a.close();
  const complete=await finalJob(b,input.request_id,'complete');
  assert.equal(complete.kind,'draw');
  assert.equal((await f.clicks()).length,1,'same request was generated more than once');
  const next={request_id:'wire-draw-02',prompt:'关闭首个客户端后仍可生成',session:'wire-second'};
  await tool(b,'draw',next);await finalJob(b,next.request_id,'complete');
  assert.equal((await f.clicks()).length,2);
  await b.close();await owner.stop();
  const again=await f.owner(Number(new URL(owner.url).port));
  const c=await f.connect(again.url);
  // A new client can inspect completed jobs after process restart; no new clicks.
  await finalJob(c,input.request_id,'complete');
  await finalJob(c,next.request_id,'complete');
  assert.equal((await f.clicks()).length,2);
});

test('independent Workbench stages a real reference, recovers an original receipt across MCP outage, and rejects uncertain replay',async t=>{
  const f=await makeEnv(t);
  let owner=await f.owner(),wb=await f.workbench(owner.url);
  let request=http(wb.url);
  let client=await f.connect(owner.url);
  const id='第01期-隔离验收',path='/api/projects/'+encodeURIComponent(id);
  const src=picture();
  const travelRequest=http(wb.url,'travel');
  assert.deepEqual((await json(request('/api/workspaces'))).workspaces.map(x=>x.id).sort(),['science','travel']);
  await travelRequest('/api/projects',{method:'POST',body:{number:1,name:'隔离验收'},status:201});
  await request('/api/projects',{method:'POST',body:{number:1,name:'隔离验收'},status:201});
  await request(path+'/assets/import?name=reference.png',{method:'POST',body:src,
    headers:{'content-type':'application/octet-stream'},status:[200,201]});
  const initial=await json(request(path+'/storyboard-draft',{status:404}));
  const shot=n=>({id:'shot-new-00000000-0000-4000-8000-'+String(n).padStart(12,'0'),draftAdded:true,
    source:null,start:0,end:0,duration:3,narration:'',prompt:'原创测试镜头',referenceIds:[],candidateIds:[],captionTexts:[],locked:false});
  const shots=[shot(1),shot(2)];
  const doc={projectId:id,warnings:initial.storyboard.warnings,shots,
    timeline:{authored:{narrationText:'清晨雾起。'}}};
  await request(path+'/storyboard-draft',{method:'PUT',body:{baseRevision:0,sources:initial.sources,doc}});
  const draft=()=>json(request(path+'/storyboard-draft'));
  const first=path+'/shots/'+shots[0].id+'/first-frame',second=path+'/shots/'+shots[1].id+'/first-frame';
  const before=await json(request(first));
  const ref=before.referenceOptions.find(a=>a.name==='reference.png');
  assert.ok(ref);
  assert.equal((await json(travelRequest(path+'/assets'))).assets.length,0);
  await travelRequest('/media/'+ref.id,{status:404});
  const settings={prompt:'测试静态画面',referenceIds:[ref.id]};
  const preview=(await json(request(first,{method:'POST',body:{action:'preview',settings}}))).preview;
  assert.ok(preview,JSON.stringify(before));assert.equal(preview.references.length,1);
  assert.equal((await f.clicks()).length,0,'preflight consumed a generation');
  const submit={action:'submit',confirmed:true,digest:preview.digest,settings};
  const submitted=await Promise.all([request(first,{method:'POST',body:submit}),request(first,{method:'POST',body:submit})]);
  assert.equal(submitted.length,2);
  const done=await finalJob(client,preview.requestId,'complete');
  assert.equal((await f.clicks()).length,1);
  await travelRequest('/api/tasks/'+preview.requestId,{status:404});
  await travelRequest('/api/tasks/'+preview.requestId+'/actions',{method:'POST',body:{action:'job_retry_download',confirmed:true},status:404});
  assert.equal((await f.clicks()).length,1);
  assert.ok((await f.clicks())[0].names.includes(sha(src)+'.png'),'staging did not preserve reference digest');
  const previousDraft=await draft();
  assert.equal(previousDraft.draft.shots[0].source,null,'generation implicitly adopted into draft');
  assert.equal(previousDraft.draft.shots[0].prompt,'原创测试镜头');
  // The Workbench has its own environment/location: .studio/SQLite must not be readied here.
  await assert.rejects(stat(f.unused),{code:'ENOENT'});
  const port=Number(new URL(owner.url).port);
  await client.close();await owner.stop();
  // Local work (including editing) does not require MCP availability.
  await request('/api/projects');
  const offlineAssets=await json(request(path+'/assets'));assert.ok(offlineAssets.assets.some(a=>a.id===ref.id));
  assert.deepEqual(Buffer.from(await (await request('/media/'+ref.id)).arrayBuffer()),src);
  await request(path+'/timeline');
  const offline=await json(request(second));
  assert.equal(offline.preview,null);
  const nextDoc=previousDraft.draft;nextDoc.shots[1].duration=4;
  await request(path+'/storyboard-draft',{method:'PUT',body:{baseRevision:previousDraft.version,doc:nextDoc}});
  assert.equal((await draft()).draft.shots[1].duration,4);
  // A lost service cannot consume a second submission.
  await request(first,{method:'POST',body:submit,status:[409,503]});
  assert.equal((await f.clicks()).length,1);
  owner=await f.owner(port);
  client=await f.connect(owner.url);
  // Restart Workbench too, to prove both durable records are used instead of memory.
  await wb.stop();wb=await f.workbench(owner.url);request=http(wb.url);
  await finalJob(client,preview.requestId,'complete');
  const recovered=await until(async()=>{
    const v=await json(request(first));
    return v.records.find(r=>r.requestId===preview.requestId&&r.collect===true);
  },{label:'confirmed original receipt'});
  assert.equal(recovered.state,'complete');
  const collection={action:'collect',confirmed:true,requestId:preview.requestId};
  await request(second,{method:'POST',body:collection,status:[409]});
  const {asset}=await json(request(first,{method:'POST',body:collection}));
  const bytes=Buffer.from(await (await request('/media/'+asset.id)).arrayBuffer());
  assert.equal(asset.sha256,sha(bytes));assert.equal(asset.sha256,done.result.sha256);
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16),asset.width);assert.equal(bytes.readUInt32BE(20),asset.height);
  assert.deepEqual(asset.firstFrame,{shotId:shots[0].id,requestId:preview.requestId});
  const {asset:repeat}=await json(request(first,{method:'POST',body:collection}));
  assert.deepEqual(repeat,asset);
  assert.equal((await f.clicks()).length,1);
  assert.equal((await draft()).draft.shots[0].source,null,'collect implicitly changed draft');
  // A provider-side disconnect after the actual click is not an invitation to click again.
  const unknownSettings={prompt:'DISCONNECT_AFTER_CLICK',referenceIds:[]};
  const unknown=(await json(request(second,{method:'POST',body:{action:'preview',settings:unknownSettings}}))).preview;
  assert.ok(unknown);
  const original={action:'submit',confirmed:true,digest:unknown.digest,settings:unknownSettings};
  await request(second,{method:'POST',body:original});
  await finalJob(client,unknown.requestId,'uncertain');
  assert.equal((await f.clicks()).length,2);
  await client.close();await owner.stop();
  owner=await f.owner(port);
  client=await f.connect(owner.url);
  const uncertain=await finalJob(client,unknown.requestId,'uncertain');
  assert.equal(uncertain.job_id,unknown.requestId);
  const latest=await until(async()=>{
    const v=await json(request(second));
    return v.records.find(r=>r.requestId===unknown.requestId)?.state==='uncertain'?v:null;
  },{label:'uncertain task view'});
  assert.equal(latest.preview,null);
  await request(second,{method:'POST',body:original,status:[200,409,503]});
  assert.equal((await f.clicks()).length,2,'uncertain original ID was generated again');
  assert.equal((await draft()).draft.shots[1].duration,4);
});

test('MCP provider unavailable before click is blocked; a real isolated TTS receipt survives both services',async t=>{
  const f=await makeEnv(t);
  let owner=await f.owner(0,{FIXTURE_OPEN_FAIL:'1'}),client=await f.connect(owner.url);
  const port=Number(new URL(owner.url).port);
  const input={request_id:'blocked-before-provider-click',prompt:'未点击故障',session:'wire-blocked'};
  await tool(client,'draw',input);
  await finalJob(client,input.request_id,'blocked');
  assert.deepEqual(await f.clicks(),[]);
  await client.close();await owner.stop();
  owner=await f.owner(port);client=await f.connect(owner.url);
  await finalJob(client,input.request_id,'blocked');
  let wb=await f.workbench(owner.url),request=http(wb.url);
  const path='/api/projects/'+encodeURIComponent('第02期-旁白隔离'),narrations=path+'/narrations';
  await request('/api/projects',{method:'POST',body:{number:2,name:'旁白隔离'},status:201});
  let snap=await json(request(path+'/storyboard-draft',{status:404}));
  const narrationText='清晨雾起。';
  await request(path+'/storyboard-draft',{method:'PUT',body:{baseRevision:0,sources:snap.sources,
    doc:{projectId:'第02期-旁白隔离',warnings:snap.storyboard.warnings,shots:[],
      timeline:{authored:{narrationText}}}}});
  const preview=(await json(request(narrations))).preview;
  assert.ok(preview);assert.equal(preview.text,narrationText);assert.deepEqual(await f.clicks(),[]);
  const submit={action:'submit',confirmed:true,digest:preview.digest};
  await Promise.all([request(narrations,{method:'POST',body:submit}),request(narrations,{method:'POST',body:submit})]);
  const complete=await finalJob(client,preview.requestId,'complete');
  assert.equal(complete.result.format,'wav');
  assert.equal((await f.clicks()).length,1);assert.equal((await f.clicks())[0].input,narrationText);
  snap=await json(request(path+'/storyboard-draft'));
  snap.draft.timeline.authored.narrationText='修改后的旁白';
  await request(path+'/storyboard-draft',{method:'PUT',body:{baseRevision:snap.version,doc:snap.draft}});
  await client.close();await owner.stop();await wb.stop();
  owner=await f.owner(port);client=await f.connect(owner.url);
  wb=await f.workbench(owner.url);request=http(wb.url);
  await finalJob(client,preview.requestId,'complete');
  const record=(await json(request(narrations))).records.find(x=>x.requestId===preview.requestId);
  assert.equal(record?.collect,true);
  const {asset}=await json(request(narrations,{method:'POST',body:{action:'collect',confirmed:true,requestId:preview.requestId}}));
  const bytes=Buffer.from(await(await request('/media/'+asset.id)).arrayBuffer());
  assert.equal(sha(bytes),complete.result.sha256);
  assert.equal(asset.sha256,sha(bytes));assert.equal(bytes.subarray(0,4).toString(),'RIFF');
  assert.equal(bytes.subarray(8,12).toString(),'WAVE');
  const latest=await json(request(path+'/storyboard-draft'));
  assert.equal(latest.draft.timeline.authored.narrationText,'修改后的旁白');
  assert.equal(latest.draft.timeline.authored.audioClips,undefined);
  assert.equal((await f.clicks()).length,1);
});
