// A slice's in/out are local seconds on its parent shot, not project timestamps.
// No paths or extra IDs originate in the edit payload. Shot order stays in doc.shots.
const span = x => Number.isFinite(x?.start) && Number.isFinite(x?.end) && x.start >= 0 && x.end > x.start;
const sec = n => Math.round(n * 1e6) / 1e6;
const own = (obj,k) => Object.prototype.hasOwnProperty.call(obj,k);
const get = (obj,k) => obj && own(obj,k) ? obj[k] : undefined;
const fail = m => { throw new Error(m); };
const plain = x => x && typeof x === 'object' && !Array.isArray(x) && [Object.prototype, null].includes(Object.getPrototypeOf(x));
const fields = (x, list) => {if (!plain(x) || Object.keys(x).some(k => !list.includes(k))) fail('时间轴包含未知字段');};
const indexObject = x => { if(!plain(x) || Object.keys(x).length > 4096) fail('时间轴条目无效或过多'); };
// Plain data only. No executable styles, host paths or renderer filters enter the draft.
export const CUE_BASELINES = Object.freeze({top:360,middle:960,bottom:1615});
export const CUE_COLORS = Object.freeze({white:'#ffffff',cream:'#fff1ce',yellow:'#ffe76a'});
const roles = ['voice','bgm','sfx'];
const validId = v => typeof v==='string' && /^[A-Za-z0-9_-]{1,80}$/.test(v);
const bounded = (v,lo,hi,msg) => Number.isFinite(v) && v>=lo && v<=hi ? v : fail(msg);
const list = (v,max) => Array.isArray(v) && v.length<=max ? v : fail('时间轴条目无效或过多');
function authoredTracks(raw) {
  fields(raw,['cues','audioClips','replaceLegacy','narrationText']);
  const out={}, seen=new Set();
  function unique(id){if(!validId(id)||seen.has(id))fail('时间轴标识无效或重复');seen.add(id);return id;}
  if(own(raw,'cues')){
    out.cues=list(raw.cues,512).map(c=>{
      fields(c,['id','text','start','end','style','position']);
      const id=unique(c.id);
      if(typeof c.text!=='string'||!c.text.trim()||c.text.length>400||/[{}\\\x00-\x1f\x7f]/u.test(c.text))fail('字幕不能为空、过长或包含控制字符');
      const start=Math.round(bounded(c.start,0,86400,'字幕起点无效')*100)/100;
      const end=Math.round(bounded(c.end,0,86400,'字幕终点无效')*100)/100;
      if(end<=start)fail('字幕应至少持续 0.01 秒');
      const style=c.style===undefined?{}:c.style;fields(style,['size','color']);
      const size=style.size===undefined?86:style.size,color=style.color===undefined?'white':style.color;
      const position=c.position===undefined?'bottom':c.position;
      if(!Number.isInteger(size)||size<42||size>120||typeof color!=='string'||!own(CUE_COLORS,color)||typeof position!=='string'||!own(CUE_BASELINES,position))fail('字幕样式无效');
      return {id,text:c.text,start,end,style:{size,color},position};
    }).sort((a,b)=>a.start-b.start);
    if(out.cues.some((c,i)=>i>0 && c.start<out.cues[i-1].end))fail('同一字幕轨的字幕不能重叠');
  }
  if(own(raw,'replaceLegacy')){
    const r=list(raw.replaceLegacy,2);
    if(new Set(r).size!==r.length||r.some(k=>!['voice','bgm'].includes(k)))fail('原有音轨替换范围无效');
    out.replaceLegacy=['voice','bgm'].filter(k=>r.includes(k));
  }
  if(own(raw,'audioClips')){
    out.audioClips=list(raw.audioClips,64).map(c=>{
      fields(c,['id','role','assetId','start','sourceIn','sourceOut','gainDb','fadeIn','fadeOut']);
      const id=unique(c.id);
      if(!roles.includes(c.role)||typeof c.assetId!=='string'||!/^[A-Za-z0-9_-]{1,512}$/.test(c.assetId))fail('音轨角色或素材编号无效');
      const time=(v)=>sec(bounded(v,0,86400,'音频时间范围无效'));
      const start=time(c.start),sourceIn=time(c.sourceIn),sourceOut=time(c.sourceOut),duration=sec(sourceOut-sourceIn);
      const gainDb=bounded(c.gainDb===undefined?0:c.gainDb,-60,0,'音量应在 -60 到 0 dB 之间');
      const fadeIn=time(c.fadeIn===undefined?0:c.fadeIn),fadeOut=time(c.fadeOut===undefined?0:c.fadeOut);
      if(duration<.01||start+duration>86400||sec(fadeIn+fadeOut)>duration)fail('音频源区间或淡入淡出长度无效');
      return {id,role:c.role,assetId:c.assetId,start,sourceIn,sourceOut,gainDb,fadeIn,fadeOut};
    });
  }
  if(own(raw,'narrationText')){
    if(typeof raw.narrationText!=='string'||raw.narrationText.length>16000)fail('旁白文本过长或无效');
    out.narrationText=raw.narrationText;
  }
  return out;
}

// Both players and the exporter consume this same projection. The catalog is supplied
// by the server, never reconstructed from an opaque ID sent by the editor.
export function resolveAuthoredTracks(authored,assets=[]) {
  const items=authored?.audioClips??[];
  const catalog=new Map();
  if(items.length)for(const a of assets instanceof Map?assets.values():assets){
    if(a.kind==='audio'&&a.path?.startsWith('制作/assets/'))catalog.set(a.id,a);
  }
  const clips=items.map(c=>{
    const asset=catalog.get(c.assetId);
    return {...c,end:sec(c.start+c.sourceOut-c.sourceIn),url:asset?.url,source:asset?.path.slice('制作/'.length),text:asset?.name??'缺少音频素材'};
  });
  return {clips,cues:authored?.cues?.map(c=>({...c,y:CUE_BASELINES[c.position??'bottom']})),replaced:new Set(authored?.replaceLegacy??[])};
}
export function validateTimelineEdits(raw = {}, shots = []) {
  fields(raw,['clips','captions','audio','authored']);
  const ids = new Map(shots.map(s => [s.id,s])), result = {};
  if(raw.clips !== undefined) {
    indexObject(raw.clips);
    result.clips = Object.fromEntries(Object.entries(raw.clips).map(([key,parts]) => {
      const s = ids.get(key);
      if(!s || !Array.isArray(parts) || !parts.length || parts.length>128) fail('片段所属镜头或数量无效');
      let tail = -1;
      for(const p of parts) {
        fields(p,['in','out']);
        if(!Number.isFinite(p.in) || !Number.isFinite(p.out) || p.in < 0 || p.in < tail || sec(p.out-p.in)<.2 || p.out > s.duration + .000001) fail('入出点超出镜头范围、片段重叠或不足 0.2 秒');
        tail=p.out;
      }
      return [key,parts.map(p=>({in:sec(p.in),out:sec(p.out)}))];
    }));
  }
  if(raw.captions !== undefined) {
    indexObject(raw.captions);
    result.captions=Object.fromEntries(Object.entries(raw.captions).map(([key,c])=>{
      if(!/^(0|[1-9]\d{0,4})$/.test(key)) fail('字幕索引无效');
      fields(c,['text','shotId','start','end']);
      if (own(c,'start')||own(c,'end')) if(!span(c)||c.end>86400) fail('字幕时间范围无效');
      if(c.text !== undefined && (typeof c.text !== 'string' || !c.text.trim() || c.text.length>4000)) fail('字幕不能为空或超过 4000 字');
      if(c.shotId !== undefined && c.shotId !== null && !ids.has(c.shotId)) fail('字幕绑定镜头不存在');
      return [key,{...c}];
    }));
  }
  if(raw.audio !== undefined) {
    fields(raw.audio,['voice','bgm']);
    result.audio=Object.fromEntries(Object.entries(raw.audio).map(([k,v])=>{
      fields(v,['muted','start']); if(typeof v.muted !== 'boolean' || (own(v,'start') && (!Number.isFinite(v.start)||v.start<0||v.start>86400))) fail('音轨设置无效'); return [k,{...v}];
    }));
  }
  if(own(raw,'authored')) result.authored=authoredTracks(raw.authored);
  return result;
}

export function assertTimelineLocks(before, after) {
  const locked = new Set([...before.shots,...after.shots].filter(s=>s.locked).map(s=>s.id));
  if(!locked.size) return;
  const a=before.timeline??{}, b=after.timeline??{};
  const differs=(x,y)=>JSON.stringify(x)!==JSON.stringify(y);
  for(const key of locked) if(differs(get(a.clips,key),get(b.clips,key))) fail('锁定镜头的剪辑不能修改：'+key);
  // Without the external caption projection the writer cannot establish ownership
  // from the index alone. Fail closed for global track edits around locked shots.
  if(differs(a.captions??{},b.captions??{}) || differs(a.audio??{},b.audio??{}) || differs(a.authored??{},b.authored??{})) fail('请先解锁镜头，再更改字幕或工程音轨');
}

export function buildTimeline({shots=[],captions=[],voice=[],bgm=[],assets=[],mode='original',edits={},timing={}}={}) {
  const draft=mode==='draft',picture=[],unplaced=[],notes=[], groups=new Map();
  let cursor=0,blocked=false;
  for(const s of shots){
    if(!draft){
      if(span(s)) picture.push({...s,...(get(timing,s.id)??{})}); else unplaced.push(s);
      continue;
    }
    if(blocked || !Number.isFinite(s.duration) || s.duration<=0){blocked=true;unplaced.push(s);continue;}
    const slices=get(edits?.clips,s.id)??[{in:0,out:s.duration}];
    const parts=[];
    for(const [index,p] of slices.entries()){
      const original=get(timing,s.id)??{};
      const t=s.adoptedCandidate?(own(original,'subtitle_y')?{subtitle_y:original.subtitle_y}:{}):original, seg={...s,...t,source:s.adoptedCandidate?.source ?? s.source,start:cursor,end:sec(cursor+p.out-p.in),localIn:p.in,localOut:p.out,part:index};
      picture.push(seg); parts.push(seg); cursor=seg.end;
    }
    groups.set(s.id,{shot:s,parts});
  }
  const mapped=[];
  const authored=draft?edits?.authored:undefined;
  (authored?.cues===undefined?captions:[]).forEach((c,index)=>{
    if(!span(c))return;
    if(!draft){mapped.push({...c});return;}
    const edit=get(edits?.captions,index)??{}, text=edit.text??c.text, original={...c,text,...(own(edit,'start')?{start:edit.start,end:edit.end}:{})};
    c=original;
    // Timing coincidence is not an ownership contract, even for a whole-shot cue.
    const anchor=own(edit,'shotId') ? edit.shotId : c.shotId;
    const group=groups.get(anchor);
    if(!group || c.start<group.shot.start || c.end>group.shot.end || group.shot.end<=group.shot.start) {
      mapped.push(original);notes.push(`字幕 ${index+1} 保留绝对时间`);return;
    }
    const s=group.shot, scale=s.duration/(s.end-s.start);
    const lo=(c.start-s.start)*scale, hi=(c.end-s.start)*scale;
    const runs=[];
    for(const p of group.parts){
      const start=sec(p.start+Math.max(0,lo-p.localIn)), end=sec(p.end-Math.max(0,p.localOut-hi));
      if(end<=start)continue;
      const prev=runs.at(-1);
      if(prev?.end===start) prev.end=end; else runs.push({...original,start,end});
    }
    if(!runs.length) notes.push(`字幕 ${index+1} 已随剪掉的片段移出`);
    mapped.push(...runs);
  });
  const track=(k,list)=>draft&&edits?.audio?.[k]?.muted ? [] : list.filter(span).map(x=>{const shift=draft?(edits?.audio?.[k]?.start??0):0;return {...x,start:sec(x.start+shift),end:sec(x.end+shift)};});
  const pictureEnd=Math.max(0,...picture.map(x=>x.end));
  const a=resolveAuthoredTracks(authored,assets);
  const role=(key,legacy=[])=>{
    const keep=a.replaced.has(key)?[]:legacy,added=a.clips.filter(c=>c.role===key);
    return added.length?[...keep,...added].sort((x,y)=>x.start-y.start):keep;
  };
  const music=track('bgm',bgm);
  const unbound=draft?shots.filter(s=>s.draftAdded&&!s.source&&!s.adoptedCandidate?.source):[];
  const result={picture,unplaced,unbound,captions:a.cues??mapped,voice:role('voice',track('voice',voice)),
    bgm:role('bgm',draft?music.map(x=>({...x,end:Math.min(x.end,pictureEnd)})).filter(span):music),sfx:role('sfx'),notes,pictureEnd};
  result.exportBlock=unbound.length?unbound.length+' 个待准备镜头未绑定画面，请补齐画面后导出。':
    a.clips.some(c=>!c.source)?'音频素材不存在或不可用，请重新选择。':
    a.clips.some(c=>c.end>pictureEnd+.000001)?'音频片段超出画面，请调整片段后导出。':result.voice.some(s=>s.end>pictureEnd+.02)?'配音超出画面，请调整音轨或镜头时长后导出。':
    result.captions.some(c=>c.end>pictureEnd)?'字幕超出画面，请调整字幕起止时间后导出。':'';
  result.end=Math.max(0,...[result.picture,result.captions,result.voice,result.bgm,result.sfx].flat().map(x=>x.end));
  return result;
}
