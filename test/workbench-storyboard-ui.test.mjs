// 分镜编辑原型页（web/storyboard.html）的浏览器验证（第四批 4B1）。
// 用 127.0.0.1 随机端口的白名单静态服务只提供本页三个文件、共用样式与两个分镜模块；
// 页面数据全部为内存模拟样例，不读写真实 projects/.studio，不发起任何生成或外部请求。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtempSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
};
// 白名单：只有分镜页自身与它引用的模块/共用样式，其余路径一律 404。
const FILES = {
  '/storyboard.html': 'web/storyboard.html',
  '/storyboard.css': 'web/storyboard.css',
  '/style.css': 'web/style.css',
  '/storyboard.js': 'web/storyboard.js',
  '/tools/workbench-storyboard.mjs': 'tools/workbench-storyboard.mjs',
  '/tools/workbench-storyboard-edit.mjs': 'tools/workbench-storyboard-edit.mjs',
};

function startWhitelistServer() {
  return new Promise(done => {
    const server = createServer((req, res) => {
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      const file = FILES[path];
      if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('不在白名单内');
      }
      readFile(join(root, file), (error, data) => {
        if (error) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('读取失败');
        }
        res.writeHead(200, {
          'Content-Type': MIME[file.slice(file.lastIndexOf('.'))],
          'Cache-Control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : data);
      });
    });
    server.listen(0, '127.0.0.1', () => done(server));
  });
}

const shotDir = mkdtempSync(join(tmpdir(), 'storyboard-ui-'));
const shotPath = async (page, name) => {
  const file = join(shotDir, name);
  await writeFile(file, await page.screenshot());
  return file;
};
console.log(`截图目录：${shotDir}`);

async function open(t, { width = 1280, height = 800 } = {}) {
  const server = await startWhitelistServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height } });
  const failures = [];
  const dialogs = [];
  page.on('pageerror', error => failures.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') failures.push(`console: ${message.text()}`); });
  page.on('dialog', dialog => { dialogs.push(dialog.type()); dialog.accept(); });
  t.after(() => { if (failures.length) console.error(failures.join('\n')); });
  const url = `http://127.0.0.1:${server.address().port}/storyboard.html`;
  await page.goto(url);
  return { page, failures, dialogs, url };
}

test('正常路径：载入样例、选中预览、编辑保存、参考素材与排序都落在内存会话里', async t => {
  const { page, failures, url } = await open(t);
  await page.waitForSelector('.sb-shot');
  // 白名单外路径一律 404
  assert.equal((await fetch(new URL('/tools/workbench.mjs', url).href)).status, 404);
  assert.equal((await fetch(new URL('/api/projects', url).href)).status, 404);

  assert.equal(await page.locator('.sb-shot').count(), 6);
  assert.equal(await page.locator('.sb-shot').first().getAttribute('aria-current'), 'true');
  assert.match(await page.locator('#shot-count').innerText(), /6 个镜头/);
  assert.match(await page.locator('#list-title').innerText(), /样例-第10期/);
  // 缺失与未知提示
  assert.match(await page.locator('.sb-shot[data-id="shot-04"]').innerText(), /来源不明/);
  const shot5 = await page.locator('.sb-shot[data-id="shot-05"]').innerText();
  assert.match(shot5, /未知时长/);
  assert.match(shot5, /缺文件/);
  assert.match(shot5, /无候选/);
  // 预览与元信息
  const meta = await page.locator('#meta').innerText();
  assert.match(meta, /第 1 \/ 6 镜/);
  assert.match(meta, /assets\/shot-01\.mp4/);
  assert.match(meta, /开场字幕/);
  assert.equal(await page.locator('#undo').isDisabled(), true);
  assert.match(await page.locator('#dirty').innerText(), /与原稿一致/);
  // 载入告警
  const log = await page.locator('#log-list').innerText();
  assert.match(log, /缺文件：shot-05（显式来源为空）/);
  assert.match(log, /无视频记录：shot-05/);
  assert.match(log, /未知时长（0）占位/);
  assert.deepEqual(failures, []);
  await shotPath(page, 'desktop-list.png');

  // 选中 shot-02，编辑旁白、提示词与目标时长
  await page.click('.sb-shot[data-id="shot-02"]');
  assert.equal(await page.locator('.sb-shot[data-id="shot-02"]').getAttribute('aria-current'), 'true');
  assert.match(await page.locator('#meta').innerText(), /第 2 \/ 6 镜/);
  await page.fill('#f-narration', '清晨牧场，雾气未散');
  await page.fill('#f-prompt', '保留奶牛造型，顺光缓慢推近');
  await page.fill('#f-duration', '6');
  await page.click('#save');
  assert.match(await page.locator('#status').innerText(), /已保存分镜 shot-02 的修改/);
  const diff = await page.locator('#diff-list').innerText();
  assert.match(diff, /分镜 shot-02 旁白变更/);
  assert.match(diff, /分镜 shot-02 提示词变更/);
  assert.match(diff, /分镜 shot-02 时长 4\.5 → 6/);
  assert.match(await page.locator('#dirty').innerText(), /未保存 3 处 · 刷新丢失/);
  assert.equal(await page.locator('#undo').isDisabled(), false);
  assert.match(await page.locator('#revision').innerText(), /版本 3/);
  // 保存后表单与最新值一致，重复保存不产生新版本
  await page.click('#save');
  assert.match(await page.locator('#status').innerText(), /没有需要保存的修改/);
  assert.match(await page.locator('#revision').innerText(), /版本 3/);
  assert.deepEqual(failures, []);

  // 参考素材：添加与移除进表单，保存后写入会话；差异始终对照原稿
  await page.click('.sb-shot[data-id="shot-03"]');
  assert.match(await page.locator('#meta').innerText(), /第 3 \/ 6 镜/);
  assert.equal(await page.locator('#f-prompt').inputValue(), '保留奶牛造型，低机位缓慢推近');
  assert.equal(await page.locator('.sb-ref').count(), 1);
  await page.fill('#f-ref', 'mat-9');
  await page.click('#ref-add');
  assert.equal(await page.locator('.sb-ref').count(), 2);
  await page.fill('#f-ref', 'mat-9');
  await page.click('#ref-add');
  assert.match(await page.locator('#form-error').innerText(), /已在列表中/);
  await page.fill('#f-ref', '');
  await page.click('#ref-add');
  assert.match(await page.locator('#form-error').innerText(), /请输入/);
  assert.equal(await page.locator('.sb-ref').count(), 2, '无效添加不改列表');
  await page.fill('#f-ref', 'mat-10');
  await page.click('#ref-add');
  assert.equal(await page.locator('.sb-ref').count(), 3);
  await page.click('#save');
  assert.match(await page.locator('#diff-list').innerText(),
    /分镜 shot-03 参考素材 \["shot-03-first\.png"\] → \["shot-03-first\.png","mat-9","mat-10"\]/);
  await page.locator('.sb-ref__remove').first().click();
  await page.click('#save');
  assert.match(await page.locator('#diff-list').innerText(),
    /分镜 shot-03 参考素材 \["shot-03-first\.png"\] → \["mat-9","mat-10"\]/);
  assert.deepEqual(failures, []);

  // 排序：shot-06 上移一位；边界禁用
  await page.click('.sb-shot[data-id="shot-06"]');
  await page.click('#move-up');
  assert.match(await page.locator('#status').innerText(), /已把分镜 shot-06 移到第 5 位/);
  assert.match(await page.locator('.sb-shot').nth(4).innerText(), /shot-06/);
  assert.match(await page.locator('#diff-list').innerText(), /顺序/);
  await page.click('.sb-shot[data-id="shot-01"]');
  assert.equal(await page.locator('#move-up').isDisabled(), true);
  assert.equal(await page.locator('#move-down').isDisabled(), false);
  await shotPath(page, 'desktop-detail.png');
  await page.locator('#detail-scroll').evaluate(node => node.scrollTo(0, node.scrollHeight));
  await shotPath(page, 'desktop-diff.png');
  assert.deepEqual(failures, []);
});

test('锁定与撤回：锁定禁改、撤回不得解除锁定、显式解锁后撤回可恢复锁定', async t => {
  const { page, failures } = await open(t);
  await page.waitForSelector('.sb-shot');
  await page.click('.sb-shot[data-id="shot-02"]');

  // 锁定后编辑区禁用
  await page.click('#toggle-lock');
  assert.match(await page.locator('#status').innerText(), /分镜 shot-02 已锁定/);
  assert.equal(await page.locator('#f-narration').isDisabled(), true);
  assert.equal(await page.locator('#save').isDisabled(), true);
  assert.equal(await page.locator('#lock-note').isHidden(), false);
  assert.match(await page.locator('.sb-shot[data-id="shot-02"]').innerText(), /已锁定/);
  assert.match(await page.locator('#toggle-lock').innerText(), /解锁/);
  // 解锁恢复编辑
  await page.click('#toggle-lock');
  assert.match(await page.locator('#status').innerText(), /已解锁/);
  assert.equal(await page.locator('#f-narration').isDisabled(), false);

  // 再次锁定；普通撤回不能解除锁定
  await page.click('#toggle-lock');
  await page.click('#undo');
  assert.match(await page.locator('#status').innerText(), /撤回不能解除锁定/);
  assert.match(await page.locator('#status').innerText(), /显式执行 unlock/);
  assert.match(await page.locator('.sb-shot[data-id="shot-02"]').innerText(), /已锁定/, '撤回被拒后仍锁定');
  assert.equal(await page.locator('#f-narration').isDisabled(), true);

  // 显式解锁，然后撤回这条解锁 → 恢复锁定
  await page.click('#toggle-lock');
  await page.click('#undo');
  assert.match(await page.locator('#status').innerText(), /已撤回：分镜 shot-02 解锁/);
  assert.match(await page.locator('.sb-shot[data-id="shot-02"]').innerText(), /已锁定/, '撤回解锁恢复锁定');
  assert.equal(await page.locator('#f-narration').isDisabled(), true);

  // 跨位挤动锁定镜头被拒：shot-02 锁定时 shot-01 不能下移
  await page.click('.sb-shot[data-id="shot-01"]');
  await page.click('#move-down');
  assert.match(await page.locator('#status').innerText(), /跨位挤动已锁定分镜 shot-02/);
  assert.match(await page.locator('.sb-shot').nth(1).innerText(), /shot-02/, '顺序不变');

  // 更早的锁定同样是撤回屏障；显式解锁是唯一出口，锁定本身留在历史里
  await page.click('#undo');
  assert.match(await page.locator('#status').innerText(), /撤回不能解除锁定/);
  await page.click('.sb-shot[data-id="shot-02"]');
  await page.click('#toggle-lock');
  assert.equal(await page.locator('#f-narration').isDisabled(), false, '显式解锁后恢复编辑');
  assert.match(await page.locator('#toggle-lock').innerText(), /锁定/);
  assert.match(await page.locator('#dirty').innerText(), /与原稿一致/, '解锁后回到原稿形态');
  assert.equal(await page.locator('#undo').isDisabled(), false, '锁定仍在历史中');
  assert.deepEqual(failures, []);
});

test('未知时长：占位载入有提示，补正后可撤回到未知', async t => {
  const { page, failures } = await open(t);
  await page.waitForSelector('.sb-shot');
  const card = page.locator('.sb-shot[data-id="shot-05"]');
  assert.match(await card.innerText(), /未知时长/);
  await page.click('.sb-shot[data-id="shot-05"]');
  assert.equal(await page.locator('#f-duration').inputValue(), '');
  assert.equal(await page.locator('#duration-hint').isHidden(), false);
  assert.match(await page.locator('#meta').innerText(), /未知（0 占位）/);

  // 空时长保存 = 不修改时长
  await page.fill('#f-narration', '待补拍的镜头');
  await page.click('#save');
  assert.match(await page.locator('#diff-list').innerText(), /分镜 shot-05 旁白变更/);
  assert.ok(!/时长 0 →/.test(await page.locator('#diff-list').innerText()), '空时长不产生时长修改');

  // 非正数拒绝且不改状态
  await page.fill('#f-duration', '0');
  await page.click('#save');
  assert.match(await page.locator('#form-error').innerText(), /正数/);
  await page.fill('#f-duration', '-2');
  await page.click('#save');
  assert.match(await page.locator('#form-error').innerText(), /正数/);
  assert.match(await page.locator('#meta').innerText(), /未知（0 占位）/);

  // 补正时长
  await page.fill('#f-duration', '4');
  await page.click('#save');
  assert.match(await page.locator('#meta').innerText(), /4 秒/);
  assert.match(await page.locator('#diff-list').innerText(), /分镜 shot-05 时长 0 → 4/);
  assert.match(await card.innerText(), /4 秒/);
  assert.ok(!/未知时长/.test(await card.innerText()), '补正后未知时长提示消失');
  assert.equal(await page.locator('#duration-hint').isHidden(), true);

  // 撤回恢复未知，旁白修改保留
  await page.click('#undo');
  assert.match(await page.locator('#status').innerText(), /已撤回：分镜 shot-05 的时长编辑/);
  assert.equal(await page.locator('#f-duration').inputValue(), '');
  assert.equal(await page.locator('#duration-hint').isHidden(), false);
  assert.match(await card.innerText(), /未知时长/);
  assert.match(await page.locator('#dirty').innerText(), /未保存 1 处/);
  assert.deepEqual(failures, []);
});

test('窄屏逐层与内存边界：手机先列表后详情、刷新还原原稿、离开前有未保存提醒', async t => {
  const { page, failures, dialogs } = await open(t, { width: 390, height: 844 });
  await page.waitForSelector('.sb-shot');
  // 列表层
  assert.equal(await page.locator('.sb-list').isVisible(), true);
  assert.equal(await page.locator('.sb-detail').isVisible(), false);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '列表层无横向溢出');
  // 进详情层，焦点到返回键
  await page.click('.sb-shot[data-id="shot-03"]');
  assert.equal(await page.locator('.sb-detail').isVisible(), true);
  assert.equal(await page.locator('.sb-list').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'back-to-list');
  assert.match(await page.locator('#meta').innerText(), /第 3 \/ 6 镜/);
  assert.equal(await page.locator('.sb-ref').count(), 1);
  await shotPath(page, 'mobile-detail.png');
  // 返回列表层，焦点回到选中卡片
  await page.click('#back-to-list');
  assert.equal(await page.locator('.sb-list').isVisible(), true);
  assert.equal(await page.locator('.sb-detail').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.id), 'shot-03');
  await shotPath(page, 'mobile-list.png');

  // 刷新丢失：先造成差异，刷新前应提醒，刷新后回到原稿
  await page.click('.sb-shot[data-id="shot-02"]');
  await page.fill('#f-narration', '只在内存里的旁白');
  await page.click('#save');
  assert.match(await page.locator('#dirty').innerText(), /未保存 1 处/);
  const dialogsBefore = dialogs.length;
  await page.reload();
  assert.equal(dialogs.length, dialogsBefore + 1, '有未保存修改时离开前应提醒');
  assert.equal(dialogs.at(-1), 'beforeunload');
  await page.waitForSelector('.sb-shot');
  await page.click('.sb-shot[data-id="shot-02"]');
  assert.equal(await page.locator('#f-narration').inputValue(), '', '刷新后还原为原稿（仅内存）');
  assert.match(await page.locator('#dirty').innerText(), /与原稿一致/);
  // 原稿状态下刷新不提醒
  const before = dialogs.length;
  await page.reload();
  await page.waitForSelector('.sb-shot');
  assert.equal(dialogs.length, before, '与原稿一致时刷新不提醒');

  // 各档宽度无横向溢出
  for (const width of [320, 390, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `${width}px 无横向溢出`);
  }
  assert.deepEqual(failures, []);
});
