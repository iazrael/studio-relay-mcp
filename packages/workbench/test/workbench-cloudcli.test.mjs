import {testFor} from './suite-profile.mjs';
const test=testFor('unit'), integrationTest=testFor('workbench');
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright';
import {createWorkbench as realWorkbench} from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});
import {cloudAgent} from '../server/workbench-cloudcli.mjs';

const session = {success:true, provider:'zcode', sessionId:'session'};
const ref = {sessionId:'session', runId:'run'};
test('ZCode 只接受本轮终态，拒绝串单，额度耗尽和中止单独处理',async()=>{
  const agent = cloudAgent(async route=>{
    if (route.endsWith('/result')) return {...session, status:'idle', reply:'[1308]已达到 5 小时的使用上限'};
    if (route.includes('/events')) return {...session,runId:'other'};
    if (route.endsWith('/abort')) return {...session,aborted:true};
    return {...session,run:{runId:'run'},status:'running'};
  },tmpdir());
  await assert.rejects(agent.events(ref,0), /轮次/);
  await assert.rejects(agent.result(ref), {quotaState:'exhausted'});
  const stopped = {...ref};
  await agent.abort(stopped);
  assert.equal(stopped.aborted,true);
  const idle = cloudAgent(async()=>({...session,run:null,status:'idle',reply:'{}'}),tmpdir());
  assert.equal((await idle.result(ref)).complete,false);
  assert.equal((await idle.status(stopped)).stopConfirmed,true);
});

integrationTest('PM2 模式从首页选择工程，确认后只发送一单并复制建议，草稿保持只读',async t=>{
  const root = await mkdtemp(join(tmpdir(),'relay-glm-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const issue='第88期-清晨';
  const dir=join(root,issue,'制作');
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'draft.json'),JSON.stringify({shots:[{id:'shot-01',start:0,end:4,source:'assets/1.png'}]}));
  const calls=[];
  let reply;
  const api=async(route,body)=>{
    if(route==='agent'){
      calls.push(body);
      const {requestId,shotId,baseVersion}=JSON.parse(body.message.split('\n')[1]);
      reply=JSON.stringify({requestId,shotId,baseVersion,suggestions:['A','B','C'].map(id=>({
        id,reason:'清晨光线',generationCount:1,changes:{prompt:'镜头 '+id},
      }))});
      return {...session,status:'running',run:{runId:'run'}};
    }
    if(route==='agent/runs/run/events?after=0') return {...session,runId:'run',terminal:true,events:[],lastSeq:1};
    if(route==='agent/session') return {...session,run:null,status:'idle'};
    if(route==='agent/session/result') return {...session,run:null,status:'idle',reply};
    throw Error('意外请求');
  };
  const server=createWorkbench({projectsRoot:root,port:0,cloudCLI:{connect:async()=>api}});
  await server.start(); t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.server.address().port;
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({permissions:['clipboard-read','clipboard-write'],viewport:{width:1440,height:900}});
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>t.diagnostic(e.message));
  await page.goto(origin);
  await page.click('#live-ai-link');
  await page.waitForSelector('#ai-shot');
  assert.match(await page.locator('#ai-combination').innerText(),/GLM-5.3-Flash/);
  await page.fill('#ai-intent','突出清晨的光线');
  await page.click('#ai-prepare');
  await page.waitForSelector('#ai-context');
  assert.equal(await page.isDisabled('#ai-send'),true);
  assert.equal(calls.length,0);
  await page.check('#ai-confirmed');
  if(process.env.RELAY_UI_CAPTURE) await page.screenshot({path:join(process.env.RELAY_UI_CAPTURE,'desktop.png')});
  await page.click('#ai-send');
  await page.waitForSelector('.sb-ai__card');
  assert.equal(await page.locator('.sb-ai__card').count(),3);
  assert.equal(calls.length,1);
  const [input]=calls;
  assert.deepEqual([input.provider,input.model,input.effort,input.permissionMode,input.wait],
    ['zcode','GLM-5.3-Flash','max','bypassPermissions',false]);
  assert.ok(!input.message.includes(issue));
  assert.equal(await page.isVisible('#ai-bring'),false);
  await page.getByText('复制建议',{exact:true}).first().click();
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'镜头 A');
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await page.waitForSelector('#ai-shot');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal(await page.evaluate(()=>window.scrollY),0);
  if(process.env.RELAY_UI_CAPTURE) await page.screenshot({path:join(process.env.RELAY_UI_CAPTURE,'mobile.png')});
  assert.equal(calls.length,1);
  const blocked=await fetch(origin+'/api/ai/suggestions',{method:'POST',headers:{origin:'http://example.org'}});
  assert.equal(blocked.status,403);
});

test('事件查询刚结束就完工，idle 后补查本轮终态',async()=>{
  let n=0;
  const agent=cloudAgent(async route=>route.includes('/events')
    ? {...session,runId:'run',terminal:++n===2,events:[],lastSeq:n}
    : {...session,status:'idle',run:null,reply:'{}'},tmpdir());
  const item={...ref};
  await agent.events(item,0);
  assert.equal((await agent.status(item)).state,'idle');
  assert.equal((await agent.result(item)).complete,true);
});

test('同项目不存在的镜头不影响已打开的建议',async()=>{
  const {liveSuggestions}=await import('../server/workbench-cloudcli.mjs');
  const handler=liveSuggestions({
    loadDraft:async()=>({version:0,storyboard:{shots:[{id:'s',prompt:'',narration:'',locked:false,referenceIds:[],duration:4}]}}),
    connect:async()=>async()=>({...session,run:{runId:'run'}}),
    sendJson:(_,status,body)=>({status,body}),
  });
  const get=id=>handler({method:'GET',url:'/api/ai/shot?project=p&shot='+id},{});
  const first=await get('s');
  assert.equal((await get('missing')).status,404);
  const call=async(url,body)=>{
    const req=Object.assign((async function*(){if(body)yield Buffer.from(JSON.stringify(body));})(),
      {url,method:body?'POST':'GET',headers:{host:'localhost',origin:'http://localhost','content-type':'application/json'}});
    let code,out;
    await handler(req,{writeHead(status){code=status},end(data){out=JSON.parse(data)}});
    return {code,out};
  };
  const {out}=await call('/api/ai/capabilities');
  const {projectId,shotId,baseVersion}=first.body;
  const sent=await call('/api/ai/suggestions',{projectId,shotId,baseVersion,...out.combinations[0],
    confirmed:true,intent:'慢推',requestId:out.requestPrefix+'one'});
  assert.equal(sent.code,202);
});
