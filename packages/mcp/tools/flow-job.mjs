import { setTimeout as sleep } from 'node:timers/promises';

// Never retry an ambiguous submit. A previous record always goes through job_status first.
export async function runBatchJob(args,previous,call,{now=()=>performance.now(),wait=sleep,checkOutput,beforeSubmit}={}) {
  const {request_id}=args;
  const timeout=()=>new Error(request_id+' 等待超时。未取消、未重发，请先用 job_status 核对原号。');
  const invoke=async(name,input,remaining=60000)=>{
    if(remaining<=0) throw timeout();
    let timer;
    try {
      const job=await Promise.race([call(name,input),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(timeout()),Math.min(remaining,60000));
      })]);
      if(job?.job_id!==request_id || job.kind!=='flow_video') throw new Error('任务身份不匹配。');
      return job;
    } finally { clearTimeout(timer); }
  };
  const status=remaining=>invoke('job_status',{request_id,expected_flow:args},remaining);
  let job;
  if(previous) job=await status();
  else {
    await beforeSubmit?.();
    job=await invoke('flow_video',args);
  }
  let downloadRequested=false;
  if(previous && job.status==='uncertain' && job.download_retryable) {
    // 生成完成但传输失败的任务（uncertain 且有产物证据）同样只补下载，不重新生成。
    downloadRequested=true;
    job=await invoke('job_retry_download',{request_id});
  }
  if(previous && job.status==='paused') {
    // A completed receipt must never become a new generation, even with a restored DB.
    if(job.resume_action==='submit_same_request' && !previous.clip_id && !previous.sha256) {
      await beforeSubmit?.();
      job=await invoke('flow_video',args);
    } else if(job.resume_action==='job_retry_download') {
      downloadRequested=true;
      job=await invoke('job_retry_download',{request_id});
    } else throw new Error(request_id+' 恢复证据矛盾，请检查原任务。');
  }
  // Budget includes setup, the generator, the download event and the transfer itself.
  const deadline=now()+180000+(job.effective?.timeoutMs??480000)+2*(job.effective?.downloadTimeoutMs??90000);
  let delay=2500;
  for(;;) {
    if(job.status==='complete') {
      if(!job.result?.clip_id || (previous?.clip_id && previous.clip_id!==job.result.clip_id)) throw new Error('素材 ID 不符。');
      if(!previous || !checkOutput || await checkOutput(job.result,previous)) return job;
      if(downloadRequested)
        throw new Error(request_id+' 原产物补下载后仍不可用，请核对原任务。');
      downloadRequested=true;
      job=await invoke('flow_download',{request_id},deadline-now());
      continue;
    }
    if(!['queued','preparing','submitted'].includes(job.status))
      throw new Error(request_id+' '+job.status+' '+(job.error??'请核对原任务'));
    if(now()>=deadline) throw timeout();
    await wait(Math.min(delay,deadline-now()));
    delay=Math.min(delay*2,15000);
    job=await status(deadline-now());
  }
}
