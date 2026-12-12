import { chromium } from 'playwright';
import { mkdir, realpath, stat, readFile, link, rm, rmdir, mkdtemp } from 'node:fs/promises';
import { openSync, readSync, closeSync, existsSync } from 'node:fs';
import { join, basename, relative, isAbsolute, extname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expectedModel, isAudio, localChrome, studioUrl, recipe, thinkingLabels, manualChromeProfile } from './config.mjs';
import { audioFormat } from './audio.mjs';
import { applyOptions, verifyOptions, optionBindings } from './options.mjs';
import { flowKinds, flowRecipe, runFlow } from './flow.mjs';
import { restoreCdpDownloads, withCdpDownload } from './cdp-download.mjs';
import { requireTransparentPng } from './png-alpha.mjs';

const TIME = 7000;
const norm = (str) => str.replace(/\r\n/g, '\n').trim();
const visible = (scope, selector) => scope.locator(selector).filter({visible:true});
const one = async (scope, selector) => {
  const el = visible(scope,selector);
  await el.first().waitFor({state:'visible',timeout:TIME});
  if (await el.count() !== 1) throw new Error('页面控件不唯一，已停止。');
  return el;
};
const text = (el) => el.innerText({ timeout: TIME });
const controlValue = (el) => el.evaluate(e => typeof e.value === 'string' ? e.value : e.innerText, undefined, {timeout:TIME});

export async function launch(root,config={}) {
  const endpoint=localChrome(config.chromeEndpoint);
  if (endpoint) {
    let browser;
    try {
      const response=await fetch(new URL('/json/version',endpoint),{redirect:'error',signal:AbortSignal.timeout(TIME)});
      if (!response.ok) throw new Error('unexpected Chrome status');
      const {webSocketDebuggerUrl}=await response.json();
      const socket=URL.parse(webSocketDebuggerUrl);
      if (!socket || socket.protocol!=='ws:' || socket.host!==new URL(endpoint).host || socket.username || socket.password || socket.search || socket.hash || !/^\/devtools\/browser\/[a-f0-9-]+$/i.test(socket.pathname)) {
        throw new Error('unexpected Chrome debugger address');
      }
      browser=await chromium.connectOverCDP(socket.href,{timeout:TIME});
      await restoreCdpDownloads(browser);
    } catch (error) {
      if(browser?.isConnected()) await browser.close();
      throw new Error('无法连接本机独立 Chrome，请确认调试窗口已打开。',{cause:error});
    }
    const [context]=browser.contexts();
    if (browser.contexts().length!==1) {
      await browser.close();
      throw new Error('独立 Chrome 没有唯一的默认浏览器上下文。');
    }
    const pages=new Set();
    return {
      async newPage() {
        const page=await context.newPage();
        pages.add(page);
        page.once('close',()=>pages.delete(page));
        return page;
      },
      withDownload:(...args)=>withCdpDownload(browser,...args),
      isConnected:()=>browser.isConnected(),
      onDisconnect(callback) { browser.once('disconnected',callback); context.once('close',callback); },
      preservePage(page) { pages.delete(page); },
      reclaimPage(page) { if (!page.isClosed()) pages.add(page); },
      async closeExternal() {
        const session=await browser.newBrowserCDPSession();
        const stop=new AbortController();
        let onDisconnect;
        try {
          const disconnected=new Promise(resolve=>{
            onDisconnect=resolve;
            if (browser.isConnected()) browser.once('disconnected',onDisconnect);
            else resolve();
          });
          await Promise.race([
            Promise.all([session.send('Browser.close'),disconnected]),
            sleep(TIME,undefined,{signal:stop.signal}).then(()=>{ throw new Error('未能确认独立 Chrome 已退出，请检查窗口。'); }),
          ]);
        } finally {
          stop.abort();
          if (onDisconnect) browser.off('disconnected',onDisconnect);
        }
      },
      async close() {
        try {
          for (const page of pages) await page.close();
        } finally { await browser.close(); }
      }
    };
  }
  const manualProfile=join(root,manualChromeProfile);
  const useManualProfile=process.platform==='darwin' && existsSync(manualProfile);
  return chromium.launchPersistentContext(useManualProfile ? manualProfile : join(root,'chrome'), {
    channel:'chrome', headless:false, locale:'en-US', acceptDownloads:true,
    handleSIGINT:false, handleSIGTERM:false,
    // Chrome must decrypt the session using the same macOS keychain as the manual window.
    ...(useManualProfile ? {ignoreDefaultArgs:['--password-store=basic','--use-mock-keychain']} : {}),
  });
}
async function checkPage(page,r,afterSubmit=false) {
  if (new URL(page.url()).hostname==='accounts.google.com') throw new Error('独立 Chrome 尚未登录 Google，请结束当前检查或 MCP，再运行 npm run setup 手动登录。');
  studioUrl(page.url());
  if (afterSubmit && r.temporaryChat) {
    const dialog=visible(page,'mat-dialog-container:has-text("Save your conversations in Google Drive")');
    if (await dialog.count()) {
      const cancel=await one(dialog,'button:text-is("Cancel and use Temporary chat")');
      await cancel.click({timeout:TIME});
      await dialog.waitFor({state:'hidden',timeout:TIME});
    }
  }
  if (r.accessBlocker && await visible(page,r.accessBlocker).count()) throw new Error('当前账号无法使用指定模型，请检查套餐或模型权限。');
  if (r.quotaBlocker && await visible(page,r.quotaBlocker).count()) throw new Error('AI Studio 显示配额或速率限制。');
  if (r.blocker && await visible(page,r.blocker).count()) throw new Error('AI Studio 显示验证、弹窗或错误，任务已停止。');
}
export async function verifyModel(page,r,kind) {
  const el = await one(page,r.model);
  const label = norm(r.modelAttribute ? ((await el.getAttribute(r.modelAttribute,{timeout:TIME})) || '') : await text(el));
  const model=expectedModel(r,kind);
  if (label!==model.label && label!==model.id) {
    throw new Error('网页未显示指定模型，已停止。');
  }
}
const thinkingMatches=(label,level)=>thinkingLabels[level].some(name=>name.toLowerCase()===norm(label).toLowerCase());

async function setThinking(page,r) {
  if (!r.thinkingLevel) return;
  const control=await one(page,r.thinking);
  if (!thinkingMatches(await text(control),r.thinkingLevel)) {
    await control.click({timeout:TIME});
    const pattern=new RegExp('^(?:'+thinkingLabels[r.thinkingLevel].join('|')+')$','i');
    const options=page.getByRole('option',{name:pattern}).filter({visible:true});
    try { await options.first().waitFor({state:'visible',timeout:TIME}); }
    catch { throw new Error('当前网页模型没有显示指定思考等级：'+r.thinkingLevel+'。'); }
    if (await options.count()!==1) throw new Error('网页思考等级选项不唯一。');
    await options.click({timeout:TIME});
  }
  if (!thinkingMatches(await text(control),r.thinkingLevel)) throw new Error('网页未显示指定思考等级。');
}
function sessionUrl(value,r) {
  const url=studioUrl(value);
  if (!new RegExp(r.sessionPath).test(url.pathname) || url.pathname === studioUrl(r.newUrl).pathname) throw new Error('Google 未显示可恢复的独立对话地址。');
  return url.href;
}
const LIMIT = 20 * 1024 * 1024;
function imageExt(b) {
  if (b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) && b.length>24) return 'png';
  if (b.subarray(0,3).equals(Buffer.from('ffd8ff','hex')) && b.length>10) return 'jpg';
  if (b.toString('ascii',0,4)==='RIFF' && b.toString('ascii',8,12)==='WEBP' && b.length>20) return 'webp';
  throw new Error('文件不是可识别的 PNG、JPEG 或 WebP。');
}
async function uploadFiles(root,refs) {
  if (!refs.length) return [];
  const dir = await realpath(join(root,'inputs'));
  return Promise.all(refs.map(async name => {
    if (basename(name)!==name || /^\./.test(name)) throw new Error('参考图只能用 inputs 目录下的文件名。');
    const real=await realpath(join(dir,name));
    const rel=relative(dir,real);
    if (rel!==name || isAbsolute(rel) || rel.startsWith('..')) throw new Error('不接受软链接或目录外的参考图。');
    const info=await stat(real);
    if (!info.isFile() || info.size>LIMIT) throw new Error('参考图必须是 ≤20 MB 的普通图片文件。');
    const buffer=await readFile(real);
    if (buffer.length>LIMIT) throw new Error('参考图超过 20 MB。');
    const ext=imageExt(buffer);
    return { name, buffer, mimeType:'image/'+(ext==='jpg'?'jpeg':ext) };
  }));
}
// A download event means the transfer started, not that saveAs completed.
async function saveBeforeDeadline(download,tmp,cleanup,timeout,signal) {
  let timer, expired=false, onAbort;
  const saved=Promise.resolve().then(()=>download.saveAs(tmp)).finally(async()=>{
    if (expired) await cleanup();
  });
  try {
    await Promise.race([saved,new Promise((_,reject)=>{
      const abandon=message=>{
        expired=true;
        // A broken browser connection may never acknowledge cancellation.
        void Promise.resolve().then(()=>download.cancel()).catch(()=>{});
        reject(new Error(message));
      };
      timer=setTimeout(()=>abandon('下载传输超时；请在网页核对，不要自动重生成。'),timeout);
      onAbort=()=>abandon('MCP 已关闭；请在网页核对，不要自动重生成。');
      signal.addEventListener('abort',onAbort,{once:true});
      if (signal.aborted) onAbort();
    })]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort',onAbort);
  }
}

async function downloadResult(page,result,r,root,id,audio,transferTimeout,signal,transparent,video=false,context,action) {
  const button=action??await one(result,r.download);
  if (!audio && !video) {
    const image=visible(result,'img');
    if (await image.count()===1) await image.hover({timeout:TIME});
  }
  const dir=join(root,'outputs');
  await mkdir(dir,{recursive:true,mode:0o700});
  const scratch=await mkdtemp(join(dir,'.partial-'));
  const tmp=join(scratch,'artifact');
  const cleanup=async()=>{
    if(!context?.withDownload) return rm(scratch,{recursive:true,force:true});
    await rm(tmp,{force:true});
    try { await rmdir(scratch); }
    catch(error) {
      if(error.code==='ENOTEMPTY') console.error('保留 Chrome 下载目录中的其他文件：'+scratch);
      else if(error.code!=='ENOENT') throw error;
    }
  };
  const capture=async save=>{
    const [download]=await Promise.all([page.waitForEvent('download',{timeout:video?Math.max(25000,transferTimeout):25000}),button.click({timeout:TIME})]);
    const transfer=save ? {saveAs:dest=>save(download,dest),cancel:()=>download.cancel()} : download;
    await saveBeforeDeadline(transfer,tmp,cleanup,transferTimeout,signal);
  };
  try {
    if(context?.withDownload) await context.withDownload(scratch,capture);
    else await capture();
    const bytes=(await stat(tmp)).size;
    if (bytes > 80*1024*1024) throw new Error('下载超过 80 MB。');
    let format;
    if (audio) {
      format=audioFormat(await readFile(tmp));
    } else {
      const fd=openSync(tmp,'r'), prefix=Buffer.alloc(Math.min(32,bytes));
      try {
        readSync(fd,prefix,0,prefix.length,0);
        if (video) {
          if (prefix.length<16 || prefix.toString('ascii',4,8)!=='ftyp' ||
              !/^(isom|iso[2-9]|mp4[12]|avc1|dash|M4V )$/.test(prefix.toString('ascii',8,12)))
            throw new Error('Flow 下载的文件不是已识别的 MP4。');
          format='mp4';
        } else format=imageExt(prefix);
      }
      finally { closeSync(fd); }
    }
    if (transparent) await requireTransparentPng(await readFile(tmp));
    const path=join(dir,id+'.'+format);
    // Never overwrite an older artifact, including when the user changed databases.
    try { await link(tmp,path); }
    catch (error) { if (error.code!=='EEXIST') throw error; throw new Error('产物路径已存在，未覆盖原文件。'); }
    return {path,bytes,format};
  } finally { await cleanup(); }
}

async function openEditor(page,r,kind) {
  if (isAudio(kind) && !await visible(page,r.prompt).count()) {
    const opener=await one(page,r.opener);
    await opener.click({timeout:TIME});
    await checkPage(page,r);
    await verifyModel(page,r,kind);
  }
}

export async function preflight(page,r,kind) {
  await checkPage(page,r);
  await verifyModel(page,r,kind);
  await openEditor(page,r,kind);
  for (const key of ['prompt','run']) await one(page,r[key]);
  await setThinking(page,r);
  if ((!isAudio(kind) && await visible(page,r.users).count()) || await visible(page,r.results).count()) throw new Error('新建入口已有用户消息或结果。');
}

export class Studio {
  constructor(root,config,open=launch) {
    this.root=root; this.config=config; this.open=open;
    this.pages=new Map();
    this.closed=false;
    this.stop=new AbortController();
  }
  forget(context) {
    if (this.context!==context) return;
    this.context=undefined;
    this.pages.clear();
  }
  async browserContext() {
    if (this.closed) throw new Error('MCP 正在关闭。');
    const previous=this.context;
    if (previous?.isConnected?.()===false) this.forget(previous);
    if (this.context) return this.context;
    const context=await this.open(this.root,this.config);
    if (this.closed) { await context.close(); throw new Error('MCP 正在关闭。'); }
    this.context=context;
    const disconnected=()=>this.forget(context);
    if (context.onDisconnect) context.onDisconnect(disconnected);
    else context.once?.('close',disconnected);
    if (context.isConnected?.()===false) {
      disconnected();
      throw new Error('Chrome 连接已断开；下一项任务会尝试重新连接。');
    }
    return context;
  }
  async closeBrowser(closeExternal=false) {
    const context=this.context;
    if (!context) return {status:'already_closed'};
    if (context.closeExternal && !closeExternal) {
      throw new Error('当前 Chrome 由外部启动。仅当它是本项目的独立窗口时，才传 close_external: true 关闭整个实例。');
    }
    try {
      if (context.closeExternal) await context.closeExternal();
      else await context.close();
    } catch (error) {
      throw new Error('未能确认 Chrome 已退出，请检查窗口。',{cause:error});
    }
    this.forget(context);
    return {status:'closed'};
  }
  async close() {
    this.closed=true;
    this.stop.abort();
    if (this.context) await this.context.close();
  }
  async runFlowJob(job,args,plan,markSubmitted,stage) {
    const r=flowRecipe(this.config,job.kind,args,plan);
    const [input]=await uploadFiles(this.root,args.start_frame?[args.start_frame]:[]);
    const frame=input && {...input,name:job.id+extname(input.name)};
    const key='flow:'+r.url;
    stage('browser');
    const context=await this.browserContext();
    let page=this.pages.get(key);
    if (!page || page.isClosed()) {
      if (this.pages.size>=5) {
        const [old,oldPage]=this.pages.entries().next().value;
        await oldPage.close(); this.pages.delete(old);
      }
      page=await context.newPage(); this.pages.set(key,page);
    }
    await page.bringToFront();
    if (page.url()!==r.url) await page.goto(r.url,{waitUntil:'domcontentloaded',timeout:20000});
    const result=await runFlow({page,r,kind:job.kind,args,plan,markSubmitted,stage,signal:this.stop.signal,
      protect:()=>{if (context.preservePage) {context.preservePage(page);this.pages.delete(key);}},
      frame,
      saveVideo:(card,recipe)=>r.ui==='google-flow'
        ? downloadResult(page,null,null,this.root,job.id,false,plan.downloadTimeoutMs,this.stop.signal,false,true,context,card)
        : downloadResult(page,card,recipe,this.root,job.id,false,plan.downloadTimeoutMs,this.stop.signal,false,true,context),
    });
    if (this.context===context && context.reclaimPage) {
      context.reclaimPage(page);this.pages.set(key,page);
    }
    return result;
  }
  async run(job,args,plan,db,markSubmitted,stage) {
    if (flowKinds.includes(job.kind)) return this.runFlowJob(job,args,plan,markSubmitted,stage);
    stage('preflight');
    const r={...recipe(this.config,job.kind,args,plan),temporaryChat:plan.temporaryChat};
    const model=expectedModel(r,job.kind);
    const isChat=job.kind==='discuss';
    const audio=isAudio(job.kind);
    const key=isChat ? 'chat:'+args.session : job.kind;
    let saved=isChat && db.session(args.session);
    if (isChat && db.hasUncertainSession(args.session,job.id)) throw new Error('该会话存在未确认提交；先在网页核对，后续请用新会话名。');
    if (isChat && db.hasTemporarySession(args.session)) {
      throw new Error('此会话无法在当前模式续聊，请使用新的会话名。');
    }
    if (saved) saved=sessionUrl(saved,r);
    stage('browser');
    const context=await this.browserContext();
    let page=this.pages.get(key);
    if (!page || page.isClosed()) {
      // 限制内存：关闭最旧的已保存会话标签，不丢站点会话。
      if (this.pages.size>=5) {
        const [old, oldPage]=this.pages.entries().next().value;
        await oldPage.close(); this.pages.delete(old);
      }
      page=await context.newPage(); this.pages.set(key,page);
    }
    await page.bringToFront();
    if (!saved || page.url()!==saved) await page.goto(saved || r.newUrl,{waitUntil:'domcontentloaded',timeout:20000});
    await checkPage(page,r);
    stage('prepare');
    if (saved && page.url()!==saved) throw new Error('页面跳转到了不同会话。');
    await verifyModel(page,r,job.kind);
    await setThinking(page,r);
    await openEditor(page,r,job.kind);
    const optionValues=plan.options ?? {};
    const bindings=Object.keys(optionValues).length ? optionBindings(r,model.id) : {};
    await applyOptions(page,bindings,optionValues);
    const users=audio ? null : visible(page,r.users);
    const results=visible(page,r.results);
    const beforeUser=users ? await users.count() : 0;
    const beforeResult=await results.count();
    if (saved ? (beforeUser<1 || beforeUser!==beforeResult) : (beforeUser!==0 || beforeResult!==0)) {
      throw new Error('页面历史数量不符合预期，避免串会话或重复提交。');
    }
    let expectedFiles=[];
    if (job.kind==='draw' && args.references.length) {
      const files=await uploadFiles(this.root,args.references);
      if ((!r.fileInput && !r.uploadButton) || !r.attachments) throw new Error('页面还没有校准参考图上传。');
      if (await visible(page,r.attachments).count()) throw new Error('页面已有附件。');
      await checkPage(page,r);
      await verifyModel(page,r,job.kind);
      if (r.uploadButton) {
        const button=await one(page,r.uploadButton);
        const [chooser]=await Promise.all([page.waitForEvent('filechooser',{timeout:TIME}),button.click({timeout:TIME})]);
        await chooser.setFiles(files,{timeout:TIME});
      } else {
        const input=page.locator(r.fileInput);
        if (await input.count()!==1) throw new Error('上传控件不唯一。');
        await input.setInputFiles(files,{timeout:TIME});
      }
      const chips=visible(page,r.attachments);
      await chips.nth(files.length-1).waitFor({timeout:TIME});
      const labels=(await chips.allInnerTexts()).map(norm).sort();
      expectedFiles=files.map(f=>f.name).sort();
      if (JSON.stringify(labels)!==JSON.stringify(expectedFiles)) throw new Error('网页附件名称与请求不一致。');
    } else if (r.attachments && await visible(page,r.attachments).count()) {
      throw new Error('页面存在未请求附件。');
    }
    const prompt=await one(page,r.prompt);
    if (norm(await controlValue(prompt))) throw new Error('输入框已有草稿，未覆盖。');
    await prompt.fill(args.prompt,{timeout:TIME});
    if (norm(await controlValue(prompt))!==norm(args.prompt)) throw new Error('网页输入与请求不一致。');
    await verifyOptions(page,bindings,optionValues);
    await checkPage(page,r);
    await verifyModel(page,r,job.kind);
    if (saved && page.url()!==saved) throw new Error('提交前会话发生跳转。');
    if (norm(await controlValue(prompt))!==norm(args.prompt)) throw new Error('提交前提示词被改动。');
    if (r.attachments) {
      const labels=(await visible(page,r.attachments).allInnerTexts()).map(norm).sort();
      if (JSON.stringify(labels)!==JSON.stringify(expectedFiles)) throw new Error('提交前附件被改动。');
    }
    if ((users && await users.count()!==beforeUser) || await results.count()!==beforeResult) throw new Error('提交前历史变化。');
    if (r.thinkingLevel && !thinkingMatches(await text(await one(page,r.thinking)),r.thinkingLevel)) throw new Error('提交前思考级别发生变化。');
    const button=await one(page,r.run);
    if (!await button.isEnabled({timeout:TIME})) throw new Error('生成按钮不可用，未发送提交快捷键。');
    const audioPage=audio ? page.url() : undefined;
    const complete=(result)=>{
      if (this.context===context && context.reclaimPage) {
        context.reclaimPage(page);
        this.pages.set(key,page);
      }
      return result;
    };
    markSubmitted(); // 先同步写入磁盘；此后任何断线或错误都不重发。
    if (context.preservePage) {
      context.preservePage(page);
      this.pages.delete(key);
    }
    stage('generate');
    // Use AI Studio's editor shortcut exactly once; never fall back to clicking Run.
    await prompt.press('ControlOrMeta+Enter',{timeout:TIME});
    const deadline=Date.now()+plan.timeoutMs;
    while (Date.now()<deadline) {
      await checkPage(page,r,true);
      if ((saved || audioPage) && page.url()!==(saved || audioPage)) throw new Error('生成期间发生了会话跳转。');
      const uc=users ? await users.count() : beforeUser+1;
      const rc=await results.count();
      if (uc>beforeUser+1 || rc>beforeResult+1) throw new Error('网页新增了多条消息或结果；无法安全确定归属。');
      if (uc===beforeUser+1) {
        if (users && norm(await text(users.nth(beforeUser)))!==norm(args.prompt)) throw new Error('最新用户消息与请求不一致。');
        if (rc===beforeResult+1) {
          const result=results.nth(beforeResult);
          if (r.resultError) {
            const error=visible(result,r.resultError);
            if (await error.count()) {
              const detail=await text(error.first());
              if (/permission denied|not authorized|access denied/i.test(detail)) throw new Error('模型请求被拒绝，请检查当前账号和项目权限。');
              if (/quota|rate limit|resource exhausted/i.test(detail)) throw new Error('AI Studio 显示配额或速率限制。');
              throw new Error('AI Studio 返回生成错误。');
            }
          }
          // done 必须选中本条回复结束后才出现的元素（例如底部的复制按钮）。
          if (await visible(result,r.done).count()===1 && (!r.busy || await visible(page,r.busy).count()===0)) {
            await verifyModel(page,r,job.kind);
            if (audio) {
              if (norm(await controlValue(prompt))!==norm(args.prompt)) throw new Error('音频编辑器内容与本次请求不一致。');
              const player=result.locator('audio');
              if (await player.count()!==1) throw new Error('本轮音频播放器不唯一。');
            }
            if (!isChat) {
              stage('download');
              return complete({model:model.label,modelId:model.id,...await downloadResult(page,result,r,this.root,job.id,audio,plan.downloadTimeoutMs,this.stop.signal,job.kind==='draw' && String(optionValues.background).trim().toLowerCase()==='transparent',false,context)});
            }
            const value=norm(await text(r.output ? await one(result,r.output) : result));
            if (!value) throw new Error('回复是空的。');
            const thinking=r.thinkingLevel ? {thinkingLevel:thinkingLabels[r.thinkingLevel][0]} : {};
            if (!saved && r.temporaryChat && studioUrl(page.url()).pathname===studioUrl(r.newUrl).pathname) {
              return complete({model:model.label,modelId:model.id,session:args.session,text:value,resumable:false,...thinking});
            }
            const url=sessionUrl(page.url(),r);
            if (saved && url!==saved) throw new Error('保存地址与原会话不同。');
            db.saveSession(args.session,url);
            return complete({model:model.label,modelId:model.id,session:args.session,text:value,resumable:true,...thinking});
          }
        }
      }
      await sleep(250,undefined,{signal:this.stop.signal});
    }
    throw new Error('点击后超时：请在网页核对，不要自动重发。');
  }
}
