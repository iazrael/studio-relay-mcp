// Disposable, real workbench HTTP/UI with synthetic provider records and media.
// No browser provider, account, real workspace or external network is used.
import {createRegisteredWorkbench as createWorkbench} from './workbench-fixture.mjs';
import {mockMcp,makeRecord} from './mcp-fixture.mjs';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {PNG} from 'pngjs';
const digest=b=>createHash('sha256').update(b).digest('hex');
function picture(r,g,b){
  const png=new PNG({width:180,height:320});
  for(let i=0;i<png.data.length;i+=4){png.data[i]=r;png.data[i+1]=g;png.data[i+2]=b;png.data[i+3]=255;}
  return PNG.sync.write(png);
}
const reference=picture(48,112,126),output=picture(128,157,67);
export async function startRecoveryFixture({port=0,legacy=false,staticDir}={}){
  const root=await mkdtemp(join(tmpdir(),'studio-recovery-fixture-')), workspaces=join(root,'workspaces'),data=join(root,'mcp');
  const rows=new Map(),calls=[], timers=new Set();
  await mkdir(workspaces);await mkdir(join(data,'inputs'),{recursive:true});await mkdir(join(data,'outputs'),{recursive:true});
  await writeFile(join(data,'inputs','ref.png'),reference);
  const state={rows,root:data};
  let n=0;
  const add=(id,kind,status,attributes={})=>{
    const row=makeRecord(id,kind,{request_id:id,prompt:'示例：晨光中的森林',references:['ref.png']},status,{},{});row.created=new Date(Date.UTC(2027,0,2,5,n++)).toISOString();
    Object.assign(row,attributes);rows.set(id,row);return row;
  };
  const never=add('scene-07-not-sent','draw','blocked',{actions:legacy?[]:['resubmit'],recoveryHint:'中断发生在点击提交之前，本单未提交。请人工检查平台与页面状态后，用新的请求编号重新提交。',error:'准备提交：本次未点击生成。'});
  add('scene-06-unknown','draw','uncertain',{actions:[],unavailable:'没有可自动核对的原网页凭证，无法安全重发。请核实原平台是否已有结果。'});
  add('scene-05-check','draw','uncertain',{actions:['studio_reconcile']});
  add('scene-04-download','draw','download_held',{actions:['job_retry_download'],downloadRetryable:true});
  add('scene-03-held','draw','held',{actions:[],blockingRequestIds:['scene-02-earlier','other-workspace-job'],unavailable:'先处理阻塞任务。'});
  add('scene-02-earlier','draw','held',{actions:['resume']});
  add('scene-01-old','draw','blocked',{actions:[],recovery:'history',replacementId:'scene-01-replacement'});
  add('scene-01-replacement','draw','complete',{actions:[],retryRootId:'scene-01-old',previousRequestId:'scene-01-old'});
  add('voice-paused','tts','blocked',{actions:[],unavailable:'AI Studio 生成已暂停。请先恢复平台状态并重启 MCP，再刷新。'});
  add('other-workspace-job','tts','held',{actions:['resume']});
  state.reply=async(tool,a)=>{
    if(tool!=='job_action')return;
    const r=rows.get(a.request_id);if(!r?.actions?.includes(a.action))throw Error('invalid action');
    calls.push([a.request_id,a.action]);
    if(a.action==='resubmit'){
      const id='retry-scene-07-fixture';
      r.actions=[];r.recovery='history';r.replacementId=id;
      const fresh=add(id,r.kind,'queued',{actions:[],retryRootId:r.retryRootId??r.id,previousRequestId:r.id});
      const timer=setTimeout(async()=>{
        timers.delete(timer);
        const path=join(data,'outputs',id+'.png');await writeFile(path,output);
        fresh.state='complete';fresh.result=JSON.stringify({path,format:'png',bytes:output.length,sha256:digest(output)});
      },750);timers.add(timer);
      return {message:'已使用原参数排队新任务。',replacementId:id};
    }
    if(a.action==='studio_reconcile'&&!a.fingerprint)return {message:'核对原任务',summary:'已找到原页面中的结果，无需重新生成',fingerprint:'a'.repeat(64)};
    if(a.action==='studio_reconcile'&&a.fingerprint!=='a'.repeat(64))throw Error('stale');
    r.state=a.action==='resume'?'queued':'download_queued';r.actions=[];return {message:'已排队'};
  };
  const original=process.env.STUDIO_WORKBENCH_WRITE,auth=process.env.STUDIO_WORKBENCH_USERS;
  process.env.STUDIO_WORKBENCH_WRITE='1';delete process.env.STUDIO_WORKBENCH_USERS;
  let app;
  try{app=createWorkbench({workspacesRoot:workspaces,port,mcp:mockMcp(()=>state),previewCacheDir:null,...(staticDir?{staticDir,legacyFixtureStatic:false}:{})});}
  finally{if(original===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=original;if(auth!==undefined)process.env.STUDIO_WORKBENCH_USERS=auth;}
  await app.start();const base='http://127.0.0.1:'+app.server.address().port;
  const post=(path,body)=>fetch(base+path,{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify(body)});
  const project='第01期-雨林示例';
  for(const id of ['demo','other']){
    const ws=await post('/api/workspaces',{id,name:id==='demo'?'创作演示':'独立工作区'});
    if(ws.status!==201)throw Error(await ws.text());
    const p=await post('/api/projects?workspace='+id,{number:1,name:'雨林示例'});
    if(p.status!==201)throw Error(await p.text());
    const dir=join(workspaces,id,project,'制作');
    const ledger=join(dir,'jobs','studio');await mkdir(ledger,{recursive:true});
    for(const [request_id,r] of rows){
      // Replacement ownership is derived solely from the MCP parent.
      if(r.retryRootId||(id==='other')!==request_id.startsWith('other-workspace'))continue;
      await writeFile(join(ledger,request_id+'.json'),JSON.stringify({request_id,shot:'sample-shot',digest:'a'.repeat(64)}));
    }
    await writeFile(join(dir,'assets','ref.png'),reference);
  }
  return {base,url:base+'/tasks.html?workspace=demo',rows,calls,root,workspaces,project,post,output,
    close:async()=>{for(const timer of timers)clearTimeout(timer);await app.close();await rm(root,{recursive:true,force:true});}};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const demo=await startRecoveryFixture({port:Number(process.env.DEMO_PORT??0)});
  console.log(demo.url);
  const close=async()=>{await demo.close();process.exit(0);};
  process.once('SIGTERM',close);process.once('SIGINT',close);
}
