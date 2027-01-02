
export function makeStoryboardGeneration(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;
const {workspaceUrl}=libs["browser"];

// Explicit local generation proposal. A dirty/switching editor never confirms an old preview.
const labels={queued:'排队',preparing:'准备中',submitted:'生成/下载中',uncertain:'待核对',held:'已暂停',download_held:'补下载暂停',download_queued:'待补下载',complete:'完成',blocked:'已阻止',unverified:'原任务状态未知',mismatch:'任务不匹配'};
function el(tag,text){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;}
function button(text,fn){const b=el('button',text);b.type='button';b.className='btn';b.onclick=fn;b.dataset.glyph=({'核对生成':'check','刷新任务':'refresh','收录为候选':'plus','确认生成一次':'spark'})[text]??'check';return b;}
function createShotGeneration(root,{projectId,getContext,onCandidate,api,onPrepare,onSave}){
  const summary=root.querySelector('summary'),body=root.querySelector('.generation-body');
  let key=null,context=null,data=null,settings=null,busy=false,ticket=0,preview=null,status='';
  function current(){return getContext();}
  function still(c){const now=current();return now?.shotId===c.shotId&&now.revision===c.revision&&now.canWrite;}
  const href=c=>`/api/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(c.shotId)}/generation`;
  function render(){
    if(!context)return;
    body.replaceChildren();
    const head=el('div');head.className='generation-head';
    const check=button('核对生成',()=>load(true));check.disabled=busy||!context.canWrite||!!context.canPrepare;if(!context.canPrepare)head.append(check);
    const prep=context.canPrepare&&onPrepare?button('先绑定画面',onPrepare):context.canSave&&onSave?button('保存后继续',onSave):null;
    if(prep){prep.classList.add('btn--primary');prep.disabled=busy;head.prepend(prep);}
    else if(!check.disabled)check.classList.add('btn--primary');
    const refresh=button('刷新任务',()=>load(false));refresh.disabled=busy;head.append(refresh);body.append(head);
    if(data?.frameOptions&&!context.canPrepare){
      if(!settings){settings={model:'Veo 3.1 - Lite',aspectRatio:'9:16',startFrame:data.frameOptions[0]??'',endFrame:''};}
      const field=(label,node)=>{const holder=el('label');node.setAttribute('aria-label',label);holder.append(el('span',label),node);body.append(holder);};
      const model=el('input');model.value=settings.model;model.maxLength=100;model.placeholder='填写已校准网页的模型名';model.oninput=()=>{settings.model=model.value;preview=null;status='参数已修改，请重新核对。';renderPreview();};field('模型',model);
      const select=(label,key,options)=>{const s=el('select');for(const [v,t] of options){const o=el('option',t);o.value=v;s.append(o);}s.value=settings[key];s.onchange=()=>{settings[key]=s.value;preview=null;status='参数已修改，请重新核对。';renderPreview();};field(label,s);};
      select('画幅','aspectRatio',[['9:16','9:16 竖屏'],['16:9','16:9 横屏']]);
      const choices=data.frameOptions.map(p=>[p,p]);select('首帧（必选）','startFrame',[['','请选择'],...choices]);select('尾帧（可选）','endFrame',[['','无'],...choices]);
      for(const input of body.querySelectorAll('input,select'))input.disabled=busy||!context.canWrite;
    }
    const panel=el('div');panel.className='generation-preview';body.append(panel);
    renderPreview();
    for(const row of data?.records??[]){
      const card=el('div');card.className='generation-record';const historical=row.revision!==context.revision;const heading=el('strong',row.candidate?'已收录候选':`${labels[row.state]??row.state} · 草稿 ${row.revision}`);card.append(heading);if(historical)card.append(el('p',`历史候选 · 原版本 ${row.revision}，不代表当前输入`));
      const id=el('code',row.requestId);const debug=el('details');debug.append(el('summary','任务编号'),id);card.append(debug);
      if(!row.candidate){const a=el('a','到任务中心核对原任务');a.className='btn';a.href=workspaceUrl(`/tasks.html?project=${encodeURIComponent(projectId)}&task=${encodeURIComponent(row.requestId)}`);card.append(a);}
      if(row.collect){const b=button('收录为候选',()=>post({action:'collect',requestId:row.requestId,confirmed:true}));b.disabled=busy||!context.canWrite;card.append(b);}body.append(card);
    }
  }
  function renderPreview(){const panel=body.querySelector('.generation-preview');if(!panel)return;panel.replaceChildren();
    if(!context.canWrite)panel.append(el('p','请先保存当前镜头的全部修改，解锁后才能生成或收录。'));
    if(status||data?.reason)panel.append(el('p',status||data.reason));
    if(!preview)return;
    const info=el('div');info.className='generation-proposal';info.append(el('strong',`${preview.model} · ${preview.aspectRatio} · ${preview.duration} 秒`),el('p',preview.prompt));
    const frames=Object.entries(preview.frames??{}).map(([role,ref])=>(role==='start_frame'?'首帧：':'尾帧：')+ref.source);
    info.append(el('p',frames.length?frames.join('；'):'不上传首尾参考图'),el('p','仅提交 1 条视频任务，可能消耗 Flow 额度；费用以网页实际显示为准。生成完成不会自动采用。'));
    const input=el('input');input.type='checkbox';const label=el('label');label.className='generation-confirm';label.append(input,el('span','核对以上内容，同意提交一次生成'));info.append(label);
    const b=button('确认生成一次',()=>post({action:'submit',digest:preview.digest,confirmed:true,...(settings?{settings:{...settings}}:{})}));b.classList.add('btn--primary');b.disabled=true;input.onchange=()=>{b.disabled=!input.checked||busy||!context.canWrite;};info.append(b);panel.append(info);
  }
  async function load(show){
    if(!context||busy)return;const c={...context};const seq=++ticket;busy=true;status='正在读取原任务…';preview=null;render();
    try{const search=new URLSearchParams(settings??{});const value=await api(href(c)+(search.size?'?'+search:''));if(seq!==ticket)return;data=value;status='';if(show&&still(c))preview=value.preview??null;}
    catch(e){if(seq===ticket)status=e.message;}
    finally{if(seq===ticket){busy=false;render();}}
  }
  async function post(payload){if(!context||busy||!still(context))return;const c={...context};const seq=++ticket;busy=true;preview=null;status=payload.action==='submit'?'正在登记原任务…':'正在验证本地视频…';render();
    try{const result=await api(href(c),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});if(result.candidate)onCandidate(result.candidate);if(seq===ticket)status=result.message??'原任务已处理。';}
    catch(e){if(seq===ticket)status=e.message+'。请刷新原任务，勿重复提交。';}
    finally{if(seq===ticket){busy=false;const previous=status;await load(false);if(seq+1===ticket){status=previous;render();}}}
  }
  root.addEventListener('toggle',()=>{if(root.open&&context&&!busy)void load(false);});
  return {update(next){
    if(!next){root.hidden=true;context=null;key=null;ticket++;busy=false;return;}
    root.hidden=false;const nextKey=JSON.stringify([next.shotId,next.revision,next.canWrite,next.canPrepare,next.canSave]);if(nextKey===key)return;
    const switched=context?.shotId!==next.shotId||context?.revision!==next.revision;key=nextKey;context=next;ticket++;busy=false;preview=null;status='';if(switched){data=null;settings=null;root.open=false;}render();if(root.open)void load(false);
  }};
}

return {createShotGeneration};

}
