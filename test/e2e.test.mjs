import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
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
  const mcp=new Client({name:'studio-relay-test',version:'1.0.0'},{
    versionNegotiation:{mode:{pin:'2026-07-28'}},
  });
  const transport=new StdioClientTransport({
    command:process.execPath,args:[entry],env:{...process.env,STUDIO_HOME:home,...extra},stderr:'pipe',
  });
  const c={
    close:()=>mcp.close(), list:()=>mcp.listTools(),
    tool:(name,args)=>mcp.callTool({name,arguments:args}),
  };
  clients.push(c);
  await mcp.connect(transport);
  assert.equal(mcp.getProtocolEra(),'modern');
  assert.equal(mcp.getServerVersion().name,'studio-relay-mcp');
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
  const {tools}=await client.list();
  assert.deepEqual(tools.map(t=>t.name),['flow_image','flow_video','flow_trim','discuss','draw','tts','lyria','job_status','job_retry_download','studio_reconcile','list_options','browser_tabs','browser_release_draw','browser_close','flow_preflight','flow_list_assets','flow_get_asset','flow_reconcile','flow_download']);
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
  const check=prompt=>client.tool('job_status',{request_id:'d1',
    expected_studio:{tool:'draw',args:{request_id:'d1',prompt,references:['ref.png']}}});
  assert.equal((await check('drawing')).structuredContent.status,'complete');
  assert.match((await check('changed')).structuredContent.error,/参数不匹配/);
  assert.equal(result.format,'png');
  assert.equal(await readFile(result.path,'base64'),png);
  assert.deepEqual((await clicks()).at(-1).names,['ref.png']);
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

test('Neon High 排除思考节点，临时对话在原标签页续聊', {skip:process.env.TEST_BROWSER!=='1'}, async()=>{
  const home=join(root,'neon');
  let c=await start(home,{FIXTURE_NEON:'1'});
  await ask(c,'n1','temporary','给社区书店写一条周六下午三点的读书会邀请');
  const {result}=await wait(c,'n1','complete');
  assert.equal(result.model,'Gemini 4 Neon');
  assert.equal(result.thinkingLevel,'High');
  assert.equal(result.text,'preview 1: 给社区书店写一条周六下午三点的读书会邀请');
  assert.equal(result.resumable,false);
  assert.ok(result.timings_ms.generate>=0);
  await ask(c,'n-live','temporary','改成两行海报文案，保留活动时间');
  assert.equal((await wait(c,'n-live','complete')).result.text,'preview 2: 给社区书店写一条周六下午三点的读书会邀请 | 改成两行海报文案，保留活动时间');
  await c.close();
  c=await start(home,{FIXTURE_NEON:'1'});
  assert.deepEqual((await ask(c,'n1','temporary','给社区书店写一条周六下午三点的读书会邀请')).structuredContent.result,result);
  await ask(c,'n2','temporary','再写一个适合朋友圈的版本');
  assert.match((await wait(c,'n2','blocked')).error,/使用新的会话名/);
  await ask(c,'n3','denied','帮我整理阳台薄荷的夏季养护要点');
  assert.match((await wait(c,'n3','uncertain')).error,/等待生成：模型请求被拒绝/);
  await c.close();
  c=await start(home,{FIXTURE_NEON:'1'});
  await ask(c,'n4','saved-neon','写一份两人份的柠檬意面食谱');
  assert.equal((await wait(c,'n4','complete')).result.resumable,true);
  await ask(c,'n5','saved-neon','把配料表换算成四人份');
  assert.equal((await wait(c,'n5','complete')).result.text,'preview 2: 写一份两人份的柠檬意面食谱 | 把配料表换算成四人份');
  assert.deepEqual((await clicks(home)).map(c=>c.input),['给社区书店写一条周六下午三点的读书会邀请','改成两行海报文案，保留活动时间','帮我整理阳台薄荷的夏季养护要点','写一份两人份的柠檬意面食谱','把配料表换算成四人份']);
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
  await c.tool('tts',{request_id:'next-speech',session:'another-speech',text:'next speech'});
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
  await c.tool('lyria',{request_id:'new-music',session:'another-music',prompt:'music after reconnect'});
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
  assert.match((await wait(c,'wrong-model-for-session','blocked')).error,/切换模型/);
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
  const result=await c.tool('discuss',{request_id:'need-calibration',session:'w',prompt:'never send',thinking_level:'high'});
  assert.equal(result.isError,true);
  assert.match(result.structuredContent.error,/校准思考等级控件/);
  assert.deepEqual(await clicks(home),[]);
});


test('旧协议 initialize 被拒绝，而且 discovery 不占用工作目录', async()=>{
  const home=join(root,'modern-only');
  const c=await start(home);
  await c.list();
  await assert.rejects(readdir(home),{code:'ENOENT'});
  const p=spawn(process.execPath,[entry],{stdio:['pipe','pipe','ignore'],env:{...process.env,STUDIO_HOME:home}});
  try {
    p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{
      protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'legacy',version:'1'},
    }})+'\n');
    let text='';
    for await (const chunk of p.stdout) {
      text+=chunk;
      if (text.includes('\n')) break;
    }
    const reply=JSON.parse(text.trim());
    assert.equal(reply.error.code,-32022);
  } finally {
    p.stdin.end();
    p.kill();
  }
});


test('MCP 网页选项单次覆盖、无效值不提交，透明输出必须有真实 alpha', {skip:process.env.TEST_BROWSER==='1'}, async()=>{
  const home=join(root,'options');
  const c=await start(home,{FIXTURE_OPTIONS:'1'});
  const listing=await c.tool('list_options',{tool:'draw'});
  assert.deepEqual(listing.structuredContent.options.map(x=>x.key),['aspect_ratio','background']);
  const unknown=await c.tool('draw',{request_id:'unknown',prompt:'never submit',options:{nonexistent:true}});
  assert.equal(unknown.isError,true);
  assert.match(unknown.structuredContent.error,/没有校准网页选项/);
  const image={request_id:'clear',prompt:'a red silhouette',options:{background:'Transparent',aspect_ratio:'9:16'}};
  await c.tool('draw',image);
  assert.equal((await wait(c,'clear','complete')).effective.options.background,'Transparent');
  assert.equal((await c.tool('draw',{...image,options:{aspect_ratio:'9:16',background:'Transparent'}})).structuredContent.status,'complete');
  await c.tool('draw',{request_id:'fake',session:'invalid-transparency',prompt:'FORCE_OPAQUE',options:{background:'Transparent'}});
  assert.match((await wait(c,'fake','uncertain')).error,/透出区域/);
  await c.tool('draw',{request_id:'bad-ratio',session:'invalid-ratio',prompt:'no click',options:{aspect_ratio:'2:13'}});
  assert.match((await wait(c,'bad-ratio','blocked')).error,/aspect_ratio/);
  await c.tool('draw',{request_id:'default',prompt:'ordinary asset'});
  assert.equal((await wait(c,'default','complete')).effective.options.background,'Opaque');
  await c.tool('tts',{request_id:'voice',text:'one line',options:{voice:'Lumi'}});
  assert.equal((await wait(c,'voice','complete')).effective.options.voice,'Lumi');
  await c.tool('discuss',{request_id:'system',session:'chat',prompt:'some idea',options:{system_instructions:'Keep it concise.'}});
  await wait(c,'system','complete');
  const results=await clicks(home);
  assert.deepEqual(results.map(x=>x.input),['a red silhouette','FORCE_OPAQUE','ordinary asset','one line','some idea']);
  assert.equal(results[0].applied.ratio,'9:16');
  assert.equal(results[2].applied.background,'Opaque');
  assert.equal(results[3].applied.voice,'Lumi');
  assert.equal(results[4].applied.system,'Keep it concise.');
  assert.ok(!(await readdir(join(home,'outputs'))).some(x=>x.startsWith('fake')));
});

test('MCP 可只关闭 Chrome 并继续查询和提交', {skip:process.env.TEST_BROWSER==='1'}, async()=>{
  const home=await mkdtemp(join(root,'close-tool-'));
  const c=await start(home);
  assert.equal((await c.tool('browser_close',{})).structuredContent.status,'already_closed');
  await ask(c,'close-a','close-session','first');
  await wait(c,'close-a','complete');
  assert.equal((await c.tool('browser_close',{})).structuredContent.status,'closed');
  assert.equal((await c.tool('browser_close',{})).structuredContent.status,'already_closed');
  assert.equal((await status(c,'close-a')).status,'complete');
  await ask(c,'close-b','close-session','after close');
  assert.equal((await wait(c,'close-b','complete')).result.text,'preview 2: first | after close');
});

test('Run 禁用时不按提交快捷键；可提交时只按一次', {skip:process.env.TEST_BROWSER==='1'}, async()=>{
  const home=await mkdtemp(join(root,'keyboard-submit-'));
  const c=await start(home);
  await ask(c,'kbd-blocked','no-run','DISABLED_RUN');
  assert.match((await wait(c,'kbd-blocked','blocked')).error,/未发送提交快捷键/);
  assert.deepEqual(await clicks(home),[]);
  await ask(c,'kbd-ok','no-run','keyboard submit');
  await wait(c,'kbd-ok','complete');
  assert.deepEqual((await clicks(home)).map(row=>row.input),['keyboard submit']);
});

test('生图与两个音频工具接续本工具的同名会话并隔离其他会话',async()=>{
  const home=join(root,'media-sessions');
  const c=await start(home);
  for (const [kind,field] of [['draw','prompt'],['tts','text'],['lyria','prompt']]) {
    for (const [suffix,session] of [['1','project'],['2','project'],['3','separate']]) {
      const request_id=kind+'-'+suffix;
      assert.equal((await c.tool(kind,{request_id,session,[field]:'Test '+request_id})).isError,false);
      assert.equal((await wait(c,request_id,'complete')).result.session,session);
    }
  }
  const rows=await clicks(home);
  for (let i=0;i<rows.length;i+=3) {
    assert.equal(rows[i].page,rows[i+1].page);
    assert.notEqual(rows[i].page,rows[i+2].page);
  }
});

test('图片查看器下载失败后用原编号补取，本轮只生成一次', {skip:process.env.TEST_BROWSER==='1'},async()=>{
  const home=join(root,'retry-viewer');
  const c=await start(home,{FIXTURE_FAST_DOWNLOAD:'1'});
  const request={request_id:'preview-retry',prompt:'RETRY_VIEWER'};
  await c.tool('draw',request);
  const failed=await wait(c,request.request_id,'uncertain');
  assert.equal(failed.download_retryable,true);
  await c.tool('job_retry_download',{request_id:request.request_id});
  const {result}=await wait(c,request.request_id,'complete');
  assert.equal(await readFile(result.path,'base64'),png);
  assert.deepEqual((await clicks(home)).map(row=>row.input),['RETRY_VIEWER']);
  assert.equal((await readFile(join(home,'viewer.log'),'utf8')).trim(),'open\ndownload\nclose\nopen\ndownload\nclose');
  await c.tool('draw',{request_id:'preview-next',prompt:'续图',reference_jobs:[request.request_id]});
  await wait(c,'preview-next','complete');
  assert.deepEqual((await clicks(home)).at(-1).names,['preview-retry.png']);
});

test('TTS 有占位播放器时继续等实际音频，Lyria 使用网页按钮',async()=>{
  const home=join(root,'streaming-audio');
  const c=await start(home);
  await c.tool('tts',{request_id:'stream',text:'STREAMING_AUDIO'});
  await wait(c,'stream','complete');
  await c.tool('lyria',{request_id:'compose',prompt:'instrumental'});
  await wait(c,'compose','complete');
  const rows=await clicks(home);
  assert.deepEqual(rows.map(row=>row.method),['button','button']);
});

test('外接 Chrome 下载不清理其他标签页的文件', {skip:process.env.TEST_BROWSER==='1'},async()=>{
  const home=join(root,'other-chrome-download');
  const c=await start(home,{FIXTURE_OTHER_DOWNLOAD:'1'});
  await c.tool('draw',{request_id:'image',prompt:'One image'});
  await wait(c,'image','complete');
  const output=join(home,'outputs');
  const partial=(await readdir(output)).find(name=>name.startsWith('.partial-'));
  assert.ok(partial);
  assert.equal(await readFile(join(output,partial,'another-download'),'utf8'),'another tab');
  assert.deepEqual(await readdir(join(output,partial)),['another-download']);
});

test('同编号已有同内容文件时恢复结果，有冲突时保留旧文件', {skip:process.env.TEST_BROWSER==='1'},async()=>{
  const home=join(root,'existing-download');
  const output=join(home,'outputs');
  await mkdir(output,{recursive:true});
  await writeFile(join(output,'same.png'),Buffer.from(png,'base64'));
  await writeFile(join(output,'conflict.png'),'preexisting');
  const c=await start(home);
  await c.tool('draw',{request_id:'same',prompt:'Same content'});
  await wait(c,'same','complete');
  await c.tool('draw',{request_id:'conflict',prompt:'Conflicting file'});
  assert.match((await wait(c,'conflict','uncertain')).error,/内容不同/);
  assert.equal(await readFile(join(output,'conflict.png'),'utf8'),'preexisting');
});

for (const [id,input,error] of [
  ['limit','TTS_LIMIT',/配额或速率限制/],
  ['denied','TTS_DENIED',/模型请求被拒绝/],
  ['retry-denied','TTS_RETRY_OK',/模型请求被拒绝/],
]) test('TTS 限流或权限拒绝不重按 '+id, {skip:process.env.TEST_BROWSER==='1'},async()=>{
  const home=join(root,'tts-'+id);
  const c=await start(home);
  await c.tool('tts',{request_id:id,text:input});
  assert.match((await wait(c,id,'uncertain')).error,error);
  assert.equal((await clicks(home)).length,1);
});

test('TTS 音频完成后迟到的拒绝不重按，照常交付', {skip:process.env.TEST_BROWSER==='1'},async()=>{
  const home=join(root,'tts-late-deny');
  const c=await start(home);
  await c.tool('tts',{request_id:'late',text:'TTS_LATE_DENY'});
  await wait(c,'late','complete');
  assert.equal((await clicks(home)).length,1);
});

test('参考图上传处理慢时等待其完成再提交', {skip:process.env.TEST_BROWSER==='1'},async()=>{
  const home=join(root,'slow-upload');
  await mkdir(join(home,'inputs'),{recursive:true});
  await writeFile(join(home,'inputs','slow-ref.png'),Buffer.from(png,'base64'));
  const c=await start(home);
  await c.tool('draw',{request_id:'slow-up',prompt:'a cloud',references:['slow-ref.png']});
  await wait(c,'slow-up','complete');
  assert.deepEqual((await clicks(home))[0].names,['slow-ref.png']);
});

test('draw 瞬时生成错误等待成功，错误落定后也不重跑', {skip:process.env.TEST_BROWSER==='1'},async()=>{
  const home=join(root,'draw-retry');
  const c=await start(home);
  await c.tool('draw',{request_id:'draw-transient',prompt:'DRAW_TRANSIENT'});
  await wait(c,'draw-transient','complete');
  await c.tool('draw',{request_id:'draw-error',prompt:'DRAW_RETRY_OK'});
  assert.match((await wait(c,'draw-error','uncertain')).error,/返回生成错误/);
  assert.equal((await clicks(home)).length,2);
});

test('接力等待历史恢复，未知新增轮次禁止提交', {skip:process.env.TEST_BROWSER==='1'},async()=>{
  const home=join(root,'history-render');
  const c=await start(home);
  await ask(c,'base','history','base');
  await wait(c,'base','complete');
  await ask(c,'delay','history','HISTORY_DELAY');
  await wait(c,'delay','complete');
  await ask(c,'added','history','HISTORY_ADDED');
  assert.match((await wait(c,'added','blocked')).error,/提交前历史变化/);
  assert.equal((await clicks(home)).length,2);
});

test('MCP 重启时历史排队任务须明确指定原号，状态查询绝不触发生成',async()=>{
  const {Store}=await import('../src/store.mjs');
  const {resolveJobPlan}=await import('../src/config.mjs');
  const home=await mkdtemp(join(root,'restart-'));
  const db=new Store(home);
  try {
    for (const id of ['a','b']) {
      const args={request_id:id,session:id,prompt:id};
      db.submit('discuss',args,()=>resolveJobPlan(fixtureConfig,'discuss',args));
    }
  } finally { db.close(); }
  const c=await start(home);
  const original=await status(c,'b');
  assert.equal(original.status,'paused');
  assert.equal(original.resume_action,'submit_same_request');
  assert.equal((await ask(c,'b','b','wrong')).isError,true);
  await ask(c,'b','b','b');
  await wait(c,'b','complete');
  assert.equal((await status(c,'a')).status,'paused');
  assert.deepEqual((await clicks(home)).map(c=>c.input),['b']);
});

test('Flow 补下载在 MCP 返回已核对成片，坏文件且无证据时报错',async()=>{
  const {Store}=await import('../src/store.mjs');
  const {artifactFingerprint}=await import('../src/artifact.mjs');
  const home=await mkdtemp(join(root,'artifact-'));
  function box(type,payload) {
    const head=Buffer.alloc(8);
    head.writeUInt32BE(payload.length+8);
    head.write(type,4);
    return Buffer.concat([head,payload]);
  }
  const data=Buffer.concat([box('ftyp',Buffer.from('isom0000')),box('moov',Buffer.from([1])),box('mdat',Buffer.from([2]))]);
  const path=join(home,'same.mp4'), corrupt=join(home,'other.mp4');
  await writeFile(path,data);
  await writeFile(corrupt,data.subarray(0,-1));
  const identity=await artifactFingerprint(path,{mp4:true});
  const db=new Store(home);
  try {
    for(const [id,file] of [['good-file',path],['bad-file',corrupt]]) {
      db.submit('flow_video',{request_id:id},()=>({
        modelId:'lite',thinkingLevel:null,timeoutMs:1000,downloadTimeoutMs:1000,temporaryChat:false,
      }));
      db.set(id,'complete',{path:file,format:'mp4',...identity});
    }
  } finally {db.close();}
  const c=await start(home);
  const verified=await c.tool('flow_download',{request_id:'good-file'});
  assert.equal(verified.structuredContent.status,'complete');
  assert.equal(verified.structuredContent.result.sha256,identity.sha256);
  const refused=await c.tool('flow_download',{request_id:'bad-file'});
  assert.equal(refused.isError,true);
  assert.match(refused.structuredContent.error,/缺少已确认/);
  assert.deepEqual(await clicks(home),[]);
});
