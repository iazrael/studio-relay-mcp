import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { png } from './fixture.mjs';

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

test('点击后断开，重启不重放；已完成的 Carbon 会话仍可续聊',async()=>{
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

test('TTS 与 Lyria 下载本轮音频并拒绝格式错误的文件', {skip:process.env.TEST_BROWSER!=='1'}, async()=>{
  const request={request_id:'speech1',text:'你好，欢迎来到江南。'};
  await client.tool('tts',request);
  await client.tool('tts',request);
  await client.tool('lyria',{request_id:'music1',prompt:'soft rain percussion'});
  const {result:speech}=await wait(client,'speech1','complete');
  const {result:music}=await wait(client,'music1','complete');
  assert.equal(speech.model,'Gemini 3.8 Flash TTS');
  assert.equal(speech.format,'wav');
  assert.equal(music.model,'Lyria 3 Clip Preview');
  assert.equal(music.format,'mp3');
  assert.equal((await readFile(speech.path)).toString('ascii',8,12),'WAVE');
  const downloaded=await readFile(music.path);
  assert.equal(downloaded.toString('ascii',0,3),'ID3');
  assert.equal(downloaded[8202],255);
  await client.tool('tts',{request_id:'speech2',text:'BAD_AUDIO'});
  assert.match((await wait(client,'speech2','uncertain')).error,/下载产物：文件不是可识别的 WAV 或 MP3/);
  assert.deepEqual((await clicks()).slice(-3).map(row=>row.input),[request.text,'soft rain percussion','BAD_AUDIO']);
});
