import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createDemo } from '../tools/workbench-ai-demo.mjs';

test('模拟建议：确认上下文后展示三条差异并选择偏好', async t => {
  const demo = createDemo();
  await demo.start();
  t.after(() => demo.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${demo.server.address().port}/ai.html`);
  await page.fill('#intent', '调整镜头');
  await page.click('#prepare');
  assert.match(await page.locator('#context').innerText(), /保留奶牛造型/);
  await page.check('#confirmed');
  await page.click('#send');
  await page.waitForSelector('.suggestion:nth-child(3)', { timeout: 10000 });
  assert.equal(await page.locator('.suggestion').count(), 3);
  assert.match(await page.locator('.suggestion').first().innerText(), /保留奶牛造型/);
  await page.locator('.suggestion button').first().click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('偏好'));
  assert.match(await page.locator('#status').innerText(), /偏好/);
});

test('模拟异常：拒绝、中止、过期、额度暂停和断线后手动核对', async t => {
  const demo = createDemo(); await demo.start(); t.after(() => demo.close());
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage();
  const url = `http://127.0.0.1:${demo.server.address().port}/ai.html`;
  async function send() {
    await page.goto(url); await page.fill('#intent', '调整镜头'); await page.click('#prepare');
    await page.check('#confirmed'); await page.click('#send');
    await page.waitForFunction(() => /模拟处理中|三条建议已就绪/.test(document.querySelector('#status').textContent));
  }
  await send();
  await page.click('#abort');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('已确认中止'));
  await send();
  await page.waitForSelector('.suggestion:nth-child(3)');
  await page.click('#reject');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('已拒绝'));
  assert.equal(await page.locator('.suggestion').count(), 0);
  await send(); await page.waitForSelector('.suggestion:nth-child(3)');
  demo.shot.prompt = '模拟镜头已修改';
  await page.locator('.suggestion button').first().click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('过期'));
  assert.equal(await page.locator('.suggestion').count(), 0);
  demo.shot.prompt = '保留奶牛造型';
  await send();
  await page.locator('summary').click();
  await page.click('#simulate-quota');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('额度暂停'));
  assert.equal(demo.upstream.calls.submit.length, 4);
  await page.route('**/api/ai/suggestions/*', route => route.abort());
  await page.click('#refresh');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('连接中断'));
  await page.unroute('**/api/ai/suggestions/*');
  await page.click('#refresh');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('额度暂停'));
  assert.equal(demo.upstream.calls.submit.length, 4);
});

test('默认工作台不挂接 AI 路由，拒绝跨域模拟请求', async t => {
  const { createWorkbench } = await import('../tools/workbench.mjs');
  const normal = createWorkbench({ port: 0 }); await normal.start(); t.after(() => normal.close());
  const base = `http://127.0.0.1:${normal.server.address().port}`;
  assert.equal((await fetch(base + '/api/ai/capabilities')).status, 404);
  const demo = createDemo(); await demo.start(); t.after(() => demo.close());
  const origin = `http://127.0.0.1:${demo.server.address().port}`;
  assert.equal((await fetch(origin + '/api/ai/capabilities', {headers:{origin:'http://evil.example'}})).status, 403);
  const { get } = await import('node:http');
  const badHost = await new Promise((resolve, reject) => { get(origin + '/api/ai/capabilities', {headers:{host:'evil.example'}}, res => { res.resume(); resolve(res.statusCode); }).on('error', reject); });
  assert.equal(badHost, 403);
});
