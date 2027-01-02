
export function makeStoryboardPlanning(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;
const {watch, unwatch, reportControls}=libs["playback-diagnostics"];
const {uid,previewUrl,modalCloseButton}=libs["browser"];
const {createFirstFramePanel}=libs["storyboard-first-frame"];



// A transient input surface: all durable content still belongs to doc.shots.
const element=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
const action=(text,handler,primary=false)=>{const b=element('button','btn ui-press'+(primary?' btn--primary':''),text);b.type='button';b.onclick=handler;return b;};
const field=(name,type,value,placeholder='')=>{
  const label=element('label','planning-field');label.append(element('span','',name));
  const input=element(type==='textarea'?'textarea':'input');if(type!=='textarea')input.type=type;
  input.value=value??'';input.placeholder=placeholder;
  if(type==='textarea'){input.rows=2;input.maxLength=4000;}
  else {input.min='.2';input.max='86400';input.step='.1';input.inputMode='decimal';}
  label.append(input);return {label,input};
};
const DEFAULT_DURATION='4';
const blank=()=>({duration:DEFAULT_DURATION,narration:'',prompt:''});
// A prefilled default is not an edit. Pasting a script may replace the
// initial unused row, and opening then closing the dialog loses nothing.
const hasEdits=row=>row.duration!==DEFAULT_DURATION||!!row.narration||!!row.prompt;
const validDuration=value=>Number.isFinite(Number(value))&&Number(value)>=.2&&Number(value)<=86400;
const trimmed=row=>({duration:Number(row.duration),narration:row.narration.trim(),prompt:row.prompt.trim()});
function parsePlanningText(value){
  const lines=value.split(/\r?\n/u).map(line=>line.trim()).filter(Boolean);
  if(!lines.length||lines.length>50)throw Error('每次读取 1–50 行。');
  return lines.map((line,i)=>{
    const separator=line.includes('｜')?'｜':line.includes('|')?'|':line.includes('\t')?'\t':null;
    const pieces=separator?line.split(separator):[line];
    if(pieces.length===1){if(pieces[0].length>4000)throw Error('第 '+(i+1)+' 行文本过长。');return {...blank(),duration:'',narration:pieces[0]};}
    if(pieces.length!==3)throw Error('第 '+(i+1)+' 行不是「时长｜旁白｜画面」。');
    const [duration,narration,prompt]=pieces.map(s=>s.trim());
    if(!validDuration(duration))throw Error('第 '+(i+1)+' 行请填写有效秒数（至少 0.2 秒）。');
    if(narration.length>4000||prompt.length>4000)throw Error('第 '+(i+1)+' 行文本过长。');
    return {duration,narration,prompt};
  });
}
function modal(id,title){
  const d=element('dialog','planning-dialog');d.id=id;d.setAttribute('aria-label',title);
  const header=element('header','planning-header'),close=modalCloseButton('关闭',()=>d.close());header.append(element('h2','',title),close);
  const body=element('div','planning-body'),footer=element('footer','planning-footer');
  d.append(header,body,footer);host.append(d);
  d.addEventListener('close',()=>d.remove(),{once:true});return {d,body,footer,header,close};
}
function openPlanning({append,canEdit}){
  const {d,body,footer,close}=modal('planning-dialog','写分镜');
  const status=element('p','planning-status');status.setAttribute('role','status');footer.append(status);
  const importDetails=element('details','planning-import'),summary=element('summary','','粘贴多行剧本');importDetails.append(summary);
  const paste=field('每行一镜','textarea','','4｜开场旁白｜晨雾中的街道');paste.input.id='planning-text';paste.input.rows=5;paste.input.maxLength=40000;
  importDetails.append(paste.label,element('small','','时长｜旁白｜画面，或每行一句旁白（随后填写秒数）。'));
  const rowsHost=element('div','planning-rows'),previewHost=element('div','planning-preview');previewHost.hidden=true;
  let rows=[blank()],preview=false,busy=false,expanded=0;
  const report=msg=>{status.textContent=msg;};
  function refreshFooter(){
    const n=rows.length,total=rows.every(r=>validDuration(r.duration))?Math.round(rows.reduce((sum,r)=>sum+Number(r.duration),0)*100)/100:null;
    count.textContent=n+' 个镜头'+(total===null?' · 待填写时长':' · '+total+' 秒');
    add.disabled=n>=50;report('');
  }
  const count=element('strong','planning-count'),add=action('＋ 添加一镜',()=>{if(rows.length>=50)return;rows.push(blank());expanded=rows.length-1;paintRows();refreshFooter();rowsHost.lastElementChild.querySelector('textarea').focus();});
  const paintRows=()=>{
    rowsHost.replaceChildren();
    rows.forEach((row,i)=>{
      const card=element('details','planning-shot'),heading=element('summary','planning-card-summary');
      card.open=i===expanded;
      const h=element('strong','','镜头 '+(i+1)),durationTag=element('span','planning-duration'),brief=element('span','planning-card-brief');
      heading.append(h,durationTag,brief);card.append(heading);
      const fields=element('div','planning-card-fields'),remove=action('移除',()=>{rows.splice(i,1);if(!rows.length)rows.push(blank());expanded=Math.min(i,rows.length-1);paintRows();refreshFooter();});
      remove.setAttribute('aria-label','移除镜头 '+(i+1));remove.disabled=rows.length===1;
      const duration=field('时长（秒）','number',row.duration,'填写秒数'),narration=field('旁白','textarea',row.narration,'该镜说什么？'),prompt=field('画面','textarea',row.prompt,'画面、动作、机位');
      const updateSummary=()=>{durationTag.textContent=validDuration(row.duration)?Number(row.duration)+' 秒':'待填写';brief.textContent=row.narration.trim()||row.prompt.trim()||'待填写内容';};
      for(const [key,f] of [['duration',duration],['narration',narration],['prompt',prompt]]){f.input.setAttribute('aria-label','镜头 '+(i+1)+' '+f.label.firstChild.textContent);f.input.oninput=()=>{row[key]=f.input.value;updateSummary();refreshFooter();};}
      fields.append(duration.label,narration.label,prompt.label,remove);card.append(fields);rowsHost.append(card);updateSummary();
      card.addEventListener('toggle',()=>{if(card.open&&card.isConnected){expanded=i;for(const other of rowsHost.children)if(other!==card)other.open=false;}});
    });
  };
  importDetails.append(action('读取到分镜',()=>{
    try{
      const parsed=parsePlanningText(paste.input.value);
      const existing=rows.filter(hasEdits);
      if(existing.length+parsed.length>50)throw Error('每批最多 50 镜。');
      rows=[...existing,...parsed];expanded=existing.length;paste.input.value='';importDetails.open=false;paintRows();refreshFooter();
    }catch(e){report(e.message);}
  }));
  const editControls=element('div','planning-controls');editControls.append(importDetails,rowsHost,add);body.append(editControls,previewHost);
  const goBack=action('返回修改',()=>setPreview(false));
  const confirm=action('预览分镜',async()=>{
    if(busy)return;
    if(!preview){
      const bad=rows.findIndex(r=>!validDuration(r.duration)||(!r.narration.trim()&&!r.prompt.trim()));
      if(bad!==-1){report('镜头 '+(bad+1)+' 请填写时长及旁白或画面。');expanded=bad;rowsHost.children[bad].open=true;rowsHost.children[bad].scrollIntoView({block:'center'});return;}
      setPreview(true);return;
    }
    if(!canEdit()){report('当前草稿不可修改，请先核对最新版本。');return;}
    busy=true;confirm.disabled=true;goBack.disabled=true;close.disabled=true;
    try{
      // UUID is generated only by the app, not constructed from pasted content.
      const shots=rows.map(row=>({id:'shot-new-'+uid(),source:null,start:0,end:0,captionTexts:[],candidateIds:[],referenceIds:[],locked:false,draftAdded:true,...trimmed(row)}));
      if(await append(shots))d.close();
    }catch(e){report(e.message);}
    finally{busy=false;confirm.disabled=false;goBack.disabled=false;close.disabled=false;}
  },true);
  const bar=element('div','planning-actions');bar.append(count,goBack,confirm);footer.append(bar);
  function setPreview(value){
    preview=value;d.classList.toggle('planning-is-preview',value);editControls.hidden=value;previewHost.hidden=!value;goBack.hidden=!value;
    confirm.textContent=value?'加入草稿':'预览分镜';report('');
    if(value){
      previewHost.replaceChildren(element('p','planning-summary','全部为待准备镜头 · 只追加，不覆盖原稿'));
      for(const [index,r] of rows.entries()){
        const card=element('article','planning-preview-card'),header=element('header');header.append(element('strong','','镜头 '+(index+1)),element('span','planning-duration',Number(r.duration)+' 秒'));card.append(header);
        if(r.narration.trim())card.append(element('p','planning-narration',r.narration.trim()));
        if(r.prompt.trim())card.append(element('p','planning-prompt',r.prompt.trim()));
        previewHost.append(card);
      }
      confirm.focus();
    }else rowsHost.querySelector('details[open] input')?.focus();
    body.scrollTop=0;
  }
  const mayClose=()=>!busy&&(!(rows.some(hasEdits)||paste.input.value.trim())||window.confirm('放弃本次未加入草稿的分镜？'));
  close.onclick=()=>{if(mayClose())d.close();};d.addEventListener('cancel',e=>{if(!mayClose())e.preventDefault();});
  paintRows();refreshFooter();setPreview(false);d.showModal();rowsHost.querySelector('textarea').focus();
}

// Binding uses a current project's actual indexed assets. Rechecked by the
// caller at commit; the dialog can never accept an arbitrary filesystem path.
function openSourceBinding({shot,assets,bind,importMedia,canEdit,firstFrame,onClose,initialGeneration=false}){
  const {d,body,footer,header,close}=modal('bind-source-dialog',shot.source?'更换画面':'绑定画面');
  const status=element('p','planning-status');status.setAttribute('role','status');
  const picker=element('select');picker.id='bind-source-select';const label=element('label','planning-field');label.append(element('span','','镜头素材'),picker);
  const initial=shot.source?'制作/'+shot.source:'';
  // Verified AI candidates are adopted only through their own first-frame receipt.
  // A source already bound to this shot remains available as a no-op selection.
  const localAssets=()=>assets().filter(a=>!a.firstFrame||a.path===initial);
  const preview=element('div','planning-binding-preview'),grid=element('div','planning-asset-grid'),search=element('input');search.type='search';search.placeholder='筛选图片或视频';search.setAttribute('aria-label','筛选镜头素材');
  const list=element('details','planning-source-list');list.append(element('summary','','列表选择'),label);
  const feedback=reportControls(),release=()=>preview.querySelectorAll('video').forEach(v=>{v.pause();unwatch(v);});
  const showPreview=()=>{
    release();preview.replaceChildren();const found=assets().find(a=>a.path===picker.value);
    feedback.hidden=found?.kind!=='video';
    if(found?.kind==='image'){const img=element('img');img.alt='所选画面';img.src=previewUrl(found.url);preview.append(img);}
    else if(found?.kind==='video'){const video=element('video');video.src=watch(video,previewUrl(found.url),'video','source-binding');video.controls=true;video.playsInline=true;video.preload='metadata';preview.append(video);}
    else preview.append(element('span','','暂无画面'));
    for(const button of grid.children)if(button.dataset.path!==undefined)button.setAttribute('aria-pressed',String(button.dataset.path===picker.value));
  };
  function paintGrid(){
    grid.replaceChildren(importButton);
    const term=search.value.trim().toLocaleLowerCase();
    for(const a of [{path:'',name:'待准备',kind:null},...localAssets().filter(a=>a.path.toLocaleLowerCase().includes(term)).slice(0,48)]){
      const b=action('',()=>{picker.value=a.path;showPreview();});b.dataset.path=a.path;b.classList.add('planning-asset-choice');b.setAttribute('aria-label',a.name);b.title=a.path;
      if(a.kind==='image'){const img=element('img');img.src=previewUrl(a.url,'thumb');img.loading='lazy';img.alt='';b.append(img);}
      else {const badge=element('span','planning-asset-type',a.kind==='video'?'▶':'−');b.append(badge);}
      b.append(element('span','planning-asset-name',a.name));b.setAttribute('aria-pressed',String(a.path===picker.value));grid.append(b);
    }
  }
  search.oninput=paintGrid;
  const fill=path=>{
    picker.replaceChildren();
    const none=element('option','','待准备（无画面）');none.value='';picker.append(none);
    for(const a of localAssets()){
      const opt=element('option','',a.name);opt.value=a.path;opt.title=a.path;picker.append(opt);
    }
    picker.value=path;if(picker.selectedIndex<0)picker.value='';paintGrid();showPreview();
  };
  picker.onchange=showPreview;
  const file=element('input');file.type='file';file.accept='.png,.jpg,.jpeg,.webp,.mp4,.mov,.webm';file.hidden=true;
  const importButton=action('',()=>file.click());importButton.classList.add('planning-asset-choice','planning-asset-import');importButton.setAttribute('aria-label','导入画面');importButton.append(element('span','planning-asset-type','＋'),element('span','planning-asset-name','导入画面'));
  const local=element('div','planning-source-local');local.append(preview,feedback,search,grid,list,file);body.append(local);
  let busy=false,framePanel=null,showGeneration=false;
  async function apply(found){
    if(busy||!canEdit())throw Error('当前镜头不可修改。');
    busy=true;close.disabled=true;
    try{const result=await bind(found?found.path.slice('制作/'.length):null);if(result)d.close();return result;}
    finally{busy=false;close.disabled=false;}
  }
  const commit=action('应用画面',async()=>{
    const chosen=picker.value,found=localAssets().find(a=>a.path===chosen);
    if(chosen&&!found){status.textContent='素材已失效，请重新选择。';return;}
    if(framePanel?.isMutating()||framePanel&&!framePanel.confirmDiscard())return;
    try{await apply(found);}catch(e){status.textContent=e.message;}
  },true);
  if(firstFrame){
    const host=element('section','first-frame-panel');host.hidden=true;body.append(host);
    const toggle=action('生成首帧',()=>{
      if(busy||framePanel?.isMutating())return;
      showGeneration=!showGeneration;local.hidden=showGeneration;host.hidden=!showGeneration;footer.hidden=showGeneration;
      header.querySelector('h2').textContent=showGeneration?'生成首帧':shot.source?'更换画面':'绑定画面';
      d.setAttribute('aria-label',header.querySelector('h2').textContent);
      toggle.textContent=showGeneration?'选择素材':'生成首帧';toggle.dataset.glyph=showGeneration?'library':'spark';
      toggle.setAttribute('aria-pressed',String(showGeneration));body.scrollTop=0;
      if(showGeneration)framePanel.open();else framePanel.close();
    });
    toggle.classList.add('first-frame-toggle');toggle.dataset.glyph='spark';toggle.setAttribute('aria-pressed','false');header.insertBefore(toggle,close);
    const refreshHost=element('span','first-frame-refresh-host');header.insertBefore(refreshHost,close);
    framePanel=createFirstFramePanel(host,{...firstFrame,refreshHost,shot:firstFrame.savedShot??shot,currentAsset:assets().find(a=>a.path===initial),
      onMutating:value=>{close.disabled=toggle.disabled=value||busy;},
      onCollected:async()=>{await firstFrame.reloadAssets();if(d.isConnected)fill(picker.value);},
      onUse:async candidate=>{
        if(!firstFrame.canGenerate()||!canEdit())throw Error('请先保存并核对当前镜头。');
        await firstFrame.reloadAssets();
        if(!d.open||!firstFrame.canGenerate()||!canEdit())throw Error('镜头已变化，请重新打开。');
        const found=assets().find(a=>a.id===candidate.id&&a.path===candidate.path&&a.kind==='image');
        if(!found||candidate.source!==found.path.slice('制作/'.length))throw Error('已收录图片无法核对，请刷新原任务。');
        return apply(found);
      }
    });
  }
  file.onchange=async()=>{
    if(!file.files?.length||busy||!canEdit())return;const selected=file.files[0];file.value='';busy=true;importButton.disabled=commit.disabled=close.disabled=true;status.textContent='正在导入…';
    try{const path=await importMedia(selected);fill(path);status.textContent='';}
    catch(e){status.textContent=e.message;}finally{busy=false;importButton.disabled=commit.disabled=close.disabled=false;}
  };
  const mayClose=()=>!busy&&!framePanel?.isMutating()&&(!framePanel||framePanel.confirmDiscard());
  close.onclick=()=>{if(mayClose())d.close();};
  d.addEventListener('cancel',e=>{if(!mayClose())e.preventDefault();});
  d.addEventListener('close',()=>{release();framePanel?.dispose();onClose?.();},{once:true});
  footer.append(status,commit);fill(initial);d.showModal();
  if(initialGeneration&&framePanel)header.querySelector('.first-frame-toggle')?.click();
}

return {parsePlanningText,openPlanning,openSourceBinding};

}
