// A workspace is portable: this file and AGENTS.md live next to the issue folders.
// Only operator-provided roots are followed. The API never accepts filesystem paths.
import {readFile,lstat,realpath,readdir,mkdir,writeFile,unlink,rmdir} from 'node:fs/promises';
import {join} from 'node:path';

export class WorkspaceError extends Error {
  constructor(status,message){ super(message); this.status=status; }
}
const fail=(s,m)=>{throw new WorkspaceError(s,m);};
export const validWorkspaceId=id=>typeof id==='string'&&/^[a-z][a-z0-9_]{0,19}$/.test(id);
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const relativeRef=v=>typeof v==='string'&&v.length<=300&&!/[\\:\x00-\x1f]/.test(v)&&v.split('/').every(p=>p&&p!=='.'&&p!=='..');
export function validateWorkspace(m) {
  if(!obj(m)||m.schemaVersion!==1||!validWorkspaceId(m.id)||typeof m.name!=='string'||!m.name.trim()||m.name!==m.name.trim()||m.name.length>80||/[\x00-\x1f]/.test(m.name)) fail(400,'工作区编号、名称或版本无效。');
  if(m.defaults!==undefined&&(!obj(m.defaults)||Object.keys(m.defaults).some(k=>!['style','exportPreset'].includes(k))||
    (m.defaults.style!==undefined&&!['science','travel','tutorial'].includes(m.defaults.style))||
    (m.defaults.exportPreset!==undefined&&!['standard','enhanced'].includes(m.defaults.exportPreset)))) fail(400,'工作区默认风格或导出规格无效。');
  for(const key of ['guide','watermarkConfig'])if(m[key]!==undefined&&!relativeRef(m[key]))fail(400,'配置文件须使用工作区内相对路径。');
  return m;
}
export async function readWorkspaceManifest(root){
  for(const name of ['workspace.json','AGENTS.md']){
    const stat=await lstat(join(root,name));
    if(!stat.isFile()||(name==='workspace.json'&&stat.size>65536))fail(400,'工作区配置或 AGENTS.md 无效。');
  }
  return validateWorkspace(JSON.parse(await readFile(join(root,'workspace.json'),'utf8')));
}
export function createWorkspaceRegistry({projectsRoot,workspacesRoot}){
  // Preserve a previously seen workspace as offline if its removable volume goes away.
  const known=new Map();
  async function discover(){
    const paths=new Set(projectsRoot?[projectsRoot]:[]);let collection;
    if(workspacesRoot)try{
      collection=await realpath(workspacesRoot);
      for(const e of await readdir(collection,{withFileTypes:true}))if(e.isDirectory()&&!e.name.startsWith('.'))paths.add(join(collection,e.name));
    }catch{collection=null;}
    const byId=new Map(),rejected=new Set();
    for(const path of paths)try{
      const root=await realpath(path),manifest=await readWorkspaceManifest(root),id=manifest.id;
      if(rejected.has(id))continue;
      if(byId.has(id)&&byId.get(id).root!==root){rejected.add(id);byId.delete(id);continue;}
      byId.set(id,{root,path,manifest,available:true});
    }catch{/* absent or not a workspace: never create a replacement */}
    for(const [id,entry] of known)if(!byId.has(id)&&!rejected.has(id))byId.set(id,{...entry,available:false});
    for(const [id,entry] of byId)known.set(id,entry);
    return {byId,collection,rejected};
  }
  const publicInfo=e=>({id:e.manifest.id,name:e.manifest.name,available:e.available,...(e.manifest.defaults?{defaults:e.manifest.defaults}:{})});
  return {
    async available(){return [...(await discover()).byId.values()].filter(w=>w.available);},
    async list(writable){const {byId,collection}=await discover();return {workspaces:[...byId.values()].map(publicInfo).sort((a,b)=>a.id.localeCompare(b.id)),writable,canCreate:writable&&!!collection};},
    async get(id){if(!validWorkspaceId(id))fail(400,'请先选择工作区。');const {byId,rejected}=await discover();
      if(rejected.has(id))fail(409,'多个目录声明相同工作区编号。');const entry=byId.get(id);if(!entry)fail(404,'工作区不存在或尚未登记。');if(!entry.available)fail(503,'工作区未连接，请检查挂载和配置。');return entry;},
    async create(data){
      if(!obj(data)||Object.keys(data).some(k=>!['id','name','defaults'].includes(k)))fail(400,'创建工作区只接受编号、名称和默认设置。');
      const m=validateWorkspace({schemaVersion:1,...data}),{byId,collection,rejected}=await discover();
      if(!collection)fail(503,'未配置或未连接工作区集合目录。');
      if(byId.has(m.id)||rejected.has(m.id))fail(409,'工作区编号已存在。');
      const dir=join(collection,m.id);
      try{await mkdir(dir,{mode:0o700});}catch(e){if(e.code==='EEXIST')fail(409,'目录已存在，不会覆盖。');throw e;}
      const created=[];
      try{
        for(const [name,value] of [['AGENTS.md','# '+m.name+'\n\n先阅读 workspace.json；每期视频独立存放在第 NN 期目录中。\n'],['workspace.json',JSON.stringify(m,null,2)+'\n']]){
          const path=join(dir,name);await writeFile(path,value,{flag:'wx',mode:0o600});created.push(path);
        }
      }catch(e){for(const file of created.reverse())await unlink(file).catch(()=>{});await rmdir(dir).catch(()=>{});throw e;}
      return publicInfo({manifest:m,available:true});
    }
  };
}
