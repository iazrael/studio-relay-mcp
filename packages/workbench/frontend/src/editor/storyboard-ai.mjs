
export function makeStoryboardAi(host,scope,life,libs){
const find=id=>host.querySelector("#"+CSS.escape(id));
const {listen,observeMutation,observeResize,observePerformance}=life;
const {workspaceFetch, uid, copyText}=libs["browser"];

// 分镜建议面板。真实模式由工作台服务端配置，演示页复用同一套校验。
// 三条建议带差异展示。「带入编辑区」是显式操作：先重核建议仍 ready（服务端按磁盘最新
// 镜头重算版本，变化/加锁即 stale），再核对选中镜头、锁与表单脏输入，最后经分镜编辑器
// 的命令通道（applyCommand）写入内存会话——可撤回、不落盘；保存仍靠编辑器「保存草稿」
// 手动 PUT。旧回复不能覆盖新编辑：每条差异的 before 与当前会话值不一致即拒绝。
const $ = id => find(id);
const FIELD_LABELS = { prompt: '提示词', narration: '旁白' };
const states = {
  pending: '等待派发', running: '模拟处理中', ready: '三条建议已就绪',
  rejected: '已拒绝整组建议', cancelled: '已确认中止', stale: '镜头已变化，建议已过期',
  paused_quota: '额度暂停，禁止继续派发', needs_review: '状态未确认，请人工核对原单',
  waiting_approval: '工具请求已暂停', failed: '建议校验失败',
};
class HttpError extends Error {
  constructor(status, reason) { super(reason); this.status = status; this.reason = reason; }
}
async function api(path, body) {
  const response = await workspaceFetch('/api/ai/' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) {
    let reason = '';
    try { reason = (await response.json()).error || ''; } catch { /* 状态码仍是明确拒绝 */ }
    throw new HttpError(response.status, reason);
  }
  return response.json();
}

async function initAiPanel(bridge, projectDir, live = false) {
  if (live) {
    const panel = $('ai-panel');
    panel.setAttribute('aria-label', 'AI 建议');
    panel.querySelector('h2').textContent = 'AI 建议';
    panel.querySelector('.sb-badge').textContent = 'GLM-5.3-Flash · 消耗额度';
    $('ai-hint').textContent = '按已保存的镜头生成三条建议。' + (bridge.readonly() ? '当前只读，可比较和复制。' : '带入后需手动保存。');
    $('ai-send').textContent = '发送给 GLM';
    $('ai-confirm-label').after($('ai-send'));
    $('ai-send').hidden = true;
    $('ai-confirm-label').lastChild.textContent = ' 确认消耗额度。ZCode 可直接执行命令和读写文件（bypassPermissions）。';
    $('ai-status').textContent = '等待核对发送内容';
    $('ai-sim-box').hidden = true;
  }
  const unknown = live ? '发送结果未确认，请在 CloudCLI 核对原单，避免重复发送。' : '发送结果未确认，无法核对编号；请停止并重启演示后再试。';
  let caps = null, shot = null, job = null, timer, busy = false, preparedIntent, locked = false;
  let revision = 0, preference = null, uncertain = false, needsShot = true, sentShotId = null;
  let sentRevision = null; // 发送时的本地编辑会话版本：带入前必须相等，过期或重读后旧建议不可复用
  const panelMessage = text => { $('ai-status').textContent = text; };
  const nextRevision = () => { clearTimeout(timer); return ++revision; };
  const current = (ticket, id) => ticket === revision && (id === undefined || job?.id === id);
  function invalidate() {
    preparedIntent = undefined;
    if (live) $('ai-send').hidden = true;
    $('ai-context').hidden = true; $('ai-confirm-label').hidden = true;
    $('ai-confirmed').checked = false; $('ai-send').disabled = true;
  }
  async function reloadShot(ticket) {
    needsShot = true; invalidate();
    const shotId = bridge.selectedShotId();
    if (!shotId) {
      if (current(ticket)) { $('ai-shot').hidden = true; panelMessage('请先在列表中选择一个镜头。'); }
      return false;
    }
    try {
      const fresh = await api(`${live ? 'shot' : 'demo-shot'}?project=${encodeURIComponent(projectDir)}&shot=${encodeURIComponent(shotId)}`);
      if (!current(ticket)) return false;
      shot = fresh; needsShot = false;
      $('ai-shot').hidden = false;
      $('ai-shot').textContent =
        `镜头 ${shotId}（磁盘快照）\n` +
        `提示词：${shot.prompt || '（空）'}\n旁白：${shot.narration || '（空）'}\n` +
        `约束：${shot.constraints.length ? shot.constraints.join('、') : '（无）'}\n` +
        `参考版本：${shot.referenceVersions.join('、') || '（无）'}\n镜头版本：${shot.baseVersion}`;
      return true;
    } catch {
      if (current(ticket)) panelMessage('镜头读取失败，请点击「查看发送内容」重新读取。');
      return false;
    }
  }
  async function init() {
    bridge.onShotChange(() => {
      clearTimeout(timer);
      invalidate(); needsShot = true;
      $('ai-shot').hidden = true;
      panelMessage('已切换镜头：建议与偏好作废，请核对新镜头后重新发送。');
    });
    try {
      caps = await api('capabilities');
      for (const c of caps.combinations) {
        const option = document.createElement('option');
        option.value = JSON.stringify(c);
        option.textContent = `${c.provider} / ${c.model} / ${c.effort}`;
        $('ai-combination').append(option);
      }
      if (!caps.enabled) panelMessage(live ? '额度暂停，请核对 CloudCLI。' : '模拟服务不可用，未开放 AI 调用。');
    } catch (error) { panelMessage(live ? error.reason || 'CloudCLI 暂不可用，请刷新页面。' : '模拟服务未启用。请使用隔离演示命令启动。'); return; }
    await reloadShot(nextRevision());
  }
  $('ai-prepare').onclick = async () => {
    if (busy) { panelMessage(live ? '正在发送给 GLM，请稍候。' : '正在发送模拟请求，请稍候。'); return; } // 在途作废回执会把 busy 卡死，先挡下
    if (uncertain) { panelMessage(unknown); return; }
    const ticket = nextRevision();
    if (!await reloadShot(ticket)) return;
    if (!current(ticket)) return;
    if (locked || !shot || !caps?.enabled) { panelMessage('服务不可用或上一次请求未结束，请核对状态。'); return; }
    const intent = $('ai-intent').value.trim();
    if (!intent) { panelMessage('请填写意图。'); return; }
    if (shot.locked) { panelMessage('该镜头已锁定，AI 建议不可用；请先显式解锁。'); return; }
    if (!live && bridge.readonly()) { panelMessage('当前分镜只读，AI 建议已停用。'); return; }
    if (live && bridge.shotLocked()) { panelMessage('镜头已锁定。'); return; }
    preparedIntent = intent;
    if (live) {
      $('ai-send').hidden = false;
      panelMessage('请核对镜头与发送内容。');
    }
    $('ai-context').textContent =
      (live ? 'CloudCLI 使用工作台目录，提示词中使用临时镜头编号。\n' : '发送前核对（关联号与临时镜头号由服务端生成；工程路径与真实编号不发送）\n') +
      `镜头：${bridge.selectedShotId()}\n意图：${preparedIntent}\n提示词：${shot.prompt}\n` +
      `旁白：${shot.narration}\n约束：${shot.constraints.join('、') || '（无）'}\n镜头版本：${shot.baseVersion}`;
    $('ai-context').hidden = false; $('ai-confirm-label').hidden = false;
    $('ai-confirmed').checked = false; $('ai-send').disabled = true;
  };
  $('ai-intent').oninput = invalidate;
  $('ai-combination').onchange = invalidate;
  $('ai-confirmed').onchange = () => { $('ai-send').disabled = !$('ai-confirmed').checked || locked || uncertain; };
  $('ai-send').onclick = async () => {
    if (busy || locked || uncertain || !$('ai-confirmed').checked || !preparedIntent || !caps?.enabled || !shot) return;
    const selected = bridge.selectedShotId();
    if (!selected || selected !== shot.shotId) { panelMessage('选中镜头已变化，请重新核对发送内容。'); return; }
    const combo = JSON.parse($('ai-combination').value);
    const input = {
      requestId: caps.requestPrefix + uid(), projectId: shot.projectId,
      shotId: shot.shotId, baseVersion: shot.baseVersion, intent: preparedIntent, ...combo, confirmed: true,
    };
    const ticket = nextRevision(); busy = true; locked = true; job = null; preference = null;
    sentShotId = selected; sentRevision = bridge.sessionRevision();
    invalidate(); $('ai-suggestions').replaceChildren(); $('ai-actions').hidden = true;
    panelMessage(live ? '正在发送给 GLM，请稍候。' : '正在发送模拟请求');
    try {
      const result = await api('suggestions', input);
      busy = false; job = result; // 与 catch 同序：回执被在途 prepare 作废时也复位 busy，不卡死面板
      if (!current(ticket)) return;
      await refresh();
    } catch (error) {
      busy = false;
      if (!current(ticket)) return;
      if (error instanceof HttpError) {
        locked = false;
        if (error.status === 409 && error.reason === 'stale') {
          if (await reloadShot(ticket) && current(ticket)) panelMessage('镜头已变化，原版本已过期，请核对新版后重新确认。');
        } else if (error.status === 503) {
          caps.enabled = false; caps.quotaState = 'unknown'; locked = true;
          panelMessage(live ? '服务拒绝派发，请核对 CloudCLI。' : '模拟服务拒绝派发，已暂停；请重启演示并核对状态。');
        } else panelMessage(`请求被拒绝（${error.status}），请检查输入后重新确认。`);
      } else {
        uncertain = true; locked = true;
        panelMessage(unknown);
      }
    }
  };
  async function render(data, id, ticket) {
    if (!current(ticket, id)) return;
    panelMessage(caps?.quotaState === 'exhausted' ? '额度暂停，禁止继续派发' : live && data.state === 'running' ? 'GLM 正在生成建议…' : states[data.state] || '状态未知，请人工核对');
    locked = caps?.quotaState === 'exhausted' || ['pending', 'running', 'paused_quota', 'needs_review', 'waiting_approval'].includes(data.state);
    if (data.state === 'paused_quota') { caps.enabled = false; caps.quotaState = 'exhausted'; invalidate(); }
    if (data.state !== 'ready') preference = null;
    $('ai-actions').hidden = !['running', 'ready', 'paused_quota'].includes(data.state);
    $('ai-abort').hidden = !['running', 'paused_quota'].includes(data.state);
    $('ai-bring').hidden = live || data.state !== 'ready';
    if (live) $('ai-reject').hidden = data.state !== 'ready';
    $('ai-bring').disabled = !(data.state === 'ready' && preference?.jobId === id);
    $('ai-suggestions').replaceChildren();
    if (data.state === 'stale') {
      invalidate();
      if (await reloadShot(ticket) && current(ticket, id)) panelMessage('镜头已变化，建议已过期；请核对新版后重新确认。');
      return;
    }
    if (data.state !== 'ready') return;
    for (const item of data.suggestions) {
      const card = document.createElement('article'); card.className = 'sb-ai__card';
      const selected = preference?.jobId === id && preference.itemId === item.id;
      card.classList.toggle('sb-ai__card--selected', selected);
      const title = document.createElement('strong'); title.textContent = `建议 ${item.id} · ${item.reason}`; card.append(title);
      for (const diff of item.diff) {
        const p = document.createElement('p');
        p.textContent = `${FIELD_LABELS[diff.field] ?? diff.field}\n现在：${diff.before || '（空）'}\n建议：${diff.after}`;
        card.append(p);
      }
      const count = document.createElement('p'); count.textContent = `日后预计生成 ${item.generationCount} 次，本次生成 0 次`; card.append(count);
      if (live) {
        count.textContent = '预计后续媒体生成 ' + item.generationCount + ' 次';
        const copy = document.createElement('button');
        copy.className = 'btn ui-press'; copy.textContent = '复制建议';
        copy.onclick = async () => {
          try {
            await copyText(item.diff.map(d => d.after).join('\n'));
            panelMessage('已复制建议。');
          } catch { panelMessage('无法访问剪贴板，请选中文字复制。'); }
        };
        card.append(copy);
      }
      const button = document.createElement('button'); button.className = 'btn ui-press'; button.textContent = selected ? '已标记偏好' : '标记偏好';
      button.setAttribute('aria-pressed', String(selected));
      button.onclick = async () => {
        const check = nextRevision();
        try {
          const result = await api('suggestions/' + id);
          if (!current(check, id)) return;
          if (result.state === 'ready' && result.suggestions.some(s => s.id === item.id)) preference = { jobId: id, itemId: item.id };
          await render(result, id, check);
          if (current(check, id) && result.state === 'ready') panelMessage(`已标记建议 ${item.id} 为偏好；未写入草稿。${live && bridge.readonly() ? '可复制建议。' : '请点击「带入编辑区」。'}`);
        } catch { if (current(check, id)) { $('ai-suggestions').replaceChildren(); panelMessage('连接中断，无法核对建议；请重新核对状态。'); } }
      };
      // On a real project the card is the sole adoption control. Keep the audited
      // two-phase stale/dirty/version checks below, and never auto-save or reissue.
      if (live) {
        if (!bridge.readonly()) {
          const adopt = document.createElement('button');
          adopt.className='btn btn--primary ui-press'; adopt.textContent='采用到草稿';
          adopt.onclick=()=>{ if (!current(ticket,id) || busy || bridge.readonly()) return;
            preference={jobId:id,itemId:item.id}; return $('ai-bring').onclick(); };
          card.append(adopt);
        }
      } else card.append(button);
      $('ai-suggestions').append(card);
    }
  }
  async function refresh() {
    if (busy && !job) { panelMessage(live ? '正在发送给 GLM，请稍候。' : '正在发送模拟请求，请稍候。'); return; }
    const ticket = nextRevision(), id = job?.id;
    if (!id) { panelMessage(uncertain ? unknown : '暂无请求。'); return; }
    try {
      const data = await api('suggestions/' + id);
      if (!current(ticket, id)) return;
      await render(data, id, ticket);
      if (current(ticket, id) && data.state === 'running') timer = life.setTimeout(refresh, live ? 1500 : 400);
    } catch { if (current(ticket, id)) { $('ai-suggestions').replaceChildren(); panelMessage('连接中断，请重新核对原单；不会自动重发。'); } }
  }
  $('ai-refresh').onclick = refresh;
  // 带入编辑区：显式按钮。服务端复核按磁盘最新快照算版本（磁盘版本/时长/顺序/锁任一
  // 变化即 stale），本地核对选中镜头、锁、只读与会话版本；确认放弃框之后、实际执行前
  // 再完整重查一遍（覆盖确认框停留期间他窗保存的情况）。任何一步失败都不改会话、
  // 不动撤回历史、不发送 PUT，表单输入保留。
  const bringGuards = () => {
    if (bridge.selectedShotId() !== sentShotId) return '已切换镜头：建议针对旧镜头，已停止带入；请核对新镜头后重新发送。';
    if (bridge.shotLocked()) return '该镜头已锁定，需显式解锁后才能带入。';
    if (bridge.readonly()) return '当前分镜只读，不能带入。';
    if (sentRevision !== null && bridge.sessionRevision() !== sentRevision) {
      return '分镜在建议发送后又有新编辑（含已撤回的操作或重读），旧建议不能覆盖，请重新发送。';
    }
    return null;
  };
  const refused = (state, suffix) => panelMessage(`${states[state] ?? '状态未知'}；建议不可带入${suffix}。`);
  $('ai-bring').onclick = async () => {
    const id = job?.id, marked = preference;
    if (!id || !marked || busy) return;
    if (bridge.saving()) { panelMessage('其他操作正在进行，请稍候再带入。'); return; }
    const ticket = nextRevision();
    try {
      // 第一段复核：详情仍 ready、偏好仍在、本地状态一致，才向用户要确认
      const data = await api('suggestions/' + id);
      if (!current(ticket, id)) return;
      await render(data, id, ticket);
      if (!current(ticket, id)) return;
      if (data.state !== 'ready') { refused(data.state, ''); return; }
      if (!data.suggestions.some(item => item.id === marked.itemId)) { panelMessage('偏好建议已不在当前结果中，请重新选择。'); return; }
      const blocked = bringGuards();
      if (blocked) { panelMessage(blocked); return; }
      if (!(await bridge.confirmDiscard('带入建议', `带入会用建议内容覆盖镜头 ${sentShotId} 未保存的表单输入；已落盘内容不受影响。`))) {
        panelMessage('已取消带入：输入全部保留。');
        return;
      }
      const confirmedForm = bridge.formSignature(); // 确认过的输入基线：之后的新改动不在授权范围
      // 第二段复核（确认后、执行前）：服务端重查磁盘最新状态，本地重查单据与版本。
      // 失败按当前单据的 ticket 提示断线，不静默。
      let fresh;
      const recheckTicket = nextRevision();
      try {
        fresh = await api('suggestions/' + id);
      } catch {
        if (current(recheckTicket, id)) panelMessage('连接中断，无法核对建议；未带入，输入已保留，请重新核对状态。');
        return;
      }
      if (!current(recheckTicket, id)) return;
      if (fresh.state !== 'ready') { refused(fresh.state, '，输入已保留'); return; }
      const suggestion = fresh.suggestions.find(item => item.id === marked.itemId);
      if (!suggestion) { panelMessage('偏好建议已不在当前结果中，请重新选择；输入已保留。'); return; }
      const stillBlocked = bringGuards();
      if (stillBlocked) { panelMessage(`${stillBlocked}输入已保留。`); return; }
      // 确认基线之后的新表单输入或参考增删，不属「确认放弃」的授权范围，拒绝并保留
      if (bridge.formSignature() !== confirmedForm) {
        panelMessage('确认后又产生了新的表单输入或参考改动，旧建议不能覆盖；输入已保留，请重新核对后再带入。');
        return;
      }
      const result = await bridge.applySuggestionFields(sentShotId, suggestion.diff.map(diff => ({ field: diff.field, before: diff.before, value: diff.after })));
      if (result.ok) {
        panelMessage(`已把建议 ${marked.itemId} 带入编辑区（仅内存，未保存）。请核对后手动「保存草稿」落盘，或用状态栏撤回。`);
        bridge.announce(`AI 建议 ${marked.itemId} 已带入分镜 ${sentShotId}（未保存，点「保存草稿」落盘）。`);
      } else panelMessage(`带入被拒绝：${result.error}`);
    } catch { if (current(ticket, id)) panelMessage('连接中断，无法核对建议；未带入，请重新核对状态。'); }
  };
  for (const action of ['abort', 'reject']) $('ai-' + action).onclick = async () => {
    if (!job || busy) return;
    const id = job.id, ticket = nextRevision(); busy = true; preference = null; $('ai-suggestions').replaceChildren();
    try { await api(`suggestions/${id}/${action}`, {}); if (current(ticket, id)) await refresh(); }
    catch { if (current(ticket, id)) panelMessage('操作结果未确认，请重新核对原单。'); }
    finally { busy = false; }
  };
  for (const scenario of ['stale', 'quota']) $('ai-simulate-' + scenario).onclick = async () => {
    if (busy || uncertain) return;
    if (scenario === 'stale' && !bridge.selectedShotId()) { panelMessage('请先选择镜头。'); return; }
    const ticket = nextRevision();
    const body = scenario === 'stale' ? { scenario, shot: bridge.selectedShotId() } : { scenario };
    try {
      await api('demo-scenario', body);
      if (!current(ticket)) return;
      if (scenario === 'quota') {
        const updated = await api('capabilities');
        if (!current(ticket)) return;
        caps = updated; locked = true; invalidate();
        const id = job?.id;
        if (id) await refresh();
        if (current(ticket) && !caps.enabled) { locked = true; panelMessage('额度暂停，禁止继续派发'); }
      } else if (job) await refresh();
      else { invalidate(); panelMessage('模拟镜头已变化，请重新核对发送内容。'); }
    } catch { if (current(ticket)) panelMessage('模拟状态未改变，请重新核对。'); }
  };
  await init();
}

return {initAiPanel};

}
