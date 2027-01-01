// 真实本地工作台和隔离工程目录；不启动生成引擎。可选截图：WORKBENCH_SHOTS=/tmp/...。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createWorkbench as realWorkbench } from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});
import { seedTaskDb } from './workbench-tasks.test.mjs';

const sample = '第01期-烟雨江南';
const empty = '第02期-空工程';
const root = fileURLToPath(new URL('..', import.meta.url));
const screenshots = process.env.WORKBENCH_SHOTS;

test('项目上下文、成片、筛选后的预览与手机空工程引导', async (t) => {
  const projects = await mkdtemp(join(tmpdir(), 'studio-project-shell-'));
  t.after(() => rm(projects, { recursive: true, force: true }));
  const production = join(projects, sample, '制作');
  await mkdir(join(production, 'assets'), { recursive: true });
  await mkdir(join(production, 'renders/v1'), { recursive: true });
  await mkdir(join(projects, empty));
  await copyFile(join(root, '../../examples/demo/jiangnan-portrait.jpg'), join(production, 'assets/江南人物.jpg'));
  await copyFile(join(root, '../../examples/demo/jiangnan-narration.wav'), join(production, 'assets/开场旁白.wav'));
  // Optional media for manual screenshot review; no network or model is used by this fixture.
  if (process.env.WORKBENCH_SAMPLE_VIDEO) await copyFile(process.env.WORKBENCH_SAMPLE_VIDEO, join(production,'assets/近景镜头.mp4'));
  // A discovered but undecodable output is still listed; it must not acquire a made-up duration.
  await writeFile(join(production, 'renders/v1/样片.mp4'), 'not a video');
  const { dbPath } = await seedTaskDb(join(projects,'isolated-db'));
  const app = createWorkbench({ projectsRoot: projects, dbPath,
    staticDir: join(root,'web'), port: 0, host: '127.0.0.1' });
  await app.start();
  t.after(() => app.close());
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch(process.env.WORKBENCH_CHROME ? { channel: 'chrome' } : {});
  t.after(() => browser.close());
  if (screenshots) await mkdir(screenshots, { recursive: true });
  const shot = async (page, name) => {
    if (!screenshots) return;
    // Wait for actual decoding and browser fades; a loaded element alone can still be transparent.
    await page.locator('#stage img, #preview .media-stage > img').evaluateAll(async images => {
      await Promise.all(images.map(img => img.decode().catch(() => {})));
    });
    await page.waitForTimeout(350);
    await page.screenshot({path: join(screenshots, name + '.png'), animations: 'disabled'});
  };
  const p = await browser.newPage({ viewport: {width: 1366, height: 900} });
  await p.goto(origin);
  await p.locator('.project-item', {hasText: sample}).click();
  await p.locator('.card', {hasText: '江南人物.jpg'}).click();
  await p.locator('.preview__title').waitFor();
  assert.equal(new URL(p.url()).searchParams.get('project'), sample);
  await shot(p, '01-project');
  await p.getByRole('button', {name: '音频', exact: true}).click();
  assert.equal(await p.locator('.preview__title').count(), 0, '被筛掉的旧素材不能继续在监看区播放');
  await p.locator('.card', {hasText:'开场旁白.wav'}).click();
  await p.locator('.card__duration').waitFor();
  await shot(p,'05-audio');
  if (process.env.WORKBENCH_SAMPLE_VIDEO) {
    await p.getByRole('button', {name:'视频',exact:true}).click();
    await p.locator('.card',{hasText:'近景镜头.mp4'}).click();
    await p.locator('#preview video').evaluate(async video => {
      video.muted = true;
      await video.play();
      await new Promise(resolve => video.requestVideoFrameCallback(resolve));
      video.pause();
    });
    await shot(p,'06-video');
  }
  await p.locator('[data-view="outputs"]').click();
  assert.equal(await p.locator('#stage .card').count(), 1);
  assert.match(await p.locator('#stage .card').innerText(), /样片.mp4/);
  assert.equal(await p.locator('.card__duration').count(), 0);
  await p.reload();
  // Reload initially paints 12 loading skeleton cards, not the project assets.
  const outputs = p.locator('#stage .grid:not([data-skeleton="true"]) .card');
  await outputs.filter({hasText:'样片.mp4'}).waitFor();
  assert.equal(await outputs.count(), 1, '刷新后仅显示成片，不回退到全部素材');
  assert.equal(new URL(p.url()).searchParams.get('view'), 'outputs');
  assert.equal(await p.locator('#asset-tabs [aria-pressed=true]').textContent(), '成片');
  await p.locator('#project-tasks').click();
  assert.equal(new URL(p.url()).searchParams.get('project'), sample);
  await p.locator('#task-origin', {hasText:sample}).waitFor();
  assert.equal(await p.locator('#task-origin').textContent(), '来自 ' + sample);
  const task = p.locator('.task-row').first();
  await task.click();
  const tech = p.locator('.job-diagnostics');
  await tech.waitFor();
  assert.equal(await tech.getAttribute('open'), null);
  await tech.locator('summary').click();
  assert.notEqual(await tech.getAttribute('open'), null);
  await tech.locator('summary').click();
  await shot(p, '04-tasks');
  await p.locator('#return-to-project').click();
  await p.locator('#project-stage', {hasText:'已有输出'}).waitFor();
  assert.equal(await p.locator('#project-edit').evaluate(a => new URL(a.href).hash), '#timeline');
  await p.setViewportSize({width:390,height:844});
  await p.reload();
  await p.locator('#storyboard-link').waitFor();
  await shot(p, '02-mobile-project');
  await p.locator('#back-to-projects').click();
  await p.locator('.project-item', {hasText:empty}).click();
  await p.getByRole('button',{name:'重新读取'}).click();
  await p.getByText('暂无素材',{exact:true}).waitFor();
  assert.equal(await p.locator('#project-stage').textContent(), '准备素材');
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await shot(p, '03-mobile-empty');
});
