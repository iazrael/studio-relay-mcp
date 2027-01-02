
export function makeTimelineEditor(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;
const {workspaceUrl, isMediaUrl, lightPreview, previewUrl, modalCloseButton}=libs["browser"];
const {ownGesture}=libs["timeline-authoring"];


// Native labelled controls remain accessible without a precise drag gesture.
function makeTimelineEditor({shot,part,head,edits={},captions,shots,editable,canExport,exportBlocked,section,onSection,onEdit,onExport,restoreFocus,notice=''}){
  const el=(tag,txt)=>{const e=document.createElement(tag);if(txt!==undefined)e.textContent=txt;return e};
  const wrap=el('details');wrap.className='timeline-editor';wrap.open=true;
  const summary=el('summary','剪辑草稿');summary.dataset.glyph='scissors';wrap.append(summary);
  const body=el('div');body.className='timeline-edit-controls';wrap.append(body);
  const exportArea=el('div');exportArea.className='timeline-export-action';
  const exportFeedback=el('output');exportFeedback.className='timeline-export-status';exportFeedback.setAttribute('aria-live','polite');
  const feedback=el('output',notice);feedback.setAttribute('aria-live','polite');feedback.className='timeline-edit-status';feedback.id='timeline-clip-feedback';
  const tabs=el('div');tabs.className='timeline-inspector-tabs';body.append(tabs);
  const groups=new Map();
  const group=(title,id)=>{const fs=el('fieldset');fs.append(el('legend',title));body.append(fs);groups.set(id,fs);return fs;};
  function choose(id){for(const [key,group] of groups)group.hidden=key!==id;
    for(const b of tabs.querySelectorAll('button[data-section]'))b.setAttribute('aria-pressed',String(b.dataset.section===id));
    onSection?.(id);
  }
  const input=(host,label,value,type='number')=>{const l=el('label',label);const i=el('input');i.type=type;i.value=value;if(type==='number'){i.step='0.01';i.min='0';}l.append(i);host.append(l);return i;};
  const select=(host,label,values)=>{const l=el('label',label);const s=el('select');for(const [key,name] of values){const o=el('option',name);o.value=key;s.append(o);}l.append(s);host.append(l);return s;};
  const act=(host,name,run,active=true,status=feedback)=>{const b=el('button',name);b.type='button';b.className='btn';b.disabled=!active;b.onclick=async()=>{b.disabled=true;try{const msg=await run();if(typeof msg==='string')status.textContent=msg;}catch(error){status.textContent=error.message;}finally{b.disabled=!active;}};host.append(b);return b;};
  const persist=async (section,key,value)=>{const next={...edits,[section]:{...edits[section],[key]:value}};if(await onEdit(next)===false)throw Error('草稿未修改，请查看工作台提示。');return '已修改草稿，请保存后导出。';};
  if(shot && part && editable && !shot.locked) {
    const fs=group((part.displayId||shot.id)+' · 片段 '+(part.part+1),'clip');const a=input(fs,'入点',part.localIn),b=input(fs,'出点',part.localOut);
    const update=(items)=>{const parts=[...(edits.clips?.[shot.id]??[{in:0,out:shot.duration}])];parts.splice(part.part,1,...items);return persist('clips',shot.id,parts);};
    a.dataset.focus='trim-in';b.dataset.focus='trim-out';
    for(const field of [a,b]){field.addEventListener('input',()=>{field.removeAttribute('aria-invalid');field.removeAttribute('aria-describedby');});}
    const applyTrim=act(fs,'应用入出点',async()=>{
      const parts=edits.clips?.[shot.id]??[{in:0,out:shot.duration}], lo=a.valueAsNumber,hi=b.valueAsNumber;
      const invalid=!Number.isFinite(lo)||lo<(parts[part.part-1]?.out??0)||lo>=hi? a:
        !Number.isFinite(hi)||hi>(parts[part.part+1]?.in??shot.duration)+.000001||Math.round((hi-lo)*1000)<200?b:null;
      if(invalid){invalid.setAttribute('aria-invalid','true');invalid.setAttribute('aria-describedby',feedback.id);invalid.focus();throw Error('入出点超出镜头范围、片段重叠或不足 0.2 秒');}
      const msg=await update([{in:lo,out:hi}]);restoreFocus?.('trim-apply');return msg;
    });applyTrim.dataset.focus='trim-apply';
    act(fs,'在播放头分割',()=>{const point=+(head()-part.start+part.localIn).toFixed(3);if(point-part.localIn<.2||part.localOut-point<.2)throw Error('请将播放头移到片段内，两端至少保留 0.2 秒。');return update([{in:part.localIn,out:point},{in:point,out:part.localOut}]).then(msg=>{restoreFocus?.('trim-split');return msg;});}).dataset.focus='trim-split';
  }
  if(editable && !shots.some(s=>s.locked)){
    if(captions.length&&!edits.authored?.cues){
      const fs=group('字幕','caption');const which=select(fs,'字幕条目',captions.map((c,i)=>[String(i),(i+1)+'. '+(edits.captions?.[i]?.text??c.text).slice(0,14)]));
      const tx=input(fs,'字幕文本','','text'),lo=input(fs,'开始',0),hi=input(fs,'结束',0);
      const bind=select(fs,'定位',[['auto','沿用原定位'],['absolute','绝对时间'],...shots.map((s,i)=>['s'+i,'跟随 '+(s.displayId||s.id)])]);
      function fill(){const c=captions[+which.value],e=edits.captions?.[which.value]??{};tx.value=e.text??c.text;lo.value=e.start??c.start;hi.value=e.end??c.end;bind.value=e.shotId===null?'absolute':e.shotId?'s'+shots.findIndex(s=>s.id===e.shotId):'auto';}
      which.onchange=fill;fill();act(fs,'应用字幕',()=>{const c=captions[+which.value],v={text:tx.value};if(lo.valueAsNumber!==c.start||hi.valueAsNumber!==c.end){v.start=lo.valueAsNumber;v.end=hi.valueAsNumber;}if(bind.value==='absolute')v.shotId=null;else if(bind.value!=='auto'){const shot=shots[+bind.value.slice(1)];if(lo.valueAsNumber<shot.start||hi.valueAsNumber>shot.end)throw Error('所选字幕超出该镜的原稿范围，请调整起止点或保留绝对时间。');v.shotId=shot.id;}return persist('captions',which.value,v);});
    }
    const originalRoles=[['voice','配音'],['bgm','配乐']].filter(([r])=>!edits.authored?.replaceLegacy?.includes(r));
    if(originalRoles.length){
    const fs=group(edits.authored?'原稿声音':'声音','sound');const track=select(fs,'音轨',originalRoles), start=input(fs,'延后（秒）',0),enabled=select(fs,'成片声音',[['on','保留'],['off','静音']]);
    function audio(){const v=edits.audio?.[track.value];start.value=v?.start??0;enabled.value=v?.muted?'off':'on';}track.onchange=audio;audio();
    act(fs,'应用音轨',()=>persist('audio',track.value,{muted:enabled.value==='off',start:start.valueAsNumber}));
    }
  }
  for(const [id,name] of [['clip','片段'],['caption','字幕'],['sound','声音']]){
    if(!groups.has(id))continue;
    const b=el('button',name);b.type='button';b.className='btn';b.dataset.section=id;if(id==='clip')b.dataset.focus='trim-tab';b.onclick=()=>choose(id);tabs.append(b);
  }
  const close=el('button','完成');close.type='button';close.className='btn timeline-inspector-close';close.onclick=()=>{wrap.open=false;summary.focus({preventScroll:true});};tabs.append(close);
  if(groups.size)choose(groups.has(section)?section:groups.keys().next().value);
  else body.append(el('p','当前草稿无可编辑项。'));
  if(typeof onExport==='function'){const button=act(exportArea,edits.authored?'成片校样':'快速预览',async()=>{exportFeedback.textContent='正在生成校样…';const out=await onExport();exportFeedback.textContent='校样完成';exportFeedback.title=out.file;
      if(isMediaUrl(out.mediaUrl)){const link=el('a','打开校样');link.href=workspaceUrl(out.mediaUrl);link.target='_blank';link.rel='noopener';exportFeedback.append(' · ',link);}
    },canExport,exportFeedback);button.dataset.timelineExport='';button.dataset.timelineBlocked=String(Boolean(exportBlocked));
    button.title=exportBlocked||(!canExport?'请先保存当前草稿':'渲染可播放校样，核对实际混音和字幕断行；不覆盖原稿');
    button.classList.add('timeline-export-button');button.dataset.glyph='play';exportArea.append(exportFeedback);
  }
  body.append(feedback);return {editor:wrap,exportArea};
}


// Uncommitted drag only paints a local affordance. Cancel and lost capture
// restore the old clip; a completed gesture writes one undoable command.
function attachTrimHandles(clip,item,{scale,getParts,commit,onError,pause,snapping,anchors=[]}){
  for(const edge of ['in','out']){
    const handle=document.createElement('span');handle.className='timeline-trim-'+edge;
    handle.title=edge==='in'?'拖动入点':'拖动出点';handle.setAttribute('aria-hidden','true');clip.append(handle);
    handle.onclick=e=>{e.preventDefault();e.stopPropagation();};
    let pending=null,releaseGesture;
    const reset=()=>{releaseGesture?.();pending=null;handle.style.transform='';};
    handle.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();e.stopPropagation();pause();releaseGesture=ownGesture(reset);pending={x:e.clientX,id:e.pointerId,value:edge==='in'?item.localIn:item.localOut};handle.setPointerCapture(e.pointerId);};
    const position=e=>{
      const parts=getParts(),p=parts[item.part],base=p[edge],lo=edge==='in'?(parts[item.part-1]?.out??0):p.in+.2,hi=edge==='in'?p.out-.2:(parts[item.part+1]?.in??item.duration);
      let delta=(e.clientX-pending.x)/scale;
      if(snapping?.()&&!e.altKey&&Math.abs(e.clientX-pending.x)>=3){
        const at=edge==='in'?item.start:item.end,target=at+delta;
        let nearest=7/scale;
        for(const mark of anchors){const gap=mark-target;if(Math.abs(gap)<nearest){nearest=Math.abs(gap);delta=mark-at;}}
      }
      const value=Math.max(lo,Math.min(hi,Math.round((base+delta)*100)/100));handle.style.transform='translateX('+((value-base)*scale)+'px)';return value;
    };
    handle.onpointermove=e=>{if(pending?.id===e.pointerId)pending.value=position(e);};
    handle.onpointerup=async e=>{if(pending?.id!==e.pointerId)return;e.preventDefault();e.stopPropagation();const value=position(e),parts=getParts();reset();if(parts[item.part][edge]===value)return;try{await commit(parts.map((p,i)=>i===item.part?{...p,[edge]:value}:p));}catch(err){onError(err.message);}};
    handle.onpointercancel=handle.onlostpointercapture=reset;
  }
}

// A separate, non-blocking render history dialog intentionally lives outside
// the frequently re-rendered timeline. Closing it never cancels or starts work.
function openRenderJobs(api,canExport,restoreFocus){
  if(find('timeline-render-jobs')?.open)return;
  const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
  const button=(text,action,glyph)=>{const b=node('button',text,'btn');b.type='button';b.onclick=action;if(glyph)b.dataset.glyph=glyph;return b;};
  const dialog=node('dialog',undefined,'timeline-render-dialog');dialog.id='timeline-render-jobs';dialog.setAttribute('aria-label','本地成片');
  const header=node('header');header.append(node('h2','本地成片'),modalCloseButton('关闭',()=>dialog.close()));dialog.append(header);
  const form=node('div',undefined,'timeline-render-form'),label=node('label','输出规格');
  const preset=node('select');preset.setAttribute('aria-label','输出规格');
  for(const [id,name] of [['standard','1080p 正式 · 30 fps'],['enhanced','1080p 高清 · 60 fps'],['preview','720p 校样 · 24 fps']]){const option=node('option',name);option.value=id;preset.append(option);}
  label.append(preset);form.append(label);
  const check=button('预检',async()=>{if(working)return;working=true;verified=null;notice.textContent='正在核对素材及本机渲染环境…';paint();
    try{verified=await api.preflight(preset.value);notice.textContent=`预检通过 · ${verified.width}×${verified.height} · ${verified.fps} fps · ${Number(verified.duration.toFixed(2))} 秒 · ${verified.shots} 片段 · ${verified.assets} 素材`;}
    catch(e){notice.textContent=e.message??'预检失败';}finally{working=false;paint();}
  },'check');
  const start=button('开始本地导出',async()=>{if(loading||working||!canExport||jobs.some(isActive))return;working=true;paint();notice.textContent='正在核对素材…';
    // Clicking export is the explicit intent. Validate before submitting, with
    // the same preset and server-side revision gate as the separate preflight.
    try{const selected=preset.value;verified=await api.preflight(selected);
      if(disposed)return;
      notice.textContent='正在提交本地渲染…';const job=await api.start(selected);jobs=[job,...jobs.filter(s=>s.id!==job.id)];lastStarted=job.id;verified=null;notice.textContent='已创建渲染任务，可以关闭窗口继续工作。';}
    catch(e){notice.textContent=e.message??'提交失败';verified=null;}finally{working=false;paint();refresh();}
  },'export');start.classList.add('timeline-render-primary');form.append(check,start);dialog.append(form);
  const notice=node('p',canExport?'':'请先保存并解决草稿问题；仍可查看成片。','timeline-render-notice');notice.setAttribute('aria-live','polite');dialog.append(notice);
  const title=node('h3','渲染历史'),history=node('div',undefined,'timeline-render-history');title.append(button('刷新',()=>refresh(),'refresh'));dialog.append(title,history);
  let verified=null,jobs=[],working=false,refreshing=false,cancelId=null,lastStarted=null,loading=true,poll=null,disposed=false;
  const isActive=j=>j.status==='queued'||j.status==='running';
  const statusText={queued:'已排队',running:'渲染中',completed:'成片完成',failed:'失败',cancelled:'已取消',interrupted:'已中断'};
  const stageText={queued:'已排队',preflight:'核对输入',freezing:'冻结素材',rendering:'编码视频',verifying:'质检',publishing:'保存成片',done:''};
  function paint(){
    if(disposed)return;
    const active=jobs.some(isActive);
    check.disabled=working||!canExport;start.disabled=loading||working||active||!canExport;preset.disabled=loading||working;
    // A poll may update another card; do not collapse a report the user is reading.
    const expanded=new Set([...history.querySelectorAll('article details[open]')].map(d=>d.closest('article')?.dataset.renderId));
    const activeElement=document.activeElement;
    const focused=history.contains(activeElement)?{id:activeElement.closest('article')?.dataset.renderId,tag:activeElement.tagName,text:activeElement.textContent,href:activeElement.getAttribute('href')}:null;
    history.replaceChildren();
    if(loading)history.append(node('p','加载历史…'));else if(!jobs.length)history.append(node('p','还没有渲染记录。'));
    const finished=jobs.filter(j=>j.status==='completed'&&j.result);
    const latest=finished[0];
    // Pin the most recent playable version, not the most recent cancelled run.
    const ordered=[...(latest?[latest]:[]),...jobs.filter(j=>j!==latest)];
    for(const job of ordered){
      const card=node('article',undefined,'timeline-render-entry');card.dataset.renderId=job.id;card.dataset.status=job.status;if(job===latest)card.classList.add('timeline-render-latest');
      const first=node('div',undefined,'timeline-render-entry-head');
      const proof=job.preset==='preview';
      const badge=node('span',proof&&job.status==='completed'?'校样完成':statusText[job.status]??'未知状态','timeline-render-badge');badge.dataset.glyph=job.status==='completed'?'check':isActive(job)?'clock':job.status==='failed'?'alert':'stop';
      first.append(node('strong',`V${job.revision} · ${job.preset==='enhanced'?'1080p / 60 fps':job.preset==='standard'?'1080p / 30 fps':'720p 校样 / 24 fps'}`),badge);
      card.append(first,node('small',new Date(job.createdAt).toLocaleString()));
      if(isActive(job)){
        card.append(node('p',proof&&job.stage==='publishing'?'保存校样':stageText[job.stage]??'处理中'));
        const progress=node('progress');progress.setAttribute('aria-label',stageText[job.stage]??'处理中');card.append(progress);
        if(cancelId===job.id){
          const confirm=button('确认取消',async()=>{if(working)return;working=true;paint();
            try{const result=await api.cancel(job.id);jobs=jobs.map(s=>s.id===job.id?result:s);cancelId=null;}
            catch(e){notice.textContent=e.message??'取消未完成';}finally{working=false;paint();refresh();}
          });confirm.disabled=working||job.stage==='publishing';card.append(confirm,button('继续渲染',()=>{cancelId=null;paint();history.querySelector('[data-render-id="'+CSS.escape(job.id)+'"] [data-cancel-action]')?.focus({preventScroll:true});}));
        }else{const b=button('取消渲染',()=>{cancelId=job.id;paint();const card=history.querySelector('[data-render-id="'+CSS.escape(job.id)+'"]');[...card.querySelectorAll('button')].find(btn=>btn.textContent==='继续渲染')?.focus({preventScroll:true});});b.dataset.cancelAction='';b.disabled=working||job.stage==='publishing';card.append(b);}
      }
      if(job.error?.message)card.append(node('p',job.error.message,'timeline-render-notice'));
      if(job.status==='completed'&&job.result){
        const r=job.result;card.append(node('p',`${Number(r.duration.toFixed(2))} 秒 · ${r.width}×${r.height}`));
        if(isMediaUrl(r.mediaUrl)){
          const link=node('a',proof?'打开校样':'打开成片','btn timeline-render-primary');link.href=workspaceUrl(r.mediaUrl);link.target='_blank';link.rel='noopener';link.dataset.glyph='play';
          if(job===latest){
            // Reuse the authenticated, immutable video URL. Load metadata only;
            // no autoplay, and no bandwidth spent on every historic version.
            const stage=node('div',undefined,'timeline-render-preview');
            const media=node(lightPreview()?'img':'video');
            if(media.tagName==='IMG'){
              media.alt='';media.src=previewUrl(r.mediaUrl,'thumb');
            }else{
              media.muted=true;media.playsInline=true;media.preload='metadata';media.src=workspaceUrl(r.mediaUrl+'#t=0.1');
            }
            media.setAttribute('aria-hidden','true');stage.append(media,link);card.append(stage);
          }else card.append(link);
        }
        if(r.report){const detail=node('details');detail.open=expanded.has(job.id);detail.append(node('summary','质检报告'),node('p',`${r.frames} 帧 / ${r.fps} fps · 完整解码 · ${r.report.reviewFrames} 个审片帧 · 响度 ${r.report.loudness} LUFS · 峰值 ${r.report.peak} dBFS`));
          if(r.report.review?.length){detail.append(node('p','检测到需人工核对的现象：'));const list=node('ul');for(const flag of r.report.review.slice(0,30))list.append(node('li',flag));detail.append(list);}else detail.append(node('p','没有检测到黑场、静帧或静音提示。'));
          detail.append(node('small','SHA-256: '+r.sha256,'timeline-render-hash'));card.append(detail);
        }
      }
      history.append(card);
    }
    if(focused){
      const card=[...history.children].find(el=>el.dataset.renderId===focused.id);
      const same=[...card?.querySelectorAll('button,summary,a')??[]].find(el=>el.tagName===focused.tag&&el.textContent===focused.text&&el.getAttribute('href')===focused.href);
      same?.focus({preventScroll:true});
    }
  }
  async function refresh(){
    if(disposed||refreshing||working)return;refreshing=true;
    let repaint=false;
    try{
      const result=await api.list();
      const next=result.jobs;
      if(disposed||working)return;
      if (loading && result.defaultPreset==='enhanced') preset.value='enhanced';
      repaint=loading||JSON.stringify(next)!==JSON.stringify(jobs);
      jobs=next;loading=false;
      const finished=jobs.find(j=>j.id===lastStarted&&!isActive(j));
      if(finished){lastStarted=null;notice.textContent=finished.status==='completed'?'':finished.error?.message??'渲染已结束。';}
    }catch(e){notice.textContent=e.message??'无法读取渲染记录';loading=false;repaint=true;}
    finally{refreshing=false;if(repaint)paint();}
  }
  preset.onchange=()=>{verified=null;notice.textContent='';paint();};
  dialog.addEventListener('close',()=>{disposed=true;clearInterval(poll);dialog.remove();restoreFocus?.();},{once:true});
  host.append(dialog);dialog.showModal();paint();refresh();poll=life.setInterval(()=>{if(!working)refresh();},1500);
}

return {makeTimelineEditor,attachTrimHandles,openRenderJobs};

}
