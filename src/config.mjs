import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flowKinds, flowPlan } from './flow.mjs';
import { resolveOptions } from './options.mjs';

export const root = resolve(process.env.STUDIO_HOME || '.studio');
export const configPath = resolve(process.env.STUDIO_CONFIG || 'studio.json');
export const manualChromeProfile = 'chrome-manual';
export const origin = 'https://aistudio.google.com';
export const studioUrl = (value) => {
  const url = new URL(value);
  if (url.origin !== origin || url.username || url.password) throw new Error('不是受信的 AI Studio 页面。');
  return url;
};
export function readConfig() { return JSON.parse(readFileSync(configPath,'utf8')); }
const modelProfiles = {
  discuss: {
    'gemini-4-carbon':'Gemini 4 Carbon',
    'gemini-4-neon':'Gemini 4 Neon',
  },
  draw: {'gemini-nano-banana-3':'Nano Banana 3'},
  tts: {'gemini-3.8-flash-tts':'Gemini 3.8 Flash TTS'},
  lyria: {
    'lyria-3.5':'Lyria 3.5',
    'lyria-3-clip-preview':'Lyria 3 Clip Preview',
  },
};
const defaults={discuss:'gemini-4-neon',draw:'gemini-nano-banana-3',tts:'gemini-3.8-flash-tts',lyria:'lyria-3.5'};
const localizedControls={
  'button[aria-label="Download"]':'button.download-button, button[aria-label="Download"]',
  'button[aria-label="Close"]':'button.close-button, button[aria-label="Close"]',
};
const localizeControl=selector=>typeof selector==='string' ? (localizedControls[selector.trim()] ?? selector) : selector;
export const modelIds=kind=>Object.keys(modelProfiles[kind] ?? {});
export const thinkingLevels=['low','medium','high','xhigh'];
export const thinkingLabels={
  low:['Low'],medium:['Medium'],high:['High'],xhigh:['XHigh','X-High','Extra High']
};
export const isAudio=(kind)=>kind==='tts'||kind==='lyria';
export function expectedModel(recipe,kind) {
  const id=recipe?.modelId ?? defaults[kind];
  const profiles=modelProfiles[kind];
  if (typeof id!=='string' || !profiles || !Object.hasOwn(profiles,id)) throw new Error('不支持此工具配置的模型。');
  return {id,label:profiles[id]};
}
export function sessionKey(kind,args,modelId) {
  return kind+':'+(args.session===undefined?'model:'+modelId:'named:'+args.session);
}
export function generationTimeout(config,r,kind) {
  const normal=config.timeoutMs ?? 240000;
  // The full-song model can take longer than the old 30-second clip.
  return r.timeoutMs ?? (kind==='lyria' && expectedModel(r,kind).id==='lyria-3.5' ? Math.max(normal,480000) : normal);
}
export function localChrome(value) {
  if (value===undefined) return undefined;
  if (typeof value!=='string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(value)) throw new Error('chromeEndpoint 必须是带端口的本机 HTTP 地址。');
  const url=URL.parse(value);
  if (!url || Number(value.match(/:(\d+)\/?$/)[1])>65535) throw new Error('Chrome 调试端口无效。');
  return url.href;
}
export function recipe(config, kind, args={}, plan) {
  const settings=config[kind];
  if (!settings || settings.calibrated!==true) throw new Error('此页面尚未校准；请看 README。');
  const r={...settings,...(plan ? {modelId:plan.modelId} : args.model ? {modelId:args.model} : {})};
  if (kind==='discuss') {
    const value=plan ? plan.thinkingLevel ?? undefined : args.thinking_level ?? r.thinkingLevel ?? (r.thinking?'high':undefined);
    delete r.thinkingLevel;
    if (value!==undefined) {
      if (typeof value!=='string' || !thinkingLevels.includes(value.toLowerCase())) throw new Error('不支持该思考等级。');
      if (typeof r.thinking!=='string' || !r.thinking.trim()) throw new Error('请先校准思考等级控件，再指定思考等级。');
      r.thinkingLevel=value.toLowerCase();
    }
  }
  if (config.downloadTimeoutMs!==undefined && (!Number.isInteger(config.downloadTimeoutMs) || config.downloadTimeoutMs<1 || config.downloadTimeoutMs>2_147_483_647)) throw new Error('downloadTimeoutMs 必须是有效的正整数毫秒数。');
  const url=studioUrl(r.newUrl);
  for (const timeout of [config.timeoutMs,r.timeoutMs]) {
    if (timeout!==undefined && (!Number.isInteger(timeout) || timeout<1 || timeout>2_147_483_647)) throw new Error('timeoutMs 必须是有效的正整数毫秒数。');
  }
  for (const k of ['model','prompt','run','results','done',...(isAudio(kind)?['opener']:['users'])]) {
    if (typeof r[k] !== 'string' || !r[k].trim()) throw new Error('未配置页面定位：'+k);
  }
  if (kind==='draw') {
    r.sessionPath ??= '^/prompts/[^/]+$';
    if (url.pathname==='/prompts/new_chat') {
      if (r.fileInput===undefined && r.uploadButton===undefined && r.attachments===undefined) {
        r.fileInput='input[data-test-upload-file-input]';
        r.attachments='ms-prompt-box .composer-attachments-shelf ms-prompt-media span.name';
        r.attachmentsBusy='ms-prompt-box .composer-attachments-shelf [data-test-id="status"]:has-text("Loading")';
        r.attachmentRemove='ms-prompt-box .composer-attachments-shelf ms-prompt-media button[aria-label="Remove media"]';
      }
      r.imageViewer ??= {
        image:'img.loaded-image',
        dialog:'mat-dialog-container:has(img.main-media-item)',
        download:'button.download-button, button[aria-label="Download"]',
        close:'button.close-button, button[aria-label="Close"]',
      };
    }
    if (r.imageViewer && !['image','dialog','download','close'].every(k=>typeof r.imageViewer[k]==='string' && r.imageViewer[k].trim())) throw new Error('图片查看器需要校准图片、弹窗、下载和关闭控件。');
    if (r.imageViewer) {
      r.imageViewer={...r.imageViewer,download:localizeControl(r.imageViewer.download),close:localizeControl(r.imageViewer.close)};
    }
  }
  r.done=localizeControl(r.done);
  if (r.download) r.download=localizeControl(r.download);
  if (kind!=='discuss' && !r.download && !r.imageViewer) throw new Error('未配置结果内的下载按钮。');
  const model=expectedModel(r,kind);
  if (r.temporaryChat!==undefined && typeof r.temporaryChat!=='boolean') throw new Error('temporaryChat 必须是布尔值。');
  if (!isAudio(kind) && (typeof r.sessionPath !== 'string' || !r.sessionPath.startsWith('^') || !r.sessionPath.endsWith('$'))) throw new Error('对话页面需要限定保存地址的正则。');
  if (kind==='discuss' || kind==='lyria' || args.model || settings.modelId) {
    // Apply defaults to older configs too; explicit pins and per-call choices win.
    url.searchParams.set('model',model.id);
  }
  if (isAudio(kind)) r.busy ??= 'button.ctrl-enter-submits:has-text("Stop")';
  if (r.submitMethod!==undefined && !['button','shortcut'].includes(r.submitMethod)) throw new Error('生成提交方式无效。');
  return {...r,newUrl:plan?.newUrl ?? url.href,submitMethod:r.submitMethod ?? 'button'};
}


// Validate at submission and snapshot execution choices, not browser credentials.
export function resolveJobPlan(config, kind, args) {
  if (flowKinds.includes(kind)) return flowPlan(config,kind,args);
  const r=recipe(config,kind,args);
  const model=expectedModel(r,kind);
  const refs=args.reference_jobs ?? [];
  if (refs.length+(args.references?.length ?? 0)>4 || new Set(refs).size!==refs.length || refs.includes(args.request_id)) throw new Error('参考图最多四张，且不能重复或引用当前任务。');
  const options=resolveOptions(r,model.id,args.options);
  if (kind==='draw' && String(options.background).trim().toLowerCase()==='transparent' &&
      options.output_format!==undefined && !['png','auto'].includes(String(options.output_format).trim().toLowerCase())) {
    throw new Error('透明背景验收要求 PNG，请选择 PNG，或让网页自动选择输出格式。');
  }
  return {
    modelId:model.id,
    sessionKey:sessionKey(kind,args,model.id),
    thinkingLevel:r.thinkingLevel ?? null,
    options,
    newUrl:r.newUrl,
    timeoutMs:generationTimeout(config,r,kind),
    downloadTimeoutMs:config.downloadTimeoutMs ?? 90000,
    temporaryChat:r.temporaryChat===true,
  };
}
