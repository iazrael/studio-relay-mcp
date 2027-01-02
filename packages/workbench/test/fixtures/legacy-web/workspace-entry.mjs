import {modalCloseButton,workspaceId,workspaceUrl} from './browser.mjs';

function logout(){
  if(!document.querySelector('meta[name="workbench-auth"]'))return null;
  const form=document.createElement('form');form.method='post';form.action='/auth/logout';
  const b=document.createElement('button');b.type='submit';b.className='btn btn--ghost';b.textContent='退出登录';
  form.append(b);return form;
}

const page=document.querySelector('script[data-page]').dataset.page;
const pages={app:()=>import('./app.js'),tasks:()=>import('./tasks.js'),
  ai:()=>import('./ai.js'),storyboard:()=>import('./storyboard.js')};
const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text)n.textContent=text;if(cls)n.className=cls;return n;};
const button=(text,fn,cls)=>{const b=node('button',text,cls);b.type='button';b.onclick=fn;return b;};

async function registry(method='GET',body){
  const r=await fetch('/api/workspaces',method==='GET'?{cache:'no-store'}:
    {method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await r.json();
  if(!r.ok)throw Error(data.error||'工作区列表暂不可用。');
  return data;
}

function destination(id, preserveLink=false) {
  // Only an unscoped incoming bookmark may carry its requested path forward.
  // A switch never reuses a project, task, hash or media id from the old scope.
  const url=new URL(preserveLink?location.href:'/',location.origin);
  url.searchParams.set('workspace',id);
  if(!preserveLink)try{
    const recent=sessionStorage.getItem('workbench:last-project:'+id);
    if(recent)url.searchParams.set('project',recent);
  }catch{}
  return url.href;
}

const lastWorkspaceKey='workbench:last-workspace';
function rememberWorkspace(id){try{localStorage.setItem(lastWorkspaceKey,id);}catch{}}
function rememberedWorkspace(){try{return localStorage.getItem(lastWorkspaceKey);}catch{return null;}}

function picker(data,initial=false,container=null) {
  const dialog=container??node('dialog',null,'workspace-dialog');
  if(!container){
    const heading=node('h2','切换工作区');
    dialog.setAttribute('aria-labelledby','workspace-picker-title');heading.id='workspace-picker-title';
    const bar=node('header');bar.append(heading,modalCloseButton('关闭工作区选择',()=>dialog.close()));
    dialog.append(bar);
  }
  const list=node('div',null,'workspace-list');dialog.append(list);
  for(const row of data.workspaces){
    const selected=row.id===workspaceId&&row.available;
    const b=button('',()=>{rememberWorkspace(row.id);if(selected){dialog.close();return;}
      location.assign(destination(row.id,initial));},'workspace-choice');
    b.disabled=!row.available;
    b.append(node('span',row.name||row.id),node('small',!row.available?'离线':selected?'✓':'›'));
    if(selected)b.setAttribute('aria-current','true');
    list.append(b);
  }
  if(!data.workspaces.length)list.append(node('p','暂无工作区。已有工程请先按转换指南登记。'));
  if(data.canCreate && data.writable){
    const create=button('新建工作区',()=>{form.hidden=false;create.hidden=true;name.focus();},'btn btn--ghost');
    create.dataset.glyph='plus';
    const form=node('form',null,'workspace-form');form.hidden=true;
    const field=(caption,max)=>{const l=node('label',caption),i=node('input');
      i.required=true;i.maxLength=max;l.append(i);form.append(l);return i;};
    const name=field('工作区名称',80),id=field('目录标识',20);
    name.placeholder='例如：脑洞科普';id.placeholder='例如：science';
    id.autocapitalize='none';id.spellcheck=false;id.pattern='[a-z][a-z0-9_]{0,19}';id.title='小写字母开头，最多 20 位，可含数字和下划线';
    const options=node('details',null,'workspace-defaults');
    options.append(node('summary','新建视频的默认设置'));
    const select=(caption,items)=>{
      const label=node('label',caption),input=node('select');
      for(const [value,text] of items){const o=node('option',text);o.value=value;input.append(o);}
      label.append(input);options.append(label);return input;
    };
    const style=select('制作风格',[['science','科普'],['travel','旅行'],['tutorial','教程']]);
    const preset=select('导出规格',[['standard','1080p · 30 fps'],['enhanced','1080p · 60 fps']]);
    form.append(options);
    const error=node('p');error.setAttribute('role','alert');
    const submit=node('button','创建并打开','btn btn--primary');submit.type='submit';
    form.append(error,submit);
    form.onsubmit=async e=>{e.preventDefault();if(submit.disabled)return;submit.disabled=true;error.textContent='';
      try{const r=await registry('POST',{id:id.value.trim(),name:name.value.trim(),defaults:{style:style.value,exportPreset:preset.value}});
        rememberWorkspace(r.workspace.id);location.assign(destination(r.workspace.id));}
      catch(err){error.textContent=err.message;submit.disabled=false;}
    };
    dialog.append(create,form);
  }
  if(container)return;
  const exit=logout();if(exit)dialog.append(exit);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  document.body.append(dialog);dialog.showModal();
}

function gate(title,message,data=null) {
  const section=node('main',null,'workspace-gate');const card=node('section');
  const heading=node('h1',title),status=node('p',message);status.setAttribute('role','status');
  card.append(heading,status);
  if(data)picker(data,!workspaceId,card);
  card.append(button('重新读取',()=>location.reload(),'btn btn--ghost'));
  const exit=logout();if(exit)card.append(exit);
  section.append(card);document.body.append(section);
}

async function boot(){
  if(document.querySelector('meta[name="workspace-registry"]')){
    let data;
    try{data=await registry();}catch{gate('工作区暂不可用','无法读取本机工作区列表。');return;}
    const current=data.workspaces.find(w=>w.id===workspaceId);
    // First arrival always shows the available workspace list, even if there
    // is only one. A plain homepage can recall a choice made in this browser.
    // Unscoped deep links must not guess which workspace owns a project.
    if(!workspaceId&&page==='app'&&!location.search&&!location.hash){
      const remembered=data.workspaces.find(w=>w.id===rememberedWorkspace()&&w.available);
      if(remembered){location.replace(destination(remembered.id,true));return;}
    }
    if(!current?.available){
      gate(workspaceId?'工作区不可用':'选择工作区',workspaceId?'请连接原磁盘并确认工作区已登记。':
        data.workspaces.length?'选定主题后开始制作。':'可以新建工作区，或先将现有工程转换并登记。',data);return;
    }
    // Qualify initial markup as well as the links created by the page modules.
    for(const a of document.querySelectorAll('a[href]'))a.setAttribute('href',workspaceUrl(a.getAttribute('href')));
    if(page==='app'){
      const h=document.querySelector('.topbar__title');
      const trigger=button('',()=>picker(data),'workspace-switch');
      trigger.append(node('span',current.name),node('small','⌄'));trigger.title='切换工作区：'+current.name;
      trigger.setAttribute('aria-label',trigger.title);trigger.setAttribute('aria-haspopup','dialog');
      h.replaceChildren(trigger);
    }
  }
  // Initial markup has placeholder links and inactive controls. Enable it only
  // after the page module has bound the correct project and workspace context.
  try{await pages[page]();}
  catch{gate('工作台暂不可用','页面未加载完成，请重新读取。');return;}
  document.documentElement.dataset.workspaceReady='true';
}
void boot();
