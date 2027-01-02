
export function makeStoryboardFirstFrame(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;
const {workspaceUrl}=libs["browser"];

// Request-local image settings; never edit the saved video prompt or its references.
// GET only reads the ledger. A separate preview freezes the explicit settings;
// submitting, collecting, abandoning and using an image are distinct user actions.
const labels={queued:'排队',preparing:'准备中',submitted:'生成/下载中',uncertain:'待核对',held:'已暂停',
  download_held:'补下载暂停',download_queued:'待补下载',complete:'已生成',blocked:'已阻止',
  unverified:'原任务状态未知',mismatch:'任务不匹配',abandoned:'已放弃原编号',discarded:'已作废'};
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
const action=(text,fn,glyph='check',primary=false)=>{
  const b=el('button','btn ui-press'+(primary?' btn--primary':''),text);
  b.type='button';b.dataset.glyph=glyph;b.onclick=fn;return b;
};
const fingerprint=settings=>JSON.stringify([settings.prompt,settings.referenceIds]);
function imageUrl(url){
  try{const u=new URL(url,location.origin);return u.origin===location.origin&&u.pathname.startsWith('/media/')?new URL(workspaceUrl(u.href),location.origin).href:null;}
  catch{return null;}
}
const leaf=path=>String(path??'').split('/').at(-1);
const optionNames={aspect_ratio:'画幅',aspectRatio:'画幅',quality:'质量',resolution:'分辨率',size:'尺寸',count:'数量',n:'数量'};
function createFirstFramePanel(host,{shot,projectId,revision,api,canGenerate,reason,onCollected,onUse,currentAsset,refreshHost,onMutating=()=>{}}){
  const href=`/api/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shot.id)}/first-frame`;
  const settings={prompt:shot.prompt??'',referenceIds:[]};
  let data=null,ticket=0,busy=false,mutating=false,disposed=false,status='',checked=null,refsExpanded=false,refTerm='',refScroll=0,editing=true;
  let savedKey=fingerprint(settings);
  const unsent=()=>fingerprint(settings)!==savedKey;
  const confirmDiscard=()=>!unsent()||window.confirm('放弃本次尚未提交的首帧描述和参考图？');
  function beforeUnload(event){if(unsent()){event.preventDefault();event.returnValue='';}}
  listen(window,'beforeunload',beforeUnload);
  const originalRefs=new Set(shot.referenceIds??[]);
  const send=payload=>api(href,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  const snapshot=()=>({prompt:settings.prompt,referenceIds:[...settings.referenceIds]});
  function invalidate(){checked=null;paintProposal();}
  const statusLine=el('p','first-frame-status');statusLine.setAttribute('role','status');
  const form=el('section','first-frame-settings'),proposal=el('section','first-frame-proposal'),records=el('section','first-frame-records');
  const refresh=action('刷新原任务',()=>void load(),'refresh');
  refresh.classList.add('first-frame-refresh');refresh.setAttribute('aria-label','刷新原任务');refresh.title='刷新原任务';refresh.hidden=true;
  refreshHost.append(refresh);
  const switchEdit=action('再生成一张',()=>{
    if(busy)return;
    editing=!editing;checked=null;paintAll();host.parentElement.scrollTop=0;
  },'spark');
  switchEdit.classList.add('first-frame-switch');
  host.append(statusLine,switchEdit,records,form,proposal);
  function note(){
    const why=!canGenerate()?reason():'';
    statusLine.textContent=[why,status,editing?data?.reason:null].filter((value,index,all)=>value&&all.indexOf(value)===index).join(' · ');
    refresh.disabled=busy;host.setAttribute('aria-busy',String(busy));onMutating(mutating);
  }
  function paintFields(){
    form.replaceChildren();
    if(!data)return;
    const modelNames=(data.modelOptions??[]).map(m=>m.label??m.id).filter(Boolean);
    if(modelNames.length){const line=el('p','first-frame-model');line.append(el('span','','已校准模型'),el('strong','',modelNames.join(' / ')));form.append(line);}
    const label=el('label','planning-field');label.append(el('span','','首帧图像描述'));
    const prompt=el('textarea');prompt.rows=3;prompt.maxLength=4000;prompt.value=settings.prompt;
    prompt.placeholder='描述一张静态图的主体、构图和光线';prompt.disabled=busy||!canGenerate();
    prompt.oninput=()=>{settings.prompt=prompt.value;invalidate();};label.append(prompt);form.append(label);
    const refs=el('details','first-frame-refs'),summary=el('summary');refs.open=refsExpanded;
    const total=el('span','first-frame-ref-count');summary.append(el('span','','参考图（可选）'),total);
    function updateCount(){total.textContent=settings.referenceIds.length+'/4';}
    const search=el('input');search.type='search';search.value=refTerm;search.placeholder='搜索图片';search.setAttribute('aria-label','筛选参考图');
    const grid=el('div','first-frame-ref-grid'),opts=(data.referenceOptions??[]).filter(a=>a.kind==='image'&&typeof a.id==='string');
    function paintGrid(focusId){
      grid.replaceChildren();const term=refTerm.trim().toLocaleLowerCase();
      // Selected references stay visible even when a search limits other choices.
      const choices=opts.filter(a=>settings.referenceIds.includes(a.id)||String(a.name??a.path).toLocaleLowerCase().includes(term));
      for(const asset of choices){
        const selected=settings.referenceIds.includes(asset.id);
        const b=action('',()=>{
          if(busy||!canGenerate())return;
          if(selected)settings.referenceIds=settings.referenceIds.filter(id=>id!==asset.id);
          else if(settings.referenceIds.length<4)settings.referenceIds.push(asset.id);
          else return;
          refScroll=grid.scrollTop;updateCount();paintGrid(asset.id);invalidate();
        });
        b.className='first-frame-ref-choice';b.removeAttribute('data-glyph');b.dataset.assetId=asset.id;
        b.setAttribute('aria-label',asset.name??leaf(asset.path));b.setAttribute('aria-pressed',String(selected));
        b.disabled=busy||!canGenerate()||(!selected&&settings.referenceIds.length>=4);
        const url=imageUrl(asset.url);
        if(url){const img=el('img');img.src=url;img.loading='lazy';img.alt='';b.append(img);}
        else b.append(el('span','first-frame-ref-placeholder','图片'));
        b.append(el('span','first-frame-ref-name',asset.name??leaf(asset.path)));
        if(originalRefs.has(asset.id)||originalRefs.has(asset.path)||originalRefs.has(asset.path?.replace(/^制作\//,'')))b.title='原镜头已有引用 · '+(asset.name??asset.path);
        grid.append(b);
      }
      if(!choices.length)grid.append(el('p','first-frame-muted','没有符合条件的项目图片'));
      grid.scrollTop=refScroll;
      if(focusId)[...grid.querySelectorAll('button')].find(b=>b.dataset.assetId===focusId)?.focus({preventScroll:true});
    }
    search.oninput=()=>{refTerm=search.value;refScroll=0;paintGrid();};
    refs.addEventListener('toggle',()=>{refsExpanded=refs.open;});
    refs.append(summary,el('p','first-frame-muted','仅使用本次明确选中的项目图片，不改变镜头引用。'),search,grid);
    form.append(refs);updateCount();paintGrid();
    const missing=settings.referenceIds.filter(id=>!opts.some(a=>a.id===id));
    if(missing.length){
      const missingNote=el('div','first-frame-missing');
      for(const id of missing){const remove=action('移除不可用参考图',()=>{settings.referenceIds=settings.referenceIds.filter(x=>x!==id);invalidate();paintFields();},'close');missingNote.append(el('p','','参考图已不可用：'+id),remove);}
      form.append(missingNote);
    }
    paintProposal();
  }
  function paintSections(){
    const hasRecords=!!data?.records?.length;
    switchEdit.hidden=!hasRecords||!!checked;switchEdit.disabled=busy;
    switchEdit.textContent=editing?'查看生成记录':'再生成一张';
    switchEdit.dataset.glyph=editing?'library':'spark';
    // A pending origin must be reconciled, not submitted again. The backend is
    // authoritative; the edit surface remains available for terminal records.
    if(!editing&&!data?.preview&&(data?.records??[]).some(r=>!r.asset&&!r.collect&&r.state!=='abandoned'&&r.state!=='discarded'&&r.state!=='blocked'&&r.state!=='failed'))switchEdit.hidden=true;
    form.hidden=!editing||!!checked;
    proposal.hidden=!editing;
    records.hidden=editing||!hasRecords;
  }
  function paintProposal(){
    proposal.replaceChildren();paintSections();
    if(!data||!editing)return;
    if(!checked){
      const check=action('核对生成',()=>void prepare(),'check',true);
      check.disabled=busy||!canGenerate()||!settings.prompt.trim();
      proposal.append(check);
      return;
    }
    const {preview,input,key,referenceOptions,modelOptions}=checked;
    const panel=el('div','first-frame-confirm');
    const head=el('div','first-frame-record-head');head.append(el('h3','','核对本次生成'),action('返回修改',()=>{checked=null;paintAll();host.parentElement.scrollTop=0;},'undo'));
    const modelLabel=modelOptions.find(m=>m.id===preview.model)?.label??preview.model;
    panel.append(head,el('p','first-frame-model',modelLabel));
    const options=Object.entries(preview.options??{}).map(([k,v])=>`${optionNames[k]??k}：${typeof v==='object'?JSON.stringify(v):String(v)}`);
    if(options.length)panel.append(el('p','first-frame-muted',options.join(' · ')));
    panel.append(el('p','first-frame-frozen',preview.prompt));
    let waiting=preview.references?.length??0;
    const ready=()=>{waiting--;if(waiting===0&&confirm.isConnected)confirm.disabled=busy||!canGenerate();};
    if(waiting){
      const names=el('ul','first-frame-confirm-refs');
      for(const r of preview.references){
        // Resolve only the reference named in the server's frozen proposal,
        // not the currently selected grid, and never use an external URL.
        const asset=referenceOptions.find(a=>a.path==='制作/'+r.source&&a.kind==='image');
        const row=el('li','first-frame-confirm-ref'),url=imageUrl(asset?.url);
        if(url&&/^[a-f0-9]{64}$/.test(r.sha256)){
          const src=new URL(url);src.searchParams.set('sha256',r.sha256);
          const img=el('img');img.alt='';img.onload=ready;
          img.onerror=()=>img.replaceWith(el('span','first-frame-ref-placeholder','图片已变化或不可用，请返回核对'));
          img.src=src.href;row.append(img);
        }else row.append(el('span','first-frame-ref-placeholder','图片不可用，请返回核对'));
        const info=el('div','first-frame-confirm-ref-info'),name=el('strong','',asset?.name??leaf(r.source));
        name.title=r.source;info.append(name);
        const evidence=el('details','first-frame-request');evidence.append(el('summary','','核对文件'),el('code','',r.source),el('code','',r.sha256));info.append(evidence);
        row.append(info);names.append(row);
      }
      panel.append(el('strong','','本次参考图'),names);
    }else panel.append(el('p','first-frame-muted','不上传参考图'));
    if(modelLabel!==preview.model){
      const modelDetails=el('details','first-frame-request');
      modelDetails.append(el('summary','','模型编号'),el('code','',preview.model));panel.append(modelDetails);
    }
    panel.append(el('p','first-frame-cost','仅提交一次图片生成，可能消耗额度；费用以网页实际显示为准。不自动绑定或生成视频。'));
    const confirm=action('确认生成一次',()=>{
      if(waiting||!canGenerate()||busy||fingerprint(settings)!==key){invalidate();return;}
      void mutate({action:'submit',confirmed:true,digest:preview.digest,settings:input});
    },'spark',true);
    confirm.disabled=waiting>0||busy||!canGenerate();panel.append(confirm);proposal.append(panel);
  }
  function paintRecords(){
    records.replaceChildren();
    const rows=data?.records??[];
    if(!rows.length)return;
    records.append(el('h3','','本镜头生成记录'));
    if(currentAsset){
      const original=el('div','first-frame-current');const url=imageUrl(currentAsset.url);
      if(currentAsset.kind==='image'&&url){const img=el('img');img.src=url;img.alt='当前绑定画面';original.append(img);}
      const text=el('div');text.append(el('strong','','当前画面保持不变'),el('p','first-frame-muted',currentAsset.name));original.append(text);records.append(original);
    }
    // Latest record above historical candidates; status/history belongs to this
    // shot and is never inferred from a filename or another shot's result.
    for(const row of rows){
      const card=el('article','first-frame-record');card.dataset.requestId=row.requestId;
      const historical=!row.current||row.revision!==revision;
      const heading=el('div','first-frame-record-head');
      heading.append(el('strong','',row.asset?'已收录图片':labels[row.state]??row.state),el('span','first-frame-muted','草稿 '+row.revision));
      card.append(heading);
      if(historical)card.append(el('p','first-frame-history','历史候选 · 原版本 '+row.revision+'，不代表当前输入'+(row.asset?'；须按当前草稿重新生成。':'')));
      const details=el('details','first-frame-request'),summary=el('summary','','原任务编号');details.append(summary,el('code','',row.requestId));
      if(row.asset){
        const result=el('div','first-frame-result'),img=el('img');img.alt='已收录的首帧候选 · '+row.asset.name;
        const use=action(historical?'历史候选 · 不可绑定':'用作首帧',async()=>{
          if(historical||busy||!canGenerate()||!confirmDiscard())return;
          busy=mutating=true;status='正在核对已收录图片…';paintAll();
          try{
            const latest=await api(href);if(disposed)return;data=latest;
            const proof=latest.records?.find(r=>r.requestId===row.requestId);
            if(!canGenerate()||!proof?.current||proof.revision!==revision||proof.asset?.id!==row.asset.id||proof.asset?.sha256!==row.asset.sha256||proof.asset?.path!==row.asset.path){
              status='候选或当前草稿已变化，请重读后重新生成。';return;
            }
            if(await onUse(proof.asset))return;status='镜头或素材已变化，请重读后再选择。';
          }
          catch(err){status=err.message;}
          finally{if(!disposed){busy=mutating=false;paintAll();}}
        },'check',!historical);
        use.disabled=true;
        const url=imageUrl(row.asset.url);
        img.onload=()=>{use.disabled=historical||busy||!canGenerate();};
        img.onerror=()=>{use.disabled=true;result.replaceChildren(el('p','first-frame-muted','图片无法预览，请刷新原任务。'));};
        if(url){img.src=url;result.append(img);}else result.append(el('p','first-frame-muted','图片地址不可用，请刷新原任务。'));
        card.append(result,use);
      }else{
        const link=el('a','first-frame-task-link','到任务中心核对原任务');
        link.href=workspaceUrl(`/tasks.html?project=${encodeURIComponent(projectId)}&task=${encodeURIComponent(row.requestId)}`);card.append(link);
      }
      if(row.collect){const collect=action('收录图片',()=>void mutate({action:'collect',confirmed:true,requestId:row.requestId}),'plus',true);collect.disabled=busy||!canGenerate();card.append(collect);}
      if(row.canAbandon){
        const abandon=action('核对后放弃原编号',()=>{
          if(window.confirm('放弃编号不会取消已产生的生成，也不会重新提交。继续？'))void mutate({action:'abandon',confirmed:true,requestId:row.requestId});
        },'close');
        abandon.disabled=busy||!canGenerate();card.append(abandon);
      }
      card.append(details);records.append(card);
    }
  }
  function paintAll(){note();paintFields();paintRecords();paintSections();}
  async function load(keepStatus=false){
    if(disposed||busy)return;
    const seq=++ticket;busy=true;checked=null;if(!keepStatus)status='正在读取原任务…';paintAll();
    try{const value=await api(href);if(disposed||seq!==ticket)return;data=value;if(!keepStatus)status='';if(value.records?.length&&!keepStatus)editing=false;}
    catch(err){if(!disposed&&seq===ticket)status=err.message;}
    finally{if(!disposed&&seq===ticket){busy=false;paintAll();}}
  }
  async function prepare(){
    if(disposed||busy||!canGenerate())return;
    const input=snapshot(),key=fingerprint(input),seq=++ticket;busy=true;checked=null;status='正在核对…';paintAll();
    try{
      const value=await send({action:'preview',settings:input});if(disposed||seq!==ticket)return;
      data=value;status='';
      if(value.preview&&canGenerate()&&fingerprint(settings)===key){checked={preview:value.preview,input,key,referenceOptions:value.referenceOptions??[],modelOptions:value.modelOptions??[]};host.parentElement.scrollTop=0;}
    }catch(err){if(!disposed&&seq===ticket)status=err.message;}
    finally{if(!disposed&&seq===ticket){busy=false;paintAll();}}
  }
  async function mutate(payload){
    if(disposed||busy||!canGenerate())return;
    const seq=++ticket;busy=mutating=true;checked=null;
    status=payload.action==='submit'?'正在登记原任务…':payload.action==='collect'?'正在验证并收录图片…':'正在放弃原编号…';paintAll();
    try{
      const value=await send(payload);if(disposed||seq!==ticket)return;
      if(payload.action==='submit')savedKey=fingerprint(settings);
      status=payload.action==='collect'?'已收录 · 请选择首帧':payload.action==='submit'?'已登记原任务。':'已放弃原编号。';editing=false;host.parentElement.scrollTop=0;
      if(value.asset)await onCollected(value.asset);
    }catch(err){if(!disposed&&seq===ticket)status=err.message+'。请刷新原任务，勿重复提交。';}
    finally{if(!disposed&&seq===ticket){busy=mutating=false;await load(true);}}
  }
  return {
    open(){refresh.hidden=false;if(!data&&!busy)void load();else{checked=null;paintAll();}},
    close(){
      refresh.hidden=true;checked=null;
      // Read-only work can outlive the visible tab, but must not update the
      // next visit or supply a stale confirmation. Re-read on return.
      if(busy&&!mutating){++ticket;busy=false;data=null;status='';paintAll();}
    },
    isMutating:()=>mutating,confirmDiscard,
    dispose(){disposed=true;ticket++;window.removeEventListener('beforeunload',beforeUnload);}
  };
}

return {createFirstFramePanel};

}
