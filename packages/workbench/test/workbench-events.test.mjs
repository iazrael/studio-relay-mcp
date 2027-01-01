import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createWorkbench } from '../server/workbench.mjs';

test('事件连接、数据库变化与断线重连', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-events-'));
  const dbPath = join(dir, 'db.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE changes (value INTEGER)');
  let owner;
  const app = createWorkbench({ dbPath, port: 0, executor: () => owner });
  await app.start();
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const controller = new AbortController();
  try {
    const response = await fetch(base + '/api/events', { signal: controller.signal });
    assert.match(response.headers.get('content-type'), /^text\/event-stream/);
    const reader = response.body.getReader();
    const decode = new TextDecoder();
    let text = '';
    while (!text.includes('data: invalidate')) text += decode.decode((await reader.read()).value);
    db.exec('INSERT INTO changes VALUES (1)');
    text = '';
    while (!text.includes('data: invalidate')) text += decode.decode((await reader.read()).value);
    owner = {};
    text = '';
    while (!text.includes('data: invalidate')) text += decode.decode((await reader.read()).value);
    controller.abort();
    const second = new AbortController();
    const reconnect = await fetch(base + '/api/events', { signal: second.signal });
    const chunk = await reconnect.body.getReader().read();
    assert.match(decode.decode(chunk.value), /connected/);
    second.abort();
    const denied = await fetch(base + '/api/events', { headers: { Origin: `http://localhost:${app.server.address().port}` } });
    assert.equal(denied.status, 403);
  } finally {
    controller.abort(); db.close(); app.server.closeAllConnections(); await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
