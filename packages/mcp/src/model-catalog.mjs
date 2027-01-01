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
export const modelIds=kind=>Object.keys(modelProfiles[kind] ?? {});
export const thinkingLevels=['low','medium','high','xhigh'];
export function expectedModel(recipe,kind) {
  const id=recipe?.modelId ?? defaults[kind];
  const profiles=modelProfiles[kind];
  if (typeof id!=='string' || !profiles || !Object.hasOwn(profiles,id)) throw new Error('不支持此工具配置的模型。');
  return {id,label:profiles[id]};
}

export const flowKinds=['flow_image','flow_video','flow_trim'];
