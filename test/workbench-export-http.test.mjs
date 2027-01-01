// Exercise the real local HTTP entry and persisted draft. The injected renderer stands in only for ffmpeg.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbench } from '../tools/workbench.mjs';

const id = '第01期-验收';
async function fixture(t, {write = true, render} = {}) {
  const projects = await mkdtemp(join(tmpdir(), 'studio-export-route-'));
  t.after(() => rm(projects, {recursive: true, force: true}));
  const path = join(projects, id, '制作');
  await mkdir(path, {recursive: true});
  const source = {shots: [{id:'s1',source:'assets/sample.mp4',start:0,end:1}]};
  await writeFile(join(path, 'draft.json'), JSON.stringify(source));
  const old = process.env.STUDIO_WORKBENCH_WRITE;
  let app;
  try {
    process.env.STUDIO_WORKBENCH_WRITE = write ? '1' : '0';
    app = createWorkbench({projectsRoot:projects, port:0, renderTimeline:render});
  } finally {
    if (old === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
    else process.env.STUDIO_WORKBENCH_WRITE = old;
  }
  await app.start();
  t.after(() => app.close());
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const api = project => origin + '/api/projects/' + encodeURIComponent(project);
  const headers = {Origin:origin, 'Content-Type':'application/json'};
  const post = (payload = {baseRevision:1}, opts = {}) => fetch(api(opts.project || id) + '/export', {
    method:'POST', headers: opts.headers ?? headers,
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    signal: opts.signal,
  });
  const save = async () => {
    const url = api(id) + '/storyboard-draft';
    const snap = await (await fetch(url)).json();
    const doc = {projectId:id, shots:snap.storyboard.shots, warnings:snap.storyboard.warnings};
    const r = await fetch(url,{method:'PUT',headers,body:JSON.stringify({baseRevision:0, sources:snap.sources, doc})});
    assert.equal(r.status,200,await r.text());
    return doc;
  };
  return {app,projects,origin,api,headers,post,save,path};
}
test('export is an explicit, write-enabled, same-origin operation on a saved project revision', async t => {
  let calls = 0;
  const f = await fixture(t,{render(){calls++;}});
  assert.equal((await fetch(f.api(id) + '/export')).status,405);
  assert.equal((await f.post({}, {headers:{'Content-Type':'application/json'}})).status,403);
  assert.equal((await f.post({}, {headers:{...f.headers,Origin:'https://example.invalid'}})).status,403);
  assert.equal((await f.post({}, {headers:{...f.headers,'Content-Type':'text/plain'}})).status,415);
  for (const body of ['{', [], {}, {baseRevision:0}, {baseRevision:1.5}, {baseRevision:'1'}, {baseRevision:1,file:'film.mp4'}, {baseRevision:1,doc:{}}])
    assert.equal((await f.post(body)).status,400);
  assert.equal((await f.post(' '.repeat(4200))).status,413);
  assert.equal((await f.post(undefined,{project:'第99期-缺失'})).status,404);
  assert.equal((await f.post()).status,409);
  await f.save();
  assert.equal((await f.post({baseRevision:2})).status,409);
  await writeFile(join(f.path,'project.json'),JSON.stringify({changed:true}));
  assert.equal((await f.post()).status,409,'source drift blocks rendering');
  assert.equal(calls,0);
});
test('read-only server refuses export even with a same-origin request', async t => {
  const f = await fixture(t,{write:false});
  assert.equal((await f.post()).status,403);
});
test('render receives only the saved snapshot; the response links to a verified media file', async t => {
  let snapshot;
  const f = await fixture(t,{render:async(root, project, argument) => {
    snapshot = argument;
    const directory = '制作/renders/first', file = directory+'/film.mp4';
    await mkdir(join(root,project,directory),{recursive:true});
    await writeFile(join(root,project,file),'test movie bytes');
    return {revision:argument.revision,directory,file,duration:1,shots:1,captions:0,internal:'hidden'};
  }});
  const doc = await f.save();
  const saved = await (await fetch(f.api(id) + '/storyboard-draft')).json();
  const r = await f.post();
  const out = await r.json();
  assert.equal(r.status,200,JSON.stringify(out)); assert.deepEqual(snapshot,{revision:1,doc,sources:saved.sources});
  assert.match(snapshot.sources.draft.sha256,/^[0-9a-f]{64}$/);
  assert.equal(out.internal,undefined);
  assert.equal(out.revision,1);
  assert.match(out.mediaUrl,/^\/media\/[A-Za-z0-9_-]+$/);
  const media = await fetch(f.origin + out.mediaUrl);
  assert.equal(media.headers.get('Content-Type'),'video/mp4');
  assert.equal(await media.text(),'test movie bytes');
});
test('concurrent POST and graceful close do not start another renderer or release ownership early', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let calls = 0;
  const f = await fixture(t,{render:async() => {
    calls++; entered.resolve(); await release.promise; throw new Error('internal filesystem path');
  }});
  await f.save();
  const abort = new AbortController();
  const first = f.post(undefined, {signal:abort.signal});
  try {
    await Promise.race([entered.promise, first.then(r => {throw new Error('render did not start: '+r.status);})]);
    assert.equal((await f.post()).status,409);
    abort.abort();
    await assert.rejects(first, {name:'AbortError'});
    assert.equal((await f.post()).status,409,'disconnect does not cancel the local render');
    let closed = false;
    const closing = f.app.close().then(()=>{ closed = true; });
    await new Promise(done=>setTimeout(done,25));
    assert.equal(closed,false);
    release.resolve();
    await closing; assert.equal(calls,1);
  } finally { release.resolve(); await first.catch(()=>{}); }
});
test('an unsafe or nonexistent output never yields a media URL; a render error releases busy state', async t => {
  let count = 0;
  const f = await fixture(t,{render:async(root,project) => {
    const directory='制作/renders/render'+(++count),file=directory+'/film.mp4';
    await mkdir(join(root,project,directory),{recursive:true});
    if(count===1) await symlink(join(root,project,'制作/draft.json'),join(root,project,file));
    return {revision:1,directory,file,duration:1,shots:1,captions:0};
  }});
  await f.save();
  for (let i=0;i<2;i++) {const r=await f.post(); assert.equal(r.status,500); assert.equal((await r.json()).mediaUrl,undefined);}
  assert.equal(count,2);
});

test('render validation errors are actionable without echoing renderer paths', async t => {
  const f = await fixture(t, {render() {
    throw Object.assign(new Error('ffmpeg internal /home/secret/project'), {code:'LOCAL_RENDER_INVALID'});
  }});
  await f.save();
  const r = await f.post();
  assert.equal(r.status,422);
  const {error} = await r.json();
  assert.match(error,/素材/);
  assert.doesNotMatch(error,/secret/);
});

test('a second workbench cannot render while another instance holds the project draft lock', async t => {
  let renders = 0;
  const f = await fixture(t);
  await f.save();
  const old = process.env.STUDIO_WORKBENCH_WRITE;
  let other;
  try {
    process.env.STUDIO_WORKBENCH_WRITE = '1';
    other = createWorkbench({projectsRoot:f.projects, port:0, renderTimeline(){renders++;}});
  } finally {
    if (old === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
    else process.env.STUDIO_WORKBENCH_WRITE = old;
  }
  await other.start();
  t.after(() => other.close());
  const origin = 'http://127.0.0.1:' + other.server.address().port;
  const r = await fetch(origin + '/api/projects/' + encodeURIComponent(id) + '/export', {
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({baseRevision:1}),
  });
  assert.equal(r.status,409); assert.equal(renders,0);
});

test('a saved take pins its bytes: never hand a trusted replacement hash to the renderer', async t => {
  const {createHash}=await import('node:crypto');
  const {readFile}=await import('node:fs/promises');
  const digest=b=>createHash('sha256').update(b).digest('hex');
  const take='assets/alternate.mp4', chosen=Buffer.from('chosen take');
  const f=await fixture(t,{render:async(root,project,snapshot)=>{
    assert.equal(snapshot.candidateHashes?.[take],digest(chosen),'renderer receives the original revision\'s server-derived digest');
    const current=await readFile(join(root,project,'制作',take));
    if(digest(current)!==snapshot.candidateHashes[take]) throw Object.assign(new Error('do not echo private path'),{code:'LOCAL_RENDER_CONFLICT'});
    const directory='制作/renders/take',file=directory+'/film.mp4';
    await mkdir(join(root,project,directory),{recursive:true});
    await writeFile(join(root,project,file),chosen);
    return {revision:snapshot.revision,directory,file,duration:1,shots:1,captions:0};
  }});
  await mkdir(join(f.path,'assets'));
  await writeFile(join(f.path,take),chosen);
  await writeFile(join(f.path,'production.json'),JSON.stringify({videos:[{id:'B',shot:'s1',source:take}]}));
  const doc=await f.save();
  doc.shots[0].adoptedCandidate={id:'B',source:take};
  const update=await fetch(f.api(id)+'/storyboard-draft',{method:'PUT',headers:f.headers,body:JSON.stringify({baseRevision:1,doc})});
  assert.equal(update.status,200,await update.text());
  const saved=await f.post({baseRevision:2});
  assert.equal(saved.status,200,await saved.text());
  await writeFile(join(f.path,take),'replacement');
  const stale=await f.post({baseRevision:2});
  assert.equal(stale.status,409);
  const body=await stale.json();assert.match(body.error,/候选|重新核对/);assert.equal(body.mediaUrl,undefined);
  assert.doesNotMatch(body.error,/private path/);
});
