import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,truncate} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {createWorkbench} from '../backend/workbench.mjs';
import {offlineMcp} from './mcp-fixture.mjs';
const ff=process.env.FFMPEG||'ffmpeg';
const episode='第01期-preview';
const wav=(seconds,freq)=>{
  const rate=24000,n=seconds*rate,b=Buffer.alloc(44+2*n);b.write('RIFF');b.writeUInt32LE(b.length-8,4);
  b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
  b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);
  b.write('data',36);b.writeUInt32LE(n*2,40);
  for(let i=0;i<n;i++)b.writeInt16LE(Math.round(8000*Math.sin(2*Math.PI*freq*i/rate)),44+i*2);return b;
};
test('continuous playback HTTP: original/dirty, duration, pixel cuts and audio, cache, auth, cancel, range', {timeout:60_000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'wb-proxy-http-'));
 const ws=join(root,'alpha'),base=join(ws,episode,'制作'),assets=join(base,'assets');
 for(const s of ['alpha','beta']){
  await mkdir(join(root,s,episode,'制作','assets'),{recursive:true});
  await writeFile(join(root,s,'workspace.json'),JSON.stringify({schemaVersion:1,id:s,name:s}));
  await writeFile(join(root,s,'AGENTS.md'),'test');
 }
 execFileSync(ff,['-v','error','-f','lavfi','-i','color=red:s=108x192:r=24:d=1','-c:v','libx264','-pix_fmt','yuv420p',join(assets,'red.mp4')]);
 execFileSync(ff,['-v','error','-f','lavfi','-i','color=blue:s=108x192','-frames:v','1',join(assets,'blue.png')]);
 await writeFile(join(assets,'voice.wav'),wav(4,440));await writeFile(join(assets,'bgm.wav'),wav(2,880));
 const original=JSON.stringify({shots:[{id:'s1',start:0,end:1,source:'assets/red.mp4'},{id:'s2',start:1.5,end:3,source:'assets/blue.png'}],
  captions:[{start:2,end:4,text:'subtitle'}],voiceover:'assets/voice.wav',bgm:'assets/bgm.wav'});
 await writeFile(join(base,'project.json'),original);await writeFile(join(base,'draft.json'),original);
 const old=process.env.STUDIO_WORKBENCH_USERS;process.env.STUDIO_WORKBENCH_USERS=JSON.stringify({alice:'test-alice-password',bob:'test-bob-password'});
 let app;try{app=createWorkbench({workspacesRoot:root,port:0,mcp:offlineMcp});}finally{if(old===undefined)delete process.env.STUDIO_WORKBENCH_USERS;else process.env.STUDIO_WORKBENCH_USERS=old;}
 await app.start();t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
 const origin='http://127.0.0.1:'+app.server.address().port;
 const req=(path,init={})=>fetch(origin+path,{redirect:'manual',...init});
 const login=async(username)=>(await req('/auth/login',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams({username,password:'test-'+username+'-password',next:'/'})})).headers.get('set-cookie').split(';')[0];
 const cookie=await login('alice'),other=await login('bob'),p='a'.repeat(32),p2='b'.repeat(32),path='/api/projects/'+encodeURIComponent(episode);
 const suffix=(pb=p,workspace='alpha')=>'?workspace='+workspace+'&pb='+pb;
 const route=path+'/timeline-preview',headers={cookie,origin,'content-type':'application/json'};
 const draft=await (await req(path+'/storyboard-draft?workspace=alpha',{headers})).json();
 const input={mode:'original',baseRevision:0,sources:draft.sources,mute:{voice:false,bgm:false,sfx:false,video:true}};
 const start=async(body=input,pb=p)=>{const r=await req(route+suffix(pb),{method:'POST',headers,body:JSON.stringify(body)});return {status:r.status,value:await r.json()};};
 const ready=async(job,pb=p)=>{
  const start=performance.now();
  for(let i=0;i<100&&job.status!=='ready';i++){
   assert.ok(['queued','running'].includes(job.status),JSON.stringify(job));await sleep(40);
   const r=await req(route+'/'+job.id+suffix(pb),{headers});assert.equal(r.status,200);job=await r.json();
  }
  assert.equal(job.status,'ready');t.diagnostic('proxy ready in '+Math.round(performance.now()-start)+'ms');return job;
 };
 assert.equal((await req(route+suffix(),{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(input)})).status,401);
 const a=await start(),b=await start(input,p2);assert.ok([200,202].includes(a.status),JSON.stringify(a));assert.equal(a.value.id,b.value.id);
 const j=await ready(a.value);
 const r=await req(j.mediaUrl,{headers});assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'video/mp4');
 const data=Buffer.from(await r.arrayBuffer()),file=join(root,'preview.mp4');await writeFile(file,data);
 const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name,codec_type,duration,width,height','-of','json',file]));
 assert.equal(+probe.streams.find(s=>s.codec_type==='video').duration,4);
 assert.equal(+probe.streams.find(s=>s.codec_type==='audio').duration,4);
 assert.deepEqual(probe.streams.map(s=>s.codec_name),['h264','aac']);
 const frame=t=>execFileSync(ff,['-v','error','-ss',String(t),'-i',file,'-vf','scale=1:1','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
 assert.ok(frame(.5)[0]>180);assert.ok(frame(1.2).every(v=>v<20));assert.ok(frame(2)[2]>180);assert.ok(frame(3.5)[2]>180);
 const band=(freq,t,d)=>{const p=spawnSync(ff,['-v','info','-ss',String(t),'-t',String(d),'-i',file,'-af','bandpass=f='+freq+':width_type=h:w=80,volumedetect','-f','null','-'],{encoding:'utf8'});return +/mean_volume:\s*(-?[\d.]+) dB/.exec(p.stderr)[1];};
 assert.ok(band(440,3.1,.5)>-30,'postroll narration audible');assert.ok(band(880,.2,.5)>-30,'BGM audible');
 const range=await req(j.mediaUrl,{headers:{...headers,Range:'bytes=0-31'}});assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),data.subarray(0,32));
 assert.equal((await req(j.mediaUrl,{headers:{cookie:other}})).status,404);
 assert.equal((await req(route+'/'+j.id+'/media'+suffix(p,'beta'),{headers})).status,404);
 assert.equal((await req(j.mediaUrl,{headers:{...headers,Range:'bytes=999999999-'}})).status,416);
 assert.equal((await req(j.mediaUrl,{headers,method:'HEAD'})).headers.get('content-length'),String(data.length));
 assert.equal((await start()).status,200);
 const doc={projectId:episode,shots:draft.storyboard.shots,warnings:draft.storyboard.warnings,
  timeline:{clips:{s1:[{in:0,out:.5}]},authored:{audioClips:[{id:'tone',role:'sfx',assetId:Buffer.from(episode+'/制作/assets/voice.wav').toString('base64url'),start:3,sourceIn:0,sourceOut:1,gainDb:-6,fadeIn:.1,fadeOut:.1}]}}};
 const dirty={...input,mode:'draft',doc,mute:{...input.mute,voice:true,bgm:true}};
 const d=await start(dirty);assert.ok([200,202].includes(d.status),JSON.stringify(d));assert.notEqual(d.value.id,j.id);
 const dj=await ready(d.value);await writeFile(file,Buffer.from(await(await req(dj.mediaUrl,{headers})).arrayBuffer()));
 assert.ok(frame(.3)[0]>180&&frame(.8)[2]>180);assert.ok(band(440,.2,.5)<-45&&band(440,3.2,.5)>-39);
 const invalid=structuredClone(dirty);invalid.doc.shots[0].source='/private/secret.mp4';
 assert.equal((await start(invalid)).status,422);
 const cancelInput={...input,mute:{...input.mute,bgm:true}};
 const c=await start(cancelInput);assert.equal(c.status,202);
 const shared=await start(cancelInput,p2);assert.equal(shared.value.id,c.value.id);
 assert.equal((await req(route+'/'+c.value.id+suffix(),{method:'DELETE',headers})).status,200);
 assert.equal((await req(route+'/'+c.value.id+suffix(),{headers})).status,404);
 await ready(shared.value,p2); // first subscriber's cancellation must not abort a shared render
 const prior=await start({...input,mute:{...input.mute,sfx:true}});assert.equal(prior.value.id,j.id,'unheard empty sfx cannot invalidate a ready proxy');
 // Exercise real queue timeout through the same authenticated API; even a
 // process not yet started must terminate as timeout rather than success.
 const saved=process.env.STUDIO_WORKBENCH_USERS;delete process.env.STUDIO_WORKBENCH_USERS;
 const timingApp=createWorkbench({workspacesRoot:root,port:0,mcp:offlineMcp,timelinePreviewTimeoutMs:1});
 if(saved!==undefined)process.env.STUDIO_WORKBENCH_USERS=saved;
 try{
   await timingApp.start();const timingOrigin='http://127.0.0.1:'+timingApp.server.address().port;
   const timingHeaders={origin:timingOrigin,'content-type':'application/json'};
   const page=await(await fetch(timingOrigin+'/storyboard.html')).text();
   assert.match(page,/<meta name="workbench-build" content="[a-z0-9.-]+">/);
   const timed=await fetch(timingOrigin+route+suffix(),{method:'POST',headers:timingHeaders,body:JSON.stringify(input)});
   assert.equal(timed.status,202);let result=await timed.json();
   for(let i=0;i<40&&['queued','running'].includes(result.status);i++){await sleep(25);result=await (await fetch(timingOrigin+route+'/'+result.id+suffix())).json();}
   assert.equal(result.status,'failed');assert.equal(result.error.code,'PREVIEW_TIMEOUT');
 }finally{await timingApp.close();}
 // Original sources can be ordered differently than their start times.
 // The postroll needs the latest ending image, not the last array member.
 const reversed=JSON.parse(original);reversed.shots.reverse();
 await writeFile(join(base,'project.json'),JSON.stringify(reversed));await writeFile(join(base,'draft.json'),JSON.stringify(reversed));
 const reordered=await (await req(path+'/storyboard-draft?workspace=alpha',{headers})).json();
 const reverseJob=await ready((await start({...input,sources:reordered.sources})).value);
 await writeFile(file,Buffer.from(await(await req(reverseJob.mediaUrl,{headers})).arrayBuffer()));
 assert.ok(frame(3.5)[2]>180,'tail holds through narration even when last array member ends earlier');
 await writeFile(join(base,'project.json'),original);await writeFile(join(base,'draft.json'),original);
 await writeFile(join(assets,'red.mp4'),'broken-video-fixture');
 const bad=await start();assert.equal(bad.status,202);assert.notEqual(bad.value.id,j.id);
 let failed=bad.value;for(let i=0;i<80&&['queued','running'].includes(failed.status);i++){
   await sleep(50);failed=await (await req(route+'/'+failed.id+suffix(),{headers})).json();
 }
 assert.equal(failed.status,'ready');assert.ok(failed.warnings.includes('decode-picture'));
 await writeFile(file,Buffer.from(await(await req(failed.mediaUrl,{headers})).arrayBuffer()));
 assert.ok(frame(.5).every(v=>v<20)&&frame(2)[2]>180&&band(440,3.1,.5)>-30);
 assert.ok(!JSON.stringify(failed).includes('red.mp4'));
 await truncate(join(assets,'red.mp4'),2*1024*1024*1024+1);
 const large=await start();assert.equal(large.status,422);assert.equal(large.value.error.code,'PREVIEW_LIMIT');
 assert.equal(await readFile(join(base,'project.json'),'utf8'),original);
 assert.deepEqual((await readdir(base)).sort(),['assets','draft.json','project.json']);
});
