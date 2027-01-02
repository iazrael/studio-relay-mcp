// 任务中心 UI（fixtures/legacy-web/tasks.html + tasks.js）的 Playwright 验证：
// 1. 超过列表上限（截断）后，状态筛选与编号搜索仍能直达旧任务（服务端筛选）；
// 2. 详情浮层关闭：正常关闭回焦点、快速重开不被旧关闭回调误关、reduced motion 立即关闭。
// 用临时任务库（>2000 条）与本服务的静态页面，不触碰生产数据。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';
import { seedTaskWire } from './workbench-tasks.test.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB_DIR = join(REPO_ROOT, 'test/fixtures/legacy-web');

let base;
let workbench;
let origin;
let browser;
let page;

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'workbench-tasks-ui-'));
  const { mcp } = await seedTaskWire(join(base, 'studio'));
  workbench = createWorkbench({
    projectsRoot: join(base, 'projects'),
    staticDir: WEB_DIR,                                      // 真实页面三件套（只读使用）
    mcp,
    port: 0,
    host: '127.0.0.1',
  });
  await workbench.start();
  origin = `http://127.0.0.1:${workbench.server.address().port}`;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 900, height: 800 } });   // 中屏：详情为浮层
});

after(async () => {
  await browser?.close();
  await workbench?.close();
  await rm(base, { recursive: true, force: true });
});

const row = id => page.locator(`.task-row[data-id="${id}"]`);
const gotoTasks = async (all=false) => {
  await page.goto(`${origin}/tasks.html`);
  await page.waitForSelector('.task-row', { timeout: 10000 });
  if(all){await page.locator('#task-view-toggle').click();await page.waitForSelector('.task-row[data-id="t-complete"]');}
};
const detailState = () => page.evaluate(() => document.body.dataset.detail);
const focusedClass = () => page.evaluate(() => document.activeElement?.className ?? '');

test('截断后筛选：旧待核对任务经「待核对」筛选直达', async () => {
  await gotoTasks();
  // 全量默认视图受上限截断，旧任务不在已加载列表里
  assert.equal(await row('t-review-proof').count(), 0, '默认列表不含截断外的旧任务');
  await page.click('#state-filter button[data-class="review"]');
  await page.waitForSelector('.task-row[data-id="t-review-proof"]', { timeout: 5000 });
  assert.ok(await row('t-review-proof').isVisible());
  assert.match(await page.textContent('#task-count'), /共 5 个/);
});

test('截断后搜索：旧任务编号直接可搜，筛选组合保持', async () => {
  await gotoTasks();
  await page.fill('#task-search', 't-trim-bad');
  await page.waitForSelector('.task-row[data-id="t-trim-bad"]', { timeout: 5000 });
  assert.equal(await row('t-trim-bad').count(), 1);
  assert.equal(await page.locator('.task-row').count(), 1);
  // 搜索与状态筛选可叠加
  await page.click('#state-filter button[data-class="download"]');
  await page.waitForSelector('.state-block', { timeout: 5000 });             // download 类无该编号 → 空态
  await page.fill('#task-search', '');
  await page.waitForSelector('.task-row[data-id="t-download"]', { timeout: 5000 });
  assert.ok(await row('t-download').isVisible());
});

test('详情正常关闭：状态复位且焦点回到任务行', async () => {
  await gotoTasks();
  await page.click('.task-row >> nth=0');
  await page.waitForSelector('.detail__close', { timeout: 5000 });
  assert.equal(await detailState(), 'open');
  await page.click('.detail__close');
  await page.waitForTimeout(400);                                            // 等关闭动画与兜底 timer 都走完
  assert.equal(await detailState(), 'closed');
  assert.match(await focusedClass(), /task-row/);                            // 焦点回到打开者
});

test('关闭动画中快速重开：旧回调不误关新详情、不抢焦点', async () => {
  await gotoTasks();
  await page.click('.task-row >> nth=0');
  await page.waitForSelector('.detail__close', { timeout: 5000 });
  await page.click('.detail__close');
  await page.waitForTimeout(60);                                             // 关闭动画进行中
  await page.click('.task-row >> nth=0');                                    // 立即重开同一任务
  await page.waitForTimeout(400);                                            // 旧回调若未撤销会在此期间触发
  assert.equal(await detailState(), 'open', '重开的详情不应被旧关闭回调关掉');
  assert.match(await focusedClass(), /detail__close/, '焦点应在详情关闭按钮上');
});

test('首次加载：计数显示真实匹配总数而非已加载条数', async () => {
  await gotoTasks(true);
  assert.match(await page.textContent('#task-count'), /显示 2000 \/ 2022 个/);
});

test('加载更多：不知旧编号也能翻到列表尾部并读完', async () => {
  await gotoTasks(true);                                                        // 首页一次拉满 2000
  assert.equal(await page.locator('.task-more').count(), 1, '截断后应有加载更多');
  assert.match(await page.textContent('#task-count'), /显示 2000 \/ 2022 个/);
  await page.click('.task-more');                                           // → 2022，尾部旧任务出现
  await page.waitForSelector('.task-row[data-id="t-review-proof"]', { timeout: 8000 });
  assert.match(await page.textContent('#task-count'), /共 2022 个任务/);
  assert.equal(await page.locator('.task-more').count(), 0, '读完后没有加载更多');
  assert.equal(await page.locator('.task-row').count(), 2022);
});

test('单类超上限：筛选后同样计数准确、可翻页到尾部', async () => {
  await gotoTasks();
  await page.click('#state-filter button[data-class="resubmit"]');
  await page.waitForSelector('.task-row[data-id="t-blocked"]', { timeout: 8000 });
  assert.match(await page.textContent('#task-count'), /显示 2000 \/ 2011 个/);
  await page.click('.task-more');
  await page.waitForSelector('.task-row[data-id="filler-0000"]', { timeout: 8000 });
  assert.match(await page.textContent('#task-count'), /共 2011 个任务/);
});

test('切换筛选/刷新重置分页，连点不串页', async () => {
  await gotoTasks(true);
  await page.click('.task-more');
  await page.waitForFunction(() => document.querySelectorAll('.task-row').length === 2022, null, { timeout: 8000 });
  // 切筛选重置分页
  await page.click('#state-filter button[data-class="review"]');
  await page.waitForSelector('.task-row[data-id="t-review-proof"]', { timeout: 8000 });
  assert.equal(await page.locator('.task-row').count(), 5, '切筛选后从头显示新结果');
  assert.match(await page.textContent('#task-count'), /共 5 个/);
  // 快速连点两个筛选：只有最后一次请求落地
  await page.click('#state-filter button[data-class="done"]');
  await page.click('#state-filter button[data-class="review"]');
  await page.waitForFunction(() => document.querySelectorAll('.task-row').length === 5, null, { timeout: 8000 });
  assert.match(await page.textContent('#task-count'), /共 5 个/);
  // 刷新重置分页但保留筛选：用可翻页的 resubmit 验证
  await page.click('#state-filter button[data-class="resubmit"]');
  await page.waitForSelector('.task-row[data-id="t-blocked"]', { timeout: 8000 });
  await page.click('.task-more');
  await page.waitForFunction(() => document.querySelectorAll('.task-row').length === 2011, null, { timeout: 8000 });
  assert.match(await page.textContent('#task-count'), /共 2011 个任务/);
  await page.click('#refresh');
  await page.waitForFunction(() => document.querySelectorAll('.task-row').length === 2000, null, { timeout: 8000 });
  assert.match(await page.textContent('#task-count'), /显示 2000 \/ 2011 个/);
  assert.equal(await page.locator('.task-more').count(), 1, '刷新后回到首页，仍有加载更多');
});

test('首次加载在途时点筛选：筛选不被忽略', async () => {
  await page.route('**/api/tasks*', async route => {
    await new Promise(resolve => setTimeout(resolve, 400));
    await route.continue();
  });
  try {
    await page.goto(`${origin}/tasks.html`);
    await page.click('#state-filter button[data-class="review"]');   // 初始请求仍在途
    await page.waitForSelector('.task-row[data-id="t-review-proof"]', { timeout: 8000 });
    assert.match(await page.textContent('#task-count'), /共 5 个/);
  } finally {
    await page.unroute('**/api/tasks*');
  }
});

test('reduced motion：关闭立即生效，快速重开稳定', async () => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  try {
    await gotoTasks();
    await page.click('.task-row >> nth=0');
    await page.waitForSelector('.detail__close', { timeout: 5000 });
    await page.click('.detail__close');
    await page.waitForTimeout(30);
    assert.equal(await detailState(), 'closed', '减动效下应立即关闭');
    await page.click('.task-row >> nth=1');
    await page.waitForTimeout(30);
    assert.equal(await detailState(), 'open');
  } finally {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  }
});

test('320px 任务默认两行，异常直接可达，槽位和服务信息可展开',async()=>{
  await page.setViewportSize({width:320,height:640});
  try{
    await gotoTasks();
    assert.ok(await page.locator('#stage').evaluate(e=>e.getBoundingClientRect().height)>=548);
    const offline=page.getByRole('button',{name:'历史快照 · MCP 服务未运行'});
    assert.ok(await offline.isVisible());
    const offlineHit=await offline.boundingBox();assert.ok(offlineHit.width>=44&&offlineHit.height>=44);
    async function assertRecoveryTargets(){
      const critical=await page.locator('#recovery-strip button').evaluateAll(chips=>{
        const parent=chips[0].parentElement.getBoundingClientRect();
        return chips.map(chip=>{const r=chip.getBoundingClientRect();return {label:chip.getAttribute('aria-label'),fullyVisible:r.left>=parent.left-.5&&r.right<=parent.right+.5,width:r.width,height:r.height};});
      });
      assert.equal(critical.length,3);assert.ok(critical.every(c=>c.fullyVisible&&c.width>=44&&c.height>=44),JSON.stringify(critical));
    }
    await assertRecoveryTargets();
    await page.setViewportSize({width:393,height:852});
    await assertRecoveryTargets();
    assert.equal(await page.locator('#stage').evaluate(e=>e.getBoundingClientRect().top),92);
    await page.setViewportSize({width:320,height:640});
    await page.getByRole('button',{name:'任务筛选'}).click();
    assert.ok(await page.locator('#task-filter-dialog[open]').isVisible());
    assert.equal(await page.locator('#task-search').evaluate(e=>e===document.activeElement),true);
    await page.locator('#task-search').fill('t-review-proof');
    await page.locator('#state-filter [data-class=review]').click();
    await page.getByRole('button',{name:'完成筛选'}).click();
    await row('t-review-proof').waitFor();
    assert.equal(await page.locator('#task-filter-toggle').getAttribute('data-filter-count'),'2');
    await page.getByRole('button',{name:'任务筛选'}).click();
    assert.equal(await page.locator('#task-search').inputValue(),'t-review-proof');
    assert.equal(await page.locator('#state-filter [data-class=review]').getAttribute('aria-pressed'),'true');
    await page.getByRole('button',{name:'清除筛选'}).click();
    await page.getByRole('button',{name:'完成筛选'}).click();
    assert.equal(await page.locator('#task-filter-toggle').evaluate(e=>e===document.activeElement),true);
    await offline.click();
    for(const sel of ['#slots-toggle','.task-diagnostics summary','#refresh']){
      const box=await page.locator(sel).boundingBox();assert.ok(box.width>=44&&box.height>=44,sel);
    }
    const diagnostics=page.locator('.task-diagnostics');
    await diagnostics.locator('summary').click();assert.equal(await diagnostics.getAttribute('open'),'');
    await diagnostics.locator('summary').click();
    await page.locator('#slots-toggle').click();await page.locator('#slots-panel').waitFor();
    await page.locator('#slots-toggle').click();await page.locator('#slots-panel').waitFor({state:'hidden'});
    await page.getByRole('button',{name:'关闭更多任务操作'}).click();
    await page.locator('#recovery-strip .chip--review').click();await row('t-review-proof').waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  } finally{await page.setViewportSize({width:900,height:800});}
});
