import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,realpath,rename,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {generationRecords,sha,workbenchCandidates} from '../server/workbench-generation-ledger.mjs';
import {firstFramePin} from '../server/workbench-first-frame.mjs';
import {handleNarrations,narrationPin} from '../server/workbench-narration.mjs';
const exec=promisify(execFile),tool=fileURLToPath(new URL('../tools/register-workspace.mjs',import.meta.url));
const digest=v=>sha(JSON.stringify(v));
const project='第01期-影子',title='科普';
async function migrate(root,id='science',apply=false){
  const {stdout}=await exec(process.execPath,[tool,'--root',root,'--id',id,'--name',title,...(apply?['--apply']:[])]);
  return JSON.parse(stdout);
}
test('原地登记：十二期及公共目录不移动，三类旧台账与媒体均经核验后可携带；缺失台账不认领',async t=>{
 const tmp=await realpath(await mkdtemp(join(tmpdir(),'ws-register-')));t.after(()=>rm(tmp,{recursive:true,force:true}));
 const root=join(tmp,'old'),dir=join(root,project,'制作'),mk=d=>mkdir(join(dir,d),{recursive:true});
 await Promise.all(['jobs','assets','.workbench-first-frames','.workbench-narrations','workbench-generations'].map(mk));
 for(let i=2;i<=12;i++)await mkdir(join(root,'第'+String(i).padStart(2,'0')+'期-样片'));
 for(const name of ['Inbox','品牌','角色库','音效库'])await mkdir(join(root,name));
 for(const name of ['README.md','反常识科普.md','工程规范.md','watermarks.json'])await writeFile(join(root,name),'original');
 const bytes=Buffer.from('local media: no outside services'),hash=sha(bytes);
 const put=(rel,x)=>writeFile(join(dir,rel),Buffer.isBuffer(x)?x:JSON.stringify(x));
 const tts={projectId:project,revision:1,text:'旁白',model:'local',plan:{modelId:'local'}},audio='wb-tts-'+digest([root,tts]);
 await put('.workbench-narrations/'+audio+'.json',{format:1,requestId:audio,input:tts});
 await put('.workbench-narrations/'+audio+'.receipt',{requestId:audio,format:'wav',bytes:bytes.length,duration:1,sha256:hash});await put('assets/'+audio+'.wav',bytes);
 const draw={...tts,shotId:'a',source:null,sourceSha:null,prompt:'图',references:[],session:'old-session',plan:{modelId:'local',sessionKey:'draw:named:old-session'},options:{}},image='wb-draw-'+digest([root,draw]);
 await put('.workbench-first-frames/'+image+'.json',{format:1,requestId:image,input:draw});
 await put('.workbench-first-frames/'+image+'.receipt',{requestId:image,format:'png',bytes:bytes.length,sha256:hash,imageKey:hash,width:1,height:1});await put('assets/'+image+'.png',bytes);
 const inputs={projectId:project,shotId:'a',revision:1,args:{prompt:'视频'}},inputDigest=digest(inputs),d=digest({rootReal:root,inputDigest}),video='wb-flow-'+d,args={request_id:video,...inputs.args};
 await put('workbench-generations/'+video+'.json',{format:1,projectId:project,shotId:'a',revision:1,requestId:video,inputs,inputDigest,digest:d,args,argsDigest:digest(args)});
 await put('jobs/'+video+'.json',{args,clip_id:'old',sha256:hash});await put('assets/'+video+'.mp4',bytes);
 const lost='wb-draw-'+'0'.repeat(64);await put('assets/'+lost+'.png',bytes);await put('jobs/unknown.json',{});
 // Corrupt output is never attested even if original task registration exists.
 const wrong={...tts,text:'another'},wrongId='wb-tts-'+digest([root,wrong]);
 await put('.workbench-narrations/'+wrongId+'.json',{format:1,requestId:wrongId,input:wrong});
 await put('.workbench-narrations/'+wrongId+'.receipt',{requestId:wrongId,format:'wav',sha256:hash,bytes:bytes.length,duration:1});await put('assets/'+wrongId+'.wav',Buffer.alloc(bytes.length));
 const preview=await migrate(root);
 assert.equal(preview.projects.length,12);assert.deepEqual(new Set(preview.pending.map(v=>v.id)),new Set([lost,'unknown',wrongId]));
 assert.equal(preview.created.length,5);await assert.rejects(access(join(root,'AGENTS.md')),{code:'ENOENT'});
 const done=await migrate(root,'science',true);assert.deepEqual(done.created,preview.created);
 assert.deepEqual((await migrate(root,'science',true)).created,[]);
 assert.equal((await readFile(join(root,'README.md'),'utf8')),'original');
 assert.match(await readFile(join(root,'AGENTS.md'),'utf8'),/工程规范.md/);
 const moved=join(tmp,'moved');await rename(root,moved);
 const next=join(moved,project,'制作');
 assert.equal((await firstFramePin(next,project,'assets/'+image+'.png','a')).sha256,hash);
 assert.equal((await narrationPin(next,project,audio+'.wav')).sha256,hash);
 assert.equal(await narrationPin(next,project,wrongId+'.wav'),null);
 assert.equal((await generationRecords(next,project))[0].requestId,video);assert.equal((await workbenchCandidates(next,project))[0].sha256,hash);
 // Changing only immutable manifest identity cannot adopt old grants.
 const manifest=JSON.parse(await readFile(join(moved,'workspace.json')));await writeFile(join(moved,'workspace.json'),JSON.stringify({...manifest,id:'travel'}));
 assert.equal(await firstFramePin(next,project,'assets/'+image+'.png','a'),null);
 assert.equal(await narrationPin(next,project,audio+'.wav'),null);assert.equal((await generationRecords(next,project)).length,0);
});
test('新旁白的手动核对预览：同工作区搬家编号不变，同名异工作区编号不同，破损 manifest 拒绝核对',async t=>{
 const tmp=await realpath(await mkdtemp(join(tmpdir(),'ws-new-job-')));t.after(()=>rm(tmp,{recursive:true,force:true}));
 let root=join(tmp,'src');await mkdir(join(root,project,'制作'),{recursive:true});await migrate(root,'science',true);
 const mcp={call:async(name)=>{if(name==='job_revision')return {available:true,paused:[]};if(name==='generation_prepare')return {model:{id:'zh'},plan:{modelId:'zh'},plan_sha256:'sample'};throw Error('unexpected '+name);}};
 const preview=async()=>{const res=await handleNarrations({rootReal:root,projectId:project,method:'GET',mcp,readDraft:async()=>({body:{version:1,sources:{},writable:{enabled:true},draft:{timeline:{authored:{narrationText:'人说话'}}}}})});return res.body.preview;};
 const first=await preview();assert.match(first.requestId,/^wb-tts-[a-f0-9]{64}$/);
 const next=join(tmp,'moved');await rename(root,next);root=next;assert.equal((await preview()).requestId,first.requestId);
 const file=join(root,'workspace.json'),m=JSON.parse(await readFile(file));await writeFile(file,JSON.stringify({...m,id:'travel'}));assert.notEqual((await preview()).requestId,first.requestId);
 await writeFile(file,JSON.stringify({...m,id:'../bad'}));assert.equal(await preview(),null);
});
