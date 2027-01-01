import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {mkdtemp,rm,readFile,writeFile,mkdir,readdir,symlink} from 'node:fs/promises';
import {execFileSync,spawnSync} from 'node:child_process';
import {PNG} from 'pngjs';
import {timelineProjection} from '../tools/workbench-timeline.mjs';
import {exportTimeline,makeRenderPlan} from '../tools/workbench-render.mjs';
import {assertTimelineLocks,buildTimeline,validateTimelineEdits} from '../web/timeline-model.mjs';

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
const hasKit=spawnSync('python3',['-V']).status===0 && spawnSync('ffprobe',['-version']).status===0 && (spawnSync(ff,['-hide_banner','-filters'],{encoding:'utf8'}).stdout??'').includes(' ass ');
const frame=(file,n)=>execFileSync(ff,['-v','error','-i',file,'-vf',`select=eq(n\\,${n}),crop=16:16:100:200,scale=1:1`,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
test('已保存的本地修订实际渲染：FFmpeg 分割、变换候选、字幕与最后一帧', {timeout:90000,skip:!hasKit&&'requires python3, ffprobe and FFmpeg with libass'},async t=>{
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
