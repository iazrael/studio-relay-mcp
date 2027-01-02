// 只读分镜构建（docs/实施/制作工作台.md 第四批 4A1）。输入为已解析的 draft.json、
// project.json、production.json 对象，输出共享内存结构 {projectId, shots, warnings}。
// 纯函数：不读文件系统、不发请求、不改输入。关联只认显式证据，禁止按下标、数字后缀
// 或同名猜：
// - 镜头列表 project.shots 优先，缺失（或为空数组且 draft.shots 非空）时降级
//   draft.shots 并告警；
// - 主表镜头与副表记录按唯一相等 id 关联，取缺失的 source、时间与 flow 佐证；
// - 视频候选按 production 记录的显式 shot 字段挂接；候选编号只认非空显式 id 或
//   video_id（两者冲突即弃，缺失一律告警且不挂接；shot 是镜头引用，不当编号，也不
//   按 episode/shot/attempt 自行拼编号）。同一编号指向不同镜头属歧义，全部不挂接并
//   告警（不先到先得）；同镜同编号去重，不同候选按记录顺序保留；
// - 文件来源只采信显式 source 相对路径；显式为空记缺文件，显式不安全记来源不可用，
//   均不再自动替换（留待人工指定）。
// 歧义（编号重复、引用未知镜头）保留镜头并告警。字幕按时间区间相交展示，不推断旁白；
// 无证据的文本留空、数组为空、locked 恒为 false。时间为秒：start/end 是原始时间，
// duration 是可编辑目标时长（flow.duration_seconds 优先，否则取 end-start）。

const fail = message => { throw new Error(message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const textOf = value => typeof value === 'string' && value.trim().length > 0;
const finite = value => typeof value === 'number' && Number.isFinite(value);
// 合法时间区间：有限数、非负起点、终点严格大于起点。
const goodSpan = (start, end) => finite(start) && finite(end) && start >= 0 && end > start;
// 相对素材引用：拒绝绝对路径、盘符、反斜杠和 .. 路径段。
const unsafePath = value => value.includes('\\') || /^(?:\/|[a-z]:)/i.test(value) || /(?:^|\/)\.\.(?:\/|$)/.test(value);

export function buildStoryboard({projectId, draft, project, production} = {}) {
  if (!textOf(projectId)) fail('projectId 必须为非空字符串');
  const warnings = [];
  const asData = (value, name) => value === undefined || value === null ? {}
    : object(value) ? value : (warnings.push(`${name} 形态不明，已忽略`), {});

  const draftData = asData(draft, 'draft');
  const projectData = asData(project, 'project');
  const projectShotList = Array.isArray(projectData.shots) ? projectData.shots : null;
  const draftShotList = Array.isArray(draftData.shots) ? draftData.shots : null;
  const degraded = (projectShotList === null || (projectShotList.length === 0 && (draftShotList?.length ?? 0) > 0))
    && draftShotList !== null;
  const baseList = degraded ? draftShotList : projectShotList;
  if (degraded) warnings.push(projectShotList === null ? 'project.shots 缺失，使用 draft.shots' : 'project.shots 为空，使用 draft.shots');
  if (projectShotList === null && draftShotList === null) warnings.push('project.shots 与 draft.shots 均缺失，分镜为空');

  // Pre-index production draw prompts by exact generated asset prefix `assets/<episode>-draw-<shot>-a<NN>.`
  const drawPromptByStem = new Map();
  if (object(production) && typeof production.episode === 'string' && production.episode.trim() && Array.isArray(production.steps)) {
    const ep = production.episode.trim();
    for (const step of production.steps) {
      if (!object(step) || step.tool !== 'draw' || !textOf(step.shot) || !textOf(step.args?.prompt)) continue;
      const att = Number.isInteger(step.attempt) && step.attempt >= 1 ? step.attempt : 1;
      const stem = `assets/${ep}-draw-${step.shot.trim()}-a${String(att).padStart(2, '0')}.`;
      drawPromptByStem.set(stem, step.args.prompt.trim());
    }
  }
  const matchDrawPrompt = src => {
    if (!textOf(src) || !drawPromptByStem.size) return '';
    for (const [stem, pr] of drawPromptByStem) {
      if (src.startsWith(stem)) return pr;
    }
    return '';
  };

  // Unique time-span index on draft.shots for explicit `narration` when project renamed shot-01 -> S01/V01
  const draftNarrationBySpan = new Map();
  const ambiguousSpans = new Set();
  for (const record of draftShotList ?? []) {
    if (!object(record) || !goodSpan(record.start, record.end) || !textOf(record.narration)) continue;
    const spanKey = `${record.start}:${record.end}`;
    if (ambiguousSpans.has(spanKey)) continue;
    if (draftNarrationBySpan.has(spanKey)) {
      draftNarrationBySpan.delete(spanKey);
      ambiguousSpans.add(spanKey);
    } else {
      draftNarrationBySpan.set(spanKey, record.narration.trim());
    }
  }

  // 副表（draft.shots）按 id 建唯一索引；重复编号的记录不参与关联，只告警。
  const secondaryById = new Map();
  const duplicatedSecondaryIds = new Set();
  if (!degraded) for (const record of draftShotList ?? []) {
    if (!object(record)) { warnings.push('草稿镜头形态不明，已忽略'); continue; }
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    if (!id) { warnings.push('草稿镜头缺编号，无法关联'); continue; }
    if (duplicatedSecondaryIds.has(id)) continue;
    if (secondaryById.has(id)) {
      secondaryById.delete(id);
      duplicatedSecondaryIds.add(id);
      warnings.push(`草稿镜头编号重复：${id}`);
      continue;
    }
    secondaryById.set(id, record);
  }

  const items = [];
  (baseList ?? []).forEach((raw, index) => {
    if (!object(raw)) { warnings.push(`镜头形态不明：第 ${index + 1} 项，已忽略`); return; }
    items.push({raw, index, id: typeof raw.id === 'string' ? raw.id.trim() : ''});
  });
  for (const {index, id} of items) if (!id) warnings.push(`镜头缺编号：第 ${index + 1} 项`);
  const counts = new Map();
  for (const {id} of items) counts.set(id, (counts.get(id) ?? 0) + 1);
  const duplicatedShotIds = new Set(items.filter(({id}) => id && counts.get(id) > 1).map(({id}) => id));
  for (const id of duplicatedShotIds) warnings.push(`${degraded ? '草稿' : '工程'}镜头编号重复：${id}`);

  // 字幕：project.captions 非空优先，缺失或为空时降级 draft.captions；形态或时间不合法的条目忽略。
  const captionList = Array.isArray(projectData.captions) && (projectData.captions.length || !Array.isArray(draftData.captions))
    ? projectData.captions
    : Array.isArray(draftData.captions) ? draftData.captions : [];
  const captions = [];
  for (const caption of captionList) {
    if (object(caption) && typeof caption.text === 'string' && caption.text.trim() && goodSpan(caption.start, caption.end))
      captions.push({start: caption.start, end: caption.end, text: caption.text});
  }

  const shots = items.map(({raw, index, id}) => {
    const label = id || `第 ${index + 1} 项（缺编号）`;
    const linked = !degraded && id && !duplicatedShotIds.has(id) ? secondaryById.get(id) ?? null : null;

    // 来源：逐级只看显式 source 键；出现显式键即定论（可用、为空、不安全），不再降级。
    let source = null;
    let decided = false;
    for (const container of degraded ? [raw] : [raw, linked]) {
      if (!object(container) || !Object.hasOwn(container, 'source')) continue;
      const value = container.source;
      if (typeof value !== 'string') warnings.push(`来源不可用：${label}（来源形态不明）`);
      else if (!value.trim()) warnings.push(`缺文件：${label}（显式来源为空）`);
      else if (unsafePath(value.trim())) warnings.push(`来源不可用：${label}（${value.trim()}）`);
      else source = value.trim();
      decided = true;
      break;
    }
    if (!decided) warnings.push(`来源不明：${label}`);

    let {start, end} = raw;
    if (!goodSpan(start, end)) {
      if (!degraded && object(linked) && goodSpan(linked.start, linked.end)) {
        warnings.push(`时间异常，采用草稿记录时间：${label}`);
        ({start, end} = linked);
      } else {
        warnings.push(`时间异常：${label}`);
        start = 0;
        end = 0;
      }
    }

    const flow = object(raw?.flow) ? raw.flow : object(linked?.flow) ? linked.flow : null;
    const seconds = flow?.duration_seconds;
    const duration = finite(seconds) && seconds > 0 ? seconds : end - start;
    const prompt = textOf(flow?.prompt)
      ? flow.prompt
      : textOf(raw?.prompt)
        ? raw.prompt
        : textOf(linked?.prompt)
          ? linked.prompt
          : matchDrawPrompt(source);
    const explicitRefs = Array.isArray(raw?.referenceIds) ? raw.referenceIds : [];
    const referenceIds = [...new Set([flow?.start_frame, flow?.end_frame, ...explicitRefs, raw?.end_source].filter(textOf).map(v => v.trim()))];
    const spanNarration = goodSpan(start, end) ? (draftNarrationBySpan.get(`${start}:${end}`) ?? '') : '';
    const narration = textOf(raw?.narration)
      ? raw.narration
      : textOf(linked?.narration)
        ? linked.narration
        : spanNarration;
    const captionTexts = captions
      .filter(caption => Math.min(end, caption.end) - Math.max(start, caption.start) > 0)
      .map(caption => caption.text);
    return {id, source, start, end, duration, captionTexts, narration, prompt, referenceIds, locked: false, candidateIds: []};
  });

  // production 记录：接受 {videos:[…]} 或顶层数组。候选编号只认非空显式 id/video_id
  // （冲突即弃，缺失告警不挂接）；候选按编号分组后挂接：同一编号指向不同镜头属歧义，
  // 全部不挂接并告警；同镜同编号去重，不同候选按记录顺序保留。
  const candidates = [];
  let records = null;
  if (Array.isArray(production)) records = production;
  else if (object(production)) {
    if (Array.isArray(production.videos)) records = production.videos;
    // Native production plans have optional videos; a newly initialized episode
    // with no steps yet is a healthy empty project, not a malformed video list.
    else if(production.videos===undefined&&typeof production.episode==='string'&&Array.isArray(production.steps))records=[];
    else warnings.push('production.videos 缺失或形态不明');
  } else if (production !== undefined && production !== null) warnings.push('production 形态不明，已忽略');
  if (records) {
    const resolved = [];
    records.forEach((record, index) => {
      if (!object(record)) { warnings.push(`视频记录形态不明：第 ${index + 1} 项，已忽略`); return; }
      const field = key => typeof record[key] === 'string' ? record[key].trim() : '';
      const [candidateId, videoId, shotRef] = [field('id'), field('video_id'), field('shot')];
      if (candidateId && videoId && candidateId !== videoId) { warnings.push(`视频记录编号冲突，未挂接：${candidateId}≠${videoId}`); return; }
      const explicit = candidateId || videoId;
      if (!explicit) { warnings.push(`视频记录缺编号：第 ${index + 1} 项`); return; } // shot 是镜头引用，不当编号，也不按 episode/shot/attempt 拼号
      if (!shotRef) { warnings.push(`视频记录缺镜头引用：${explicit}`); return; }
      resolved.push({candidateId: explicit, shotRef, source: field('source')});
    });
    const groups = new Map();
    for (const item of resolved) {
      const group = groups.get(item.candidateId) ?? [];
      if (!group.length) groups.set(item.candidateId, group);
      group.push(item);
    }
    const refLabel = (candidateId, ref) => candidateId === ref ? candidateId : `${candidateId}→${ref}`;
    for (const [candidateId, group] of groups) {
      const refs = [...new Set(group.map(item => item.shotRef))];
      if (refs.length > 1) {
        warnings.push(`视频记录编号歧义，未挂接：${group.map(item => refLabel(candidateId, item.shotRef)).join('、')}`);
        continue;
      }
      const [ref] = refs;
      const targets = shots.filter(shot => shot.id === ref);
      if (!targets.length) { warnings.push(`视频记录引用未知镜头：${refLabel(candidateId, ref)}`); continue; }
      if (targets.length > 1) { warnings.push(`镜头编号重复，视频记录未挂接：${refLabel(candidateId, ref)}`); continue; }
      targets[0].candidateIds.push(candidateId);
      // A manifest record must name the media itself; an ID is never a filename.
      const paths = [...new Set(group.map(item => item.source).filter(Boolean))];
      if (paths.length === 1 && validCandidatePath(paths[0])) candidates.push({shotId:ref,id:candidateId,source:paths[0]});
      else if (paths.length) warnings.push(`候选媒体路径不明确或不可用：${candidateId}`);
      for (let extra = group.length - 1; extra > 0; extra--) warnings.push(`视频记录重复，已去重：${refLabel(candidateId, ref)}`);
    }
    shots.forEach((shot, index) => {
      if (!shot.candidateIds.length) warnings.push(`无视频记录：${shot.id || `第 ${index + 1} 项（缺编号）`}`);
    });
  }

  return {projectId, shots, warnings, ...(candidates.length ? {candidates} : {})};
}

// A production source is relative to 制作/, never an external URL or filesystem root.
export function validCandidatePath(path) {
  return typeof path === 'string' && !/[\\:\x00-\x1f]/u.test(path)
    && path.split('/').every(part => part && !part.startsWith('.'))
    && /\.(?:mp4|m4v|webm|mov|png|jpe?g|webp|gif)$/i.test(path);
}
