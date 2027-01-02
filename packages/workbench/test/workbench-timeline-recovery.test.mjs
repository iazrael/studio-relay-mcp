import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, truncate, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';
import {projectWrite} from './playback-test-fixture.mjs';

async function fixture(t, {voice = true, overlap = false, mobile = false} = {}) {
  const tmp = await mkdtemp(join(tmpdir(), 'timeline-recovery-'));
  const previous = process.env.STUDIO_WORKBENCH_WRITE;
  let wb, browser;
  // End client-owned streams before draining the server; keep its files and
  // write configuration alive until shutdown has completed, even on setup errors.
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await wb?.close(); }
      finally {
        if (previous === undefined) delete process.env.STUDIO_WORKBENCH_WRITE;
        else process.env.STUDIO_WORKBENCH_WRITE = previous;
        await rm(tmp, {recursive:true, force:true});
      }
    }
  });
  const issue = '第12期-测试', dir = join(tmp, 'projects', issue, '制作');
  await mkdir(join(dir,'assets'), {recursive:true});
  const draft = {shots:[{id:'s1',start:0,end:4},{id:'s2',start:overlap ? 0 : 4,end:8}],captions:[{start:3,end:7,text:'旧字幕'}]};
  const project = {shots:[{id:'s1',start:0,end:4,flow:{duration_seconds:4}},{id:'s2',start:4,end:8,flow:{duration_seconds:4}}],bgm:'assets/music.wav',...(voice ? {voiceover:'assets/voice.wav'} : {})};
  if (mobile) for (let i = 2; i < 18; i++) { const shot = {id:`s${i + 1}`,start:i * 4,end:(i + 1) * 4}; draft.shots.push(shot); project.shots.push(shot); }
  const wav = Buffer.alloc(44 + 120000,128); wav.write('RIFF',0); wav.writeUInt32LE(wav.length-8,4); wav.write('WAVEfmt ',8); wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(8000,24); wav.writeUInt32LE(8000,28); wav.writeUInt16LE(1,32); wav.writeUInt16LE(8,34); wav.write('data',36); wav.writeUInt32LE(120000,40);
  await writeFile(join(dir,'draft.json'),JSON.stringify(draft)); await writeFile(join(dir,'project.json'),JSON.stringify(project));
  await writeFile(join(dir,'assets','voice.wav'),wav); await writeFile(join(dir,'assets','music.wav'),wav);
  process.env.STUDIO_WORKBENCH_WRITE = '1';
  wb = createWorkbench({projectsRoot:join(tmp,'projects'),port:0}); await wb.start();
  const origin = `http://127.0.0.1:${wb.server.address().port}`;
  browser = await chromium.launch();
  const page = await browser.newPage({viewport:mobile ? {width:390,height:844} : {width:1440,height:900}}); page.setDefaultTimeout(4000);
  const writes = []; page.on('request', req => { if (projectWrite(req)) writes.push(req.method()); });
  await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  return {page, server: wb.server, dir, draft, project, writes, url:`${origin}/storyboard.html?project=${encodeURIComponent(issue)}`};
}
async function open(page, url) { await page.goto(url); await page.locator('#shot-list button').first().waitFor(); }
async function save(page) { await page.locator('#save').click(); await page.locator('#status').getByText('已落盘', {exact:false}).waitFor(); }

test('冲突重读刷新字幕和替换或移除的音轨', async t => {
  const {page,dir,draft,project,writes,url} = await fixture(t);
  await open(page,url); await showTimeline(page);
  await page.getByRole('button',{name:'草稿预排',exact:true}).click();
  assert.match(await page.locator('.timeline-picture .timeline-clip').nth(1).getAttribute('title'),/4–8/);
  await page.locator('.timeline-close').click();
  await page.locator('#f-duration').fill('6'); await save(page);
  await showTimeline(page);
  assert.match(await page.locator('.timeline-picture .timeline-clip').nth(1).getAttribute('title'),/6–10/);
  assert.match(await page.locator('.timeline-captions .timeline-clip').getAttribute('title'),/3–7/);
  await page.locator('.timeline-close').click();
  draft.captions = [{start:1,end:3,text:'新字幕'}]; await writeFile(join(dir,'draft.json'),JSON.stringify(draft));
  delete project.voiceover; project.bgm = 'assets/voice.wav'; await writeFile(join(dir,'project.json'),JSON.stringify(project));
  await page.locator('#f-prompt').fill('触发冲突'); await page.locator('#save').click();
  await page.locator('#reread').waitFor({state:'visible'}); await page.locator('#reread').click(); await page.locator('#discard-confirm').click();
  await showTimeline(page);
  await page.getByText('新字幕',{exact:true}).waitFor();
  assert.equal(await page.locator('.timeline-captions .timeline-clip').count(),1);
  assert.equal(await page.locator('.timeline-voice .timeline-clip').count(),0);
  assert.match(await page.locator('.timeline-bgm .timeline-clip').textContent(),/voice.wav/);
  assert.deepEqual(writes,['PUT','PUT']);
});

test('切换较短原稿时播放头和字幕受限', async t => {
  const {page,url} = await fixture(t,{voice:false}); await open(page,url);
  await page.locator('#f-duration').fill('6'); await save(page);
  await showTimeline(page); await page.getByRole('button',{name:'草稿预排',exact:true}).click();
  const slider = page.getByRole('slider',{name:'播放头'}); await slider.focus(); await page.keyboard.press('End');
  assert.equal(await slider.getAttribute('aria-valuenow'),'10');
  for (let i = 0; i < 4; i++) await page.getByRole('button',{name:'放大',exact:true}).click();
  await page.locator('.timeline-scroll').evaluate(el => { el.scrollLeft = el.scrollWidth; });
  await page.getByRole('button',{name:'原稿',exact:true}).click();
  assert.equal(await slider.getAttribute('aria-valuemax'),'8'); assert.equal(await slider.getAttribute('aria-valuenow'),'8');
  assert.match(await page.locator('.timeline-note').last().textContent(),/^8\.0 秒 · 当前无字幕/);
  assert.equal(await page.locator('.timeline-scroll').evaluate(el => { const line = el.querySelector('.timeline-head').getBoundingClientRect(), box = el.getBoundingClientRect(); return line.left >= box.left && line.left <= box.right; }),true);
});

test('同起点画面块各自选镜且取消保留输入', async t => {
  const {page,url,writes} = await fixture(t,{overlap:true}); await open(page,url);
  await page.locator('#f-prompt').fill('保留'); await showTimeline(page);
  await page.locator('.timeline-picture .timeline-clip').nth(1).click(); await page.locator('#discard-cancel').click();
  assert.equal(await page.locator('#f-prompt').inputValue(),'保留');
  assert.equal(await page.locator('#shot-list button').first().getAttribute('aria-current'),'true');
  await page.locator('.timeline-picture .timeline-clip').nth(1).click(); await page.locator('#discard-confirm').click();
  assert.equal(await page.locator('#shot-list button').nth(1).getAttribute('aria-current'),'true');
  await page.screenshot({path:'/tmp/workbench-timeline-recovery-desktop.png'});
  await page.locator('.timeline-picture .timeline-clip').first().click();
  assert.equal(await page.locator('#shot-list button').first().getAttribute('aria-current'),'true');
  assert.deepEqual(writes,[]);
});

test('重读后空时间轴将播放头归零', async t => {
  const {page,dir,draft,project,url} = await fixture(t); await open(page,url);
  await showTimeline(page); await page.locator('.timeline-voice .timeline-clip').waitFor();
  await page.getByRole('slider',{name:'播放头'}).focus(); await page.keyboard.press('End');
  assert.equal(await page.getByRole('slider',{name:'播放头'}).getAttribute('aria-valuenow'),'15');
  await page.locator('.timeline-close').click();
  // project.json is now the primary storyboard baseline; clear both sources.
  draft.shots = []; draft.captions = []; project.shots = []; delete project.voiceover; delete project.bgm;
  await writeFile(join(dir,'draft.json'),JSON.stringify(draft)); await writeFile(join(dir,'project.json'),JSON.stringify(project));
  await page.locator('#f-prompt').fill('冲突'); await page.locator('#save').click(); await page.locator('#reread').waitFor({state:'visible'});
  await page.locator('#reread').click(); await page.locator('#discard-confirm').click(); await showTimeline(page);
  await page.getByText('暂无可定位画面', {exact:false}).waitFor();
  const slider = page.getByRole('slider',{name:'播放头'});
  assert.equal(await slider.getAttribute('aria-valuemax'),'0'); assert.equal(await slider.getAttribute('aria-valuenow'),'0');
  assert.match(await page.locator('.timeline-note').last().textContent(),/^0\.0 秒 · 当前无字幕/);
});

test('迟到的投影和素材响应不覆盖重读结果', async t => {
  const {page,dir,draft,project,url} = await fixture(t);
  let release; const gate = new Promise(resolve => { release = resolve; }); t.after(() => release());
  let captured = 0; let ready; const both = new Promise(resolve => { ready = resolve; });
  let completed = 0, finish; const finished = new Promise(resolve => { finish = resolve; });
  for (const path of ['timeline','assets']) await page.route(url=>url.pathname.startsWith('/api/projects/')&&url.pathname.endsWith('/'+path), async route => {
    if (captured < 2 && !route.request().headers()['x-timeline-test']) {
      const response = await route.fetch(); captured++; if (captured === 2) ready();
      await gate; await route.fulfill({response}); completed++; if (completed === 2) finish();
    } else await route.continue();
  });
  await open(page,url); await both;
  draft.captions = [{start:1,end:3,text:'重读字幕'}]; await writeFile(join(dir,'draft.json'),JSON.stringify(draft));
  delete project.voiceover; delete project.bgm; await writeFile(join(dir,'project.json'),JSON.stringify(project));
  await page.locator('#f-prompt').fill('冲突'); await page.locator('#save').click();
  await page.locator('#reread').waitFor({state:'visible'}); await page.locator('#reread').click(); await page.locator('#discard-confirm').click();
  await showTimeline(page); await page.locator('.timeline-captions .timeline-clip').getByText('重读字幕',{exact:true}).waitFor();
  release(); await finished;
  await page.waitForFunction(() => ['timeline','assets'].every(suffix => performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname.endsWith('/' + suffix)).length >= 2));
  assert.equal(await page.locator('.timeline-captions .timeline-clip').textContent(),'重读字幕');
  assert.equal(await page.locator('.timeline-voice .timeline-clip').count(),0);
  assert.equal(await page.locator('.timeline-bgm .timeline-clip').count(),0);
});

test('旧音频元数据迟到及投影失败时不恢复旧轨', async t => {
  const {page,dir,draft,project,url} = await fixture(t);
  await page.addInitScript(() => {
    window.timelineAudioEvents = new Set();
    const create = document.createElement.bind(document);
    document.createElement = (name, ...args) => {
      const el = create(name, ...args);
      if (name === 'audio') {
        // 重读可能主动取消旧请求，也可能在撤销前已经排入事件队列。
        for (const event of ['loadedmetadata','error','abort']) {
          el.addEventListener(event, () => window.timelineAudioEvents.add(el));
        }
      }
      return el;
    };
  });
  let release; const gate = new Promise(resolve => { release = resolve; }); t.after(() => release());
  let ready, count = 0; const captured = new Promise(resolve => { ready = resolve; });
  let done, finished = 0; const completed = new Promise(resolve => { done = resolve; });
  await page.route('**/media/**', async route => { const response = await route.fetch(); if (++count === 2) ready(); await gate; await route.fulfill({response}); if (++finished === 2) done(); });
  await open(page,url); await captured;
  draft.captions = [{start:1,end:3,text:'新版'}]; await writeFile(join(dir,'draft.json'),JSON.stringify(draft));
  delete project.voiceover; delete project.bgm; await writeFile(join(dir,'project.json'),JSON.stringify(project));
  await page.locator('#f-prompt').fill('冲突'); await page.locator('#save').click(); await page.locator('#reread').waitFor({state:'visible'});
  await page.route('**/api/projects/*/timeline', route => route.fulfill({status:503,contentType:'application/json',body:'{"error":"模拟断盘"}'}));
  await page.locator('#reread').click(); await page.locator('#discard-confirm').click(); await showTimeline(page);
  await page.getByText('时间轴数据读取失败，请重读页面。').waitFor(); release(); await completed;
  await page.waitForFunction(() => window.timelineAudioEvents.size >= 2);
  assert.equal(await page.locator('.timeline-voice .timeline-clip').count(),0);
  assert.equal(await page.locator('.timeline-bgm .timeline-clip').count(),0);
  assert.equal(await page.locator('.timeline-captions .timeline-clip').count(),0);
});

test('分镜重读失败时说明失败并保留表单输入', async t => {
  const {page,dir,draft,url} = await fixture(t); await open(page,url);
  draft.captions = []; await writeFile(join(dir,'draft.json'),JSON.stringify(draft));
  await page.locator('#f-prompt').fill('失败后保留'); await page.locator('#save').click(); await page.locator('#reread').waitFor({state:'visible'});
  await page.route('**/api/projects/*/storyboard-draft', route => route.request().method() === 'GET' ? route.fulfill({status:503,contentType:'application/json',body:'{"error":"模拟断盘"}'}) : route.continue());
  await page.locator('#reread').click(); await page.locator('#discard-confirm').click();
  await page.locator('#status').getByText('重读失败', {exact:false}).waitFor();
  assert.equal(await page.locator('#f-prompt').inputValue(),'失败后保留');
  await showTimeline(page); await page.getByText('重读失败，时间轴数据未更新，请重试。').waitFor();
});

test('手机从列表进入详情和时间轴，返回保留滚动及输入', async t => {
  const {page,url,writes} = await fixture(t,{mobile:true}); await open(page,url);
  await page.locator('#shot-list button').nth(1).click();
  await page.locator('#f-prompt').fill('手机输入');
  const detail = page.locator('.sb-workspace'); await detail.evaluate(el => { el.scrollTop = 200; });
  const detailScroll = await detail.evaluate(el => el.scrollTop);
  await showTimeline(page);
  // 两个音轨元数据到达会分别重新渲染滚动容器。先等真实轨道就绪，
  // 防止 Playwright 在 locator 解析与 evaluate 之间碰到已脱离 DOM 的旧容器。
  await page.locator('.timeline-picture .timeline-clip').nth(17).waitFor();
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  await page.locator('.timeline-bgm .timeline-clip').waitFor();
  const track = page.locator('.timeline-scroll'); await track.evaluate(el => { el.scrollLeft = 180; });
  const trackScroll = await track.evaluate(el => el.scrollLeft); assert.ok(trackScroll > 0);
  await page.screenshot({path:'/tmp/workbench-timeline-recovery-mobile.png'});
  await page.locator('.timeline-close').click();
  assert.equal(await page.locator('body').getAttribute('data-view'),'detail');
  assert.equal(await page.locator('#f-prompt').inputValue(),'手机输入');
  assert.equal(await detail.evaluate(el => el.scrollTop),detailScroll);
  await showTimeline(page); assert.equal(await track.evaluate(el => el.scrollLeft),trackScroll);
  assert.deepEqual(writes,[]);
});

async function showTimeline(page) {
  if (await page.locator('#timeline').isHidden()) await page.locator('#timeline-open').click();
  await page.locator('#timeline').waitFor();
}

test('桌面同时查看镜头和编辑区，拖动秒尺切镜、查看信息、收起再打开均不写入', async t => {
  const {page,url,writes} = await fixture(t);
  await open(page,url);
  const toggle = page.locator('#timeline-open');
  assert.equal(await toggle.getAttribute('aria-expanded'),'true');
  const preview = await page.locator('.timeline-preview').boundingBox();
  const form = await page.locator('#editor').boundingBox();
  assert.ok(preview.width > 0 && preview.x + preview.width <= form.x);
  await page.click('#show-meta');
  assert.ok(await page.locator('#meta').isVisible());
  await page.click('#show-meta');
  const ruler = page.locator('.timeline-ruler');
  const box = await ruler.boundingBox();
  const clipWidth = (await page.locator('.timeline-picture .timeline-clip').first().boundingBox()).width;
  await page.mouse.move(box.x + 12, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + clipWidth * 1.25, box.y + 8, {steps:4});
  await page.mouse.up();
  await page.locator('#shot-list button').nth(1).and(page.locator('[aria-current=true]')).waitFor();
  assert.equal(await ruler.getAttribute('aria-valuenow'),'5');
  await page.click('#prev-shot');
  assert.equal(await page.locator('#shot-list button').nth(1).getAttribute('aria-current'),'true');
  await page.click('.timeline-edit');
  for (let i = 0; i < 5; i++) await page.getByRole('button',{name:'放大',exact:true}).click();
  await page.locator('#shot-list button').nth(1).click();
  const line = await page.locator('.timeline-head').boundingBox();
  const track = await page.locator('.timeline-scroll').boundingBox();
  assert.ok(line.x >= track.x && line.x + line.width <= track.x + track.width);
  await page.click('#prev-shot');
  assert.equal(await ruler.getAttribute('aria-valuenow'),'0');
  await page.click('.timeline-edit');
  await page.fill('#f-prompt','先保留');
  await page.click('#next-shot');
  assert.equal(await ruler.getAttribute('aria-valuenow'),'4');
  assert.equal(await page.locator('#shot-list button').first().getAttribute('aria-current'),'true');
  assert.equal(await page.locator('#discard-cancel').isVisible(),false);
  await page.click('.timeline-edit');
  await page.click('#discard-cancel');
  assert.equal(await page.inputValue('#f-prompt'),'先保留');
  assert.equal(await ruler.getAttribute('aria-valuenow'),'4');
  await page.click('#prev-shot');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  await toggle.click();
  assert.equal(await ruler.getAttribute('aria-valuenow'),'0');
  assert.deepEqual(writes,[]);
});

test('连播验收：列表切镜先停表，取消保留输入和焦点，点当前编辑镜回到起点', async t => {
  const {page,url}=await fixture(t);
  await open(page,url);
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  await page.fill('#f-prompt','保留');
  await page.click('.timeline-play');
  await page.waitForFunction(()=>Number(document.querySelector('.timeline-ruler').ariaValueNow)>0.1);
  await page.locator('#shot-list button').nth(1).click();
  await page.locator('#discard[open]').waitFor();
  assert.equal(await page.locator('.timeline-play').innerText(),'播放');
  const ruler=page.locator('.timeline-ruler');
  const head=await ruler.getAttribute('aria-valuenow');
  await page.click('#discard-cancel');
  assert.equal(await ruler.getAttribute('aria-valuenow'),head);
  await page.click('#next-shot');
  await page.locator('#shot-list button').first().click();
  assert.equal(await ruler.getAttribute('aria-valuenow'),'0');
  const other=page.locator('.timeline-picture button').nth(1);
  await other.click();
  await page.click('#discard-cancel');
  assert.equal(await other.evaluate(el=>el===document.activeElement),true);
  assert.equal(await page.inputValue('#f-prompt'),'保留');
});

async function deferMetadata(page) {
  await page.addInitScript(()=>{
    window.pendingMeta=[];
    Object.defineProperty(HTMLAudioElement.prototype,'onloadedmetadata',{
      set(fn) {
        if (!fn) return;
        const index = window.pendingMeta.length;
        window.pendingMeta.push(null);
        this.addEventListener('loadedmetadata',()=>{window.pendingMeta[index]=fn;},{once:true});
      }
    });
  });
}

test('连播验收：音频元数据晚到不打断拖尺，过期回调不替换秒尺', async t => {
  const {page,url}=await fixture(t);
  await deferMetadata(page);
  await open(page,url);
  await page.waitForFunction(()=>window.pendingMeta.filter(Boolean).length===2);
  await page.evaluate(()=>{window.oldMeta=window.pendingMeta; window.pendingMeta=[];});
  await page.click('#timeline-open');
  await page.click('#timeline-open');
  const ruler=page.locator('.timeline-ruler');
  await ruler.evaluate(el=>{window.beforeRuler=el;});
  await page.evaluate(()=>window.oldMeta.forEach(fn=>fn()));
  assert.ok(await ruler.evaluate(el=>window.beforeRuler===el));
  await page.waitForFunction(()=>window.pendingMeta.filter(Boolean).length===2);
  await page.fill('#f-prompt','保留');
  const box=await ruler.boundingBox();
  await page.mouse.move(box.x+10,box.y+10);
  await page.mouse.down();
  await page.mouse.move(box.x+300,box.y+10);
  await page.evaluate(()=>window.pendingMeta.forEach(fn=>fn()));
  await page.mouse.up();
  await page.click('#discard-cancel');
  assert.equal(await ruler.getAttribute('aria-valuenow'),'0');
  await page.locator('.timeline-voice .timeline-clip').waitFor();
});

test('连播验收：连续媒体尚无可播数据时停表，实际 HTTP 响应恢复后续播', async t => {
  const {page,url}=await fixture(t);
  let ready, release;
  const captured=new Promise(r=>ready=r), gate=new Promise(r=>release=r);
  t.after(release);
  await page.route(u=>/\/timeline-preview\/[a-f0-9]{64}\/media$/.test(u.pathname),async route=>{
    ready();await gate;await route.continue();
  },{times:1});
  await open(page,url);
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  await page.click('.timeline-play');
  await captured;
  await page.locator('.timeline-preview--loading').waitFor();
  const ruler=page.locator('.timeline-ruler');
  const head=await ruler.getAttribute('aria-valuenow');
  await page.waitForTimeout(500);
  assert.equal(await ruler.getAttribute('aria-valuenow'),head);
  release();
  await page.waitForFunction(h=>Number(document.querySelector('.timeline-ruler').ariaValueNow)>h+0.1,Number(head),{timeout:10000});
  assert.equal(await page.locator('.timeline-preview video').count(),1);
});

test('播放诊断：手机实际下载 JSON，混合视频响应晚到和错误都有证据，无路径或后台反馈上传', async t=>{
  const {page,url,writes}=await fixture(t,{mobile:true});
  await page.setViewportSize({width:393,height:852});
  await open(page,url);await showTimeline(page);
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  await page.locator('.timeline-bgm .timeline-clip').waitFor();
  let diagnosticReads=0;
  page.on('request',r=>{if(r.url().includes('/api/playback-diagnostics?'))diagnosticReads++;});
  const media=u=>/\/timeline-preview\/[a-f0-9]{64}\/media$/.test(u.pathname);
  await page.route(media,async route=>{
    await new Promise(r=>setTimeout(r,650));return route.continue();
  });
  await page.locator('.timeline-play').click();
  await page.waitForFunction(()=>document.querySelector('.timeline-preview--continuous video')?.currentTime>.25,null,{timeout:30000});
  const settings=page.locator('.timeline-settings');
  await settings.locator('.timeline-settings-toggle').click();
  // Force next actual mixed media request to fail via monitor mute (new proxy).
  await page.unroute(media);
  await page.route(media,route=>route.fulfill({status:503,body:''}));
  await page.getByRole('button',{name:'静音配乐轨',exact:true}).click();
  await page.getByRole('button',{name:'重试',exact:true}).waitFor({timeout:30000});
  const report=settings.locator('.playback-report');await report.locator('summary').click();
  await report.getByLabel('问题现象（可选）').selectOption('audio_late');
  const summary=report.locator('.playback-summary');
  assert.ok(await summary.isVisible());
  const bounds=await summary.boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=393);
  assert.match(await summary.innerText(),/起播耗时[\s\S]*累计等待[\s\S]*视频丢帧/);
  assert.match(await summary.innerText(),/诊断编号\s+[0-9a-f]{8}/);
  if(process.env.PREVIEW_REPORT_SCREENSHOT)await page.screenshot({path:process.env.PREVIEW_REPORT_SCREENSHOT});
  assert.equal(diagnosticReads,0,'正常播放和打开面板不发诊断请求');
  const dl=page.waitForEvent('download');await report.getByRole('button',{name:'下载诊断'}).click();
  const data=JSON.parse(await readFile(await (await dl).path(),'utf8'));
  assert.equal(diagnosticReads,1);
  assert.match(data.pb,/^[a-f0-9]{32}$/);
  assert.equal(data.symptom.type,'audio_late');
  assert.ok(data.events.some(e=>e.type==='timeline.wait.begin'));
  assert.ok(data.events.some(e=>e.type==='timeline.wait.end'&&e.durationMs>=500));
  assert.ok(data.events.some(e=>e.type==='preview.error')||data.incidents.some(e=>e.type==='media.error'));
  assert.ok(data.events.length<=data.ringCapacity);
  assert.doesNotMatch(JSON.stringify(data),/voice\.wav|music\.wav|第12期|旧字幕|\/media\/|workspace=/);
  assert.deepEqual(writes,[]);
});

test('播放诊断：独立预览的旧媒体释放不会覆盖新一次播放',async t=>{
  const {page,url}=await fixture(t);await open(page,url);await showTimeline(page);
  const result=await page.evaluate(async()=>{
    const d=await import('/playback-diagnostics.mjs');
    const pathBytes=[...new TextEncoder().encode('第12期-测试/制作/assets/voice.wav')]
      .map(n=>String.fromCharCode(n)).join('');
    const encoded='/media/'+btoa(pathBytes).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
    const audio=()=>{const a=document.createElement('audio');a.muted=true;document.body.append(a);a.src=d.watch(a,encoded,'voice','asset');return a;};
    const first=audio();await first.play();
    const paused=new Promise(r=>first.addEventListener('pause',r,{once:true}));first.pause();await paused;
    const second=audio();await second.play();d.unwatch(first);first.remove();
    const trace=d.snapshot();
    second.pause();d.unwatch(second);second.remove();
    return trace.attempts.filter(a=>a.surface==='asset');
  });
  assert.equal(result.length,2);
  assert.equal(result[0].outcome,'paused');
  assert.equal(result[1].outcome,null);
  assert.equal(result[1].mediaOutcomes,undefined);
});

test('连播验收：横屏保留画面和控制，滚动轨道时秒尺和轨道名同步', async t => {
  const {page,url}=await fixture(t);
  await page.setViewportSize({width:844,height:390});
  await open(page,url); await showTimeline(page);
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  const preview=await page.locator('.timeline-preview').boundingBox();
  const timeline=await page.locator('#timeline').boundingBox();
  assert.ok(preview.x+preview.width<=timeline.x && preview.height>=90);
  const trackBox=await page.locator('.timeline-tracks').boundingBox();
  assert.ok(trackBox.height>=88,'横屏至少同时显示标尺和完整一轨');
  for(const sel of ['.timeline-play','#prev-shot','#next-shot','.timeline-modes button','.timeline-settings-toggle']){
    for(const control of await page.locator(sel).all()){const hit=await control.boundingBox();assert.ok(hit.width>=44&&hit.height>=44,sel+JSON.stringify(hit));}
  }
  await page.getByRole('button',{name:'草稿预排',exact:true}).click();
  const ruler=page.locator('.timeline-ruler');
  if(!await page.locator('#show-meta').isVisible())await page.locator('#storyboard-more summary').click();
  await page.click('#show-meta',{timeout:1000});
  assert.ok(await page.locator('#meta').isVisible());
  await page.click('#show-meta');
  const y=(await ruler.boundingBox()).y;
  await page.locator('.timeline-scroll').evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await page.waitForFunction(()=>document.querySelector('.timeline-rail').scrollTop>0);
  assert.equal((await ruler.boundingBox()).y,y);
  const label=await page.locator('.timeline-rail .timeline-label').last().boundingBox();
  const row=await page.locator('.timeline-sfx').boundingBox();
  assert.ok(Math.abs(label.y-row.y)<1);
});

test('连播验收：配乐仍在载入时收起，再展开保留配音尾段位置', async t => {
  const {page,url}=await fixture(t);
  await deferMetadata(page);
  await open(page,url);
  await page.waitForFunction(()=>window.pendingMeta.filter(Boolean).length===2);
  await page.evaluate(()=>window.pendingMeta[0]());
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  const ruler=page.locator('.timeline-ruler');
  await ruler.press('End');
  await ruler.press('ArrowLeft');
  assert.equal(await ruler.getAttribute('aria-valuenow'),'14');
  await page.click('#timeline-open');
  await page.click('#timeline-open');
  assert.equal(await ruler.getAttribute('aria-valuenow'),'14');
});

test('手机剪辑检查器不挡时间轴轨道，切换工具且未保存不可导出', async t => {
  const {page,url,writes} = await fixture(t,{mobile:true}); await open(page,url);
  await page.locator('#shot-list button').nth(1).click();
  await showTimeline(page);
  await page.getByRole('button',{name:'草稿预排',exact:true}).click();
  await page.locator('.timeline-voice .timeline-clip').waitFor();
  await page.locator('.timeline-bgm .timeline-clip').waitFor();
  const exportButton = page.getByRole('button',{name:'快速预览'});
  assert.equal(await exportButton.isDisabled(),true);
  const track = page.locator('.timeline-scroll');
  const initial = await track.boundingBox();
  await page.getByRole('button',{name:'缩放与监听',exact:true}).click();
  await page.locator('.timeline-editor summary').click();
  const panel = page.locator('.timeline-edit-controls');
  await panel.waitFor();
  const opened = await track.boundingBox(), inspector = await panel.boundingBox();
  assert.equal(opened.height,initial.height,'展开检查器应保持全部轨道可用空间');
  assert.ok(opened.height >= 128,'手机至少能同时查看画面、字幕和部分配音');
  assert.ok(inspector.y + inspector.height <= opened.y);
  assert.equal(await exportButton.isVisible(),true);
  await panel.getByRole('button',{name:'字幕',exact:true}).click();
  assert.equal(await panel.getByLabel('字幕文本').isVisible(),true);
  await panel.getByRole('button',{name:'声音',exact:true}).click();
  assert.equal(await panel.getByLabel('延后（秒）').isVisible(),true);
  await panel.getByRole('button',{name:'片段',exact:true}).click();
  await panel.getByLabel('出点',{exact:true}).fill('3.4');
  await panel.getByRole('button',{name:'应用入出点'}).click();
  assert.equal(await exportButton.isDisabled(),true);
  assert.match(await page.locator('.timeline-picture .timeline-clip').nth(1).textContent(),/ · 3\.4秒/);
  assert.equal(await panel.getByLabel('出点',{exact:true}).inputValue(),'3.4');
  await panel.getByRole('button',{name:'完成',exact:true}).click();
  assert.equal(await panel.isVisible(),false);
  assert.equal(await exportButton.isVisible(),true);
  assert.deepEqual(writes,[]);
});

// Keep an actual loopback media transfer in flight: Chromium does not consume this
// response body, so server.close() cannot finish until the browser disconnects.
test('仍有浏览器媒体请求时也能结束回归夹具', async t => {
  const {page, server, dir, url} = await fixture(t);
  await open(page,url);
  const media = join(dir,'assets','pending.wav');
  await writeFile(media,'');
  await truncate(media,128 * 1024 * 1024); // sparse; never buffer the body in Node or Chromium
  const id = Buffer.from('第12期-测试/制作/assets/pending.wav').toString('base64url');
  await page.evaluate(async id => {
    const response = await fetch('/media/' + id);
    if (!response.ok) throw Error('media HTTP ' + response.status);
    window.pendingBody = response.body;
  }, id);
  // If shutdown is wrongly waiting on the live client, explicitly release it so
  // a regression reports the broken lifecycle instead of stalling the whole file.
  let neededRescue = false;
  const rescue = setInterval(() => {
    if (server.listening || page.isClosed() || neededRescue) return;
    neededRescue = true;
    page.evaluate(() => window.pendingBody.cancel()).catch(() => {});
  }, 25);
  t.after(() => {
    clearInterval(rescue);
    assert.equal(neededRescue,false,'服务端停止时仍在等待浏览器释放媒体请求');
  });
});
