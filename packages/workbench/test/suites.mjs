import { existsSync, readdirSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const suites={
 unit:['workbench-task-recovery','workbench-playback-http','workbench-auth','workbench-render-journal-read','workbench-workspaces','workbench-workspace-migration','workbench-actions', 'workbench-ai-context', 'workbench-ai-storyboard', 'workbench-ai', 'workbench-cloudcli-check', 'workbench-cloudcli', 'workbench-draft-concurrency', 'workbench-draft', 'workbench-planning', 'workbench-readiness', 'workbench-events', 'workbench-export-http', 'workbench-render-edits', 'workbench-shot-generation-memory', 'workbench-shot-review', 'workbench-storyboard-edit', 'workbench-storyboard-integration', 'workbench-storyboard', 'workbench-tasks', 'workbench-timeline', 'workbench', 'production', 'flow-job'],
 browser:[
 'workbench-auth-ui','workbench-spa-navigation','workbench-spa-tasks','workbench-next-steps-ui','workbench-workspaces-ui','workbench-authoring-ui','workbench-actions-ui','workbench-task-recovery','workbench-actions','workbench-ai-ui','workbench-cloudcli',
 'workbench-first-frame-ui','workbench-modal-close-ui','workbench-planning-ui','workbench-readiness-ui','workbench-render-ui','workbench-project-shell','workbench-project-authoring','workbench-shot-generation','workbench-shot-review','workbench-review-records','workbench-storyboard-ai-e2e',
 'workbench-storyboard-e2e','workbench-storyboard-ui','workbench-tasks-ui',
 'workbench-timeline-mute','workbench-timeline-playback','workbench-timeline-recovery','workbench-unified-playback-ui',
 'workbench-timeline-ui','workbench-ui',
],
 media:['workbench-task-recovery','workbench-timeline-preview-http','workbench-first-frame','workbench-preview','workbench-review-records','workbench-narration','workbench-render-jobs','workbench-render-edits','workbench-timeline-export'],
 native:['video'],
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
function requireNative() {
 const ff=process.env.FFMPEG || (existsSync('/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg')?'/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg':'ffmpeg');
 for(const [command,args] of [['python3',['-V']],['ffprobe',['-version']],[ff,['-hide_banner','-filters']]]) {
   const probe=spawnSync(command,args,{encoding:'utf8',timeout:15_000,maxBuffer:8*1024*1024});
   if(probe.status!==0 || (command===ff&&!probe.stdout.includes(' ass '))) throw Error('Native media suite requires Python 3, ffprobe and FFmpeg with libass: '+command);
 }
}

const profileFor=profile=>profile==='browser'?'workbench':profile;
async function runSuite(profile){
 let failed=false;
 if(['media','native'].includes(profile))requireNative();
 for(const file of suites[profile]){
  if(stopped)break;
  const testEnv={...env,STUDIO_TEST_PROFILE:profileFor(profile)};
  const args=['--test','--test-concurrency=1','--test-timeout=120000'];
  args.push(files.get(file));
  const deadline=file==='flow-browser'?600_000:file==='workbench-storyboard-e2e'?480_000:360_000;
  if(!await run(process.execPath,args,testEnv,deadline))failed=true;
 }
 return !failed&&!stopped;
}
const acceptance=[
 ['workbench',480_000],['workbench-phase2',600_000],['workbench-phase3',600_000],
 ['workbench-phase4',600_000],['workbench-phase5-layout',600_000],['workbench-phase5-trial',600_000],
 ['workbench-phase6',600_000],['workbench-mobile-visual',600_000],
];
const acceptanceFiles=readdirSync(join(root,'test','acceptance')).filter(f=>f.endsWith('.mjs')&&!f.endsWith('-fixture.mjs')).map(f=>f.slice(0,-4));
const acceptanceNames=acceptance.map(([name])=>name);
const acceptanceMismatch=[...acceptanceFiles.filter(f=>!acceptanceNames.includes(f)),...acceptanceNames.filter(f=>!acceptanceFiles.includes(f))];
if(acceptanceMismatch.length)throw Error('Classify every acceptance script in test/suites.mjs: '+acceptanceMismatch.join(', '));
async function runAcceptance(){
 requireNative();let failed=false;
 const selection=process.argv.slice(3);
 if(selection.some(name=>!acceptance.some(([file])=>file===name)))throw Error('Unknown acceptance scenario: '+selection.join(', '));
 const cases=selection.length?acceptance.filter(([file])=>selection.includes(file)):acceptance;
 for(const [file,deadline] of cases){
  if(stopped)break;
  if(!await run(process.execPath,['test/acceptance/'+file+'.mjs'],{...env,STUDIO_TEST_PROFILE:'acceptance'},deadline))failed=true;
 }
 return !failed&&!stopped;
}
async function runNative(){
 const pythonTests=readdirSync(join(root,'test')).filter(name=>name.endsWith('_test.py'));
 if(!pythonTests.length)throw Error('Native Python test suite is empty');
 const mediaOk=await runSuite('native');
 if(stopped)return false;
 const pythonOk=await run(process.env.PYTHON||'python3',['-m','unittest','discover','-s','test','-p','*_test.py','-v'],{...env,PYTHONPATH:join(root,'tools'),STUDIO_TEST_PROFILE:'native'},480_000);
 return mediaOk&&pythonOk;
}
if(selected==='list') console.log(JSON.stringify(suites,null,2));
else {
 const profiles=selected==='all'?[...Object.keys(suites),'acceptance']: [selected];
 let failed=false;
 for(const profile of profiles){
  if(stopped)break;
  if(profile==='acceptance'){if(!await runAcceptance())failed=true;continue;}
  if(profile==='native'){if(!await runNative())failed=true;continue;}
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
