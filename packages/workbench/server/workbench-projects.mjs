// Local authoring only. The HTTP router owns origin, write switch and project whitelist.
import { mkdir, readdir, lstat, realpath, open, unlink, link, rmdir } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
export class ProjectRequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status,message) => { throw new ProjectRequestError(status,message); };
const MAX_UPLOAD = 100*1024*1024;
const formats = new Map([
  ['.jpg',['image','mjpeg']],['.jpeg',['image','mjpeg']],['.png',['image','png']],
  ['.webp',['image','webp']],['.mp4',['video','mov,mp4,m4a,3gp,3g2,mj2']],
  ['.mov',['video','mov,mp4,m4a,3gp,3g2,mj2']],['.webm',['video','matroska,webm']],
  ['.wav',['audio','wav']],['.mp3',['audio','mp3']],['.m4a',['audio','mov,mp4,m4a,3gp,3g2,mj2']]
]);
const missing = err => err.code==='ENOENT';
function safeName(name,max=120) {
  return typeof name==='string' && name.trim()===name && name.length>0 && name.length<=max
    && !name.startsWith('.') && !/[\\/:*?"<>|\x00-\x1f\x7f]/u.test(name)
    && !name.endsWith('.') && !name.endsWith(' ');
}
async function safeDir(path) {
  const s=await lstat(path).catch(err=>{if(missing(err))fail(403,'项目目录不存在或不可写。');throw err;});
  if(!s.isDirectory() || s.isSymbolicLink() || await realpath(path)!==path) fail(403,'项目目录路径不安全。');
  return s;
}
async function assertSameDir(path,before) {
  const after=await safeDir(path);
  if(after.dev!==before.dev||after.ino!==before.ino)fail(409,'项目目录已变化，请重新打开项目。');
}
async function json(req) {
  if (String(req.headers['content-type']??'').split(';')[0].trim()!=='application/json') fail(415,'项目请求必须为 JSON。');
  const chunks=[];let bytes=0;
  for await(const c of req.iterator({destroyOnReturn:false})){bytes+=c.length;if(bytes>8192)fail(413,'项目请求过大。');chunks.push(c);}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{fail(400,'项目请求格式无效。');}
}
const styles={science:{size:86,bgm_db:-18,effects_db:-17},travel:{size:72,bgm_db:-14,effects_db:-9},tutorial:{size:80,bgm_db:-22,effects_db:-24}};
async function reserveIssue(root,n){
  const path=join(root,'.new-episode-'+n);
  try{await mkdir(path,{mode:0o700});}catch(e){if(e.code==='EEXIST')fail(409,'本期正在创建，请刷新核对。');throw e;}
  try{
    const taken=(await readdir(root,{withFileTypes:true})).some(e=>e.isDirectory()&&Number(/^第(\d+)期-/.exec(e.name)?.[1])===n);
    if(taken)fail(409,'本工作区已存在该期号，不覆盖。');
  }catch(e){await rmdir(path);throw e;}
  return ()=>rmdir(path);
}
export async function createProject(req, rootReal, workspace) {
  const data=await json(req);
  if(!data||typeof data!=='object'||Object.keys(data).sort().join(',')!=='name,number'
    || !Number.isSafeInteger(data.number)||data.number<1||data.number>9999||!safeName(data.name,80))fail(400,'请填写 1–9999 的期号和合法项目名称。');
  const id='第' +String(data.number).padStart(2,'0')+'期-'+data.name;
  const path=join(rootReal,id),sub=join(path,'制作');
  await safeDir(rootReal);
  const release=workspace?await reserveIssue(rootReal,data.number):async()=>{};
  try{
    try{await mkdir(path,{mode:0o700});}catch(err){if(err.code==='EEXIST')fail(409,'项目已存在，不覆盖。');throw err;}
    const project=await safeDir(path),created=[];
    try{
      await mkdir(sub,{mode:0o700});created.push(sub);await safeDir(sub);
      const dir=join(sub,'assets');await mkdir(dir,{mode:0o700});created.push(dir);
      const style=styles[workspace?.defaults?.style??'science'];
      const projectDoc=workspace?{shots:[],captions:[],...style,exportPreset:workspace.defaults?.exportPreset??'standard'}:{shots:[],captions:[]};
      const production=workspace?{episode:workspace.id+'_ep'+String(data.number).padStart(2,'0'),steps:[]}:{videos:[]};
      for(const [file,value] of [['draft.json',{shots:[],captions:[]}],['project.json',projectDoc],['production.json',production]]) {
        await assertSameDir(path,project);await safeDir(sub);
        const target=join(sub,file),f=await open(target,'wx',0o600);created.push(target);
        try{await f.writeFile(JSON.stringify(value,null,2)+'\n');await f.sync();}finally{await f.close();}
      }
      return {id,name:id};
    }catch(error){
      // Cleanup only our files, only if the project directory still denotes our inode.
      try{await assertSameDir(path,project);for(const p of created.reverse()){
        const s=await lstat(p).catch(()=>null);if(s?.isDirectory())await rmdir(p);else if(s?.isFile())await unlink(p);
      }await rmdir(path);}catch{/* preserve any unexpected external contents */}
      throw error;
    }
  }finally{await release();}
}
export async function importAsset(req,rootReal,projectId,filename) {
  if(typeof filename==='string'&&/^wb-draw-[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(filename))fail(400,'此文件名保留给可信首帧生成回执，请使用其他名称。');
  if(!/^第\d+期-/.test(projectId)||!safeName(projectId,180)||!safeName(filename))fail(400,'项目或文件名无效。');
  if(String(req.headers['content-type']??'').trim()!=='application/octet-stream')fail(415,'请选择合法媒体文件。');
  const format=formats.get(extname(filename).toLowerCase());if(!format)fail(415,'当前格式不支持。');
  const hinted=Number(req.headers['content-length']);if(Number.isFinite(hinted)&&hinted>MAX_UPLOAD)fail(413,'单个素材不得超过 100 MiB。');
  const project=join(rootReal,projectId),production=join(project,'制作'),dir=join(production,'assets');
  const projectBefore=await safeDir(project);await safeDir(production);const before=await safeDir(dir);
  if(Buffer.byteLength(projectId+'/制作/assets/'+filename)>384)fail(400,'项目名与文件名组合过长。');
  const dest=join(dir,filename),tmp=join(dir,'.import-'+randomUUID()+extname(filename).toLowerCase());
  if(await lstat(dest).catch(err=>{if(!missing(err))throw err;return null;}))fail(409,'同名素材已存在，不覆盖。');
  const f=await open(tmp,'wx',0o600);let bytes=0;
  try{
    // Iterate without destroying the HTTP stream on size errors, so the router can return 413.
    const stream=req.iterator({destroyOnReturn:false});
    for await(const chunk of stream){
      bytes+=chunk.length;if(bytes>MAX_UPLOAD)fail(413,'单个素材不得超过 100 MiB。');
      await f.writeFile(chunk);
    }
    if(!bytes || !req.complete)fail(400,'素材为空或上传不完整。');
    await f.sync();await f.close();
    const [kind,expected]=format;
    // Force the expected demuxer and deny network/nested input protocols.
    const demuxer=kind==='image'?({mjpeg:'jpeg_pipe',png:'png_pipe',webp:'webp_pipe'}[expected]):expected.split(',')[0];
    const inputOptions=['-protocol_whitelist','file','-f',demuxer,...(demuxer==='mov'?['-enable_drefs','0']:[])];
    let probe;
    try{const {stdout}=await exec('ffprobe',['-v','error',...inputOptions,'-show_entries','format=format_name:stream=codec_type,codec_name,width,height','-of','json',tmp],{timeout:20_000,maxBuffer:64*1024});probe=JSON.parse(stdout);}
    catch{fail(415,'文件不是可识别媒体，或媒体已损坏。');}
    const streams=probe.streams??[], actual=probe.format?.format_name??'';
    if(kind==='image' ? !streams.some(s=>s.codec_type==='video'&&s.codec_name===expected&&s.width>0&&s.height>0)|| !/^(jpeg|png|webp)_pipe$/.test(actual)
      : !expected.split(',').some(tag=>actual.split(',').includes(tag))||!streams.some(s=>s.codec_type===kind))fail(415,'媒体实际格式与扩展名不匹配。');
    // Verify the first decoded frame/audio interval as well as the container metadata.
    try{await exec('ffmpeg',['-nostdin','-v','error','-xerror',...inputOptions,'-i',tmp,...(kind==='audio'?['-map','0:a:0','-t','0.1']:['-map','0:v:0','-frames:v','1']),'-f','null','-'],{timeout:20_000,maxBuffer:64*1024});}
    catch{fail(415,'媒体无法解码。');}
    await assertSameDir(project,projectBefore);await safeDir(production);await assertSameDir(dir,before);
    try{await link(tmp,dest);}catch(err){if(err.code==='EEXIST')fail(409,'同名素材已存在，不覆盖。');throw err;}
    return {name:filename,path:'制作/assets/'+filename,kind,bytes};
  }finally{await f.close().catch(()=>{});try{await assertSameDir(dir,before);await unlink(tmp);}catch{/* directory was changed, never touch another location */}}
}
