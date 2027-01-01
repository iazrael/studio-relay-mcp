import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

test('MCP returns capacity pause with original blockers and a read-only tab inventory',{timeout:20000},async t=>{
  const home=await mkdtemp(join(tmpdir(),'studio-tab-mcp-'));
  const client=new Client({name:'tab-admission-test',version:'1.0.0'},
    {versionNegotiation:{mode:{pin:'2026-07-28'}}});
  t.after(async()=>{try{await client.close();}finally{await rm(home,{recursive:true,force:true});}});
  const entry=fileURLToPath(new URL('./start.mjs',import.meta.url));
  await client.connect(new StdioClientTransport({command:process.execPath,args:[entry],
    env:{...process.env,TEST_BROWSER:'0',STUDIO_HOME:home}}));
  const call=async(name,args)=>{
    const reply=await client.callTool({name,arguments:args});
    assert.ok(!reply.isError,JSON.stringify(reply.structuredContent));
    assert.ok(reply.structuredContent, name);
    return reply.structuredContent;
  };
  async function settled(id,want) {
    for(let i=0;i<170;i++){
      const state=await call('job_status',{request_id:id});
      if(state.status===want) return state;
      assert.ok(!['blocked','uncertain','complete','paused'].includes(state.status),JSON.stringify(state));
      await sleep(30);
    }
    assert.fail(id+' did not reach '+want);
  }
  const clicks=async()=>(await readFile(join(home,'clicks.jsonl'),'utf8'))
    .trim().split('\n').filter(Boolean).map(JSON.parse);
  const scripts={a:'欢迎来到社区书店，今天的读书会将在二楼举行。',b:'春季新书已经上架，欢迎到窗边的展台翻阅。',c:'书店将在晚上九点打烊，请带好随身物品。'};
  const start=(id,session)=>call('tts',{request_id:id,session,text:scripts[id]});
  assert.deepEqual((await call('browser_tabs',{})).tabs,[]);
  await start('a','keep-a');
  await settled('a','complete');
  await start('b','keep-b');
  await settled('b','complete');
  await start('c','third');
  const paused=await settled('c','paused');
  assert.equal(paused.pause_reason,'tab_capacity');
  assert.deepEqual([...paused.blocking_request_ids].sort(),['a','b']);
  assert.equal(paused.resume_action,'submit_same_request');
  const tabs=await call('browser_tabs',{});
  assert.deepEqual(tabs.tabs.filter(tab=>tab.tool==='tts').map(tab=>tab.request_id).sort(),['a','b']);
  assert.deepEqual((await clicks()).map(event=>event.input),[scripts.a,scripts.b]);
});
