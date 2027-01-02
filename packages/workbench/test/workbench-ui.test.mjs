// 制作工作台前端回归（fixtures/legacy-web/app.js，Playwright 真实浏览器）：
// 1) 窄屏关闭预览立即暂停音视频；2) 关闭动画未决回调清理，快速重开不被旧回调关闭、不抢焦点；
// 3) 切换项目同步清空数量与版本下拉，失败不残留且重试可恢复。
// 服务用 tools/workbench.mjs 的 createWorkbench 临时起，素材在临时目录，不碰真实 projects/。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

const ISSUE_A = '第01期-甲';
const ISSUE_B = '第02期-乙';
const ISSUE_C = '第03期-丙';

/* 8bit PCM 单声道 wav：Chromium 无专有编解码器也能真播放 */
function wavBytes(ms = 1500) {
  const rate = 8000;
  const count = Math.floor(rate * ms / 1000);
  const data = Buffer.alloc(count);
  for (let i = 0; i < count; i += 1) {
    data[i] = Math.max(0, Math.min(255, Math.round(100 * Math.sin(i * 0.2)) + 128));
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);          // PCM
  header.writeUInt16LE(1, 22);          // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);       // byte rate
  header.writeUInt16LE(1, 32);          // block align
  header.writeUInt16LE(8, 34);          // bits
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const SHOTS = join(tmpdir(), 'workbench-ui-shots');
let base, workbench, origin, browser;

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'workbench-ui-'));
  await mkdir(SHOTS, { recursive: true });
  const projects = join(base, 'projects');
  await mkdir(join(projects, ISSUE_A, '制作/assets'), { recursive: true });
  await mkdir(join(projects, ISSUE_A, '制作/renders/v2'), { recursive: true });
  await mkdir(join(projects, ISSUE_B, '制作/assets'), { recursive: true });
  await mkdir(join(projects, ISSUE_C, '制作/assets'), { recursive: true });
  await writeFile(join(projects, ISSUE_A, '制作/assets/voice.wav'), wavBytes());
  await writeFile(join(projects, ISSUE_A, '制作/assets/pic.png'), PNG_1PX);
  await writeFile(join(projects, ISSUE_A, '制作/assets/clip.mp4'), 'fake');
  await writeFile(join(projects, ISSUE_A, '制作/renders/v2/film.mp4'), 'fake');
  await writeFile(join(projects, ISSUE_B, '制作/assets/b.wav'), wavBytes());
  await writeFile(join(projects, ISSUE_C, '制作/assets/c.png'), PNG_1PX);
  workbench = createWorkbench({
    projectsRoot: projects,
    staticDir: join(REPO_ROOT, 'test/fixtures/legacy-web'),
    port: 0,
    host: '127.0.0.1',
  });
  await workbench.start();
  origin = `http://127.0.0.1:${workbench.server.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await workbench?.close();
  await rm(base, { recursive: true, force: true });
});

/* 窄屏视口（<767 触发浮层预览）；乙期首次请求挂起制造可见 loading；丙期可按 gate 切失败/放行。
   项目列表按期数倒序，初始落在丙期，这里统一点进甲期（窄屏点击即切换到素材视图）。 */
async function openPage(gate = { c: 'pass' }) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let issueBRequests = 0;
  await page.route('**/api/projects/*/assets*', async (route) => {
    const url = route.request().url();
    if (url.includes(encodeURIComponent(ISSUE_B))) {
      issueBRequests += 1;
      if (issueBRequests === 1) await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    if (url.includes(encodeURIComponent(ISSUE_C)) && gate.c === 'fail') {
      await route.fulfill({
        status: 500,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ error: '模拟目录离线' }),
      });
      return;
    }
    await route.continue();
  });
  await page.goto(origin);
  await page.waitForSelector('#project-list .project-item');
  await page.locator('#project-list .project-item', { hasText: ISSUE_A }).click();
  await page.waitForSelector('#stage .grid:not([data-skeleton="true"]) .card');
  return page;
}

const versionValues = (page) => page.$$eval('#version option', (options) => options.map((o) => o.value));
const previewState = (page) => page.evaluate(() => document.body.dataset.preview);

/* 窄屏切期数：素材视图 → 期数视图 → 点目标期（点击后自动回到素材视图） */
async function switchProject(page, name) {
  await page.locator('#back-to-projects').click();
  await page.locator('#project-list .project-item', { hasText: name }).click();
}

test('窄屏关闭预览立即暂停音频，动画结束后焦点回到来源卡片', async () => {
  const page = await openPage();
  try {
    await page.getByRole('button', { name: 'voice.wav' }).click();
    await page.waitForSelector('body[data-preview="open"]');
    await page.locator('#preview audio').evaluate((el) => el.play());
    await page.waitForFunction(() => {
      const audio = document.querySelector('#preview audio');
      return audio && !audio.paused && audio.currentTime > 0;
    });
    await page.screenshot({ path: join(SHOTS, '1-playing.png') });

    await page.locator('#preview .preview__close').click();
    // 关闭是异步动画，但媒体必须在点击返回的同步路径里就暂停
    assert.equal(await previewState(page), 'closing');
    assert.equal(await page.evaluate(() => document.querySelector('#preview audio')?.paused), true);
    await page.screenshot({ path: join(SHOTS, '1-closing.png') });

    await page.waitForFunction(() => document.body.dataset.preview === 'closed');
    assert.equal(await page.evaluate(() => document.activeElement?.querySelector('.card__name')?.textContent), 'voice.wav');
    await page.screenshot({ path: join(SHOTS, '1-closed.png') });
  } finally {
    await page.close();
  }
});

test('关闭动画期间快速打开另一素材：旧回调不关闭新预览、不抢焦点', async () => {
  const page = await openPage();
  try {
    await page.getByRole('button', { name: 'pic.png' }).click();
    await page.waitForSelector('body[data-preview="open"]');
    assert.match(await page.textContent('.preview__title'), /pic\.png/);

    await page.locator('#preview .preview__close').click();   // sheet-out 180ms 开始
    assert.equal(await previewState(page), 'closing');
    // 同一同步块内连点：模拟关闭后立刻打开另一素材（260ms 兜底尚未触发）
    await page.evaluate(() => {
      const card = [...document.querySelectorAll('.card[data-id]')]
        .find((c) => c.textContent.includes('clip.mp4'));
      card.click();
    });
    assert.equal(await previewState(page), 'open');
    await page.screenshot({ path: join(SHOTS, '2-reopened.png') });

    await page.waitForTimeout(400);                            // 越过 animationend 与兜底 timer
    assert.equal(await previewState(page), 'open');
    assert.equal(await page.getAttribute('#scrim', 'hidden'), null);
    assert.match(await page.textContent('.preview__title'), /clip\.mp4/);
    assert.equal(
      await page.evaluate(() => document.activeElement?.classList.contains('preview__close')),
      true,
    );
    await page.screenshot({ path: join(SHOTS, '2-after-timer.png') });
  } finally {
    await page.close();
  }
});

test('切换项目：loading 同步清空数量与版本，失败不残留且重试恢复', async () => {
  const gate = { c: 'pass' };
  const page = await openPage(gate);
  try {
    // 期甲 ready：数量与版本就位
    assert.equal(await page.textContent('#asset-count'), '4 个素材');
    assert.deepEqual(await versionValues(page), ['all', 'source', 'v2']);

    // 点乙（请求挂起）：同步路径必须先清空上期数量与版本下拉
    await switchProject(page, ISSUE_B);
    assert.equal(await page.textContent('#current-project'), ISSUE_B);
    assert.equal(await page.textContent('#asset-count'), '');
    assert.deepEqual(await versionValues(page), ['all']);
    assert.ok(await page.$('#stage .grid[data-skeleton="true"]'));
    await page.screenshot({ path: join(SHOTS, '3-loading.png') });

    await page.waitForFunction(() => /个素材/.test(document.querySelector('#asset-count')?.textContent ?? ''));
    assert.equal(await page.textContent('#asset-count'), '1 个素材');

    // 点丙（服务端 500）：错误态数量为空、版本下拉不残留上期
    gate.c = 'fail';
    await switchProject(page, ISSUE_C);
    await page.waitForSelector('#stage .state-block');
    assert.match(await page.textContent('#stage'), /素材目录读取失败/);
    assert.match(await page.textContent('#stage'), /模拟目录离线/);
    assert.equal(await page.textContent('#asset-count'), '');
    assert.deepEqual(await versionValues(page), ['all']);
    await page.screenshot({ path: join(SHOTS, '3-error.png') });

    // 放行后点重试：恢复丙期数量与版本
    gate.c = 'pass';
    await page.locator('#stage .state-block button', { hasText: '重试' }).click();
    await page.waitForFunction(() => /个素材/.test(document.querySelector('#asset-count')?.textContent ?? ''));
    assert.equal(await page.textContent('#asset-count'), '1 个素材');
    assert.deepEqual(await versionValues(page), ['all', 'source']);
    await page.screenshot({ path: join(SHOTS, '3-recovered.png') });
  } finally {
    await page.close();
  }
});

// Mobile size gate: a usable feed, not just hidden labels or smaller tap targets.
test('320px 素材顶部快捷按类型筛选可见且触区达标，搜索范围可展开且保留筛选', async () => {
  const page = await openPage();
  try {
    await page.setViewportSize({width:320,height:640});
    assert.ok(await page.locator('#stage').evaluate(e=>e.getBoundingClientRect().height)>=500);
    assert.equal(await page.locator('#mobile-kind-bar').isVisible(),true);
    const kindBox=await page.locator('#mobile-kind-bar [data-kind="image"]').boundingBox();
    assert.ok(kindBox.width>=44&&kindBox.height>=44,'快捷类型筛选触区应达到44px');
    await page.locator('#mobile-kind-bar [data-kind="image"]').click();
    assert.equal(await page.locator('#stage .card').count(),1);
    await page.locator('#mobile-kind-bar [data-kind="all"]').click();
    assert.equal(await page.locator('#stage .card').count(),4);
    assert.equal(await page.locator('#mobile-project-mode').isVisible(),true);
    assert.match(await page.locator('#mobile-project-mode').textContent(),/只读/);
    await page.getByRole('button',{name:'搜索与筛选'}).click();
    await page.locator('#asset-filter-dialog[open]').waitFor();
    assert.equal(await page.locator('#search').evaluate(e=>e===document.activeElement),true);
    for(const sel of ['#back-to-projects','#search','#version','#kind-filter [data-kind="image"]']){
      const box=await page.locator(sel).boundingBox();assert.ok(box.width>=44&&box.height>=44,sel);
    }
    await page.locator('#kind-filter [data-kind="image"]').click();
    await page.locator('#search').fill('pic');
    await page.locator('#version').selectOption('source');
    await page.getByRole('button',{name:'完成筛选'}).click();
    await page.waitForFunction(()=>document.querySelector('#asset-filter-toggle').dataset.filterCount==='3');
    assert.equal(await page.locator('#mobile-kind-bar [data-kind=image]').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('#stage .card').count(),1);
    await page.getByRole('button',{name:'搜索与筛选'}).click();
    assert.equal(await page.locator('#search').inputValue(),'pic');
    assert.equal(await page.locator('#version').inputValue(),'source');
    assert.equal(await page.locator('#kind-filter [data-kind=image]').getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:'完成筛选'}).click();
    assert.equal(await page.locator('#asset-filter-toggle').evaluate(e=>e===document.activeElement),true);
    await page.getByRole('button',{name:'pic.png'}).click();
    await page.locator('#preview img').waitFor();
    await page.getByRole('button',{name:'放大查看'}).click();
    await page.locator('#lightbox[open]').waitFor();
    await page.locator('#lightbox-close').click();
    await page.locator('.preview__close').click();
    await page.waitForFunction(()=>document.body.dataset.preview==='closed');
    assert.equal(await page.getByRole('button',{name:'pic.png'}).evaluate(e=>e===document.activeElement),true);
    await page.getByRole('button',{name:'搜索与筛选'}).click();
    await page.getByRole('button',{name:'清除筛选'}).click();await page.getByRole('button',{name:'完成筛选'}).click();
    assert.equal(await page.locator('#stage .card').count(),4);
    await page.locator('#asset-tabs [data-view=outputs]').click();
    assert.equal(await page.locator('#mobile-kind-bar').isVisible(),false);
    await page.getByRole('button',{name:'搜索与筛选'}).click();
    assert.equal(await page.locator('#kind-filter').isVisible(),false);
    await page.getByRole('button',{name:'完成筛选'}).click();
    assert.equal(await page.locator('#stage .card').count(),1);
    await page.locator('#asset-tabs [data-view=library]').click();
    assert.equal(await page.locator('#mobile-kind-bar').isVisible(),true);
    await page.getByRole('button',{name:'更多项目操作'}).click();
    assert.ok(await page.getByRole('link',{name:'AI 助手'}).isVisible());
    await page.getByRole('button',{name:'关闭更多项目操作'}).click();
    assert.equal(await page.locator('#project-more-toggle').evaluate(e=>e===document.activeElement),true);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }finally{await page.close();}
});

test('横屏触控用宽度排工具栏，旋转后放大入口不丢失',async()=>{
  const page=await browser.newPage({viewport:{width:852,height:393},isMobile:true,hasTouch:true});
  try{
    await page.goto(origin);
    await page.getByRole('button',{name:ISSUE_A,exact:true}).tap();
    await page.getByRole('button',{name:'pic.png'}).waitFor();
    assert.ok(await page.locator('#stage').evaluate(e=>e.getBoundingClientRect().height)>=200);
    assert.equal(await page.locator('.projects').isVisible(),false);
    await page.getByRole('button',{name:'pic.png'}).tap();
    const img=page.locator('#preview img');
    await img.waitFor();await img.evaluate(e=>e.dataset.rotationProof='retained');
    const zoom=page.getByRole('button',{name:'放大查看'});
    await page.locator('#preview').evaluate(e=>Promise.all(e.getAnimations().map(a=>a.finished)));
    const hit=await zoom.boundingBox();assert.ok(Math.round(hit.width)>=44&&Math.round(hit.height)>=44);
    await page.touchscreen.tap(hit.x+3,hit.y+3);
    await page.locator('#lightbox[open]').waitFor();
    await page.locator('#lightbox-close').tap();
    await page.setViewportSize({width:393,height:852});
    assert.equal(await img.getAttribute('data-rotation-proof'),'retained');
    await zoom.tap();await page.locator('#lightbox[open]').waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  }finally{await page.close();}
});

test('手机轻量预览用图片缩略图，代理失败仍可切回原画并放大', async t => {
  const page = await browser.newPage({viewport:{width:393,height:852}});
  t.after(()=>page.close());
  page.setDefaultTimeout(6000);
  await page.route(origin+'/',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:(await response.text()).replace('<head>','<head><meta name="light-preview">')});
  });
  await page.route('**/media/*?preview=thumb', route=>route.fulfill({contentType:'image/png',body:PNG_1PX}));
  await page.route('**/media/*?preview=proxy', route=>route.fulfill({status:503,body:'预览失败'}));
  await page.goto(origin);
  await page.locator('#project-list .project-item',{hasText:ISSUE_A}).click();
  const thumb=page.locator('#stage .card',{hasText:'clip.mp4'}).locator('img');
  assert.match(await thumb.getAttribute('src'),/preview=thumb$/);
  await page.getByRole('button',{name:'pic.png'}).click();
  await page.locator('.media-error').waitFor();
  await page.getByRole('button',{name:'查看原画'}).click();
  const image=page.locator('.media-stage img');
  assert.doesNotMatch(await image.getAttribute('src'),/preview/);
  await page.getByRole('button',{name:'放大查看'}).waitFor();
  await page.getByRole('button',{name:'切回轻量预览'}).click();
  await page.locator('.media-error').waitFor();
});

test('从手机素材预览导出音频诊断：关联同一次媒体请求，不包含文件名，不主动上传', async t => {
  const page = await openPage();
  t.after(() => page.close());
  const requests = [];
  page.on('request', req => requests.push({ method:req.method(), url:new URL(req.url()) }));
  await page.getByRole('button', { name:'voice.wav' }).click();
  const audio = page.locator('#preview audio');
  const tagged = new URL(await audio.getAttribute('src'), origin);
  assert.match(tagged.searchParams.get('pb'), /^[0-9a-f]{32}$/);
  assert.match(tagged.searchParams.get('pa'), /^[0-9a-f]{12}$/);
  assert.equal(await page.locator('#stage [src*="pb="]').count(), 0, '缩略图读取不记为播放');
  await audio.evaluate(el => el.play());
  await page.waitForFunction(() => document.querySelector('#preview audio').currentTime > .05);
  await page.locator('#preview .playback-report summary').click();
  assert.equal(requests.some(req => req.url.pathname === '/api/playback-diagnostics'), false);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', {name:'下载诊断'}).click();
  const file = await downloading;
  const raw = await readFile(await file.path(), 'utf8'), report = JSON.parse(raw);
  assert.equal(report.pb, tagged.searchParams.get('pb'));
  assert.ok(report.events.some(e => e.type === 'media.playing' && e.surface === 'asset' && e.role === 'audio'));
  assert.ok(report.server.events.some(e => e.type === 'request' && e.clientAssetTag === tagged.searchParams.get('pa')));
  assert.ok(report.server.events.some(e => e.type === 'request' && e.resource === 'asset-index'), '真实素材清单 GET 和播放请求共享同一诊断号');
  assert.ok(!raw.includes('voice.wav') && !raw.includes(ISSUE_A) && !raw.includes(tagged.pathname));
  assert.deepEqual(requests.filter(req => req.url.pathname === '/api/playback-diagnostics').map(req => req.method), ['GET']);
});
