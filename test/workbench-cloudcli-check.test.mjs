import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkCloudCLI } from '../tools/workbench-cloudcli-check.mjs';

test('只查询本机能力，工具权限或模型不明均停用，不回显上游内容', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'relay-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'cloudcli.env');
  await writeFile(path, 'CLOUDCLI_API_KEY=test-only', {mode: 0o600});
  const calls = [];
  const result = await checkCloudCLI(path, async (url, opts) => {
    calls.push([url, opts.method, opts.redirect, opts.headers['x-api-key']]);
    if (url.endsWith('/models')) return Response.json({data:{models:{OPTIONS:[{value:'GLM-5.3-Flash',effort:{values:[{value:'max'}]}}]}}});
    return Response.json({permissionModes:{zcode:['bypassPermissions']}});
  });
  assert.deepEqual(calls, [['http://127.0.0.1:3030/api/agent/capabilities','GET','error','test-only'], ['http://127.0.0.1:3030/api/providers/zcode/models','GET','error','test-only']]);
  assert.equal(result, null);
  assert.match(await checkCloudCLI(path, async () => Response.json({permissionModes:{zcode:['bypassPermissions']}})), /未找到指定模型/);
  assert.match(await checkCloudCLI(path, async () => Response.json({permissionModes:{zcode:['plan']}})), /未验证/);
  assert.match(await checkCloudCLI(path, async () => new Response('test-only',{status:401})), /拒绝访问/);
  assert.doesNotMatch(await checkCloudCLI(path, async () => { throw Error('test-only'); }), /test-only/);
  let count = 0;
  const unexpected = () => { count++; };
  await symlink(path, path+'.link');
  await checkCloudCLI(path+'.link', unexpected);
  await chmod(path, 0o644);
  await checkCloudCLI(path, unexpected);
  await chmod(path, 0o600);
  await writeFile(path, 'CLOUDCLI_API_KEY=');
  assert.match(await checkCloudCLI(path, unexpected), /尚未填写/);
  assert.equal(count, 0);
});

test('命令行在空 HOME 明确停用并返回非零状态', async t => {
  const home = await mkdtemp(join(tmpdir(), 'relay-check-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = fileURLToPath(new URL('../tools/workbench-cloudcli-check.mjs', import.meta.url));
  const cli = spawnSync(process.execPath, [file], {env: {HOME: home}, encoding:'utf8'});
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /GLM-5.3-Flash 仍停用。无法读取/);
});
