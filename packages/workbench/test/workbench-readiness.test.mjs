import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readProjectReadiness} from '../server/workbench-readiness.mjs';
import {sha} from '../server/workbench-generation-ledger.mjs';

async function fixture(t){
  const tmp=await mkdtemp(join(tmpdir(),'wb-readiness-'));
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  const rootReal=await realpath(tmp),projectId='第01期-测试',dir=join(rootReal,projectId,'制作');
  await mkdir(join(dir,'assets'),{recursive:true});
  const save=async(source,bytes=source)=>{await writeFile(join(dir,source),bytes);return sha(bytes);};
  await save('assets/old.mp4');await save('assets/frame.png');
  const base=(id,source)=>({id,source,start:0,end:4,duration:4,prompt:'测试',referenceIds:['assets/frame.png']});
  const snapshot={version:2,conflict:null,draft:{projectId,shots:[base('old','assets/old.mp4'),{...base('pending',null),draftAdded:true},{...base('empty',null),draftAdded:true,referenceIds:[]}]},storyboard:{candidates:[]}};
  return {dir,rootReal,projectId,snapshot,save,base};
}
test('旧镜头不需要新候选；真实引用齐全的空镜待生成，缺参考待准备',async t=>{
  const f=await fixture(t),r=await readProjectReadiness(f);
  assert.deepEqual(r.shots.map(s=>[s.shotId,s.state]),[['old','adopted'],['pending','generate'],['empty','prepare']]);
  assert.equal(r.counts.adopted,1);
  assert.equal(r.render.state,'not_ready');
});
test('候选只有实际文件和回执指纹吻合才待审；已采用的指纹失效不是成功',async t=>{
  const f=await fixture(t),h=await f.save('assets/new.mp4');
  const candidate={id:'c1',shotId:'pending',source:'assets/new.mp4',sha256:h};
  f.snapshot.storyboard.candidates=[candidate];
  let r=await readProjectReadiness(f);
  assert.equal(r.shots[1].state,'review');
  // Original source stays immutable: selected candidate is stored separately.
  f.snapshot.draft.shots[1].adoptedCandidate={id:candidate.id,source:candidate.source};
  f.snapshot.candidateHashes={[candidate.source]:h};
  r=await readProjectReadiness(f);assert.equal(r.shots[1].state,'adopted');
  await f.save(candidate.source,'replaced');
  r=await readProjectReadiness(f);assert.equal(r.shots[1].state,'unknown');
});
test('已确认的原号与 DB 行不一致、任务库缺失时不推断为新任务；在途与已完成未收录区分',async t=>{
  const f=await fixture(t);await mkdir(join(f.dir,'workbench-generations'));
  const args={prompt:'测试',model:'flow',duration_seconds:4};
  const inputs={projectId:f.projectId,shotId:'pending',revision:2,args};
  const inputDigest=sha(JSON.stringify(inputs)),digest=sha(JSON.stringify({rootReal:f.rootReal,inputDigest}));
  const requestId='wb-flow-'+digest,confirmed={request_id:requestId,...args};
  const rec={format:1,projectId:f.projectId,shotId:'pending',revision:2,requestId,digest,inputDigest,inputs,args:confirmed,argsDigest:sha(JSON.stringify(confirmed))};
  await writeFile(join(f.dir,'workbench-generations',requestId+'.json'),JSON.stringify(rec));
  let db;
  const get=()=>readProjectReadiness({...f,db});
  assert.equal((await get()).shots[1].state,'reconcile');
  let state='submitted',rowArgs=JSON.stringify(confirmed);
  db={prepare:()=>({get:id=>({id,kind:'flow_video',state,args:rowArgs})})};
  assert.equal((await get()).shots[1].state,'pending');
  state='complete';assert.equal((await get()).shots[1].state,'reconcile');
  rowArgs='{}';assert.equal((await get()).shots[1].state,'reconcile');
});
test('历史成片即使可访问也不能当作当前；相同版本无完整输出凭证为未知',async t=>{
  const f=await fixture(t);
  const r=await readProjectReadiness({...f,readRenderJobs:async()=>[{id:'past',revision:1,status:'completed'},{id:'unverified',revision:2,status:'completed',result:{file:'制作/renders/xx/film.mp4'}}]});
  assert.deepEqual(r.render.history.map(j=>[j.id,j.identity]),[['past','historical'],['unverified','unknown']]);
});
test('当前校样必须核对渲染清单、全部输入实际指纹及输出指纹，源被替换只剩历史',async t=>{
  const f=await fixture(t);
  f.snapshot.draft.shots=f.snapshot.draft.shots.slice(0,1);
  f.snapshot.writable={enabled:true};
  const raw=JSON.stringify({shots:f.snapshot.draft.shots});
  await f.save('project.json',raw);await f.save('draft.json',raw);
  f.snapshot.sources={project:{bytes:Buffer.byteLength(raw),sha256:sha(raw)},draft:{bytes:Buffer.byteLength(raw),sha256:sha(raw)},production:null};
  const {prepareRender}=await import('../server/workbench-render.mjs');
  const prep=await prepareRender(f.rootReal,f.projectId,{revision:2,doc:f.snapshot.draft,sources:f.snapshot.sources});
  await mkdir(join(f.dir,'renders','current'),{recursive:true});
  const film=await f.save('renders/current/film.mp4','render bytes');
  await f.save('renders/current/timeline.json',JSON.stringify(prep.plan.manifest));
  await f.save('renders/current/timeline-cuts.json',JSON.stringify({renderId:'render',revision:2,preset:'preview',inputs:[{source:'assets/old.mp4',sha256:sha('assets/old.mp4')}]}));
  const get=()=>readProjectReadiness({...f,readRenderJobs:async()=>[{id:'render',revision:2,preset:'preview',status:'completed',result:{file:'制作/renders/current/film.mp4',directory:'制作/renders/current',sha256:film}}]});
  assert.equal((await get()).proof.state,'current');
  await f.save('renders/current/film.mp4','new file');assert.equal((await get()).proof.state,'unknown');
  await f.save('renders/current/film.mp4','render bytes');await f.save('assets/old.mp4','new input');assert.equal((await get()).proof.state,'historical');
});
test('已通过候选不冒充采用，已采用但审片过期保持采用证据并列入待复核',async t=>{
  const f=await fixture(t),h=await f.save('assets/new.mp4');
  f.snapshot.storyboard.candidates=[{id:'c1',shotId:'pending',source:'assets/new.mp4',sha256:h}];
  const reviews={version:2,shots:[{shotId:'pending',media:[{candidateId:'c1',source:'assets/new.mp4',sha256:h,currentReview:{status:'approved'}}],effectiveReview:null}],history:[]};
  const get=()=>readProjectReadiness({...f,readReviews:async()=>reviews});
  let row=(await get()).shots[1];assert.equal(row.adopted,false);assert.equal(row.review,'passed');assert.equal(row.issues[0].label,'候选通过，待采用');
  f.snapshot.draft.shots[1].adoptedCandidate={id:'c1',source:'assets/new.mp4'};
  f.snapshot.candidateHashes={'assets/new.mp4':h};
  reviews.shots[0].media[0].currentReview=null;
  reviews.history=[{shotId:'pending',stale:true}];
  row=(await get()).shots[1];assert.equal(row.adopted,true);assert.equal(row.review,'stale');assert.equal(row.state,'review');
});
