import {McpOffline} from './mcp-client.mjs';
import { join } from 'node:path';
import { mkdtempSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createWorkbench } from './workbench.mjs';
import { createWorkbenchAI } from './workbench-ai.mjs';
import { createMockCloudCLI } from './workbench-ai-mock.mjs';
import * as context from './workbench-ai-context.mjs';

export function createDemo({autoFinish=true}={}) {
  const shot = { projectId: 'demo', shotId: 'shot1', prompt: '保留奶牛造型', narration: '清晨的牧场', locked: false, referenceVersions: ['demo'], constraints: ['保留奶牛造型'] };
  const upstream = createMockCloudCLI({ provider: 'mock', model: 'demo', effort: 'high' });
  const submit = upstream.submit;
  upstream.submit = async input => {
    const ref = await submit(input);
    const run = upstream.runs.find(item => item.runId === ref.runId);
    if(autoFinish)setTimeout(() => { if (run.status.state === 'running') run.finish(); }, 500);
    return ref;
  };
  const abort = upstream.abort;
  upstream.abort = async ref => {
    const result = await abort(ref);
    const run = upstream.runs.find(item => item.runId === ref.runId);
    run.status = { state: 'cancelled', runId: ref.runId, stopConfirmed: true };
    return result;
  };
  const ai = createWorkbenchAI({ upstream, context, readShot: async (project, id) => project === shot.projectId && id === shot.shotId ? shot : null, identify: () => 'demo' });
  const aiDemo = (req, res) => {
    if (req.url === '/api/ai/demo-scenario' && req.method === 'POST') {
      if (req.headers.origin !== 'http://' + req.headers.host || req.headers['content-type'] !== 'application/json') { res.writeHead(403); return res.end(); }
      const chunks = []; let size = 0;
      req.on('data', chunk => { size += chunk.length; if (size <= 256) chunks.push(chunk); });
      req.on('end', () => {
        let value; try { value = JSON.parse(Buffer.concat(chunks).toString()); } catch { res.writeHead(400); return res.end(); }
        if (size > 256 || !value || Object.keys(value).length !== 1 || !['stale','quota'].includes(value.scenario)) { res.writeHead(400); return res.end(); }
        if (value.scenario === 'stale') shot.prompt = '模拟镜头已变化';
        else upstream.policy.quotaState = 'exhausted';
        res.writeHead(200, {'Content-Type':'application/json'}); res.end('{}');
      });
      return;
    }
    if (req.url === '/api/ai/demo-shot' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(context.snapshotOf(shot)));
    }
    return ai.handle(req, res);
  };
  const dir = mkdtempSync(join(tmpdir(), 'workbench-ai-demo-'));
  const workbench = createWorkbench({singleRootFixture:true, port: 0, aiDemo, projectsRoot: dir, mcp: {call:async()=>{throw new McpOffline();}} });
  return { ...workbench, shot, upstream, async close() { await workbench.close(); rmSync(dir, { recursive: true, force: true }); } };
}

export async function main() {
  const demo = createDemo();
  await demo.start();
  console.log(`模拟演示：http://127.0.0.1:${demo.server.address().port}/ai.html`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => demo.close().finally(() => process.exit()));
}

const entry=process.argv[1];
if (import.meta.main ?? (entry && existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href)) await main();
