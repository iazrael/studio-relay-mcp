const validSpan = item => Number.isFinite(item.start) && Number.isFinite(item.end) && item.start >= 0 && item.end > item.start;

// 不修改输入；预排只移动画面，其他轨道仍使用工程时间。
export function buildTimeline({shots = [], captions = [], voice = [], bgm = [], mode = 'original'} = {}) {
  const picture = [], unplaced = [];
  let cursor = 0, blocked = false;
  for (const shot of shots) {
    if (mode === 'draft') {
      if (blocked || !Number.isFinite(shot.duration) || shot.duration <= 0) {
        blocked = true;
        unplaced.push(shot);
      } else {
        picture.push({...shot, start:cursor, end:cursor + shot.duration});
        cursor += shot.duration;
      }
    } else if (validSpan(shot)) picture.push({...shot});
    else unplaced.push(shot);
  }
  const spans = list => list.filter(validSpan).map(item => ({...item}));
  const result = {picture, unplaced, captions:spans(captions), voice:spans(voice), bgm:spans(bgm)};
  result.end = Math.max(0, ...[result.picture, result.captions, result.voice, result.bgm].flat().map(item => item.end));
  return result;
}

export function createTimeline(root, {select}) {
  let source = [], current = [], selected = null, projection = {captions:[]}, assets = new Map();
  let voice = [], bgm = [], audioStatus = {}, mode = 'original', head = 0, scale = 60, error = '', generation = 0;
  const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const button = (label, action) => { const b = node('button', 'btn', label); b.type = 'button'; b.onclick = action; return b; };
  const model = () => buildTimeline({shots: mode === 'original' ? source.map((s, i) => ({...s, key: s.id && source.filter(x => x.id === s.id).length === 1 ? current.find(x => x.id === s.id)?.key : current[i]?.key})) : current, captions:projection.captions, voice, bgm, mode});
  function seek(value, keyboard = false, key = null) {
    const m = model(), next = Math.max(0, Math.min(m.end, value));
    const shot = key === null ? m.picture.find(s => s.start <= next && next < s.end) : m.picture.find(s => s.key === key);
    if (!shot || shot.key === selected) { head = next; render(); if (keyboard) root.querySelector('.timeline-ruler')?.focus(); return; }
    Promise.resolve(select(shot.key)).then(ok => { if (ok) { head = next; render(); } if (keyboard && ok) root.querySelector('.timeline-ruler')?.focus(); });
  }
  function render() {
    const m = model(), clipped = head > m.end;
    head = Math.min(head, m.end);
    if (root.hidden) return;
    const oldScroll = root.querySelector('.timeline-scroll')?.scrollLeft ?? 0;
    root.replaceChildren();
    const bar = node('div', 'timeline-bar');
    bar.append(node('strong', '', '时间轴 · 只读'), button('返回', () => { root.hidden = true; document.getElementById('timeline-open')?.focus(); }));
    const modeButton = button(mode === 'original' ? '原稿' : '草稿预排 · 预估', () => { mode = mode === 'original' ? 'draft' : 'original'; render(); });
    bar.append(modeButton);
    for (const [label, factor] of [['缩小', 0.7], ['放大', 1.4]]) bar.append(button(label, () => {
      const scroll = root.querySelector('.timeline-scroll'); const offset = head * scale - scroll.scrollLeft;
      scale = Math.max(8, Math.min(300, scale * factor)); render(); root.querySelector('.timeline-scroll').scrollLeft = head * scale - offset;
    }));
    bar.append(button('适配全片', () => { scale = Math.min(300, Math.max(0.01, (root.querySelector('.timeline-scroll').clientWidth - 4) / Math.max(1,m.end))); render(); }));
    root.append(bar);
    root.append(node('p', 'timeline-note', error || (mode === 'draft' ? '画面按目标时长预排；字幕与声音保留工程时间，请复核同步。' : '原稿时间 · 点击秒尺或使用方向键定位。')));
    const scroller = node('div', 'timeline-scroll');
    const canvas = node('div', 'timeline-canvas'); canvas.style.width = `${Math.max(1,m.end * scale)}px`;
    const ruler = node('div', 'timeline-ruler'); ruler.tabIndex = 0; ruler.setAttribute('role', 'slider'); ruler.setAttribute('aria-label', '播放头'); ruler.setAttribute('aria-valuemin', '0'); ruler.setAttribute('aria-valuemax', String(m.end)); ruler.setAttribute('aria-valuenow', String(head));
    ruler.onclick = e => seek((e.clientX - ruler.getBoundingClientRect().left) / scale);
    ruler.onkeydown = e => { if (['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) { e.preventDefault(); seek(e.key === 'Home' ? 0 : e.key === 'End' ? m.end : head + (e.key === 'ArrowRight' ? 1 : -1), true); } };
    const step = Math.max(1, Math.ceil(60 / scale));
    for (let t = 0; t <= m.end; t += step) { const tick = node('span', 'timeline-tick', `${t}s`); tick.style.left = `${t * scale}px`; ruler.append(tick); }
    canvas.append(ruler);
    for (const [name, list, kind] of [['画面',m.picture,'picture'],['字幕',m.captions,'captions'],['配音',m.voice,'voice'],['BGM',m.bgm,'bgm']]) {
      const row = node('div', `timeline-row timeline-${kind}`); row.setAttribute('aria-label', name);
      row.append(node('span', 'timeline-label', name));
      if (!list.length) row.append(node('span', 'timeline-empty', `${name}：${kind === 'picture' ? '暂无可定位画面' : kind === 'captions' ? '无时间字幕或时间未知' : audioStatus[kind] || '未指定'}`));
      const lanes = [];
      for (const item of list) {
        const clip = kind === 'picture' ? button('', () => seek(item.start, false, item.key)) : node('div');
        clip.className = 'timeline-clip'; clip.style.left = `${item.start * scale}px`; clip.style.width = `${(item.end-item.start)*scale}px`;
        if (kind === 'picture') {
          let lane = lanes.findIndex(end => end <= item.start);
          if (lane < 0) lane = lanes.length;
          lanes[lane] = item.end;
          clip.style.top = `${20 + lane * 44}px`;
        }
        const asset = kind === 'picture' && item.source ? assets.get(`制作/${item.source}`) : null;
        if (asset?.kind === 'video') clip.classList.add('timeline-clip--video');
        if (asset && (asset.kind === 'image' || asset.kind === 'video')) { const media = node(asset.kind === 'image' ? 'img' : 'video', 'timeline-thumb'); media.src = asset.url; if (asset.kind === 'image') media.alt = ''; else media.preload = 'metadata'; clip.append(media); }
        clip.append(node('span', '', kind === 'picture' ? `${item.id || '缺编号'} · ${item.end-item.start}秒${asset ? '' : ' · 缺媒体'}` : item.text || name));
        if (kind === 'picture' && item.key === selected) clip.setAttribute('aria-current', 'true');
        clip.title = `${name} ${item.start}–${item.end} 秒`; row.append(clip);
      }
      if (kind === 'picture' && lanes.length > 1) row.style.height = `${24 + lanes.length * 44}px`;
      canvas.append(row);
    }
    const line = node('div','timeline-head'); line.style.left = `${head*scale}px`; canvas.append(line);
    scroller.append(canvas); root.append(scroller); scroller.scrollLeft = oldScroll;
    if (clipped && (head * scale < scroller.scrollLeft || head * scale > scroller.scrollLeft + scroller.clientWidth)) scroller.scrollLeft = Math.max(0, head * scale - scroller.clientWidth / 2);
    const caption = m.captions.filter(c => c.start <= head && head < c.end).map(c => c.text).join('；');
    root.append(node('p','timeline-note', `${head.toFixed(1)} 秒 · ${caption || '当前无字幕'}${m.unplaced.length ? ` · 待定位：${m.unplaced.map(s => s.id || '缺编号').join('、')}` : ''}${m.voice.some(v => v.end > Math.max(0,...m.picture.map(s => s.end))) ? ' · 配音超出画面' : ''}`));
  }
  function loadAudio() {
    const ticket = ++generation; voice = []; bgm = []; audioStatus = {};
    for (const [key, field] of [['voice','voiceover'], ['bgm','bgm']]) {
      const path = projection[field]; if (!path) continue;
      const asset = assets.get(`制作/${path}`);
      if (!asset || asset.kind !== 'audio') { audioStatus[key] = '指定媒体缺失或尚未收录'; continue; }
      audioStatus[key] = '时长未知';
      const audio = document.createElement('audio'); audio.preload = 'metadata';
      audio.onloadedmetadata = () => { if (ticket !== generation || !Number.isFinite(audio.duration) || audio.duration <= 0) return; const end = key === 'bgm' && projection.bgmEnd ? Math.min(audio.duration, projection.bgmEnd) : audio.duration; const item = {start:0,end,text:asset.name + (key === 'bgm' && !projection.bgmEnd ? ' · 播放范围未知（文件时长）' : '')}; if (key === 'voice') voice = [item]; else bgm = [item]; delete audioStatus[key]; render(); };
      audio.onerror = () => { if (ticket === generation) { audioStatus[key] = '媒体无法解码，时长未知'; render(); } };
      audio.src = asset.url;
    }
    render();
  }
  return {
    open() { root.hidden = false; render(); root.querySelector('button')?.focus(); },
    setSource(data) { source = data.shots; projection = {...projection, captions:data.captions}; },
    reset() { generation++; projection = {captions:[]}; assets = new Map(); voice = []; bgm = []; audioStatus = {}; error = ''; render(); },
    setProjection(data) { projection = data; loadAudio(); },
    setError(message) { error = message; render(); },
    setAssets(data) { assets = data; loadAudio(); },
    update(shots, key) { const changed = selected !== key; current = shots; selected = key; if (changed) { const shot = model().picture.find(s => s.key === key); if (shot) head = shot.start; } render(); },
  };
}
