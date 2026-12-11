import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec=promisify(execFile);
const entry=fileURLToPath(new URL('../src/setup.mjs',import.meta.url));

test('显式 Chrome 端点的首次设置引导手动登录并保留已有配置',async t=>{
  const root=await mkdtemp(join(tmpdir(),'studio-setup-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const config=join(root,'studio.json');
  const original='{"chromeEndpoint":"http://127.0.0.1:1"}\n';
  await writeFile(config,original);
  const env={...process.env,STUDIO_HOME:root,STUDIO_CONFIG:config,STUDIO_CHECK:'',STUDIO_INSPECT:''};
  const result=await exec(process.execPath,[entry],{env,timeout:5000});
  assert.match(result.stdout,/手动登录 Google AI Studio/);
  assert.equal(await readFile(config,'utf8'),original);
});

test('Inspector 在打开 Chrome 前拒绝非 AI Studio 地址',async t=>{
  const root=await mkdtemp(join(tmpdir(),'studio-setup-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const env={...process.env,STUDIO_HOME:root,STUDIO_CONFIG:join(root,'studio.json'),STUDIO_CHECK:'',STUDIO_INSPECT:'1'};
  await assert.rejects(exec(process.execPath,[entry,'https://example.com'],{env,timeout:5000}),/不是受信的 AI Studio 页面/);
  await assert.rejects(readFile(join(root,'server.lock')), {code:'ENOENT'});
});
