// Native labelled controls remain accessible without a precise drag gesture.
export function makeTimelineEditor({shot,part,head,edits={},captions,shots,editable,canExport,exportBlocked,section,onSection,onEdit,onExport,notice=''}){
  const el=(tag,txt)=>{const e=document.createElement(tag);if(txt!==undefined)e.textContent=txt;return e};
  const wrap=el('details');wrap.className='timeline-editor';wrap.open=true;
  const summary=el('summary','剪辑草稿');wrap.append(summary);
  const body=el('div');body.className='timeline-edit-controls';wrap.append(body);
  const exportArea=el('div');exportArea.className='timeline-export-action';
  const exportFeedback=el('output');exportFeedback.className='timeline-export-status';exportFeedback.setAttribute('aria-live','polite');
  const feedback=el('output',notice);feedback.setAttribute('aria-live','polite');feedback.className='timeline-edit-status';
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
    const fs=group(shot.id+' · 片段 '+(part.part+1),'clip');const a=input(fs,'入点',part.localIn),b=input(fs,'出点',part.localOut);
    const update=(items)=>{const parts=[...(edits.clips?.[shot.id]??[{in:0,out:shot.duration}])];parts.splice(part.part,1,...items);return persist('clips',shot.id,parts);};
    act(fs,'应用入出点',()=>update([{in:a.valueAsNumber,out:b.valueAsNumber}]));
    act(fs,'在播放头分割',()=>{const point=+(head()-part.start+part.localIn).toFixed(3);if(point-part.localIn<.2||part.localOut-point<.2)throw Error('请将播放头移到片段内，两端至少保留 0.2 秒。');return update([{in:part.localIn,out:point},{in:point,out:part.localOut}]);});
  }
  if(editable && !shots.some(s=>s.locked)){
    if(captions.length){
      const fs=group('字幕','caption');const which=select(fs,'字幕条目',captions.map((c,i)=>[String(i),(i+1)+'. '+(edits.captions?.[i]?.text??c.text).slice(0,14)]));
      const tx=input(fs,'字幕文本','','text'),lo=input(fs,'开始',0),hi=input(fs,'结束',0);
      const bind=select(fs,'定位',[['auto','沿用原定位'],['absolute','绝对时间'],...shots.map((s,i)=>['s'+i,'跟随 '+s.id])]);
      function fill(){const c=captions[+which.value],e=edits.captions?.[which.value]??{};tx.value=e.text??c.text;lo.value=e.start??c.start;hi.value=e.end??c.end;bind.value=e.shotId===null?'absolute':e.shotId?'s'+shots.findIndex(s=>s.id===e.shotId):'auto';}
      which.onchange=fill;fill();act(fs,'应用字幕',()=>{const c=captions[+which.value],v={text:tx.value};if(lo.valueAsNumber!==c.start||hi.valueAsNumber!==c.end){v.start=lo.valueAsNumber;v.end=hi.valueAsNumber;}if(bind.value==='absolute')v.shotId=null;else if(bind.value!=='auto'){const shot=shots[+bind.value.slice(1)];if(lo.valueAsNumber<shot.start||hi.valueAsNumber>shot.end)throw Error('所选字幕超出该镜的原稿范围，请调整起止点或保留绝对时间。');v.shotId=shot.id;}return persist('captions',which.value,v);});
    }
    const fs=group('声音','sound');const track=select(fs,'音轨',[['voice','配音'],['bgm','配乐']]), start=input(fs,'延后（秒）',0),enabled=select(fs,'成片声音',[['on','保留'],['off','静音']]);
    function audio(){const v=edits.audio?.[track.value];start.value=v?.start??0;enabled.value=v?.muted?'off':'on';}track.onchange=audio;audio();
    act(fs,'应用音轨',()=>persist('audio',track.value,{muted:enabled.value==='off',start:start.valueAsNumber}));
  }
  for(const [id,name] of [['clip','片段'],['caption','字幕'],['sound','声音']]){
    if(!groups.has(id))continue;
    const b=el('button',name);b.type='button';b.className='btn';b.dataset.section=id;b.onclick=()=>choose(id);tabs.append(b);
  }
  const close=el('button','完成');close.type='button';close.className='btn timeline-inspector-close';close.onclick=()=>{wrap.open=false;summary.focus({preventScroll:true});};tabs.append(close);
  if(groups.size)choose(groups.has(section)?section:groups.keys().next().value);
  else body.append(el('p','当前草稿无可编辑项。'));
  if(typeof onExport==='function'){const button=act(exportArea,'导出已保存草稿',async()=>{exportFeedback.textContent='正在本地渲染…';const out=await onExport();exportFeedback.textContent='已导出';exportFeedback.title=out.file;
      if(/^\/media\/[A-Za-z0-9_-]+$/.test(out.mediaUrl??'')){const link=el('a','打开成片');link.href=out.mediaUrl;link.target='_blank';link.rel='noopener';exportFeedback.append(' · ',link);}
    },canExport,exportFeedback);button.dataset.timelineExport='';button.dataset.timelineBlocked=String(Boolean(exportBlocked));
    button.title=exportBlocked||(!canExport?'请先保存当前草稿':'本地导出，不覆盖原稿');
    button.classList.add('timeline-export-button');exportArea.append(exportFeedback);
  }
  body.append(feedback);return {editor:wrap,exportArea};
}


// Uncommitted drag only paints a local affordance. Cancel and lost capture
// restore the old clip; a completed gesture writes one undoable command.
export function attachTrimHandles(clip,item,{scale,getParts,commit,onError,pause}){
  for(const edge of ['in','out']){
    const handle=document.createElement('span');handle.className='timeline-trim-'+edge;
    handle.title=edge==='in'?'拖动入点':'拖动出点';handle.setAttribute('aria-hidden','true');clip.append(handle);
    handle.onclick=e=>{e.preventDefault();e.stopPropagation();};
    let pending=null;
    const reset=()=>{pending=null;handle.style.transform='';};
    handle.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();e.stopPropagation();pause();pending={x:e.clientX,id:e.pointerId,value:edge==='in'?item.localIn:item.localOut};handle.setPointerCapture(e.pointerId);};
    const position=e=>{
      const parts=getParts(),p=parts[item.part],base=p[edge],lo=edge==='in'?(parts[item.part-1]?.out??0):p.in+.2,hi=edge==='in'?p.out-.2:(parts[item.part+1]?.in??item.duration);
      const value=Math.max(lo,Math.min(hi,Math.round((base+(e.clientX-pending.x)/scale)*100)/100));handle.style.transform='translateX('+((value-base)*scale)+'px)';return value;
    };
    handle.onpointermove=e=>{if(pending?.id===e.pointerId)pending.value=position(e);};
    handle.onpointerup=async e=>{if(pending?.id!==e.pointerId)return;e.preventDefault();e.stopPropagation();const value=position(e),parts=getParts();reset();if(parts[item.part][edge]===value)return;try{await commit(parts.map((p,i)=>i===item.part?{...p,[edge]:value}:p));}catch(err){onError(err.message);}};
    handle.onpointercancel=handle.onlostpointercapture=reset;
  }
}
