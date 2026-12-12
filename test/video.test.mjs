import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { batch } from '../tools/flow-batch.mjs';

const ff=process.env.FFMPEG || (existsSync('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg')?'/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg':'ffmpeg');
const filters=spawnSync(ff,['-hide_banner','-filters'],{encoding:'utf8'}).stdout??'';
const kit=(...args)=>execFileSync('python3',['tools/videokit.py',...args],{encoding:'utf8',stdio:'pipe'});
function workspace(t) {
  const dir=mkdtempSync(join(tmpdir(),'video-kit-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return name=>join(dir,name);
}
function clip(path) {
  execFileSync(ff,['-v','error','-f','lavfi','-i','testsrc2=s=180x320:r=24:d=1','-c:v','libx264',path]);
}

test('批次中断后仅查询，跳过校验通过的素材，拒绝更换参数或损坏的素材',{skip:!filters},async t=>{
  const path=workspace(t), project=path('project.json');
  const shot={id:'one',source:'assets/take.mp4',flow:{request_id:'take',prompt:'one',model:'Lite',duration_seconds:8,aspect_ratio:'9:16'}};
  const save=()=>writeFileSync(project,JSON.stringify({shots:[shot]}));
  save();
  const calls=[];
  const run=()=>batch(project,async name=>{
    calls.push(name);
    if(name==='flow_video') return {job_id:'take',kind:'flow_video',status:'uncertain'};
    return {job_id:'take',kind:'flow_video',status:'complete',result:{path:path('source.mp4'),clip_id:'clip'}};
  },path('inputs'));
  await assert.rejects(run,/uncertain/);
  await assert.rejects(batch(project,async()=>({job_id:'take',kind:'flow_trim',status:'complete'}),path('inputs')),/任务身份/);
  clip(path('source.mp4'));
  await run();
  await run();
  assert.deepEqual(calls,['flow_video','job_status']);
  shot.flow.prompt='new';
  save();
  await assert.rejects(run,/参数有变化/);
  shot.flow.prompt='one';
  save();
  writeFileSync(path(shot.source),'damaged');
  await assert.rejects(run,/校验/);
});

test('原稿纠错、跨分钟字幕、无音轨、插帧、音画检查和防覆盖',{skip:!filters.includes(' ass ')||!filters.includes('minterpolate')},t=>{
  const path=workspace(t);
  kit('init',path('movie'));
  const video=path('movie/assets/shot-01.mp4'), voice=path('movie/assets/voice.wav');
  clip(video);
  execFileSync(ff,['-v','error','-f','lavfi','-i','sine=d=1',voice]);
  writeFileSync(path('words'),JSON.stringify({segments:[{words:[{word:'排支器官',start:0},{word:'呼吸',start:.5}]}]}));
  writeFileSync(path('text'),'排脂器官\n呼吸');
  const project=path('movie/edit.json');
  kit('align',path('text'),project,'--words',path('words'),'--voice',voice);
  const edit=JSON.parse(readFileSync(project));
  assert.equal(edit.captions[0].text,'排脂器官');
  assert.equal(edit.captions[0].end,.5);
  edit.voiceover='assets/voice.wav';
  edit.keywords=['呼吸'];
  edit.overlays=[{text:'84%',start:0,end:1}];
  writeFileSync(project,JSON.stringify(edit));
  const render=()=>kit('render',project,path('out'),'--preset','preview','--interpolate');
  const info=JSON.parse(render());
  assert.equal(info.video,1);
  assert.equal(info.width,720);
  assert.match(readFileSync(path('out/film.ass'),'utf8'),/84%/);
  assert.match(readFileSync(path('out/film.srt'),'utf8'),/00:00:00,500/);
  assert.throws(render,/FileExistsError/);
  assert.throws(()=>kit('validate',video,path('invalid')),/缺少音视频/);
  const result=execFileSync('python3',['-B','-c','from tools.videokit import stamp;print(stamp(61.253, True))'],{encoding:'utf8'});
  assert.equal(result.trim(),'00:01:01,253');
});

test('跨镜字幕按镜头切换位置，SRT 保留完整句子',t=>{
  const dir=workspace(t)('.');
  execFileSync('python3',['-B','-c',`from tools.videokit import subtitles
from pathlib import Path
import sys
subtitles(dict(shots=[dict(start=0,end=1),dict(start=1,end=2,subtitle_y=1200)],
               captions=[dict(start=.9,end=1.3,text='跨镜')]),Path(sys.argv[1]))`,dir]);
  const ass=readFileSync(join(dir,'film.ass'),'utf8');
  assert.match(ass,/0:00:01\.00,0:00:01\.30,.*1200/);
  assert.equal(readFileSync(join(dir,'film.srt'),'utf8').split('跨镜').length,2);
});

test('首帧副本保留原图，透明 PNG 禁止转 JPEG',{skip:!filters},async t=>{
  const path=workspace(t), project=path('project.json');
  const shot={source:'assets/frame.mp4',jpeg:true,flow:{request_id:'frame',start_frame:'ref.png',prompt:'go',model:'Lite',aspect_ratio:'9:16',duration_seconds:8}};
  writeFileSync(project,JSON.stringify({shots:[shot]}));
  const frame=fmt=>execFileSync(ff,['-v','error','-y','-f','lavfi','-i','color=s=64x64,format='+fmt,'-frames:v','1',path('ref.png')]);
  frame('rgba');
  await assert.rejects(batch(project,()=>assert.fail(),path('inputs')),/透明/);
  frame('rgb24');
  const data=readFileSync(path('ref.png'));
  let file;
  await assert.rejects(batch(project,async(name,args)=>{
    file=args.start_frame;
    return {job_id:'frame',kind:'flow_video',status:'blocked'};
  },path('inputs')),/blocked/);
  assert.match(file,/^[0-9a-f]{64}\.jpg$/);
  assert.equal(readFileSync(path('inputs/'+file)).readUInt16BE(),0xffd8);
  assert.deepEqual(data,readFileSync(path('ref.png')));
});
