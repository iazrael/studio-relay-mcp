// options.mjs picker 的单元级验证：commit 控件缺席（面板已关闭）时尽力而为，不阻塞选项生效。
// 行为来源：2026-12-12 真机校准 TTS 音色面板（选中后面板保持打开、commit 定位面板关闭键）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchDouble } from './double.mjs';
import { applyOptions, verifyOptions } from '../src/options.mjs';

test('picker 选项生效，commit 缺席不阻塞；相同值跳过选择',async()=>{
  const root=await mkdtemp(join(tmpdir(),'studio-options-unit-'));
  const ctx=await launchDouble(root);
  const page=await ctx.newPage();
  await page.goto('https://aistudio.google.com/generate-speech');
  const bindings={voice:{type:'picker',control:'#voice',read:'.voice-current',menu:'.voice-menu',choice:'.voice-option',commit:'.voice-commit-btn'}};
  await applyOptions(page,bindings,{voice:'Lumi'});
  await verifyOptions(page,bindings,{voice:'Lumi'});
  // 当前值已等于请求值：跳过选择流程，缺席的 commit 不报错
  await applyOptions(page,bindings,{voice:'Lumi'});
  await verifyOptions(page,bindings,{voice:'Lumi'});
  await assert.rejects(verifyOptions(page,bindings,{voice:'Fola'}),/未确认本轮选项：voice/);
  await ctx.close();
});
