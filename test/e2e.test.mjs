import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, readdir, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { png, wav, taggedMp3 } from './fixture.mjs';
import { recipe, generationTimeout } from '../src/config.mjs';
import { config as fixtureConfig } from './fixture.mjs';
import { audioFormat } from '../src/audio.mjs';

const entry=fileURLToPath(new URL('./start.mjs',import.meta.url));
let root, client;
const clients=[];
async function start(home,extra={}) {
  let serial=0;
  const pending=new Map();
  const child=spawn(process.execPath,[entry],{stdio:['pipe','pipe','pipe'],env:{...process.env,STUDIO_HOME:home,...extra}});
  let stderr='';
  child.stderr.on('data',b=>{stderr+=b;});
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{
    const m=JSON.parse(line);
    pending.get(m.id)?.(m);
  });
  const ended=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  async function call(method,params) {
    const id=++serial;
    const result=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(new Error(method+' timed out: '+stderr));},15000);
      pending.set(id,m=>{clearTimeout(timer);pending.delete(id);resolve(m);});
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    });
    assert.equal(result.error,undefined);
    return result.result;
  }
  async function close() {
    if (child.exitCode===null&&child.signalCode===null) child.kill('SIGTERM');
    const result=await ended; assert.equal(result.code,0,stderr);
  }
  const c={close,call,tool:(name,args)=>call('tools/call',{name,arguments:args})};
  clients.push(c);
  const init=await call('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}});
  assert.equal(init.serverInfo.name,'ai-studio-web-mcp');
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  return c;
}
const status=async (c,id)=>(await c.tool('job_status',{request_id:id})).structuredContent;
async function wait(c,id,want) {
  for (let n=0;n<220;n++) {
    const s=await status(c,id);
    if (s.status===want) return s;
    if (['complete','blocked','uncertain'].includes(s.status)) assert.fail(JSON.stringify(s));
    await sleep(60);
  }
  assert.fail('状态未到达：'+id+' '+want);
}
async function clicks(home=root) {
  return (await readFile(join(home,'clicks.jsonl'),'utf8').catch(e=>e.code==='ENOENT'?'':Promise.reject(e))).trim().split('\n').filter(Boolean).map(JSON.parse);
}
const ask=(c,id,session,prompt)=>c.tool('discuss',{request_id:id,session,prompt});

before(async()=>{
  root=await mkdtemp(join(tmpdir(),'studio-test-'));
  client=await start(root);
});
after(async()=>{
  try { for (const c of clients) await c.close(); }
  finally { if (root) await rm(root,{recursive:true,force:true}); }
});

test('MCP 枚举、两个会话隔离、同编号只点击一次',async()=>{
  const {tools}=await client.call('tools/list');
  assert.deepEqual(tools.map(t=>t.name),['discuss','draw','tts','lyria','job_status']);
  assert.equal((await client.tool('tts',{request_id:'blank-speech',text:'  '})).isError,true);
  assert.equal((await client.tool('lyria',{request_id:'invalid-music',prompt:'test',references:['ref.png']})).isError,true);
  assert.equal((await ask(client,'a1','alpha','a-first')).structuredContent.status,'queued');
  await ask(client,'a1','alpha','a-first');
  assert.equal((await ask(client,'a1','alpha','different')).isError,true);
  await ask(client,'b1','beta','b-first');
  await ask(client,'a2','alpha','a-second');
  assert.equal((await wait(client,'b1','complete')).result.text,'preview 1: b-first');
  assert.equal((await wait(client,'a2','complete')).result.text,'preview 2: a-first | a-second');
  assert.deepEqual((await clicks()).map(c=>c.input),['a-first','b-first','a-second']);
});

test('参考图进入正确轮次，产物下载到本地而不是返回旧图',async()=>{
  await mkdir(join(root,'inputs'),{recursive:true});
  await writeFile(join(root,'inputs','ref.png'),Buffer.from(png,'base64'));
  await client.tool('draw',{request_id:'d1',prompt:'drawing',references:['ref.png']});
  const {result}=await wait(client,'d1','complete');
  assert.equal(result.format,'png');
  assert.equal(await readFile(result.path,'base64'),png);
  assert.deepEqual((await clicks()).at(-1),{input:'drawing',names:['ref.png']});
});

test('不会上传 inputs 外的软链接',async()=>{
  await writeFile(join(root,'private.png'),Buffer.from(png,'base64'));
  await symlink(join(root,'private.png'),join(root,'inputs','link.png'));
  await client.tool('draw',{request_id:'d2',prompt:'bad-reference',references:['link.png']});
  assert.match((await wait(client,'d2','blocked')).error,/软链接/);
  assert.equal((await clicks()).some(c=>c.input==='bad-reference'),false);
});

test('点击后断开，重启不重放；已完成的对话仍可续聊',async()=>{
  await ask(client,'cut','cutroom','CUT_AFTER_CLICK');
  for(let n=0;n<150 && !(await clicks()).some(c=>c.input==='CUT_AFTER_CLICK');n++) await sleep(60);
  assert.equal((await clicks()).filter(c=>c.input==='CUT_AFTER_CLICK').length,1);
  await client.close();
  client=await start(root);
  assert.equal((await status(client,'cut')).status,'uncertain');
  assert.equal((await ask(client,'cut','cutroom','CUT_AFTER_CLICK')).structuredContent.status,'uncertain');
  await ask(client,'a3','alpha','a-third');
  assert.equal((await wait(client,'a3','complete')).result.text,'preview 3: a-first | a-second | a-third');
  assert.equal((await clicks()).filter(c=>c.input==='CUT_AFTER_CLICK').length,1);
});

test('模型不正确则不点击',async()=>{
  const wrong=join(root,'wrong');
  const c=await start(wrong,{FIXTURE_WRONG_MODEL:'1'});
  await ask(c,'wrong','wrong','do not submit');
  assert.match((await wait(c,'wrong','blocked')).error,/指定模型/);
  assert.deepEqual(await clicks(wrong),[]);
});

test('Neon High 排除思考节点，返回临时回复并拒绝误续聊', {skip:process.env.TEST_BROWSER!=='1'}, async()=>{
  const home=join(root,'neon');
  let c=await start(home,{FIXTURE_NEON:'1'});
  await ask(c,'n1','temporary','portrait');
  const {result}=await wait(c,'n1','complete');
  assert.equal(result.model,'Gemini 4 Neon');
  assert.equal(result.thinkingLevel,'High');
  assert.equal(result.text,'preview 1: portrait');
  assert.equal(result.resumable,false);
  assert.ok(result.timings_ms.generate>=0);
  await c.close();
  c=await start(home,{FIXTURE_NEON:'1'});
  assert.deepEqual((await ask(c,'n1','temporary','portrait')).structuredContent.result,result);
  await ask(c,'n2','temporary','续聊');
  assert.match((await wait(c,'n2','blocked')).error,/使用新的会话名/);
  await ask(c,'n3','denied','PERMISSION_DENIED');
  assert.match((await wait(c,'n3','uncertain')).error,/等待生成：模型请求被拒绝/);
  await ask(c,'n4','saved-neon','SAVED_NEON');
  assert.equal((await wait(c,'n4','complete')).result.resumable,true);
  await ask(c,'n5','saved-neon','saved continuation');
  assert.equal((await wait(c,'n5','complete')).result.text,'preview 2: SAVED_NEON | saved continuation');
  assert.deepEqual((await clicks(home)).map(c=>c.input),['portrait','PERMISSION_DENIED','SAVED_NEON','saved continuation']);
});

test('TTS 与 Lyria 下载本轮音频并拒绝格式错误的文件', async()=>{
  const request={request_id:'speech1',text:'你好，欢迎来到江南。'};
  await client.tool('tts',request);
  await client.tool('tts',request);
  await client.tool('lyria',{request_id:'music1',prompt:'soft rain percussion'});
  const {result:speech}=await wait(client,'speech1','complete');
  const {result:music}=await wait(client,'music1','complete');
  assert.equal(speech.model,'Gemini 3.8 Flash TTS');
  assert.equal(speech.format,'wav');
  assert.equal(music.model,'Lyria 3.5');
  assert.equal(music.format,'mp3');
  assert.equal((await readFile(speech.path)).toString('ascii',8,12),'WAVE');
  const downloaded=await readFile(music.path);
  assert.equal(downloaded.toString('ascii',0,3),'ID3');
  assert.equal(downloaded[8202],255);
  await client.tool('tts',{request_id:'speech2',text:'BAD_AUDIO'});
  assert.match((await wait(client,'speech2','uncertain')).error,/下载产物：文件不是可识别的 WAV 或 MP3/);
  assert.deepEqual((await clicks()).slice(-3).map(row=>row.input),[request.text,'soft rain percussion','BAD_AUDIO']);
});

test('坏音频不完成，下载超时清理半成品且不堵下一单', {skip:process.env.TEST_BROWSER==='1'}, async()=>{
  const home=join(root,'audio-recovery');
  const c=await start(home,{FIXTURE_FAST_DOWNLOAD:'1'});
  await c.tool('lyria',{request_id:'truncated',prompt:'TRUNCATED_MP3'});
  assert.match((await wait(c,'truncated','uncertain')).error,/音频数据不完整/);
  const stalled={request_id:'stalled',text:'STALL_DOWNLOAD'};
  await c.tool('tts',stalled);
  await c.tool('tts',{request_id:'next-speech',text:'next speech'});
  assert.match((await wait(c,'stalled','uncertain')).error,/下载传输超时/);
  assert.equal((await c.tool('tts',stalled)).structuredContent.status,'uncertain');
  assert.equal((await wait(c,'next-speech','complete')).result.format,'wav');
  assert.equal((await readFile(join(home,'cancellations.log'),'utf8')).trim(),'STALL_DOWNLOAD');
  assert.deepEqual(await readdir(join(home,'outputs')),['next-speech.wav']);
  assert.deepEqual((await clicks(home)).map(row=>row.input),['TRUNCATED_MP3','STALL_DOWNLOAD','next speech']);
});

test('Chrome 在点击后断开，原请求不重发，下一单重新连接', {skip:process.env.TEST_BROWSER==='1'}, async()=>{
  const home=join(root,'chrome-recovery');
  const c=await start(home);
  const request={request_id:'disconnected',prompt:'DISCONNECT_AFTER_CLICK'};
  await c.tool('lyria',request);
  assert.match((await wait(c,'disconnected','uncertain')).error,/等待生成/);
  assert.equal((await c.tool('lyria',request)).structuredContent.status,'uncertain');
  await c.tool('lyria',{request_id:'new-music',prompt:'music after reconnect'});
  assert.equal((await wait(c,'new-music','complete')).result.format,'mp3');
  assert.deepEqual((await clicks(home)).map(row=>row.input),['DISCONNECT_AFTER_CLICK','music after reconnect']);
});

test('音频结构校验：接受完整数据，拒绝尾帧截断与空 WAV', ()=>{
  const speech=Buffer.from(wav,'base64'), music=taggedMp3();
  assert.equal(audioFormat(speech),'wav');
  assert.equal(audioFormat(music),'mp3');
  assert.throws(()=>audioFormat(speech.subarray(0, speech.length-1)),/音频数据不完整/);
  assert.throws(()=>audioFormat(music.subarray(0, music.length-1)),/音频数据不完整/);
  const empty=Buffer.from(speech.subarray(0,44));
  empty.writeUInt32LE(36,4); empty.writeUInt32LE(0,40);
  assert.throws(()=>audioFormat(empty),/音频数据不完整/);
});


test('旧配置默认升级 3.5，保留无关 URL 参数；显式 Clip 不升级', ()=>{
  const prior={...fixtureConfig,lyria:{...fixtureConfig.lyria,
    newUrl:'https://aistudio.google.com/new_music?model=lyria-3-clip-preview&hl=en'}};
  const full=recipe(prior,'lyria');
  assert.equal(new URL(full.newUrl).searchParams.get('model'),'lyria-3.5');
  assert.equal(new URL(full.newUrl).searchParams.get('hl'),'en');
  assert.equal(new URL(prior.lyria.newUrl).searchParams.get('model'),'lyria-3-clip-preview');
  assert.equal(generationTimeout(prior,full,'lyria'),480000);
  assert.equal(generationTimeout(prior,{...full,timeoutMs:9000},'lyria'),9000);
  const optIn={...prior,lyria:{...prior.lyria,modelId:'lyria-3-clip-preview'}};
  const clip=recipe(optIn,'lyria');
  assert.equal(new URL(clip.newUrl).searchParams.get('model'),'lyria-3-clip-preview');
  assert.equal(generationTimeout(optIn,clip,'lyria'),prior.timeoutMs);
  assert.throws(()=>recipe({...prior,lyria:{...prior.lyria,modelId:'gemini-4-neon'}},'lyria'),/不支持/);
});

test('网页回退到 Clip 时不提交；显式选择 Clip 时可生成', {skip:process.env.TEST_BROWSER==='1'}, async()=>{
  const mismatchHome=join(root,'wrong-music');
  const mismatch=await start(mismatchHome,{FIXTURE_CLIP_PAGE:'1'});
  await mismatch.tool('lyria',{request_id:'wrong-music',prompt:'no silent downgrade'});
  assert.match((await wait(mismatch,'wrong-music','blocked')).error,/指定模型/);
  assert.deepEqual(await clicks(mismatchHome),[]);
  const clip=await start(join(root,'explicit-clip'),{FIXTURE_CLIP_PROFILE:'1'});
  await clip.tool('lyria',{request_id:'clip',prompt:'short rain percussion'});
  assert.equal((await wait(clip,'clip','complete')).result.model,'Lyria 3 Clip Preview');
});


test('调用可覆盖默认 Neon / High，已保存的会话不能切换模型', {skip:process.env.TEST_BROWSER==='1'}, async()=>{
  const home=join(root,'model-options');
  const c=await start(home,{FIXTURE_THINKING:'1'});
  await ask(c,'neon-default','standard','default model');
  const a=(await wait(c,'neon-default','complete')).result;
  assert.equal(a.modelId,'gemini-4-neon');
  assert.equal(a.thinkingLevel,'High');
  const request={request_id:'carbon-explicit',session:'advanced',prompt:'use another model',model:'gemini-4-carbon',thinking_level:'medium'};
  await c.tool('discuss',request);
  const b=(await wait(c,'carbon-explicit','complete')).result;
  assert.equal(b.modelId,'gemini-4-carbon');
  assert.equal(b.thinkingLevel,'Medium');
  assert.equal((await c.tool('discuss',{...request,thinking_level:'low'})).isError,true);
  await ask(c,'wrong-model-for-session','advanced','do not send on model mismatch');
  assert.match((await wait(c,'wrong-model-for-session','blocked')).error,/指定模型/);
  await c.tool('discuss',{...request,request_id:'carbon-next',prompt:'continue on original model',thinking_level:'xhigh'});
  const next=(await wait(c,'carbon-next','complete')).result;
  assert.equal(next.thinkingLevel,'XHigh');
  assert.equal(next.text,'preview 2: use another model | continue on original model');
  assert.deepEqual((await clicks(home)).map(c=>c.input),['default model','use another model','continue on original model']);
});

test('单次选择旧 Lyria 不改变下一次默认，模型和参数按工具校验', {skip:process.env.TEST_BROWSER==='1'}, async()=>{
  const home=join(root,'music-options');
  const c=await start(home);
  assert.equal((await c.tool('lyria',{request_id:'bad',prompt:'never send',model:'gemini-4-carbon'})).isError,true);
  assert.equal((await c.tool('discuss',{request_id:'bad',session:'w',prompt:'never send',thinking_level:'ultra'})).isError,true);
  await c.tool('lyria',{request_id:'old',prompt:'clip',model:'lyria-3-clip-preview'});
  await c.tool('lyria',{request_id:'new',prompt:'full song'});
  assert.equal((await wait(c,'old','complete')).result.modelId,'lyria-3-clip-preview');
  assert.equal((await wait(c,'new','complete')).result.modelId,'lyria-3.5');
  assert.deepEqual((await clicks(home)).map(c=>c.input),['clip','full song']);
});

test('未校准思考控件时，显式等级不提交', {skip:process.env.TEST_BROWSER==='1'}, async()=>{
  const home=join(root,'thinking-not-calibrated');
  const c=await start(home);
  await c.tool('discuss',{request_id:'need-calibration',session:'w',prompt:'never send',thinking_level:'high'});
  assert.match((await wait(c,'need-calibration','blocked')).error,/校准思考等级控件/);
  assert.deepEqual(await clicks(home),[]);
});
