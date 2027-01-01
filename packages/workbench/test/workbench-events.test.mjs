import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {mockMcp} from './mcp-fixture.mjs';
import { createWorkbench as realWorkbench } from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});

test('事件连接、数据库变化与断线重连', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-events-'));
  const state={revision:'first'},owner=state;let online=true;
  const app=createWorkbench({port:0,mcp:mockMcp(()=>online?owner:null)});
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
    state.revision='second';
    text = '';
    while (!text.includes('data: invalidate')) text += decode.decode((await reader.read()).value);
    online=false;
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
    controller.abort(); app.server.closeAllConnections(); await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
