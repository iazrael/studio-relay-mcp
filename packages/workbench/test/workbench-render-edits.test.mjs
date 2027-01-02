import {testFor} from './suite-profile.mjs';
const test=testFor('unit'), integrationTest=testFor('media');
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {mkdtemp,rm,readFile,writeFile,mkdir,readdir,symlink} from 'node:fs/promises';
import {execFileSync,spawnSync} from 'node:child_process';
import {PNG} from 'pngjs';
import {timelineProjection} from '../backend/workbench-timeline.mjs';
import {exportTimeline,makeRenderPlan} from '../backend/workbench-render.mjs';
import {assertTimelineLocks,buildTimeline,validateTimelineEdits} from '../shared/timeline-model.mjs';

test('镜头范围、分割、绑定字幕和绝对字幕源于一个模型，音轨延后不变速',()=>{
  const shots=[{id:'a',start:0,end:4,duration:5,source:'a.mp4'},{id:'b',start:4,end:8,duration:4,source:'b.mp4'}];
  const captions=[{start:0,end:4,text:'第一镜',shotId:'a'}, {start:4,end:8,text:'第二镜',shotId:'b'}, {start:3,end:6,text:'跨镜'}, {start:1,end:2,text:'覆盖',shotId:null}];
  const opts={shots,captions,voice:[{start:0,end:3}],mode:'draft'};
  let m=buildTimeline(opts);
  assert.deepEqual(m.captions.map(s=>[s.start,s.end]),[[0,5],[5,9],[3,6],[1,2]]);
  const edits={clips:{a:[{in:1,out:2},{in:2.5,out:4}]},audio:{voice:{muted:false,start:1}}};
  m=buildTimeline({...opts,edits});
  assert.deepEqual(m.picture.map(s=>[s.start,s.end]),[[0,1],[1,2.5],[2.5,6.5]]);
  assert.deepEqual(m.voice,[{start:1,end:4}]);
  assert.equal(m.captions[0].end,2.5);
  assert.deepEqual(buildTimeline({...opts,edits,mode:'original'}).voice,opts.voice);
  const locked={shots:[{...shots[0],locked:true},shots[1]]};
  assert.throws(()=>assertTimelineLocks(locked,{...locked,timeline:edits}),/锁定/);
  assert.throws(()=>validateTimelineEdits({clips:{a:[{in:-1,out:2}]}},shots),/入出点/);
});

const art=color=>{const img=new PNG({width:108,height:192});for(let p=0;p<img.data.length;p+=4){img.data.set([...color,255],p);}return PNG.sync.write(img)};
const ff=process.env.FFMPEG??(existsSync('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg')?'/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg':'ffmpeg');
const hasKit=process.env.STUDIO_TEST_PROFILE!=='unit' && spawnSync('python3',['-V']).status===0 && spawnSync('ffprobe',['-version']).status===0 && (spawnSync(ff,['-hide_banner','-filters'],{encoding:'utf8'}).stdout??'').includes(' ass ');
const frame=(file,n)=>execFileSync(ff,['-v','error','-i',file,'-vf',`select=eq(n\\,${n}),crop=16:16:100:200,scale=1:1`,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
integrationTest('已保存的本地修订实际渲染：FFmpeg 分割、变换候选、字幕与最后一帧', {timeout:90000,skip:!hasKit&&'requires python3, ffprobe and FFmpeg with libass'},async t=>{
  const root=await mkdtemp(join(tmpdir(),'wb-time-edits-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const projectId='第1期-测试',base=join(root,projectId,'制作'),assets=join(base,'assets');
  await mkdir(assets,{recursive:true});
  for(const [f,c] of [['r',[200,0,0]],['g',[0,190,0]],['b',[0,0,200]]])await writeFile(join(assets,f+'.png'),art(c));
  const shots=[{id:'a',start:0,end:1,duration:1,source:'assets/r.png'},{id:'b',start:1,end:2,duration:1,source:'assets/g.png'}];
  const original=JSON.stringify({shots:shots.map(s=>({...s,subtitle_y:1050})),captions:[{start:0,end:1,text:'A',shotId:'a'},{start:1,end:2,text:'B',shotId:'b',y:800}]});
  await writeFile(join(base,'draft.json'),original);await writeFile(join(base,'project.json'),original);
  const doc={projectId,shots:[{...shots[0],duration:2},{...shots[1],adoptedCandidate:{id:'picked',source:'assets/b.png'}}],timeline:{clips:{a:[{in:0,out:1},{in:1,out:2}]}}};
  const result=await exportTimeline(root,projectId,{revision:2,doc});
  const mp4=join(root,projectId,result.file),out=join(root,projectId,result.directory);
  assert.equal(result.shots,3);assert.equal(result.duration,3);
  const p=JSON.parse(execFileSync('ffprobe',['-v','error','-count_frames','-select_streams','v:0','-show_entries','stream=nb_read_frames,avg_frame_rate','-of','json',mp4]));
  assert.equal(+p.streams[0].nb_read_frames,72);assert.equal(p.streams[0].avg_frame_rate,'24/1');
  const prev=frame(mp4,47),next=frame(mp4,48);
  assert.ok(prev[0]>150 && prev[2]<20);assert.ok(next[2]>150 && next[0]<20);assert.equal(frame(mp4,71).length,3);
  assert.match(await readFile(join(out,'film.srt'),'utf8'),/00:00:02,000 --> 00:00:03,000/);
  const ass=await readFile(join(out,'film.ass'),'utf8');assert.ok(ass.includes('pos(540,1050)'));assert.ok(ass.includes('pos(540,800)'));
  assert.equal(await readFile(join(base,'draft.json'),'utf8'),original);
  await assert.rejects(exportTimeline(root,projectId,{revision:2,doc,candidateHashes:{'assets/b.png':'0'.repeat(64)}}),err=>err.code==='LOCAL_RENDER_CONFLICT');
  await symlink(join(assets,'r.png'),join(assets,'linked.png'));
  await assert.rejects(exportTimeline(root,projectId,{revision:3,doc:{...doc,shots:[{...shots[0],source:'assets/linked.png'},shots[1]],timeline:{}}}),/符号链接/);
  await assert.rejects(exportTimeline(root,projectId,{revision:4,doc:{...doc,shots:[{...shots[0],source:'assets/missing.mp4'},shots[1]],timeline:{}}}),err=>err.code==='LOCAL_RENDER_INVALID');
  await assert.rejects(exportTimeline(root,projectId,{revision:5,doc,sources:{draft:{bytes:3,sha256:'changed'}}}),err=>err.code==='LOCAL_RENDER_INVALID');
  assert.deepEqual(await readdir(join(base,'renders')),[result.directory.split('/').at(-1)]);
});


test('project-only 降级预览/渲染复用同一段源时间；旧整镜字幕不是随镜锚',()=>{
  const source={id:'base',start:0,end:4,source:'assets/b.mp4',source_in:2,source_out:5,hold_end:1,subtitle_y:1170};
  const project={shots:[source],captions:[{start:0,end:4,text:'绝对时间',y:840}]};
  const doc={projectId:'demo',shots:[{id:'base',start:0,end:4,duration:5,source:source.source}]};
  const projection=timelineProjection(undefined,project);
  const preview=buildTimeline({shots:doc.shots,captions:projection.captions,timing:projection.timing,mode:'draft'});
  const plan=makeRenderPlan({doc,project,projection});
  for(const k of ['source_in','source_out','hold_end','subtitle_y'])assert.equal(preview.picture[0][k],plan.manifest.shots[0][k]);
  assert.deepEqual(preview.captions,[{start:0,end:4,text:'绝对时间',y:840}]);
  assert.equal(plan.manifest.captions[0].y,840);
  assert.match(preview.notes[0],/绝对时间/);
});

integrationTest('视频裁剪实际读取源入点；延后的配音保持音高、前后静音', {timeout:90000,skip:!hasKit&&'requires native VideoKit'},async t=>{
  const root=await mkdtemp(join(tmpdir(),'wb-cut-clock-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const projectId='第2期-声画时钟',base=join(root,projectId,'制作'),assets=join(base,'assets');
  await mkdir(assets,{recursive:true});
  execFileSync(ff,['-v','error','-f','lavfi','-i','color=red:s=108x192:r=24:d=1','-f','lavfi','-i','color=blue:s=108x192:r=24:d=1','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0','-c:v','libx264','-pix_fmt','yuv420p',join(assets,'video.mp4')]);
  execFileSync(ff,['-v','error','-f','lavfi','-i','sine=frequency=440:duration=0.2',join(assets,'voice.wav')]);
  const source={id:'cutA',start:0,end:2,duration:2,source:'assets/video.mp4'};
  const p={shots:[source],captions:[],voiceover:'assets/voice.wav'};
  await writeFile(join(base,'draft.json'),JSON.stringify(p));await writeFile(join(base,'project.json'),JSON.stringify(p));
  const doc={projectId,shots:[source],timeline:{clips:{cutA:[{in:1,out:2}]},audio:{voice:{muted:false,start:.4}}}};
  const result=await exportTimeline(root,projectId,{revision:1,doc});
  const film=join(root,projectId,result.file);assert.equal(result.duration,1);
  const pix=frame(film,0);assert.ok(pix[2]>180 && pix[0]<50,'裁掉的红色前秒不出现在新片开头');
  const audio=execFileSync(ff,['-v','error','-i',film,'-vn','-ar','8000','-ac','1','-f','s16le','pipe:1']);
  const energy=(from,to)=>{let acc=0,sign=0;for(let i=from*8000|0;i<(to*8000|0);i++){const x=audio.readInt16LE(i*2);acc+=x*x;if(x>=0&&audio.readInt16LE(Math.max(0,i-1)*2)<0)sign++;}return [Math.sqrt(acc/((to-from)*8000)),sign/(to-from)];};
  assert.ok(energy(.1,.25)[0]<20);const [rms,hz]=energy(.42,.57);assert.ok(rms>400&&Math.abs(hz-440)<12,`信号 ${rms} RMS, ${hz} Hz`);assert.ok(energy(.72,.88)[0]<20);
});

const sampleCue={id:'cue-a',start:.5,end:1,text:'A',position:'top',style:{size:90,color:'yellow'}};
const sampleClip={id:'clip-a',role:'voice',assetId:'a123',start:.25,sourceIn:.3,sourceOut:.8,gainDb:-6,fadeIn:.1,fadeOut:.2};
test('作者轨是草稿绝对时间；独立素材 ID、字幕整轨替换、音频显式替换与锁',()=>{
  const shot={id:'s',source:'assets/a.png',start:0,end:2,duration:2};
  const a={id:'a123',kind:'audio',path:'制作/assets/a.wav',name:'a.wav',url:'/media/a123'};
  const caps=[{start:0,end:.25,text:'旧'}],voice=[{start:0,end:.6,url:'/old'}];
  const valid=authored=>validateTimelineEdits({authored},[shot]);
  const model=(authored,mode='draft',catalog=[a])=>buildTimeline({shots:[shot],assets:catalog,captions:caps,voice,mode,edits:valid(authored)});
  const authored={cues:[sampleCue],audioClips:[sampleClip],replaceLegacy:['voice']};
  const m=model(authored);
  assert.equal(m.captions.length,1);assert.equal(m.captions[0].y,360);
  assert.deepEqual(m.voice[0],{...sampleClip,end:.75,url:a.url,source:'assets/a.wav',text:a.name});
  assert.deepEqual(model({...authored,replaceLegacy:[]}).voice.map(x=>x.url),['/old',a.url]);
  assert.deepEqual(model({},'draft').captions,caps);
  assert.deepEqual(model({cues:[]}).captions,[]);
  assert.deepEqual(model(authored,'original').captions,caps);
  assert.deepEqual(model(authored,'original').voice,voice);
  assert.match(model(authored,'draft',[]).exportBlock,/音频素材/);
  assert.throws(()=>assertTimelineLocks({shots:[{...shot,locked:true}]},{shots:[shot],timeline:valid(authored)}),/解锁/);
  for(const cue of [{...sampleCue,position:'0px'}, {...sampleCue,style:{color:'__proto__'}},{...sampleCue,text:'A\\N'},{...sampleCue,text:'{bad}'}])
    assert.throws(()=>valid({cues:[cue]}));
  assert.throws(()=>valid({cues:[sampleCue,{...sampleCue,id:'b',start:.9}]}),/重叠/);
  for(const clip of [{...sampleClip,gainDb:Infinity},{...sampleClip,sourceOut:0},{...sampleClip,fadeIn:.6},{...sampleClip,assetId:'../a.wav'}])
    assert.throws(()=>valid({audioClips:[clip]}));
});

integrationTest('真实保存与解码：字幕切点/样式、同源多轨增益和渐变、撤换审计、资产边界', {timeout:90000,skip:!hasKit&&'requires native VideoKit'},async t=>{
  const {createWorkbench}=await import('../backend/workbench.mjs');
  const {offlineMcp}=await import('./mcp-fixture.mjs');
  const collection=await mkdtemp(join(tmpdir(),'wb-authored-')),root=join(collection,'science'),id='第1期-多轨',base=join(root,id,'制作');
  t.after(()=>rm(collection,{recursive:true,force:true}));
  await mkdir(root);
  await writeFile(join(root,'workspace.json'),JSON.stringify({schemaVersion:1,id:'science',name:'科普'}));
  await writeFile(join(root,'AGENTS.md'),'# 制作工作区\n');
  await mkdir(join(base,'assets'),{recursive:true});
  await writeFile(join(base,'assets/plain.png'),art([24,26,30]));
  const source=JSON.stringify({shots:[{id:'shotA',start:0,end:3,source:'assets/plain.png'}],captions:[{start:0,end:3,text:'LEGACY'}]});
  await writeFile(join(base,'draft.json'),source);
  const tone=join(base,'assets/tone.wav');
  // Single frequencies for DSP measurement, not a melody.
  execFileSync(ff,['-v','error','-f','lavfi','-i','sine=f=500:r=48000:d=1','-f','lavfi','-i','sine=f=1000:r=48000:d=1','-filter_complex','[0:a][1:a]concat=n=2:v=0:a=1',tone]);
  const prev=process.env.STUDIO_WORKBENCH_WRITE;
  let app;
  try{process.env.STUDIO_WORKBENCH_WRITE='1';app=createWorkbench({workspacesRoot:collection,port:0,mcp:offlineMcp});}
  finally{if(prev===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=prev;}
  await app.start();t.after(()=>app.close());
  const origin='http://127.0.0.1:'+app.server.address().port,api=origin+'/api/projects/'+encodeURIComponent(id);
  const scoped=path=>api+path+'?workspace=science';
  const req=(path,method,body)=>fetch(scoped(path),{method,headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const snapshot=await(await fetch(scoped('/storyboard-draft'))).json();
  const {assets}=await(await fetch(scoped('/assets'))).json();const assetId=assets.find(a=>a.kind==='audio').id;
  const clips=[
    {id:'v',role:'voice',assetId,start:.2,sourceIn:0,sourceOut:1,gainDb:0,fadeIn:.3,fadeOut:.3},
    {id:'b',role:'bgm',assetId,start:.7,sourceIn:1,sourceOut:2,gainDb:-6,fadeIn:0,fadeOut:0},
    {id:'e',role:'sfx',assetId,start:2,sourceIn:0,sourceOut:.4,gainDb:-6,fadeIn:0,fadeOut:0},
  ];
  const cues=[{...sampleCue,start:.5,end:1},{...sampleCue,id:'cue-b',text:'B',start:1,end:1.5,position:'bottom',style:{size:70,color:'cream'}}];
  const doc={...snapshot.storyboard,timeline:{authored:{cues,audioClips:clips,narrationText:'旁白',replaceLegacy:['voice','bgm']}}};
  delete doc.candidates;
  const put=(d,version=0)=>req('/storyboard-draft','PUT',{baseRevision:version,...(version?{}:{sources:snapshot.sources}),doc:d});
  const badClip=c=>({...doc,timeline:{authored:{audioClips:[{...clips[0],...c}]}}});
  assert.equal((await put(badClip({assetId:Buffer.from('第2期-其他/制作/assets/tone.wav').toString('base64url')}))).status,400);
  assert.equal((await put(badClip({sourceOut:2.1}))).status,400);
  const saved=await put(doc);assert.equal(saved.status,200,await saved.text());
  const reload=await (await fetch(scoped('/storyboard-draft'))).json();assert.deepEqual(reload.draft.timeline,doc.timeline);
  assert.equal((await put(doc)).status,409);
  const r=await req('/export','POST',{baseRevision:1});const res=await r.json();assert.equal(r.status,200,JSON.stringify(res));
  const result=res.result??res,file=join(root,id,result.file),dir=join(root,id,result.directory);
  const receipt=JSON.parse(await readFile(join(dir,'edit.json'),'utf8'));
  assert.deepEqual(receipt.inputs.filter(x=>x.track).map(x=>x.clip_id),['v','b','e']);
  // Standard and preview should differ only in encoding resolution and frame cadence.
  const standard=await exportTimeline(root,id,{revision:1,preset:'standard',doc:reload.draft,sources:reload.sources,audioHashes:reload.audioHashes});
  for(const [preset,fps,film] of [['preview',24,file],['standard',30,join(root,id,standard.file)]]){
    const pcm=execFileSync(ff,['-v','error','-i',film,'-vn','-ac','1','-ar','8000','-f','s16le','pipe:1']);
    function amp(t,hz){let a=0,b=0;const N=320;for(let i=0;i<N;i++){const x=pcm.readInt16LE((Math.round(t*8000)+i)*2),angle=2*Math.PI*i*hz/8000;a+=x*Math.cos(angle);b+=x*Math.sin(angle);}return 2*Math.hypot(a,b)/N;}
    const full=amp(.55,500),quiet=amp(2.15,500),db=20*Math.log10(quiet/full);
    t.diagnostic(preset+' 3 s / '+(3*fps)+' 帧；500Hz 实测增益 '+db.toFixed(2)+' dB；淡入 / 稳态 / 淡出振幅 '+[.24,.36,.55,.95,1.12].map(t=>Math.round(amp(t,500))).join(' / '));
    assert.ok(full>500&&Math.abs(db+6)<1,'实测设定 -6dB = '+db);
    assert.ok(amp(.24,500)<amp(.36,500)&&amp(.36,500)<full&&amp(.95,500)>amp(1.12,500),'淡入/淡出没有变成硬切');
    assert.ok(amp(.8,500)>500&&amp(.8,1000)>500,'跨角色的不同源窗同时可闻');
    assert.ok(amp(.1,500)<20&&amp(1.83,1000)<20&&amp(2.15,1000)<20,'区间外或错位源窗不得有声');
    const pixels=execFileSync(ff,['-v','error','-i',film,'-vf','scale=180:320,format=rgb24','-an','-f','rawvideo','pipe:1'],{maxBuffer:20e6});
    const count=(frame,y1,y2)=>{let n=0;for(let y=y1;y<y2;y++)for(let x=45;x<135;x++){const off=(frame*180*320+y*180+x)*3;if(pixels[off]>160&&pixels[off+1]>130)n++;}return n;};
    assert.equal(pixels.length,3*fps*180*320*3);
    assert.ok(count(fps/2-1,36,67)<3&&count(fps/2,36,67)>8&&count(fps-1,36,67)>8&&count(fps,36,67)<3,'上位字幕按半开时间切换');
    assert.ok(count(fps-1,240,279)<3&&count(fps,240,279)>5&&count(fps*1.5,240,279)<3,'下位字幕恰在相邻切点出现、消失');
  }
  assert.equal(await readFile(join(base,'draft.json'),'utf8'),source);
  const originalOutput=await readFile(file);
  await writeFile(tone,'changed');
  assert.equal((await put(doc,1)).status,409);
  const changed=await req('/export','POST',{baseRevision:1});assert.equal(changed.status,409,await changed.text());
  assert.deepEqual(await readFile(file),originalOutput);
});
