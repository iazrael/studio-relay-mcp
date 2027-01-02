import {testFor} from './suite-profile.mjs';
const test=testFor('media');
import assert from 'node:assert/strict';
import {PNG} from 'pngjs';
import {createHash} from 'node:crypto';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,readdir,readFile,writeFile,rm,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as pause} from 'node:timers/promises';
import {createRenderJobs} from '../backend/workbench-render-jobs.mjs';
import {fileURLToPath} from 'node:url';

const sha=data=>createHash('sha256').update(data).digest('hex');
const meta=data=>({bytes:Buffer.byteLength(data),sha256:sha(data)});
const ff=process.env.FFMPEG??'ffmpeg';
const hasKit=spawnSync('python3',['-V']).status===0&&spawnSync('ffprobe',['-version']).status===0&&spawnSync(ff,['-hide_banner','-filters'],{encoding:'utf8'}).stdout?.includes(' ass ');
const skip=!hasKit&&'requires Python, FFmpeg with libass and ffprobe';
async function fixture(t,duration=1){
  const root=await mkdtemp(join(tmpdir(),'render-journal-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const id='第1期-本地成片',base=join(root,id,'制作');await mkdir(join(base,'assets'),{recursive:true});
  const png=new PNG({width:108,height:192});for(let i=0;i<png.data.length;i+=4)png.data.set([140,40,80,255],i);
  const art=PNG.sync.write(png);await writeFile(join(base,'assets','a.png'),art);
  const shot={id:'one',start:0,end:duration,duration,source:'assets/a.png'};
  const raw=JSON.stringify({shots:[shot],captions:[]});await writeFile(join(base,'draft.json'),raw);await writeFile(join(base,'project.json'),raw);
  const options={revision:1,preset:'standard',doc:{projectId:id,shots:[shot]},sources:{draft:meta(raw),project:meta(raw),production:null},candidateHashes:{'assets/a.png':sha(art)}};
  return {root,id,base,options,raw};
}
async function eventually(read,accept,max=40000){
  const deadline=Date.now()+max;
  while(Date.now()<deadline){const value=await read();if(accept(value))return value;await pause(40);}
  assert.fail('等待真实渲染状态超时');
}
test('正式档后台真实逐帧质检、独立输出、重启历史，以及候选与旧源预检',{skip,timeout:90000},async t=>{
  const {root,id,base,options,raw}=await fixture(t);
  const first=createRenderJobs({root});t.after(()=>first.close());
  assert.deepEqual(await first.list(id),[]);
  assert.equal((await readdir(base)).includes('renders'),false,'查看历史不能写工程');
  const spec=await first.preflight(id,options);assert.deepEqual([spec.width,spec.height,spec.fps,spec.duration,spec.assets],[1080,1920,30,1,1]);
  const job=await first.start(id,options);
  await assert.rejects(first.start(id,options),e=>e.code==='LOCAL_RENDER_BUSY');
  const competitor=createRenderJobs({root});t.after(()=>competitor.close());
  await assert.rejects(competitor.start(id,options),e=>e.code==='LOCAL_RENDER_BUSY');
  const done=await eventually(()=>first.get(id,job.id),j=>['completed','failed'].includes(j.status));
  assert.equal(done.status,'completed',JSON.stringify(done));assert.equal(done.result.frames,30);
  const film=join(root,id,done.result.file);
  const bytes=await readFile(film);assert.equal(sha(bytes),done.result.sha256);
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-count_frames','-show_entries','stream=width,height,avg_frame_rate,nb_read_frames','-of','json',film])).streams[0];
  assert.deepEqual([probe.width,probe.height,probe.avg_frame_rate,+probe.nb_read_frames],[1080,1920,'30/1',30]);
  assert.ok(done.result.report.reviewFrames>=1);
  const cuts=JSON.parse(await readFile(join(root,id,done.result.directory,'timeline-cuts.json')));
  assert.equal(cuts.renderId,job.id);assert.equal(cuts.inputs[0].sha256,options.candidateHashes['assets/a.png']);
  await first.close();
  const second=createRenderJobs({root});t.after(()=>second.close());
  assert.deepEqual(await second.get(id,job.id),done);
  const next=await second.start(id,{...options,preset:'preview'});
  const preview=await eventually(()=>second.get(id,next.id),j=>['completed','failed'].includes(j.status));
  assert.equal(preview.status,'completed',JSON.stringify(preview));
  assert.notEqual(preview.result.directory,done.result.directory);assert.equal(preview.result.frames,24);
  assert.deepEqual(await readFile(film),bytes);
  await assert.rejects(second.preflight(id,{...options,candidateHashes:{'assets/a.png':'0'.repeat(64)}}),e=>e.code==='LOCAL_RENDER_CONFLICT');
  await writeFile(join(base,'project.json'),raw+' ');
  await assert.rejects(second.start(id,options),e=>e.code==='LOCAL_RENDER_INVALID');
  assert.equal((await second.list(id)).length,2);
});
test('本机正在编码时只取消该任务，保留无关进程、旧片及中断终态',{skip,timeout:90000},async t=>{
  const {root,id,base,options}=await fixture(t,120);
  const manager=createRenderJobs({root});t.after(()=>manager.close());
  const sentinel=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore'});t.after(()=>sentinel.kill());
  const job=await manager.start(id,options);
  await eventually(()=>manager.get(id,job.id),j=>j.stage==='rendering');
  // The native encoding path has made its private output. It is not a fake renderer.
  await eventually(async()=>{
    const renderDir=join(base,'renders'),dirs=await readdir(renderDir);
    return Promise.all(dirs.filter(d=>d.startsWith('.render-')).map(async d=>{try{return await readdir(join(renderDir,d,'result'));}catch{return []}}));
  },items=>items.some(files=>files.includes('film.mp4')));
  const cancelled=await manager.cancel(id,job.id);
  assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.result,undefined);
  assert.equal(sentinel.exitCode,null);
  assert.deepEqual((await readdir(join(base,'renders'))).filter(n=>!n.startsWith('.jobs.json')),[]);
  const next=await manager.start(id,options);await manager.close();
  const reopened=createRenderJobs({root});t.after(()=>reopened.close());
  assert.equal((await reopened.get(id,next.id)).status,'interrupted');
  assert.equal((await reopened.get(id,job.id)).status,'cancelled');
  assert.equal((await reopened.list(id)).length,2);
});
test('服务非正常退出后读中断历史不写盘、不重试，明确启动才形成新记录',{skip,timeout:60000},async t=>{
  const {root,id,base,options}=await fixture(t);
  const module=new URL('../backend/workbench-render-jobs.mjs',import.meta.url).href;
  const source=`import {createRenderJobs} from ${JSON.stringify(module)};
const manager=createRenderJobs({root:${JSON.stringify(root)},renderTimeline:()=>new Promise(()=>{})});
const job=await manager.start(${JSON.stringify(id)},${JSON.stringify(options)});console.log(job.id);setInterval(()=>{},1000);`;
  const child=spawn(process.execPath,['--input-type=module','-e',source],{stdio:['ignore','pipe','pipe']});t.after(()=>child.kill());
  const renderId=await new Promise((resolve,reject)=>{
    child.stdout.once('data',data=>resolve(data.toString().trim()));
    child.once('exit',code=>reject(new Error('子服务退出 '+code)));
  });
  const manager=createRenderJobs({root});t.after(()=>manager.close());
  await assert.rejects(manager.start(id,options),e=>e.code==='LOCAL_RENDER_BUSY');
  await new Promise(resolve=>{child.once('exit',resolve);child.kill('SIGKILL');});
  const journal=join(base,'renders','.jobs.json'),db=await readFile(journal);
  assert.equal((await manager.get(id,renderId)).status,'interrupted');assert.deepEqual(await readFile(journal),db);
  const competitor=createRenderJobs({root});t.after(()=>competitor.close());
  const race=await Promise.allSettled([manager.start(id,options),competitor.start(id,options)]);
  assert.equal(race.filter(v=>v.status==='fulfilled').length,1);
  assert.equal(race.find(v=>v.status==='rejected').reason.code,'LOCAL_RENDER_BUSY');
  const fresh=race.find(v=>v.status==='fulfilled').value;
  const done=await eventually(()=>manager.get(id,fresh.id),j=>['completed','failed'].includes(j.status));
  assert.equal(done.status,'completed',JSON.stringify(done));assert.equal((await manager.list(id)).length,2);
  assert.equal((await manager.get(id,renderId)).status,'interrupted');
});

test('挂载断开时不新建日志、不丢历史，复联后仅明确启动新任务',{skip,timeout:30000},async t=>{
  const {root,id,base,options}=await fixture(t);
  let resume;
  const manager=createRenderJobs({root,renderTimeline:async(_root,_id,{onStage})=>{
    await new Promise(resolve=>{resume=resolve;});await onStage('rendering');throw Error('missing drive');
  }});
  t.after(()=>manager.close());
  const job=await manager.start(id,options);
  const offline=root+'-offline';await rename(root,offline);
  try{
    await assert.rejects(manager.list(id),{code:'ENOENT'});
    resume();await manager.close();
    assert.equal(manager.busy(id),false);
  }finally{await rename(offline,root);}
  const reopened=createRenderJobs({root});t.after(()=>reopened.close());
  const old=await readFile(join(base,'renders','.jobs.json'));
  assert.equal((await reopened.get(id,job.id)).status,'interrupted');
  assert.deepEqual(await readFile(join(base,'renders','.jobs.json')),old);
  const next=await reopened.start(id,options);
  await eventually(()=>reopened.get(id,next.id),j=>j.status==='completed'||j.status==='failed');
  assert.equal((await reopened.get(id,next.id)).status,'completed');
  assert.equal((await reopened.list(id)).length,2);
});
