import { serve } from '../src/server.mjs';
import { config, launchFixture } from './fixture.mjs';
import { launchDouble } from './double.mjs';
if (process.env.FIXTURE_NEON==='1') {
  Object.assign(config.discuss,{
    modelId:'gemini-4-neon',thinking:'#thinking',thinkingLevel:'High',temporaryChat:true,
    results:'.result:not(.thought)',resultError:'.model-error',blocker:'#wall, mat-dialog-container'
  });
}
if (process.env.FIXTURE_FAST_DOWNLOAD==='1') config.downloadTimeoutMs=150;
if (process.env.FIXTURE_THINKING==='1') config.discuss.thinking='#thinking';
if (process.env.FIXTURE_CLIP_PROFILE==='1') config.lyria.modelId='lyria-3-clip-preview';
if (process.env.FIXTURE_OPTIONS==='1') {
  config.draw.options={
    background:{type:'select',control:'#background',default:'Opaque'},
    aspect_ratio:{type:'select',control:'#ratio',default:'1:1'},
  };
  config.tts.options={voice:{type:'picker',control:'#voice',read:'#voice',search:'#voice-query'}};
  config.discuss.options={system_instructions:{type:'text',control:'#system',default:''}};
}
const open=process.env.FIXTURE_OPEN_FAIL==='1'?async()=>{throw Error('模拟浏览器未连接。');}:process.env.TEST_BROWSER==='1'?launchFixture:launchDouble;
const service=await serve(process.env.STUDIO_HOME,config,open);
console.log('MCP listening http://127.0.0.1:'+service.server.address().port+'/mcp');
const close=()=>void service.close().catch(()=>{process.exitCode=1;});
process.once('SIGINT',close);
process.once('SIGTERM',close);
