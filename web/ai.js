const $ = selector => document.querySelector(selector);
const status = $('#status'), cards = $('#suggestions');
let shot, caps, job, timer, busy = false, preparedIntent, locked = false;
const states = { pending:'等待派发', running:'模拟处理中', ready:'三条建议已就绪', rejected:'已拒绝整组建议', cancelled:'已确认中止', stale:'镜头已变化，建议已过期', paused_quota:'额度暂停，禁止继续派发', needs_review:'状态未确认，请人工核对原单', waiting_approval:'工具请求已暂停', failed:'建议校验失败' };
async function api(path, body) {
  const response = await fetch('/api/ai/' + path, body === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}
function message(text) { status.textContent = text; }
function invalidate() { $('#context').hidden = true; $('#confirm-label').hidden = true; $('#confirmed').checked = false; $('#send').disabled = true; }
async function init() {
  try {
    [shot,caps] = await Promise.all([api('demo-shot'),api('capabilities')]);
    $('#shot').textContent = `提示词：${shot.prompt}\n旁白：${shot.narration}\n约束：${shot.constraints.join('、')}`;
    for (const c of caps.combinations) { const option = document.createElement('option'); option.value = JSON.stringify(c); option.textContent = `${c.provider} / ${c.model} / ${c.effort}`; $('#combination').append(option); }
    if (!caps.enabled) message('模拟服务不可用，未开放 AI 调用。');
  } catch { message('模拟服务未启用。请使用本机模拟演示命令启动。'); }
}
$('#prepare').onclick = () => {
  if (locked || !shot || !caps?.enabled || !$('#intent').value.trim()) { message('请填写意图并确认模拟服务可用。'); return; }
  preparedIntent = $('#intent').value.trim();
  $('#context').textContent = `发送前核对（关联号与临时镜头号由服务端生成）\n意图：${preparedIntent}\n提示词：${shot.prompt}\n旁白：${shot.narration}\n约束：${shot.constraints.join('、')}\n镜头版本：${shot.baseVersion}`;
  $('#context').hidden = false; $('#confirm-label').hidden = false; $('#confirmed').checked = false; $('#send').disabled = true;
};
$('#intent').oninput = invalidate; $('#combination').onchange = invalidate;
$('#confirmed').onchange = () => { $('#send').disabled = !$('#confirmed').checked; };
$('#send').onclick = async () => {
  if (busy || !$('#confirmed').checked || !preparedIntent) return;
  busy = true; locked = true; $('#send').disabled = true; cards.replaceChildren();
  try {
    const combo = JSON.parse($('#combination').value);
    job = await api('suggestions', {requestId:caps.requestPrefix + crypto.randomUUID(), projectId:shot.projectId, shotId:shot.shotId, baseVersion:shot.baseVersion, intent:preparedIntent, ...combo, confirmed:true});
    invalidate(); await refresh();
  } catch { message('发送结果未确认，请核对原单；不会自动重发。'); }
  finally { busy = false; }
};
function render(data) {
  message(states[data.state] || '状态未知，请人工核对');
  locked = ['pending','running','paused_quota','needs_review','waiting_approval'].includes(data.state);
  if (data.state === 'paused_quota') { caps.enabled = false; invalidate(); }
  $('#actions').hidden = !['running','ready','paused_quota'].includes(data.state);
  $('#abort').hidden = !['running','paused_quota'].includes(data.state);
  cards.replaceChildren();
  if (data.state !== 'ready') return;
  for (const item of data.suggestions) {
    const card = document.createElement('article'); card.className = 'suggestion';
    const title = document.createElement('strong'); title.textContent = `建议 ${item.id} · ${item.reason}`; card.append(title);
    for (const diff of item.diff) { const p = document.createElement('p'); p.textContent = `${diff.field === 'prompt' ? '提示词' : '旁白'}\n之前：${diff.before}\n之后：${diff.after}`; card.append(p); }
    const count = document.createElement('p'); count.textContent = `日后预计生成 ${item.generationCount} 次，本次生成 0 次`; card.append(count);
    const button = document.createElement('button'); button.className = 'btn'; button.textContent = '标记偏好';
    button.onclick = async () => { try { const current = await api('suggestions/' + job.id); render(current); if (current.state === 'ready' && current.suggestions.some(s => s.id === item.id)) message(`已标记建议 ${item.id} 为偏好；未写入工程。`); } catch { cards.replaceChildren(); message('连接中断，无法核对建议；请重新核对状态。'); } };
    card.append(button); cards.append(card);
  }
}
async function refresh() {
  clearTimeout(timer);
  if (!job) { message('暂无请求。'); return; }
  try { const data = await api('suggestions/' + job.id); render(data); if (data.state === 'running') timer = setTimeout(refresh, 400); }
  catch { cards.replaceChildren(); message('连接中断，请重新核对原单；不会自动重发。'); }
}
$('#refresh').onclick = refresh;
for (const action of ['abort','reject']) $('#' + action).onclick = async () => { if (!job || busy) return; busy = true; try { await api(`suggestions/${job.id}/${action}`, {}); await refresh(); } catch { message('操作结果未确认，请重新核对原单。'); } finally { busy = false; } };
for (const scenario of ['stale','quota']) $('#simulate-' + scenario).onclick = async () => {
  try { await api('demo-scenario', {scenario}); if (job) await refresh(); else { caps.enabled = false; invalidate(); message(scenario === 'quota' ? '额度暂停，禁止继续派发' : '模拟镜头已变化，请重启演示。'); } }
  catch { message('模拟状态未改变，请重新核对。'); }
};
init();
