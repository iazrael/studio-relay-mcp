import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Store } from '../../packages/mcp/src/store.mjs';
import { JobQueue } from '../../packages/mcp/src/queue.mjs';

test('MCP 进程共享队列，独占锁且执行者初始化前只读', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-mcp-'));
  const store = new Store(dir);
  store.db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)').run('test1', 'tts', JSON.stringify({ request_id: 'test1', prompt: 'test' }), JSON.stringify({ modelId: 'fixture', thinkingLevel: null, timeoutMs: 1000, downloadTimeoutMs: 1000, temporaryChat: false, options: {} }), 'uncertain', JSON.stringify({ pending: { marker: 1 } }), null, '2026-01-01');
  store.close();
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const client = new Client({ name: 'workbench-test', version: '1.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('./start.mjs', import.meta.url))],
    env: { ...process.env, STUDIO_HOME: dir, STUDIO_WORKBENCH: '1', STUDIO_WORKBENCH_PORT: String(port), TEST_BROWSER: '0' }, stderr: 'inherit' });
  t.after(async () => { await client.close(); await rm(dir, { recursive: true, force: true }); });
  await client.connect(transport);
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 100 && !ready; attempt++) {
    try { await fetch(`${base}/api/tasks/test1`); ready = true; }
    catch (error) { if (error.cause?.code !== 'ECONNREFUSED') throw error; await new Promise(resolve => setTimeout(resolve, 20)); }
  }
  assert.ok(ready, '工作台未启动');
  const get = async () => (await (await fetch(`${base}/api/tasks/test1`)).json()).task;
  assert.deepEqual((await get()).actions, []);
  const status = await client.callTool({ name: 'job_status', arguments: { request_id: 'test1' } });
  assert.equal(status.structuredContent?.status, 'uncertain', JSON.stringify(status));
  assert.deepEqual((await get()).actions, ['studio_reconcile']);
  assert.throws(() => new JobQueue(dir, {}), /实例已在运行/);
});
