
export function makeTimelineAuthoring(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;
const {watch, unwatch, reportControls}=libs["playback-diagnostics"];
const {workspaceUrl, workspaceFetch, isMediaUrl, uid, modalCloseButton}=libs["browser"];


// Draft-only, project-relative track editor. Media and narration are explicit
// operations; opening a sheet, scrubbing and undoing never create a job.
const roleNames={captions:'字幕',voice:'旁白',bgm:'配乐',sfx:'音效'};
const n=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
const round=s=>Math.round(s*1000)/1000;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const audioList=assets=>[...assets.values()].filter(a=>a.kind==='audio' && a.path?.startsWith('制作/assets/') && isMediaUrl(a.url,a.id));
let pendingGesture=null;
function ownGesture(cancel){
  pendingGesture?.();pendingGesture=cancel;
  return ()=>{if(pendingGesture===cancel)pendingGesture=null;};
}
if(typeof window!=='undefined'){
  listen(window,'blur',()=>pendingGesture?.());
  listen(window,'pagehide',()=>pendingGesture?.());
  listen(document,'visibilitychange',()=>{if(document.hidden)pendingGesture?.();});
}
function action(text,fn,glyph){const b=n('button',text,'btn');b.type='button';if(glyph)b.dataset.glyph=glyph;b.onclick=fn;return b;}
const states={queued:'已排队',submitted:'已提交',uncertain:'待核对',running:'生成中',generating:'生成中',downloading:'下载中',download_queued:'待下载',abandoned:'已放弃',failed:'失败',blocked:'被阻止',mismatch:'待核对',unverified:'待核对'};
const fingerprint=a=>a.id+':'+a.bytes+':'+(a.sha256??'');
const peaks=new Map();
let waveQueue=Promise.resolve();
// Keep only reduced peak envelopes, not entire decoded recordings. Schedule
// at most one decode; large/long recordings remain editable without a waveform.
function audioPeaks(asset,duration){
  if(!Number.isFinite(duration)||duration<=0||duration>180||!asset?.bytes||asset.bytes>12*1024*1024||!isMediaUrl(asset.url,asset.id))return Promise.resolve(null);
  const key=fingerprint(asset);
  if(peaks.has(key))return peaks.get(key);
  const job=waveQueue.then(async()=>{
    const res=await workspaceFetch(asset.url);if(!res.ok)throw Error('无法读取波形');
    const raw=await res.arrayBuffer();if(raw.byteLength>12*1024*1024)return null;
    const Decoder=window.OfflineAudioContext??window.webkitOfflineAudioContext;
    if(!Decoder)return null;
    const data=await new Decoder(1,1,8000).decodeAudioData(raw);
    const values=new Float32Array(Math.min(2048,data.length));
    for(let ch=0;ch<data.numberOfChannels;ch++){
      const samples=data.getChannelData(ch);
      for(let i=0;i<samples.length;i++){const k=Math.floor(i*values.length/samples.length);values[k]=Math.max(values[k],Math.abs(samples[i]));}
    }
    return {duration:data.duration,values};
  }).catch(()=>null);
  waveQueue=job.then(()=>{});
  if(peaks.size>=16)peaks.delete(peaks.keys().next().value);
  peaks.set(key,job);return job;
}
function paintWave(canvas,wave,lo,hi){
  const ctx=canvas.getContext('2d');if(!ctx)return;
  const w=canvas.width,h=canvas.height;ctx.clearRect(0,0,w,h);
  if(!wave)return;
  const {values,duration}=wave,pxPerBin=values.length/duration;
  ctx.fillStyle=getComputedStyle(canvas).color;
  for(let x=0;x<w;x+=2){
    const i=Math.max(0,Math.floor((lo+x/w*(hi-lo))*pxPerBin));
    const end=Math.min(values.length,Math.ceil((lo+(x+2)/w*(hi-lo))*pxPerBin));
    let peak=0;for(let k=i;k<end;k++)peak=Math.max(peak,values[k]);
    const tall=Math.max(1,peak*(h-2));ctx.fillRect(x,(h-tall)/2,1.5,tall);
  }
}
const cachedDuration=new Map();
function mediaDuration(asset,signal){
  const key=fingerprint(asset);if(cachedDuration.has(key))return Promise.resolve(cachedDuration.get(key));
  return new Promise((resolve,reject)=>{
    const audio=document.createElement('audio');
    const abort=()=>finish(Error('已取消读取'));
    const timer=life.setTimeout(()=>finish(Error('读取音频时长超时，请重新选择。')),8000);
    function finish(error,d){clearTimeout(timer);audio.onloadedmetadata=audio.onerror=null;signal?.removeEventListener('abort',abort);audio.removeAttribute('src');audio.load();
      if(error)reject(error);else{if(cachedDuration.size>=64)cachedDuration.delete(cachedDuration.keys().next().value);cachedDuration.set(key,d);resolve(d);}}
    if(signal?.aborted)return abort();signal?.addEventListener('abort',abort,{once:true});
    audio.preload='metadata';audio.onloadedmetadata=()=>Number.isFinite(audio.duration)&&audio.duration>0?finish(null,audio.duration):finish(Error('音频时长未知'));audio.onerror=()=>finish(Error('音频无法解码'));audio.src=workspaceUrl(asset.url);
  });
}
function trackWave(asset,clip){
  const canvas=n('canvas',undefined,'timeline-clip-wave');canvas.width=140;canvas.height=20;canvas.setAttribute('aria-hidden','true');canvas.dataset.waveAsset=asset.id;
  // Offscreen tracks never initiate a fetch. A render may replace a row
  // before its observer runs: disconnect observers when rows are removed.
  return {canvas,show:async()=>{try{const d=clip.mediaDuration??await mediaDuration(asset);if(!canvas.isConnected)return;const wave=await audioPeaks(asset,d);if(canvas.isConnected&&wave){canvas.width=Math.max(1,Math.min(2048,canvas.clientWidth));paintWave(canvas,wave,clip.sourceIn??0,clip.sourceOut??(clip.end-clip.start));}}catch{/* media is still editable */}}};
}
function input(form,label,type,value){
  const wrap=n('label',label);const e=n(type==='textarea'?'textarea':'input');if(e.tagName==='INPUT')e.type=type;e.value=value??'';if(type==='number'){e.step='0.01';e.min='0';}wrap.append(e);form.append(wrap);return e;
}
function options(form,label,list,value){
  const wrap=n('label',label);const e=n('select');for(const [v,t] of list){const option=n('option',t);option.value=v;e.append(option);}if(value!==undefined)e.value=value;wrap.append(e);form.append(wrap);return e;
}
const checked=(form,label,initial)=>{const wrap=n('label',undefined,'timeline-check');const c=n('input');c.type='checkbox';c.checked=initial;wrap.append(c,document.createTextNode(label));form.append(wrap);return c;};
function stopAudio(e){e.pause();unwatch(e);e.removeAttribute('src');e.load();}
const titleFor=(kind,id)=>(id?'编辑':'添加')+roleNames[kind];

function openTrackSheet(opts){
  if(host.querySelector('dialog.timeline-track-sheet[open]'))return;
  const {kind,id=null,head,model,assetMap,currentEdits,commit,project,canGenerate}=opts;
  const base=currentEdits(), auth=base.authored??{},list=kind==='captions'?'cues':'audioClips',item=auth[list]?.find(x=>x.id===id);
  const title=titleFor(kind,id), dialog=n('dialog',undefined,'timeline-track-sheet');
  const trap=new AbortController(),header=n('header'),body=n('div',undefined,'timeline-sheet-body'),foot=n('footer'),fields=n('div',undefined,'timeline-sheet-grid');
  dialog.setAttribute('aria-label',title);dialog.dataset.track=kind;
  const exit=()=>dialog.close();
  header.append(n('h2',title),modalCloseButton('关闭',exit));dialog.append(header,body,foot);body.append(fields);
  const status=n('output','','timeline-sheet-note');status.setAttribute('aria-live','polite');foot.append(status);
  const report=msg=>{status.textContent=msg;};let busy=false;
  const guarded=async fn=>{if(busy)return;busy=true;try{return await fn();}catch(e){report(e.message);}finally{busy=false;}};
  const apply=action('应用',()=>guarded(async()=>{await save();exit();}),'check');apply.classList.add('btn--primary');
  const update=async(next)=>{
    if(!same(currentEdits(),base))throw Error('草稿已变化。请关闭后重新编辑。');
    if(await commit({...base,authored:next})===false)throw Error('修改未应用，请检查编辑锁或草稿状态。');
  };
  const removeItem=()=>update({...auth,[list]:auth[list].filter(x=>x.id!==id)});
  if(id)foot.append(action('移除',()=>guarded(async()=>{await removeItem();exit();}),'close'));
  foot.append(apply);
  let save;
  if(kind==='captions'){
    const text=input(fields,'字幕文本','textarea',item?.text);text.maxLength=400;
    const start=input(fields,'开始（秒）','number',item?.start??round(head)),end=input(fields,'结束（秒）','number',item?.end??round(Math.min(head+2,model.pictureEnd>head?model.pictureEnd:head+2)));
    const pos=options(fields,'位置',[['top','上方'],['middle','居中'],['bottom','下方']],item?.position??'bottom');
    const size=input(fields,'字号','number',item?.style?.size??86);size.step='1';size.min='42';size.max='120';
    const color=options(fields,'颜色',[['white','白色'],['cream','暖白'],['yellow','黄色']],item?.style?.color??'white');
    const legacy=!auth.cues && model.captions.length>0;
    const replace=legacy?checked(body,'复制原字幕文字和时间，套用统一样式，不再跟随镜头（可恢复原轨）',false):null;
    if(auth.cues && opts.hasLegacyCaptions)body.append(action('恢复原稿字幕轨',()=>guarded(async()=>{if(!window.confirm('移除自编字幕轨并恢复原稿字幕？可撤回。'))return;const next={...auth};delete next.cues;await update(next);exit();})));
    const sample=n('div',undefined,'timeline-cue-sample'),sampleText=n('span');
    sample.setAttribute('aria-hidden','true');sample.append(sampleText);body.append(sample);
    const draw=()=>{sample.dataset.position=pos.value;sampleText.textContent=text.value||'字幕预览';sampleText.dataset.color=color.value;sampleText.style.fontSize=Math.max(8,Math.min(23,Number(size.value)*.16))+'px';};
    fields.addEventListener('input',draw);draw();
    save=async()=>{
      if(legacy&&!replace.checked)throw Error('请先确认复制原字幕；不确认不会替换原字幕轨。');
      const old=auth.cues??model.captions.map(c=>({id:uid(),text:c.text,start:c.start,end:c.end,position:'bottom',style:{size:86,color:'white'}}));
      const cue={id:id??uid(),text:text.value.trim(),start:start.valueAsNumber,end:end.valueAsNumber,position:pos.value,style:{size:size.valueAsNumber,color:color.value}};
      await update({...auth,cues:[...old.filter(c=>c.id!==cue.id),cue].sort((a,b)=>a.start-b.start)});
    };
  }else{
    const assets=()=>audioList(assetMap());const audio=options(fields,'音频素材',[]);const params=n('div',undefined,'timeline-sheet-grid'),advanced=n('details',undefined,'timeline-audio-advanced'),fadeFields=n('div',undefined,'timeline-sheet-grid');advanced.append(n('summary','淡入与淡出'),fadeFields);const imports=n('div',undefined,'timeline-import-row');
    const file=n('input');file.type='file';file.accept='.wav,.mp3,.m4a,audio/wav,audio/mpeg,audio/mp4';file.hidden=true;
    const importBtn=action('导入音频',()=>file.click(),'plus');imports.append(importBtn,file);fields.after(imports);apply.disabled=true;params.hidden=true;advanced.hidden=true;
    const start=input(params,'开始（秒）','number',item?.start??round(head)),lo=input(params,'源入点（秒）','number',item?.sourceIn??0),hi=input(params,'源出点（秒）','number',item?.sourceOut??0);
    const gain=input(params,'增益（dB）','number',item?.gainDb??0);gain.min='-60';gain.max='0';gain.step='0.5';
    const fi=input(fadeFields,'淡入（秒）','number',item?.fadeIn??0),fo=input(fadeFields,'淡出（秒）','number',item?.fadeOut??0);
    const replacement=kind!=='sfx'&&opts.hasLegacySound?checked(body,'替换原稿'+roleNames[kind]+'轨',auth.replaceLegacy?.includes(kind)??false):null;
    if(replacement&&auth.replaceLegacy?.includes(kind))body.append(action('恢复原稿'+roleNames[kind]+'轨',()=>guarded(async()=>{await update({...auth,replaceLegacy:auth.replaceLegacy.filter(k=>k!==kind)});exit();})));
    const player=n('audio');player.controls=true;player.preload='none';player.setAttribute('aria-label','素材试听');
    const wave=n('canvas',undefined,'timeline-sheet-wave');wave.width=480;wave.height=44;wave.setAttribute('aria-label','选区音频波形');
    const feedback=reportControls();feedback.hidden=true;
    const waveNote=n('small','','timeline-wave-note');body.append(wave,waveNote,player,feedback,params,advanced);wave.hidden=true;player.hidden=true;
    let generation=0,duration=0,envelope=null;
    const draw=()=>paintWave(wave,envelope,lo.valueAsNumber||0,hi.valueAsNumber||duration);
    lo.addEventListener('input',draw);hi.addEventListener('input',draw);
    const choices=(chosen)=>{audio.replaceChildren();const first=n('option','选择已导入的录音');first.value='';audio.append(first);for(const a of assets()){const o=n('option',a.name);o.value=a.id;audio.append(o);}audio.value=chosen??'';};
    async function pick(keep=false){
      const seq=++generation;duration=0;envelope=null;report('');apply.disabled=true;params.hidden=true;advanced.hidden=true;draw();wave.hidden=true;waveNote.textContent='';delete wave.dataset.waveAsset;
      const a=assets().find(a=>a.id===audio.value);stopAudio(player);player.hidden=feedback.hidden=!a;if(!a)return;
      player.src=watch(player,workspaceUrl(a.url),kind,'audition');report('正在读取音频时长…');
      try{
        const d=await mediaDuration(a,trap.signal);if(seq!==generation||!dialog.open)return;duration=d;
        if(!keep){lo.value='0';hi.value=String(Math.floor(Math.min(duration,model.pictureEnd>start.valueAsNumber?model.pictureEnd-start.valueAsNumber:duration)*1000)/1000);fi.value='0';fo.value='0';}
        report('');params.hidden=false;advanced.hidden=false;advanced.open=Boolean(keep&&(fi.valueAsNumber||fo.valueAsNumber));apply.disabled=false;
        const env=await audioPeaks(a,d);if(seq!==generation||!dialog.open)return;
        envelope=env;wave.hidden=!env;if(env){wave.dataset.waveAsset=a.id;draw();}else waveNote.textContent='波形不可用，仍可试听和裁切。';
      }catch(e){if(seq===generation&&dialog.open)report(e.message);}
    }
    audio.onchange=()=>pick(false);
    file.onchange=()=>guarded(async()=>{const f=file.files[0];if(!f)return;file.value='';report('正在导入…');const a=await project.import(f);if(!dialog.open)return;choices(a.id);await pick();report('已导入，应用后加入时间轴。');});
    choices(item?.assetId);
    if(kind==='voice'&&project){
      const narr=n('details',undefined,'timeline-narration');narr.append(n('summary','旁白文稿与生成'));body.append(narr);
      const script=input(narr,'旁白文稿','textarea',auth.narrationText??opts.legacyNarrationText??'');script.maxLength=16000;
      const rack=n('div',undefined,'timeline-narration-actions');narr.append(rack);
      const saveScript=action('带入草稿',()=>guarded(async()=>{await update({...auth,narrationText:script.value.trim()});exit();}),'check');
      const check=action('查看生成选项',()=>guarded(async()=>{
        await inspect();
      }));rack.append(saveScript,check);
      const jobs=n('div',undefined,'timeline-narration-jobs');narr.append(jobs);
      script.addEventListener('input',()=>jobs.replaceChildren());
      async function inspect(){
        const out=await project.narrations();if(!dialog.open)return;jobs.replaceChildren();
        const eligible=out.preview && canGenerate() && script.value.trim()===out.preview.text;
        if(eligible){const p=out.preview;jobs.append(n('p',p.model+' · 已保存 V'+p.revision),n('blockquote',p.text));
          jobs.append(action('确认生成语音',()=>guarded(async()=>{if(!canGenerate() || script.value.trim()!==p.text)throw Error('文稿已变化，请重新保存后核对。');if(!window.confirm('向 TTS 提交这段文稿？可能使用生成额度。'))return;await project.narrations({action:'submit',confirmed:true,digest:p.digest});await inspect();}),'plus'));
        }else jobs.append(n('p',out.reason||'请先保存当前文稿，再提交生成。'));
        for(const r of out.records??[]){const entry=n('div',undefined,'timeline-job-row');const meta=n('details');meta.append(n('summary','原任务编号'),n('code',r.requestId));entry.append(n('strong','草稿 V'+r.revision+' · '+(r.asset?'已收录':r.collect?'可收录':states[r.state]??'待核对')),meta);jobs.append(entry);
          if(r.asset){const listen=n('audio');listen.controls=true;listen.preload='none';listen.src=workspaceUrl(r.asset.url);entry.append(listen,action('使用这段录音',()=>guarded(async()=>{await project.refresh();if(!dialog.open)return;choices(r.asset.id);await pick();narr.open=false;report('已选录音；应用后才加入时间轴。');})));
          }else if(r.collect===true)entry.append(action('收录候选',()=>guarded(async()=>{await project.narrations({action:'collect',confirmed:true,requestId:r.requestId});await inspect();})));
          if(r.canAbandon===true)entry.append(action('核对后放弃原编号',()=>guarded(async()=>{if(!window.confirm('不会撤销可能已经发生的生成，也不会重试。确认放弃原编号？'))return;await project.narrations({action:'abandon',confirmed:true,requestId:r.requestId});await inspect();})));
        }
      }
    }
    dialog.addEventListener('close',()=>{++generation;for(const e of dialog.querySelectorAll('audio'))stopAudio(e);},{once:true});
    save=async()=>{
      const a=assets().find(a=>a.id===audio.value);if(!a||duration<=0)throw Error('请选择已读取时长的音频。');
      if(hi.valueAsNumber>duration+.001)throw Error('源出点超出音频时长。');
      const clip={id:id??uid(),role:kind,assetId:a.id,start:start.valueAsNumber,sourceIn:lo.valueAsNumber,sourceOut:hi.valueAsNumber,gainDb:gain.valueAsNumber,fadeIn:fi.valueAsNumber,fadeOut:fo.valueAsNumber};
      const next={...auth,audioClips:[...(auth.audioClips??[]).filter(c=>c.id!==clip.id),clip]};
      if(replacement){next.replaceLegacy=[...(auth.replaceLegacy??[]).filter(k=>k!==kind),...(replacement.checked?[kind]:[])];}
      await update(next);
    };
    queueMicrotask(()=>{if(dialog.open)pick(Boolean(item));});
  }
  dialog.addEventListener('close',()=>{trap.abort();dialog.remove();opts.restoreFocus?.();},{once:true});
  host.append(dialog);dialog.showModal();
}

// One pointer gesture = one undoable edit. Numeric fields in the sheet are
// always exact and are an equivalent alternative to a narrow trim handle.
function attachTrackDrag(el,clip,{scale,anchors,commit,pause,open,error,snapping,canEdit}){
  let drag=null,suppress=false,releaseGesture;
  for(const edge of ['in','out']){const h=n('span',undefined,'timeline-trim-'+edge);h.dataset.trim=edge;h.setAttribute('aria-hidden','true');el.append(h);}
  el.onclick=e=>{if(suppress){suppress=false;return;}open(e);};
  const reset=()=>{releaseGesture?.();drag=null;el.style.transform='';el.style.removeProperty('--gesture-width');el.classList.remove('timeline-dragging');};
  function calc(e){
    const delta=(e.clientX-drag.x)/scale,mode=drag.edge;
    let d=delta;
    if(snapping()&&!e.altKey){
      const probes=mode==='in'?[clip.start]:mode==='out'?[clip.end]:[clip.start,clip.end];
      let nearest=7/scale;
      for(const mark of anchors)for(const t of probes){const gap=mark-t-delta;if(Math.abs(gap)<nearest){nearest=Math.abs(gap);d=delta+gap;}}
    }
    if(mode==='in')d=Math.max(-clip.start,Number.isFinite(clip.sourceIn)?-clip.sourceIn:-Infinity,Math.min(clip.end-clip.start-.02,d));
    else if(mode==='out'){const dur=drag.duration;d=Math.max(.02-(clip.end-clip.start),Math.min(d,Number.isFinite(dur)?dur-clip.sourceOut:Infinity));}
    else d=Math.max(-clip.start,d);
    return round(d);
  }
  el.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0||!canEdit())return;
    suppress=false;pause();releaseGesture=ownGesture(reset);
    drag={id:e.pointerId,x:e.clientX,edge:e.target.closest('[data-trim]')?.dataset.trim,active:false,duration:cachedDuration.get(clip.assetKey)};
    // Keep vertical scrolling native. A vertical gesture yields pointercancel;
    // no draft write, even if it started on a clip.
    el.setPointerCapture(e.pointerId);
  };
  el.onpointermove=e=>{
    if(!drag||e.pointerId!==drag.id)return;
    if(!drag.active&&Math.abs(e.clientX-drag.x)<5)return;
    drag.active=true;el.style.setProperty('--gesture-width',(clip.end-clip.start)*scale+'px');el.classList.add('timeline-dragging');
    const d=calc(e);if(drag.edge!=='out')el.style.transform='translateX('+d*scale+'px)';
    if(drag.edge)el.style.setProperty('--gesture-width',(clip.end-clip.start+(drag.edge==='out'?d:-d))*scale+'px');
  };
  el.onpointerup=async e=>{
    if(!drag||e.pointerId!==drag.id)return;
    const {edge,active,duration}=drag,d=calc(e);reset();if(!active)return;suppress=true;
    if(!d||!canEdit())return;
    if(edge==='out'&&Number.isFinite(clip.sourceOut)&&!Number.isFinite(duration)){error('请打开片段，读取时长后调整出点。');return;}
    try{await commit(edge,d);}catch(err){error(err.message);}
  };
  el.onlostpointercapture=el.onpointercancel=reset;
}
const assetKey=fingerprint;

return {ownGesture,audioPeaks,paintWave,mediaDuration,trackWave,openTrackSheet,attachTrackDrag,assetKey};

}
