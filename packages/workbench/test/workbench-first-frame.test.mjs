// Actual HTTP + durable draft/store and local PNG; fake queue is the only upstream seam.
import {workbenchExecutor} from '@studio-relay/mcp/workbench-port';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,realpath,readFile,writeFile,rm,symlink,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PNG} from 'pngjs';
import {config} from '../../mcp/test/fixture.mjs';
import {resolveJobPlan} from '../../mcp/src/config.mjs';
import {createWorkbench} from '../server/workbench.mjs';
import {sha} from '../server/workbench-generation-ledger.mjs';

const shotId=id=>'shot-new-00000000-0000-4000-8000-00000000000'+id;
const pic=(r=100)=>{const p=new PNG({width:64,height:96});for(let i=0;i<p.data.length;i+=4)p.data.set([r,30,70,255],i);return PNG.sync.write(p);};
async function fixture(t){
 const root=await realpath(await mkdtemp(join(tmpdir(),'first-frame-http-'))),projectId='第01期-首帧',dir=join(root,projectId,'制作'),studio=join(root,'studio'),rows=new Map(),calls=[];
 await mkdir(join(dir,'assets'),{recursive:true});await mkdir(join(studio,'outputs'),{recursive:true});
 for(const name of ['draft','project','production'])await writeFile(join(dir,name+'.json'),JSON.stringify({shots:[],captions:[]}));
 await writeFile(join(dir,'assets/reference.png'),pic());
 const queue={config,studio:{root:studio},db:{get:id=>rows.get(id)},paused:new Map(),submit(kind,args){calls.push({kind,args});rows.set(args.request_id,{id:args.request_id,kind,state:'queued',args:JSON.stringify(args),plan:JSON.stringify(resolveJobPlan(config,kind,args))});}};
 let wb,origin,api;
 const start=async()=>{const old=process.env.STUDIO_WORKBENCH_WRITE;try{process.env.STUDIO_WORKBENCH_WRITE='1';wb=createWorkbench({projectsRoot:root,port:0,executor:workbenchExecutor(()=>f.queue),dbPath:join(root,'absent.sqlite')});}finally{if(old===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=old;}await wb.start();origin='http://127.0.0.1:'+wb.server.address().port;api=origin+'/api/projects/'+encodeURIComponent(projectId);};
 const f={root,dir,studio,projectId,rows,calls,queue,start,close:()=>wb.close(),request:(path,body,method='POST')=>fetch(api+path,{method:body===undefined?'GET':method,headers:{origin,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})};
 t.after(async()=>{await wb?.close();await rm(root,{recursive:true,force:true});});
 await start();const snap=await (await f.request('/storyboard-draft')).json();
 const doc={projectId,warnings:snap.storyboard.warnings,shots:['a','b'].map(id=>({id:shotId(id),draftAdded:true,source:null,start:0,end:0,duration:3,narration:'',prompt:'镜头运动',referenceIds:[],candidateIds:[],captionTexts:[],locked:false}))};
 const saved=await f.request('/storyboard-draft',{baseRevision:0,sources:snap.sources,doc},'PUT');assert.equal(saved.status,200,await saved.text());
 const path=id=>'/shots/'+shotId(id)+'/first-frame';
 f.get=async(id='a')=>{const r=await f.request(path(id));assert.equal(r.status,200);return r.json();};
 f.post=(body,id='a')=>f.request(path(id),body);
 f.media=id=>fetch(origin+'/media/'+id);
 f.draft=async()=> (await f.request('/storyboard-draft')).json();
 f.save=async fn=>{const d=await f.draft();fn(d.draft);return f.request('/storyboard-draft',{baseRevision:d.version,doc:d.draft},'PUT');};
 f.complete=async id=>{const bytes=pic(140),path=join(studio,'outputs',id+'.png');await writeFile(path,bytes);Object.assign(rows.get(id),{state:'complete',result:JSON.stringify({path,format:'png',bytes:bytes.length,sha256:sha(bytes),browserResult:{imageKey:sha(bytes)}})});return {bytes,path};};
 return f;
}
test('预览不消费独立首帧提示词，确认一次；重启只读、可信图收录及原镜绑定',async t=>{
 const f=await fixture(t),s=await f.get();assert.equal(s.preview.prompt,'镜头运动');assert.equal(f.calls.length,0);assert.ok(!(await readdir(f.dir)).includes('.workbench-first-frames'));
 const ref=s.referenceOptions.find(a=>a.name==='reference.png');
 const settings={prompt:'静态视觉首帧',referenceIds:[ref.id]};
 const pv=await f.post({action:'preview',settings});assert.equal(pv.status,200);const {preview}=await pv.json();
 assert.equal(preview.prompt,settings.prompt);assert.equal(preview.references.length,1);assert.equal(f.calls.length,0);
 assert.equal((await f.post({action:'preview',settings:{prompt:'外部',referenceIds:['../outside.png']}})).status,200);
 assert.equal((await f.post({action:'submit',confirmed:true,digest:preview.digest,settings:{...settings,prompt:'غير'}})).status,409);
 const submit={action:'submit',confirmed:true,digest:preview.digest,settings};
 assert.deepEqual((await Promise.all([f.post(submit),f.post(submit)])).map(r=>r.status),[200,200]);assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].kind,'draw');assert.equal(f.calls[0].args.prompt,settings.prompt);assert.match(f.calls[0].args.references[0],/^[a-f0-9]{64}\.png$/);
 assert.equal((await f.draft()).draft.shots[0].source,null);assert.equal((await f.draft()).draft.shots[0].prompt,'镜头运动');
 const {bytes,path}=await f.complete(preview.requestId);
 await f.close();await f.start();
 assert.equal((await f.get()).records[0].collect,true);assert.equal(f.calls.length,1);
 const collect={action:'collect',confirmed:true,requestId:preview.requestId};
 assert.equal((await f.post(collect,'b')).status,409);
 const corrupted=Buffer.from(bytes);corrupted[corrupted.length-1]^=1;await writeFile(path,corrupted);assert.equal((await f.post(collect)).status,409);await writeFile(path,bytes);
 const row=f.rows.get(preview.requestId),original=row.result;
 row.result=JSON.stringify({...JSON.parse(original),browserResult:{imageKey:'1'.repeat(64)}});
 assert.equal((await f.post(collect)).status,409);row.result=original;
 const resp=await f.post(collect);assert.equal(resp.status,200,await resp.text());const {asset}=await (await f.post(collect)).json();assert.equal(asset.sha256,sha(bytes));assert.equal(asset.width,64);assert.equal(asset.height,96);
 assert.deepEqual(asset.firstFrame,{shotId:shotId('a'),requestId:preview.requestId});
 const catalog=(await(await f.request('/assets')).json()).assets;
 assert.deepEqual(catalog.find(x=>x.id===asset.id).firstFrame,asset.firstFrame);
 assert.equal(catalog.find(x=>x.name==='reference.png').firstFrame,undefined);
 const media=await f.media(asset.id);assert.equal(media.status,200);assert.deepEqual(Buffer.from(await media.arrayBuffer()),bytes);
 assert.equal((await f.draft()).draft.shots[0].source,null);
 assert.equal((await f.save(d=>d.shots[1].source=asset.source)).status,400);
 assert.equal((await f.save(d=>d.shots[0].source=asset.source)).status,200);
 await writeFile(join(f.dir,asset.source),corrupted);assert.equal((await f.get()).records[0].asset,null);
 assert.equal((await f.save(d=>d.shots[0].narration='编辑')).status,400);
 assert.equal((await f.draft()).draft.shots[0].source,asset.source);assert.equal(f.calls.length,1);
});
test('无队列只读、确认边界不明/原号核对与锁；不自动重发',async t=>{
 const f=await fixture(t),q=f.queue;f.queue=null;assert.equal((await f.get()).preview,null);f.queue=q;
 const {preview}=await f.get(),submit={action:'submit',confirmed:true,digest:preview.digest};
 q.submit=()=>{f.calls.push('unknown');throw Error('lost ack');};
 assert.equal((await f.post(submit)).status,409);
 await f.close();await f.start();
 const r=await f.post(submit);assert.equal(r.status,200);assert.equal((await r.json()).record.state,'unverified');assert.equal(f.calls.length,1);
 const next={prompt:'新描述',referenceIds:[]},n=await f.post({action:'preview',settings:next});const p=await n.json();
 if(p.preview)assert.equal((await f.post({action:'submit',confirmed:true,digest:p.preview.digest,settings:next})).status,409);
 assert.equal(f.calls.length,1);
 assert.equal((await f.post({action:'abandon',confirmed:true,requestId:preview.requestId})).status,200);
 assert.equal((await f.get()).records[0].state,'abandoned');assert.equal(f.calls.length,1);
 assert.equal((await f.save(d=>d.shots[0].locked=true)).status,200);assert.equal((await f.get()).preview,null);
});
test('连续帧、尾帧及原视频描述均保留，只有显式绑定改来源',async t=>{
 const f=await fixture(t),previous='assets/continuous.png',tail='assets/tail.png';
 await writeFile(join(f.dir,previous),pic(20));await writeFile(join(f.dir,tail),pic(25));
 assert.equal((await f.save(doc=>{doc.shots[0].source=previous;doc.shots[0].referenceIds=[tail];})).status,200);
 const baseline=(await f.draft()).draft.shots[0],view=await f.get();
 assert.deepEqual(view.preview.references,[]); // no accidental tail upload
 const settings={prompt:'新的静态首帧',referenceIds:[view.referenceOptions.find(a=>a.name==='continuous.png').id]};
 const result=await f.post({action:'preview',settings}),{preview}=await result.json();
 const submit={action:'submit',confirmed:true,digest:preview.digest,settings};
 assert.equal((await f.post(submit)).status,200);assert.equal(f.calls[0].args.references.length,1);
 assert.deepEqual((await f.draft()).draft.shots[0],baseline);
 await f.complete(preview.requestId);
 const c=await f.post({action:'collect',confirmed:true,requestId:preview.requestId});const {asset}=await c.json();assert.equal(c.status,200);
 assert.deepEqual((await f.draft()).draft.shots[0],baseline);
 assert.equal((await f.save(d=>d.shots[0].source=asset.source)).status,200);
 const updated=(await f.draft()).draft.shots[0];assert.deepEqual(updated,{...baseline,source:asset.source});
 assert.deepEqual(await readFile(join(f.dir,previous)),pic(20));assert.deepEqual(await readFile(join(f.dir,tail)),pic(25));
});
test('读历史仍能收录但旧版本和锁镜不能绑定；伪造名/跨项目/软链均拒绝',async t=>{
 const f=await fixture(t),{preview}=await f.get();const submit={action:'submit',confirmed:true,digest:preview.digest};
 assert.equal(preview.cost,'unknown');
 assert.equal((await f.post(submit)).status,200);const {bytes,path}=await f.complete(preview.requestId);
 // A later edit is not the confirmed snapshot.
 assert.equal((await f.save(d=>d.shots[0].prompt='新编辑')).status,200);
 const c=await f.post({action:'collect',confirmed:true,requestId:preview.requestId});assert.equal(c.status,200);const {asset,record}=await c.json();assert.equal(record.current,false);
 assert.equal((await f.save(d=>d.shots[0].source=asset.source)).status,400);
 const history=await f.get();assert.equal(history.records[0].asset.id,asset.id);assert.equal(history.records[0].current,false);
 assert.deepEqual((await(await f.request('/assets')).json()).assets.find(a=>a.id===asset.id).firstFrame,{shotId:shotId('a'),requestId:preview.requestId});
 assert.equal((await f.save(d=>d.shots[0].locked=true)).status,200);
 assert.equal((await f.get()).preview,null);
 assert.equal((await f.post({action:'collect',confirmed:true,requestId:preview.requestId})).status,409);
 const name='wb-draw-'+'1'.repeat(64)+'.png',forged='assets/'+name;
 await writeFile(join(f.dir,forged),bytes);
 assert.equal((await f.save(d=>d.shots[1].source=forged)).status,400);
 assert.equal((await f.request('/assets')).status,200);
 const listed=await (await f.request('/assets')).json();assert.ok(!listed.assets.some(a=>a.name===name));
 await rm(join(f.dir,forged));await symlink(path,join(f.dir,forged));assert.equal((await f.save(d=>d.shots[1].source=forged)).status,400);
});
test('真实 queue double 保留普通 draw 元数据，专用首帧下载SHA；blocked 与 uncertain 严格区别',async t=>{
 const f=await fixture(t),{JobQueue}=await import('../../mcp/src/queue.mjs'),{launchDouble}=await import('../../mcp/test/double.mjs');
 let q=new JobQueue(f.studio,config,launchDouble);f.queue=q;
 try{
   q.submit('draw',{request_id:'ordinary',session:'ordinary',prompt:'ordinary asset',references:[]});await q.worker;
   assert.equal(q.db.get('ordinary').state,'complete');
   assert.equal(JSON.parse(q.db.get('ordinary').result).sha256,undefined);
   const settings={prompt:'首帧已确认下载',referenceIds:[]},p=(await(await f.post({action:'preview',settings})).json()).preview;
   assert.equal((await f.post({action:'submit',confirmed:true,digest:p.digest,settings})).status,200);
   await q.worker;const row=q.db.get(p.requestId),o=JSON.parse(row.result);
   assert.equal(row.state,'complete',row.error);assert.equal(o.sha256,sha(await readFile(o.path)));
   assert.match(o.browserResult.imageKey,/^[a-f0-9]{64}$/);
   // Existing queue states are directly surfaced, no invented failed/unknown mapping.
   q.db.set(p.requestId,'blocked',{});const b=(await f.get()).records.find(r=>r.requestId===p.requestId);assert.equal(b.state,'blocked');assert.equal(b.collect,false);assert.equal(b.canAbandon,false);
   const next={prompt:'下一个明确请求',referenceIds:[]};assert.ok((await (await f.post({action:'preview',settings:next})).json()).preview);
   q.db.set(p.requestId,'uncertain',{});const u=await f.get();assert.equal(u.records.find(r=>r.requestId===p.requestId).state,'uncertain');assert.equal(u.preview,null);assert.equal(u.records[0].canAbandon,false);
   assert.equal((await f.post({action:'abandon',confirmed:true,requestId:p.requestId})).status,409);
   assert.equal((await f.post({action:'submit',confirmed:true,digest:p.digest,settings})).status,200);
   const clicks=await readFile(join(f.studio,'clicks.jsonl'),'utf8');assert.equal(clicks.trim().split('\n').length,2);
 }finally{await q.close();}
});
test('实际 queue 的打开失败无点击为 blocked；生成点击后断线为 uncertain，不能再派发',async t=>{
 const f=await fixture(t),{JobQueue}=await import('../../mcp/src/queue.mjs'),{launchDouble}=await import('../../mcp/test/double.mjs');
 await writeFile(join(f.dir,'assets/continuous.png'),pic(21));await writeFile(join(f.dir,'assets/tail.png'),pic(22));
 assert.equal((await f.save(d=>{d.shots[0].source='assets/continuous.png';d.shots[0].referenceIds=['assets/tail.png'];})).status,200);
 const baseline=(await f.draft()).draft.shots[0];
 let failOpen=true;
 const q=new JobQueue(f.studio,config,home=>failOpen?Promise.reject(Error('fixture open failed')):launchDouble(home));f.queue=q;
 try{
   const p=(await f.get()).preview;assert.equal((await f.post({action:'submit',confirmed:true,digest:p.digest})).status,200);
   await q.worker;assert.equal(q.db.get(p.requestId).state,'blocked');
   assert.equal(await readFile(join(f.studio,'clicks.jsonl'),'utf8').catch(e=>e.code==='ENOENT'?'':Promise.reject(e)),'');
   assert.equal((await f.get()).records[0].state,'blocked');assert.deepEqual((await f.draft()).draft.shots[0],baseline);
   failOpen=false;
   const settings={prompt:'DISCONNECT_AFTER_CLICK',referenceIds:[]},n=(await(await f.post({action:'preview',settings})).json()).preview;
   assert.ok(n);assert.equal((await f.post({action:'submit',confirmed:true,digest:n.digest,settings})).status,200);
   await q.worker;const row=q.db.get(n.requestId);assert.equal(row.state,'uncertain',row.error);
   const view=await f.get();assert.equal(view.preview,null);assert.equal(view.records.find(r=>r.requestId===n.requestId).state,'uncertain');
   assert.equal((await f.post({action:'abandon',confirmed:true,requestId:n.requestId})).status,409);
   assert.equal((await f.post({action:'submit',confirmed:true,digest:n.digest,settings})).status,200);
   assert.equal((await readFile(join(f.studio,'clicks.jsonl'),'utf8')).trim().split('\n').length,1);assert.deepEqual((await f.draft()).draft.shots[0],baseline);
 }finally{await q.close();}
});
test('合法首帧进入真实成片；原素材被换内容后禁止导出和对外播放',async t=>{
 const f=await fixture(t),{preview}=await f.get();
 assert.equal((await f.post({action:'submit',confirmed:true,digest:preview.digest})).status,200);
 await f.complete(preview.requestId);
 const resp=await f.post({action:'collect',confirmed:true,requestId:preview.requestId});const {asset}=await resp.json();assert.equal(resp.status,200);
 assert.equal((await f.save(d=>{d.shots[0].source=asset.source;d.shots[1].source='assets/reference.png';})).status,200);
 const {exportTimeline,prepareRender}=await import('../server/workbench-render.mjs');
 const snapshot=await f.draft(),options={revision:snapshot.version,doc:snapshot.draft,sources:snapshot.sources};
 const out=await exportTimeline(f.root,f.projectId,options);assert.equal(out.duration,6);assert.equal(out.frames,144);
 const before=await readFile(join(f.root,f.projectId,out.file));
 await writeFile(join(f.dir,asset.source),pic(199));
 assert.equal((await f.media(asset.id)).status,404);
 await assert.rejects(prepareRender(f.root,f.projectId,options),e=>e.code==='LOCAL_RENDER_CONFLICT');
 const assets=await(await f.request('/assets')).json();assert.ok(!assets.assets.some(a=>a.id===asset.id));
 assert.deepEqual(await readFile(join(f.root,f.projectId,out.file)),before);
});
test('未核对的同镜 Flow 不容另起首帧，现有连续帧及视频配置不动',async t=>{
 const f=await fixture(t);
 assert.equal((await f.save(d=>d.shots[0].source='assets/reference.png')).status,200);
 const {version,draft,sources}=await f.draft(),shot=draft.shots[0],input={projectId:f.projectId,shotId:shot.id,revision:version,sources,args:{prompt:'连续视频',model:'Veo',aspect_ratio:'9:16',duration_seconds:3},frames:{},flowProject:'fixture'};
 const inputDigest=sha(JSON.stringify(input)),digest=sha(JSON.stringify({rootReal:f.root,inputDigest})),id='wb-flow-'+digest,args={request_id:id,...input.args};
 const entry={format:1,projectId:f.projectId,shotId:shot.id,revision:version,requestId:id,digest,inputDigest,inputs:input,args,argsDigest:sha(JSON.stringify(args)),createdAt:new Date().toISOString()};
 await mkdir(join(f.dir,'workbench-generations'));await writeFile(join(f.dir,'workbench-generations',id+'.json'),JSON.stringify(entry));
 const before=await f.get();assert.equal(before.preview,null);assert.match(before.reason,/视频任务/);
 for(const state of ['submitted','uncertain','download_queued']){
   f.rows.set(id,{id,kind:'flow_video',args:JSON.stringify(args),state});
   assert.equal((await f.get()).preview,null);assert.equal(f.calls.length,0);
 }
 f.rows.get(id).state='blocked';
 assert.ok((await f.get()).preview);assert.deepEqual((await f.draft()).draft.shots[0],shot);
 assert.equal(f.calls.length,0);
});
test('同名已绑定旧画面变化会使确认摘要及待采用候选失效，即使它不是参考图',async t=>{
 const f=await fixture(t),source='assets/reference.png';
 assert.equal((await f.save(d=>d.shots[0].source=source)).status,200);
 const {preview}=await f.get();assert.deepEqual(preview.references,[]);
 await writeFile(join(f.dir,source),pic(77));
 assert.equal((await f.post({action:'submit',confirmed:true,digest:preview.digest})).status,409);
 assert.equal(f.calls.length,0);
 const latest=(await f.get()).preview;
 assert.equal((await f.post({action:'submit',confirmed:true,digest:latest.digest})).status,200);
 await f.complete(latest.requestId);
 const out=await f.post({action:'collect',confirmed:true,requestId:latest.requestId});const {asset,record}=await out.json();assert.equal(record.current,true);
 await writeFile(join(f.dir,source),pic(78));
 assert.equal((await f.get()).records.find(x=>x.requestId===latest.requestId).current,false);
 assert.equal((await f.save(d=>d.shots[0].source=asset.source)).status,400);
 assert.equal((await f.draft()).draft.shots[0].source,source);
});
