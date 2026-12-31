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
  const button = (label, action) => { const b = node('button', 'btn ui-press', label); b.type = 'button'; b.onclick = action; return b; };
  const model = () => buildTimeline({shots: mode === 'original' ? source.map((s, i) => ({...s, key: s.id && source.filter(x => x.id === s.id).length === 1 ? current.find(x => x.id === s.id)?.key : current[i]?.key})) : current, captions:projection.captions, voice, bgm, mode});
  function seek(value, keyboard = false, key = null) {
    const m = model(), next = Math.max(0, Math.min(m.end, value));
    const shot = key === null ? m.picture.find(s => s.start <= next && next < s.end) : m.picture.find(s => s.key === key);
    if (!shot || shot.key === selected) { head = next; render(); if (keyboard) root.querySelector('.timeline-ruler')?.focus(); return; }
    Promise.resolve(select(shot.key)).then(ok => { if (ok) { head = next; render(); } if (keyboard && ok) root.querySelector('.timeline-ruler')?.focus(); });
  }
  const toggle = document.getElementById('timeline-open');
  const paths = {
    picture:'M3 5h18v14H3z M4 16l5-5 4 4 3-3 5 5 M15 9h1',
    captions:'M3 5h18v14H3z M6 11h4m3 0h4M6 15h11',
    voice:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 10a7 7 0 0 0 14 0M12 17v4m-3 0h6',
    bgm:'M9 17V5l11-2v12 M9 17a3 3 0 1 1-3-3h3m11 1a3 3 0 1 1-3-3h3',
    minus:'M5 12h14', plus:'M5 12h14M12 5v14', close:'M6 9l6 6 6-6',
  };
  const glyph = name => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('class','icon');
    svg.setAttribute('aria-hidden','true');
    const path = document.createElementNS(svg.namespaceURI,'path');
    path.setAttribute('d',paths[name]);
    svg.append(path);
    return svg;
  };
  const clock = value => {
    const tenths = Math.round(value * 10);
    return String(Math.floor(tenths / 600)).padStart(2,'0') + ':' +
      String(Math.floor(tenths / 10) % 60).padStart(2,'0') + '.' + tenths % 10;
  };
  let scrollLeft = 0, lastHead;
  const workspace = document.querySelector('.sb-workspace');
  let returnPosition;
  function close() {
    scrollLeft = root.querySelector('.timeline-scroll')?.scrollLeft ?? 0;
    root.hidden = true;
    if (returnPosition?.key === selected) workspace.scrollTop = returnPosition.scroll;
    returnPosition = null;
    toggle.setAttribute('aria-expanded','false');
    toggle.focus({preventScroll:true});
  }
  function render() {
    const m = model();
    head = Math.min(head, m.end);
    if (root.hidden) return;
    const previous = root.querySelector('.timeline-scroll');
    const oldScroll = previous?.clientWidth ? previous.scrollLeft : scrollLeft;
    const focus = root.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    root.replaceChildren();
    const bar = node('div','timeline-bar');
    const time = node('span','timeline-clock');
    time.append(node('b','',clock(head)), ' / ' + clock(m.end));
    const modes = node('div','timeline-modes');
    for (const [id,label] of [['original','原稿'],['draft','草稿预排']]) {
      const b = button(label, () => {
        if (mode === id) return;
        mode = id;
        const active = model().picture.find(s => s.key === selected);
        if (active && head < m.end) head = active.start;
        render();
      });
      b.dataset.focus = id;
      b.setAttribute('aria-pressed',String(mode === id));
      modes.append(b);
    }
    const zoom = node('div','timeline-zoom');
    function rescale(value) {
      const offset = head * scale - scroller.scrollLeft;
      scale = Math.min(300,Math.max(0.01,value));
      render();
      root.querySelector('.timeline-scroll').scrollLeft = head * scale - offset;
    }
    const range = node('input');
    range.type = 'range';
    range.min = 1; range.max = 300; range.value = scale;
    range.dataset.focus = 'range';
    range.setAttribute('aria-label','时间轴缩放');
    range.onchange = () => rescale(+range.value);
    const iconButton = (name,label,action) => {
      const control = button('',action);
      control.append(glyph(name));
      control.title = label;
      control.dataset.focus = name;
      control.setAttribute('aria-label',label);
      return control;
    };
    const fit = button('适配全片', () => rescale((scroller.clientWidth-4)/Math.max(1,m.end)));
    fit.dataset.focus = 'fit';
    zoom.append(iconButton('minus','缩小',()=>rescale(scale/1.4)),range,
      iconButton('plus','放大',()=>rescale(scale*1.4)),fit);
    const collapse = button('收起',close);
    collapse.classList.add('timeline-close');
    collapse.prepend(glyph('close'));
    bar.append(node('strong','','时间轴'),modes,time,zoom,collapse);
    root.append(bar);
    if (error || mode === 'draft') root.append(node('p','timeline-note timeline-note--alert',
      error || '预估切点 · 字幕和声音仍按原稿定位，请核对同步。'));
    const tracks = node('div','timeline-tracks');
    const rail = node('div','timeline-rail');
    rail.append(node('span','timeline-units','秒'));
    const scroller = node('div', 'timeline-scroll');
    const canvas = node('div', 'timeline-canvas');
    canvas.style.width = Math.max(1,m.end * scale + 2) + 'px';
    const ruler = node('div', 'timeline-ruler'); ruler.tabIndex = 0; ruler.setAttribute('role', 'slider'); ruler.setAttribute('aria-label', '播放头'); ruler.setAttribute('aria-valuemin', '0'); ruler.setAttribute('aria-valuemax', String(m.end)); ruler.setAttribute('aria-valuenow', String(head));
    ruler.dataset.focus = 'ruler';
    const position = event => Math.max(0, Math.min(m.end, (event.clientX - ruler.getBoundingClientRect().left) / scale));
    ruler.title = '拖动定位，方向键步进一秒';
    ruler.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary) return;
      ruler.setPointerCapture(e.pointerId);
      ruler.onpointermove(e);
    };
    ruler.onpointermove = e => {
      if (!ruler.hasPointerCapture(e.pointerId)) return;
      const t = position(e);
      line.style.left = t * scale + 'px';
      time.firstChild.textContent = clock(t);
    };
    ruler.onpointerup = e => {
      if (!ruler.hasPointerCapture(e.pointerId)) return;
      line.style.left = head * scale + 'px';
      time.firstChild.textContent = clock(head);
      seek(position(e),true);
    };
    ruler.onpointercancel = () => render();
    ruler.onkeydown = e => { if (['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) { e.preventDefault(); seek(e.key === 'Home' ? 0 : e.key === 'End' ? m.end : head + (e.key === 'ArrowRight' ? 1 : -1), true); } };
    const step = Math.max(1, Math.ceil(60 / scale));
    canvas.style.setProperty('--step',step*scale+'px');
    for (let t = 0; t * scale < m.end * scale - 32; t += step) { const tick = node('span', 'timeline-tick', `${t}s`); tick.style.left = `${t * scale}px`; ruler.append(tick); }
    canvas.append(ruler);
    for (const [name, list, kind] of [['画面',m.picture,'picture'],['字幕',m.captions,'captions'],['配音',m.voice,'voice'],['BGM',m.bgm,'bgm']]) {
      const row = node('div', `timeline-row timeline-${kind}`); row.setAttribute('aria-label', name);
      const label = node('span','timeline-label',name);
      label.prepend(glyph(kind));
      rail.append(label);
      if (!list.length) row.append(node('span', 'timeline-empty', `${kind === 'picture' ? '暂无可定位画面' : kind === 'captions' ? '无时间字幕或时间未知' : audioStatus[kind] || '未指定'}`));
      const lanes = [];
      for (const item of list) {
        const clip = kind === 'picture' ? button('', () => seek(item.start, false, item.key)) : node('div');
        clip.className = 'timeline-clip'; clip.style.left = `${item.start * scale}px`; clip.style.width = `${(item.end-item.start)*scale}px`;
        if (kind === 'picture') {
          let lane = lanes.findIndex(end => end <= item.start);
          if (lane < 0) lane = lanes.length;
          lanes[lane] = item.end;
          clip.style.top = `${4 + lane * 48}px`;
        }
        const asset = kind === 'picture' && item.source ? assets.get(`制作/${item.source}`) : null;
        if (asset?.kind === 'video') clip.classList.add('timeline-clip--video');
        if (asset && (asset.kind === 'image' || asset.kind === 'video')) { const media = node(asset.kind === 'image' ? 'img' : 'video', 'timeline-thumb'); media.src = asset.url; if (asset.kind === 'image') media.alt = ''; else media.preload = 'metadata'; clip.append(media); }
        clip.append(node('span', '', kind === 'picture' ? `${item.id || '缺编号'} · ${item.end-item.start}秒${asset ? '' : ' · 缺媒体'}` : item.text || name));
        if (kind === 'picture' && item.key === selected) clip.setAttribute('aria-current', 'true');
        clip.title = `${name} ${item.start}–${item.end} 秒`; row.append(clip);
      }
      if (kind === 'picture' && lanes.length > 1) row.style.height = label.style.height = `${4 + lanes.length * 48}px`;
      canvas.append(row);
    }
    const line = node('div','timeline-head'); line.style.left = `${head*scale}px`; canvas.append(line);
    scroller.append(canvas); tracks.append(rail,scroller); root.append(tracks); scroller.scrollLeft = oldScroll;
    if (lastHead !== head && (head * scale < scroller.scrollLeft ||
        head * scale + 2 > scroller.scrollLeft + scroller.clientWidth)) {
      scroller.scrollLeft = Math.max(0, head * scale - scroller.clientWidth / 2);
    }
    lastHead = head;
    if (focus) root.querySelector('[data-focus="' + focus + '"]')?.focus({preventScroll:true});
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
    open(focus = true) {
      if (root.hidden && matchMedia('(max-width: 999px)').matches) {
        returnPosition = {key:selected, scroll:workspace.scrollTop};
        workspace.scrollTop = 0;
      }
      root.hidden = false;
      toggle.setAttribute('aria-expanded','true');
      render();
      if (focus) root.querySelector('.timeline-ruler')?.focus({preventScroll:true});
    },
    close,
    setSource(data) { source = data.shots; projection = {...projection, captions:data.captions}; },
    reset() { generation++; projection = {captions:[]}; assets = new Map(); voice = []; bgm = []; audioStatus = {}; error = ''; render(); },
    setProjection(data) { projection = data; loadAudio(); },
    setError(message) { error = message; render(); },
    setAssets(data) { assets = data; loadAudio(); },
    update(shots, key) { const changed = selected !== key; current = shots; selected = key; if (changed) { const shot = model().picture.find(s => s.key === key); if (shot) head = shot.start; } render(); },
  };
}
