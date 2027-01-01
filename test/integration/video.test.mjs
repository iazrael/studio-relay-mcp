import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { batch } from '../../packages/mcp/tools/flow-batch.mjs';
import { artifactFingerprint, publishArtifact } from '../../packages/mcp/src/artifact.mjs';

const ff=process.env.FFMPEG || (existsSync('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg')?'/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg':'ffmpeg');
const filters=spawnSync(ff,['-hide_banner','-filters'],{encoding:'utf8'}).stdout??'';
const kit=(...args)=>execFileSync('python3',[fileURLToPath(new URL('../../packages/mcp/tools/videokit.py',import.meta.url)),...args],{encoding:'utf8',stdio:'pipe'});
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

test('flow-batch 支持 end_frame 校验与静帧图片源放行',{skip:!filters},async t=>{
  const path=workspace(t), project=path('project.json'), clipFile=path('clip.mp4');
  clip(clipFile);
  const mkImg=(name,color)=>execFileSync(ff,['-v','error','-y','-f','lavfi','-i',`color=${color}:s=64x64,format=rgb24`,'-frames:v','1',path(name)]);
  mkImg('start.png','red');
  mkImg('end.png','blue');
  mkImg('still.png','green');
  const shot={id:'s1',source:'assets/s1.mp4',jpeg:true,
    flow:{request_id:'s1',start_frame:'start.png',end_frame:'end.png',prompt:'go',model:'Lite',aspect_ratio:'9:16',duration_seconds:8}};
  writeFileSync(project,JSON.stringify({shots:[shot,{id:'s2',source:'still.png',end_source:'end.png'}]}));
  let sent;
  await batch(project,async(name,args)=>{
    sent=args;
    return {job_id:'s1',kind:'flow_video',status:'complete',result:{path:clipFile,clip_id:'c1'}};
  },path('inputs'));
  assert.match(sent.start_frame,/^[0-9a-f]{64}\.jpg$/);
  assert.match(sent.end_frame,/^[0-9a-f]{64}\.jpg$/);
  assert.notEqual(sent.start_frame,sent.end_frame);
  assert.ok(existsSync(path('inputs/'+sent.end_frame)));
  // 修改尾帧内容后应触发参数变化拦截；静帧 end_source 误填 mp4 拒绝
  mkImg('end.png','yellow');
  await assert.rejects(batch(project,()=>assert.fail(),path('inputs')),/参数有变化/);
  writeFileSync(project,JSON.stringify({shots:[{id:'s2',source:'still.png',end_source:'clip.mp4'}]}));
  await assert.rejects(batch(project,()=>assert.fail(),path('inputs')),/图片格式无效/);
});

test('videokit 支持单静帧缓推拉、双静帧叠化与动态镜尾帧定格 hold_end',{skip:!filters.includes(' ass ')},t=>{
  const path=workspace(t);
  kit('init',path('movie'));
  const imgA=path('movie/assets/a.png'), imgB=path('movie/assets/b.png'), vid=path('movie/assets/v.mp4'), voice=path('movie/assets/voice.wav');
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','color=red:s=180x320,format=rgb24','-frames:v','1',imgA]);
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','color=blue:s=180x320,format=rgb24','-frames:v','1',imgB]);
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','testsrc2=s=180x320:r=24:d=1','-f','lavfi','-i','sine=d=1',
    '-c:v','libx264','-c:a','aac',vid]);
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','sine=f=660:d=3.4',voice]);
  const project=path('movie/project.json'), base=JSON.parse(readFileSync(project));
  const shots=[
    {id:'dissolve',source:'assets/a.png',end_source:'assets/b.png',dissolve_at:0.4,dissolve_duration:0.2,
      motion:{zoom_start:1.0,zoom_end:1.04},start:0,end:1.0},
    {id:'still',source:'assets/b.png',motion:{zoom_start:1.05,zoom_end:1.0},start:1.0,end:2.0},
    {id:'hold',source:'assets/v.mp4',start:2.0,end:3.5,source_in:0,source_out:1.0,hold_end:0.5},
  ];
  writeFileSync(project,JSON.stringify({...base,target_lufs:-14,voiceover:'assets/voice.wav',shots}));
  const info=JSON.parse(kit('render',project,path('out'),'--preset','preview'));
  assert.ok(Math.abs(info.video-3.5)<=0.1);
  // 校验双静帧叠化：0.1s 偏红、0.85s 偏蓝
  const sample=sec=>execFileSync(ff,['-v','error','-ss',String(sec),'-i',path('out/film.mp4'),'-frames:v','1','-vf','scale=4:4','-pix_fmt','rgb24','-f','rawvideo','-']);
  const pEarly=sample(0.1), pLate=sample(0.85);
  assert.ok(pEarly[0]>150 && pEarly[2]<80,'叠化前应为红图 A');
  assert.ok(pLate[2]>150 && pLate[0]<80,'叠化后应为蓝图 B');
  // 校验 edit.json 记录了 end_source
  const edit=JSON.parse(readFileSync(path('out/edit.json'),'utf8'));
  assert.ok(edit.inputs.some(item=>item.id==='dissolve' && item.role==='end_source'));
  // 非法参数拒绝：单静帧配 dissolve_at 或 hold_end 过长
  writeFileSync(project,JSON.stringify({...base,target_lufs:-14,shots:[{id:'bad',source:'assets/a.png',dissolve_at:0.2,start:0,end:1}]}));
  assert.throws(()=>kit('render',project,path('bad1'),'--preset','preview'),/dissolve_at/);
  writeFileSync(project,JSON.stringify({...base,target_lufs:-14,shots:[{id:'bad',source:'assets/v.mp4',start:0,end:1,hold_end:0.95}]}));
  assert.throws(()=>kit('render',project,path('bad2'),'--preset','preview'),/尾帧定格过长/);
  writeFileSync(project,JSON.stringify({...base,target_lufs:-14,shots:[{id:'bad',source:'assets/a.png',end_source:null,start:0,end:1}]}));
  assert.throws(()=>kit('render',project,path('bad3'),'--preset','preview'),/end_source/);
});

test('videokit 支持透明图片与透明视频叠层',{skip:!filters.includes(' ass ')},t=>{
  const path=workspace(t);
  kit('init',path('movie'));
  const bg=path('movie/assets/bg.png'), badge=path('movie/assets/badge.png'), anim=path('movie/assets/anim.mov');
  // 蓝色底图
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','color=blue:s=180x320,format=rgb24','-frames:v','1',bg]);
  // 红色透明 PNG 叠层
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','color=red:s=200x200,format=rgba','-frames:v','1',badge]);
  // 绿色透明 MOV 叠层（RGBA PNG 编码）
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','color=green:s=200x200:r=24:d=1,format=rgba','-c:v','png',anim]);
  const project=path('movie/project.json'), base=JSON.parse(readFileSync(project));
  const shots=[{id:'s1',source:'assets/bg.png',start:0,end:2.0}];
  const overlays=[
    {source:'assets/badge.png',start:0.2,end:0.9,x:540,y:200,width:600,fade_in:0.1,fade_out:0.1},
    {source:'assets/anim.mov',start:1.0,end:1.9,x:540,y:200,width:600},
  ];
  writeFileSync(project,JSON.stringify({...base,shots,overlays}));
  const info=JSON.parse(kit('render',project,path('out'),'--preset','preview'));
  assert.ok(Math.abs(info.video-2.0)<=0.1);
  // 采样上方区域中心（720x1280 下的 x=360, y=260）
  const sampleTop=sec=>execFileSync(ff,['-v','error','-ss',String(sec),'-i',path('out/film.mp4'),'-frames:v','1','-vf','crop=8:8:356:256,scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
  const p0=sampleTop(0.05), p1=sampleTop(0.55), p2=sampleTop(1.45);
  assert.ok(p0[2]>150 && p0[0]<80,'0.05s 叠层未开始应为蓝底');
  assert.ok(p1[0]>150 && p1[2]<80,'0.55s PNG 叠层应偏红');
  assert.ok(p2[1]>100 && p2[0]<80,'1.45s MOV 叠层应偏绿');
  const edit=JSON.parse(readFileSync(path('out/edit.json'),'utf8'));
  assert.ok(edit.inputs.some(item=>item.overlay==='assets/badge.png'));
  assert.ok(edit.inputs.some(item=>item.overlay==='assets/anim.mov'));
  // 非法参数：同时指定 text 和 source
  writeFileSync(project,JSON.stringify({...base,shots,overlays:[{source:'assets/badge.png',text:'冲突',start:0,end:1}]}));
  assert.throws(()=>kit('render',project,path('bad'),'--preset','preview'),/不能同时指定|须且仅能指定/);
});

test('videokit 支持声明式三级科普卡片叠层（stat_compare / badge / corner_note）',{skip:!filters.includes(' ass ')},t=>{
  const path=workspace(t);
  kit('init',path('movie'));
  const bg=path('movie/assets/bg.png');
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','color=navy:s=360x640,format=rgb24','-frames:v','1',bg]);
  const project=path('movie/project.json'), base=JSON.parse(readFileSync(project));
  const shots=[{id:'s1',source:'assets/bg.png',start:0,end:2.4}];
  const captions=[{start:0.1,end:2.2,text:'底部口播字幕保持清晰'}];
  const overlays=[
    {start:0.1,end:1.1,y:210,card:{kind:'stat_compare',theme:'light',items:[
      {label:'东行',value:'12',unit:'h',accent:'mint'},
      {label:'西行',value:'14',unit:'h',accent:'warm'},
    ],note:'典型耗时示意'}},
    {start:1.2,end:2.3,y:215,card:{kind:'badge',theme:'dark',accent:'warm',title:'对流层顶 · 西风急流',subtitle:'130–250+ km/h',highlights:['西风急流']}},
    {start:0.1,end:2.3,card:{kind:'corner_note',theme:'dark',accent:'cool',text:'物理类比示意'}},
  ];
  writeFileSync(project,JSON.stringify({...base,size:62,shots,captions,overlays}));
  const info=JSON.parse(kit('render',project,path('out'),'--preset','preview'));
  assert.ok(Math.abs(info.video-2.4)<=0.1);
  const edit=JSON.parse(readFileSync(path('out/edit.json'),'utf8'));
  assert.equal(edit.cards.length,3);
  assert.equal(edit.inputs.filter(i=>i.overlay).length,0,'动态生成的 card 不应污染外部文件 inputs 列表');
  const px=execFileSync(ff,['-v','error','-ss','0.6','-i',path('out/film.mp4'),'-frames:v','1','-vf','crop=6:6:357:177,scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
  assert.ok(px[0]>160 && px[1]>160,'light 主题卡片区域亮度应显著高于 navy 背景');
});

test('videokit 支持确定性 sfx 拟音、bgm_drops 配乐急停与动态矢量卡片（progress_compare / number_roll）',{skip:!filters.includes(' ass ')},t=>{
  const path=workspace(t);
  kit('init',path('movie'));
  const bg=path('movie/assets/bg.png'), bgm=path('movie/assets/bgm.wav'), customSfx=path('movie/assets/bell.wav');
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','color=black:s=360x640,format=rgb24','-frames:v','1',bg]);
  // Constant 440Hz BGM across 3.0s so we can verify bgm_drops silences 1.0..1.8s
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','sine=f=440:d=3.0','-ac','2',bgm]);
  execFileSync(ff,['-v','error','-y','-f','lavfi','-i','sine=f=1760:d=0.12','-ac','2',customSfx]);
  const project=path('movie/project.json'), base=JSON.parse(readFileSync(project));
  const shots=[{id:'s1',source:'assets/bg.png',start:0,end:3.0}];
  const overlays=[
    {start:0.1,end:1.5,y:200,fade_in:0,fade_out:0,card:{
      kind:'progress_compare',theme:'dark',anim_seconds:0.7,
      items:[{label:'顺风',value:'1080',unit:'km/h',accent:'warm',ratio:0.95}],
    }},
    {start:1.6,end:2.9,y:200,fade_in:0,fade_out:0,card:{
      kind:'number_roll',theme:'light',accent:'mint',label:'自转速度',from_value:0,value:1450,unit:'km/h',anim_seconds:0.6,
    }},
  ];
  const sfx=[
    {at:0.15,preset:'pop',gain_db:-10},
    {at:2.20,source:'assets/bell.wav',gain_db:-8},
  ];
  const bgm_drops=[{start:1.05,end:1.75,gain_db:-96,fade:0.04}];
  writeFileSync(project,JSON.stringify({
    ...base,
    bgm:'assets/bgm.wav',
    bgm_db:-6,
    effects_db:-100,
    shots,
    overlays,
    sfx,
    bgm_drops,
  }));
  const info=JSON.parse(kit('render',project,path('out'),'--preset','preview'));
  assert.ok(Math.abs(info.video-3.0)<=0.1);
  const edit=JSON.parse(readFileSync(path('out/edit.json'),'utf8'));
  assert.equal(edit.cards.length,2);
  assert.equal(edit.cards[0].animated,true);
  assert.equal(edit.sfx.length,1,'内置 preset sfx 记录在 edit.sfx 中');
  assert.equal(edit.inputs.filter(i=>i.track==='sfx').length,1,'外部 source sfx 记录在 edit.inputs 中');
  assert.equal(edit.bgm_drops.length,1);

  // Check BGM drop energy: 0.6s (BGM active) vs 1.4s (inside -96dB drop with no sfx)
  const rmsAt=(start,dur)=>{
    const raw=execFileSync(ff,['-v','error','-ss',String(start),'-t',String(dur),'-i',path('out/film.mp4'),'-ac','1','-ar','16000','-f','s16le','-']);
    let sum=0;
    for(let i=0;i<raw.length;i+=2){const s=raw.readInt16LE(i)/32768;sum+=s*s;}
    return Math.sqrt(sum/Math.max(1,raw.length/2));
  };
  const rmsActive=rmsAt(0.55,0.25);
  const rmsDropped=rmsAt(1.30,0.25);
  assert.ok(rmsActive>0.02 && rmsDropped<rmsActive*0.05,`bgm_drops 应显著压低配乐: active=${rmsActive.toFixed(4)} dropped=${rmsDropped.toFixed(4)}`);

  // Check animated progress bar growth: right side of bar inside card at t=0.14s vs t=1.10s
  const barRightSum=sec=>{
    const buf=execFileSync(ff,['-v','error','-ss',String(sec),'-i',path('out/film.mp4'),'-frames:v','1','-vf','crop=60:24:460:160','-pix_fmt','rgb24','-f','rawvideo','-']);
    let total=0; for(const b of buf) total+=b; return total;
  };
  assert.notEqual(barRightSum(0.14),barRightSum(1.10),'动态进度条在动画初段与满态帧像素应有明显增长变化');
});
