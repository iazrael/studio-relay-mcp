import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {auditBoundaries} from './boundaries.mjs';

test('workspaces use imported public contracts without reverse or deep dependencies',t=>{
  const root=mkdtempSync(join(tmpdir(),'studio-boundaries-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const put=(path,data)=>{const file=join(root,'packages',path);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,data);};
  const manifest={name:'@studio-relay/mcp',exports:{'./contracts':'./contracts.mjs','./workbench-port':'./workbench-port.mjs'}};
  put('mcp/package.json',JSON.stringify(manifest));put('workbench/package.json','{"name":"@studio-relay/workbench"}');
  put('mcp/contracts.mjs',"export * from './src/audio.mjs';");put('mcp/src/audio.mjs','export const API=1;');
  put('mcp/workbench-port.mjs','export const port={};');
  const file='workbench/server/routes.mjs';put(file,"export * from '@studio-relay/mcp/contracts';");
  assert.equal(auditBoundaries(root).modules,4);
  for(const [code,pattern] of [
    ["export * from '@studio-relay/mcp/src/server.mjs';",/public data/],
    ["const load=()=>import('../../mcp/src/queue.mjs')",/crosses package/],
    ["const load=()=>import('@studio-relay/mcp/server')",/public data/],
    ["const load=name=>import(name)",/non-literal/],
    ["const path=import.meta.resolve('@studio-relay/mcp/src/config')",/public data/],
  ]) { put(file,code);assert.throws(()=>auditBoundaries(root),pattern,code); }
  put(file,'');put('mcp/new-dir/lazy.mjs',"export * from '@studio-relay/workbench';");
  assert.throws(()=>auditBoundaries(root),/cannot import workbench/);
  put('mcp/new-dir/lazy.mjs','');
  put('mcp/package.json',JSON.stringify({...manifest,dependencies:{'@studio-relay/workbench':'*'}}));
  assert.throws(()=>auditBoundaries(root),/reverse dependency/);
  put('mcp/package.json',JSON.stringify(manifest));put('mcp/src/audio.mjs',"import './new-format.mjs';");
  assert.throws(()=>auditBoundaries(root),/missing from CI impact/);
});
