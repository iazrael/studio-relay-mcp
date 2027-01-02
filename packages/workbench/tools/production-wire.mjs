// Production commands are clients. Only opaque ids, receipts and verified bytes cross the wire.
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,lstatSync,linkSync,mkdirSync,readFileSync,realpathSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,dirname,extname,join,sep} from 'node:path';
import {readArtifact,stageImage} from '../backend/mcp-client.mjs';

export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export const readRemote=(call,id,result)=>readArtifact({call},id,result);
export const stageRemote=(call,bytes,format,name)=>stageImage({call},bytes,format,name);
const generators=new Set(['draw','tts','lyria','flow_video']);

export function productionWire(client,projectDir) {
  const plans=new Map();
  const key=(name,args)=>JSON.stringify([name,args]);
  async function prepare(name,args) {
    const plan=await client.call('generation_prepare',{tool:name,args});
    if(!/^[a-f0-9]{64}$/.test(plan.plan_sha256)) throw new Error('生成准备回执缺少有效指纹。');
    plans.set(key(name,args),plan);
    return plan;
  }
  const stage=async(name,args)=>{
    if(name==='draw' && args.references?.length) {
      const folder=join(realpathSync(projectDir),'assets');
      if(realpathSync(folder)!==folder) throw new Error('参考图目录不能是软链接。');
      for(const ref of args.references) {
        if(typeof ref!=='string'||basename(ref)!==ref||ref.startsWith('.')||/[\\/\0]/.test(ref)) throw new Error('参考图名称无效。');
        const file=join(folder,ref),stat=lstatSync(file);
        if(!stat.isFile() || realpathSync(file)!==folder+sep+ref || stat.size>20*1024*1024) throw new Error('参考图不是工程内的普通图片或体积过大。');
        const ext=extname(ref).slice(1).toLowerCase();
        await stageImage(client,readFileSync(file),ext==='jpeg'?'jpg':ext,ref);
      }
    }
  };
  const call=async(name,args)=>{
    const plan=generators.has(name) && (plans.get(key(name,args)) ?? await prepare(name,args));
    const value=plan
      ? await client.call('generation_submit',{tool:name,args,plan_sha256:plan.plan_sha256})
      : await client.call(name,args);
    if(!value?.job_id) return value;
    // Never persist or read the MCP service's private result.path, even on a shared machine.
    const {result,...job}=value;
    if(job.status!=='complete') return job;
    const detail=(await client.call('job_detail',{request_id:job.job_id})).job;
    if(!detail || detail.id!==job.job_id || detail.kind!==job.kind || detail.state!=='complete') {
      throw new Error('任务核对时状态已变，请先检查原编号。');
    }
    return {...job,result:detail.result};
  };
  call.prepare=prepare;
  call.stage=stage;
  return call;
}

export function projectAsset(dir,id,format,{create=false}={}) {
  if(!/^[A-Za-z0-9][\w-]{0,79}$/.test(id) || !/^(?:png|jpg|jpeg|webp|wav|mp3|mp4)$/.test(format)) throw new Error('产物文件名无效。');
  const folder=join(realpathSync(dir),'assets');
  if(create) mkdirSync(folder,{recursive:true});
  if(existsSync(folder) && realpathSync(folder)!==folder) throw new Error('素材目录不能是软链接。');
  const path=join(folder,id+'.'+format);
  const st=lstatSync(path,{throwIfNoEntry:false});
  if(st && !st.isFile()) throw new Error('素材必须是普通文件。');
  return path;
}

export function artifactFormat(result,kind) {
  const format=result?.format ?? extname(result?.filename ?? '').slice(1).toLowerCase();
  const allowed=kind==='draw'?['png','jpg','jpeg','webp']:kind==='flow_video'?['mp4']:['wav','mp3'];
  if(!allowed.includes(format)) throw new Error('原任务返回了不匹配的产物格式。');
  return format;
}

export function verifyBytes(data,result,pin) {
  const sha=digest(data);
  if(!data.length || result.bytes!==data.length || sha!==result.sha256 || (pin && pin!==sha)) throw new Error('文件长度或指纹变化，请核对原任务。');
  return sha;
}

// Write to a new inode; neither a crash nor a concurrent run may clobber an adopted asset.
export function storeAsset(path,data) {
  const tmp=join(dirname(path),'.'+basename(path)+'.'+randomUUID());
  writeFileSync(tmp,data,{flag:'wx',mode:0o600});
  try {
    try { linkSync(tmp,path); }
    catch(e) {
      if(e.code!=='EEXIST') throw e;
      if(!lstatSync(path).isFile() || digest(readFileSync(path))!==digest(data)) throw new Error('素材冲突，保留原文件：'+basename(path));
    }
  } finally { unlinkSync(tmp); }
}
