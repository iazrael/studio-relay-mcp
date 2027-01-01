// Translate fixture files into public artifact receipts and bounded wire chunks.
// A test can supply a wrong digest or bytes explicitly to exercise rejection.
import {createHash} from 'node:crypto';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {join,extname} from 'node:path';
const sha=data=>createHash('sha256').update(data).digest('hex');
export function fixtureCall(handler,inputs) {
  const output=new Map(), staged=new Map();
  return async (name,args)=>{
    if(name==='job_artifact_read'){
      const {data,format,claimedHash}=output.get(args.request_id);
      const offset=args.offset??0,chunk=data.subarray(offset,offset+1024*1024);
      return {request_id:args.request_id,sha256:claimedHash,format,filename:args.request_id+'.'+format,bytes:data.length,offset,data:chunk.toString('base64'),eof:offset+chunk.length===data.length};
    }
    if(name==='artifact_stage'){
      const file=args.name??args.sha256+'.'+args.format;
      const bytes=Buffer.concat([staged.get(file)??Buffer.alloc(0),Buffer.from(args.data,'base64')]);staged.set(file,bytes);
      const complete=bytes.length===args.total_bytes;
      if(complete&&inputs){mkdirSync(inputs,{recursive:true});writeFileSync(join(inputs,file),bytes);}
      return {name:file,complete,next_offset:bytes.length};
    }
    const job=await handler(name,args);
    if(job?.status!=='complete'||!job.result?.path)return job;
    const {path,...r}=job.result,data=readFileSync(path),format=r.format??extname(path).slice(1);
    output.set(job.job_id,{data,format,claimedHash:r.sha256??sha(data)});
    return {...job,result:{...r,format,filename:job.job_id+'.'+format,sha256:r.sha256??sha(data),bytes:r.bytes??data.length}};
  };
}
