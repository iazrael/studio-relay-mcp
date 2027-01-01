import { existsSync, readdirSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const workbench=[
 'workbench-authoring-ui','workbench-actions-ui','workbench-actions','workbench-ai-ui','workbench-cloudcli',
 'workbench-first-frame-ui','workbench-modal-close-ui','workbench-planning-ui','workbench-readiness-ui','workbench-render-ui','workbench-project-shell','workbench-project-authoring','workbench-shot-generation','workbench-shot-review','workbench-review-records','workbench-storyboard-ai-e2e',
 'workbench-storyboard-e2e','workbench-storyboard-ui','workbench-tasks-ui',
 'workbench-timeline-mute','workbench-timeline-playback','workbench-timeline-recovery',
 'workbench-timeline-ui','workbench-ui',
];
const media=['workbench-first-frame','workbench-preview','workbench-review-records','workbench-narration','workbench-render-jobs','workbench-render-edits','workbench-timeline-export'];
const flow=['flow-browser','tab-cdp','e2e','tab-slots','prompt-markdown'];
const video=['video'];
// Everything else is a deterministic contract or mock test. The explicit inventory
// below makes a newly added real browser/native test an intentional classification.
const unit=[
 'artifact','audio-download','e2e','flow-browser','flow-job','flow-pause','flow-save','flow-unit',
 'options-unit','options','production','queue','recovery','restart','setup','studio-resilience',
 'submit-interval','tab-mcp','tab-slots','workbench-actions','workbench-ai-context','workbench-ai-storyboard',
 'workbench-ai','workbench-cloudcli-check','workbench-cloudcli','workbench-draft-concurrency',
 'workbench-draft','workbench-planning','workbench-readiness','workbench-events','workbench-export-http','workbench-mcp','workbench-render-edits',
 'workbench-shot-generation-memory','workbench-shot-review','workbench-storyboard-edit','workbench-storyboard-integration',
 'workbench-storyboard','workbench-tasks','workbench-timeline','workbench',
];
// Discover by package, not by filename prefix. Every .test.mjs must still
// be explicitly assigned to a real-resource profile; a new test cannot silently
// disappear from CI after a rename. Cross-entrypoint tests live in test/integration.
const suites={unit,workbench,media,flow,video};
const testFiles=new Map();
for(const dir of ['packages/mcp/test','packages/workbench/test','test']){
 if(!existsSync(join(root,dir))) continue;
 for(const file of readdirSync(join(root,dir),{recursive:true}).filter(f=>f.endsWith('.test.mjs'))){
  const name=file.split(/[\\/]/).at(-1).slice(0,-'.test.mjs'.length);
  if(testFiles.has(name))throw Error('Duplicate test basename: '+name);
  testFiles.set(name,{path:join(dir,file),owner:dir==='test'?'integration':dir.split('/')[1]});
 }
}
const covered=new Set(Object.values(suites).flat());
const mismatch=[...[...testFiles.keys()].filter(f=>!covered.has(f)),...[...covered].filter(f=>!testFiles.has(f))];
if(mismatch.length) throw Error('Classify every test file in tools/test-suites.mjs: '+mismatch.join(', '));
const unitGroups=Object.fromEntries([['mcp-unit','mcp'],['workbench-unit','workbench'],['integration','integration']].map(
 ([profile,owner])=>[profile,unit.filter(f=>testFiles.get(f).owner===owner)]
));
const env={...process.env,TEST_BROWSER:'0',FLOW_BROWSER_TEST:'0',STUDIO_SLOT_CDP_TEST:'0'};
delete env.FLOW_TEST_CHROMIUM;
const selected=process.argv[2]??'unit';
let stopped=false;
function requireNative() {
 const ff=process.env.FFMPEG || (existsSync('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg')?'/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg':'ffmpeg');
 for(const [command,args] of [['python3',['-V']],['ffprobe',['-version']],[ff,['-hide_banner','-filters']]]) {
   const probe=spawnSync(command,args,{encoding:'utf8',timeout:15_000,maxBuffer:8*1024*1024});
   if(probe.status!==0 || (command===ff&&!probe.stdout.includes(' ass '))) throw Error('Native media suite requires Python 3, ffprobe and FFmpeg with libass: '+command);
 }
}

if (selected==='list') {
 console.log(JSON.stringify({...suites,...unitGroups},null,2));
} else if(selected==='phase5') {
 requireNative();
 const layout=await run(process.execPath,['tools/acceptance/workbench-phase5-layout.mjs'],{...env,STUDIO_TEST_PROFILE:'phase5'},600_000);
 const trial=!stopped&&await run(process.execPath,['tools/acceptance/workbench-phase5-trial.mjs'],{...env,STUDIO_TEST_PROFILE:'phase5'},600_000);
 if(!layout||!trial||stopped)process.exitCode=1;
} else if(selected==='acceptance'||selected==='phase2'||selected==='phase3'||selected==='phase4'||selected==='phase6'||selected==='visual') {
 requireNative();
 const script=selected==='phase6'?'tools/acceptance/workbench-phase6.mjs':selected==='phase4'?'tools/acceptance/workbench-phase4.mjs':selected==='phase3'?'tools/acceptance/workbench-phase3.mjs':selected==='visual'?'tools/acceptance/workbench-mobile-visual.mjs':selected==='phase2'?'tools/acceptance/workbench-phase2.mjs':'tools/acceptance/workbench.mjs';
 if(!await run(process.execPath,[script],{...env,STUDIO_TEST_PROFILE:selected},selected==='phase2'||selected==='phase3'||selected==='phase4'||selected==='phase6'||selected==='visual'?600_000:480_000))process.exitCode=1;
} else {
 const filesByProfile={...suites,...unitGroups};
 if (!Object.hasOwn(filesByProfile,selected) && selected!=='all') throw Error('Unknown test suite: '+selected);
 if(Object.hasOwn(unitGroups,selected) && !unitGroups[selected].length) throw Error('Empty unit suite: '+selected);
 // Run one file at a time, with its name printed immediately. Node buffers
 // concurrent files' TAP; a stuck later worker can otherwise look like the
 // last printed file is stalled. Also avoid concurrent Chromium/FFmpeg startup.
 const profiles=selected==='all'?Object.keys(suites):[selected];
 let failed=false;
 if(profiles.includes('media')||profiles.includes('video')) requireNative();
 for(const profile of profiles){
  for(const file of filesByProfile[profile]){
   if(stopped)break;
   const testEnv={...env,STUDIO_TEST_PROFILE:Object.hasOwn(unitGroups,profile)?'unit':profile};
   const args=['--test','--test-concurrency=1','--test-timeout=120000'];
   if(profile==='flow'){
    if(file==='flow-browser'){testEnv.FLOW_BROWSER_TEST='1';if(process.env.FLOW_TEST_CHROMIUM)testEnv.FLOW_TEST_CHROMIUM=process.env.FLOW_TEST_CHROMIUM;}
    if(file==='tab-cdp')testEnv.STUDIO_SLOT_CDP_TEST='1';
    if(file==='e2e'){testEnv.TEST_BROWSER='1';args.push('--test-name-pattern=^Neon High');}
    if(file==='tab-slots'){testEnv.TEST_BROWSER='1';args.push('--test-name-pattern=^临时会话旧正文');}
   }
   args.push(testFiles.get(file).path);
   const deadline=file==='flow-browser'?600_000:file==='workbench-storyboard-e2e'?480_000:360_000;
   if(!await run(process.execPath,args,testEnv,deadline))failed=true;
  }
 }
 if(selected==='all'&&!stopped&&!await run(process.execPath,['tools/acceptance/workbench.mjs'],{...env,STUDIO_TEST_PROFILE:'acceptance'},480_000))failed=true;
 if(selected==='all'&&!stopped&&!await run(process.execPath,['tools/acceptance/workbench-phase2.mjs'],{...env,STUDIO_TEST_PROFILE:'phase2'},600_000))failed=true;
 if(selected==='all'&&!stopped&&!await run(process.execPath,['tools/acceptance/workbench-phase3.mjs'],{...env,STUDIO_TEST_PROFILE:'phase3'},600_000))failed=true;
 if(selected==='all'&&!stopped&&!await run(process.execPath,['tools/acceptance/workbench-phase4.mjs'],{...env,STUDIO_TEST_PROFILE:'phase4'},600_000))failed=true;
 if(selected==='all'&&!stopped&&!await run(process.execPath,['tools/acceptance/workbench-phase5-layout.mjs'],{...env,STUDIO_TEST_PROFILE:'phase5'},600_000))failed=true;
 if(selected==='all'&&!stopped&&!await run(process.execPath,['tools/acceptance/workbench-phase5-trial.mjs'],{...env,STUDIO_TEST_PROFILE:'phase5'},600_000))failed=true;
 if(selected==='all'&&!stopped&&!await run(process.execPath,['tools/acceptance/workbench-phase6.mjs'],{...env,STUDIO_TEST_PROFILE:'phase6'},600_000))failed=true;
 if(failed||stopped) process.exitCode=1;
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
