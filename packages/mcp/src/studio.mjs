import { ProviderError, isSafeError } from './errors.mjs';
import { TabCapacity, TabSlots, tabIdentity } from './tab-slots.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import { mkdir, realpath, stat, lstat, readFile, writeFile, link, rm, rmdir, mkdtemp } from 'node:fs/promises';
import { openSync, readSync, closeSync, existsSync } from 'node:fs';
import { join, basename, relative, isAbsolute, extname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expectedModel, isAudio, localChrome, studioUrl, recipe, sessionKey, thinkingLabels, manualChromeProfile } from './config.mjs';
import { audioFormat } from './audio.mjs';
import { applyOptions, verifyOptions, verifySavedOptions, snapshotOptions, optionBindings } from './options.mjs';
import { inspectNative } from './flow-native.mjs';
import { flowKinds, flowRecipe, runFlow } from './flow.mjs';
import { restoreCdpDownloads, withCdpDownload } from './cdp-download.mjs';
import { requireTransparentPng } from './png-alpha.mjs';
import { artifactLimit, artifactFingerprint, publishArtifact } from './artifact.mjs';

const TIME = 7000;
const READY_TIME = 45000;
const SHA256_FRAME = /^([a-f0-9]{64})\.(?:jpe?g|png|webp)$/;
function matchesSha256Filename(file) {
  const m = SHA256_FRAME.exec(file?.name ?? '');
  return Boolean(m && Buffer.isBuffer(file?.buffer) && createHash('sha256').update(file.buffer).digest('hex') === m[1]);
}
const isTransientNavError = (error) => /Execution context was destroyed|Cannot find context|frame was detached/i.test(error?.message ?? '');
const norm = (str) => str.replace(/\r\n/g, '\n').trim();
const visible = (scope, selector) => scope.locator(selector).filter({visible:true});
const isTimeoutError = (error) => error?.name === 'TimeoutError' || /timeout/i.test(error?.message ?? '');
function wrapStepError(error, fallback) {
  if (error instanceof ProviderError || isSafeError(error)) return error;
  return new Error(isTimeoutError(error) ? `${fallback}超时。` : `${fallback}失败。`, {cause: error});
}
function summarizeDebugError(stageName, error) {
  const firstLine = (e) => String(e?.message ?? '').split(/\r?\n/, 1)[0].slice(0, 240);
  const srcFrames = (e) => String(e?.stack ?? '').split(/\r?\n/)
    .filter((line) => /[/\\]src[/\\]/.test(line)).slice(0, 10);
  const lines = [
    `stage: ${stageName}`,
    `error: ${error?.name ?? 'Error'}: ${firstLine(error)}`,
    ...srcFrames(error),
  ];
  if (error?.cause) {
    lines.push(`cause: ${error.cause?.name ?? 'Error'}: ${firstLine(error.cause)}`);
    lines.push(...srcFrames(error.cause));
  }
  return lines.join('\n') + '\n';
}
async function captureDebugScreenshot(root, page, jobId, stageName, error = null) {
  if (!root || !page || page.isClosed?.() || typeof page.screenshot !== 'function') return null;
  try {
    const dir = join(root, 'debug');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const safe = (s) => String(s ?? 'unknown').replace(/[^\w-]+/g, '_').slice(0, 64) || 'unknown';
    const base = join(dir, `${safe(jobId)}-${safe(stageName)}-${Date.now()}`);
    const file = `${base}.png`;
    await page.screenshot({ path: file, timeout: 4000 });
    if (error) {
      await writeFile(`${base}.log`, summarizeDebugError(stageName, error), { mode: 0o600 }).catch(() => {});
    }
    return file;
  } catch {
    return null;
  }
}
function attachDebugShot(error, shotPath) {
  if (!shotPath || !error || error instanceof TabCapacity || typeof error.message !== 'string' || error.message.includes('现场截图：')) return error;
  const opts = error.cause !== undefined ? { cause: error.cause } : undefined;
  if (error instanceof ProviderError) return new ProviderError(error.code, `${error.message.replace(/\r?\n/g, ' ')}（现场截图：${shotPath}）`, opts);
  if (isSafeError(error)) return new Error(`${error.message.replace(/\r?\n/g, ' ')}（现场截图：${shotPath}）`, opts);
  return new Error(`网页控件或浏览器操作未完成，请检查当前页面。（现场截图：${shotPath}）`, { cause: error });
}
async function withSafeError(fn, fallback) {
  try { return await fn(); }
  catch (error) { throw wrapStepError(error, fallback); }
}
async function clickControl(el, label = '页面控件') {
  return withSafeError(async () => {
    if (typeof el.hover === 'function') await el.hover({timeout: TIME});
    await el.click({timeout: TIME});
  }, `点击${label}`);
}
// AI Studio can unmount old text chunks while retaining the turn shells.
// Count the text turns (not standalone attachments), but read only their actual prompt.
function userTurns(page,r) {
  const shells=r.users==='ms-chat-turn.user-turn .turn-content ms-text-chunk';
  const turns=shells ? page.locator('ms-chat-turn.user-turn:is(.text-chunk-host,:has(.turn-content ms-text-chunk))') : visible(page,r.users);
  return {
    count:()=>turns.count(),
    shell:index=>turns.nth(index),
    nth:index=>{
      const loc=shells ? visible(turns.nth(index),'.turn-content ms-text-chunk') : turns.nth(index);
      return new Proxy(loc,{get(target,key){
        if(key==='innerText') return async options=>{
          const plain=await target.innerText(options);
          // Recover only DOM-proven bold markers; never strip characters from the expected request.
          const marked=await target.evaluate(node=>{
            if(!node?.querySelectorAll || !node.querySelectorAll('strong').length) return null;
            const raw=node.textContent, plain=node.innerText, spans=[];
            let offset=0;
            const walk=el=>{
              if(el.nodeType===Node.TEXT_NODE) { offset+=el.textContent.length; return; }
              const start=offset;
              for(const child of el.childNodes) walk(child);
              if(el.nodeType===Node.ELEMENT_NODE && el.tagName==='STRONG') spans.push([start,offset]);
            };
            walk(node);
            // Map text-node offsets into visible text; retain every layout newline from innerText.
            const starts=[], ends=[0];
            let at=0;
            for(let i=0;i<raw.length;i++) {
              while(plain[at]==='\n' && raw[i]!=='\n') at++;
              if(raw[i]!==plain[at]) return null;
              starts[i]=at;
              ends[i+1]=++at;
            }
            if(plain.slice(at).replace(/\n/g,'')) return null;
            const markers=spans.flatMap(([a,b])=>[starts[a] ?? ends[a],ends[b]]).sort((a,b)=>b-a);
            let marked=plain;
            for(const index of markers) marked=marked.slice(0,index)+'**'+marked.slice(index);
            return marked;
          },undefined,{timeout:TIME});
          return marked ?? plain;
        };
        const value=Reflect.get(target,key);
        return typeof value==='function' ? value.bind(target) : value;
      }});
    },
  };
}
const one = async (scope, selector, label = '页面控件') => {
  const el = visible(scope,selector);
  await withSafeError(() => el.first().waitFor({state:'visible',timeout:TIME}), `等待${label}显示`);
  if (await el.count() !== 1) throw new Error(`${label}不唯一，已停止。`);
  return el;
};
const text = (el, label = '页面内容') => withSafeError(() => el.innerText({ timeout: TIME }), `读取${label}`);
const controlValue = (el, label = '输入框') => withSafeError(
  () => el.evaluate(e => typeof e.value === 'string' ? e.value : e.innerText, undefined, {timeout:TIME}),
  `读取${label}`
);
// 在最后一次页面身份核验前完成移动和等待，核验后直接提交。
async function prepareClick(page,el,signal) {
  if (typeof page?.mouse?.move === 'function' && typeof el.boundingBox === 'function') {
    if (typeof el.scrollIntoViewIfNeeded === 'function') await el.scrollIntoViewIfNeeded({timeout:TIME});
    const box = await el.boundingBox({timeout:TIME});
    if (box && box.width > 0 && box.height > 0) {
      const startX = Math.max(40, box.x - 160 + Math.random() * 60);
      const startY = Math.max(40, box.y - 120 + Math.random() * 50);
      const targetX = box.x + box.width * (0.35 + Math.random() * 0.3);
      const targetY = box.y + box.height * (0.35 + Math.random() * 0.3);
      await page.mouse.move(startX, startY, {steps: 8});
      await sleep(100 + Math.floor(Math.random() * 120), undefined, {signal});
      await page.mouse.move(targetX, targetY, {steps: 16});
      await sleep(180 + Math.floor(Math.random() * 180), undefined, {signal});
      return {x: targetX, y: targetY};
    }
  }
  await el.hover({timeout:TIME,steps:10});
  await sleep(150+Math.floor(Math.random()*331),undefined,{signal});
  return null;
}
async function humanSubmitClick(page,el,point,signal) {
  if (point && typeof page?.mouse?.down === 'function' && typeof el.boundingBox === 'function') {
    const box = await el.boundingBox({timeout:TIME});
    if (box && point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height) {
      await page.mouse.down();
      await sleep(55 + Math.floor(Math.random() * 45), undefined, {signal});
      await page.mouse.up();
      return;
    }
  }
  await el.click({timeout:TIME,steps:10});
}
function focusLocalChrome(endpoint) {
  if (process.platform !== 'darwin' || !endpoint) return;
  try {
    const port = new URL(endpoint).port;
    if (!port) return;
    const pid = execFileSync('lsof', [`-tiTCP:${port}`, '-sTCP:LISTEN'], {encoding:'utf8',timeout:1500}).trim().split(/\s+/)[0];
    if (/^\d+$/.test(pid)) {
      execFileSync('osascript', ['-e', `tell application "System Events" to set frontmost of first process whose unix id is ${pid} to true`], {timeout:2000});
    }
  } catch {}
}

export async function launch(root,config={}) {
  const endpoint=localChrome(config.chromeEndpoint);
  if (endpoint) {
    let browser,socket;
    try {
      const response=await fetch(new URL('/json/version',endpoint),{redirect:'error',signal:AbortSignal.timeout(TIME)});
      if (!response.ok) throw new Error('unexpected Chrome status');
      const {webSocketDebuggerUrl}=await response.json();
      socket=URL.parse(webSocketDebuggerUrl);
      if (!socket || socket.protocol!=='ws:' || socket.host!==new URL(endpoint).host || socket.username || socket.password || socket.search || socket.hash || !/^\/devtools\/browser\/[a-f0-9-]+$/i.test(socket.pathname)) {
        throw new Error('unexpected Chrome debugger address');
      }
      browser=await chromium.connectOverCDP(socket.href,{timeout:TIME});
      await restoreCdpDownloads(browser);
    } catch (error) {
      if (browser?.isConnected()) await browser.close();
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
      ...tabIdentity(context,socket.pathname),
      async focusWindow() { focusLocalChrome(endpoint); await sleep(200); },
      withDownload:(...args)=>withCdpDownload(browser,...args),
      reclaimPage(page) { if (!page.isClosed()) pages.add(page); },
      isConnected:()=>browser.isConnected(),
      onDisconnect(callback) { browser.once('disconnected',callback); context.once('close',callback); },
      preservePage(page) { pages.delete(page); },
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
const SAFE_DIALOGS = [
  {
    name: 'Drive 保存弹窗',
    when: (r, readOnly) => r.temporaryChat || readOnly,
    dialog: 'mat-dialog-container:has-text("Save your conversations in Google Drive")',
    buttons: ['button:text-is("Cancel and use Temporary chat")'],
  },
  {
    name: '欢迎弹窗',
    when: () => true,
    dialog: 'mat-dialog-container:has-text("Welcome to AI Studio")',
    buttons: [
      'button:text-is("Continue")',
      'button:text-is("Get started")',
      'button:text-is("Got it")',
      'button[aria-label="Close"]',
    ],
  },
  {
    name: '欢迎弹窗',
    when: () => true,
    dialog: '[role="dialog"]:not(mat-dialog-container):has-text("Welcome to AI Studio")',
    buttons: [
      'button:text-is("Continue")',
      'button:text-is("Get started")',
      'button:text-is("Got it")',
      'button[aria-label="Close"]',
    ],
  },
];
const BLOCKER_CATEGORIES = [
  [/captcha|recaptcha|verify.*human|not a robot|human verification/i, 'AI Studio 显示人机验证弹窗，请人工处理后重试。'],
  [/sign in|log in|session expired|re-authenticate/i, 'AI Studio 要求重新登录，请在独立 Chrome 核对。'],
  [/terms of service|privacy policy|user agreement|consent/i, 'AI Studio 显示条款或隐私确认弹窗，请人工确认后重试。'],
  [/quota|rate limit|resource exhausted|exceeded|billing|upgrade|ultra plan/i, 'AI Studio 显示账号或用量限制弹窗，请检查当前页面。'],
  [/error|failed|unable to|something went wrong|unavailable/i, 'AI Studio 显示错误弹窗，任务已停止（请检查当前页面）。'],
];
async function dismissSafeDialogs(page, r, readOnly = false) {
  for (let round = 0; round < 4; round++) {
    let handled = false;
    for (const entry of SAFE_DIALOGS) {
      if (!entry.when(r, readOnly)) continue;
      const dialog = visible(page, entry.dialog);
      if (!await dialog.count()) continue;
      if (readOnly) throw new Error('原标签页存在弹窗，请人工核对。');
      let button;
      for (const selector of entry.buttons) {
        const candidate = visible(dialog, selector);
        if (await candidate.count() === 1) {
          button = candidate;
          break;
        }
      }
      if (!button) throw new Error(`AI Studio 显示${entry.name}，但未找到可安全点击的关闭按钮。`);
      await clickControl(button, `${entry.name}关闭按钮`);
      await withSafeError(() => dialog.waitFor({state: 'hidden', timeout: TIME}), `等待${entry.name}关闭`);
      handled = true;
      break;
    }
    if (!handled) break;
  }
}
async function hasNonSafeBlocker(page, r) {
  if (r.accessBlocker && await visible(page, r.accessBlocker).count()) return true;
  if (await visible(page, 'mat-snack-bar-container:has-text("Failed to access Drive"):has-text("exceeded quota")').count()) return true;
  if (r.quotaBlocker && await visible(page, r.quotaBlocker).count()) return true;
  if (!r.blocker) return false;
  const total = await visible(page, r.blocker).count();
  if (!total) return false;
  let safeCount = 0;
  for (const entry of SAFE_DIALOGS) {
    if (entry.when(r, false)) safeCount += await visible(page, entry.dialog).count();
  }
  return total > safeCount;
}
async function classifyBlocker(page, r) {
  const blocker = visible(page, r.blocker);
  for (const [pattern, message] of BLOCKER_CATEGORIES) {
    if (await blocker.filter({hasText: pattern}).count()) return message;
  }
  return 'AI Studio 显示未识别弹窗（已拦截，请检查当前页面）。';
}
async function readErrorToast(page) {
  const toasts=visible(page,'mat-snack-bar-container, .mat-mdc-snack-bar-container, [role="alert"]');
  if (!await toasts.count()) return '';
  try { return (await toasts.allInnerTexts()).map(norm).filter(Boolean).join('\n'); }
  catch { return ''; }
}
async function checkPage(page,r,readOnly=false) {
  if (new URL(page.url()).hostname==='accounts.google.com') throw new Error('独立 Chrome 尚未登录 Google，请结束当前检查或 MCP，再运行 npm run setup 手动登录。');
  studioUrl(page.url());
  // 安全引导/临时会话弹窗可能在加载或提交准备中途出现，见到即用鼠标点掉，避免被通用 blocker 拦截。
  await dismissSafeDialogs(page, r, readOnly);
  if (r.accessBlocker && await visible(page,r.accessBlocker).count()) throw new ProviderError('MODEL_ACCESS_DENIED','当前账号无法使用指定模型，请检查套餐或模型权限。');
  if (await visible(page,'mat-snack-bar-container:has-text("Failed to access Drive"):has-text("exceeded quota")').count()) throw new ProviderError('QUOTA_EXCEEDED','Google Drive 配额已用尽，参考图或对话无法保存。');
  if (r.quotaBlocker && await visible(page,r.quotaBlocker).count()) throw new ProviderError('QUOTA_OR_RATE_LIMIT','AI Studio 显示配额或速率限制。');
  if (r.blocker && await visible(page,r.blocker).count()) throw new Error(await classifyBlocker(page, r));
}
async function waitForReady(page, r, kind, signal, isRetry = false, isFresh = false) {
  const readyMs = Number.isInteger(r.readyTimeoutMs) && r.readyTimeoutMs > 0 ? r.readyTimeoutMs : READY_TIME;
  const seconds = Math.round(readyMs / 1000);
  const deadline = Date.now() + readyMs;
  let stable = 0, settled = !isFresh || isRetry;
  for (;;) {
    signal?.throwIfAborted();
    let controlsReady = false, docReady = true, modelHydrated = true;
    try {
      await checkPage(page, r);
      if (typeof page.evaluate === 'function') {
        const probe = await page.evaluate(({ selector, attr }) => {
          const el = document.querySelector(selector);
          const raw = el ? (attr ? el.getAttribute(attr) : el.textContent) : '';
          return { readyState: document.readyState, modelText: raw ?? '' };
        }, { selector: r.model, attr: r.modelAttribute ?? null });
        docReady = probe?.readyState === 'complete';
        modelHydrated = Boolean(norm(probe?.modelText ?? ''));
      }
      const modelReady = docReady && modelHydrated && await visible(page, r.model).count() === 1;
      const promptReady = await visible(page, r.prompt).count() === 1;
      const runReady = await visible(page, r.run).count() === 1;
      if (modelReady) {
        if (isAudio(kind)) {
          controlsReady = (isRetry && (promptReady || await visible(page, r.results).count() > 0))
            || (promptReady && runReady)
            || (!isRetry && !promptReady && await visible(page, r.opener).count() === 1);
        } else if (isRetry) {
          controlsReady = promptReady && await visible(page, r.results).count() > 0;
        } else {
          controlsReady = promptReady && runReady;
        }
      }
    } catch (error) {
      if (!page.isClosed?.() && isTransientNavError(error) && Date.now() < deadline) {
        stable = 0;
        await sleep(200, undefined, { signal });
        continue;
      }
      throw error;
    }
    if (controlsReady) {
      if (!settled) {
        settled = true;
        if (typeof page.waitForLoadState === 'function') {
          const settleMs = Math.min(5000, Math.max(500, deadline - Date.now()));
          await page.waitForLoadState('networkidle', { timeout: settleMs }).catch(() => {});
        }
        stable = 0;
        await sleep(250, undefined, { signal });
        continue;
      }
      stable++;
      if (stable >= 2) return;
      await sleep(200, undefined, { signal });
      continue;
    }
    stable = 0;
    if (Date.now() >= deadline) {
      if (!docReady) throw new Error(`页面加载超时（${seconds}s）：文档未完成加载。`);
      if (!await visible(page, r.model).count() || !modelHydrated) throw new Error(`页面加载超时（${seconds}s）：模型选择器未就绪。`);
      if (isAudio(kind) && !await visible(page, r.prompt).count() && !await visible(page, r.opener).count()) {
        throw new Error(`页面加载超时（${seconds}s）：音频编辑器入口未就绪。`);
      }
      if (!isAudio(kind) && !await visible(page, r.prompt).count()) throw new Error(`页面加载超时（${seconds}s）：提示词输入框未就绪。`);
      if (!isRetry && !await visible(page, r.run).count() && (!isAudio(kind) || await visible(page, r.prompt).count())) {
        throw new Error(`页面加载超时（${seconds}s）：生成按钮未就绪。`);
      }
      throw new Error(`页面加载超时（${seconds}s）：关键网页控件未就绪或不唯一。`);
    }
    await sleep(200, undefined, { signal });
  }
}
export async function verifyModel(page,r,kind) {
  const el = await one(page,r.model,'模型选择器');
  const raw = r.modelAttribute
    ? await withSafeError(()=>el.getAttribute(r.modelAttribute,{timeout:TIME}),'读取模型属性')
    : await text(el,'模型名称');
  const label = norm(raw ?? '');
  const model=expectedModel(r,kind);
  if (label!==model.label && label!==model.id) {
    throw new Error('网页未显示指定模型，已停止。');
  }
}
const thinkingMatches=(label,level)=>thinkingLabels[level].some(name=>name.toLowerCase()===norm(label).toLowerCase());

async function setThinking(page,r) {
  if (!r.thinkingLevel) return;
  const control=await one(page,r.thinking,'思考等级控件');
  if (!thinkingMatches(await text(control,'思考等级'),r.thinkingLevel)) {
    await clickControl(control,'思考等级控件');
    const pattern=new RegExp('^(?:'+thinkingLabels[r.thinkingLevel].join('|')+')$','i');
    const options=page.getByRole('option',{name:pattern}).filter({visible:true});
    try { await options.first().waitFor({state:'visible',timeout:TIME}); }
    catch { throw new Error('当前网页模型没有显示指定思考等级：'+r.thinkingLevel+'。'); }
    if (await options.count()!==1) throw new Error('网页思考等级选项不唯一。');
    await clickControl(options,'思考等级选项');
  }
  if (!thinkingMatches(await text(control,'思考等级'),r.thinkingLevel)) throw new Error('网页未显示指定思考等级。');
}
// AI Studio may assign the first saved draw URL after the image was downloaded.
// Only accept this once on the original tab. History and image proof are checked before submission.
function savedDraw(job,proof,r,row,actual) {
  return job.kind==='draw' && job.state!=='download_queued' && proof?.imageKey &&
    proof.tabId===row.target && proof.epoch===row.epoch && proof.url===r.newUrl &&
    new URL(r.newUrl).pathname==='/prompts/new_chat' &&
    /^https:\/\/aistudio\.google\.com\/prompts\/[a-zA-Z0-9_-]{33}$/.test(actual) &&
    sessionUrl(actual,r)===actual;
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
async function uploadFiles(root,refs,folder='inputs') {
  if (!refs.length) return [];
  const dir = await realpath(join(root,folder));
  return Promise.all(refs.map(async name => {
    if (basename(name)!==name || /^\./.test(name)) throw new Error('参考图只能使用校验过的文件名。');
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
async function saveBeforeDeadline(download,tmp,timeout,signal,cleanup) {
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

async function imageProof(result,r) {
  const imgSel=r.imageViewer?.image ?? 'img';
  await mountTurn(result,async()=>(await visible(result,imgSel).count())===1);
  const image=await one(result,imgSel);
  const key=await image.evaluate(async el=>{
    const src=el.currentSrc || el.src;
    if (!/^data:image\/|^blob:/.test(src ?? '')) return null;
    const response=await fetch(src);
    if (!response.ok) return null;
    const bytes=await response.arrayBuffer();
    if (!bytes.byteLength) return null;
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
  },undefined,{timeout:TIME});
  if (!key) throw new Error('无法确认本轮图片内容。');
  return key;
}

async function mountTurn(shell,ready) {
  if(typeof shell?.scrollIntoViewIfNeeded!=='function' || await ready()) return;
  await shell.scrollIntoViewIfNeeded({timeout:TIME}).catch(()=>{});
  const deadline=Date.now()+2500;
  while(Date.now()<deadline && !await ready()) await sleep(100);
}

async function userPromptReady(loc) {
  try { return (await loc.count())===1 && norm(await text(loc)).length>0; }
  catch { return false; }
}

async function verifyDrawSave(page,r,previous,prior,count,{allowPendingResult=false}={}) {
  const users=userTurns(page,r),results=visible(page,r.results);
  const uc=await users.count(),rc=await results.count();
  const validResults=rc===count+1 || (allowPendingResult && rc===count);
  if(!count || prior.resultIndex!==count-1 || uc!==count+1 || !validResults)
    throw new Error('原对话历史与已确认轮次不一致。');
  const prevUser=users.nth(count-1);
  await mountTurn(users.shell(count-1),()=>userPromptReady(prevUser));
  if((await prevUser.count())!==1 || norm(await text(prevUser))!==norm(JSON.parse(previous.args).prompt))
    throw new Error('原对话历史与已确认轮次不一致。');
  const prevTurn=results.nth(count-1),imgSel=r.imageViewer?.image ?? 'img';
  await mountTurn(prevTurn,async()=>(await visible(prevTurn,imgSel).count())===1);
  if(await imageProof(prevTurn,r)!==prior.imageKey)
    throw new Error('原对话历史与已确认轮次不一致。');
  if(rc>count) await mountTurn(results.nth(count),async()=>(await visible(results.nth(count),imgSel).count())===1);
  else await mountTurn(users.shell(count),()=>userPromptReady(users.nth(count)));
}

async function imageViewer(page,result,r,action) {
  const cfg=r.imageViewer;
  if (!cfg) {
    const image=visible(result,'img');
    if (await image.count()===1) await image.hover({timeout:TIME});
    return action(await one(result,r.download));
  }
  if (await visible(page,cfg.dialog).count()) throw new Error('已有图片查看器，请先关闭。');
  let dialog;
  try {
    await (await one(result,cfg.image)).click({timeout:TIME});
    dialog=await one(page,cfg.dialog);
  } catch (error) {
    throw new Error('未能打开本轮图片查看器。',{cause:error});
  }
  let closed=false;
  async function close() {
    try {
      await (await one(dialog,cfg.close)).click({timeout:TIME});
      await dialog.waitFor({state:'hidden',timeout:TIME});
      closed=true;
    } catch (error) {
      throw new Error('关闭图片查看器失败；请关闭放大图后用原编号补下载。',{cause:error});
    }
  }
  try {
    let button;
    try { button=await one(dialog,cfg.download); }
    catch (error) { throw new Error('图片查看器中未找到唯一的下载按钮。',{cause:error}); }
    return await action(button,close);
  } finally {
    if (!closed && await dialog.count()) await close();
  }
}

async function transferResult(page,button,root,id,audio,transferTimeout,signal,transparent,afterSave,context,video=false,flowArtifact,pinOutput=false) {
  const dir=join(root,'outputs');
  await mkdir(dir,{recursive:true,mode:0o700});
  const scratch=await mkdtemp(join(dir,'.partial-'));
  const tmp=join(scratch,'artifact');
  const cleanup=async()=>{
    if (!context?.withDownload) {
      await rm(scratch,{recursive:true,force:true});
      return;
    }
    await rm(tmp,{force:true});
    try { await rmdir(scratch); }
    catch (error) {
      if (error.code==='ENOTEMPTY') console.error('保留 Chrome 下载目录中的其他文件：'+scratch);
      else if (error.code!=='ENOENT') throw error;
    }
  };
  try {
    const capture=async save=>{
      let download;
      try {
        await Promise.all([
          page.waitForEvent('download',{timeout:video?Math.max(25000,transferTimeout):25000}).then(value=>{download=value;}),
          button.click({timeout:TIME}).catch(error=>{throw new Error('点击下载按钮失败。',{cause:error});}),
        ]);
      } catch (error) {
        if (error.message==='点击下载按钮失败。') throw error;
        throw new Error('未收到浏览器下载事件。',{cause:error});
      }
      const transfer=save ? {saveAs:file=>save(download,file),cancel:()=>download.cancel()} : download;
      try { await saveBeforeDeadline(transfer,tmp,transferTimeout,signal,cleanup); }
      catch (error) {
        if (error.message.includes('下载传输超时') || error.message.includes('MCP 已关闭')) throw error;
        throw new Error('浏览器文件传输失败。',{cause:error});
      }
    };
    if (audio && Buffer.isBuffer(button)) await writeFile(tmp,button);
    else if (context?.withDownload) await context.withDownload(scratch,capture);
    else await capture();
    const bytes=(await stat(tmp)).size;
    if (bytes > artifactLimit) throw new Error('下载超过 80 MB。');
    let format, outputSha;
    if (audio) {
      const data=await readFile(tmp);
      // Studio 曾把 24 kHz 单声道 PCM16 的字节率写成双声道值。仅修正此签名，仍校验全部块。
      const repair=data.length>=44 && data.toString('ascii',8,16)==='WAVEfmt ' &&
        data.readUInt32LE(16)===16 && data.readUInt16LE(20)===1 && data.readUInt16LE(22)===1 &&
        data.readUInt32LE(24)===24000 && data.readUInt32LE(28)===96000 &&
        data.readUInt16LE(32)===2 && data.readUInt16LE(34)===16;
      if (repair) data.writeUInt32LE(48000,28);
      format=audioFormat(data);
      if (pinOutput) outputSha=createHash('sha256').update(data).digest('hex');
      if (repair) await writeFile(tmp,data);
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
    if (!audio && pinOutput) {
      const pin=await artifactFingerprint(tmp,{image:true});
      if(!pin||pin.bytes!==bytes)throw new Error('下载的图片不完整，未收录。');
      outputSha=pin.sha256;
    }
    if (transparent) await requireTransparentPng(await readFile(tmp));
    await afterSave?.();
    const path=join(dir,id+'.'+format);
    if(flowArtifact) return {...await publishArtifact(tmp,path,{mp4:video,image:!video,recovery:flowArtifact.recoveryFile}),format};
    // Never overwrite an older artifact, including when the user changed databases.
    try { await link(tmp,path); }
    catch (error) {
      if (error.code!=='EEXIST') throw error;
      const existing=await lstat(path);
      if (!existing.isFile() || existing.size!==bytes || !(await readFile(path)).equals(await readFile(tmp))) {
        throw new Error('产物路径已存在且内容不同，未覆盖原文件。');
      }
    }
    return {path,bytes,format,...(outputSha?{sha256:outputSha}:{})};
  } finally { await cleanup(); }
}

async function openEditor(page,r,kind,signal) {
  if (isAudio(kind) && !await visible(page,r.prompt).count()) {
    const opener=await one(page,r.opener,'音频编辑器入口');
    await clickControl(opener,'音频编辑器入口');
    const readyMs = Number.isInteger(r.readyTimeoutMs) && r.readyTimeoutMs > 0 ? r.readyTimeoutMs : READY_TIME;
    const deadline = Date.now() + readyMs;
    let stable = 0;
    for (;;) {
      signal?.throwIfAborted();
      try {
        await checkPage(page,r);
        if (await visible(page,r.prompt).count()===1 && await visible(page,r.run).count()===1) {
          stable++;
          if (stable>=2) break;
        } else stable=0;
      } catch (error) {
        if (!page.isClosed?.() && isTransientNavError(error) && Date.now()<deadline) { stable=0; }
        else throw error;
      }
      if (Date.now()>=deadline) throw new Error(`页面加载超时（${Math.round(readyMs/1000)}s）：音频编辑器控件未就绪。`);
      await sleep(200,undefined,{signal});
    }
    await verifyModel(page,r,kind);
  }
}

async function audioProof(result,includeData=false) {
  const player=result.locator('audio');
  if (await player.count()!==1) return null;
  return player.evaluate(async (el,includeData)=>{
    const src=el.currentSrc || el.src;
    if (!src || el.readyState<1 || !Number.isFinite(el.duration) || el.duration<=0.02) return null;
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(src));
    return {key:Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join(''),duration:el.duration,
      data:includeData && src.length<=Math.ceil(80*1024*1024/3)*4+128 && /^data:audio\/(?:wav|x-wav|mpeg|mp3);base64,/i.test(src) ? src : undefined};
  },includeData,{timeout:TIME});
}

export async function waitForRun(page,r) {
  const until=Date.now()+TIME;
  // 参考图上传处理可能明显超过 7 秒（实测约 11 秒+），busy 态单独放宽到 90 秒。
  const busyUntil=Date.now()+90000;
  const run=await one(page,r.run,'生成按钮');
  for (;;) {
    await checkPage(page,r);
    const busy=r.attachmentsBusy && await visible(page,r.attachmentsBusy).count()>0;
    if (!busy && await withSafeError(()=>run.isEnabled({timeout:TIME}),'检查生成按钮状态')) return run;
    if (busy && Date.now()>=busyUntil) throw new Error('参考图附件长时间未完成上传，未发送生成。');
    // 附件仍在上传（busy）时不触发 7 秒兜底，让 busyUntil 的 90 秒窗口真正生效。
    if (!busy && Date.now()>=until) throw new Error('生成按钮不可用，未发送提交快捷键或点击。');
    await sleep(100);
  }
}

export async function preflight(page,r,kind) {
  await checkPage(page,r);
  await verifyModel(page,r,kind);
  await openEditor(page,r,kind);
  for (const key of ['prompt','run']) await one(page,r[key]);
  await setThinking(page,r);
  if (kind==='draw' && r.fileInput && await page.locator(r.fileInput).count()!==1) throw new Error('参考图上传控件不唯一。');
  if (kind==='draw' && r.uploadButton) await one(page,r.uploadButton);
  if ((!isAudio(kind) && await userTurns(page,r).count()) || await visible(page,r.results).count()) throw new Error('新建入口已有用户消息或结果。');
}

export class Studio {
  static submitIntervalMs=20_000;
  nextSubmit=new Map();

  async waitForSubmit(provider,deadline=Infinity) {
    const next=this.nextSubmit.get(provider);
    while(next>performance.now()) {
      const remaining=Math.ceil(next-performance.now());
      if(Date.now()+remaining>=deadline) return false;
      await sleep(remaining,undefined,{signal:this.stop.signal});
    }
    this.stop.signal.throwIfAborted();
    return true;
  }
  recordSubmit(provider) {
    this.nextSubmit.set(provider,performance.now()+Studio.submitIntervalMs);
  }

  constructor(root,config,open=launch,db) {
    this.slots=new TabSlots(db,(page,job,receipts,row)=>this.verifyRetirement(page,job,receipts,row),(page,job,baseline,opts)=>this.pristine(page,job,baseline,opts));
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
    if(!context.epoch) Object.assign(context,tabIdentity(context));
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
    await this.slots.guardClose(context);
    try {
      if (context.closeExternal) await context.closeExternal();
      else await context.close();
    } catch (error) {
      throw new Error('未能确认 Chrome 已退出，请检查窗口。',{cause:error});
    }
    this.forget(context);
    this.slots.db.releaseInstance(context.epoch);
    return {status:'closed'};
  }
  async close() {
    this.closed=true;
    this.stop.abort();
    const context=this.context;
    if(context) {
      await context.close();
      // 外接 Chrome 的 close 只断开客户端。托管 persistent context 才拥有进程。
      if(!context.closeExternal && context.browser && !context.browser()?.isConnected())
        this.slots.db.releaseInstance(context.epoch);
    }
  }
  async pristine(page,job,baseline,{allowUnrendered=false}={}) {
    const r=recipe(this.config,job.kind,JSON.parse(job.args),JSON.parse(job.plan));
    const plan=JSON.parse(job.plan);
    const bindings=optionBindings(r,plan.modelId);
    // 初始化失败时可能尚未应用请求值。只在确认选项仍为开页初值时回收。
    if(!baseline && Object.keys(bindings).length) return false;
    await verifySavedOptions(page,bindings,{},baseline);
    if(await hasNonSafeBlocker(page,r)) return false;
    const idle=!await visible(page,r.results).count()
      && (isAudio(job.kind) || !await userTurns(page,r).count())
      && (!r.busy || !await visible(page,r.busy).count())
      && (!r.attachments || !await visible(page,r.attachments).count());
    if(!idle) return false;
    const prompt=visible(page,r.prompt);
    const count=await prompt.count();
    if(count===1) return !norm(await controlValue(prompt,'提示词输入框'));
    return count===0 && allowUnrendered;
  }
  async verifyRetirement(page,job,receipts,row) {
    const args=JSON.parse(job.args);
    const r=recipe(this.config,job.kind,args,JSON.parse(job.plan));
    const plan=JSON.parse(job.plan);
    const {browserResult:proof,text:answer}=JSON.parse(job.result);
    const changed=()=>{throw new Error('原标签页内容已变化，未关闭。');};
    // A delayed draw save is accepted only when the caller supplies the ledger row.
    let url;
    const settled=async()=>{ url=page.url(); if(url!==proof.url && !(row && savedDraw(job,proof,r,row,url))) changed(); };
    await settled();
    await checkPage(page,r,true);
    const users=isAudio(job.kind)?null:userTurns(page,r);
    const results=visible(page,r.results);
    if(receipts) {
      if(receipts.length!==proof.resultIndex+1) changed();
      for(const [index,receipt] of receipts.slice(0,-1).entries()) {
        const user=users.nth(index),turn=results.nth(index);
        await mountTurn(users.shell(index),()=>userPromptReady(user));
        await mountTurn(turn,async()=>(await visible(turn,r.imageViewer?.image ?? 'img').count())===1);
        const prompts=await user.count(),images=await visible(turn,r.imageViewer?.image ?? 'img').count();
        if(prompts>1 || images>1 || (prompts && norm(await text(user))!==norm(JSON.parse(receipt.args).prompt)) ||
          (images && await imageProof(turn,r)!==JSON.parse(receipt.result).browserResult.imageKey)) changed();
      }
    }
    await verifyModel(page,r,job.kind);
    await verifySavedOptions(page,optionBindings(r,plan.modelId),plan.options,proof.optionSnapshot);
    if(r.thinkingLevel && !thinkingMatches(await text(await one(page,r.thinking)),r.thinkingLevel)) changed();
    if(await results.count()!==proof.resultIndex+1 || (r.busy && await visible(page,r.busy).count())
      || (r.attachments && await visible(page,r.attachments).count())) changed();
    const result=results.nth(proof.resultIndex);
    if(await visible(result,r.done).count()!==1) changed();
    const draft=norm(await controlValue(await one(page,r.prompt)));
    if(isAudio(job.kind)) {
      if(draft!==norm(args.prompt) || (await audioProof(result))?.key!==proof.audioKey) changed();
    } else {
      const lastUser=users.nth(proof.resultIndex);
      await mountTurn(users.shell(proof.resultIndex),()=>userPromptReady(lastUser));
      if(draft || await users.count()!==proof.resultIndex+1 || norm(await text(lastUser))!==norm(args.prompt)) changed();
      if(job.kind==='draw' ? await imageProof(result,r)!==proof.imageKey
        : norm(await text(r.output ? await one(result,r.output) : result))!==answer) changed();
    }
    await settled();
    return url;
  }
  async sessionPage(job,key,browserResult,r,owner) {
    const context=await this.browserContext();
    const url=browserResult ? (browserResult.resumable ? sessionUrl(browserResult.url,r) : studioUrl(browserResult.url).href) : r.newUrl;
    const {page,row}=await this.slots.acquire(context,job,key,browserResult,url,owner);
    const current=page.url();
    const opening=this.slots.candidate?.row.lease===row.lease;
    if(!opening && current!==url) {
      if(!savedDraw(job,browserResult,r,row,current)) throw new Error('会话标签页已被切换。');
      browserResult.url=current;
    }
    await page.bringToFront();
    if(page.url()!==(opening ? url : current)) {
      await checkPage(page,r);
      throw new Error('页面跳转到了不同的会话地址。');
    }
    return {context,page,row};
  }
  async saveArtifact(job,plan,r,context,page,result,audioKey) {
    const audio=isAudio(job.kind);
    const transparent=job.kind==='draw' && String(plan.options?.background).trim().toLowerCase()==='transparent';
    const action=(button,afterSave)=>transferResult(page,button,this.root,job.id,audio,plan.downloadTimeoutMs,this.stop.signal,transparent,afterSave,context,false,undefined,(job.kind==='tts' && /^wb-tts-[a-f0-9]{64}$/.test(job.id)) || (job.kind==='draw' && /^wb-draw-[a-f0-9]{64}$/.test(job.id)));
    if (audio) {
      const verify=async includeData=>{
        const media=await audioProof(result,includeData);
        if (!audioKey || media?.key!==audioKey) throw new Error('原标签页的音频已变化，停止下载。');
        return media.data;
      };
      const hasButton=await visible(result,r.download).count();
      const data=await verify(!hasButton);
      if (!hasButton && data) {
        const payload=data.slice(data.indexOf(',')+1).split('#',1)[0];
        const bytes=Buffer.from(payload,'base64');
        if (bytes.toString('base64')!==payload) throw new Error('音频编码不完整。');
        return action(bytes,()=>verify(false));
      }
      return action(await one(result,r.download),()=>verify(false));
    }
    return job.kind==='draw' ? imageViewer(page,result,r,action) : action(await one(result,r.download));
  }
  async inspectStudio(job,pending) {
    const args=JSON.parse(job.args),plan=JSON.parse(job.plan);
    const r=recipe(this.config,job.kind,args,plan);
    const context=await this.browserContext();
    const row=this.slots.db.tabs(context.epoch,job.kind).find(t=>t.job_id===job.id);
    if(!row || row.phase!=='bound' || row.lease!==pending.lease || row.target!==pending.tabId
      || context.epoch!==pending.epoch || row.session_key!==plan.sessionKey)
      throw new Error('无法确认原标签页绑定。');
    const page=await context.targetPage(row.target);
    if(!page || await context.pageId(page)!==row.target) throw new Error('原页面已变化，无法核实。');
    const url=page.url();
    if(url!==pending.url) {
      const firstSaved=job.kind==='draw' && pending.beforeResult===0 && pending.url===r.newUrl &&
        new URL(r.newUrl).pathname==='/prompts/new_chat' &&
        /^https:\/\/aistudio\.google\.com\/prompts\/[a-zA-Z0-9_-]{33}$/.test(url) &&
        sessionUrl(url,r)===url;
      if(firstSaved) {
        // The original lease and target were checked above; require the exact first prompt too.
        const users=userTurns(page,r);
        if(await users.count()!==1 || norm(await text(users.nth(0)))!==norm(args.prompt))
          throw new Error('原页面提示词或结果归属已变化。');
        await verifyModel(page,r,job.kind);
      } else {
        const previous=this.slots.db.latestSessionJob(job.kind,plan.sessionKey,args.session,job.id);
        const prior=previous?.state==='complete' && JSON.parse(previous.result).browserResult;
        if(pending.url!==r.newUrl || !savedDraw(job,prior,r,row,url)) throw new Error('原页面已变化，无法核实。');
        await verifyDrawSave(page,r,previous,prior,pending.beforeResult);
      }
    }
    const results=visible(page,r.results);
    const audio=isAudio(job.kind);
    const count=await results.count();
    if(!count || (count!==pending.beforeResult+1 && !(audio && count===pending.beforeResult)))
      throw new Error('无法确认唯一新增结果。');
    const result=results.nth(count-1);
    const model=expectedModel(r,job.kind);
    const output={model:model.label,modelId:model.id,session:args.session ?? null,resumable:false};
    const proof={url,epoch:pending.epoch,tabId:row.target,optionSnapshot:pending.optionSnapshot,
      resultIndex:count-1,resumable:false,output};
    if(audio) {
      const first=await audioProof(result);
      if(!first?.key || first.key===pending.oldAudioKey) throw new Error('没有可确认的新音频。');
      await sleep(400);
      const second=await audioProof(result);
      if(!second?.key || second.key!==first.key) throw new Error('音频仍在更新，请稍后再核对。');
      proof.audioKey=second.key;
    } else proof.imageKey=await imageProof(result,r);
    // 复用关闭前的只读核验，禁止处理弹窗、修改草稿或切换页面。
    await this.verifyRetirement(page,{...job,result:JSON.stringify({browserResult:proof})});
    return proof;
  }
  async retryDownload(job,args,plan,browserResult,stage) {
    const r=recipe(this.config,job.kind,args,plan);
    const key=plan.sessionKey ?? sessionKey(job.kind,args,plan.modelId);
    stage('browser');
    const {context,page,row}=await this.sessionPage(job,key,browserResult,r,job.id);
    await waitForReady(page,r,job.kind,this.stop.signal,true);
    await verifyModel(page,r,job.kind);
    const results=visible(page,r.results);
    const result=results.nth(browserResult.resultIndex);
    const prompt=await one(page,r.prompt,'提示词输入框');
    if (isAudio(job.kind)) {
      if (norm(await controlValue(prompt))!==norm(args.prompt) || (await audioProof(result))?.key!==browserResult.audioKey) {
        throw new Error('原标签页的音频已变化，无法安全补下载。');
      }
    } else {
      const users=userTurns(page,r);
      const userTurn=users.nth(browserResult.resultIndex);
      await mountTurn(users.shell(browserResult.resultIndex),()=>userPromptReady(userTurn));
      if (await users.count()!==browserResult.resultIndex+1 || await results.count()!==browserResult.resultIndex+1
        || norm(await text(userTurn))!==norm(args.prompt)) {
        throw new Error('原对话的图片归属已变化，无法安全补下载。');
      }
      if (await imageProof(result,r)!==browserResult.imageKey) throw new Error('本轮图片内容已变化，无法安全补下载。');
    }
    if (await visible(result,r.done).count()!==1 || (r.busy && await visible(page,r.busy).count())) throw new Error('本轮网页结果还未就绪。');
    if(await context.pageId(page)!==row.target || page.url()!==browserResult.url) throw new Error('原标签页已变化。');
    if(this.slots.candidate?.row.lease===row.lease && !row.legacy) this.slots.candidate.accepted=true;
    if(!row.legacy) this.slots.db.submitTab(row,job.id,true);
    stage('download');
    const file=await this.saveArtifact(job,plan,r,context,page,result,browserResult.audioKey);
    return {...browserResult.output,...file,browserResult:row.legacy?browserResult:{...browserResult,tabId:row.target,epoch:row.epoch}};
  }
  async inspectFlow(tool,input) {
    const r=flowRecipe(this.config,'flow_video',{});
    if(r.ui!=='google-flow') throw new Error('仅支持原生 Flow。');
    const context=await this.browserContext();
    const key='flow:'+r.url;
    const sameUrl=(a,b)=>a.replace(/\/$/,'')===b.replace(/\/$/,'');
    const existing=this.pages.get(key);
    const preflight=tool==='flow_preflight';
    if(preflight && existing && !existing.isClosed() && sameUrl(existing.url(),r.url))
      return inspectNative(existing,r,tool,input);
    const page=await context.newPage();
    try {
      await page.goto(r.url,{waitUntil:'domcontentloaded',timeout:60000});
      const result=await inspectNative(page,r,tool,input);
      const current=this.pages.get(key);
      if(preflight && this.context===context && (!current || current.isClosed())) this.pages.set(key,page);
      return result;
    } finally {
      if(this.pages.get(key)!==page && !page.isClosed()) await page.close().catch(()=>{});
    }
  }
  async runFlowJob(job,args,plan,markSubmitted,stage,confirmResult,recovery,recoveryFile) {
    const r=flowRecipe(this.config,job.kind,args,plan);
    if(recovery && r.ui!=='google-flow') throw new Error('仅可在原生 Flow 中恢复。');
    const frameNames=!recovery ? [args.start_frame,args.end_frame].filter(Boolean) : [];
    const uploaded=await uploadFiles(this.root,frameNames);
    let idx=0;
    const wrapFrame=(raw,suffix)=>raw && {...raw,name:matchesSha256Filename(raw)?raw.name:job.id+suffix+extname(raw.name)};
    const frame=!recovery && args.start_frame ? wrapFrame(uploaded[idx++],'') : undefined;
    const endFrame=!recovery && args.end_frame ? wrapFrame(uploaded[idx++],'-end') : undefined;
    const key='flow:'+r.url;
    let lastStage='browser';
    const trackStage=name=>{ lastStage=name; stage(name); };
    trackStage('browser');
    const context=await this.browserContext();
    let page=this.pages.get(key);
    if (!page || page.isClosed()) {
      // This map also owns non-resumable Studio chats and pending download evidence.
      // Never evict a different session merely to open the configured Flow project.
      page=await context.newPage(); this.pages.set(key,page);
    }
    try {
      await context.focusWindow?.();
      await page.bringToFront();
      if (page.url()!==r.url) await page.goto(r.url,{waitUntil:'domcontentloaded',timeout:60000});
      const result=await runFlow({confirmResult,recovery,page,r,kind:job.kind,args,plan,markSubmitted,stage:trackStage,signal:this.stop.signal,
        afterSubmit:()=>this.recordSubmit('Flow'),
        protect:()=>{if (context.preservePage) {context.preservePage(page);this.pages.delete(key);}},
        frame,endFrame,
        saveImage:button=>transferResult(page,button,this.root,job.id,false,plan.downloadTimeoutMs,this.stop.signal,false,null,context,false,{recoveryFile}),
        saveVideo:async(card,recipe)=>transferResult(page,r.ui==='google-flow'?card:await one(card,recipe.download),this.root,job.id,false,plan.downloadTimeoutMs,this.stop.signal,false,null,context,true,{recoveryFile}),
      });
      if (this.context===context && context.reclaimPage) {
        context.reclaimPage(page);this.pages.set(key,page);
      }
      return result;
    } catch (error) {
      if (!this.stop.signal.aborted) {
        const shot=await captureDebugScreenshot(this.root,page,job.id,lastStage,error);
        throw attachDebugShot(error,shot);
      }
      throw error;
    }
  }
  async run(job,args,plan,db,markSubmitted,stage,confirmResult) {
    if (flowKinds.includes(job.kind)) return this.runFlowJob(job,args,plan,markSubmitted,stage,confirmResult);
    stage('preflight');
    const r={...recipe(this.config,job.kind,args,plan),temporaryChat:plan.temporaryChat};
    const model=expectedModel(r,job.kind);
    const isDiscuss=job.kind==='discuss';
    const audio=isAudio(job.kind);
    const key=plan.sessionKey ?? sessionKey(job.kind,args,model.id);
    const previous=db.latestSessionJob(job.kind,key,args.session,job.id);
    if (previous && previous.state!=='complete') throw new Error('该会话存在未处理的任务；请先检查原编号或补下载。');
    if (previous && JSON.parse(previous.plan).modelId!==model.id) throw new Error('同一会话不能切换模型，请使用新的会话名。');
    const previousResult=previous && JSON.parse(previous.result);
    let prior=previousResult?.browserResult;
    const retired=prior?.retired===true && args.session===undefined && !prior.resumable;
    if(retired) prior=undefined;
    if (!prior && !retired && isDiscuss && previous) {
      const url=db.session(args.session);
      if (!url) throw new Error('原会话标签页已关闭，无法接续。请使用新的会话名。');
      prior={url,resumable:true};
    }
    let files=[];
    if (job.kind==='draw') {
      files=await uploadFiles(this.root,args.references ?? []);
      if(/^wb-draw-[a-f0-9]{64}$/.test(job.id)&&files.some(f=>!matchesSha256Filename(f)))throw new Error('首帧参考图与已确认内容指纹不符。');
      for (const id of args.reference_jobs ?? []) {
        const ref=db.get(id);
        const result=ref?.kind==='draw' && ref.state==='complete' && JSON.parse(ref.result);
        if (!result?.path || !['png','jpg','webp'].includes(result.format) || result.path!==join(this.root,'outputs',id+'.'+result.format)) throw new Error('参考任务没有可用的已完成图片。');
        files.push(...await uploadFiles(this.root,[basename(result.path)],'outputs'));
      }
      if (new Set(files.map(file=>file.name)).size!==files.length) throw new Error('参考图文件名重复。');
    }
    let lastStage='browser';
    const trackStage=name=>{ lastStage=name; stage(name); };
    trackStage('browser');
    const {context,page,row}=await this.sessionPage(job,key,prior,r,previous?.id);
    try {
      await waitForReady(page,r,job.kind,this.stop.signal,false,!prior);
      trackStage('prepare');
    await verifyModel(page,r,job.kind);
    await setThinking(page,r);
    await openEditor(page,r,job.kind,this.stop.signal);
    const users=audio ? null : userTurns(page,r);
    const results=visible(page,r.results);
    const prompt=await one(page,r.prompt,'提示词输入框');
    if(prior && job.kind==='draw') {
      const deadline=Date.now()+TIME,expected=prior.resultIndex+1;
      for(;;) {
        const uc=await users.count(),rc=await results.count();
        if(uc>expected || rc>expected || Date.now()>=deadline)
          throw new Error('原对话历史与已确认轮次不一致。');
        if(uc===expected && rc===expected && await users.nth(uc-1).count()===1 &&
          await visible(results.nth(rc-1),r.imageViewer?.image ?? 'img').count()===1) break;
        await sleep(120,undefined,{signal:this.stop.signal});
      }
    }
    const beforeUser=users ? await users.count() : 0;
    const beforeResult=await results.count();
    const previousPrompt=previous && norm(JSON.parse(previous.args).prompt);
    const oldAudio=audio && prior ? await audioProof(results.nth(prior.resultIndex)) : null;
    if (prior && audio) {
      if (norm(await controlValue(prompt))!==previousPrompt || oldAudio?.key!==prior.audioKey || beforeResult!==prior.resultIndex+1) {
        throw new Error('音频标签页已被改动，无法安全接续。');
      }
    } else if (prior) {
      if (beforeUser>=1) await mountTurn(users.shell(beforeUser-1),()=>userPromptReady(users.nth(beforeUser-1)));
      if (beforeUser<1 || beforeUser!==beforeResult || (prior.resultIndex!==undefined && beforeUser!==prior.resultIndex+1)
        || norm(await text(users.nth(beforeUser-1)))!==previousPrompt) throw new Error('原对话历史与已确认轮次不一致。');
    } else if (beforeUser || beforeResult) {
      throw new Error('新会话已有历史，无法安全提交。');
    }
    if(prior && job.kind==='draw' && await imageProof(results.nth(beforeResult-1),r)!==prior.imageKey)
      throw new Error('原对话图片与已确认轮次不一致。');
    const initialDraft=norm(await controlValue(prompt));
    const canReplace=audio && prior && initialDraft===previousPrompt;
    if (initialDraft && !canReplace) throw new Error('输入框已有草稿，未覆盖。');
    if (r.attachments && await visible(page,r.attachments).count()) throw new Error('页面已有附件。');
    const optionValues=plan.options ?? {};
    const bindings=optionBindings(r,model.id);
    if(this.slots.candidate) this.slots.candidate.baseline=await snapshotOptions(page,bindings);
    await applyOptions(page,bindings,optionValues);
    const expectedFiles=files.map(f=>f.name).sort();
    const initialUrl=page.url();
    let uploaded=false,filled=false,button,clickPoint=null,submissionUrl,tabId,optionSnapshot;
    try {
      if (files.length) {
        if ((!r.fileInput && !r.uploadButton) || !r.attachments) throw new Error('页面还没有校准参考图上传。');
        uploaded=true;
        if (r.uploadButton) {
          const button=await one(page,r.uploadButton,'参考图上传按钮');
          const [chooser]=await withSafeError(()=>Promise.all([page.waitForEvent('filechooser',{timeout:TIME}),button.click({timeout:TIME})]),'打开参考图文件选择器');
          await withSafeError(()=>chooser.setFiles(files,{timeout:TIME}),'选择参考图文件');
        } else {
          const input=page.locator(r.fileInput);
          if (await input.count()!==1) throw new Error('上传控件不唯一。');
          await withSafeError(()=>input.setInputFiles(files,{timeout:TIME}),'上传参考图文件');
        }
        const until=Date.now()+TIME;
        while (await visible(page,r.attachments).count()<files.length) {
          await checkPage(page,r);
          if (Date.now()>=until) throw new Error('参考图附件未在网页出现。');
          await sleep(100);
        }
      }
      if (norm(await controlValue(prompt,'提示词输入框'))!==initialDraft) throw new Error('提交准备期间草稿已改变。');
      filled=true;
      await withSafeError(()=>prompt.fill(args.prompt,{timeout:TIME}),'填写提示词');
      button=await waitForRun(page,r);
      if (prior && users) {
        // 仅允许上一轮已确认的历史重新出现，不接受未知的新轮次。
        const until=Date.now()+TIME;
        let stable=0;
        while (stable<2) {
          const uc=await users.count(),rc=await results.count();
          if (uc>beforeUser || rc>beforeResult || Date.now()>=until) throw new Error('提交前历史变化。');
          stable=uc===beforeUser && rc===beforeResult && !(r.busy && await visible(page,r.busy).count()) ? stable+1 : 0;
          if (stable<2) await sleep(200,undefined,{signal:this.stop.signal});
        }
      }
      await context.focusWindow?.();
      await page.bringToFront();
      if(r.submitMethod==='button') clickPoint=await withSafeError(()=>prepareClick(page,button,this.stop.signal),'移动鼠标到生成按钮');
      await verifyOptions(page,bindings,optionValues);
      optionSnapshot=await snapshotOptions(page,bindings);
      await checkPage(page,r);
      await verifyModel(page,r,job.kind);
      submissionUrl=page.url();
      if (submissionUrl!==(prior?.url ?? r.newUrl) && !savedDraw(job,prior,r,row,submissionUrl)) throw new Error('提交前会话发生跳转。');
      if (norm(await controlValue(prompt,'提示词输入框'))!==norm(args.prompt)) throw new Error('提交前提示词被改动。');
      if (r.attachments) {
        const labels=(await withSafeError(()=>visible(page,r.attachments).allInnerTexts(),'读取附件列表')).map(norm).sort();
        if (JSON.stringify(labels)!==JSON.stringify(expectedFiles)) throw new Error('网页附件与请求不一致。');
      }
      if(prior && users && (norm(await text(users.nth(beforeUser-1),'历史提示词'))!==previousPrompt ||
        (job.kind==='draw' && await imageProof(results.nth(beforeResult-1),r)!==prior.imageKey)))
        throw new Error('提交前历史变化。');
      if ((users && await users.count()!==beforeUser) || await results.count()!==beforeResult) throw new Error('提交前历史变化。');
      if (r.thinkingLevel && !thinkingMatches(await text(await one(page,r.thinking,'思考等级控件'),'思考等级'),r.thinkingLevel)) throw new Error('提交前思考级别发生变化。');
      if (!await withSafeError(()=>button.isEnabled({timeout:TIME}),'检查生成按钮状态')) throw new Error('生成按钮不可用，未发送提交快捷键或点击。');
      tabId=await context.pageId(page);
      if(tabId!==row.target || page.url()!==submissionUrl) throw new Error('原标签页身份已变化。');
    } catch (error) {
      const primary=wrapStepError(error,'生成前准备');
      if ((uploaded || filled) && !page.isClosed() && page.url()===initialUrl
        && (!users || await users.count()===beforeUser) && await results.count()===beforeResult) {
        try {
          await dismissSafeDialogs(page,r);
          if (filled && norm(await controlValue(prompt,'提示词输入框'))===norm(args.prompt)) {
            await withSafeError(()=>prompt.fill(initialDraft,{timeout:TIME}),'清空本轮草稿');
          }
          if (uploaded && r.attachmentRemove) {
            const labels=(await withSafeError(()=>visible(page,r.attachments).allInnerTexts(),'读取待清理附件列表')).map(norm).sort();
            if (labels.length && new Set(labels).size===labels.length && labels.every(name=>expectedFiles.includes(name))) {
              const controls=visible(page,r.attachmentRemove);
              for (let count=labels.length; count>0 && await controls.count()===count; count--) {
                await clickControl(controls.first(),'移除附件按钮');
              }
            }
          }
        } catch (cleanupError) {
          const reason=wrapStepError(cleanupError,'清理草稿或附件').message;
          const message=`${primary.message}（且本轮草稿或附件清理失败：${reason}）`;
          const options={cause:new AggregateError([error,cleanupError])};
          if(primary instanceof ProviderError) throw new ProviderError(primary.code,message,options);
          throw new Error(message,options);
        }
      }
      throw primary;
    }
    const pending=isDiscuss ? undefined : {url:submissionUrl,epoch:row.epoch,tabId,lease:row.lease,
      beforeResult,oldAudioKey:oldAudio?.key,optionSnapshot};
    markSubmitted(undefined,row,pending);
    trackStage('generate');
    let generationError,deniedAt,rerunAt;
    const denied=new ProviderError('MODEL_ACCESS_DENIED','模型请求被拒绝，请检查当前账号和项目权限。');
    const onResponse=response=>{
      if (![401,403,429].includes(response.status())) return;
      const url=new URL(response.url());
      if (url.hostname!=='alkalimakersuite-pa.clients6.google.com' || !/\.MakerSuiteService\/(?:Stream)?Generate(?:Content|Speech|Music)$/i.test(url.pathname)) return;
      if (response.status()===429) generationError=new ProviderError('RATE_LIMITED','AI Studio 显示配额或速率限制。');
      else {
        generationError ??= denied;
        deniedAt ??= Date.now();
      }
    };
    page.on?.('response',onResponse);
    try {
      try {
        if (r.submitMethod==='button') await withSafeError(()=>humanSubmitClick(page,button,clickPoint,this.stop.signal),'点击生成按钮');
        else await withSafeError(()=>prompt.press('ControlOrMeta+Enter',{timeout:TIME}),'发送提交快捷键');
      } finally { this.recordSubmit('AI Studio'); }
      const deadline=Date.now()+plan.timeoutMs;
      const startDeadline=Math.min(deadline,Date.now()+15000);
      let started=false,lastAnswer,stableSince;
      while (Date.now()<deadline) {
        // HTTP 拒绝本身不允许重试，留出时间等当前轮的网页错误落定。
        if (generationError && (generationError!==denied || !r.resultError || Date.now()-deniedAt>=3000)) {
          // 迟到的拒绝不得覆盖已经完成的新音频。
          const count=await results.count();
          if (['RATE_LIMITED','QUOTA_OR_RATE_LIMIT'].includes(generationError.code) || !audio || count!==beforeResult+1 || !await visible(results.nth(count-1),r.done).count()) throw generationError;
          generationError=null;
        }
        await checkPage(page,r);
        if (!generationError) {
          const toast=await readErrorToast(page);
          if (toast) {
            if (/quota|rate limit|resource exhausted/i.test(toast)) generationError=new ProviderError('QUOTA_OR_RATE_LIMIT','AI Studio 显示配额或速率限制。');
            else if (/unusual activity/i.test(toast)) generationError=new ProviderError('UNUSUAL_ACTIVITY','AI Studio 检测到异常活动，已暂停生成。');
            else if (/permission denied|not authorized|access denied/i.test(toast)) {
              generationError=denied;
              deniedAt ??= Date.now();
            }
          }
        }
        const current=page.url();
        if ((prior || audio) && current!==submissionUrl) {
          if(submissionUrl!==r.newUrl || !savedDraw(job,prior,r,row,current))
            throw new Error('生成期间发生了会话跳转。');
          await verifyDrawSave(page,r,previous,prior,beforeResult,{allowPendingResult:true});
          submissionUrl=current;
        }
        const uc=users ? await users.count() : 0;
        const rc=await results.count();
        const busy=r.busy && await visible(page,r.busy).count();
        if (busy || rc!==beforeResult || (users && uc!==beforeUser)) started=true;
        if (uc>beforeUser+1 || rc>beforeResult+1) throw new Error('网页新增了多条消息或结果；无法安全确定归属。');
        const index=audio ? rc-1 : beforeResult;
        if (index>=0 && (audio || (uc===beforeUser+1 && rc===beforeResult+1))) {
          const result=results.nth(index);
          if (users && norm(await text(users.nth(beforeUser)))!==norm(args.prompt)) throw new Error('最新用户消息与请求不一致。');
          if (r.resultError && await visible(result,r.resultError).count()) {
            const detail=await text(visible(result,r.resultError).first());
            if (/quota|rate limit|resource exhausted/i.test(detail)) throw new ProviderError('QUOTA_OR_RATE_LIMIT','AI Studio 显示配额或速率限制。');
            if (/unusual activity/i.test(detail)) throw new ProviderError('UNUSUAL_ACTIVITY','AI Studio 检测到异常活动，已暂停生成。');
            const rerun=visible(result,'button[name="rerun-button"]');
            if (/^(?:error\s+)?permission denied(?:[.\s]|$)/i.test(detail.trim())) {
              // 首次提交和重跑共用一个截止时间。绝不在恢复任务时重新进入此路径。
              if (rerunAt) {
                if (Date.now()-rerunAt>=750) throw denied;
                await sleep(100,undefined,{signal:this.stop.signal});
                continue;
              }
              if (busy || rc!==beforeResult+1 || await rerun.count()!==1 ||
                await visible(result,r.done).count() || !await rerun.isEnabled({timeout:TIME})) throw denied;
              const target=await rerun.elementHandle({timeout:TIME});
              let guard;
              try {
                if(!await this.waitForSubmit('AI Studio',deadline) || Date.now()>=deadline ||
                  (generationError && generationError!==denied) || !await target.evaluate(node=>node.isConnected))
                  throw generationError || denied;
                await page.bringToFront();
                await target.click({trial:true,steps:10,timeout:Math.max(1,Math.min(TIME,deadline-Date.now()))});
                // Playwright 点击期间仍可能等待布局稳定。仅拦截本次按钮上已过时的点击。
                guard=await result.evaluateHandle((turn,button)=>{
                  const original=turn.innerText,url=location.href;
                  let blocked=false;
                  const check=event=>{
                    if(!button.contains(event.target)) return;
                    if(!blocked && turn.contains(button) && location.href===url &&
                      turn.innerText===original && !turn.querySelector('img,audio,video,canvas')) return;
                    blocked=true;
                    event.preventDefault();
                    event.stopImmediatePropagation();
                  };
                  const events=['pointerdown','mousedown','click'];
                  for(const type of events) window.addEventListener(type,check,true);
                  return {remove(){
                    for(const type of events) window.removeEventListener(type,check,true);
                    return blocked;
                  }};
                },target);
                await verifyModel(page,r,job.kind);
                await checkPage(page,r);
                if (isDiscuss && !r.output) throw denied;
                const content=result.locator(r.output || 'ms-text-chunk');
                if (await context.pageId(page)!==tabId || page.url()!==submissionUrl ||
                  await results.count()!==rc || (users && (await users.count()!==uc ||
                    norm(await text(users.nth(beforeUser)))!==norm(args.prompt))) ||
                  norm(await controlValue(prompt))!==(audio?norm(args.prompt):'') ||
                  (r.busy && await visible(page,r.busy).count()) ||
                  await visible(result,r.done).count() || await visible(result,r.resultError).count()!==1 ||
                  await text(visible(result,r.resultError))!==detail || await rerun.count()!==1 ||
                  (await content.allTextContents()).some(value=>norm(value)) ||
                  await result.locator('img,audio,video,canvas').count() ||
                  (r.imageViewer?.image && await result.locator(r.imageViewer.image).count()) ||
                  !await rerun.evaluate((node,original)=>node===original,target) ||
                  (generationError && generationError!==denied) || Date.now()>=deadline) throw generationError || denied;
                this.stop.signal.throwIfAborted();
                db.markRerun(row,job.id);
                rerunAt=Date.now();
                generationError=deniedAt=undefined;
                if(rerunAt>=deadline) throw denied;
                try { await target.click({steps:10,timeout:Math.min(TIME,deadline-rerunAt)}); }
                finally { this.recordSubmit('AI Studio'); }
              } finally {
                await target.dispose();
                if(guard) {
                  const blocked=await guard.evaluate(state=>state.remove());
                  await guard.dispose();
                  if(blocked) throw new Error('重跑前本轮结果已变化，请核对原页。');
                }
              }
              continue;
            }
            if (/permission denied|not authorized|access denied/i.test(detail)) throw denied;
            if (!busy && await rerun.count()===1 && !await visible(result,r.done).count()) {
              if (generationError) throw generationError;
              throw new Error('AI Studio 返回生成错误，请核对原任务，勿重复提交。');
            }
          }
          if (!busy && await visible(result,r.done).count()===1) {
            const media=audio ? await audioProof(result) : null;
            if (media && media.key!==oldAudio?.key) started=true;
            if (!audio || (media && media.key!==oldAudio?.key)) {
              await verifyModel(page,r,job.kind);
              if (audio && norm(await controlValue(prompt))!==norm(args.prompt)) throw new Error('音频编辑器内容与本次请求不一致。');
              const url=studioUrl(page.url()).href;
              const resumable=!audio && new URL(url).pathname!==new URL(r.newUrl).pathname;
              if (resumable) sessionUrl(url,r);
              if (!resumable && !audio && !r.temporaryChat && isDiscuss) throw new Error('Google 未显示可恢复的独立对话地址。');
              const output={model:model.label,modelId:model.id,session:args.session ?? null,resumable};
              const browserResult={url,tabId,epoch:row.epoch,optionSnapshot,resultIndex:index,resumable,audioKey:media?.key,output};
              if (job.kind==='draw') browserResult.imageKey=await imageProof(result,r);
              if (isDiscuss) {
                const value=norm(await text(r.output ? await one(result,r.output) : result));
                // 真站可能在正文流式渲染结束前就显示评价按钮。
                if (value!==lastAnswer) {
                  lastAnswer=value;
                  stableSince=Date.now();
                }
                if (!value || Date.now()-stableSince<1000) {
                  await sleep(250,undefined,{signal:this.stop.signal});
                  continue;
                }
                const thinking=r.thinkingLevel ? {thinkingLevel:thinkingLabels[r.thinkingLevel][0]} : {};
                if (resumable) db.saveSession(args.session,url);
                return {...output,text:value,...thinking,browserResult};
              }
              if(prior && job.kind==='draw' && (url!==submissionUrl || page.url()!==submissionUrl))
                throw new Error('确认图片时会话地址已变化。');
              confirmResult(browserResult);
              trackStage('download');
              return {...output,...await this.saveArtifact(job,plan,r,context,page,result,browserResult.audioKey),browserResult};
            }
          }
        }
        lastAnswer=undefined;
        if (!started && Date.now()>=startDeadline) throw new Error('未观察到网页开始生成；请核对原标签页，勿重复提交。');
        await sleep(250,undefined,{signal:this.stop.signal});
      }
      throw new Error('提交后等候超时；请在网页核对，勿重复提交。');
    } finally {
      page.off?.('response',onResponse);
    }
    } catch (error) {
      if (!this.stop.signal.aborted) {
        const shot=await captureDebugScreenshot(this.root,page,job.id,lastStage,error);
        throw attachDebugShot(error,shot);
      }
      throw error;
    }
  }
}
