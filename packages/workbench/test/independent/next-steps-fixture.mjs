// Standalone workbench fixture for blind interaction reviews. Own temporary projects, real HTTP/UI, fake generation.
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync, copyFileSync, rmSync} from 'node:fs';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createWorkbench} from '../workbench-fixture.mjs';
import {mockMcp,config} from '../mcp-fixture.mjs';
import {inputMedia} from '../acceptance/phase2-fixture.mjs';

export async function startNextStepsFixture({port=0,spa=false}={}){
  process.env.STUDIO_WORKBENCH_WRITE='1';
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'studio-next-step-fixture-')));
  const projects=join(dir,'projects'),studio=join(dir,'fake-mcp');
  for(const d of [projects,join(studio,'inputs'),join(studio,'outputs')])mkdirSync(d,{recursive:true});
  const media=inputMedia(join(dir,'inputs'));
  const rows=new Map(),submissions=[];
  const queue={studio:{root:studio},config,rows,paused:new Map(),
    submit(kind,args){submissions.push({kind,args});assert.ok(!rows.has(args.request_id));
      rows.set(args.request_id,{id:args.request_id,kind,args:JSON.stringify(args),state:'queued',result:'{}',created:new Date().toISOString()});}};
  const server=createWorkbench({projectsRoot:projects,host:'127.0.0.1',port,mcp:mockMcp(()=>queue),...(spa?{legacyFixtureStatic:false,staticDir:fileURLToPath(new URL('../../frontend/dist',import.meta.url))}:{})});
  let origin;
  const request=async(path,body,method=body===undefined?'GET':'POST')=>{
    const res=await fetch(origin+path,{method,headers:{origin,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json();assert.ok(res.ok||(method==='GET'&&res.status===404&&Number.isInteger(data.version)),path+' '+res.status+' '+JSON.stringify(data));return data;
  };
  const close=async()=>{await server.close();rmSync(dir,{recursive:true,force:true});};
  try{
    await server.start();origin='http://127.0.0.1:'+server.server.address().port;
    const empty=(await request('/api/projects',{number:1,name:'新作'})).id;
    const partial=(await request('/api/projects',{number:2,name:'森林探秘'})).id;
    const complete=(await request('/api/projects',{number:3,name:'湖畔日出'})).id;
    for(const id of [partial,complete]){
      const assets=join(projects,id,'制作','assets');
      for(const file of [media.red,media.blue,media.green])copyFileSync(file,join(assets,basename(file)));
      const api='/api/projects/'+encodeURIComponent(id);
      const original=await request(api+'/storyboard-draft');
      const sources=[media.red,id===partial?null:media.blue,media.green];
      const shots=sources.map((source,i)=>({id:'shot-new-00000000-0000-4000-8000-00000000000'+(i+1),
        draftAdded:true,source:source?'assets/'+basename(source):null,start:0,end:0,duration:4,
        narration:['进入林间。','发现闪亮的水滴。','告别这趟旅程。'][i],
        prompt:['红色林间开场','蓝色水滴特写','绿色旅途收束'][i],referenceIds:[],candidateIds:[],captionTexts:[],locked:false}));
      await request(api+'/storyboard-draft',{baseRevision:0,sources:original.sources,doc:{projectId:id,warnings:original.storyboard.warnings,shots}},'PUT');
    }
    return {origin,projects,dir,empty,partial,complete,media,rows,submissions,close,request};
  }catch(err){await close();throw err;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const fixture=await startNextStepsFixture({port:Number(process.env.WORKBENCH_REVIEW_PORT||0),spa:process.env.WORKBENCH_SPA==='1'});
  console.log(JSON.stringify({url:fixture.origin,projectNames:[fixture.empty,fixture.partial,fixture.complete],media:fixture.media}));
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,async()=>{await fixture.close();process.exit(0);});
}
