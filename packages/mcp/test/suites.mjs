import { readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const suites={
 unit:['artifact', 'audio-download', 'e2e', 'flow-browser', 'flow-pause', 'flow-save', 'flow-unit', 'options-unit', 'options', 'queue', 'recovery', 'restart', 'setup', 'studio-resilience', 'submit-interval', 'tab-mcp', 'tab-slots', 'http-contract', 'job-query','job-retry', 'transfer'],
 browser:['flow-browser','tab-cdp','e2e','tab-slots','prompt-markdown'],
};
const files=new Map();
for(const file of readdirSync(join(root,'test'),{recursive:true}).filter(f=>f.endsWith('.test.mjs'))){
 const name=file.split(/[\\/]/).at(-1).slice(0,-'.test.mjs'.length);
 if(files.has(name))throw Error('Duplicate test basename: '+name);
 files.set(name,join('test',file));
}
const covered=new Set(Object.values(suites).flat());
const mismatch=[...[...files.keys()].filter(f=>!covered.has(f)),...[...covered].filter(f=>!files.has(f))];
if(mismatch.length)throw Error('Classify every test file in test/suites.mjs: '+mismatch.join(', '));
const env={...process.env,TEST_BROWSER:'0',FLOW_BROWSER_TEST:'0',STUDIO_SLOT_CDP_TEST:'0'};
delete env.FLOW_TEST_CHROMIUM;
const selected=process.argv[2]??'unit';
let stopped=false;
const profileFor=profile=>profile==='browser'?'flow':profile;
async function runSuite(profile){
 let failed=false;
 for(const file of suites[profile]){
  if(stopped)break;
  const testEnv={...env,STUDIO_TEST_PROFILE:profileFor(profile)};
  const args=['--test','--test-concurrency=1','--test-timeout=120000'];
   if(profile==='browser'){
    if(file==='flow-browser'){testEnv.FLOW_BROWSER_TEST='1';if(process.env.FLOW_TEST_CHROMIUM)testEnv.FLOW_TEST_CHROMIUM=process.env.FLOW_TEST_CHROMIUM;}
    if(file==='tab-cdp')testEnv.STUDIO_SLOT_CDP_TEST='1';
    if(file==='e2e'){testEnv.TEST_BROWSER='1';args.push('--test-name-pattern=^Neon High');}
    if(file==='tab-slots'){testEnv.TEST_BROWSER='1';args.push('--test-name-pattern=^临时会话旧正文');}
   }
  args.push(files.get(file));
  const deadline=file==='flow-browser'?600_000:360_000;
  if(!await run(process.execPath,args,testEnv,deadline))failed=true;
 }
 return !failed&&!stopped;
}
if(selected==='list') console.log(JSON.stringify(suites,null,2));
else {
 const profiles=selected==='all'?[...Object.keys(suites)]: [selected];
 let failed=false;
 for(const profile of profiles){
  if(stopped)break;
  if(!Object.hasOwn(suites,profile))throw Error('Unknown test suite: '+profile);
  if(!await runSuite(profile))failed=true;
 }
 if(failed||stopped)process.exitCode=1;
}
function run(command,args,env,deadline){
 console.log('\n>>> '+env.STUDIO_TEST_PROFILE+': '+args.at(-1));
 return new Promise(resolve=>{
  const unix=process.platform!=='win32';
  const child=spawn(command,args,{cwd:root,env,stdio:'inherit',detached:unix});
  let timedOut=false;
  const killTree=()=>{
   const pid=child.pid;if(!pid)return;
   if(unix){try{process.kill(-pid,'SIGKILL');}catch(e){if(e.code!=='ESRCH')console.error(e);}}
   else {const k=spawn('taskkill',['/pid',String(pid),'/T','/F'],{stdio:'ignore'});k.on('error',()=>child.kill());}
  };
  const watchdog=setTimeout(()=>{
   timedOut=true;
   console.error('Hard deadline exceeded: '+args.at(-1)+' ('+deadline+' ms)');
   killTree();
  },deadline);
  const interrupted=()=>{stopped=true;killTree();};
  process.once('SIGINT',interrupted);process.once('SIGTERM',interrupted);
  const cleanup=()=>{clearTimeout(watchdog);process.off('SIGINT',interrupted);process.off('SIGTERM',interrupted);};
  child.once('error',err=>{cleanup();console.error(err);resolve(false);});
  child.once('close',code=>{cleanup();resolve(!timedOut && code===0);});
 });
}
