// One-time, offline, additive registration. Stop all writers before --apply.
// The manifest is installed last. Re-running after interruption verifies and reuses
// earlier immutable proofs. Original media, jobs, ledgers and Markdown are never edited.
import {lstat,readdir,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {validateRenderJournal,JOURNAL_NAME} from '../backend/workbench-render-jobs.mjs';
import {sha} from '../backend/workbench-generation-ledger.mjs';
import {parseArgs} from 'node:util';
import {safeBytes,once,validRecord,generationReceipt,migrationProof,hasMigrationProof} from '../backend/workbench-generation-ledger.mjs';
import {validFirstFrameRecord,verifiedFirstFrameOutput} from '../backend/workbench-first-frame.mjs';
import {validNarrationRecord,verifiedNarrationOutput} from '../backend/workbench-narration.mjs';
import {nativeCandidates} from '../backend/workbench-shot-candidates.mjs';
import {readWorkspaceManifest,validateWorkspace} from '../backend/workbench-workspaces.mjs';

const formats=[
  {ledger:'.workbench-first-frames',kind:'draw',valid:validFirstFrameRecord,output:verifiedFirstFrameOutput},
  {ledger:'.workbench-narrations',kind:'tts',valid:validNarrationRecord,output:verifiedNarrationOutput},
  {ledger:'workbench-generations',kind:'flow',valid:(r,o,p,id)=>validRecord(r,id,p,o),output:generationReceipt},
];
const localStat=p=>lstat(p).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
const text=x=>Buffer.from(JSON.stringify(x,null,2)+'\n');
const parse=b=>{try{return JSON.parse(b);}catch{return null;}};
async function children(p){
  const s=await localStat(p);if(!s)return [];
  if(!s.isDirectory()||await realpath(p)!==p)throw Error('非独立目录：'+p);
  return readdir(p,{withFileTypes:true});
}
// Legacy SQLite is read only by this explicit offline converter. A journal
// with a live owner, damaged row or outstanding WAL/hot journal is a blocker;
// report before writing any file, do not silently lose the history.
async function renderConversion(dir,projectId){
  const renders=join(dir,'renders');
  if(!await localStat(renders))return null;
  await children(renders);
  const path=join(renders,'.jobs.sqlite');
  if(!await localStat(path))return null;
  const bytes=await safeBytes(renders,'.jobs.sqlite');
  if(!bytes)throw Error(projectId+'：旧渲染日志不可读。');
  for(const suffix of ['-wal','-shm','-journal'])if(await localStat(path+suffix))
    throw Error(projectId+'：旧渲染日志存在 '+suffix+'，请先在旧版正常结束任务并关闭服务。');
  const hash=sha(bytes);
  if(await localStat(join(renders,JOURNAL_NAME))){
    const current=parse(await safeBytes(renders,JOURNAL_NAME));
    if(validateRenderJournal(current,projectId).legacySha256!==hash)throw Error(projectId+'：旧渲染日志与已转换历史不一致，不覆盖。');
    return null;
  }
  const db=new DatabaseSync(path,{readOnly:true});
  let jobs;
  try{jobs=db.prepare('SELECT * FROM jobs ORDER BY rowid').all().map(row=>({...row,data:JSON.parse(row.data)}));}
  finally{db.close();}
  const journal={schemaVersion:1,legacySha256:hash,jobs};
  validateRenderJournal(journal,projectId);
  for(const row of jobs){
    if(!['queued','running'].includes(row.status))continue;
    let alive=true;
    try{process.kill(row.pid,0);}catch(e){if(e.code==='ESRCH')alive=false;else throw e;}
    if(alive)throw Error(projectId+'：旧渲染任务仍有活跃进程，关闭旧服务再转换。');
    row.status='interrupted';row.data={...row.data,status:'interrupted',stage:'done',error:{code:'LOCAL_RENDER_INTERRUPTED',message:'上次服务异常退出，未自动重试。请核对素材后重新创建任务。'}};
  }
  if(!(await safeBytes(renders,'.jobs.sqlite'))?.equals(bytes))throw Error(projectId+'：旧渲染日志在转换期间发生变化。');
  return text(journal);
}
export async function registerWorkspace({root,id,name,apply=false}){
  if(!root)throw Error('需要 --root。');
  validateWorkspace({schemaVersion:1,id,name});
  root=await realpath(resolve(root));
  const writes=[],pending=[],projects=[],origin={workspaceId:id};
  const intend=(dir,relative,bytes)=>writes.push({dir,relative,bytes});
  const existing=await localStat(join(root,'workspace.json'));
  if(existing){const m=await readWorkspaceManifest(root);if(m.id!==id||m.name!==name)throw Error('既有 workspace.json 的 id/name 不符，不会覆盖。');}
  const known=async file=>(await localStat(join(root,file)))?.isFile();
  const guide=await known('反常识科普.md')?'反常识科普.md':undefined;
  const watermarkConfig=await known('watermarks.json')?'watermarks.json':undefined;
  const references=(await Promise.all(['README.md','工程规范.md',guide].filter(Boolean).map(async file=>await known(file)?'- ['+file+']('+file+')':null))).filter(Boolean);
  for(const project of await children(root)){
    if(!project.isDirectory()||!/^第\d+期-/.test(project.name))continue;
    const projectId=project.name,dir=join(root,projectId,'制作');projects.push(projectId);
    const contents=await children(dir);
    if(!contents.length)continue;
    const history=await renderConversion(dir,projectId);if(history)intend(join(dir,'renders'),JOURNAL_NAME,history);
    const assets=await children(join(dir,'assets')),jobs=await children(join(dir,'jobs')),seen=new Set();
    const warn=(id,reason)=>pending.push({project:projectId,id,reason});
    const doc=parse(await safeBytes(dir,'project.json',4*1024*1024));
    for(const c of await nativeCandidates(dir,doc,doc?.shots??[]))seen.add(c.id);
    for(const f of formats){
      const ids=new Set(),entries=await children(join(dir,f.ledger));
      const prefix='wb-'+f.kind+'-',isId=s=>new RegExp('^'+prefix+'[a-f0-9]{64}$').test(s);
      for(const {name} of entries){const base=name.split('.')[0];if(isId(base))ids.add(base);}
      for(const {name} of [...assets,...jobs]){const base=name.split('.')[0];if(isId(base))ids.add(base);}
      for(const requestId of ids){
        seen.add(requestId);
        const path=f.ledger+'/'+requestId,bytes=await safeBytes(dir,path+'.json',256*1024),r=parse(bytes);
        if(!bytes||!r){warn(requestId,'没有可验证的原台账');continue;}
        const old=f.valid(r,root,projectId,requestId);
        const portable=await hasMigrationProof(dir,f.ledger,requestId,projectId,origin,bytes);
        const modern=f.valid(r,origin,projectId,requestId);
        if(!old&&!portable&&!modern){warn(requestId,'原路径或参数与原台账不符');continue;}
        const outputExists=entries.some(e=>e.name===requestId+'.receipt')||assets.some(a=>a.name.startsWith(requestId+'.'))||jobs.some(j=>j.name===requestId+'.json');
        if(outputExists&&!await f.output(dir,r)){warn(requestId,'媒体缺失或与收录回执不符');continue;}
        if(portable||modern)continue;
        if(await localStat(join(dir,path+'.workspace'))){warn(requestId,'已有不同的归属记录，不覆盖');continue;}
        intend(dir,path+'.workspace',text(migrationProof(origin,projectId,requestId,bytes)));
      }
    }
    for(const {name} of jobs)if(name.endsWith('.json')&&!seen.has(name.slice(0,-5)))warn(name.slice(0,-5),'没有已验证的工作台意图或匹配的原生镜头/媒体回执，不认领');
  }
  if(!await localStat(join(root,'AGENTS.md'))){
    intend(root,'AGENTS.md',Buffer.from('# 工作区入口\n\n先读 `workspace.json` 确认工作区，选择对应的第NN期目录，再进入该期的 `制作/`。本地文件是制作数据的来源。\n\n'+references.join('\n')+'\n\n保留原素材、回执及时间轴。不根据文件名猜测任务归属；未确认的任务不要重新提交。\n'));
  }else if(!await known('AGENTS.md'))throw Error('AGENTS.md 不是常规文件。');
  if(!existing)intend(root,'workspace.json',text({schemaVersion:1,id,name,defaults:{style:'science',exportPreset:'standard'},...(guide?{guide}:{}),...(watermarkConfig?{watermarkConfig}:{})}));
  if(apply)for(const {dir,relative,bytes} of writes)await once(dir,relative,bytes);
  return {mode:apply?'apply':'dry-run',workspaceId:id,projects:projects.sort(),created:writes.map(w=>join(w.dir,w.relative).slice(root.length+1)),pending};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{const {values}=parseArgs({options:{root:{type:'string'},id:{type:'string'},name:{type:'string'},apply:{type:'boolean',default:false}}});console.log(JSON.stringify(await registerWorkspace(values),null,2));}
  catch(e){console.error(e.message);process.exitCode=1;}
}
