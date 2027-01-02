import {workspaceUrl, workspaceFetch, uid} from './browser.mjs';
const $ = selector => document.querySelector(selector);
document.querySelectorAll('button.btn, a.btn').forEach(element => element.classList.add('ui-press'));
const status = $('#status'), cards = $('#suggestions');
const project=new URLSearchParams(location.search).get('project');
$('#return-library').href=workspaceUrl(project?'/?project='+encodeURIComponent(project):'/');
let shot, caps, job, timer, busy = false, preparedIntent, locked = false;
let revision = 0, preference = null, uncertain = false, needsShot = false;
const states = { pending:'等待派发', running:'模拟处理中', ready:'三条建议已就绪', rejected:'已拒绝整组建议', cancelled:'已确认中止', stale:'镜头已变化，建议已过期', paused_quota:'额度暂停，禁止继续派发', needs_review:'状态未确认，请人工核对原单', waiting_approval:'工具请求已暂停', failed:'建议校验失败' };
class HttpError extends Error {
  constructor(status, reason) { super(reason); this.status = status; this.reason = reason; }
}
async function api(path, body) {
  const response = await workspaceFetch('/api/ai/' + path, body === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  if (!response.ok) {
    let reason = '';
    try { reason = (await response.json()).error || ''; } catch { /* 状态码仍是明确拒绝 */ }
    throw new HttpError(response.status, reason);
  }
  return response.json();
}
function message(text) { status.textContent = text; }
function invalidate() {
  preparedIntent = undefined;
  $('#context').hidden = true; $('#confirm-label').hidden = true; $('#confirmed').checked = false; $('#send').disabled = true;
}
function nextRevision() { clearTimeout(timer); return ++revision; }
function current(ticket, id) { return ticket === revision && (id === undefined || job?.id === id); }
function showShot() { $('#shot').textContent = `提示词：${shot.prompt}\n旁白：${shot.narration}\n约束：${shot.constraints.join('、')}`; }
async function reloadShot(ticket) {
  needsShot = true; invalidate();
  try {
    const fresh = await api('demo-shot');
    if (!current(ticket)) return false;
    shot = fresh; needsShot = false; showShot(); return true;
  } catch {
    if (current(ticket)) message('镜头读取失败，请点击“查看发送内容”重新读取。');
    return false;
  }
}
function unavailable(text){
  message(text);
  $('.ai-layout').dataset.unavailable='';
  $('#ai-composer').hidden=true;$('#ai-demo-note').hidden=true;$('#ai-scenarios').hidden=true;
  const next=$('#ai-return-project');next.hidden=false;next.textContent=project?'继续制作分镜':'选择项目';next.href=workspaceUrl(project?'/storyboard.html?project='+encodeURIComponent(project):'/');
  for(const id of ['intent','combination','prepare','send','refresh']) $('#'+id).disabled=true;
}
function quotaPaused(){return caps?.reason==='paused_quota'||(caps?.combinations?.length>0&&['limited','exhausted','conflict'].includes(caps.quotaState));}
async function init() {
  try {
    [shot,caps] = await Promise.all([api('demo-shot'),api('capabilities')]); showShot();
    for (const c of caps.combinations) { const option = document.createElement('option'); option.value = JSON.stringify(c); option.textContent = `${c.provider} / ${c.model} / ${c.effort}`; $('#combination').append(option); }
    if(!caps.enabled){
      unavailable(quotaPaused()?'额度暂停，禁止继续派发。':'模拟服务未启用。可返回素材库继续制作。');return;
    }
    delete $('.ai-layout').dataset.unavailable;$('#ai-return-project').hidden=true;
    $('#ai-composer').hidden=false;$('#ai-demo-note').hidden=false;$('#ai-scenarios').hidden=false;
    for(const id of ['intent','combination','prepare','refresh']) $('#'+id).disabled=false;
    message('等待准备请求');
  }catch{unavailable('模拟服务未启用。可返回素材库继续制作。');}
}
$('#prepare').onclick = async () => {
  if (uncertain) { message('发送结果未确认，无法核对编号；请停止并重启模拟演示后再试。'); return; }
  if (needsShot) { const ticket = nextRevision(); if (!await reloadShot(ticket)) return; }
  if (!shot||!caps?.enabled){message(quotaPaused()?'额度暂停，禁止继续派发。':'模拟服务未启用。可返回素材库继续制作。');return;}
  if(locked){message('请先核对当前请求。');return;}
  if(!$('#intent').value.trim()){message('请填写本次意图。');return;}
  preparedIntent = $('#intent').value.trim();
  $('#context').textContent = `发送前核对（关联号与临时镜头号由服务端生成）\n意图：${preparedIntent}\n提示词：${shot.prompt}\n旁白：${shot.narration}\n约束：${shot.constraints.join('、')}\n镜头版本：${shot.baseVersion}`;
  $('#context').hidden = false; $('#confirm-label').hidden = false; $('#confirmed').checked = false; $('#send').disabled = true;
};
$('#intent').oninput = invalidate; $('#combination').onchange = invalidate;
$('#confirmed').onchange = () => { $('#send').disabled = !$('#confirmed').checked || locked || uncertain; };
$('#send').onclick = async () => {
  if (busy || locked || uncertain || !$('#confirmed').checked || !preparedIntent || !caps?.enabled) return;
  const combo = JSON.parse($('#combination').value);
  const input = {requestId:caps.requestPrefix + uid(), projectId:shot.projectId, shotId:shot.shotId, baseVersion:shot.baseVersion, intent:preparedIntent, ...combo, confirmed:true};
  const ticket = nextRevision(); busy = true; locked = true; job = null; preference = null;
  invalidate(); cards.replaceChildren(); $('#actions').hidden = true; message('正在发送模拟请求');
  try {
    const result = await api('suggestions', input);
    if (!current(ticket)) return;
    job = result; busy = false;
    await refresh();
  } catch (error) {
    busy = false;
    if (!current(ticket)) return;
    if (error instanceof HttpError) {
      locked = false;
      if (error.status === 409 && error.reason === 'stale') {
        message('镜头已变化，原版本已过期，请核对新版后重新确认。');
        if (await reloadShot(ticket) && current(ticket)) message('镜头已变化，原版本已过期，请核对新版后重新确认。');
      } else if (error.status === 503) {
        caps.enabled = false; caps.quotaState = 'unknown'; locked = true;
        message('模拟服务拒绝派发，已暂停；请重启演示并核对状态。');
      } else message(`请求被拒绝（${error.status}），请检查输入后重新确认。`);
    } else {
      uncertain = true; locked = true;
      message('发送结果未确认，无法核对编号；请停止并重启模拟演示后再试。');
    }
  }
};
async function render(data, id, ticket) {
  if (!current(ticket, id)) return;
  message(caps?.quotaState === 'exhausted' ? '额度暂停，禁止继续派发' : states[data.state] || '状态未知，请人工核对');
  locked = caps?.quotaState === 'exhausted' || ['pending','running','paused_quota','needs_review','waiting_approval'].includes(data.state);
  if (data.state === 'paused_quota') { caps.enabled = false; caps.quotaState = 'exhausted'; invalidate(); }
  if (data.state !== 'ready') preference = null;
  $('#actions').hidden = !['running','ready','paused_quota'].includes(data.state);
  $('#abort').hidden = !['running','paused_quota'].includes(data.state);
  cards.replaceChildren();
  if (data.state === 'stale') {
    invalidate();
    if (await reloadShot(ticket) && current(ticket, id)) message('镜头已变化，建议已过期；请核对新版后重新确认。');
    return;
  }
  if (data.state !== 'ready') return;
  for (const item of data.suggestions) {
    const card = document.createElement('article'); card.className = 'suggestion';
    const selected = preference?.jobId === id && preference.itemId === item.id;
    card.classList.toggle('suggestion--selected', selected);
    const title = document.createElement('strong'); title.textContent = `建议 ${item.id} · ${item.reason}`; card.append(title);
    for (const diff of item.diff) { const p = document.createElement('p'); p.textContent = `${diff.field === 'prompt' ? '提示词' : '旁白'}\n之前：${diff.before}\n之后：${diff.after}`; card.append(p); }
    const count = document.createElement('p'); count.textContent = `日后预计生成 ${item.generationCount} 次，本次生成 0 次`; card.append(count);
    const button = document.createElement('button'); button.className = 'btn ui-press'; button.textContent = selected ? '已标记偏好' : '标记偏好'; button.setAttribute('aria-pressed', String(selected));
    button.onclick = async () => {
      const check = nextRevision();
      try {
        const result = await api('suggestions/' + id);
        if (!current(check, id)) return;
        if (result.state === 'ready' && result.suggestions.some(s => s.id === item.id)) preference = {jobId:id, itemId:item.id};
        await render(result, id, check);
        if (current(check, id) && result.state === 'ready') message(`已标记建议 ${item.id} 为偏好；未写入工程。`);
      } catch { if (current(check, id)) { cards.replaceChildren(); message('连接中断，无法核对建议；请重新核对状态。'); } }
    };
    card.append(button); cards.append(card);
  }
}
async function refresh() {
  if (busy && !job) { message('正在发送模拟请求，请稍候。'); return; }
  const ticket = nextRevision(), id = job?.id;
  if (!id) { message(uncertain ? '发送结果未确认，无法核对编号；请停止并重启模拟演示后再试。' : '暂无请求。'); return; }
  try {
    const data = await api('suggestions/' + id);
    if (!current(ticket, id)) return;
    await render(data, id, ticket);
    if (current(ticket, id) && data.state === 'running') timer = setTimeout(refresh, 400);
  } catch { if (current(ticket, id)) { cards.replaceChildren(); message('连接中断，请重新核对原单；不会自动重发。'); } }
}
$('#refresh').onclick = refresh;
for (const action of ['abort','reject']) $('#' + action).onclick = async () => {
  if (!job || busy) return;
  const id = job.id, ticket = nextRevision(); busy = true; preference = null; cards.replaceChildren();
  try { await api(`suggestions/${id}/${action}`, {}); if (current(ticket, id)) await refresh(); }
  catch { if (current(ticket, id)) message('操作结果未确认，请重新核对原单。'); }
  finally { busy = false; }
};
for (const scenario of ['stale','quota']) $('#simulate-' + scenario).onclick = async () => {
  if (busy || uncertain) return;
  const ticket = nextRevision();
  try {
    await api('demo-scenario', {scenario}); if (!current(ticket)) return;
    if (scenario === 'quota') {
      const updated = await api('capabilities');
      if (!current(ticket)) return;
      caps = updated; locked = true; invalidate();
      const id = job?.id;
      if (id) await refresh();
      if (current(ticket + (id ? 1 : 0), id) && !caps.enabled) { locked = true; message('额度暂停，禁止继续派发'); }
    } else if (job) await refresh();
    else if (await reloadShot(ticket) && current(ticket)) message('模拟镜头已变化，请核对新版。');
  } catch { if (current(ticket)) message('模拟状态未改变，请重新核对。'); }
};
init();
