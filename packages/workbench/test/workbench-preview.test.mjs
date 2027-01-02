import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkbench} from './workbench-fixture.mjs';

test('真实缩略图和代理保留原件、支持 Range、条件缓存与失效', async t=>{
  const root=await mkdtemp(join(tmpdir(),'preview-test-'));
  const project='第01期-测试/制作/assets';
  await mkdir(join(root,project),{recursive:true});
  const app=createWorkbench({projectsRoot:root,port:0});
  t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
  await app.start();
  const url=name=>'http://127.0.0.1:'+app.server.address().port+'/media/'+Buffer.from(project+'/'+name).toString('base64url');
  const path=join(root,project,'clip.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=1600x900:r=10:d=1','-c:v','libx264',path]);
  const original=await readFile(path);
  const pb='9'.repeat(32),proxy=url('clip.mp4')+'?preview=proxy&pb='+pb;
  const [a,b]=await Promise.all([fetch(proxy),fetch(proxy,{headers:{Range:'bytes=0-9'}})]);
  assert.equal(a.status,200);
  assert.equal(b.status,206);
  const bytes=Buffer.from(await a.arrayBuffer());
  assert.deepEqual(bytes.subarray(0,10),Buffer.from(await b.arrayBuffer()));
  assert.equal(execFileSync('ffprobe',['-v','error','-show_entries','stream=width,height','-of','csv=p=0','-i','pipe:0'],{input:bytes,encoding:'utf8'}).trim(),'1280,720');
  const headers={'If-None-Match':a.headers.get('etag')};
  assert.equal((await fetch(proxy,{headers})).status,304);
  const events=(await (await fetch('http://127.0.0.1:'+app.server.address().port+'/api/playback-diagnostics?pb='+pb)).json()).events;
  assert.deepEqual(events.filter(e=>e.type==='preview-cache').map(e=>e.state).sort(),['coalesced','hit','miss']);
  assert.equal(events.filter(e=>e.type==='preview-generation-ready').length,1,'Range/conditional requests share the existing single generation');
  const thumb=await fetch(url('clip.mp4')+'?preview=thumb');
  assert.equal(thumb.headers.get('content-type'),'image/jpeg');
  await writeFile(join(root,project,'frame.jpg'),Buffer.from(await thumb.arrayBuffer()));
  assert.equal((await fetch(url('frame.jpg')+'?preview=proxy')).status,200);
  assert.deepEqual(await readFile(path),original);
  assert.equal((await fetch(url('clip.mp4')+'?preview=bad')).status,400);
  await writeFile(path,'broken');
  assert.equal((await fetch(proxy,{headers})).status,503);
});

test('持久化缩略图缓存跨重启命中，且缩略图返回私有缓存头', async t=>{
  const root=await mkdtemp(join(tmpdir(),'preview-persist-'));
  const cacheDir=await mkdtemp(join(tmpdir(),'preview-cache-'));
  const project='第02期-持久缓存/制作/assets';
  await mkdir(join(root,project),{recursive:true});
  t.after(async()=>{await rm(root,{recursive:true,force:true});await rm(cacheDir,{recursive:true,force:true});});
  const path=join(root,project,'clip.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=640x360:r=10:d=1','-c:v','libx264',path]);
  const id=Buffer.from(project+'/clip.mp4').toString('base64url');

  const app1=createWorkbench({projectsRoot:root,previewCacheDir:cacheDir,port:0});
  await app1.start();
  const r1=await fetch('http://127.0.0.1:'+app1.server.address().port+'/media/'+id+'?preview=thumb');
  assert.equal(r1.status,200);
  assert.equal(r1.headers.get('content-type'),'image/jpeg');
  assert.match(r1.headers.get('cache-control')||'',/max-age=3600/);
  const firstBytes=Buffer.from(await r1.arrayBuffer());
  await app1.close();

  // Disable ffmpeg on second boot to prove disk cache hit without regeneration.
  const prevFfmpeg=process.env.FFMPEG;
  process.env.FFMPEG='/nonexistent-ffmpeg-binary';
  const app2=createWorkbench({projectsRoot:root,previewCacheDir:cacheDir,port:0});
  t.after(async()=>{
    if(prevFfmpeg===undefined)delete process.env.FFMPEG;else process.env.FFMPEG=prevFfmpeg;
    await app2.close();
  });
  await app2.start();
  const r2=await fetch('http://127.0.0.1:'+app2.server.address().port+'/media/'+id+'?preview=thumb');
  assert.equal(r2.status,200);
  assert.deepEqual(Buffer.from(await r2.arrayBuffer()),firstBytes);
});
