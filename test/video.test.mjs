import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { batch } from '../tools/flow-batch.mjs';
import { artifactFingerprint, publishArtifact } from '../src/artifact.mjs';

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

test('初始化使用通用参数，保留显式预设并拒绝未知预设',t=>{
  const path=workspace(t);
  kit('init',path('base'));
  const base=JSON.parse(readFileSync(path('base/project.json')));
  assert.deepEqual(base,{shots:[],captions:[],overlays:[],keywords:[],size:86,bgm_db:-18,effects_db:-17});
  kit('init',path('custom'),'--style','travel');
  assert.deepEqual(JSON.parse(readFileSync(path('custom/project.json'))),{...base,size:72,bgm_db:-14,effects_db:-9});
  assert.throws(()=>kit('init',path('invalid'),'--style','unknown'),/invalid choice/);
  assert.equal(existsSync(path('invalid')),false);
});

test('首次入库核对 MCP 指纹，拒绝可解码但内容不符的视频',{skip:!filters},async t=>{
  const path=workspace(t), project=path('project.json'), source=path('source.mp4');
  clip(source);
  const flow={request_id:'take',prompt:'one',model:'Lite',duration_seconds:8,aspect_ratio:'9:16'};
  writeFileSync(project,JSON.stringify({shots:[{source:'assets/take.mp4',flow}]}));
  const run=sha256=>batch(project,async()=>({job_id:'take',kind:'flow_video',status:'complete',
    result:{path:source,clip_id:'clip',sha256}}),path('inputs'));
  await assert.rejects(run('0'.repeat(64)),/指纹/);
  assert.equal(existsSync(path('assets/take.mp4')),false);
  assert.equal(JSON.parse(readFileSync(path('jobs/take.json'))).sha256,undefined);
  await run((await artifactFingerprint(source)).sha256);
  assert.deepEqual(readFileSync(path('assets/take.mp4')),readFileSync(source));
});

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

test('跨镜字幕按镜头切换位置，SRT 保留完整句子',{skip:!filters.includes(' ass ')},t=>{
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

test('出点超出源长三帧内取到源尾并留记录，更远的问题一次列全且不留空目录',{skip:!filters.includes(' ass ')},t=>{
  const path=workspace(t);
  kit('init',path('movie'));
  for(const name of ['a','b','c'])
    execFileSync(ff,['-v','error','-f','lavfi','-i','color=s=180x320:r=24:d=1','-f','lavfi','-i','sine=d=1',
      '-c:v','libx264','-c:a','aac',path(`movie/assets/${name}.mp4`)]);
  const project=path('movie/project.json'),edit=JSON.parse(readFileSync(project));
  const shot=(id,start,end,range={})=>({id,source:`assets/${id}.mp4`,start,end,...range});
  const save=shots=>writeFileSync(project,JSON.stringify({...edit,shots}));
  save([shot('a',0,1),shot('b',1,2,{source_in:0,source_out:1.03})]);
  const info=JSON.parse(kit('render',project,path('out'),'--preset','preview'));
  assert.deepEqual(info.source_out_trimmed,[{id:'b',source_out:1.03,used:1}]);
  save([shot('a',0,1),shot('b',1,2,{source_in:0,source_out:1.5}),shot('c',2,3,{source_out:2})]);
  assert.throws(()=>kit('render',project,path('bad')),error=>{
    assert.match(error.stderr,/assets\/b\.mp4：b 源出点 1\.5 超过源长 1\.000 秒/);
    assert.match(error.stderr,/assets\/c\.mp4：c 源出点 2 超过源长 1\.000 秒/);
    return true;
  });
  assert.equal(existsSync(path('bad')),false);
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

test('水印按平台分层，相同种子复现轨迹并避开字幕',{skip:!filters.includes(' ass ')},t=>{
  const path=workspace(t), source=path('film.mp4'), config=path('marks.json');
  clip(source);
  writeFileSync(path('film.ass'), 'Dialogue: 0,0:00:00.00,0:00:01.00,Main,,0,0,0,,{\\pos(540,800)}字幕');
  writeFileSync(config,JSON.stringify({wechat:{name:'账号',id:'@账号'},other:{name:'Other',moving_opacity:0}}));
  const exportMarks=(dir,...args)=>kit('watermark',source,path(dir),'--config',config,...args);
  exportMarks('batch','--all');
  const seed=readFileSync(path('batch/seed.txt'),'utf8').trim();
  exportMarks('preview','--platform','wechat','--preview','--seed',seed);
  const script=readFileSync(path('batch/wechat.ass'),'utf8');
  assert.equal(script,readFileSync(path('preview/wechat.ass'),'utf8'));
  assert.match(script,/@账号/);
  const moves=[...script.matchAll(/\\move\((\d+),(\d+),(\d+),(\d+)\)/g)];
  assert.equal(moves.length,10);
  for (const [,x,y,nx,ny] of moves) {
    assert.ok(+x>=220 && +nx<=860 && +y>=400 && +ny<=580);
  }
  const repeat=()=>kit('watermark',source,'--config',config,'--platform','wechat').trim();
  const first=repeat(), second=repeat();
  assert.ok(first!==second && existsSync(first) && existsSync(second));
  const track=file=>readFileSync(file.replace(/mp4$/,'ass'),'utf8');
  assert.notEqual(track(first),track(second));
  assert.doesNotMatch(readFileSync(path('batch/other.ass'),'utf8'),/\\move/);
  assert.ok(existsSync(path('preview/wechat.jpg')));
  assert.equal(JSON.parse(kit('probe',path('batch/wechat.mp4'))).width,180);
  assert.throws(()=>exportMarks('batch','--all'),/FileExistsError/);
  assert.throws(()=>exportMarks('bad','--platform','unknown'),/未配置/);
  writeFileSync(config,JSON.stringify({wechat:{name:'bad{tag}',id:'id'}}));
  assert.throws(()=>exportMarks('bad','--all'),/有效字符/);
  assert.ok(!existsSync(path('bad')));
});

test('透明品牌图替代固定名称，移动层使用独立平台 ID',{skip:!filters.includes(' ass ')},t=>{
  const path=workspace(t), config=path('profiles.json');
  execFileSync(ff,['-v','error','-f','lavfi','-i','color=black:s=180x320:r=24:d=1',path('film.mp4')]);
  writeFileSync(config,JSON.stringify({demo:{logo:'brand.png',name:'固定名称',id:'@channel'}}));
  const render=(dir,...args)=>kit('watermark',path('film.mp4'),path(dir),'--config',config,'--all',...args);
  assert.throws(()=>render('out'),/需要 PNG/);
  execFileSync(ff,['-v','error','-f','lavfi','-i','color=orange@0.8:s=180x60,format=rgba','-frames:v','1',path('brand.png')]);
  render('out');
  render('preview','--preview');
  const script=readFileSync(path('out/demo.ass'),'utf8');
  const frame=execFileSync(ff,['-v','error','-i',path('out/demo.mp4'),'-frames:v','1','-pix_fmt','gray','-f','rawvideo','-']);
  assert.ok(frame[10*180+145]>40 && frame[10*180+35]<10,'右上角应有 Logo，左上角留空');
  assert.match(script,/@channel/);
  assert.doesNotMatch(script,/固定名称/);
  assert.equal(JSON.parse(kit('probe',path('out/demo.mp4'))).video,1);
  assert.ok(existsSync(path('preview/demo.jpg')));

  const profile={logo:'brand.png',id:'@channel'};
  const corners={'top-left':10*180+35,'top-right':10*180+145,'bottom-left':310*180+35,'bottom-right':310*180+145};
  const profiles={demo:profile};
  for (const logo_position of Object.keys(corners)) profiles[logo_position]={...profile,logo_position};
  writeFileSync(config,JSON.stringify(profiles));
  render('corners');
  assert.ok(!existsSync(path('corners/top-right.mp4')));
  for (const corner of Object.keys(corners)) {
    const file=path('corners/'+(corner==='top-right'?'demo':corner)+'.mp4');
    const pixels=execFileSync(ff,['-v','error','-i',file,'-frames:v','1','-pix_fmt','gray','-f','rawvideo','-']);
    for (const [key,index] of Object.entries(corners)) assert.equal(pixels[index]>40,key===corner);
  }
  writeFileSync(config,JSON.stringify({demo:{...profile,logo_position:'middle'}}));
  assert.throws(()=>render('invalid'),/logo_position/);
  assert.ok(!existsSync(path('invalid')));
});

test('批量仅合并相同水印，保留同 ID 不同文案及单平台导出',{skip:!filters.includes(' ass ')},t=>{
  const path=workspace(t), source=path('film.mp4'), config=path('marks.json');
  clip(source);
  writeFileSync(config,JSON.stringify({
    first:{name:'A',id:'@same'},second:{name:'B',id:'@same'},third:{name:'A',id:'@other'},
    identical:{name:'A',id:'@same'}
  }));
  kit('watermark',source,path('batch'),'--config',config,'--all');
  assert.ok(existsSync(path('batch/first.mp4')) && existsSync(path('batch/third.mp4')));
  assert.ok(existsSync(path('batch/second.mp4')));
  assert.ok(!existsSync(path('batch/identical.mp4')));
  kit('watermark',source,path('single'),'--config',config,'--platform','second');
  assert.ok(existsSync(path('single/second.mp4')));
});

test('曲线跨多次转向及短尾段保持时间、位置和透明度连续',()=>{
  const script=execFileSync('python3',['-B','-c',
    "from tools.videokit import moving_watermark; print(*moving_watermark('ID',.18,480,32.03,42),sep='\\n')"
  ],{encoding:'utf8'});
  let last, time='0:00:00.00';
  const levels=new Set();
  for (const line of script.trim().split('\n')) {
    const [,start,end]=line.split(',');
    assert.equal(start,time);
    assert.ok(end>start);
    time=end;
    const [,x,y,nx,ny,a,b]=line.match(/\\move\((\d+),(\d+),(\d+),(\d+)\)\\alpha&H(..)&\\t\(\\alpha&H(..)&\)/);
    if (last) assert.deepEqual([x,y,a],last);
    last=[nx,ny,b];
    assert.ok(+nx>=220 && +nx<=860 && +ny>=400 && +ny<=480);
    assert.ok(parseInt(b,16)>=199 && parseInt(b,16)<=219);
    levels.add(b);
  }
  assert.equal(time,'0:00:32.03');
  assert.ok(levels.size>1);
});


test('真实 MP4 补取落盘另存，指纹相同且可完整解码',{skip:!filters},async t=>{
  const path=workspace(t), original=path('original.mp4'), damaged=path('delivery.mp4');
  clip(original);
  const expected=await artifactFingerprint(original,{mp4:true});
  const data=readFileSync(original);
  const partial=data.subarray(0,-16);
  writeFileSync(damaged,partial);
  assert.equal(await artifactFingerprint(damaged,{mp4:true}),null);
  const restored=await publishArtifact(original,damaged,{mp4:true,recovery:expected});
  assert.deepEqual(await artifactFingerprint(restored.path,{mp4:true}),expected);
  assert.deepEqual(readFileSync(damaged),partial);
  execFileSync(ff,['-v','error','-xerror','-i',restored.path,'-f','null','-']);
});

test('视频批次只计算新提交，已完成镜头不占下一批名额',{skip:!filters},async t=>{
  const path=workspace(t), project=path('project.json'), source=path('clip.mp4');
  clip(source);
  const shots=['a','b'].map(id=>({id,source:'assets/'+id+'.mp4',
    flow:{request_id:id,prompt:id,model:'Lite',duration_seconds:8,aspect_ratio:'9:16'}}));
  writeFileSync(project,JSON.stringify({shots}));
  const calls=[];
  const run=()=>batch(project,async(name,args)=>{
    calls.push(args.request_id);
    return {job_id:args.request_id,kind:'flow_video',status:'complete',result:{path:source,clip_id:args.request_id}};
  },path('inputs'),1);
  assert.equal((await run()).paused,true);
  assert.deepEqual(calls,['a']);
  assert.equal(existsSync(path('jobs/b.json')),false);
  await run();
  assert.deepEqual(calls,['a','b']);
});

test('视频批次支持 --cooldown-ms 参数与零间隔/正间隔多镜执行',{skip:!filters},async t=>{
  const path=workspace(t), project=path('project.json'), source=path('clip.mp4');
  clip(source);
  const shots=['c1','c2'].map(id=>({id,source:'assets/'+id+'.mp4',
    flow:{request_id:id,prompt:id,model:'Lite',duration_seconds:8,aspect_ratio:'9:16'}}));
  writeFileSync(project,JSON.stringify({shots}));
  const calls=[];
  const start=Date.now();
  await batch(project,async(name,args)=>{
    calls.push(args.request_id);
    return {job_id:args.request_id,kind:'flow_video',status:'complete',result:{path:source,clip_id:args.request_id}};
  },path('inputs'),Infinity,0);
  assert.deepEqual(calls,['c1','c2']);
  assert.ok(Date.now()-start<5000,'cooldownMs=0 should not sleep 12-20s');

  const path3=workspace(t),project3=path3('project.json');
  writeFileSync(project3,JSON.stringify({shots}));
  const t3=Date.now();
  await batch(project3,async(name,args)=>({job_id:args.request_id,kind:'flow_video',status:'complete',result:{path:source,clip_id:args.request_id}}),path3('inputs'));
  assert.ok(Date.now()-t3<5000,'the default cooldown should not sleep');

  const path2=workspace(t), project2=path2('project.json');
  writeFileSync(project2,JSON.stringify({shots}));
  const t2=Date.now();
  await batch(project2,async(name,args)=>({job_id:args.request_id,kind:'flow_video',status:'complete',result:{path:source,clip_id:args.request_id}}),path2('inputs'),Infinity,80);
  assert.ok(Date.now()-t2>=65,'cooldownMs=80 should delay second submission');
});
