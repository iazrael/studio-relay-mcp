
export function makeStoryboardReadiness(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;

const names={prepare:'待准备',generate:'待生成',pending:'进行中',reconcile:'待核对',review:'候选待审',adopted:'已采用',unknown:'未知'};
const groups={
  picture:{label:'待准备',icon:'▧',states:['prepare','generate','unknown']},
  tasks:{label:'任务',icon:'◷',states:['pending','reconcile']},
  review:{label:'审片',icon:'◇',states:['review']},
  adopted:{label:'采用',icon:'✓',states:['adopted']}
};
const matches=(shot,key)=>groups[key]?.states.includes(shot.state);
const renderNames={none:'未生成',current:'当前版本',historical:'历史记录',in_progress:'进行中',unknown:'待核对'};
const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=text;return node;};

function createStoryboardReadiness({root,projectId,onSelectShot,compactButton,onOpen=()=>{},onEdit=null,fetchImpl=fetch}){
  let disposed=false,token=0,model=null,selected=null,last={revision:null,dirty:false},inflight=null;
  const endpoint='/api/projects/'+encodeURIComponent(projectId)+'/readiness';
  const refreshButton=el('button','readiness-refresh','↻');
  refreshButton.type='button';refreshButton.title='刷新制作进度';refreshButton.setAttribute('aria-label','刷新制作进度');
  refreshButton.addEventListener('click',()=>refresh(last,{force:true}));
  function showCompact(message){
    if(!compactButton)return;
    compactButton.hidden=false;
    const order=['reconcile','unknown','prepare','generate','review','pending'];
    const state=order.find(k=>model?.shots?.some(s=>s.state===k));
    const matching=model?.shots?.filter(s=>s.state===state)??[];
    const target=matching[0];
    const canEdit=!message&&!last.dirty&&!model?.conflict&&!!model?.shots?.length&&!state&&model?.render?.state==='ready'&&!!onEdit;
    const text=message||model?.conflict?'进度待核对':state?names[state]+' '+matching.length:canEdit?'进入剪辑':model?'已采用 '+(model.counts.adopted??0):'制作进度';
    compactButton.textContent=text;
    compactButton.dataset.critical=String(state==='reconcile'||state==='unknown'||!!model?.conflict);
    compactButton.classList.toggle('btn--primary',canEdit);
    compactButton.onclick=()=>canEdit?onEdit():!message&&!last.dirty&&!model?.conflict&&target?.shotId?onSelectShot(target.shotId,target.state):onOpen();
  }
  function show(message=null){
    if(disposed)return;
    root.hidden=false;showCompact(message);
    const top=el('div','readiness-top');
    top.append(el('strong',null,'制作进度'));
    if(model)top.append(el('span','readiness-version',model.revision?'v'+model.revision:'未保存'));
    top.append(refreshButton);
    root.replaceChildren(top);
    if(message)root.append(el('p','readiness-note',message));
    if(!model)return;
    const {shots,counts,proof,delivery}=model;
    const progress=el('div','readiness-bar');
    progress.setAttribute('role','img');progress.setAttribute('aria-label',`${shots.filter(s=>s.adopted===true||s.state==='adopted').length}/${shots.length} 镜头已采用`);
    for(const key of Object.keys(names)){if(!(counts[key]>0))continue;const seg=el('span','readiness-'+key);seg.style.flexGrow=String(counts[key]);progress.append(seg);}
    root.append(progress);
    const filters=el('div','readiness-filters');
    for(const [key,group] of Object.entries(groups)){
      const count=shots.filter(s=>matches(s,key)).length;
      const button=el('button','readiness-filter');
      button.append(el('span','readiness-icon',group.icon),el('span','readiness-count',String(count)),el('span','readiness-label',group.label));
      button.type='button';button.dataset.state=key;button.disabled=last.dirty||!count;
      button.setAttribute('aria-label',group.label+' '+count);
      button.setAttribute('aria-pressed',String(selected===key));
      button.addEventListener('click',()=>{selected=selected===key?null:key;show();});
      filters.append(button);
    }
    root.append(filters);
    if(selected&&!last.dirty){
      const list=el('div','readiness-shots');
      for(const shot of shots.filter(s=>matches(s,selected))){
        const button=el('button','readiness-shot','镜头 '+(shots.indexOf(shot)+1));
        if(!shot.shotId)continue;
        button.type='button';
        const note=shot.issues?.[0]?.label; if(note)button.append(el('span','readiness-shot-status',shot.state==='review'?note:names[shot.state]));
        if(note)button.title=note;
        button.addEventListener('click',()=>onSelectShot(shot.shotId,shot.state));
        list.append(button);
      }
      root.append(list);
    }
    const footer=el('div','readiness-footer');
    const render=(name,r)=>el('span','readiness-output',name+' · '+(renderNames[r?.state]??'待核对'));
    footer.append(render('校样',proof),render('正式版',delivery));
    if(model.render?.state==='ready'){const ready=el('span','readiness-can-proof','可预检');ready.title='进入原导出预检核实媒体解码与剪辑范围';footer.append(ready);}
    root.append(footer);
  }
  async function refresh({revision=null,dirty=false}={}, {force=false}={}){
    if(disposed)return;
    const unchanged=last.revision===revision&&last.dirty===dirty;
    last={revision,dirty};
    if(dirty){token++;inflight=null;refreshButton.disabled=true;show('先保存更新进度');return;}
    if(!force&&unchanged&&(inflight||model?.revision===revision))return inflight;
    if(!force&&model?.revision===revision){refreshButton.disabled=false;show();return;}
    const mine=++token;
    if(model?.revision!==revision)model=null;
    show('正在读取…');refreshButton.disabled=true;
    const work=(async()=>{
      try{
        const res=await fetchImpl(endpoint,{cache:'no-store'});
        if(!res.ok)throw Error('读取未完成');
        const data=await res.json();
        if(data.revision!==revision||!Array.isArray(data.shots)||!data.counts)throw Error('保存版本已变化');
        if(mine!==token||disposed)return;
        model=data;if(!model.shots.some(s=>matches(s,selected)))selected=null;show(model.conflict?'来源有变化，请核对':null);
      }catch{
        if(mine===token&&!disposed){model=null;show('进度暂不可核实');}
      }finally{
        if(mine===token){inflight=null;refreshButton.disabled=false;}
      }
    })();
    inflight=work;return work;
  }
  function clear(){token++;inflight=null;model=null;selected=null;last={revision:null,dirty:false};refreshButton.disabled=false;root.replaceChildren();root.hidden=true;if(compactButton)compactButton.hidden=true;}
  function dispose(){clear();disposed=true;}
  const onVisibility=()=>{if(document.visibilityState==='visible'&&!root.hidden&&!last.dirty)refresh(last,{force:true});};
  listen(document,'visibilitychange',onVisibility);
  return {refresh,clear,dispose(){document.removeEventListener('visibilitychange',onVisibility);dispose();}};
}

return {createStoryboardReadiness};

}
