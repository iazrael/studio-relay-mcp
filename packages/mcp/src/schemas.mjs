import {z} from 'zod';
import {modelIds,thinkingLevels,flowKinds} from './model-catalog.mjs';

export const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
const prompt=z.string().min(1).max(30000).refine(s=>Boolean(s.trim()),'输入不能为空。');
const model=kind=>z.enum(modelIds(kind)).optional();
const inputFilename=z.string().min(1).max(200).refine(s=>![/[\/\\\0]/,/^\./].some(re=>re.test(s)));
const refs=z.array(inputFilename)
  .max(4).refine(names=>new Set(names).size===names.length).default([]);
const optionScalar=z.union([z.string().max(30000),z.number().finite(),z.boolean()]);
const optionsField=z.record(z.string().regex(/^[a-z][a-z0-9_]{0,47}$/),optionScalar).refine(x=>Object.keys(x).length<=32).optional();
const effective=z.object({
  modelId:z.string(),
  thinkingLevel:z.string().nullable(),
  timeoutMs:z.number().int(),
  downloadTimeoutMs:z.number().int(),
  temporaryChat:z.boolean(),
  options:z.record(z.string(),optionScalar),
});
export const tools=['discuss','draw','tts','lyria',...flowKinds];
export const jobOutput=z.object({
  job_id:id, kind:z.enum(tools),
  status:z.enum(['queued','preparing','submitted','complete','blocked','uncertain','paused']),
  pause_reason:z.literal('tab_capacity').optional(),
  blocking_request_ids:z.array(z.string()).optional(),
  resume_action:z.enum(['submit_same_request','job_retry_download']).optional(),
  effective, download_retryable:z.boolean().optional(), result:z.record(z.string(),z.unknown()).optional(), error:z.string().optional(),
});

export const definitions={
  flow_image:['在原生 Flow 用 Nano Banana 3 生图。character 填已有角色名（省略 @），previous_request_id 引用同项目成功图片并继承角色。',z.strictObject({
    request_id:id,prompt,aspect_ratio:z.enum(['9:16','16:9','1:1']),
    character:z.string().trim().min(1).max(100).regex(/^[^@\x00-\x1f]+$/).optional(),
    previous_request_id:id.optional(),
  })],
  flow_video:['在已校准的 Google Flow 项目生成并下载一个视频；画幅、模型和时长必须在网页读回。',z.strictObject({
    request_id:id,prompt,model:z.string().trim().min(1).max(100),
    aspect_ratio:z.enum(['9:16','16:9']),duration_seconds:z.number().int().min(3).max(15),
    resolution:z.string().trim().min(1).max(40).optional(),
    start_frame:inputFilename.optional(),end_frame:inputFilename.optional(),
    track_result:z.boolean().optional().describe("追加唯一引用标记到提示词，允许恢复未确认的生成。"),
  })],
  flow_trim:['在已校准的 Flow Scenebuilder 裁剪指定片段（源片相对秒数），不重新生成。',z.strictObject({
    request_id:id,clip_id:z.string().min(1).max(200),
    start_seconds:z.number().finite().min(0),end_seconds:z.number().finite().positive(),
  })],
  discuss:['默认 Neon。同一会话接续；切换模型请使用新会话名。',z.strictObject({
    request_id:id,session:id,prompt,model:model('discuss'),thinking_level:z.enum(thinkingLevels).optional(),options:optionsField,
  })],
  draw:['在 AI Studio 网页生成并下载图片。同名会话接续。参考图可用 inputs 文件名或已完成的生图编号。',z.strictObject({
    request_id:id,session:id.optional(),prompt,model:model('draw'),references:refs,reference_jobs:z.array(id).max(4).optional(),options:optionsField,
  })],
  tts:['在 AI Studio 网页生成单人朗读音频。',z.strictObject({
    request_id:id,session:id.optional(),text:prompt,model:model('tts'),options:optionsField,
  })],
  lyria:['在 AI Studio 网页生成并下载音乐，默认 Lyria 3.5。',z.strictObject({
    request_id:id,session:id.optional(),prompt,model:model('lyria'),options:optionsField,
  })],
};
export const studioInputs=Object.fromEntries(['tts','lyria','draw'].map(kind=>[kind,definitions[kind][1]]));
export const flowInput=definitions.flow_video[1];
