import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const root = resolve(process.env.STUDIO_HOME || '.studio');
export const configPath = resolve(process.env.STUDIO_CONFIG || 'studio.json');
export const origin = 'https://aistudio.google.com';
export const studioUrl = (value) => {
  const url = new URL(value);
  if (url.origin !== origin || url.username || url.password) throw new Error('不是受信的 AI Studio 页面。');
  return url;
};
export function readConfig() { return JSON.parse(readFileSync(configPath,'utf8')); }
const models = {
  'gemini-4-carbon':'Gemini 4 Carbon',
  'gemini-4-neon':'Gemini 4 Neon',
  'gemini-nano-banana-3':'Nano Banana 3',
  'gemini-3.8-flash-tts':'Gemini 3.8 Flash TTS',
  'lyria-3-clip-preview':'Lyria 3 Clip Preview'
};
const defaults={discuss:'gemini-4-carbon',draw:'gemini-nano-banana-3',tts:'gemini-3.8-flash-tts',lyria:'lyria-3-clip-preview'};
export const isAudio=(kind)=>kind==='tts'||kind==='lyria';
export function expectedModel(recipe,kind) {
  const id=kind==='discuss' ? (recipe?.modelId ?? defaults.discuss) : defaults[kind];
  if (kind==='discuss' && id!=='gemini-4-carbon' && id!=='gemini-4-neon') throw new Error('不支持此对话模型。');
  return {id,label:models[id]};
}
export function localChrome(value) {
  if (value===undefined) return undefined;
  if (typeof value!=='string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(value)) throw new Error('chromeEndpoint 必须是带端口的本机 HTTP 地址。');
  const url=URL.parse(value);
  if (!url || Number(value.match(/:(\d+)\/?$/)[1])>65535) throw new Error('Chrome 调试端口无效。');
  return url.href;
}
export function recipe(config, kind) {
  const r = config[kind];
  if (config.downloadTimeoutMs!==undefined && (!Number.isInteger(config.downloadTimeoutMs) || config.downloadTimeoutMs<1 || config.downloadTimeoutMs>2_147_483_647)) throw new Error('downloadTimeoutMs 必须是有效的正整数毫秒数。');
  if (!r || r.calibrated !== true) throw new Error('此页面尚未校准；请看 README。');
  studioUrl(r.newUrl);
  for (const k of ['model','prompt','run','results','done',...(isAudio(kind)?['opener']:['users'])]) {
    if (typeof r[k] !== 'string' || !r[k].trim()) throw new Error('未配置页面定位：'+k);
  }
  if (kind!=='discuss' && !r.download) throw new Error('未配置结果内的下载按钮。');
  expectedModel(r,kind);
  if (r.temporaryChat!==undefined && typeof r.temporaryChat!=='boolean') throw new Error('temporaryChat 必须是布尔值。');
  if (kind === 'discuss' && (typeof r.sessionPath !== 'string' || !r.sessionPath.startsWith('^') || !r.sessionPath.endsWith('$'))) throw new Error('对话页面需要限定保存地址的正则。');
  if (r.thinkingLevel!==undefined && (r.thinkingLevel!=='High' || typeof r.thinking!=='string' || !r.thinking.trim())) throw new Error('High 思考需要配置思考级别控件。');
  return r;
}
