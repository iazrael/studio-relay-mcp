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
export function validateTimelineEdits(raw = {}, shots = []) {
  fields(raw,['clips','captions','audio']);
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
  if(differs(a.captions??{},b.captions??{}) || differs(a.audio??{},b.audio??{})) fail('请先解锁镜头，再更改字幕或工程音轨');
}

export function buildTimeline({shots=[],captions=[],voice=[],bgm=[],mode='original',edits={},timing={}}={}) {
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
  captions.forEach((c,index)=>{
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
  const music=track('bgm',bgm);
  const result={picture,unplaced,captions:mapped,voice:track('voice',voice),
    bgm:draft?music.map(x=>({...x,end:Math.min(x.end,pictureEnd)})).filter(span):music,notes,pictureEnd};
  result.exportBlock=result.voice.some(s=>s.end>pictureEnd+.02)?'配音超出画面，请调整音轨或镜头时长后导出。':
    mapped.some(c=>c.end>pictureEnd)?'字幕超出画面，请调整字幕起止时间后导出。':'';
  result.end=Math.max(0,...[result.picture,result.captions,result.voice,result.bgm].flat().map(x=>x.end));
  return result;
}
