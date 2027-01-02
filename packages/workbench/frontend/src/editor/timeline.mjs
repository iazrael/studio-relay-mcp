import {buildTimeline,validateTimelineEdits,CUE_COLORS} from "../../../shared/timeline-model.mjs";
export function makeTimeline(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;
const diag=libs["playback-diagnostics"];
const {workspaceUrl, previewUrl, thumbUrl, displaySeconds:shortTime, modalCloseButton}=libs["browser"];
const {makeTimelineEditor,attachTrimHandles,openRenderJobs}=libs["timeline-editor"];
const {openTrackSheet,attachTrackDrag,trackWave,assetKey}=libs["timeline-authoring"];






function createTimeline(root, {select,onEdit,onExport,onRenderJobs,project,onResolveUnbound}) {
  let snap=true,waveObserver;
  let editHost={}, editorOpen=false, editorSection='clip', settingsOpen=false, precisionOpen=false;
  // The editing inspector floats above the timeline so its controls never
  // consume the scroller's track area; anchor it to the actual viewport.
  const anchorInspector=()=>root.style.setProperty('--inspector-bottom',Math.max(0,window.innerHeight-root.getBoundingClientRect().top)+'px');
  observeResize(anchorInspector).observe(root);
  listen(window,'resize',anchorInspector);
  const setSettingsOpen=(open,focus=false)=>{
    settingsOpen=open;
    if(!open&&precisionOpen){
      precisionOpen=false;editorOpen=false;
      const ed=root.querySelector('.timeline-editor');if(ed)ed.open=false;
      if(focus){root.querySelector('[data-focus="precision"]')?.focus({preventScroll:true});focus=false;}
    }
    const settings=root.querySelector('.timeline-settings');
    if(settings)settings.dataset.open=String(open);
    const toggle=settings?.querySelector('.timeline-settings-toggle');
    toggle?.setAttribute('aria-expanded',String(open));
    if(focus)toggle?.focus({preventScroll:true});
  };
  // Ignore a modal listener sheet; its existing close handler returns focus
  // to the listener control inside this disclosure.
  listen(document,'pointerdown',e=>{
    if(settingsOpen&&!root.hidden&&!e.target.closest?.('.timeline-settings, .timeline-editor, dialog[open]'))setSettingsOpen(false);
  },true);
  let source = [], current = [], selected = null, projection = {captions:[]}, assets = new Map(), assetStatus = 'loading';
  let voice = [], bgm = [], audioStatus = {}, mode = 'original', modeChosen = false, head = 0, scale = 60, error = '', generation = 0;
  // 单轨静音：只存本页内存，不写工程、草稿或浏览器存储；切镜、定位、暂停恢复、缓冲均保留。
  const mute = {voice:false,bgm:false,sfx:false};
  // 播放游标由连续媒体 currentTime 推动；rAF 仅刷新界面。
  let playing = false, raf = 0, blocked = '';
  let follow = true, progScroll = 0, dragPointer = null, dragStart = 0;
  let view = null, refs = null;
  const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const button = (label, action) => { const b = node('button', 'btn ui-press', label); b.type = 'button'; b.onclick = action; return b; };
  const displayShot=s=>s?.draftAdded?'镜头 '+(current.findIndex(x=>x.id===s.id)+1):s?.id||'缺编号';
  const model = () => buildTimeline({shots: mode === 'original' ? source.filter(s=>!s.draftAdded).map((s, i) => ({...s, key: s.id && source.filter(x => x.id === s.id).length === 1 ? current.find(x => x.id === s.id)?.key : current[i]?.key})) : current.map(s=>({...s,displayId:displayShot(s)})), captions:projection.captions, voice, bgm, mode,assets,edits:editHost.edits??{},timing:projection.timing});

  // ── 时钟与播放控件 ──────────────────────────────────────
  const currentHead = () => playing ? player.clock(head) : head;
  let lastReadiness;
  function readiness(m) {
    return assetStatus!=='ready'?'assets_'+assetStatus:!(m?.end>0)?'empty':m?.unbound?.length?'unbound':'ready';
  }
  function paintButton() {
    const reason=readiness(view),unbound=view?.unbound?.length??0,key=reason+':'+unbound;
    if(lastReadiness!==key){lastReadiness=key;diag.note('timeline.readiness',{reason,unbound});}
    if (!refs?.playBtn) return;
    const end = view ? view.end : 0;
    refs.playBtn.disabled = assetStatus !== 'ready' || end <= 0 || Boolean(view?.unbound?.length);
    refs.playBtn.title = assetStatus === 'loading' ? '正在读取素材' : assetStatus === 'error' ? '素材列表读取失败，请重读页面' : '';
    const label = playing ? '暂停' : end > 0 && head >= end - 1e-9 ? '重播' : blocked ? (blocked.startsWith('连续预览已就绪')?'继续播放':'重试') : '播放';
    refs.playBtn.firstChild.textContent = label;
    refs.playBtn.setAttribute('aria-label',label);
    refs.playBtn.dataset.glyph = playing ? 'pause' : ['播放','继续播放'].includes(label) ? 'play' : 'refresh';
  }
  const noteLine = m => {
    const caption = m.captions.filter(c => c.start <= head && head < c.end).map(c => c.text).join('；');
    return `${head.toFixed(1)} 秒 · ${caption || '当前无字幕'}${m.unplaced.length ? ` · 待定位：${m.unplaced.map(s => s.id || '缺编号').join('、')}` : ''}${m.voice.some(v => v.end > Math.max(0,...m.picture.map(s => s.end))) ? ' · 配音超出画面' : ''}`;
  };
  const setScroll = (el, value) => { progScroll = performance.now(); el.scrollLeft = value; };
  function paintHead() {
    if (!refs || root.hidden || !view) return;
    refs.line.style.left = head * scale + 'px';
    refs.timeText.textContent = clock(head);
    refs.ruler.setAttribute('aria-valuenow', String(head));
    const text = noteLine(view);
    if (refs.note.textContent !== text) refs.note.textContent = text;
    if (playing && follow) {
      const s = refs.scroller;
      if (head * scale < s.scrollLeft || head * scale + 2 > s.scrollLeft + s.clientWidth) {
        setScroll(s, Math.max(0, head * scale - s.clientWidth / 2));
      }
    }
  }
  function syncPlayer() {
    if (root.hidden) return;
    updateTransport();
    player.sync({model: view || model(), assets, assetStatus, head, playing, mode, mute});
  }
  const setMuted = (key, value) => {
    diag.note('track.mute',{role:key,muted:value,head});
    mute[key] = value;
    player.setMuted(key,value); // 旧混音立即停声，以同时间码准备新混音
    render();
  };
  function tick(now) {
    if (!playing) return;
    diag.tickFrame(now);
    const t = player.clock(head);
    if (!view || t >= view.end) {
      head = view ? view.end : head;
      diag.note('timeline.ended',{head});
      playing = false;
      paintButton();
    } else head = t;
    paintHead();
    syncPlayer();
    if (playing) raf = life.requestAnimationFrame(tick);
  }
  function play() {
    const m = view || model();
    if (assetStatus !== 'ready' || m.end <= 0 || m.unbound?.length) {diag.note('intent.play.denied',{reason:readiness(m),head});return;}
    if (blocked) { blocked = ''; render(); }
    if (head >= m.end - 1e-9) head = 0; // 终点再按一次从零重播
    diag.attempt('timeline',head);diag.resetFrames();
    diag.note('timeline.tracks',{voice:m.voice.length,bgm:m.bgm.length,sfx:m.sfx?.length??0,pictures:m.picture.length,
      mode,voiceMetadata:audioStatus.voice?'unavailable':'ready',bgmMetadata:audioStatus.bgm?'unavailable':'ready'});
    player.begin();
    playing = true;
    follow = true; // 重新播放恢复滚动跟随
    cancelAnimationFrame(raf);
    paintButton();
    paintHead();
    syncPlayer();
    raf = life.requestAnimationFrame(tick);
  }
  function pause() {
    if (playing) {head = Math.min(currentHead(), view ? view.end : head);diag.note('intent.pause',{head}); playing = false; }
    cancelAnimationFrame(raf);
    paintButton();
    paintHead();
    syncPlayer();
  }
  const togglePlay = () => playing ? pause() : play();
  function updateTransport() {
    if (!view || !refs) return;
    const index = view.picture.findIndex(s => s.start <= head && head < s.end);
    if (refs.index === index && index >= 0) return;
    refs.index = index;
    const shot = view.picture[index];
    const title = find('shot-position');
    if (title) title.textContent = shot ? `${index + 1} / ${view.picture.length} · ${shot.displayId || shot.id || '缺编号'}` : '当前无画面';
    const info = find('show-meta');
    info.hidden = !shot || shot.key !== selected;
    if (info.hidden) {
      find('meta').hidden = true;
      info.setAttribute('aria-expanded', 'false');
    }
    editBtn.hidden = !shot || shot.key === selected;
    const next = index >= 0 ? index + 1 : view.picture.findIndex(s => s.start > head);
    prevBtn.disabled = (next < 0 ? view.picture.length : next) <= (shot ? 1 : 0);
    nextBtn.disabled = next < 0 || next >= view.picture.length;
    marker.remove();
    if (shot?.key != null) {
      host.querySelector('#shot-list [data-row-key="' + CSS.escape(String(shot.key)) + '"] .sb-shot__id')?.prepend(marker);
    }
  }

  async function seek(value, keyboard = false, key = null) {
    pause();
    const m = model(), next = Math.max(0, Math.min(m.end, value));
    diag.note('intent.seek',{from:head,to:next});
    const shot = key === null ? m.picture.find(s => s.start <= next && next < s.end) : m.picture.find(s => s.key === key);
    if (!shot || shot.key === selected || await select(shot.key)) head = next;
    render();
    if (keyboard) refs.ruler.focus({preventScroll:true});
  }
  const toggle = find('timeline-open');
  const compactTimeline=matchMedia('(max-width:767px),(max-height:500px) and (orientation:landscape)');
  const navSlot=find('timeline-nav-actions');
  const monitor=host.querySelector('.sb-monitor'),transport=host.querySelector('.sb-transport');
  const meta=find('meta'),metaHead=host.querySelector('.sb-monitor__head'),showMeta=find('show-meta');
  const navMenu=host.querySelector('.sb-nav-menu');
  function restoreChrome(){
    if(transport&&transport.parentElement!==monitor)monitor.insertBefore(transport,meta);
    if(showMeta&&showMeta.parentElement!==metaHead)metaHead.append(showMeta);
    if(navSlot){navSlot.replaceChildren();navSlot.hidden=true;}
  }
  listen(compactTimeline,'change',()=>{if(!root.hidden)render();else restoreChrome();});

  const paths = {
    picture:'M3 5h18v14H3z M4 16l5-5 4 4 3-3 5 5 M15 9h1',
    captions:'M3 5h18v14H3z M6 11h4m3 0h4M6 15h11',
    voice:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 10a7 7 0 0 0 14 0M12 17v4m-3 0h6',
    sfx:'M2 12h3l2-6 4 14 3-17 3 12 2-3h3',
    bgm:'M9 17V5l11-2v12 M9 17a3 3 0 1 1-3-3h3m11 1a3 3 0 1 1-3-3h3',
    voiceOff:'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 10a7 7 0 0 0 14 0M12 17v4m-3 0h6 M4 4l16 16',
    bgmOff:'M9 17V5l11-2v12 M9 17a3 3 0 1 1-3-3h3m11 1a3 3 0 1 1-3-3h3 M4 4l16 16',
    settings:'M4 6h16M8 3v6M4 12h16M15 9v6M4 18h16M10 15v6', minus:'M5 12h14', plus:'M5 12h14M12 5v14', close:'M6 9l6 6 6-6',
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
  const workspace = host.querySelector('.sb-workspace');
  let returnPosition;
  const prevBtn = find('prev-shot'), nextBtn = find('next-shot');
  const marker = node('span', 'timeline-marker', '▶ ');
  marker.setAttribute('aria-label', '预览镜头');
  const player = createContinuousPlayer({preview:project?.preview,onBlocked: message => {
    pause();
    blocked = message;
    render();
  }});
  // 展开时上一镜/下一镜只定位播放头并暂停，不改编辑镜；收起后由分镜页原有逻辑接管。
  listen(document,'click', event => {
    if (root.hidden) return;
    const btn = event.target instanceof Element ? event.target.closest('#prev-shot, #next-shot') : null;
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    const m = model();
    const index = m.picture.findIndex(s => s.start <= head && head < s.end);
    const target = index >= 0 ? m.picture[index + (btn === prevBtn ? -1 : 1)]
      : btn === prevBtn ? m.picture.findLast(s => s.end <= head) : m.picture.find(s => s.start > head);
    if (!target) return;
    pause();
    head = target.start;
    render();
  }, true);
  // 播放镜与编辑镜不同时提供「编辑此镜」：沿用已有切镜确认，手机确认成功后收起回表单。
  const editBtn = node('button', 'btn ui-press timeline-edit', '编辑此镜');
  editBtn.type = 'button';
  editBtn.hidden = true;
  editBtn.onclick = () => {
    pause();
    const shot = view.picture.find(s => s.start <= head && head < s.end);
    if (!shot || shot.key === selected) return;
    Promise.resolve(select(shot.key)).then(ok => {
      if (!ok) return; // 取消：编辑镜、游标和输入全部保留
      render();
      if (compactTimeline.matches) close();
    });
  };
  function close() {
    setSettingsOpen(false);
    restoreChrome();
    if (dragPointer !== null) { head = dragStart; dragPointer = null; }
    pause();
    cancelMetadata();waveObserver?.disconnect();
    scrollLeft = root.querySelector('.timeline-scroll')?.scrollLeft ?? 0;
    root.hidden = true;
    editBtn.remove();
    marker.remove();
    const index = current.findIndex(s => s.key === selected);
    find('show-meta').hidden = false;
    find('shot-position').textContent = index < 0 ? '暂无镜头' : `${index + 1} / ${current.length} · ${displayShot(current[index])}`;
    prevBtn.disabled = index <= 0;
    nextBtn.disabled = index < 0 || index === current.length - 1;
    player.reset(); // 收起即停止时钟和所有媒体，作废媒体加载
    if (returnPosition?.key === selected) workspace.scrollTop = returnPosition.scroll;
    returnPosition = null;
    toggle.setAttribute('aria-expanded','false');
    toggle.focus({preventScroll:true});
  }
  function render() {
    // 元数据返回时不能替换正在捕获指针的秒尺，松手或取消时再重绘。
    if (dragPointer !== null) return;
    const m = model();
    head = Math.min(head, m.end);
    view = m;
    if(m.unbound?.length && playing){playing=false;cancelAnimationFrame(raf);player.reset();}
    if (root.hidden) return;
    const previous = root.querySelector('.timeline-scroll');
    const oldTop = previous?.scrollTop ?? 0;
    const oldScroll = previous?.clientWidth ? previous.scrollLeft : scrollLeft;
    const focus = (root.contains(document.activeElement)||navSlot?.contains(document.activeElement)) ? document.activeElement.dataset.focus : null;
    waveObserver?.disconnect();
    waveObserver=null;
    restoreChrome();
    root.replaceChildren();
    const bar = node('div','timeline-bar');
    const playBtn = button('', togglePlay);
    playBtn.append(node('span'));
    playBtn.classList.add('timeline-play');
    playBtn.dataset.focus = 'play';
    const time = node('span','timeline-clock');
    time.setAttribute('role','timer');
    time.setAttribute('aria-label','播放进度');
    time.append(node('b','',clock(head)), node('span','timeline-total',(compactTimeline.matches?'':' / ') + clock(m.end)));
    const modes = node('div','timeline-modes');
    for (const [id,label] of [['original','原稿'],['draft','草稿预排']]) {
      const b = button(label, () => {
        modeChosen = true;
        if (mode === id) return;
        pause(); // 切模式先暂停
        const from = (view || model()).picture.find(s => s.start <= head && head < s.end);
        const offset = from ? head - from.start : 0;
        mode = id;
        const nextModel = model();
        const to = from && nextModel.picture.find(s => s.key === from.key);
        // 优先保留播放镜和段内偏移；无匹配镜则把时间限制在新范围内。
        head = to ? (offset < to.end - to.start ? to.start + offset : to.start) : Math.max(0, Math.min(head, nextModel.end));
        render();
      });
      b.dataset.focus = id;
      b.setAttribute('aria-pressed',String(mode === id));
      b.replaceChildren(node('span', '', label));
      b.setAttribute('aria-label',label);modes.append(b);
    }
    const muteBox = node('div','timeline-mute');
    muteBox.setAttribute('role','group');
    muteBox.setAttribute('aria-label','单轨静音');
    for (const [key,label,name] of [['voice','配音','静音配音轨'],['bgm','BGM','静音配乐轨']]) {
      const b = button(name, () => setMuted(key, !mute[key]));
      b.replaceChildren(glyph(mute[key] ? `${key}Off` : key), node('span','',label));
      b.dataset.focus = `mute-${key}`;
      b.setAttribute('aria-pressed',String(mute[key]));
      b.setAttribute('aria-label',name);
      b.title = name;
      b.disabled = !m[key].length; // 没有该音轨时禁用，不提供无效控件
      muteBox.append(b);
    }
    if(m.sfx?.length){
      // Keep the mobile transport at two fixed rows. When a third role is
      // present the same two-button space becomes a single monitor mixer.
      const opener=button('轨道监听',()=>{
        const d=node('dialog','timeline-track-sheet timeline-monitor-sheet');d.setAttribute('aria-label','轨道监听');
        const title=node('header');title.append(node('h2','','轨道监听'),modalCloseButton('关闭',()=>d.close()));
        const body=node('div','timeline-sheet-body');
        for(const [role,name] of [['voice','旁白'],['bgm','配乐'],['sfx','音效']]){
          const b=button(name,()=>{setMuted(role,!mute[role]);state();});
          const state=()=>{b.replaceChildren(glyph(role),node('span','',name),node('small','',mute[role]?'已静音':'监听中'));b.setAttribute('aria-pressed',String(mute[role]));};
          b.disabled=!m[role].length;b.setAttribute('aria-label','静音'+name+'轨');b.dataset.listen=role;state();body.append(b);
        }
        d.append(title,body);d.addEventListener('close',()=>{d.remove();root.querySelector('.timeline-monitor-open')?.focus({preventScroll:true});},{once:true});host.append(d);d.showModal();
      });
      opener.classList.add('timeline-monitor-open');opener.setAttribute('aria-label','轨道监听');opener.append(glyph('sfx'));muteBox.replaceChildren(opener);
    }
    const zoom = node('div','timeline-zoom');
    function rescale(value) {
      const offset = head * scale - scroller.scrollLeft;
      scale = Math.min(300,Math.max(0.01,value));
      render();
      setScroll(root.querySelector('.timeline-scroll'), head * scale - offset);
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
    fit.replaceChildren(node('span', '', '适配全片'));
    fit.dataset.focus = 'fit'; fit.dataset.glyph='fit'; fit.setAttribute('aria-label','适配全片');
    zoom.append(iconButton('minus','缩小',()=>rescale(scale/1.4)),range,
      iconButton('plus','放大',()=>rescale(scale*1.4)),fit);
    const collapse = button('收起',close);
    collapse.classList.add('timeline-close');collapse.setAttribute('aria-label','收起');
    collapse.replaceChildren(glyph('close'), node('span', '', '收起'));
    const settings=node('div','timeline-settings');
    const settingsPanel=node('div','timeline-settings-panel');
    const settingsButton=button('缩放与监听',()=>setSettingsOpen(!settingsOpen));
    settingsButton.classList.add('timeline-settings-toggle');
    settingsButton.dataset.focus='settings';
    settingsButton.setAttribute('aria-label','缩放与监听');
    settingsButton.setAttribute('aria-expanded',String(settingsOpen));
    settingsButton.setAttribute('aria-controls','timeline-settings-panel');
    settingsButton.title='调整（缩放与监听）';
    settingsButton.replaceChildren(glyph('settings'),node('span','','缩放与监听'));
    settingsPanel.id='timeline-settings-panel';
    settings.dataset.open=String(settingsOpen);
    settingsPanel.append(muteBox,zoom,diag.reportControls());
    settings.append(settingsButton,settingsPanel);
    if(compactTimeline.matches&&navSlot){
      navSlot.hidden=false;
      navSlot.append(collapse);
      bar.append(playBtn,time,transport,modes,settings);
      if(navMenu)navMenu.append(showMeta);
    }else bar.append(node('strong','','时间轴'),playBtn,time,modes,settings,collapse);

    root.append(bar);
    const alertText = error
      || (blocked ? (blocked.startsWith('连续预览已就绪')?blocked:`播放受阻${blocked === '播放受阻，点击重试' ? '' : '：' + blocked}，点击重试`) : '')
      || (m.end <= 0 ? `没有可播放的片段${m.unplaced.length ? `：待定位 ${m.unplaced.map(s => s.id || '缺编号').join('、')}` : ''}` : '')
      || (mode === 'draft' && m.unbound?.length ? m.unbound.length+' 个待准备镜头未绑定画面。补齐后预览及导出。' : '')
      || (mode === 'draft' && m.exportBlock ? '预估切点 · '+m.exportBlock+' 画面 '+clock(m.pictureEnd)+'，轨道 '+clock(m.end)+'。' : '')
      || (mode === 'draft' && m.notes?.length ? m.notes.slice(0,3).join('；')+(m.notes.length>3?'…':'') : '');
    if (alertText) {
      if(mode==='draft'&&m.unbound?.length&&onResolveUnbound){
        const note=node('div','timeline-note timeline-note--alert timeline-note--resolve');
        note.append(node('span',null,m.unbound.length+' 镜未绑定画面，无法播放'));
        const resolve=button('补画面',()=>{pause();void onResolveUnbound(m.unbound[0].key);});
        resolve.classList.add('btn--primary');resolve.dataset.glyph='image';note.append(resolve);root.append(note);
      }else root.append(node('p','timeline-note timeline-note--alert', alertText));
    }
    else if(mode==='draft') {
      const hints=[];
      if(editHost.edits?.authored?.cues===undefined && m.captions.length) hints.push('原稿镜头绑定字幕随画面移动');
      if([...m.voice,...m.bgm].some(c=>!c.assetId)) hints.push('原稿音轨不拉伸');
      if(hints.length){const hint=node('p','timeline-note timeline-note--info','预估切点 · '+hints.join('；')+'。');root.append(hint);settingsPanel.append(node('p','timeline-settings-hint',hint.textContent));}
    }
    if(mode==='draft' && (onEdit||onExport)) {
      const active=m.picture.find(s=>s.start<=head && head<s.end && s.key===selected)??m.picture.find(s=>s.key===selected);
      const {editor:ed,exportArea}=makeTimelineEditor({shot:current.find(s=>s.key===selected),part:active,head:()=>head,
        edits:editHost.edits??{},captions:projection.captions??[],shots:current.map(s=>({...s,displayId:displayShot(s)})),editable:Boolean(editHost.editable&&onEdit),
        canExport:Boolean(editHost.canExport&&!m.exportBlock&&!error),exportBlocked:m.exportBlock||error,section:editorSection,onSection:value=>{editorSection=value;},onExport,restoreFocus:id=>root.querySelector('[data-focus="'+id+'"]')?.focus({preventScroll:true}),onEdit:async next=>{pause();return await onEdit(validateTimelineEdits(next,current));}});
      ed.open=editorOpen;ed.ontoggle=()=>{if(ed.isConnected){editorOpen=ed.open;anchorInspector();if(!ed.open&&precisionOpen)setSettingsOpen(false,true);}};
      const inspector=node('div','timeline-inspector');
      if(onRenderJobs){
        const blocked=Boolean(m.exportBlock||error||m.unbound?.length);
        const mayExport=()=>!blocked&&(project?.canExport?.()??editHost.canExport);
        const restoreExportFocus=()=>{if(!host.querySelector('dialog[open]'))(root.querySelector('.timeline-render-open')??navSlot?.querySelector('.timeline-render-open'))?.focus({preventScroll:true});};
        const open=button(m.unbound?.length?'成片记录':'导出成片',()=>openRenderJobs(onRenderJobs,mayExport(),restoreExportFocus));
        open.dataset.focus='render-open';
        open.classList.add('timeline-render-open');open.classList.toggle('btn--primary',mayExport());open.dataset.timelineBlocked=String(blocked);
        if(!mayExport())open.title='可查看成片记录，当前导出尚未就绪';open.dataset.glyph=m.unbound?.length?'clock':'export';exportArea.append(open);
      }
      if(compactTimeline.matches&&navSlot){
        settingsPanel.append(ed);
        for(const b of exportArea.querySelectorAll('button')){
          b.setAttribute('aria-label',b.textContent);
          b.textContent=b.classList.contains('timeline-export-button')?'校样':b.dataset.glyph==='clock'?'成片':'导出';
        }
        navSlot.append(exportArea);
        anchorInspector();
      }else{inspector.append(ed,exportArea);root.append(inspector);anchorInspector();}
    }
    const tracks = node('div','timeline-tracks');
    const rail = node('div','timeline-rail');
    rail.append(node('span','timeline-units','秒'));
    const scroller = node('div', 'timeline-scroll');
    const canvas = node('div', 'timeline-canvas');
    canvas.style.width = Math.max(1,m.end * scale + 2) + 'px';
    const ruler = node('div', 'timeline-ruler'); ruler.tabIndex = 0; ruler.setAttribute('role', 'slider'); ruler.setAttribute('aria-label', '播放头'); ruler.setAttribute('aria-valuemin', '0'); ruler.setAttribute('aria-valuemax', String(m.end)); ruler.setAttribute('aria-valuenow', String(head));
    ruler.style.width = canvas.style.width; // 尺宽锁定为定标宽度，秒和像素保持成比例（避免被 min-width 拉伸后拖动映射失真）
    ruler.dataset.focus = 'ruler';
    const position = event => Math.max(0, Math.min(m.end, (event.clientX - ruler.getBoundingClientRect().left) / scale));
    ruler.title = '拖动定位，方向键步进一秒';
    ruler.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary) return;
      pause(); // 按下即暂停
      dragStart = head;
      ruler.focus({preventScroll:true});
      dragPointer = e.pointerId;
      ruler.setPointerCapture(e.pointerId);
      ruler.onpointermove(e);
    };
    ruler.onpointermove = e => {
      if (!ruler.hasPointerCapture(e.pointerId)) return;
      head = position(e); // 拖动实时预览画面和字幕，不切编辑镜
      paintHead();
      syncPlayer();
    };
    ruler.onpointerup = e => {
      if (!ruler.hasPointerCapture(e.pointerId)) return;
      dragPointer = null;
      head = dragStart;
      seek(position(e),true);
    };
    ruler.onpointercancel = () => { dragPointer = null; head = dragStart; render(); };
    ruler.onkeydown = e => {
      if (e.key === 'Escape' && dragPointer !== null) { if (ruler.hasPointerCapture(dragPointer)) ruler.releasePointerCapture(dragPointer); dragPointer = null; head = dragStart; render(); return; }
      if (['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) { e.preventDefault(); seek(e.key === 'Home' ? 0 : e.key === 'End' ? m.end : head + (e.key === 'ArrowRight' ? 1 : -1), true); }
    };
    const canEditTrack=()=>mode==='draft'&&editHost.editable&&onEdit&&!current.some(s=>s.locked);
    const commit=next=>{if(!canEditTrack())throw Error('草稿只读或有锁定镜头。');return onEdit(validateTimelineEdits(next,current));};
    const editSheet=(kind,id)=>{
      pause();
      openTrackSheet({kind,id,head,model:m,currentEdits:()=>editHost.edits??{},assetMap:()=>assets,commit,project,canGenerate:()=>editHost.canExport,
        hasLegacyCaptions:Boolean(projection.captions?.length),legacyNarrationText:projection.narrationText??'',hasLegacySound:Boolean(kind==='voice'?projection.voiceover:kind==='bgm'?projection.bgm:false),
        restoreFocus:()=>root.querySelector(id?'[data-authored-id="'+CSS.escape(id)+'"]':'[data-add-track="'+kind+'"]')?.focus({preventScroll:true})});
    };
    if(canEditTrack()){
      const lock=button('吸附',()=>{snap=!snap;render();});lock.className='timeline-snap';lock.setAttribute('aria-label','切点吸附');lock.setAttribute('aria-pressed',String(snap));lock.title='拖动时吸附到切点或播放头';rail.firstChild.replaceChildren(lock);
    }
    const edgesFor=item=>[0,head,...[...m.picture,...m.captions,...m.voice,...m.bgm,...(m.sfx??[])].filter(x=>x!==item).flatMap(x=>[x.start,x.end])];
    const step = Math.max(1, Math.ceil(60 / scale));
    canvas.style.setProperty('--step',step*scale+'px');
    for (let t = 0; t * scale < m.end * scale - 32; t += step) { const tickMark = node('span', 'timeline-tick', `${t}s`); tickMark.style.left = `${t * scale}px`; ruler.append(tickMark); }
    canvas.append(ruler);
    const soundByUrl = new Map([...assets.values()].filter(a=>a.kind==='audio').map(a=>[a.url,a]));
    for (const [name, list, kind] of [['画面',m.picture,'picture'],['字幕',m.captions,'captions'],['配音',m.voice,'voice'],['BGM',m.bgm,'bgm'],...(mode==='draft'?[['音效',m.sfx??[],'sfx']]:[])]) {
      const row = node('div', `timeline-row timeline-${kind}`); row.setAttribute('aria-label', name);
      const label = node('span','timeline-label',name);
      label.prepend(glyph(kind));
      if(kind==='picture'&&mode==='draft'&&editHost.editable&&onEdit&&current.some(s=>s.key===selected&&!s.locked)&&list.some(item=>item.key===selected)){
        const precision=button('',()=>{pause();editorSection='clip';editorOpen=true;settingsOpen=true;precisionOpen=true;render();root.querySelector('[data-focus="trim-tab"]')?.focus({preventScroll:true});});
        precision.className='timeline-add-track';precision.dataset.focus='precision';precision.setAttribute('aria-label','精剪画面');precision.title='精剪画面 · 入点、出点及分割';
        precision.dataset.glyph='scissors';precision.append(node('span','','精剪'));label.replaceChildren(precision);label.classList.add('timeline-label--edit');
      }
      if(kind!=='picture'&&canEditTrack()){
        const name={captions:'字幕',voice:'旁白',bgm:'配乐',sfx:'音效'}[kind],add=button('',()=>editSheet(kind));add.className='timeline-add-track';add.dataset.addTrack=kind;
        add.setAttribute('aria-label','添加'+name);add.title='添加'+name;add.append(glyph(kind),node('span','',name),node('b','','＋'));label.replaceChildren(add);label.classList.add('timeline-label--edit');row.classList.add('timeline-row--edit');
      }
      rail.append(label);
      if (!list.length) row.append(node('span', 'timeline-empty', `${kind === 'picture' ? '暂无可定位画面' : kind === 'captions' ? '无时间字幕或时间未知' : audioStatus[kind] || '未指定'}`));
      const lanes = [];
      for (const item of list) {
        const clip = kind === 'picture' ? button('', () => seek(item.start, false, item.key)) : (item.id&&canEditTrack()?button('',()=>editSheet(kind,item.id)):node('div'));
        clip.className = 'timeline-clip'; clip.style.left = `${item.start * scale}px`; clip.style.width = `${(item.end-item.start)*scale}px`;
        if (kind === 'picture') {
          clip.dataset.focus = 'clip-' + row.childElementCount;
          let lane = lanes.findIndex(end => end <= item.start);
          if (lane < 0) lane = lanes.length;
          lanes[lane] = item.end;
          clip.style.top = `${4 + lane * 48}px`;
        }
        const asset = kind === 'picture' && item.source ? assets.get(`制作/${item.source}`) : null;
        const face=kind==='picture'?node('span','timeline-picture-face'):clip;
        if(face!==clip)clip.append(face);
        if (asset?.kind === 'video') clip.classList.add('timeline-clip--video');
        if (asset && (asset.kind === 'image' || asset.kind === 'video')) {
          // Always render track thumbnails as cached images; never mount extra video players.
          const media = node('img', 'timeline-thumb');
          media.alt = '';
          media.loading = 'lazy';
          media.decoding = 'async';
          media.addEventListener('error', () => {
            if (asset.kind === 'image' && !media.dataset.fallback) {
              media.dataset.fallback = '1';
              media.src = workspaceUrl(asset.url);
            }
          });
          media.src = thumbUrl(asset.url);
          face.append(media);
        }
        face.append(node('span', '', kind === 'picture' ? `${item.displayId || item.id || '缺编号'} · ${shortTime(item.end-item.start)}秒${asset || assetStatus !== 'ready' ? '' : ' · 缺媒体'}` : item.text || name));
        if(kind==='picture' && item.draftAdded && !item.source)clip.classList.add('timeline-clip--planned');
        if(kind==='picture' && mode==='draft' && editHost.editable && onEdit && !item.locked) {
          attachTrimHandles(clip,item,{scale,pause,snapping:()=>snap,anchors:edgesFor(item),getParts:()=>editHost.edits?.clips?.[item.id]??[{in:0,out:item.duration}],
            commit:parts=>onEdit(validateTimelineEdits({...editHost.edits,clips:{...editHost.edits?.clips,[item.id]:parts}},current)),
            onError:message=>{error=message;render();}});
        }
        const sound=soundByUrl.get(item.url);
        if(sound){
          const wave=trackWave(sound,item);
          clip.prepend(wave.canvas);wave.canvas._show=wave.show;
        }
        const authored=kind!=='picture'&&canEditTrack()&&item.id&&((kind==='captions'?editHost.edits?.authored?.cues:editHost.edits?.authored?.audioClips)??[]).some(c=>c.id===item.id);
        if(authored){
          clip.dataset.authoredId=item.id;clip.classList.add('timeline-editable-clip');clip.setAttribute('aria-label','编辑'+({captions:'字幕',voice:'旁白',bgm:'配乐',sfx:'音效'}[kind])+'：'+(item.text??item.id));
          let lane=lanes.findIndex(end=>end<=item.start);if(lane<0)lane=lanes.length;lanes[lane]=item.end;clip.style.top=(lane*44)+'px';
          const anchors=edgesFor(item);
          attachTrackDrag(clip,{...item,assetKey:sound&&assetKey(sound)},{scale,anchors,pause,snapping:()=>snap,canEdit:canEditTrack,open:()=>editSheet(kind,item.id),error:message=>{error=message;render();},
            commit:async(edge,d)=>{
              const edits=editHost.edits,auth=edits.authored,key=kind==='captions'?'cues':'audioClips',next=auth[key].map(p=>{
                if(p.id!==item.id)return p;const r={...p},add=(key,d)=>r[key]=+(r[key]+d).toFixed(3);
                if(edge!=='out')add('start',d);
                if(kind==='captions'){if(edge!=='in')add('end',d);}
                else if(edge)add(edge==='in'?'sourceIn':'sourceOut',d);
                return r;
              });
              if(kind==='captions')next.sort((a,b)=>a.start-b.start);
              if(await commit({...edits,authored:{...auth,[key]:next}})===false)throw Error('片段未修改。');
            }});
        }
        if (kind === 'picture' && item.key === selected) clip.setAttribute('aria-current', 'true');
        clip.title = `${name} ${shortTime(item.start)}–${shortTime(item.end)} 秒`; row.append(clip);
      }
      if (kind === 'picture' && lanes.length > 1) row.style.height = label.style.height = `${4 + lanes.length * 48}px`;
      if(kind!=='picture'&&lanes.length>1)row.style.height=label.style.height=(lanes.length*44)+'px';
      canvas.append(row);
    }
    const line = node('div','timeline-head'); line.style.left = `${head*scale}px`; canvas.append(line);
    scroller.append(canvas); tracks.append(rail,scroller); root.append(tracks);
    waveObserver=new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting){waveObserver?.unobserve(e.target);void e.target._show?.();}},{root:scroller});
    for(const c of scroller.querySelectorAll('.timeline-clip-wave'))waveObserver.observe(c);
    setScroll(scroller, oldScroll);
    if (lastHead !== head && (head * scale < scroller.scrollLeft ||
        head * scale + 2 > scroller.scrollLeft + scroller.clientWidth)) {
      setScroll(scroller, Math.max(0, head * scale - scroller.clientWidth / 2));
    }
    // 手动横滚暂停跟随，重新播放恢复
    rail.scrollTop = scroller.scrollTop = oldTop;
    let lastLeft = scroller.scrollLeft;
    scroller.addEventListener('scroll', () => {
      rail.scrollTop = scroller.scrollTop;
      if (lastLeft !== scroller.scrollLeft && performance.now() - progScroll >= 80) follow = false;
      lastLeft = scroller.scrollLeft;
    }, {passive:true});
    lastHead = head;
    if (focus) (root.querySelector('[data-focus="' + focus + '"]')??navSlot?.querySelector('[data-focus="' + focus + '"]'))?.focus({preventScroll:true});
    const needsAttention=m.unplaced.length||m.voice.some(v=>v.end>Math.max(0,...m.picture.map(s=>s.end)));
    const note = node('p','timeline-note '+(!alertText&&needsAttention?'timeline-note--alert':'timeline-note--position'), noteLine(m));
    root.append(note);
    refs = {playBtn, timeText:time.firstChild, ruler, line, scroller, note};
    paintButton();
    paintHead();
    syncPlayer();
  }
  const pendingAudio = new Set();
  let needsMetadata = false;
  function cancelMetadata() {
    generation++;
    if (pendingAudio.size) needsMetadata = true;
    for (const audio of pendingAudio) {
      audio.onloadedmetadata = audio.onerror = null;
      audio.removeAttribute('src');
      audio.load();
    }
    pendingAudio.clear();
  }
  function loadAudio(resume = false) {
    cancelMetadata();
    if (!resume) { voice = []; bgm = []; audioStatus = {}; }
    needsMetadata = root.hidden;
    if (needsMetadata) return;
    const ticket = generation;
    for (const [key, field] of [['voice','voiceover'], ['bgm','bgm']]) {
      if (resume && (key === 'voice' ? voice : bgm).length) continue;
      const path = projection[field]; if (!path) continue;
      const asset = assets.get(`制作/${path}`);
      if (!asset || asset.kind !== 'audio') { if (assetStatus === 'ready'){ audioStatus[key] = '指定媒体缺失或尚未收录';diag.note('metadata.unindexed',{role:key}); } continue; }
      audioStatus[key] = '时长未知';
      const audio = document.createElement('audio');
      pendingAudio.add(audio);
      audio.preload = 'metadata';
      audio.onloadedmetadata = () => {
        if (ticket !== generation || !pendingAudio.delete(audio)) return;
        diag.note('metadata.loaded',{role:key,duration:Number.isFinite(audio.duration)?audio.duration:null});
        if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
        const end = key === 'bgm' && projection.bgmEnd ? Math.min(audio.duration, projection.bgmEnd) : audio.duration;
        const item = {start:0,end,mediaDuration:audio.duration,url:asset.url,text:asset.name + (key === 'bgm' && !projection.bgmEnd ? ' · 播放范围未知（文件时长）' : '')};
        if (key === 'voice') voice = [item]; else bgm = [item];
        delete audioStatus[key];
        render();
      };
      audio.onerror = () => {
        if (ticket !== generation || !pendingAudio.delete(audio)) return;
        diag.note('metadata.error',{role:key,code:audio.error?.code??null});audioStatus[key] = '媒体无法解码，时长未知';
        render();
      };
      audio.src = diag.mediaUrl(workspaceUrl(asset.url));
    }
    render();
  }
  // 空格仅在时间轴非表单区域切换播放；按钮和输入保留原生行为。
  root.addEventListener('keydown', e => {
    if(e.key==='Escape'&&settingsOpen&&e.target.closest?.('.timeline-settings,.timeline-editor')){setSettingsOpen(false,true);return;}
    if (e.key !== ' ' && e.key !== 'Spacebar') return;
    if (e.target instanceof Element && e.target.closest('input, textarea, select, button, a, summary')) return;
    e.preventDefault();
    togglePlay();
  });
  // 离页停止时钟和所有媒体；bfcache 恢复时重建预览，不自动播放。
  listen(window,'pagehide', () => { pause(); cancelMetadata(); player.reset(); });
  listen(window,'pageshow', () => { if (!root.hidden) { if (needsMetadata) loadAudio(true); else render(); } });
  return {
    open(focus = true) {
      host.querySelectorAll('#media video, #media audio').forEach(el => el.pause()); // 展开即暂停原单镜预览
      if (root.hidden && matchMedia('(max-width: 999px)').matches) {
        returnPosition = {key:selected, scroll:workspace.scrollTop};
        workspace.scrollTop = 0;
      }
      root.hidden = false;
      toggle.setAttribute('aria-expanded','true');
      const transport = host.querySelector('.sb-transport');
      if (transport && !editBtn.isConnected) transport.insertBefore(editBtn, find('next-shot'));
      if (needsMetadata) loadAudio(true); else render();
      if (focus) root.querySelector('.timeline-ruler')?.focus({preventScroll:true});
    },
    dispose(){pause();cancelMetadata();player.reset();waveObserver?.disconnect();restoreChrome();},
    close,
    async selectFromList(key) {
      pause();
      if (key !== selected) return select(key);
      const shot = view.picture.find(s => s.key === key);
      if (shot) { head = shot.start; render(); }
    },
    setSource(data) { source = data.shots; projection = {...projection, captions:data.captions}; },
    reset() { host.querySelector('dialog.timeline-track-sheet[open]')?.close();pause(); player.reset(); cancelMetadata(); projection = {captions:[]}; assets = new Map(); assetStatus = 'loading'; voice = []; bgm = []; audioStatus = {}; error = ''; blocked = ''; render(); },
    setProjection(data) { projection = data; loadAudio(); },
    setError(message) { error = message; render(); },
    setAssets(data, ready = true) { assets = data; assetStatus = ready ? 'ready' : 'error'; loadAudio(); },
    update(shots, key, options={}) {
      editHost=options;
      const changed = selected !== key;
      current = shots; selected = key;
      // A newly authored project has no original timeline to play. Preserve
      // explicit mode changes, including a deliberate look at the empty original.
      if (!modeChosen && !source.some(s=>!s.draftAdded) && (current.some(s=>s.draftAdded)||(!source.length&&editHost.editable))) mode = 'draft';
      if (changed) {
        pause(); // 请求编辑对应镜成功：暂停并定位到该镜起点
        const shot = model().picture.find(s => s.key === key);
        if (shot) head = shot.start;
      }
      render();
    },
  };
}

function createPlayer({onBlocked} = {}) {
  const notify = typeof onBlocked === 'function' ? onBlocked : () => {};
  const DRIFT = 0.1, STALL_MS = 4000;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const fmt = shortTime;
  const segKey = s => `${s.key ?? ''}|${s.source ?? ''}|${s.start}`;
  const assetOf = (seg, assets) => seg.source && assets instanceof Map ? assets.get(`制作/${seg.source}`) ?? null : null;

  let gen = 0, view = null, media = null, prepared = null, missingSeg = null;
  let lastModel, lastSig = '', lastAssets = null, lastHead = 0, lastPlaying = false;
  let blocked = false, blockedMsg = '', decodeBroken = false, stalled = false, stallTimer = 0;
  let cur = {seg:null, beyond:false, mode:'original'}; // 最近一帧画面态：供 block 异步落地后立即重绘
  const sound=new Map(),muted={voice:false,bgm:false,sfx:false};
  let audioContext=null,stallAt=null,expectedPicture='none',expectedVideoTime=null,lastSegment=null;
  // A separate slot per authored id is essential: two effects (or two voice
  // clips) may overlap and may even reference the very same source file.
  const activeSound=(m,head)=>['voice','bgm','sfx'].flatMap(role=>(m[role]??[]).filter(s=>s.start<=head&&head<s.end).map(item=>({role,item,id:item.id?'clip:'+item.id:'legacy:'+role})));
  const setMuted=(role,value)=>{muted[role]=value;for(const s of sound.values())if(s.role===role)s.el.muted=value;};
  function startAudio(m){
    if(![...m.voice,...m.bgm,...(m.sfx??[])].some(c=>c.id))return;
    const Ctx=window.AudioContext??window.webkitAudioContext;
    if(Ctx){
      if(!audioContext){audioContext=new Ctx();diag.watchAudioContext(audioContext);}
      diag.observePromise(null,audioContext.resume(),'audio.resume').catch(()=>block('音频输出未获许可，请点击重试'));
    }else diag.note('audio.context.unavailable');
  }
  const labelText = (mode, seg, beyond, running) => {
    const modeText = mode === 'draft' ? '草稿预排' : '原稿';
    return beyond
      ? `${modeText} · ${running ? '画面已结束，配音继续' : '已暂停 · 画面已结束'}`
      : `${modeText} · ${running ? '正在播放' : '已暂停'}${seg ? ` ${seg.displayId || seg.id || '缺编号'} ${fmt(seg.start)}–${fmt(seg.end)} 秒` : ''}`;
  };

  let captionY=null,captionSize=null, sizing=null, observedMedia=null;
  function alignCaption(){
    if(!view)return;
    if(!media?.el){for(const prop of ['bottom','left','right','font-size'])view.caption.style.removeProperty(prop);return;}
    const frame=media.el.getBoundingClientRect(), pane=view.root.getBoundingClientRect();
    // ASS coordinates use the composed 1080x1920 film, not the whole monitor panel.
    const h=Math.min(frame.height,frame.width*16/9),w=h*9/16;
    if(captionSize)view.caption.style.fontSize=h*captionSize/1920+"px";else view.caption.style.removeProperty("font-size");
    const inset=Math.max(0,(frame.width-w)/2)+(captionSize?w*80/1080:0);
    view.caption.style.left=Math.max(4,frame.left-pane.left+inset+4)+'px';
    view.caption.style.right=Math.max(4,pane.right-frame.right+inset+4)+'px';
    const bottom=pane.bottom-frame.top-(frame.height-h)/2-h;
    view.caption.style.bottom=Math.max(0,bottom+(Number.isFinite(captionY)?h*(1-captionY/1920):10))+'px';
  }
  function ensureDom() {
    if (view?.root?.isConnected) return view;
    const monitor = host.querySelector('.sb-monitor');
    if (!monitor) return null;
    const root = el('div', 'timeline-preview');
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', '时间轴连播画面');
    const label = el('p', 'timeline-preview-label');
    label.setAttribute('aria-live', 'polite');
    const caption = el('p', 'timeline-preview-caption');
    caption.hidden = true;
    const note = el('p', 'timeline-preview-note');
    note.hidden = true;
    note.setAttribute('aria-live', 'polite');
    root.append(label, caption, note);
    const retryBtn = el('button', 'btn ui-press', '重试加载');
    retryBtn.type = 'button';
    retryBtn.hidden = true;
    retryBtn.onclick = retry;
    root.append(retryBtn);
    for (const stale of monitor.querySelectorAll('.timeline-preview')) if (stale !== root) stale.remove();
    monitor.insertBefore(root, monitor.querySelector('.sb-media'));
    view = {root, label, caption, note, retryBtn};
    sizing?.disconnect();sizing=observeResize(alignCaption);sizing.observe(root);
    return view;
  }

  function makeMedia(kind, url) {
    const ticket = gen;
    let node;
    if (kind === 'video') {
      node = document.createElement('video');
      node.muted = true; // 时间轴连播里视频静音，声音只走配音/配乐两条音轨
      node.playsInline = true;
      node.preload = 'auto';
      node.addEventListener('canplay', () => { if (ticket === gen && media?.el === node) node.hidden = false; });
      node.addEventListener('loadedmetadata', () => { if (ticket === gen && media?.el === node) applyPosition(lastHead, lastPlaying); });
    } else {
      node = document.createElement('img');
      node.alt = '';
      node.decoding = 'async';
      node.draggable = false;
      node.addEventListener('load', () => { if (ticket === gen && media?.el === node) node.hidden = false; });
    }
    node.addEventListener('error', () => {
      if (ticket !== gen || media?.el !== node) return;
      decodeBroken = true;
      node.hidden = true;
      view.note.textContent = media.shotId + ' 无法解码';
      view.note.hidden = view.retryBtn.hidden = false;
      view.root.classList.add('timeline-preview--error');
    });
    node.hidden = true;
    node.src = kind==='video'?diag.watch(node,previewUrl(url),'picture','timeline'):diag.mediaUrl(previewUrl(url));
    return node;
  }

  // 释放：停播并断开 src，避免收起后仍在缓冲或出声（旧回调也不得恢复播放）。
  function release(node) {
    diag.releaseObservedMedia(node);node.remove();
  }
  function dropMedia() { if (media) { release(media.el); media = null; } }
  function dropPrepared() { if (prepared) { release(prepared.el); prepared = null; } }
  function pauseAll() {
    if (media?.kind === 'video' && !media.el.paused) media.el.pause();
    for (const slot of sound.values()) if (slot?.el && !slot.el.paused) slot.el.pause();
  }

  function stallStart(picture,soundPending) {
    if (blocked) return;
    if(!stalled){stallAt=performance.now();diag.note('timeline.wait.begin',{head:lastHead,picture:Boolean(picture),audio:Boolean(soundPending)});}
    stalled = true;
    if (!stallTimer) stallTimer = life.setTimeout(() => {
      stallTimer = 0;
      if (!blocked && lastPlaying) block('缓冲较慢，已暂停走时，点击重试');
    }, STALL_MS);
  }
  function stallEnd(reason='ready') {
    if(stalled){diag.note('timeline.wait.end',{reason,durationMs:Math.round(performance.now()-stallAt)});stallAt=null;}
    stalled = false;
    if (stallTimer) { clearTimeout(stallTimer); stallTimer = 0; }
  }

  // 播放拒绝或持续缓冲：停掉本段全部媒体并通知时间轴停表，用播放键重试。
  // 拒绝回调晚于本帧 paint 落地，且停表后不再有下一帧，所以这里要立即重绘受阻态。
  function block(message) {
    if (blocked) return;
    blocked = true;
    blockedMsg = message;
    diag.note('timeline.blocked',{reason:message.startsWith('缓冲')?'buffer_timeout':message.startsWith('音频')?'audio_permission':'play_failed',head:lastHead});
    stallEnd('blocked');
    pauseAll();
    if (view) {
      const label = labelText(cur.mode, cur.seg, cur.beyond, false);
      if (view.label.textContent !== label) view.label.textContent = label;
      if (view.note.textContent !== message) { view.note.textContent = message; view.note.hidden = false; }
      view.root.classList.add('timeline-preview--error');
      view.root.classList.remove('timeline-preview--loading');
    }
    notify(message);
  }

  // 只预备下一段图片，不对视频提前创建第二个 <video>，确保整页同时最多 1 个视频播放器。
  function prepareNext(list, index, assets) {
    const next = list[index + 1];
    const key = next ? segKey(next) : null;
    if (!next) { dropPrepared(); return; }
    if (prepared?.key === key) return;
    dropPrepared();
    const asset = assetOf(next, assets);
    if (!asset || asset.kind !== 'image') return;
    prepared = {key, kind:asset.kind, el:makeMedia(asset.kind, asset.url)};
  }

  function place(seg, assets) {
    const asset = assetOf(seg, assets);
    if (!asset || (asset.kind !== 'image' && asset.kind !== 'video')) {
      dropMedia();
      decodeBroken = false;
      missingSeg = seg.displayId || seg.id || '缺编号';
      return;
    }
    missingSeg = null;
    // 解码失败不在此处自动重建（避免逐帧反复重建）；恢复入口是 retry() 点击或数据变更
    if (media && media.key === segKey(seg) && media.url === asset.url) { media.seg = seg; return; }
    let node, kind;
    if (prepared && prepared.key === segKey(seg)) {
      node = prepared.el; kind = prepared.kind; prepared = null; // 直接接管，不释放
    } else {
      kind = asset.kind;
      node = makeMedia(kind, asset.url);
    }
    dropMedia();
    decodeBroken = false;
    media = {key:segKey(seg), seg, kind, url:asset.url, shotId:seg.displayId || seg.id || '缺编号', el:node};
    view.root.insertBefore(node, view.caption);
    decodeBroken = kind === 'video' ? Boolean(node.error) : node.complete && !node.naturalWidth;
  }

  // 视频按段内偏移定位；素材比区间长则到切点切断，比区间短则停在最后可用帧。
  function applyPosition(head, playing) {
    if (!media || decodeBroken || media.kind !== 'video') return;
    const seg = media.seg, node = media.el;
    if (node.readyState < 1) return;
    const offset = head - seg.start + (seg.localIn??0);
    const dur = Number.isFinite(node.duration) && node.duration > 0 ? node.duration : null;
    const baseIn=seg.source_in??0, knownOut=seg.source_out??dur??Infinity;
    const sourceSpan=knownOut-baseIn, authored=Object.hasOwn(seg,'source_in')||Object.hasOwn(seg,'source_out')||Object.hasOwn(seg,'hold_end');
    const rate=authored && Number.isFinite(sourceSpan) ? sourceSpan/Math.max(.2,(seg.duration??(seg.end-seg.start))-(seg.hold_end??0)) : 1;
    const limit = Math.min((seg.localOut??(seg.end-seg.start)),sourceSpan/rate);
    if(Number.isFinite(rate)&&rate>=.25&&rate<=4 && Math.abs(node.playbackRate-rate)>.001)node.playbackRate=rate;
    expectedPicture=offset>=limit?'hold':'video';
    if (offset >= limit) {
      if (!node.paused) node.pause();
      const hold = Math.max(0, baseIn+limit*rate - 0.05);expectedVideoTime=hold;
      if (Math.abs(node.currentTime - hold) > 0.05){diag.seekRequest(node,hold,'hold');node.currentTime=hold;}
      return;
    }
    const target = Math.max(0, baseIn + offset*rate);expectedVideoTime=target;
    if (!playing) {
      if (!node.paused) node.pause();
      if (Math.abs(node.currentTime - target) > 0.05){diag.seekRequest(node,target,'position');node.currentTime=target;}
      return;
    }
    if (node.paused && node.readyState >= 2) {
      const ticket = gen;
      diag.observePromise(node,node.play()).catch(err => { if (ticket === gen && media?.el === node && lastPlaying && err?.name !== 'AbortError') block('播放受阻，点击重试'); });
    }
    if (Math.abs(node.currentTime - target) > DRIFT){diag.seekRequest(node,target,'drift');node.currentTime=target;}
  }

  // 配音/配乐按各自区间播放；同 src 复用一个 audio 元素，只在起播、定位或漂移时校时。
  function dropSlot(id,s){s.source?.disconnect();s.gain?.disconnect();release(s.el);sound.delete(id);}
  function updateAudio(m,head,playing,active){
    const needed=new Set(active.map(a=>a.id));
    for(const [id,s] of sound){
      if(!needed.has(id)&&id.startsWith('clip:')){dropSlot(id,s);continue;}
      if(!needed.has(id)||!playing||blocked){if(!s.el.paused)s.el.pause();}
    }
    if(!playing||blocked)return;
    for(const {role,id,item} of active){
      if(!item.url)continue;
      let slot=sound.get(id);
      if(slot&&slot.url!==item.url){dropSlot(id,slot);slot=null;}
      if(!slot){
        const node=document.createElement('audio');
        node.preload='auto';node.muted=muted[role];if(item.id)node.dataset.clipId=item.id;
        slot={el:node,url:item.url,role,broken:false,fresh:true};
        sound.set(id,slot);
        if(item.id&&audioContext){
          slot.source=audioContext.createMediaElementSource(node);slot.gain=audioContext.createGain();slot.source.connect(slot.gain);slot.gain.connect(audioContext.destination);
        }
        node.addEventListener('error',()=>{if(sound.get(id)===slot)slot.broken=true;});
        view.root.append(node);node.src=diag.watch(node,workspaceUrl(item.url),role,'timeline');
      }
      if(slot.broken||stalled){if(!slot.el.paused)slot.el.pause();continue;}
      const t=head-item.start, duration=item.end-item.start, node=slot.el;
      const gain=10**((item.gainDb??0)/20)*Math.max(0,Math.min(1,item.fadeIn?t/item.fadeIn:1,item.fadeOut?(duration-t)/item.fadeOut:1));
      if(item.id){
        if(slot.gain)slot.gain.gain.value=gain;
        else node.volume=Math.max(0,Math.min(1,gain));
      }
      if(node.readyState<1)continue;
      const target=(item.sourceIn??0)+t;
      if(slot.fresh||Math.abs(node.currentTime-target)>DRIFT){diag.seekRequest(node,target,slot.fresh?'initial':'drift');node.currentTime=target;slot.fresh=false;}
      if(node.paused&&node.readyState>=2){
        diag.observePromise(node,node.play()).catch(err=>{if(sound.get(id)===slot&&lastPlaying&&err?.name!=='AbortError')block('播放受阻，点击重试');});
      }
    }
  }
  function audioNotes(active){
    return active.flatMap(({role,id,item})=>{const label={voice:'配音',bgm:'配乐',sfx:'音效'}[role];return !item.url?[label+'音轨缺失']:sound.get(id)?.broken?[label+'无法解码，已跳过']:[];});
  }

  function retry() {
    if (blocked || !decodeBroken || !media || !view) return;
    const {key, seg, kind, url, shotId} = media;
    dropMedia();
    decodeBroken = false;
    media = {key, seg, kind, url, shotId, el:makeMedia(kind, url)};
    view.root.insertBefore(media.el, view.caption);
    view.retryBtn.hidden = view.note.hidden = true;
    media.el.hidden = false;
    applyPosition(lastHead, lastPlaying);
  }

  function reset() {
    gen++;lastSegment=null;
    stallEnd('reset');
    pauseAll();
    for(const [id,s] of sound)dropSlot(id,s);
    if(audioContext){void audioContext.close().catch(()=>{});audioContext=null;}
    dropMedia();
    dropPrepared();
    sizing?.disconnect();sizing=null;observedMedia=null;captionY=null;
    view?.root?.remove();
    view = null;
    missingSeg = null;
    decodeBroken = false;
    blocked = false;
    blockedMsg = '';
    stalled = false;
    lastSig = ''; lastAssets = null; lastHead = 0; lastPlaying = false;
    captionSize=null;
  }

  // 每帧调用：换画面、跟字幕、走声音只在这一处；模型与素材不变时不重建媒体节点。
  function sync({model, assets, assetStatus, head = 0, playing = false, mode = 'original', mute} = {}) {
    if (!ensureDom() || !model || !Array.isArray(model.picture)) return;
    if (mute) { muted.voice = Boolean(mute.voice); muted.bgm = Boolean(mute.bgm); muted.sfx=Boolean(mute.sfx); }
    const ticket = gen;
    const sig = model === lastModel ? lastSig : [mode,
      model.picture.map(s => `${segKey(s)}|${s.end}`).join(','),
      model.captions.map(c => `${c.start}-${c.end}`).join(','),
      [...model.voice, ...model.bgm,...(model.sfx??[])].map(a => `${a.start}-${a.end}:${a.url ?? ''}`).join(',')].join('@');
    const dataChanged = sig !== lastSig || assets !== lastAssets;
    const seeked = Math.abs(head - lastHead) > (lastPlaying ? DRIFT : 0.001);
    if (playing && !lastPlaying) { blocked = false; stallEnd(); } // 重新起播即视为重试
    else if (seeked || dataChanged) blocked = false;
    if (dataChanged) dropPrepared();
    let seg = null, segIndex = -1;
    for (let i = 0; i < model.picture.length; i++) {
      const s = model.picture[i];
      if (s.start <= head && head < s.end) { seg = s; segIndex = i; break; }
    }
    const beyond = !seg && model.picture.length > 0
      && head >= Math.max(...model.picture.map(s => s.end)); // 音轨独走：定格最后一段
    cur = {seg, beyond, mode};
    if (seg) place(seg, assets);
    else {
      missingSeg = null; // 画面已结束或空档：缺素材提示只属于画面段，不带到独走区
      if (beyond) {
        const last = model.picture.reduce((a, b) => a.end > b.end ? a : b);
        place(last, assets);
      } else { dropMedia(); decodeBroken = false; }
    }
    if (ticket !== gen) return;
    // 当前画面或音轨未就绪时冻结工程时钟，已明确失败的素材只显示提示。
    const pendingPicture = seg && media && !decodeBroken &&
      (media.kind === 'image' ? !media.el.complete : !media.el.ended && media.el.readyState < HTMLMediaElement.HAVE_FUTURE_DATA);
    const active=activeSound(model,head);
    const pendingSound=active.some(({id,item})=>{
      const s=sound.get(id);return item.url&&!s?.broken&&(s?.url!==item.url||(!s.el.ended&&s.el.readyState<HTMLMediaElement.HAVE_FUTURE_DATA));
    });
    if (playing && (pendingPicture || pendingSound)) stallStart(pendingPicture,pendingSound);
    else stallEnd(playing?'ready':'paused');
    if(lastSegment!==segIndex){diag.note('timeline.segment',{shot:segIndex+1,start:seg?.start??null,end:seg?.end??null,head,mode});lastSegment=segIndex;}
    expectedPicture=media?.kind==='video'?'loading':media?.kind??'none';expectedVideoTime=null;
    applyPosition(head, playing && !stalled);
    updateAudio(model, head, playing,active);
    if (ticket !== gen) return;
    if(playing)diag.timelineSample(()=>({
      head,shot:segIndex+1,mode,assetStatus,pictureState:decodeBroken?'decode_error':missingSeg?'missing':beyond?'postroll':expectedPicture,
      waiting:stalled,pendingAudio:pendingSound,pendingPicture:Boolean(pendingPicture),maxFrameGapMs:diag.frameGap(),
      video:media?.kind==='video'?diag.mediaSample(media.el,expectedVideoTime,Boolean(!beyond&&!blocked&&!stalled&&!decodeBroken&&expectedPicture==='video')):null,context:audioContext?.state??null,
      activeSlots:active.length,audio:active.slice(0,diag.SAMPLE_LIMIT).map(({id,role,item})=>{
        const s=sound.get(id),target=(item.sourceIn??0)+head-item.start;
        return {role,bound:Boolean(item.url),graph:s?.gain?'gain':'native',gain:s?.gain?.gain.value??null,
          target,actual:s?diag.mediaSample(s.el,target,Boolean(!blocked&&!stalled&&!s.broken)):null};
      })
    }));
    const activeCaptions = model.captions.filter(c => c.start <= head && head < c.end);
    const captionText=activeCaptions.map(c=>c.text).join('；');
    const parts = [];
    const plannedMissing=Boolean(missingSeg&&seg?.draftAdded&&!seg.source);
    if (blocked) parts.push(blockedMsg);
    else if (decodeBroken && media) parts.push(`${media.shotId} 无法解码`);
    else if (plannedMissing) parts.push('待准备 · 绑定画面后预览');
    else if (missingSeg && assetStatus === 'loading') parts.push('正在读取素材…');
    else if (missingSeg && assetStatus === 'error') parts.push('素材列表读取失败');
    else if (missingSeg) parts.push(seg?.source ? `${missingSeg} 缺少素材：${seg.source}` : `${missingSeg} 未指定画面来源`);
    else if (!seg && !beyond) parts.push('此处无画面');
    if (stalled && playing && !blocked) parts.push('加载中…');
    parts.push(...audioNotes(active));
    const noteText = parts.join('；');
    view.retryBtn.hidden = !decodeBroken || blocked;
    const running = playing && !blocked && !stalled;
    let label = labelText(mode, seg, beyond, running);
    if (beyond && running && !model.voice.some(v => head < v.end)) {
      label = label.replace('配音继续', model.bgm.some(b => head < b.end) ? '配乐继续' : '字幕继续');
    }
    if (view.label.textContent !== label) view.label.textContent = label;
    if (view.caption.textContent !== captionText) { view.caption.textContent = captionText; view.caption.hidden = !captionText; }
    const cue=activeCaptions[0],y=cue?.y??seg?.subtitle_y,size=cue?.style?.size;
    if(size){view.caption.dataset.authored='true';view.caption.style.color=CUE_COLORS[cue.style.color]??'white';}
    else{delete view.caption.dataset.authored;view.caption.style.removeProperty('color');}
    if(size!==captionSize||y!==captionY || observedMedia!==media?.el){
      if(observedMedia)sizing?.unobserve(observedMedia);observedMedia=media?.el;
      if(observedMedia)sizing?.observe(observedMedia);captionY=y;captionSize=size;alignCaption();
    }
    if (view.note.textContent !== noteText) { view.note.textContent = noteText; view.note.hidden = !noteText; }
    view.root.classList.toggle('timeline-preview--error', Boolean(blocked || decodeBroken || missingSeg&&!plannedMissing));
    view.root.classList.toggle('timeline-preview--planned',plannedMissing);
    view.root.classList.toggle('timeline-preview--loading', Boolean(stalled && playing && !blocked));
    if (media) media.el.hidden = Boolean(decodeBroken) || (!seg && !beyond);
    lastModel = model; lastSig = sig; lastAssets = assets; lastHead = head; lastPlaying = playing;
    if (seg) prepareNext(model.picture, segIndex, assets);
  }

  return {sync, reset, startAudio,setMuted, waiting: () => stalled};
}

// One transport video owns both clocks. The old per-shot viewer is retained
// only for paused scrub/metadata inspection; it never runs the editing clock.
function createContinuousPlayer({preview,onBlocked}){
  const still=createPlayer({onBlocked});
  const node=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  const messages={
    PREVIEW_INVALID:'当前预览数据无效，请检查素材和剪辑设置',
    PREVIEW_CONFLICT:'工程来源已变更，请重读页面再试',
    PREVIEW_BUSY:'预览队列繁忙，请稍后重试',
    PREVIEW_UNAVAILABLE:'连续预览服务暂不可用，请稍后重试',
    PREVIEW_FAILED:'连续预览准备失败，请点击重试',
    PREVIEW_CANCELLED:'连续预览已取消，可重新播放',
    PREVIEW_MISSING:'连续预览已失效，请点击重试',
    PREVIEW_LIMIT:'连续预览超出当前处理限制，请缩短片段或检查素材',
    PREVIEW_TIMEOUT:'连续预览准备超时，请点击重试',
  };
  const warnings={
    'missing-picture':'部分画面缺失','missing-voice':'部分配音缺失','missing-bgm':'部分配乐缺失','missing-sfx':'部分音效缺失',
    'decode-picture':'部分画面无法解码','decode-voice':'部分配音无法解码','decode-bgm':'部分配乐无法解码','decode-sfx':'部分音效无法解码',
  };
  function readyNote(job,cached=false){
    diag.note('preview.ready',{durationMs:cached?0:job.prepareMs,cached,warnings:job.warnings??[]});
    for(const code of job.warnings??[])diag.note('preview.warning',{warning:code});
  }
  let state=null,view=null,modelSeen=null,modeSeen=null,assetsSeen=null,key='',body=null,muteSeen='',desired=false,lastArgs=null;
  let cancelBarrier=Promise.resolve();
  let delay=0,observer=null,captionKey='',pendingSeek=null,nativeSeek=null,seekTimer=0,loadTimer=0,waitingAt=null,playPending=false,attempted=false,freshStart=false,selectedSegment=-2,requestSeq=0;
  function waitEnd(reason){
    if(waitingAt===null)return;
    diag.note('timeline.wait.end',{reason,durationMs:Math.round(performance.now()-waitingAt)});waitingAt=null;
  }
  function waitBegin(head){
    if(waitingAt!==null)return;
    waitingAt=performance.now();diag.note('timeline.wait.begin',{head,picture:true,audio:true});
  }
  function disposeView(){
    waitEnd('reset');clearTimeout(seekTimer);clearTimeout(loadTimer);pendingSeek=null;nativeSeek=null;
    if(view){diag.releaseObservedMedia(view.root);observer?.disconnect();view.root.remove();view=null;}
    observer=null;captionKey='';playPending=false;attempted=false;
  }
  function cancelRemote(job){
    if(job?.id&&!['ready','failed','cancelled'].includes(job.serverStatus)&&!job.cancelRequested){
      job.cancelRequested=true;
      // An A→B→A edit can address the same deterministic cache id. Ensure
      // previous DELETE is dispatched and settled before registering new A.
      // Timeout/abort keeps preview usable on a disconnected server.
      cancelBarrier=cancelBarrier.then(async()=>{
        // This one bounded DELETE may run after the route's ordinary effects
        // have been disposed. Its owner is scoped by the route playback id.
        const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),1800);
        try{await preview.cancel(job.id,controller.signal);}catch{}finally{clearTimeout(timer);}
      });
    }
  }
  function stopPreparation(){
    clearTimeout(delay);delay=0;
    const old=state;state=null;
    if(old?.controller){old.controller.abort();cancelRemote(old);}
  }
  function fail(code,notice){
    const safeCode=Object.hasOwn(messages,code)?code:'PREVIEW_FAILED';
    if(state)state.status='failed';
    diag.note('preview.error',{error:safeCode});waitEnd('blocked');
    desired=false;view?.video?.pause();
    onBlocked(notice??messages[safeCode]);
  }
  function reset(){
    requestSeq++;stopPreparation();disposeView();still.reset();key='';body=null;modelSeen=null;assetsSeen=null;desired=false;
    selectedSegment=-2;
  }
  function begin(){
    desired=true;selectedSegment=-2;attempted=false;freshStart=true;
    if(state?.status==='failed'){stopPreparation();disposeView();}
    diag.note('preview.backend',{backend:'unified-mp4'});
    if(state?.status==='ready')readyNote(state,true);
  }
  function setMuted(){
    // The old mix must become silent immediately, never wait for the next job.
    view?.video?.pause();
  }
  function alignCaption(){
    if(!view?.video)return;
    const f=view.video.getBoundingClientRect(),p=view.root.getBoundingClientRect(),h=Math.min(f.height,f.width*16/9),w=h*9/16;
    const {size,y}=view;
    if(size)view.caption.style.fontSize=h*size/1920+'px';else view.caption.style.removeProperty('font-size');
    const inset=Math.max(0,(f.width-w)/2)+(size?w*80/1080:0);
    view.caption.style.left=Math.max(4,f.left-p.left+inset+4)+'px';
    view.caption.style.right=Math.max(4,p.right-f.right+inset+4)+'px';
    view.caption.style.bottom=Math.max(0,p.bottom-f.top-(f.height-h)/2-h+(Number.isFinite(y)?h*(1-y/1920):10))+'px';
  }
  function renderFrame(a){
    if(!view)return;
    const {model,head,mode,playing}=a;
    const index=model.picture.findIndex(s=>s.start<=head&&head<s.end),seg=model.picture[index];
    if(index!==selectedSegment){selectedSegment=index;diag.note('timeline.segment',{shot:index+1,start:seg?.start??null,end:seg?.end??null,head,mode});}
    const beyond=!seg&&model.picture.length>0&&head>=model.pictureEnd;
    const tag=mode==='original'?'原稿':'草稿预排';
    const preparing=!view.video||pendingSeek!==null;
    const label=tag+' · '+(preparing?'正在准备':playing?'正在播放':'已暂停')+(seg?' '+(seg.displayId||seg.id||'')+' '+shortTime(seg.start)+'–'+shortTime(seg.end)+' 秒':beyond?' · 画面已结束，'+(model.voice.some(v=>head<v.end)?'配音继续':model.bgm.some(v=>head<v.end)?'配乐继续':'字幕继续'):'');
    if(view.label.textContent!==label)view.label.textContent=label;
    const caps=model.captions.filter(c=>c.start<=head&&head<c.end),cue=caps[0];
    const content=caps.map(c=>c.text).join('；');
    const k=JSON.stringify([content,cue?.style,cue?.y??seg?.subtitle_y]);
    if(k!==captionKey){captionKey=k;view.caption.textContent=content;view.caption.hidden=!content;view.size=cue?.style?.size;view.y=cue?.y??seg?.subtitle_y;
      if(view.size){view.caption.dataset.authored='true';view.caption.style.color=CUE_COLORS[cue.style.color]??'white';}
      else{delete view.caption.dataset.authored;view.caption.style.removeProperty('color');}alignCaption();}
    const loading=playing&&(preparing||view.video?.readyState<HTMLMediaElement.HAVE_FUTURE_DATA);
    view.root.classList.toggle('timeline-preview--loading',Boolean(loading));
    const notice=state?.warnings?.map(w=>warnings[w]).join('；');
    const note=preparing?(state?.status==='queued'?'连续预览排队中…':'正在准备连续音视频…'):loading?'加载中…':!seg&&!beyond?'此处无画面':notice??'';
    if(view.note.textContent!==note){view.note.textContent=note;view.note.hidden=!note;}
  }
  function makeView(){
    if(view)return;
    still.reset();
    const monitor=host.querySelector('.sb-monitor');
    if(!monitor)return;
    const root=node('div','timeline-preview timeline-preview--continuous'),label=node('p','timeline-preview-label'),caption=node('p','timeline-preview-caption'),note=node('p','timeline-preview-note');
    root.setAttribute('role','group');root.setAttribute('aria-label','时间轴连续音视频');
    label.setAttribute('aria-live','polite');note.setAttribute('aria-live','polite');caption.hidden=true;note.hidden=true;
    root.append(label,caption,note);monitor.insertBefore(root,monitor.querySelector('.sb-media'));
    view={root,label,caption,note,video:null,size:null,y:null};
    observer=observeResize(alignCaption);observer.observe(root);
  }
  function validMediaUrl(value){
    try{const u=new URL(value,location.href);return u.origin===location.origin&&/^\/api\/projects\/[^/]+\/timeline-preview\/[a-f0-9]{64}\/media$/.test(u.pathname);}catch{return false;}
  }
  function startNode(v){
    if(!desired||state?.status!=='ready'||view?.video!==v||playPending||attempted||!v.paused||pendingSeek!==null||v.seeking)return;
    if(v.readyState<1)return;
    playPending=true;attempted=true;
    const seq=requestSeq;
    diag.observePromise(v,v.play()).then(()=>{if(seq===requestSeq&&view?.video===v){playPending=false;if(!desired)v.pause();}},
      err=>{if(seq!==requestSeq||view?.video!==v)return;playPending=false;
        if(desired&&err?.name!=='AbortError'){diag.note('preview.error',{error:err?.name==='NotAllowedError'?'NotAllowedError':'PREVIEW_FAILED'});
          desired=false;onBlocked('连续预览已就绪，请点击继续播放');}
      });
  }
  // Keep exactly one native seek in flight. Rapid timeline key presses or
  // dragging only replace the desired target until the decoder settles; some
  // native H.264 pipelines stall forever if currentTime is assigned again
  // while seeking. The clock continues reporting the user-requested position.
  function settleSeek(v){
    if(v.seeking)return false;
    if(nativeSeek!==null){
      nativeSeek=null;clearTimeout(seekTimer);
    }
    if(pendingSeek===null)return true;
    if(Math.abs(v.currentTime-pendingSeek)<=.08){
      pendingSeek=null;clearTimeout(seekTimer);return true;
    }
    if(v.readyState<1)return false;
    const target=pendingSeek;
    nativeSeek=target;
    diag.seekRequest(v,target,'position');
    v.currentTime=target;
    if(!v.seeking&&Math.abs(v.currentTime-target)<=.08){
      nativeSeek=null;pendingSeek=null;return true;
    }
    clearTimeout(seekTimer);
    seekTimer=life.setTimeout(()=>{
      if(view?.video!==v)return;
      if(!v.seeking&&settleSeek(v))return;
      // A genuinely stuck decoder can be discarded without regenerating the
      // already-prepared MP4. A paused user stays paused; an explicit retry
      // attaches one new decoder to the same cached media at the current head.
      diag.note('preview.error',{error:'PREVIEW_TIMEOUT'});
      disposeView();desired=false;onBlocked('定位超时，请点击继续播放');
    },10000);
    return false;
  }
  function position(v,head){
    if(!Number.isFinite(head)||v.readyState<1)return;
    const target=Math.max(0,Math.min(head,Number.isFinite(v.duration)?v.duration:head));
    pendingSeek=target;
    // Even if native currentTime already reports the last assigned number,
    // it is not usable until the in-flight decoder seek has completed.
    if(v.seeking)return;
    settleSeek(v);
  }
  function attach(){
    if(!desired||state?.status!=='ready'||!view||view.video)return;
    const v=node('video');v.playsInline=true;v.preload='auto';
    view.video=v;attempted=false;freshStart=false;pendingSeek=lastArgs.head;loadTimer=life.setTimeout(()=>{if(view?.video===v&&v.readyState<1&&desired)fail('PREVIEW_FAILED','视频加载超时，请点击重试');},12000);
    const alive=()=>view?.video===v;
    v.addEventListener('loadedmetadata',()=>{if(!alive())return;clearTimeout(loadTimer);const target=pendingSeek??lastArgs.head;pendingSeek=null;position(v,target);alignCaption();startNode(v);});
    v.addEventListener('seeked',()=>{
      if(!alive()||v.seeking)return;
      if(!settleSeek(v))return;
      if(!desired){position(v,lastArgs.head);renderFrame(lastArgs);return;}
      startNode(v);
    });
    v.addEventListener('playing',()=>{if(alive()&&desired)waitEnd('ready');});
    v.addEventListener('waiting',()=>{if(alive()&&desired)waitBegin(lastArgs.head);});
    v.addEventListener('error',()=>{if(alive())fail('PREVIEW_FAILED','连续预览无法解码，请点击重试');});
    v.src=diag.watch(v,workspaceUrl(state.mediaUrl),'mixed','timeline');
    view.root.insertBefore(v,view.caption);observer?.observe(v);
  }
  async function prepare(payload,seq){
    if(!preview)return;
    const job={status:'queued',serverStatus:null,controller:new AbortController(),started:performance.now(),id:null};state=job;delay=0;
    const live=()=>state===job&&seq===requestSeq&&!job.controller.signal.aborted;
    try{
      await cancelBarrier;if(!live())return;
      let r=await preview.request(payload,job.controller.signal);
      if(!live())return;
      const start=performance.now();
      while(live()){
        if(!r||!(/^[a-f0-9]{64}$/.test(r.id??'')))throw Error('PREVIEW_INVALID');
        job.id=r.id;job.status=r.status;job.serverStatus=r.status;
        if(r.status==='ready'){
          if(!validMediaUrl(r.mediaUrl))throw Error('PREVIEW_INVALID');
          job.mediaUrl=r.mediaUrl;job.duration=r.duration;job.warnings=Array.isArray(r.warnings)?r.warnings.filter(w=>Object.hasOwn(warnings,w)):[];
          job.prepareMs=Math.round(performance.now()-job.started);
          if(desired){readyNote(job);attach();}
          return;
        }
        if(['failed','cancelled'].includes(r.status))throw Error(r.error?.code??'PREVIEW_FAILED');
        if(!['queued','running'].includes(r.status))throw Error('PREVIEW_FAILED');
        if(performance.now()-start>180000)throw Error('PREVIEW_TIMEOUT');
        // abortable request loop; no more than one status request in flight.
        await new Promise(resolve=>{const id=life.setTimeout(done,500);function done(){clearTimeout(id);job.controller.signal.removeEventListener('abort',done);resolve();}job.controller.signal.addEventListener('abort',done,{once:true});});
        if(!live())return;r=await preview.status(job.id,job.controller.signal);
      }
    }catch(e){
      if(!live())return;cancelRemote(job);job.status='failed';
      const code=e?.body?.code??e?.body?.error?.code??e.message;
      if(desired)fail(code);
    }
  }
  function sync(a){
    lastArgs=a;
    const {model,mode,mute,head,playing,assets,assetStatus}=a,mutekey=['voice','bgm','sfx'].map(k=>Number(Boolean(mute?.[k]))).join('');
    if(modelSeen!==model||modeSeen!==mode||muteSeen!==mutekey||assetsSeen!==assets){
      modelSeen=model;modeSeen=mode;muteSeen=mutekey;assetsSeen=assets;
      const data=preview?.payload(mode,mute);
      // Index may be reloaded by SSE with equivalent content. Reprepare only
      // when the selected sources/size or actual draft payload changed.
      const paths=new Set([...model.picture.map(s=>s.source),...['voice','bgm','sfx'].flatMap(role=>(model[role]??[]).map(s=>s.source))].filter(Boolean).map(path=>'制作/'+path));
      const urls=new Set(['voice','bgm','sfx'].flatMap(role=>(model[role]??[]).map(s=>s.url)).filter(Boolean));
      const assetKey=assets instanceof Map?[...assets.values()].filter(a=>paths.has(a.path)||urls.has(a.url)).map(a=>[a.id,a.bytes,a.mtime??null]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))):[];
      const next=JSON.stringify([data,assetKey]);
      if(next!==key){requestSeq++;stopPreparation();disposeView();key=next;body=data;}
    }
    desired=playing;
    const valid=preview&&body&&assetStatus==='ready'&&model.end>0&&!model.unbound?.length;
    if(valid&&!state&&!delay)delay=life.setTimeout(()=>prepare(body,requestSeq),playing?0:250);
    if(playing&&delay){clearTimeout(delay);delay=0;void prepare(body,requestSeq);}
    if(playing&&!valid){onBlocked('连续预览暂不可用，请重读页面后重试');return;}
    if(playing||view){
      makeView();
      if(playing&&state?.status==='failed'){fail('PREVIEW_FAILED');return;}
      if(state?.status==='ready'&&!view.video&&playing)attach();
      if(view.video){
        const v=view.video;
        if(!playing){v.pause();waitEnd('paused');if(v.readyState>=1)position(v,head);}
        else if(v.readyState>=1&&settleSeek(v)){if(freshStart){freshStart=false;position(v,head);}startNode(v);}
      }
      if(playing&&(!view.video||view.video.readyState<HTMLMediaElement.HAVE_FUTURE_DATA))waitBegin(head);
      // A paused pending or failed preparation uses the existing instant scrub.
      if(!playing&&!view.video){disposeView();still.sync({...a,playing:false});return;}
      renderFrame(a);
      if(playing)diag.timelineSample(()=>({mode,head,shot:selectedSegment+1,assetStatus,pictureState:'continuous',
        backend:'unified-mp4',waiting:waitingAt!==null,maxFrameGapMs:diag.frameGap(),video:view?.video?diag.mediaSample(view.video,head,true):null,
        mix:{voice:!mute.voice,bgm:!mute.bgm,sfx:!mute.sfx}}));
    }else still.sync({...a,playing:false});
  }
  return {sync,reset,begin,setMuted,clock:head=>{
    const v=view?.video;
    if(!desired||!v||v.readyState<1||!settleSeek(v)||v.seeking)return head;
    return v.ended?lastArgs.model.end:v.currentTime;
  }};
}

return {createTimeline};

}
