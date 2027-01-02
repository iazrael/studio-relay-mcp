
export function makeStoryboardReview(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;
const {watch, unwatch, mediaUrl, reportControls, attempt, observePromise, seekRequest}=libs["playback-diagnostics"];
const {workspaceUrl, lightPreview, previewUrl}=libs["browser"];


// Independent review panel. No mutation of draft, adoption, or render.
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
const judgment=r=>r.status==='approved'?'通过':'需修改';
const displayTime=n=>Number(n).toFixed(2)+' 秒';
function createShotReview(host,{projectId,api,getContext,onChanged=()=>{}}){
  const url='/api/projects/'+encodeURIComponent(projectId)+'/reviews';
  let context=null,epoch=0,view=null,pending=false,closed=false,cleanup=()=>{},repaint=()=>{};
  let aId=null,bId=null,reviewSide='A';
  const panel=el('details',undefined,'sb-review');panel.open=false;
  const summary=el('summary','候选对比与审片');panel.append(summary);
  const content=el('div',undefined,'sb-review__body');panel.append(content);host.replaceChildren(panel);
  function stop(){cleanup();cleanup=()=>{};}
  function labelFor(m){
    if(m.candidateId===null)return '原始素材';
    const row=view?.shots?.find(s=>s.shotId===context?.shotId);
    const all=row?.media?.filter(x=>x.candidateId!==null)??[];
    const index=all.findIndex(x=>x.candidateId===m.candidateId);
    const id=m.candidateId;
    const short=id.startsWith('wb-flow-')?id.slice(-6):id.length>18?id.slice(0,9)+'…'+id.slice(-6):id;
    return (index<0?'历史候选':'候选 '+(index+1))+' · '+short;
  }
  function appendHistory(){
    const history=(view.history??[]).filter(r=>r.shotId===context.shotId).reverse();
    if(history.length){
      const details=el('details',undefined,'sb-review__history');details.append(el('summary','审片历史 · '+history.length));
      for(const r of history){const line=el('p',undefined,'sb-review__entry');
        const title=el('strong',labelFor(r)+' · '+judgment(r)+(r.stale?' · 历史版本':''));title.title=r.candidateId??'原始素材';line.append(title);
        line.append(el('small','v'+r.revision+' · '+new Date(r.createdAt).toLocaleString()+(r.time===null?'':' · '+displayTime(r.time))));
        if(r.note)line.append(el('span',r.note));
        details.append(line);}
      content.append(details);
    }
  }
  function draw(){
    stop();content.replaceChildren();repaint=()=>{};
    if(!context)return;
    const row=view?.shots?.find(r=>r.shotId===context.shotId),items=row?.media??[];
    summary.textContent='候选对比与审片'+(row?.effectiveReview?' · '+judgment(row.effectiveReview):'');
    if(!items.length){content.append(el('p','暂无可信可播放素材。'));appendHistory();return;}
    const pick=id=>items.find(m=>m.candidateId===id);
    if(!pick(aId))aId=items[0].candidateId;
    if(!pick(bId)||bId===aId)bId=items.find(x=>x.candidateId!==aId)?.candidateId??aId;
    const cards=el('div',undefined,'sb-review__pair'),players=[],sides=[];
    const mobile=matchMedia('(max-width:600px),(max-height:500px) and (orientation:landscape)');let visibleSide=items.length>1?reviewSide:'A';
    let syncFocus=()=>{},clearMark=()=>{};
    const selectionControls=[];
    const playingPlayers=()=>mobile.matches?players.filter(p=>p.side===visibleSide):players;
    const slider=el('input');slider.type='range';slider.min='0';slider.step='.01';slider.setAttribute('aria-label','共同播放时间');
    const elapsed=el('output','0.00 秒'),play=el('button','播放','btn');play.type='button';play.dataset.glyph='play';
    let time=0,playing=false,raf=0,startWall=0,startTime=0;
    function pause(){playing=false;cancelAnimationFrame(raf);players.forEach(({video})=>video.pause());play.textContent='播放';play.dataset.glyph='play';}
    function seek(t){
      time=Math.max(0,Math.min(t,Number(slider.max)||0));slider.value=String(time);elapsed.textContent=displayTime(time);
      for(const {video,m} of players){if(video.readyState&&Math.abs(video.currentTime-(m.sourceIn+time))>.03){seekRequest(video,m.sourceIn+time,'review-scrub');video.currentTime=m.sourceIn+time;}}
    }
    const makeCard=(side,id)=>{
      const m=pick(id),card=el('div',undefined,'sb-review__card'),heading=el('label',side+' · '),select=el('select');
      card.dataset.side=side;
      select.setAttribute('aria-label',side+' 候选');selectionControls.push(select);
      items.forEach((entry,i)=>{const opt=el('option',labelFor(entry));opt.value=String(i);opt.selected=entry===m;select.append(opt);});
      select.onchange=()=>{if(pending)return;reviewSide=side;if(side==='A')aId=items[+select.value].candidateId;else bId=items[+select.value].candidateId;draw();};
      heading.append(select);card.append(heading);
      const media=el('div',undefined,'sb-review__media');
      if(Number.isFinite(m.width)&&Number.isFinite(m.height)&&m.width>0&&m.height>0)media.style.setProperty('--review-aspect',m.width+' / '+m.height);
      const n=el(m.kind==='image'?'img':'video');
      const source=previewUrl(m.url);
      n.src=m.kind==='video'?watch(n,source,side==='A'?'muted-review-a':'muted-review-b','review',{manualAttempt:true}):source;
      if(m.kind==='video'){
        n.playsInline=true;n.muted=true;n.preload='metadata';players.push({video:n,m,side});
        n.onloadedmetadata=()=>seek(time);
        n.onerror=()=>{pause();play.disabled=true;};
      }else n.alt=labelFor(m);
      media.append(n);card.append(media);
      const badge=el('small',m.currentReview?judgment(m.currentReview):'待审片');badge.className=m.currentReview?.status??'';
      card.append(badge);sides.push({side,m});
      return card;
    };
    cards.append(makeCard('A',aId));
    if(items.length>1)cards.append(makeCard('B',bId));else reviewSide='A';
    if(items.length>1){
      const switcher=el('div',undefined,'sb-review__switch');
      for(const side of ['A','B']){
        const button=el('button',side,'btn');button.type='button';button.setAttribute('aria-label','查看候选 '+side);
        button.setAttribute('aria-pressed',String(side===visibleSide));
        button.onclick=()=>{if(!pending)syncFocus(side);};selectionControls.push(button);
        switcher.append(button);
      }
      cards.dataset.visibleSide=visibleSide;content.append(switcher);
    }
    content.append(cards);
    if(lightPreview()){
      const quality=el('button','查看原画','btn compact-action');
      quality.type='button';
      let original=false;
      quality.onclick=()=>{
        pause();
        original=!original;
        cards.querySelectorAll('.sb-review__media img,.sb-review__media video').forEach((node,i)=>{
          const source=sides[i].m.url;
          const url=workspaceUrl(original?source:previewUrl(source));
          node.src=node.tagName==='VIDEO'?mediaUrl(url):url;
        });
        play.disabled=!players.length;
        quality.textContent=original?'切回轻量预览':'查看原画';
      };
      content.append(quality);
    }
    slider.max=String(Math.min(...sides.map(({m})=>m.sourceOut-m.sourceIn)));
    slider.value='0';slider.oninput=()=>{pause();seek(+slider.value);};
    function tick(now){
      if(!playing)return;
      time=Math.min(Number(slider.max),startTime+(now-startWall)/1000);
      elapsed.textContent=displayTime(time);slider.value=String(time);
      for(const {video,m} of playingPlayers())if(video.readyState&&Math.abs(video.currentTime-(m.sourceIn+time))>.15){seekRequest(video,m.sourceIn+time,'review-sync');video.currentTime=m.sourceIn+time;}
      if(time>=Number(slider.max)){pause();seek(time);return;}
      raf=life.requestAnimationFrame(tick);
    }
    play.disabled=!players.length;
    const resize=()=>{syncFocus(reviewSide);};mobile.addEventListener('change',resize);
    play.onclick=async()=>{
      if(playing){pause();return;}
      if(time>=Number(slider.max))seek(0);
      seek(time);playing=true;play.textContent='暂停';play.dataset.glyph='pause';
      attempt('review',time);
      try{await Promise.all(playingPlayers().map(({video})=>observePromise(video,video.play())));}
      catch{pause();return;}
      if(!playing)return;
      startWall=performance.now();startTime=time;raf=life.requestAnimationFrame(tick);
    };
    const controls=el('div',undefined,'sb-review__controls');controls.append(play,slider,elapsed);content.append(controls);
    const form=el('div',undefined,'sb-review__form'),target=el('select');
    target.setAttribute('aria-label','审片对象');
    for(const {side,m} of sides){const opt=el('option',side+' · '+labelFor(m));opt.value=side;opt.selected=side===reviewSide;target.append(opt);}
    const targetLabel=el('label','审片对象'),targetValue=el('output',undefined,'sb-review__target');
    targetLabel.append(target);
    selectionControls.push(target);
    syncFocus=side=>{
      pause();if(reviewSide!==side)clearMark();reviewSide=side;target.value=side;
      const active=sides.find(x=>x.side===side);
      targetValue.textContent=active?side+' · '+labelFor(active.m):'';
      if(mobile.matches||sides.length===1){if(target.parentElement===targetLabel)target.replaceWith(targetValue);else if(targetValue.parentElement!==targetLabel)targetLabel.append(targetValue);}
      else if(targetValue.parentElement===targetLabel)targetValue.replaceWith(target);
      visibleSide=side;cards.dataset.visibleSide=side;cards.dataset.reviewSide=side;
      seek(time);
      for(const button of selectionControls.filter(n=>n.matches('button')))button.setAttribute('aria-pressed',String(button.textContent===side));
    };
    syncFocus(reviewSide);
    target.onchange=()=>{if(!pending)syncFocus(target.value);};
    const note=el('textarea');note.maxLength=2000;note.rows=2;note.placeholder='备注（可选）';note.setAttribute('aria-label','审片备注');
    const mark=el('input');mark.type='checkbox';mark.setAttribute('aria-label','记录当前时间点');
    const markText=el('span','记录当前时间点'),markLabel=el('label');markLabel.append(mark,markText);
    let markedTime=null;
    clearMark=()=>{markedTime=null;mark.checked=false;markText.textContent='记录当前时间点';};
    mark.onchange=()=>{if(!mark.checked){clearMark();return;}pause();markedTime=time;markText.textContent='已记录 '+displayTime(markedTime)+'（取消可重选）';};
    const actions=el('div',undefined,'sb-review__actions');
    const approved=el('button','通过','btn'),changes=el('button','需修改','btn');
    const message=el('p','', 'sb-review__message');message.setAttribute('role','status');
    note.oninput=()=>{if(message.textContent==='请填写具体修改意见。')message.textContent='';};
    for(const b of [approved,changes])b.type='button';
    repaint=()=>{
      const live=getContext();
      const writable=!pending&&view?.version===live?.revision&&live?.canWrite&&live.shotId===context?.shotId;
      approved.disabled=changes.disabled=note.disabled=mark.disabled=!writable;
      for(const ctrl of selectionControls)ctrl.disabled=pending;
      slider.disabled=pending;play.disabled=pending||!players.length;
      if(!writable&&!pending)message.textContent='先保存当前草稿，再记录审片意见。';
      else if(message.textContent==='先保存当前草稿，再记录审片意见。')message.textContent='';
    };
    async function submit(status){
      const live=getContext(),m=sides.find(s=>s.side===reviewSide)?.m;
      if(pending||!m||!live?.canWrite||live.shotId!==context?.shotId||view.version!==live.revision)return;
      if(status==='changes'&&!note.value.trim()){message.textContent='请填写具体修改意见。';note.focus();return;}
      pause();const seq=epoch;
      const body={baseRevision:live.revision,head:view.head,shotId:live.shotId,candidateId:m.candidateId,stageDigest:m.stageDigest,status,note:note.value,time:markedTime};
      pending=true;repaint();
      try{await api(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}
      catch(err){if(seq===epoch)message.textContent=err.message;return;}
      finally{pending=false;repaint();}
      if(seq===epoch)await refresh();
      // A committed review invalidates project readiness even when the draft revision is unchanged.
      try{await onChanged();}catch{/* downstream read refresh must not misreport a committed review */}
    }
    approved.onclick=()=>submit('approved');changes.onclick=()=>submit('changes');
    // Decisions belong to the current A/B transport, not after the editing
    // form. Required changes still focus the note before writing a review.
    actions.append(approved,changes);form.append(targetLabel,actions,note,markLabel,message);content.append(form);
    appendHistory();
    if(players.length)content.append(reportControls());
    cleanup=()=>{pause();mobile.removeEventListener('change',resize);for(const {video} of players){unwatch(video);video.removeAttribute('src');video.load();}};
    repaint();
  }
  async function refresh(){
    if(closed||!context||!panel.open)return;
    const seq=++epoch;stop();content.replaceChildren(el('p','正在核对本机候选…'));
    try{
      const result=await api(url);
      if(seq!==epoch||closed)return;
      view=result;draw();
    }catch(err){if(seq===epoch)content.replaceChildren(el('p',err.message));}
  }
  panel.ontoggle=()=>{if(panel.open)void refresh();else{++epoch;stop();content.replaceChildren();}};
  return {
    update(next){
      host.hidden=!next;
      const changed=next?.shotId!==context?.shotId||next?.revision!==context?.revision;
      if(next?.shotId!==context?.shotId){aId=bId=null;reviewSide='A';panel.open=false;stop();}
      context=next;
      if(changed){++epoch;stop();view=null;content.replaceChildren();if(context&&panel.open)void refresh();}
      else repaint();
    },
    refresh,
    destroy(){closed=true;++epoch;stop();host.replaceChildren();}
  };
}

return {createShotReview};

}
