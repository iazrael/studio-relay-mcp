import { Studio } from '../src/studio.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { JobQueue } from '../src/queue.mjs';

// 缩短等待，仍验证实际点击之间的间隔。
Studio.submitIntervalMs=1000;

const origin='https://aistudio.google.com';
function fixtureScript() {
  const q=s=>document.querySelector(s);
  const historyList=q('#history'), promptBox=q('#prompt');
  const add=(type,cls,text,where)=>{
    const node=document.createElement(type);node.className=cls;node.textContent=text;where.append(node);return node;
  };
  window.moves=[];
  document.addEventListener('mousemove',e=>window.moves.push([e.clientX,e.clientY]));
  const run=()=>{
    const value=promptBox.value;
    if (!value) return;
    window.testClicks=(window.testClicks||0)+1;
    window.clickedAt=performance.now();
    window.testInput=value;
    promptBox.value='';
    add('div','user',value,historyList);
    const result=add('div','result','',historyList);
    q('#busy').hidden=false;
    if(value==='为雨天骑行写一份安全清单') return;
    if(value.includes('咖啡店') || value.includes('茶馆') || value.includes('面包店')) {
      q('#busy').hidden=true;
      add('div','model-error','error\nPermission denied. Please check your account permissions and project settings.',result);
      const retry=add('button','','Rerun this turn',result);
      retry.name='rerun-button';
      if(value.includes('面包店')) {
        retry.style.pointerEvents='none';
        setTimeout(()=>add('div','output','今日新鲜出炉',result),400);
        setTimeout(()=>{retry.style.pointerEvents='auto';},850);
      }
      if(value.includes('替换按钮')) setTimeout(()=>{
        const replacement=retry.cloneNode(true);
        replacement.onclick=retry.onclick;
        retry.replaceWith(replacement);
      },500);
      retry.onclick=()=>{
        window.rerunDelay=performance.now()-window.clickedAt;
        window.retries=(window.retries||0)+1;
        if(value.includes('茶馆')) return;
        result.replaceChildren();
        add('div','output','本周六，桂花拿铁回归！',result);
        add('button','done','Copy',result);
      };
      return;
    }
    const output=add('div','output','桂花香气',result);
    setTimeout(()=>{output.textContent='桂花香气融入燕麦奶，尾韵清甜。';},450);
    add('button','done','Copy',result);
    q('#busy').hidden=true;
  };
  q('#run').onclick=run;
  promptBox.addEventListener('keydown',event=>{
    if(event.key==='Enter' && (event.ctrlKey||event.metaKey)) {event.preventDefault();run();}
  });
}
const fixture='<!doctype html><meta charset=utf-8><div id=model>Gemini 4 Neon</div><div id=history></div>'
  +'<textarea id=prompt></textarea><button id=run>Run</button><div id=busy hidden>busy</div>'
  +'<script>('+fixtureScript.toString()+')()</script>';

async function eventually(fn) {
  for(let i=0;i<120;i++){
    const value=await fn();
    if(value) return value;
    await sleep(75);
  }
  assert.fail('did not reach expected fixture state');
}

test('real local CDP: exact-target restart and dual-slot pause with no late replay',
  {skip:process.env.STUDIO_SLOT_CDP_TEST!=='1',timeout:45000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'studio-slot-cdp-'));
  const profile=join(root,'profile');
  const chrome=spawn(process.env.TEST_CHROMIUM||chromium.executablePath(),
    ['--headless=new','--no-sandbox','--disable-background-networking','--disable-component-update',
      '--no-first-run','--no-default-browser-check','--remote-debugging-port=0',
      '--host-resolver-rules=MAP * ~NOTFOUND','--user-data-dir='+profile,'about:blank'],
    {stdio:'ignore'});
  let stopped=false, startupError, first, second, control;
  chrome.on('exit',()=>{stopped=true;});
  chrome.on('error',error=>{startupError=error;});
  t.after(async()=>{
    try {
      await Promise.all([first?.close(),second?.close(),control?.close()]);
    } finally {
      if(!stopped && chrome.pid) {
        const exit=once(chrome,'exit');
        chrome.kill('SIGKILL');
        await exit;
      }
      await rm(root,{recursive:true,force:true});
    }
  });
  const port=await eventually(async()=>{
    if(startupError) throw startupError;
    if(stopped) assert.fail('fixture Chromium exited during launch');
    return (await readFile(join(profile,'DevToolsActivePort'),'utf8').catch(error=>{
      if(error.code!=='ENOENT') throw error;
      return '';
    })).split('\n')[0];
  });
  const endpoint='http://127.0.0.1:'+port;
  control=await chromium.connectOverCDP(endpoint);
  const [context]=control.contexts();
  await context.route('**/*',route=>{
    const request=route.request();
    return request.isNavigationRequest() && new URL(request.url()).origin===origin
      ?route.fulfill({contentType:'text/html; charset=utf-8',body:fixture}):route.abort();
  });
  const config={chromeEndpoint:endpoint,timeoutMs:1700,discuss:{
    modelId:'gemini-4-neon',calibrated:true,newUrl:origin+'/prompts/new_chat',
    sessionPath:'^/prompts/s-[a-z0-9]+$',temporaryChat:true,model:'#model',prompt:'#prompt',
    resultError:'.model-error',run:'#run',users:'.user',results:'.result',done:'.done',output:'.output',busy:'#busy',
  }};
  const manual=await context.newPage();
  const exactUrl=origin+'/prompts/new_chat?model=gemini-4-neon';
  await manual.goto(exactUrl);
  await manual.evaluate(()=>{window.manualMarker=true;});
  const a={request_id:'a',session:'named-unsafe',prompt:'为雨天骑行写一份安全清单'};
  const b={request_id:'b',session:'named-keep',prompt:'为社区咖啡店写一条周末上新公告'};
  const c={request_id:'c',session:'named-next',prompt:'为桂花拿铁写一段菜单介绍'};
  const submit=async(queue,args)=>{
    await queue.submit('discuss',args);
    await queue.worker;
    return queue.status(args.request_id);
  };
  const pageFor=value=>eventually(async()=>{
    for(const page of context.pages()) {
      try {if(await page.evaluate(()=>window.testInput)===value) return page;} catch(error) {
        if(!page.isClosed()) throw error;
      }
    }
  });
  const targetId=async page=>{
    const session=await context.newCDPSession(page);
    try {return (await session.send('Target.getTargetInfo')).targetInfo.targetId;}
    finally {await session.detach();}
  };
  first=new JobQueue(root,config);
  const pa=await submit(first,a);
  assert.equal(pa.status,'uncertain',pa.error);
  const original=await pageFor(a.prompt);
  const id=await targetId(original);
  config.timeoutMs=4000;
  const pb=await submit(first,b);
  assert.equal(pb.status,'complete',pb.error);
  const completedB=await pageFor(b.prompt);
  assert.equal(await completedB.evaluate(()=>window.retries),1);
  assert.ok(await completedB.evaluate(()=>window.rerunDelay)>=Studio.submitIntervalMs);
  assert.equal(pb.result.rerun,1);
  assert.equal(pb.result.text,'本周六，桂花拿铁回归！');
  assert.ok(await completedB.evaluate(()=>new Set(moves.map(String)).size>3));
  assert.equal(await completedB.evaluate(()=>window.testClicks),1);
  const pc=await submit(first,c);
  assert.equal(pc.status,'paused',pc.error);
  assert.equal(context.pages().filter(p=>p.url()===exactUrl).length,3);
  assert.equal(await manual.evaluate(()=>window.manualMarker),true);
  await assert.rejects(first.closeBrowser(true),/受保护或待核实/);
  assert.equal(original.isClosed(),false);
  await first.close();
  assert.equal(original.isClosed(),false,'do not close a protected external target on MCP shutdown');
  assert.equal(completedB.isClosed(),false,'keep an opted-in named temporary session');
  second=new JobQueue(root,config);
  assert.equal((await second.status(a.request_id)).status,'uncertain');
  assert.equal((await second.status(c.request_id)).status,'paused');
  assert.equal((await submit(second,c)).status,'paused','retained lease survives restart');
  assert.equal(await targetId(original),id);
  assert.equal(await original.evaluate(()=>window.testClicks),1);
  const completedTarget=await second.studio.context.targetPage(await targetId(completedB));
  await completedB.close();
  await eventually(()=>completedTarget.isClosed());
  const resumed=await submit(second,c);
  assert.equal(resumed.status,'complete',resumed.error);
  assert.equal(resumed.result.text,'桂花香气融入燕麦奶，尾韵清甜。');
  assert.equal(await (await pageFor(c.prompt)).evaluate(()=>window.testClicks),1);
  assert.equal(await original.evaluate(()=>window.testClicks),1);
  assert.equal(await manual.evaluate(()=>window.manualMarker),true);
  assert.equal(context.pages().filter(p=>p.url()===exactUrl).length,3);
  const originalTarget=await second.studio.context.targetPage(id);
  await original.close();
  await eventually(()=>originalTarget.isClosed());
  const d={request_id:'d',session:'tea',prompt:'给茶馆写一条春茶到店通知'};
  const denied=await submit(second,d);
  assert.equal(denied.status,'uncertain');
  assert.equal(JSON.parse(second.db.get('d').result).rerun,1);
  assert.match(denied.error,/模型请求被拒绝/);
  assert.equal((await submit(second,d)).status,'uncertain');
  assert.equal(await (await pageFor(d.prompt)).evaluate(()=>window.retries),1);
  await (await pageFor(d.prompt)).close();
  await second.close();
  second=new JobQueue(root,config);
  const e={request_id:'e',session:'bread',prompt:'给面包店写一条新品出炉公告'};
  assert.equal((await submit(second,e)).status,'uncertain');
  assert.equal(await (await pageFor(e.prompt)).evaluate(()=>window.retries||0),0);
  await (await pageFor(e.prompt)).close();
  await second.close();
  second=new JobQueue(root,config);
  const f={request_id:'f',session:'replacement',prompt:'咖啡店替换按钮'};
  const replaced=await submit(second,f);
  assert.equal(replaced.status,'uncertain');
  assert.match(replaced.error,/模型请求被拒绝/);
  assert.equal(await (await pageFor(f.prompt)).evaluate(()=>window.retries||0),0);
});
