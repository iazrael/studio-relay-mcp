import { ProviderError } from './errors.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const wait=7000;
const readyWait=30000;
const panelWait=15000;
const agent='button[aria-label="Flow Agent"]';
const legacyEditor='.ProseMirror[aria-label="What do you want to create?"]';
const slashGoalEditor='.ProseMirror[aria-label*="for direct prompting"]';
const directVideoEditor='.ProseMirror[aria-label="Describe the video"]';
const directImageEditor='.ProseMirror[aria-label="Describe the image"], .ProseMirror[aria-label^="Describe the "]';
const anyPromptEditor=[legacyEditor,directVideoEditor,directImageEditor,slashGoalEditor].join(', ');
const header='button[aria-label="Settings trigger"]';
const panel='.cdk-overlay-pane:has(button[role="radio"] .toggle-text:text-is("Video")), .cdk-overlay-pane:has(button[aria-label="Select model family"])';
const card='flow-grid-tile-container:has(flow-video-tile)';
const download='button[aria-label="Download media"]';
const timeline='flow-scene-timeline';
const clipBody='.clip-body';
const blocker='[role="dialog"], mat-dialog-container, mat-snack-bar-container';
const text=s=>String(s??'').trim().replace(/\r\n/g,'\n');
const compact=s=>text(s).replace(/\s+/g,' ');
const vis=(p,s)=>p.locator(s).filter({visible:true});
async function one(p,s,timeout=wait,label=s) {
  const loc=vis(p,s);
  try { await loc.first().waitFor({timeout}); }
  catch (error) { throw new Error(`Flow 等待控件超时：${label}。`,{cause:error}); }
  if (await loc.count()!==1) throw new Error('Flow 控件不唯一：'+label+'。');
  return loc;
}
async function moveMouseTo(el,timeout=wait,pageOverride=null,direct=false) {
  const page=pageOverride ?? (typeof el?.page==='function'?el.page():null);
  if(!page || typeof page.mouse?.move!=='function' || typeof el.boundingBox!=='function') return null;
  if(typeof el.scrollIntoViewIfNeeded==='function') await el.scrollIntoViewIfNeeded({timeout});
  const box=await el.boundingBox({timeout});
  if(!box || box.width<=0 || box.height<=0) return null;
  const x=box.x+box.width*(0.35+Math.random()*0.3);
  const y=box.y+box.height*(0.35+Math.random()*0.3);
  if(!direct) {
    const midX=Math.max(20,x-90+Math.random()*50);
    const midY=Math.max(20,y-60+Math.random()*40);
    await page.mouse.move(midX,midY,{steps:6});
    await sleep(40+Math.floor(Math.random()*50));
  }
  await page.mouse.move(x,y,{steps:direct?8:12});
  await sleep(80+Math.floor(Math.random()*80));
  return {page,x,y};
}
async function click(el,label='控件',timeout=wait,opts={}) {
  const {page:pageOverride,direct=false,...clickOpts}=opts;
  try {
    const hit=await moveMouseTo(el,timeout,pageOverride,direct);
    if(hit && typeof hit.page.mouse?.down==='function') {
      const box=await el.boundingBox({timeout});
      if(box && hit.x>=box.x && hit.x<=box.x+box.width && hit.y>=box.y && hit.y<=box.y+box.height) {
        await hit.page.mouse.down({button:clickOpts.button??'left'});
        await sleep(45+Math.floor(Math.random()*40));
        await hit.page.mouse.up({button:clickOpts.button??'left'});
        return;
      }
    }
    return await el.click({timeout,...clickOpts});
  } catch (error) { throw new Error(`Flow 点击失败：${label}。`,{cause:error}); }
}
async function dblclick(el,label='素材卡片',timeout=wait) {
  try {
    const hit=await moveMouseTo(el,timeout);
    if(hit && typeof hit.page.mouse?.dblclick==='function') {
      await hit.page.mouse.dblclick(hit.x,hit.y);
      return;
    }
    return await el.dblclick({timeout});
  } catch (error) { throw new Error(`Flow 双击失败：${label}。`,{cause:error}); }
}
const bodyText=(el)=>el.innerText({timeout:wait});
async function until(callback,{timeoutMs=wait,signal,error}={}) {
  const deadline=Date.now()+timeoutMs;
  do {
    signal?.throwIfAborted();
    const value=await callback();
    if(value) return value;
    await sleep(120,undefined,{signal});
  } while (Date.now()<deadline);
  throw new Error(error);
}
const item=(page,name)=>page.getByRole('menuitem',{name});
const button=(page,name)=>page.getByRole('button',{name,exact:true});
function projectPath(r) { return new URL(r.url).pathname.replace(/\/$/,''); }
export function nativeSubUrl(r,kind,id) {
  const url=new URL(r.url);
  url.pathname=projectPath(r)+'/'+kind+'/'+id;
  url.hash='';
  return url.href;
}
export function nativeRoute(page,r,kind) {
  const url=URL.parse(page.url());
  if (url?.hostname==='accounts.google.com') throw new Error('请在专用 Chrome 手动登录 Flow。');
  if (!url || url.origin!==new URL(r.url).origin || url.username || url.password) throw new Error('Flow 页面离开指定项目。');
  const path=projectPath(r), parts=url.pathname.replace(/\/$/,'').slice(path.length).split('/');
  if(!url.pathname.startsWith(path+'/') || parts.length!==3 || parts[1]!==kind || !/^[a-z0-9_-]+$/i.test(parts[2]))
    throw new Error('Flow 未打开指定项目内的'+(kind==='scene'?'场景':'视频')+'。');
  return parts[2];
}
async function assertProject(page,r) {
  const u=URL.parse(page.url());
  if (u?.origin!==new URL(r.url).origin || u.pathname.replace(/\/$/,'')!==projectPath(r)) throw new Error('Flow 页面离开指定项目。');
  await checkBlocker(page);
}
const platformNotices=[
  [/unusual activity|异常活动/i,'UNUSUAL_ACTIVITY','Flow 检测到异常活动，请人工核对原任务与额度。'],
  [/too many requests|rate limit|quota exceeded|速率限制|配额不足/i,'QUOTA_OR_RATE_LIMIT','Flow 显示配额或速率限制。'],
  [/Not enough credits|额度不足/i,'CREDITS_INSUFFICIENT','Flow 显示额度提示，请在网页核对。'],
];
const contentRejections=[
  /third-party content providers|violat(?:e|es|ed|ing|ion)\s+[\w\s-]*polic|can'?t generate the video|couldn'?t generate|unable to generate|you will be refunded/i,
];
const sha256Frame=/^([a-f0-9]{64})\.(?:jpe?g|png|webp)$/;
function matchesSha256Frame(file) {
  const m=sha256Frame.exec(file?.name ?? '');
  return Boolean(m && Buffer.isBuffer(file?.buffer) && createHash('sha256').update(file.buffer).digest('hex')===m[1]);
}
async function checkBlocker(page) {
  // 历史失败卡不应阻断已确认素材的补下载。生成时单独检查本轮新卡。
  const notices=vis(page,blocker+', [role="alert"]:not(flow-video-tile *), [role="status"]:not(flow-video-tile *)');
  for(const [hasText,code,message] of platformNotices) {
    if(await notices.filter({hasText}).count()) throw new ProviderError(code,message);
  }
  if(await vis(page,blocker).filter({hasText:/Rights to use|Permission denied|Sign in|Verify|Generation failed/i}).count())
    throw new Error('Flow 显示验证、使用权确认、权限或生成错误，请在网页核对。');
}
async function dismissFlowWalkthrough(page) {
  const skip=vis(page,'flow-agent-centric-walkthrough button, button').filter({hasText:/^Skip$/});
  if(await skip.count()===1) {
    await skip.first().evaluate(b=>b.click()).catch(()=>{});
    await sleep(300);
  }
}

async function ordinaryEditor(page,r,command=null) {
  await assertProject(page,r);
  await vis(page,`${agent}, ${anyPromptEditor}`).first().waitFor({timeout:readyWait}).catch(()=>{});
  await dismissFlowWalkthrough(page);
  if(await vis(page,agent).count()) {
    const toggle=await one(page,agent,readyWait,'Flow Agent 按钮');
    if (await toggle.getAttribute('aria-pressed')==='true') await click(toggle,'Flow Agent 开关');
    const prompt=await one(page,legacyEditor,readyWait,'提示词输入框');
    if (await toggle.getAttribute('aria-pressed')!=='false') throw new Error('Flow Agent 未关闭。');
    return prompt;
  }
  const targetCmd=command ?? '/video';
  const expectedDirect=targetCmd==='/image'?'.ProseMirror[aria-label^="Describe the "]':directVideoEditor;
  const needSwitch=async()=>{
    if(!await vis(page,expectedDirect).count()) return true;
    if(targetCmd==='/animate') return await vis(page,'button[aria-label="Swap first and last frames"]').count()===0;
    if(targetCmd==='/video') return await vis(page,'button[aria-label="Swap first and last frames"]').count()>0;
    return false;
  };
  if(await needSwitch()) {
    const rmCmd=vis(page,'button[aria-label="Remove command"]');
    if(await rmCmd.count()===1) {
      if(text(await bodyText(vis(page,anyPromptEditor).first()))) throw new Error('Flow 已有草稿，未覆盖。');
      if(await vis(page,'button[aria-label="Image ingredient"] img, button[aria-label="Ingredient"] img').count())
        throw new Error('Flow 编辑器已有草稿或参考素材。');
      await click(rmCmd.first(),'移除当前斜杠命令');
      await until(async()=>await vis(page,slashGoalEditor).count()===1,{error:'Flow 未返回命令选择框。'});
    }
    const goal=await one(page,slashGoalEditor,readyWait,'提示词输入框');
    if(text(await bodyText(goal))) throw new Error('Flow 已有草稿，未覆盖。');
    await click(goal,'提示词输入框');
    await page.keyboard.type('/');
    const opt=vis(page,'[role="option"]').filter({hasText:new RegExp('\\'+targetCmd+'\\b','i')});
    try { await opt.first().waitFor({timeout:wait}); }
    catch (error) { throw new Error(`Flow 等待直接生成命令 ${targetCmd} 超时。`,{cause:error}); }
    await click(opt.first(),`直接生成命令 ${targetCmd}`);
  }
  const prompt=await one(page,expectedDirect,readyWait,'提示词输入框');
  await one(page,header,wait,'生成设置按钮');
  return prompt;
}
function checked(scope,value) {
  return vis(scope,'button[role="radio"][aria-checked="true"] .toggle-text').filter({hasText:new RegExp('^'+value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$','i')});
}
async function choose(scope,value) {
  if (await checked(scope,value).count()===1) return;
  const choice=vis(scope,'button[role="radio"] .toggle-text').filter({hasText:new RegExp('^'+value+'$','i')});
  if (await choice.count()!==1 || !await choice.locator('xpath=ancestor::button[1]').isEnabled()) throw new Error('Flow 未提供选项：'+value+'。');
  await click(choice);
  await until(()=>checked(scope,value).count().then(n=>n===1),{error:'Flow 未确认选项：'+value+'。'});
}
const modelText=async scope=>compact(await bodyText(await one(scope,'.model-select-trigger-content'))).replace(/\s+arrow_drop_down$/,'');
async function currentSummary(settings) {
  const summary=compact(await bodyText(settings));
  const legacy=summary.match(/^Video · (\d+p) · (\d+)s crop_(9_16|16_9) x(\d)$/);
  if(legacy) return {resolution:legacy[1],seconds:Number(legacy[2]),aspect:legacy[3].replace('_',':'),outputs:Number(legacy[4])};
  const direct=summary.match(/^(?:.+?\s+)?(?:(\d+p)\s+)?crop_(9_16|16_9)\s+(\d+)s\s+x(\d)$/);
  if(direct) return {resolution:direct[1]??null,seconds:Number(direct[3]),aspect:direct[2].replace('_',':'),outputs:Number(direct[4])};
  return null;
}
async function generationSettings(page,args,apply) {
  const settings=await one(page,header);
  const scope=page.locator(panel);
  await click(settings);
  await scope.waitFor({timeout:wait});
  try{
    const hasVideoRadio=await vis(scope,'button[role="radio"] .toggle-text').filter({hasText:/^Video$/i}).count()>0;
    const submode=(args.start_frame || args.end_frame)?'Frames':'Ingredients';
    const hasSubmodeRadio=hasVideoRadio && await vis(scope,'button[role="radio"] .toggle-text').filter({hasText:new RegExp('^'+submode+'$','i')}).count()>0;
    const required=[
      ...(hasVideoRadio?['Video']:[]),
      ...(hasSubmodeRadio?[submode]:[]),
      args.aspect_ratio,
      'x1',
    ];
    if (apply) {
      if(hasVideoRadio) await choose(scope,'Video');
      const current=await modelText(scope);
      if(current!==args.model){
        await click(await one(scope,'button[aria-label="Select model family"]'));
        const choice=item(page,args.model);
        await choice.first().waitFor({timeout:wait});
        if (await choice.count()!==1) throw new Error('Flow 未提供模型：'+args.model+'。');
        await click(choice);
        await until(async()=>await modelText(scope)===args.model,{error:'Flow 未确认请求的模型。'});
      }
      for(const value of required.filter(v=>v!=='Video')) await choose(scope,value);
      if(args.resolution && await checked(scope,args.resolution).count()!==1) {
        const resolution=vis(scope,'button[role="radio"] .toggle-text').filter({hasText:new RegExp('^'+args.resolution+'$','i')});
        // Fixed-format models expose the resolution only in the summary (or omit it when model-fixed at 720p).
        if(await resolution.count()) await choose(scope,args.resolution);
      }
      const durRadioLabel=`${args.duration_seconds}s`;
      const durRadio=vis(scope,'button[role="radio"] .toggle-text').filter({hasText:new RegExp('^'+durRadioLabel+'$','i')});
      if(await durRadio.count()===1) {
        await choose(scope,durRadioLabel);
      } else {
        const slider=vis(scope,'input[type="range"][aria-label="Length"]');
        const summary=await currentSummary(settings);
        if(summary && summary.seconds!==args.duration_seconds && await slider.count()===1) {
          let observed=summary.seconds;
          for(let i=0;i<15 && observed!==args.duration_seconds;i++){
            const direction=Math.sign(args.duration_seconds-observed);
            await slider.press(direction>0?'ArrowRight':'ArrowLeft',{timeout:wait});
            const reading=await currentSummary(settings);
            if(!reading || Math.sign(reading.seconds-observed)!==direction) throw new Error('Flow 时长控件不能到达请求的秒数。');
            observed=reading.seconds;
          }
        }
      }
    }
    for(const value of required) if(await checked(scope,value).count()!==1) throw new Error('Flow 未确认选项：'+value+'。');
    const durCheck=vis(scope,'button[role="radio"] .toggle-text').filter({hasText:new RegExp('^'+args.duration_seconds+'s$','i')});
    if(await durCheck.count()===1 && await checked(scope,`${args.duration_seconds}s`).count()!==1)
      throw new Error('Flow 未确认选项：'+args.duration_seconds+'s。');
    if(await modelText(scope)!==args.model) throw new Error('Flow 未确认请求的模型。');
    const summary=await currentSummary(settings);
    const hasResRadios=await vis(scope,'button[role="radio"] .toggle-text').filter({hasText:/^\d+p$/i}).count()>0;
    const effectiveRes=summary?.resolution ?? (!hasResRadios && args.resolution==='720p' ? '720p' : null);
    if(!summary || summary.seconds!==args.duration_seconds || summary.aspect!==args.aspect_ratio || summary.outputs!==1 ||
      (args.resolution && effectiveRes!==args.resolution)) throw new Error('Flow 未确认画幅、生成秒数、分辨率或输出数量。');
    return {...summary,resolution:effectiveRes ?? summary.resolution};
  }finally{
    if(await scope.isVisible()){
      await page.keyboard.press('Escape');
      await scope.waitFor({state:'hidden',timeout:wait});
    }
  }
}

async function attachFrame(page,file,signal,slot='Start',expectedBefore=0) {
  const chip='button[aria-label="Image ingredient"] img';
  const label=slot==='End'?'尾帧':'首帧';
  if(await vis(page,chip).count()!==expectedBefore)
    throw new Error(expectedBefore===0?`Flow 编辑器已有${label}。`:`Flow 编辑器已有非预期${label}。`);
  await click(button(page,slot),`${slot} ${label}按钮`,panelWait);
  const picker=page.locator('.cdk-overlay-pane').filter({hasText:'Select a frame image'});
  try { await picker.waitFor({timeout:panelWait}); }
  catch (error) { throw new Error(`Flow 等待${label}选择弹窗超时。`,{cause:error}); }
  // Uploads includes the media type in the accessible name, Images does not.
  const option=picker.getByRole('option',{name:file.name,exact:true})
    .or(picker.getByRole('option',{name:file.name+' Image',exact:true}));
  const uploading=picker.getByRole('option',{name:'Uploading '+file.name,exact:true})
    .or(picker.getByRole('option',{name:'Uploading '+file.name+' Image',exact:true}));
  // Flow virtualizes the asset list. A missing row may just be off screen.
  const search=picker.getByPlaceholder('Search assets',{exact:true});
  const searchable=await search.isVisible();
  if(searchable && !await uploading.count()) {
    await search.fill(file.name,{timeout:wait});
    const empty=picker.getByText('No assets found.',{exact:true});
    await until(async()=>{
      await checkBlocker(page);
      if(await uploading.count() || await option.count()) return true;
      if(!await empty.isVisible()) return false;
      // Allow the debounced search to replace a previous empty state.
      await sleep(600,undefined,{signal});
      return await empty.isVisible();
    },{timeoutMs:panelWait,signal,error:`Flow 未确认${label}搜索结果，未上传。`});
  }
  if(await uploading.count()) throw new Error(`Flow 同名${label}正在上传，请等待上传完成，未重复上传。`);
  const existing=await option.count();
  if(existing>1) throw new Error(`Flow 项目已有多个同名${label}，无法唯一定位。`);
  if(existing===1 && !matchesSha256Frame(file)) throw new Error(`Flow 项目已有同名${label}，请使用唯一的文件名。`);
  if(existing===0) {
    if(searchable) {
      if(!await picker.getByText('No assets found.',{exact:true}).isVisible())
        throw new Error(`Flow ${label}搜索结果已变化，未上传。`);
      await search.fill('',{timeout:wait});
    }
    const uploadBtn=picker.getByRole('button',{name:/Upload media/i});
    const [chooser]=await Promise.all([page.waitForEvent('filechooser',{timeout:panelWait}),click(uploadBtn,`上传${label}按钮`,panelWait)]);
    await chooser.setFiles(file,{timeout:panelWait});
    const appearBy=Date.now()+60000;
    await until(async()=>{
      await checkBlocker(page);
      if(!await picker.isVisible() && await vis(page,chip).count()===expectedBefore+1) return true;
      const pending=await uploading.count();
      const count=await option.count();
      if(pending>1 || count>1) throw new Error('Flow 本轮上传出现多个同名选项。');
      if(pending) return false;
      if(!count && Date.now()>=appearBy) throw new Error(`Flow 未显示本轮上传的${label}。`);
      return count===1;
    },{timeoutMs:240000,signal,error:`Flow ${label}上传超过 4 分钟仍未完成，请在网页核对上传状态，未提交生成。`});
  }
  if(await picker.isVisible()) {
    const alreadySel=(await option.count()===1) && await option.evaluate(el=>el.getAttribute('aria-selected')==='true').catch(()=>false);
    const addBtn=picker.getByRole('button',{name:'Add to prompt',exact:true});
    if(!alreadySel || !await addBtn.isVisible()) {
      await click(option,`上传的${label}选项`,panelWait);
    }
    await until(async()=>!await picker.isVisible() ||
      (await option.count()===1 && await option.getAttribute('aria-selected',{timeout:wait}).catch(()=>null)==='true'),
      {error:`Flow 未选中上传的${label}。`});
    if(await picker.isVisible() && await addBtn.isVisible()) {
      await click(addBtn,'添加到提示词按钮',panelWait);
    }
    try { await picker.waitFor({state:'hidden',timeout:panelWait}); }
    catch (error) { throw new Error(`Flow ${label}选择弹窗未关闭。`,{cause:error}); }
  }
  const expectedAfter=expectedBefore+1;
  await until(async()=>{
    await checkBlocker(page);
    const images=vis(page,chip);
    return await images.evaluateAll((els,n)=>els.length===n && els.every(img=>img.complete && img.naturalWidth>0),expectedAfter);
  },{error:`Flow 未确认${label}已添加。`});
}

async function gallery(page,{viewportOnly=false}={}) {
  const rows=await vis(page,card).evaluateAll(tiles=>tiles.map(el=>{
    const rect=el.getBoundingClientRect();
    const imgSrc=el.querySelector('flow-video-tile img')?.getAttribute('src') ?? '';
    const videoSrc=(el.querySelector('flow-video-tile video')?.getAttribute('src') ?? '').replace(/=[^/?#]+$/,'');
    return {
      image:imgSrc || videoSrc,
      body:el.querySelector('flow-video-tile')?.innerText ?? '',
      inViewport:rect.height>0 && rect.bottom>0 && rect.top<window.innerHeight,
    };
  }));
  // 忽略视口外尚未触发懒加载的历史已完成视频卡（含 play_circle 且无进度百分比）；
  // viewportOnly 时同时忽略视口外虚拟滚动缓冲行的已完成历史卡，避免增减缓冲行误判为结果列表变化。
  return rows.filter(row=>{
    if(!row.image && row.body.includes('play_circle') && !/(?:^|\n)\s*\d{1,3}%\s*(?:\n|$)/.test(row.body)) return false;
    if(viewportOnly && !row.inViewport && !pendingCard(row)) return false;
    return true;
  });
}
function videoCard(page,image) {
  return page.locator(card+':has(flow-video-tile img[src='+JSON.stringify(image)+']), '+card+':has(flow-video-tile video[src^='+JSON.stringify(image)+'])');
}
function priorMedia(cards) {
  const ids=new Set(cards.map(item=>item.image));
  if(ids.size!==cards.length || ids.has('')) throw new Error('Flow 已有尚未完成的视频或无法区分的结果。');
  return ids;
}
async function stableGallery(page,r,signal,original) {
  let previous;
  return until(async()=>{
    await assertProject(page,r);
    const rows=await gallery(page,{viewportOnly:true});
    const ids=new Set(rows.map(row=>row.image));
    if(rows.some(pendingCard) || ids.size!==rows.length ||
      (original && (ids.size!==original.size || [...ids].some(id=>!original.has(id))))) {
      previous=undefined;
      return;
    }
    if(previous && ids.size===previous.size && [...ids].every(id=>previous.has(id))) return ids;
    previous=ids;
  },{signal,timeoutMs:10000,error:original?'Flow 结果列表已变化，未提交。':'Flow 已有尚未完成的视频或无法区分的结果。'});
}
async function assertReceipt(page,prompt) {
  const candidates=vis(page,'.prompt-text').filter({hasText:prompt});
  const matched=[];
  for(const el of await candidates.all()) if(compact(await bodyText(el))===compact(prompt)) matched.push(el);
  if(matched.length!==1) throw new Error('Flow 详情中的提示词与本轮请求无法唯一匹配。');
}
async function openAsset(page,r,tile) {
  await tile.first().evaluate(el=>el.scrollIntoView({block:'center'})).catch(()=>{});
  await dblclick(tile,'素材卡片');
  await page.waitForURL(url=>url.origin===new URL(r.url).origin && url.pathname.startsWith(projectPath(r)+'/edit/'),{timeout:wait});
  const id=nativeRoute(page,r,'edit');
  await one(page,download,readyWait);
  await checkBlocker(page);
  return id;
}

const fingerprint=value=>createHash('sha256').update(value).digest('hex');
const pendingCard=row=>!row.image || /(?:^|\n)\s*\d{1,3}%\s*(?:\n|$)/.test(row.body);
const trackedPrompt=(args,proof)=>proof.tag ? args.prompt.trim()+' [reference '+proof.tag+', do not display]' : args.prompt;

export async function inspectNative(page,r,tool,input) {
  await checkNative(page,r,'flow_video');
  if(tool==='flow_preflight') {
    await assertProject(page,r);
    await vis(page,`${agent}, ${anyPromptEditor}`).first().waitFor({timeout:readyWait});
    await dismissFlowWalkthrough(page);
    if(await vis(page,agent).count()) {
      return {
        settings:await currentSummary(await one(page,header)),
        draft:Boolean(text(await bodyText(await one(page,legacyEditor)))),
        agent_enabled:await (await one(page,agent)).getAttribute('aria-pressed')==='true',
      };
    }
    const ed=await one(page,anyPromptEditor,readyWait,'提示词输入框');
    const inSlashAgent=await vis(page,slashGoalEditor).count()===1;
    const settingsVis=await vis(page,header).count()===1;
    return {
      settings:settingsVis ? await currentSummary(vis(page,header).first()) : null,
      draft:Boolean(text(await bodyText(ed))),
      agent_enabled:inSlashAgent,
    };
  }
  const rows=await gallery(page);
  if(tool==='flow_list_assets') return {assets:rows.map(row=>({
    thumbnail_key:row.image?fingerprint(row.image):null,pending:pendingCard(row),
  }))};
  const matches=rows.filter(row=>row.image && fingerprint(row.image)===input.thumbnail_key);
  if(matches.length!==1 || pendingCard(matches[0])) throw new Error('Flow 可见素材无法唯一定位，请重新列出。');
  const clip_id=await openAsset(page,r,videoCard(page,matches[0].image));
  return {clip_id,prompt:await bodyText(await one(page,'.prompt-text'))};
}

async function findTracked(page,r,rows,expected) {
  if(!rows.length || rows.some(pendingCard)) throw new Error('Flow 尚未出现可核对的结果。');
  let match;
  for(const [index,row] of rows.entries()) {
    if(index) {
      await page.goto(r.url,{waitUntil:'domcontentloaded',timeout:20000});
      await vis(page,card).first().waitFor({timeout:readyWait});
      await assertProject(page,r);
    }
    const id=await openAsset(page,r,videoCard(page,row.image));
    if(compact(await bodyText(await one(page,'.prompt-text')))!==compact(expected)) continue;
    if(match) throw new Error('Flow 有多个匹配本轮标记的结果。');
    match=id;
  }
  if(!match) throw new Error('Flow 未找到本轮标记。');
  if(nativeRoute(page,r,'edit')!==match) {
    await page.goto(nativeSubUrl(r,'edit',match),{waitUntil:'domcontentloaded',timeout:20000});
    await one(page,download,readyWait);
    if(nativeRoute(page,r,'edit')!==match) throw new Error('Flow 候选视频已改变。');
  }
}

async function downloadNative(page,r,args,proof,confirmResult,stage,saveVideo) {
  const clip_id=nativeRoute(page,r,'edit');
  if(proof.clip_id && proof.clip_id!==clip_id) throw new Error('Flow 视频 ID 与原任务不符。');
  await checkBlocker(page);
  await assertReceipt(page,trackedPrompt(args,proof));
  confirmResult?.({...proof,clip_id});
  stage('download');
  await click(await one(page,download));
  const action=await one(page,'[role="menuitem"]:has-text("Original size")');
  if(!compact(await bodyText(action)).match(/\b\d{3,4}p\b/g)?.includes(proof.resolution)) throw new Error('Flow 原始下载分辨率与生成设置不一致。');
  if(nativeRoute(page,r,'edit')!==clip_id) throw new Error('Flow 下载页面已变更。');
  return {clip_id,model:args.model,...await saveVideo(action)};
}

export async function runNativeVideo({page,r,args,plan,signal,markSubmitted,afterSubmit,protect,stage,saveVideo,frame,endFrame,confirmResult,recovery}) {
  if(recovery) {
    await assertProject(page,r);
    if(recovery.clip_id) {
      await page.goto(nativeSubUrl(r,'edit',recovery.clip_id),{waitUntil:'domcontentloaded',timeout:20000});
      await one(page,download,readyWait);
    } else {
      if(!recovery.tag) throw new Error('原任务缺少唯一核对标记。');
      await vis(page,card).first().waitFor({timeout:readyWait});
      await assertProject(page,r);
      const rows=(await gallery(page,{viewportOnly:true})).filter(row=>!row.image || !recovery.before.includes(fingerprint(row.image)));
      await findTracked(page,r,rows,trackedPrompt(args,recovery));
    }
    return downloadNative(page,r,args,recovery,confirmResult,stage,saveVideo);
  }
  const tag=args.track_result?randomUUID():undefined;
  const sent=trackedPrompt(args,{tag});
  stage('prepare');
  const videoCmd=(frame || endFrame)?'/animate':'/video';
  const prompt=await ordinaryEditor(page,r,videoCmd);
  if(text(await bodyText(prompt))) throw new Error('Flow 已有草稿，未覆盖。');
  await generationSettings(page,args,true);
  let attachedFrames=0;
  if(frame) { await attachFrame(page,frame,signal,'Start',attachedFrames); attachedFrames++; }
  if(endFrame) { await attachFrame(page,endFrame,signal,'End',attachedFrames); attachedFrames++; }
  const originalCards=await stableGallery(page,r,signal);
  if(text(await bodyText(prompt))) throw new Error('Flow 已有其他草稿，未覆盖。');
  signal?.throwIfAborted();
  await click(prompt,'视频提示词输入框');
  await page.keyboard.insertText(sent);
  await stableGallery(page,r,signal,originalCards);
  const summary=await generationSettings(page,args,false);
  await assertProject(page,r);
  const current=priorMedia(await gallery(page,{viewportOnly:true}));
  if(current.size!==originalCards.size || [...current].some(id=>!originalCards.has(id))) throw new Error('Flow 结果列表已变化，未提交。');
  // ProseMirror renders each line as a paragraph and line-end spaces as nbsp.
  // Prompt text is compared by wording: whitespace differences carry no meaning.
  if(compact(await bodyText(prompt))!==compact(sent)) throw new Error('Flow 提示词未通过读回检查。');
  if(await vis(page,'button[aria-label="Image ingredient"] img').count()!==attachedFrames)
    throw new Error(endFrame?'Flow 首尾帧未通过读回检查。':'Flow 首帧未通过读回检查。');
  const generate=await one(page,'button[aria-label="Start generation"]');
  if(!await generate.isEnabled()) throw new Error('Flow 生成按钮不可用。');
  signal?.throwIfAborted();
  await checkBlocker(page);
  const proof={resolution:summary.resolution,...(tag?{tag,before:[...originalCards].map(fingerprint)}:{})};
  markSubmitted(tag?proof:undefined); protect(); stage('generate');
  try { await click(generate,'开始生成视频按钮'); }
  finally { afterSubmit?.(); }
  const result=await until(async()=>{
    await assertProject(page,r);
    const cards=await gallery(page);
    const retained=cards.filter(row=>originalCards.has(row.image));
    if(!tag && new Set(retained.map(row=>row.image)).size!==originalCards.size) throw new Error('Flow 结果列表中已有视频发生变化。');
    const next=cards.filter(row=>!originalCards.has(row.image) && (row.inViewport || pendingCard(row)));
    for(const [pattern,code,message] of platformNotices) {
      if(next.some(row=>pattern.test(row.body))) throw new ProviderError(code,message);
    }
    const rejected=next.find(row=>contentRejections.some(re=>re.test(row.body)));
    if(rejected) {
      throw new Error('Flow 拒绝生成该视频（策略或生成拦截）：'+compact(rejected.body).slice(0,220));
    }
    if(tag) return next.length && !next.some(pendingCard) ? next : null;
    if(next.length>1) throw new Error('Flow 出现多个新结果。');
    if(!next.length || !next[0].image || /(?:^|\n)\s*\d{1,3}%\s*(?:\n|$)/.test(next[0].body)) return null;
    return next[0];
  },{timeoutMs:plan.timeoutMs,signal,error:'Flow 未确认本轮生成结果，请核对原任务。'});
  if(tag) await findTracked(page,r,result,sent);
  else await openAsset(page,r,videoCard(page,result.image));
  return downloadNative(page,r,args,proof,confirmResult,stage,saveVideo);
}

async function imageSettings(page,args,plan,apply) {
  const scope=page.locator(panel);
  await click(await one(page,header));
  await scope.waitFor({timeout:wait});
  const model=async()=>(await modelText(scope)).replace(/^🍌\s*/,'');
  const ratio='button[aria-label="Aspect ratio: '+args.aspect_ratio+'"]';
  try {
    if(apply) {
      await choose(scope,'Image');
      if(await model()!==plan.modelId) {
        await click(await one(scope,'button[aria-label="Select model family"]'));
        await click(item(page,/Nano Banana 3(?:$|\s)/));
        await until(async()=>await model()===plan.modelId,{error:'Flow 未选中 Nano Banana 3。'});
      }
      if(!await vis(scope,ratio).count()) {
        await click(await one(scope,'button[aria-label^="Aspect ratio:"]'));
        await click(page.getByRole('menuitemradio',{name:new RegExp('^'+args.aspect_ratio+'(?:\\s|$)')}));
      }
      await choose(scope,'x1');
    }
    if(await checked(scope,'Image').count()!==1 || await checked(scope,'x1').count()!==1 ||
       await vis(scope,ratio).count()!==1 || await model()!==plan.modelId)
      throw new Error('Flow 未确认生图模型、画幅或数量。');
  } finally {
    if(await scope.isVisible()) await click(await one(page,header));
    await scope.waitFor({state:'hidden',timeout:wait});
  }
}

const imageTile=(page,id)=>vis(page,'flow-image-tile')
  .filter({has:page.locator('img[data-media-id='+JSON.stringify(id)+']')});

// An image is addressed by a stable project media ID, never a gallery position,
// expiring thumbnail URL or prompt alone. Reuse prompt is only for initial attribution.
function imageReceipt({r,args,plan},image_id) {
  if(typeof image_id!=='string' || !image_id.trim() || /[\x00-\x1f]/.test(image_id))
    throw new Error('Flow 缺少已确认的图片 ID。');
  const character=args.character ?? plan.character;
  const receipt=fingerprint(JSON.stringify(['flow_image',r.url,args.request_id,args.prompt,plan.modelId,
    args.aspect_ratio,character,args.previous_request_id,plan.previousImage,image_id]));
  return {kind:'flow_image',image_id,receipt};
}
async function verifyImageTile({page,r,signal},tile,image_id) {
  await assertProject(page,r);
  const image=tile.locator('img[data-media-id]');
  if(await tile.count()!==1 || await image.count()!==1 || await image.getAttribute('data-media-id',{timeout:wait})!==image_id)
    throw new Error('Flow 无法唯一确认原图片，请在原项目检查该素材。');
  signal?.throwIfAborted();
}
async function downloadImage(context,image_id) {
  const {page,r,args,plan,stage,saveImage,recovery}=context;
  const character=args.character ?? plan.character;
  if(recovery) {
    const {receipt}=imageReceipt(context,image_id);
    if(recovery.kind!=='flow_image' || recovery.receipt!==receipt)
      throw new Error('Flow 图片任务或原素材证据不匹配。');
  }
  const tile=imageTile(page,image_id);
  await assertProject(page,r);
  await tile.first().waitFor({timeout:wait});
  await verifyImageTile(context,tile,image_id);
  stage('download');
  const action=item(page,/Download/).filter({visible:true});
  if(await action.count()) throw new Error('Flow 已有下载菜单，请先关闭后再补取。');
  await tile.hover({timeout:wait});
  await click(button(tile,'More options'),'图片更多操作按钮',wait,{direct:true});
  await action.first().waitFor({timeout:wait});
  if(await action.count()!==1) throw new Error('Flow 图片下载操作不唯一。');
  let target=action;
  const hasSubmenu=await action.evaluate(el=>el.getAttribute('aria-haspopup')==='menu' ||
    el.classList.contains('mat-mdc-menu-item-submenu-trigger'));
  if(hasSubmenu) {
    await click(action,'图片下载子菜单');
    target=item(page,/Original size/i).filter({visible:true});
    await target.first().waitFor({timeout:wait});
    if(await target.count()!==1) throw new Error('Flow 图片原图下载操作不唯一。');
  }
  await verifyImageTile(context,tile,image_id);
  return {image_id,model:plan.modelId,...(character?{character}:{}),...await saveImage(target)};
}

export async function runNativeImage(context) {
  const {page,r,args,plan,markSubmitted,protect,stage,signal,recovery}=context;
  if(recovery) return downloadImage(context,recovery.image_id);
  stage('prepare');
  const prompt=await ordinaryEditor(page,r,'/image');
  const chips=vis(page,'button[aria-label="Ingredient"] img, button[aria-label="Image ingredient"] img');
  if(text(await bodyText(prompt)) || await chips.count()) throw new Error('Flow 编辑器已有草稿或参考素材。');
  await imageSettings(page,args,plan,true);
  const tiles=vis(page,'flow-image-tile');
  const ids=()=>tiles.evaluateAll(els=>els.map(el=>el.querySelector('img')?.getAttribute('data-media-id')));
  const tileFor=id=>imageTile(page,id);
  const references=[];
  const character=args.character ?? plan.character;
  if(character) {
    await click(button(page,'Add ingredients to the prompt box'));
    const picker=page.locator('.cdk-overlay-pane').filter({has:page.getByPlaceholder('Search assets')});
    await click(picker.getByText('Characters',{exact:true}));
    await picker.getByPlaceholder('Search assets').fill(character,{timeout:wait});
    const title=new RegExp('^@?'+character.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$');
    const option=picker.getByRole('option').filter({has:page.locator('.asset-title',{hasText:title})});
    await until(async()=>await option.count()>0,{error:'Flow 未找到角色。'});
    if(await option.count()!==1) throw new Error('Flow 未找到唯一同名角色。');
    const type=option.locator('.type-subtitle');
    const selected=picker.locator('[role="tab"][aria-selected="true"]').filter({has:page.getByText('Characters',{exact:true})});
    const typeCount=await type.count();
    if(typeCount ? typeCount!==1 || !/^Character$/i.test(text(await bodyText(type))) : await selected.count()!==1)
      throw new Error('Flow 未确认角色分类。');
    const portrait=await until(()=>option.locator('img').evaluateAll(images=>{
      const [img]=images;
      return images.length===1 && img.complete && img.naturalWidth>0 && img.naturalHeight>0 && img.getAttribute('src');
    }),{error:'Flow 角色头像尚未加载。'});
    if(await option.count()!==1) throw new Error('Flow 未找到唯一同名角色。');
    references.push(portrait);
    await click(option);
    const addBtn=button(picker,'Add to prompt');
    // Some pickers immediately attach a character. Older ones require confirmation.
    await until(async()=>!await picker.isVisible() ||
      await option.count()===1 && await option.getAttribute('aria-selected',{timeout:wait})==='true',
      {error:'Flow 未选中唯一角色。'});
    if(await picker.isVisible() && await addBtn.isVisible()) {
      if(await option.locator('img').getAttribute('src',{timeout:wait})!==portrait) throw new Error('Flow 角色头像已变化。');
      await click(addBtn,'添加角色按钮');
      await picker.waitFor({state:'hidden',timeout:wait});
    }
    await until(()=>chips.evaluateAll((imgs,src)=>imgs.length===1 && imgs[0].complete &&
      imgs[0].naturalWidth>0 && imgs[0].getAttribute('src')===src,portrait),
      {error:'Flow 角色参考素材未通过读回检查。'});
  }
  if(plan.previousImage) {
    const previous=tileFor(plan.previousImage);
    if(await previous.count()!==1) throw new Error('Flow 未找到唯一可见的上一张图。');
    references.push(await previous.locator('img[data-media-id]').getAttribute('src'));
    await previous.hover({timeout:wait});
    // Wait for the hover controls to receive pointer events before opening the menu.
    await button(previous,'More options').click({timeout:wait});
    const addPrev=page.getByRole('menuitem',{name:'Add to prompt',exact:true});
    await addPrev.click({timeout:wait});
    if(await addPrev.isVisible()) await page.keyboard.press('Escape');
  }
  await click(prompt,'生图提示词输入框');
  await page.keyboard.insertText(args.prompt);
  await imageSettings(page,args,plan,false);
  const sources=await chips.evaluateAll(els=>els.map(img=>img.complete && img.naturalWidth && img.getAttribute('src')));
  if(sources.length!==references.length || references.some(src=>!src || !sources.includes(src)) ||
      new Set(references).size!==references.length || compact(await bodyText(prompt))!==compact(args.prompt))
    throw new Error('Flow 提示词或参考素材未通过读回检查。');
  const generate=await one(page,'button[aria-label="Start generation"]');
  if(!await generate.isEnabled()) throw new Error('Flow 生成按钮不可用。');
  const before=await ids();
  if(before.some(id=>!id) || new Set(before).size!==before.length) throw new Error('Flow 图片仍在加载或重复。');
  await assertProject(page,r);
  signal?.throwIfAborted();
  markSubmitted(); protect(); stage('generate');
  try { await click(generate,'开始生图按钮'); }
  finally { context.afterSubmit?.(); }
  const image_id=await until(async()=>{
    await assertProject(page,r);
    const current=await ids();
    const fresh=current.filter(id=>id && !before.includes(id));
    if(fresh.length>1) throw new Error('Flow 图片列表变化，无法唯一确认结果。');
    if(fresh.length!==1 || !current.every(Boolean)) return false;
    const candidate=tileFor(fresh[0]);
    const ready=await candidate.evaluateAll(els=>{
      if(els.length!==1) return false;
      const el=els[0];
      const imgs=el.querySelectorAll('img[data-media-id]');
      if(imgs.length!==1) return false;
      const [img]=imgs;
      const src=img.getAttribute('src');
      if(!src || !img.complete || img.naturalWidth<=0 || img.naturalHeight<=0) return false;
      if(/^https?:/i.test(src) && (img.naturalWidth<100 || img.naturalHeight<100)) return false;
      return Boolean(el.querySelector('button[aria-label="Reuse prompt"]') &&
        el.querySelector('button[aria-label="More options"]'));
    });
    return ready && fresh[0];
  },{signal,timeoutMs:plan.timeoutMs,error:'Flow 未出现唯一的新图片。'});
  const tile=tileFor(image_id);
  if(text(await bodyText(prompt))) throw new Error('Flow 草稿未清空，无法核对图片。');
  const reuse=button(tile,'Reuse prompt');
  await until(async()=>{
    await assertProject(page,r);
    try {
      await tile.hover({timeout:2000});
      return await reuse.count()===1 && await reuse.isVisible();
    } catch { return false; }
  },{signal,timeoutMs:plan.timeoutMs,error:'Flow 图片复用提示词按钮未就绪。'});
  await click(reuse,'复用提示词按钮',wait,{direct:true});
  await until(async()=>compact(await bodyText(prompt))===compact(args.prompt),{error:'Flow 图片提示词与本轮请求不符。'});
  // The asset is attributable now. A crash clearing the temporary prompt or
  // reloading restored ingredients must not lose the only download receipt.
  await verifyImageTile(context,tile,image_id);
  const proof=imageReceipt(context,image_id);
  context.confirmResult?.(proof);
  await prompt.fill('',{timeout:wait});
  if(await chips.count()) {
    // Reuse prompt can restore the generated image's ingredients too.
    await page.reload({waitUntil:'domcontentloaded',timeout:60000});
    await assertProject(page,r);
    await tile.waitFor({timeout:readyWait});
    if(await chips.count()) throw new Error('Flow 复用提示词后仍有参考素材，请检查草稿。');
  }
  return downloadImage(context,image_id);
}

export async function checkNative(page,r,kind) {
  if(kind==='flow_video' || kind==='flow_image') {
    await assertProject(page,r);
    await one(page,agent,readyWait,'Flow Agent 按钮');
    await one(page,'button[aria-label="Start generation"]');
    return;
  }
  await assertProject(page,r);
  await one(page,'button[aria-label="Add media menu"]');
}

export function timecodeFrames(value,fps) {
  const match=text(value).match(/^(\d{2,}):([0-5]\d):(\d{2})$/);
  if(!match || Number(match[3])>=fps) return null;
  return (Number(match[1])*60+Number(match[2]))*fps+Number(match[3]);
}
const framesFor=(seconds,fps)=>{
  const frames=seconds*fps;
  if(Math.abs(frames-Math.round(frames))>1e-6) throw new Error('裁剪秒数无法精确落在 Flow 时间码的帧上。');
  return Math.round(frames);
};
async function playhead(page,fps,label) {
  const selector=label==='Current time'?'.playback-controls .timecode-label .timecode-value':'.playback-controls .duration-timecode-label .duration-timecode-value';
  const frames=timecodeFrames(await bodyText(await one(page,selector)),fps);
  if(frames===null) throw new Error('Flow 未显示可验证的'+label+'时间码。');
  return frames;
}
async function initialGallery(page) {
  await one(page,'button[aria-label="Add media menu"]');
  await vis(page,card).first().waitFor({timeout:wait});
  const cards=await gallery(page);
  if(cards.length>16) throw new Error('请在可一屏核对的视频项目内选择裁剪素材。');
  priorMedia(cards);
  return cards;
}
async function findAsset(page,r,id) {
  await assertProject(page,r);
  const cards=await initialGallery(page);
  for(const {image} of cards){
    const candidates=(await gallery(page)).filter(row=>row.image===image);
    if(candidates.length!==1) throw new Error('Flow 视频列表发生变化，无法确认裁剪素材。');
    const actual=await openAsset(page,r,videoCard(page,image));
    let frames=null;
    if(actual===id) {
      await page.waitForFunction(()=>/^(?!00:00:00)\d{2,}:\d{2}:\d{2}$/.test(document.querySelector('.playback-controls .duration-timecode-value')?.textContent.trim() ?? ''),undefined,{timeout:wait});
      frames=await playhead(page,r.fps,'Total duration');
    }
    await page.goBack({waitUntil:'domcontentloaded',timeout:wait});
    await until(async()=>{
      await assertProject(page,r);
      return (await gallery(page)).some(row=>row.image===image);
    },{error:'Flow 未恢复到原视频列表。'});
    if(frames!==null){
      const found=(await gallery(page)).filter(row=>row.image===image);
      if(found.length!==1) throw new Error('Flow 未能找回刚核对过的裁剪素材。');
      return {tile:videoCard(page,image),frames};
    }
  }
  throw new Error('当前 Flow 项目中未找到指定的原始视频。');
}

async function geometry(page,{allowTransient=false}={}) {
  const clips=await vis(page,timeline+' '+clipBody).all();
  const boxes=await Promise.all(clips.map(clip=>clip.boundingBox().catch(()=>null)));
  if(!boxes.length || boxes.some(box=>!box || box.width<1)) {
    if(allowTransient) return null;
    throw new Error('无法读取 Flow 时间线片段。');
  }
  if(boxes.some((box,i)=>i>0 && Math.abs(box.x-boxes[i-1].x-boxes[i-1].width)>2)) {
    if(allowTransient) return null;
    throw new Error('Flow 时间线不是连续的单素材片段。');
  }
  return {clips,boxes};
}
async function seek(page,r,frame,total,signal) {
  const ruler=await one(page,timeline+' .timeline-background');
  const surface=await ruler.boundingBox();
  const {boxes}=await geometry(page);
  const origin=boxes[0].x;
  const last=boxes.at(-1);
  const pixelsPerFrame=(last.x+last.width-origin)/total;
  if(!surface || !Number.isFinite(pixelsPerFrame) || pixelsPerFrame<1) throw new Error('Flow 时间线的缩放不足以准确寻帧。');
  const y=surface.y+8;
  let x=origin+frame*pixelsPerFrame;
  // The layout locates a read-only seek. The visible playhead timecode, not
  // the layout, authorizes the subsequent cut.
  for(let attempt=0;attempt<8;attempt++){
    signal.throwIfAborted();
    if(x<surface.x || x>=surface.x+surface.width) break;
    await page.mouse.move(Math.max(20,x-60),Math.max(20,y-40),{steps:6});
    await sleep(40);
    await page.mouse.move(x,y,{steps:10});
    await sleep(60);
    await page.mouse.click(x,y);
    await sleep(180,undefined,{signal});
    const actual=await playhead(page,r.fps,'Current time');
    if(actual===frame) return;
    x+=(frame-actual)*pixelsPerFrame+Math.sign(frame-actual)*0.25;
  }
  throw new Error('Flow 播放头未精确读回目标帧，未分割。');
}

export async function settlePosts(page,origin,action,{quietMs=600,initialMs=1500,timeoutMs=20000,signal}={}) {
  signal?.throwIfAborted();
  const isSave=req=>req.method()==='POST' && URL.parse(req.url())?.origin===origin;
  const pending=new Set();
  let seen=0, ready=false, timer, limit, done;
  const settled=new Promise(resolve=>{done=resolve;});
  const interrupted=()=>done(new Error('Flow 保存等待中断，请核对原场景，勿重复操作。'));
  const arm=()=>{
    clearTimeout(timer);
    if(!ready || pending.size) return;
    timer=setTimeout(done,seen?quietMs:initialMs);
  };
  const onReq=req=>{ if(isSave(req)){ seen++; pending.add(req); clearTimeout(timer); } };
  const onEnd=req=>{ if(pending.delete(req)) arm(); };
  page.on('request',onReq); page.on('requestfinished',onEnd); page.on('requestfailed',onEnd);
  page.on('close',interrupted); page.on('crash',interrupted);
  signal?.addEventListener('abort',interrupted,{once:true});
  try {
    // The action has its own deadline. Do not race it against a timer and
    // release the queue while a previous scene mutation could still be running.
    const result=await action();
    ready=true;
    limit=setTimeout(()=>done(new Error('Flow 保存等待超时，请核对原场景，勿重复操作。')),timeoutMs);
    arm();
    const error=await settled;
    if(error) throw error;
    return result;
  } finally {
    clearTimeout(limit); clearTimeout(timer);
    page.off('request',onReq); page.off('requestfinished',onEnd); page.off('requestfailed',onEnd);
    page.off('close',interrupted); page.off('crash',interrupted);
    signal?.removeEventListener('abort',interrupted);
  }
}

async function cutOutside(page,r,sceneId,at,total,side,signal) {
  if((await geometry(page)).clips.length!==1 || await playhead(page,r.fps,'Total duration')!==total)
    throw new Error('Flow 裁剪副本已有其他片段或时长不匹配。');
  await seek(page,r,at,total,signal);
  if(nativeRoute(page,r,'scene')!==sceneId || await playhead(page,r.fps,'Current time')!==at)
    throw new Error('分割前 Flow 场景或播放头发生变化。');
  await checkBlocker(page);
  const split=await one(page,timeline+' button.split-playhead-button[aria-label="Split clip"]');
  if(!await split.isEnabled()) throw new Error('Flow 当前帧无法分割。');
  const origin=new URL(r.url).origin;
  const parts=await settlePosts(page,origin,async()=>{
    await click(split);
    return until(async()=>{
      if(nativeRoute(page,r,'scene')!==sceneId) throw new Error('Flow 裁剪副本已切换。');
      await checkBlocker(page);
      const parts=await geometry(page,{allowTransient:true});
      if(!parts) return null;
      if(parts.clips.length>2) throw new Error('Flow 裁剪副本出现额外片段。');
      if(parts.clips.length!==2 || /(?:^|\n)Splitting…/.test(await bodyText(page.locator('body')))) return null;
      const [left,right]=parts.boxes;
      const measured=total*left.width/(left.width+right.width);
      return Math.abs(measured-at)<=0.5 && await playhead(page,r.fps,'Total duration')===total ? parts : null;
    },{timeoutMs:20000,signal,error:'Flow 未保存本次分割。'});
  },{signal});
  const removeIndex=side==='left'?0:1;
  const dropped=await parts.clips[removeIndex].elementHandle({timeout:wait});
  const retained=await parts.clips[1-removeIndex].elementHandle({timeout:wait});
  try {
    await click(dropped,'待删片段',wait,{page});
    await until(()=>dropped.evaluate(e=>e.isConnected && e.closest('.clip')?.classList.contains('selected')),
      {timeoutMs:3000,signal,error:'Flow 未选中裁剪副本内应移除的片段。'});
    await click(dropped,'待删片段右键菜单',wait,{button:'right',page});
    const menu=vis(page,'[role="menuitem"]').filter({hasText:/^(?:delete\s*)?Delete$/i});
    await menu.first().waitFor({timeout:wait});
    if(await menu.count()!==1 || nativeRoute(page,r,'scene')!==sceneId ||
      !await dropped.evaluate(e=>e.isConnected && e.closest('.clip')?.classList.contains('selected')))
      throw new Error('Flow 未显示所选片段的唯一删除操作。');
    const expected=side==='left'?total-at:at;
    await settlePosts(page,origin,async()=>{
      await click(menu);
      await until(async()=>{
        if(nativeRoute(page,r,'scene')!==sceneId) throw new Error('Flow 裁剪副本已切换。');
        await checkBlocker(page);
        const current=await geometry(page,{allowTransient:true});
        if(!current) return false;
        return current.clips.length===1 && await playhead(page,r.fps,'Total duration')===expected
          && await retained.evaluate(e=>e.isConnected && document.querySelector('flow-scene-timeline .clip-body')===e)
          && !await dropped.evaluate(e=>e.isConnected);
      },{timeoutMs:20000,signal,error:'Flow 未确认预期的片段已经保留。'});
    },{signal});
    return expected;
  } finally {
    await Promise.all([dropped.dispose(),retained.dispose()]);
  }
}

// Scene IDs are mutable. A title and equal duration alone cannot rule out a
// different edit. Recovery requires a calibrated revision that changes on every edit.
async function readSceneRevision(page,r) {
  if(!r.sceneRevision) return null;
  const node=vis(page,r.sceneRevision);
  if(await node.count()!==1) return null;
  const version=text(await bodyText(node));
  return version ? fingerprint(JSON.stringify([r.sceneRevision,version])) : null;
}
const trimReceipt=(r,args,id,titleHash,revision)=>fingerprint(JSON.stringify([
  'flow_trim',r.url,args.request_id,args.clip_id,args.start_seconds,args.end_seconds,r.fps,id,titleHash,revision,
]));

async function downloadScene({page,r,args,signal,stage,confirmResult,saveVideo,recovery},id,titleHash,frames) {
  const action=await one(page,'button[aria-label="Download scene"]');
  const revision=await readSceneRevision(page,r);
  if(recovery && (!revision || revision!==recovery.revision))
    throw new Error('Flow 裁剪副本版本不同或无法核对，未下载。');
  if(fingerprint(await (await one(page,'input[aria-label="Editable text"]')).inputValue({timeout:wait}))!==titleHash ||
      (await geometry(page)).clips.length!==1 || await playhead(page,r.fps,'Total duration')!==frames)
    throw new Error('Flow 裁剪副本标题、片段或时长已变化。');
  if(revision && revision!==await readSceneRevision(page,r))
    throw new Error('Flow 裁剪副本版本在核对时变化，未下载。');
  await checkBlocker(page);
  if(nativeRoute(page,r,'scene')!==id) throw new Error('Flow 裁剪副本地址已变化。');
  signal?.throwIfAborted();
  if(!recovery && revision) confirmResult?.({kind:'flow_trim',clip_id:args.clip_id,scene_id:id,titleHash,revision,
    receipt:trimReceipt(r,args,id,titleHash,revision)});
  stage('download');
  return {clip_id:args.clip_id,scene_id:id,scene_url:page.url(),start_seconds:args.start_seconds,end_seconds:args.end_seconds,
    duration_seconds:frames/r.fps,...await saveVideo(action)};
}

async function recoverScene(context,frames) {
  const {page,r,args,signal,recovery}=context;
  const {scene_id:id,revision,titleHash}=recovery;
  if(recovery.kind!=='flow_trim' || typeof id!=='string' || !/^[a-z0-9_-]+$/i.test(id) ||
    !r.sceneRevision || !revision || !titleHash || recovery.clip_id!==args.clip_id ||
    recovery.receipt!==trimReceipt(r,args,id,titleHash,revision))
    throw new Error('Flow 原裁剪任务、帧率或副本版本证据不匹配。');
  await assertProject(page,r);
  signal?.throwIfAborted();
  await page.goto(nativeSubUrl(r,'scene',id),{waitUntil:'domcontentloaded',timeout:20000});
  if(nativeRoute(page,r,'scene')!==id) throw new Error('Flow 未打开原裁剪副本。');
  await vis(page,timeline+' '+clipBody).first().waitFor({timeout:readyWait});
  await until(async()=>await playhead(page,r.fps,'Total duration')>0,
    {signal,timeoutMs:10000,error:'Flow 未加载原裁剪副本时长。'});
  return downloadScene(context,id,titleHash,frames);
}

export async function runNativeTrim(context) {
  const {page,r,args,signal,markSubmitted,protect,stage,recovery}=context;
  stage('prepare');
  if(!/^[a-z0-9_-]+$/i.test(args.clip_id)) throw new Error('Flow 视频 ID 无效。');
  const start=framesFor(args.start_seconds,r.fps), end=framesFor(args.end_seconds,r.fps);
  if(recovery) return recoverScene(context,end-start);
  const source=await findAsset(page,r,args.clip_id);
  if(start>=end || end>source.frames) throw new Error('Flow 裁剪范围超出源视频。');
  const scenes='flow-grid-tile-container:has(flow-scene-tile)';
  const sceneTitles=()=>vis(page,scenes).evaluateAll(els=>els.map(x=>x.getAttribute('aria-label') ?? ''));
  const previous=await sceneTitles();
  if(previous.includes('') || new Set(previous).size!==previous.length) throw new Error('Flow 现有场景无法唯一核对。');
  await source.tile.hover({timeout:wait});
  await click(button(source.tile,'More options'),'源视频更多操作按钮',wait,{direct:true});
  await item(page,/Add to scene/).waitFor({timeout:wait});
  await click(item(page,/Add to scene/));
  const newScene=item(page,/New scene/);
  await newScene.waitFor({timeout:wait});
  markSubmitted();protect();stage('generate');
  await click(newScene,'新建场景按钮');
  const title=await until(async()=>{
    await assertProject(page,r);
    const current=await sceneTitles();
    if(!previous.every(name=>current.includes(name)) || new Set(current).size!==current.length)
      throw new Error('Flow 场景列表发生非预期变化。');
    const added=current.filter(name=>!previous.includes(name));
    if(added.length>1 || added.includes('')) throw new Error('Flow 未唯一确认刚创建的裁剪副本。');
    if(!added.length || /^Creating\b/i.test(added[0])) return null;
    return added[0];
  },{timeoutMs:12000,signal,error:'Flow 未显示新建的裁剪副本。'});
  await until(async()=>await vis(page,'.cdk-overlay-backdrop').count()===0,{timeoutMs:wait,signal,error:'Flow 菜单遮罩未关闭。'});
  const onScene=()=>URL.parse(page.url())?.origin===new URL(r.url).origin && URL.parse(page.url())?.pathname.startsWith(projectPath(r)+'/scene/');
  await until(async()=>{
    if(onScene()) return true;
    await checkBlocker(page);
    const tile=await one(page,scenes+'[aria-label='+JSON.stringify(title)+']');
    await dblclick(tile,'场景卡片');
    try { await page.waitForURL(url=>url.origin===new URL(r.url).origin&&url.pathname.startsWith(projectPath(r)+'/scene/'),{timeout:2500}); return true; }
    catch { return onScene(); }
  },{timeoutMs:15000,signal,error:'Flow 未能打开新建的裁剪副本。'});
  const id=nativeRoute(page,r,'scene'), sceneUrl=nativeSubUrl(r,'scene',id);
  const name=await one(page,'input[aria-label="Editable text"]');
  if(await name.inputValue()!==title) throw new Error('Flow 打开的场景不是新建的裁剪副本。');
  await one(page,timeline+' '+clipBody);
  await checkBlocker(page);
  let total=await until(async()=>await playhead(page,r.fps,'Total duration')===source.frames?source.frames:null,{timeoutMs:12000,signal,error:'Flow 新场景未加载原视频时长。'});
  if(total!==source.frames || (await geometry(page)).clips.length!==1) throw new Error('Flow 新场景与原视频不匹配。');
  if(end<total) total=await cutOutside(page,r,id,end,total,'right',signal);
  if(start>0) total=await cutOutside(page,r,id,start,total,'left',signal);
  await settlePosts(page,new URL(r.url).origin,async()=>{
    await click(await one(page,'button[aria-label="Done editing scene"]'));
    await page.waitForURL(url=>url.origin===new URL(r.url).origin && url.pathname.replace(/\/$/,'')===projectPath(r),{timeout:15000});
  },{signal});
  let confirmed=false;
  for(let attempt=0;attempt<3 && !confirmed;attempt++){
    if(attempt>0) await sleep(1800,undefined,{signal});
    await page.goto(sceneUrl,{waitUntil:'domcontentloaded',timeout:20000});
    await vis(page,timeline+' '+clipBody).first().waitFor({timeout:readyWait});
    const d=await until(async()=>{
      if(nativeRoute(page,r,'scene')!==id) throw new Error('Flow 重开场景后地址不匹配。');
      await checkBlocker(page);
      const frames=await playhead(page,r.fps,'Total duration');
      return frames>0 ? frames : null;
    },{timeoutMs:Math.min(10000,r.timeoutMs??10000),signal,error:'Flow 重开场景后未加载有效时长。'});
    const current=await geometry(page);
    if(current.clips.length===1 && d===end-start && total===end-start) confirmed=true;
  }
  if(!confirmed) throw new Error('Flow 重开场景后未确认目标裁剪时长。');
  return downloadScene(context,id,fingerprint(title),end-start);
}
