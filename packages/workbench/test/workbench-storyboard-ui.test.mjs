// 分镜编辑原型页（fixtures/legacy-web/storyboard.html）的浏览器验证（第四批 4B1，返工第 2 轮）。
// 用 127.0.0.1 随机端口的白名单静态服务只提供本页、入口模块、共用样式与分镜模块；
// 页面数据全部为内存模拟样例，不读写真实 projects/.studio，不发起任何生成或外部请求。
// 覆盖：正常路径、锁与撤回屏障、未知时长、输入保护（确认放弃/取消/失败）、
// 表单绑定版本与模拟冲突、可撤回步数、缩略图预览、参考素材反查、窄屏与刷新边界。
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
  '/playback-diagnostics.mjs': 'test/fixtures/legacy-web/playback-diagnostics.mjs',
  '/browser.mjs': 'test/fixtures/legacy-web/browser.mjs',
  '/workspace-entry.mjs': 'test/fixtures/legacy-web/workspace-entry.mjs',
  '/storyboard.html': 'test/fixtures/legacy-web/storyboard.html',
  '/storyboard.css': 'test/fixtures/legacy-web/storyboard.css',
  '/style.css': 'test/fixtures/legacy-web/style.css',
  '/storyboard.js': 'test/fixtures/legacy-web/storyboard.js',
  '/storyboard-generation.js': 'test/fixtures/legacy-web/storyboard-generation.js',
  '/storyboard-generation.css': 'test/fixtures/legacy-web/storyboard-generation.css',
  '/storyboard-planning.mjs': 'test/fixtures/legacy-web/storyboard-planning.mjs',
  '/storyboard-first-frame.mjs': 'test/fixtures/legacy-web/storyboard-first-frame.mjs',
  '/storyboard-readiness.mjs': 'test/fixtures/legacy-web/storyboard-readiness.mjs',
  '/storyboard-readiness.css': 'test/fixtures/legacy-web/storyboard-readiness.css',
  '/storyboard-review.mjs': 'test/fixtures/legacy-web/storyboard-review.mjs',
  '/storyboard-review.css': 'test/fixtures/legacy-web/storyboard-review.css',
  '/tools/workbench-storyboard.mjs': 'shared/workbench-storyboard.mjs',
  '/web/timeline-model.mjs': 'shared/timeline-model.mjs',
  '/tools/timeline-model.mjs': 'shared/timeline-model.mjs',
  '/tools/workbench-storyboard-edit.mjs': 'shared/workbench-storyboard-edit.mjs',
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
  // The shared page entry initializes asynchronously; do not exercise invisible startup controls.
  await page.waitForSelector('html[data-workspace-ready=true]',{state:'attached'});
  return { page, failures, dialogs, url };
}

// 页面内放弃确认 <dialog>：确认放弃返回 true，继续编辑返回 false。
async function settleDiscard(page, confirm) {
  await page.waitForSelector('#discard[open]');
  await page.click(confirm ? '#discard-confirm' : '#discard-cancel');
}

test('正常路径：载入样例、缩略图预览、编辑保存、参考素材反查与排序都落在内存会话里', async t => {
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
  // 每镜有自绘缩略图，画面互相区分；无来源镜头显示缺失态
  for (const id of ['shot-01', 'shot-02', 'shot-03', 'shot-06']) {
    assert.equal(await page.locator(`.sb-shot[data-id="${id}"] .sb-thumb svg[data-art="${id}"]`).count(), 1, `${id} 缩略图`);
  }
  const art1 = await page.locator('.sb-shot[data-id="shot-01"] .sb-thumb svg').innerHTML();
  const art2 = await page.locator('.sb-shot[data-id="shot-02"] .sb-thumb svg').innerHTML();
  assert.notEqual(art1, art2, '不同镜头的样例画面应不同');
  assert.equal(await page.locator('.sb-shot[data-id="shot-04"] .sb-thumb--missing').count(), 1, '来源不明 → 缺失缩略图');
  assert.equal(await page.locator('.sb-shot[data-id="shot-05"] .sb-thumb--missing').count(), 1, '缺文件 → 缺失缩略图');
  // 预览与元信息
  assert.equal(await page.locator('#media svg[data-art="shot-01"]').count(), 1, '预览显示该镜样例画面');
  const meta = await page.locator('#meta').innerText();
  assert.match(meta, /第 1 \/ 6 镜/);
  assert.match(meta, /assets\/shot-01\.mp4/);
  assert.match(meta, /开场字幕/);
  assert.equal(await page.locator('#undo').isDisabled(), true);
  assert.match(await page.locator('#dirty').innerText(), /与原稿一致/);
  // 表单绑定打开时版本
  assert.match(await page.locator('#form-base').innerText(), /表单基于版本 0/);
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
  assert.equal(await page.locator('#form-dirty').isHidden(), false, '表单脏状态可见');
  await page.click('#save');
  assert.match(await page.locator('#status').innerText(), /已保存分镜 shot-02 的修改/);
  const diff = await page.locator('#diff-list').innerText();
  assert.match(diff, /分镜 shot-02 旁白变更/);
  assert.match(diff, /分镜 shot-02 提示词变更/);
  assert.match(diff, /分镜 shot-02 时长 4\.5 → 6/);
  assert.equal(await page.locator('#form-dirty').isHidden(), true, '保存后脏徽标消失');
  assert.match(await page.locator('#diff-summary').innerText(), /共 3 处，均为本页内存修改。/);
  assert.ok(!/可逐步撤回|可全部撤回/.test(await page.locator('#diff-summary').innerText()), '差异摘要不声称可撤回');
  assert.match(await page.locator('#dirty').innerText(), /未保存 3 处 · 刷新丢失/);
  assert.equal(await page.locator('#undo').isDisabled(), false);
  assert.match(await page.locator('#revision').innerText(), /版本 3 · 可撤回 3 步/);
  // 保存后表单与最新值一致，重复保存不产生新版本
  await page.click('#save');
  assert.match(await page.locator('#status').innerText(), /没有需要保存的修改/);
  assert.match(await page.locator('#revision').innerText(), /版本 3 · 可撤回 3 步/);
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
  const removeRef=page.locator('.sb-ref__remove').first();await removeRef.scrollIntoViewIfNeeded();
  assert.ok(await removeRef.evaluate(button=>{
    const r=button.getBoundingClientRect();
    return r.width>=44&&r.height>=44&&[-18,18].every(offset=>button.contains(document.elementFromPoint(r.x+r.width/2+offset,r.y+r.height/2))&&button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2+offset)));
  }),'reference delete has a non-overlapping 44px hit area');
  await removeRef.click();
  await page.click('#save');
  assert.match(await page.locator('#diff-list').innerText(),
    /分镜 shot-03 参考素材 \["shot-03-first\.png"\] → \["mat-9","mat-10"\]/);
  assert.deepEqual(failures, []);

  // f-ref 里没点添加的文本不串到下一镜
  await page.fill('#f-ref', 'ghost.png');
  await page.click('.sb-shot[data-id="shot-06"]');
  assert.equal(await page.locator('#f-ref').inputValue(), '', '切镜后待添加输入被清空');
  assert.equal(await page.locator('.sb-ref').count(), 1);

  // 参考素材反查：同一素材关联一或多镜，可跳转
  await page.locator('.sb-ref__find', { hasText: 'pasture-dawn.png' }).click();
  const links = await page.locator('#ref-links-list').innerText();
  assert.match(links, /shot-02/);
  assert.match(links, /shot-06/, '同一素材关联多个镜头');
  await page.locator('#ref-links-list button', { hasText: 'shot-02' }).click();
  assert.equal(await page.locator('.sb-shot[data-id="shot-02"]').getAttribute('aria-current'), 'true', '反查跳转选中');
  assert.match(await page.locator('#meta').innerText(), /第 2 \/ 6 镜/);
  assert.equal(await page.locator('#f-prompt').inputValue(), '保留奶牛造型，顺光缓慢推近');
  // 单镜素材：反查只显示当前镜头（此镜参考素材此段已被保存为 mat-9/mat-10）
  await page.click('.sb-shot[data-id="shot-03"]');
  await page.locator('.sb-ref__find').first().click();
  assert.match(await page.locator('#ref-links').innerText(), /shot-03/);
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

test('输入保护：覆盖输入前确认放弃、取消保留输入与选中、失败不清空、刷新有提醒', async t => {
  const { page, failures, dialogs } = await open(t);
  await page.waitForSelector('.sb-shot');

  // 切镜弹确认：取消后选中、版本、输入全部保留
  await page.click('.sb-shot[data-id="shot-02"]');
  await page.fill('#f-narration', '草稿输入');
  await page.fill('#f-ref', 'ghost.png');
  assert.equal(await page.locator('#form-dirty').isHidden(), false);
  await page.click('.sb-shot[data-id="shot-03"]');
  await settleDiscard(page, false);
  assert.equal(await page.locator('.sb-shot[data-id="shot-02"]').getAttribute('aria-current'), 'true', '取消后选中不变');
  assert.equal(await page.locator('#f-narration').inputValue(), '草稿输入', '取消后输入保留');
  assert.equal(await page.locator('#f-ref').inputValue(), 'ghost.png', '取消后待添加输入保留');
  assert.match(await page.locator('#revision').innerText(), /版本 0/, '取消后版本不变');
  assert.equal(await page.locator('#form-dirty').isHidden(), false);

  // 确认放弃后切换成功，表单被新镜头同步
  await page.click('.sb-shot[data-id="shot-03"]');
  await settleDiscard(page, true);
  assert.equal(await page.locator('.sb-shot[data-id="shot-03"]').getAttribute('aria-current'), 'true');
  assert.equal(await page.locator('#f-narration').inputValue(), '', '放弃后表单同步新镜头');
  assert.equal(await page.locator('#f-ref').inputValue(), '');
  assert.equal(await page.locator('#form-dirty').isHidden(), true);

  // 锁定 shot-02 作为移动屏障（表单干净，无需确认）；锁定即撤回屏障，撤回禁用
  await page.click('.sb-shot[data-id="shot-02"]');
  await page.click('#toggle-lock');
  assert.match(await page.locator('#status').innerText(), /分镜 shot-02 已锁定/);
  assert.equal(await page.locator('#undo').isDisabled(), true, '锁定是撤回屏障，撤回禁用');

  // 命令失败（跨锁定移动被拒）不清输入、不推进版本
  await page.click('.sb-shot[data-id="shot-01"]');
  await page.fill('#f-narration', '将被保留的输入');
  await page.click('#move-down'); // 跨锁定 shot-02 → 拒绝
  await settleDiscard(page, true);
  assert.match(await page.locator('#status').innerText(), /跨位挤动已锁定分镜 shot-02/);
  assert.equal(await page.locator('#f-narration').inputValue(), '将被保留的输入', '失败后输入保留');
  assert.match(await page.locator('.sb-shot').nth(1).innerText(), /shot-02/, '失败后顺序不变');
  assert.match(await page.locator('#revision').innerText(), /版本 1/, '失败后版本不变');
  assert.equal(await page.locator('#undo').isDisabled(), true, '历史只剩锁定，撤回禁用');

  // 显式解锁产生可撤回条目（切换会先确认放弃输入）
  await page.click('.sb-shot[data-id="shot-02"]');
  await settleDiscard(page, true);
  await page.click('#toggle-lock'); // 解锁，可撤回 1 步
  assert.match(await page.locator('#revision').innerText(), /版本 2 · 可撤回 1 步/);
  await page.click('.sb-shot[data-id="shot-01"]');
  await page.fill('#f-narration', '将被保留的输入');
  await page.click('#undo');
  await settleDiscard(page, false);
  assert.equal(await page.locator('#f-narration').inputValue(), '将被保留的输入', '撤回取消后输入保留');
  assert.equal(await page.locator('.sb-shot[data-id="shot-01"]').getAttribute('aria-current'), 'true');
  assert.equal(await page.locator('.sb-shot[data-id="shot-02"] .sb-badge--info').count(), 0, '取消后解锁保持');

  // 确认撤回后表单被历史状态重绘：撤回解锁 → 恢复锁定
  await page.click('#undo');
  await settleDiscard(page, true);
  assert.match(await page.locator('#status').innerText(), /已撤回：分镜 shot-02 解锁/);
  assert.equal(await page.locator('#f-narration').inputValue(), '', '确认撤回后表单被历史状态重绘');
  assert.match(await page.locator('.sb-shot[data-id="shot-02"]').innerText(), /已锁定/, '撤回解锁恢复锁定');

  // 仅输入未保存时刷新也有提醒（beforeunload 同时检查表单与会话差异）
  await page.click('.sb-shot[data-id="shot-04"]');
  await page.fill('#f-narration', '只在表单里的输入');
  const before = dialogs.length;
  await page.reload();
  assert.equal(dialogs.length, before + 1, '未保存表单输入时离开前应提醒');
  assert.equal(dialogs.at(-1), 'beforeunload');
  await page.waitForSelector('.sb-shot');
  await page.click('.sb-shot[data-id="shot-02"]');
  assert.equal(await page.locator('#f-narration').inputValue(), '', '刷新后输入丢失（仅内存）');
  assert.match(await page.locator('#dirty').innerText(), /与原稿一致/);
  assert.deepEqual(failures, []);
});

test('可撤回步数按最近锁定屏障计算，无法撤回时禁用并给出中文原因', async t => {
  const { page, failures } = await open(t);
  await page.waitForSelector('.sb-shot');
  await page.click('.sb-shot[data-id="shot-06"]');

  // 锁定即屏障：历史 1 步也一步都撤不了
  await page.click('#toggle-lock');
  assert.match(await page.locator('#revision').innerText(), /版本 1 · 可撤回 0 步/);
  assert.match(await page.locator('#revision').innerText(), /被分镜 shot-06 的锁定挡住/);
  assert.match(await page.locator('#revision').innerText(), /显式解锁/);
  assert.equal(await page.locator('#undo').isDisabled(), true, '屏障挡住时撤回禁用');
  assert.match(await page.locator('#undo').getAttribute('title') ?? '', /shot-06/);

  // 显式解锁后，屏障之前的历史仍然挡着，只能撤屏障之后的条目
  await page.click('#toggle-lock'); // 解锁 shot-06
  assert.match(await page.locator('#revision').innerText(), /版本 2 · 可撤回 1 步/);
  assert.equal(await page.locator('#undo').isDisabled(), false);

  // 屏障之后的新操作可正常撤回：排序撤回后回到原位（解锁后锁定差异已消失，仅剩顺序）
  await page.click('#move-up');
  assert.match(await page.locator('#revision').innerText(), /版本 3 · 可撤回 2 步/);
  assert.match(await page.locator('#diff-summary').innerText(), /共 1 处，均为本页内存修改。/);
  assert.ok(!/可逐步撤回|可全部撤回/.test(await page.locator('#diff-summary').innerText()), '摘要不声称可撤回');
  await page.click('#undo');
  assert.match(await page.locator('#status').innerText(), /已撤回：分镜 shot-06 从位置 5 移到 4/);
  assert.match(await page.locator('#revision').innerText(), /版本 4 · 可撤回 1 步/);
  assert.match(await page.locator('.sb-shot').nth(5).innerText(), /shot-06/, '排序撤回后回到原位');

  // 撤回解锁恢复锁定，再次回到屏障挡住的状态
  await page.click('#undo');
  assert.match(await page.locator('#status').innerText(), /已撤回：分镜 shot-06 解锁/);
  assert.match(await page.locator('#revision').innerText(), /版本 5 · 可撤回 0 步/);
  assert.match(await page.locator('#revision').innerText(), /被分镜 shot-06 的锁定挡住/);
  assert.equal(await page.locator('#undo').isDisabled(), true);
  assert.match(await page.locator('.sb-shot[data-id="shot-06"]').innerText(), /已锁定/, '撤回解锁恢复锁定');
  assert.match(await page.locator('#dirty').innerText(), /未保存 1 处 · 刷新丢失/, '锁定差异保留');
  assert.deepEqual(failures, []);
});

test('模拟冲突：表单绑定打开时版本，他处修改后保存被拒且输入保留，重读后同步', async t => {
  const { page, failures } = await open(t);
  await page.waitForSelector('.sb-shot');
  await page.click('.sb-shot[data-id="shot-03"]');
  assert.match(await page.locator('#form-base').innerText(), /表单基于版本 0/);
  await page.fill('#f-narration', '我的本地草稿');
  assert.equal(await page.locator('#form-dirty').isHidden(), false);

  // 模拟其他窗口修改此镜：版本推进，表单不重绘、输入保留
  await page.click('.sb-sim summary');
  await page.click('#simulate-conflict');
  assert.match(await page.locator('#status').innerText(), /已模拟他处修改/);
  assert.match(await page.locator('#revision').innerText(), /版本 1/);
  assert.match(await page.locator('#form-base').innerText(), /表单基于版本 0 · 当前版本 1/);
  assert.equal(await page.locator('#f-narration').inputValue(), '我的本地草稿', '模拟冲突不清输入');
  assert.equal(await page.locator('#form-dirty').isHidden(), false);
  assert.match(await page.locator('.sb-shot[data-id="shot-03"]').innerText(), /已修改/, '列表显示他处修改徽标');

  // 保存被拒：保留输入并提示重读
  await page.click('#save');
  assert.match(await page.locator('#form-error').innerText(), /又有新修改/);
  assert.match(await page.locator('#form-error').innerText(), /重读/);
  assert.equal(await page.locator('#f-narration').inputValue(), '我的本地草稿', '保存失败不清输入');
  assert.match(await page.locator('#revision').innerText(), /版本 1/, '保存失败不推进版本');

  // 重读：放弃输入并同步最新版本
  await page.click('#reread');
  assert.equal(await page.locator('#f-narration').inputValue(), '', '重读后表单同步');
  assert.equal(await page.locator('#f-prompt').inputValue(), '来自其他窗口的提示词修改（第 1 次）');
  assert.match(await page.locator('#form-base').innerText(), /表单基于版本 1/);
  assert.equal(await page.locator('#form-dirty').isHidden(), true);
  assert.equal(await page.locator('#reread').isHidden(), true);

  // 锁定镜上模拟冲突被拒，给中文原因
  await page.click('#toggle-lock');
  await page.click('#simulate-conflict');
  assert.match(await page.locator('#status').innerText(), /模拟未生效/);
  assert.match(await page.locator('#status').innerText(), /已锁定/);
  assert.match(await page.locator('#status').innerText(), /显式解锁/);
  assert.match(await page.locator('#revision').innerText(), /版本 2 · 可撤回 0 步/, '被拒不推进版本，锁定为屏障');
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

  // 再次锁定；撤回被屏障挡住：按钮禁用并给中文原因（模块层拒绝由单元测试覆盖）
  await page.click('#toggle-lock');
  assert.match(await page.locator('#revision').innerText(), /版本 3 · 可撤回 0 步/);
  assert.match(await page.locator('#revision').innerText(), /被分镜 shot-02 的锁定挡住/);
  assert.equal(await page.locator('#undo').isDisabled(), true, '撤回被锁定屏障禁用');
  assert.match(await page.locator('#undo').getAttribute('title') ?? '', /shot-02.*显式解锁/);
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

  // 锁定留在历史里，撤回始终被屏障禁用；显式解锁是唯一出口
  assert.equal(await page.locator('#undo').isDisabled(), true, '锁定仍在历史中，撤回禁用');
  await page.click('.sb-shot[data-id="shot-02"]');
  await page.click('#toggle-lock');
  assert.equal(await page.locator('#f-narration').isDisabled(), false, '显式解锁后恢复编辑');
  assert.match(await page.locator('#toggle-lock').innerText(), /锁定/);
  assert.match(await page.locator('#dirty').innerText(), /与原稿一致/, '解锁后回到原稿形态');
  assert.equal(await page.locator('#undo').isDisabled(), false, '解锁本身可撤回');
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

test('窄屏逐层与内存边界：手机先列表后详情、返回保护输入、刷新还原原稿、离开前提醒', async t => {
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

  // 返回列表不丢输入；再进同一镜输入还在
  await page.fill('#f-narration', '手机上的草稿');
  await page.click('#back-to-list');
  assert.equal(await page.locator('.sb-list').isVisible(), true);
  assert.equal(await page.locator('.sb-detail').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.id), 'shot-03');
  await page.click('.sb-shot[data-id="shot-03"]');
  assert.equal(await page.locator('#f-narration').inputValue(), '手机上的草稿', '返回后再进输入保留');

  // 切到其他镜：确认放弃才丢输入，取消则留在列表层、选中与输入不变
  await page.click('#back-to-list');
  await page.click('.sb-shot[data-id="shot-02"]');
  await settleDiscard(page, false);
  assert.equal(await page.locator('.sb-shot[data-id="shot-03"]').getAttribute('aria-current'), 'true', '取消后仍选原镜');
  assert.equal(await page.locator('.sb-list').isVisible(), true, '取消后留在列表层');
  await page.click('.sb-shot[data-id="shot-03"]');
  assert.equal(await page.locator('#f-narration').inputValue(), '手机上的草稿', '取消后输入保留');
  await page.click('#back-to-list');
  await shotPath(page, 'mobile-list.png');
  await page.click('.sb-shot[data-id="shot-02"]');
  await settleDiscard(page, true);
  assert.equal(await page.locator('#f-narration').inputValue(), '', '确认放弃后表单同步新镜头');

  // 刷新丢失：保存出会话差异，刷新前提醒，刷新后回到原稿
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

test('缺少安全上下文 API 时生成 UUID，复制失败仍清理临时输入框', async t => {
  const {page} = await open(t);
  const result = await page.evaluate(async () => {
    Object.defineProperty(crypto,'randomUUID',{value:undefined});
    Object.defineProperty(navigator,'clipboard',{value:undefined});
    const {uid,copyText} = await import('/browser.mjs');
    const before = document.querySelectorAll('textarea').length;
    const copies = [];
    document.execCommand = cmd => {
      copies.push([cmd,document.activeElement.value]);
      return copies.length === 1;
    };
    await copyText('第一行\n第二行');
    const failure = await copyText('拒绝').then(() => null, err => err.message);
    return {id:uid(),copies,failure,extra:document.querySelectorAll('textarea').length-before};
  });
  assert.match(result.id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.deepEqual(result.copies,[['copy','第一行\n第二行'],['copy','拒绝']]);
  assert.equal(result.failure,'浏览器拒绝复制');
  assert.equal(result.extra,0);
});
