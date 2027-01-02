import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {auditBoundaries} from './boundaries.mjs';

test('the packages communicate through a service, not sibling source or fixtures',t=>{
 const root=mkdtempSync(join(tmpdir(),'studio-boundaries-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const put=(path,data)=>{const file=join(root,'packages',path);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,data);};
 put('mcp/package.json','{"name":"@studio-relay/mcp"}');put('workbench/package.json','{"name":"@studio-relay/workbench"}');
 put('mcp/src/server.mjs',"import {createServer} from 'node:http';");
 const path='workbench/server/routes.mjs';
 put(path,"import {Client} from '@modelcontextprotocol/client';");
 assert.equal(auditBoundaries(root).modules,2);
 for(const [code,pattern] of [
   ["export * from '@studio-relay/mcp/contracts';",/imports sibling/],
   ["export * from '../../mcp/src/server.mjs';",/leaves package/],
   ["const load=()=>import('@studio-relay/mcp/server')",/imports sibling/],
   ["const load=name=>import(name)",/non-literal/],
   ["const path=import.meta.resolve('@studio-relay/mcp/videokit')",/imports sibling/],
   ["const url=new URL('../../mcp/tools/videokit.py',import.meta.url)",/sibling package path/],
   ["const child=spawn('node',['packages/mcp/src/server.mjs'])",/sibling package path/],
 ]){put(path,code);assert.throws(()=>auditBoundaries(root),pattern,code);}
 put(path,'');put('mcp/test/example.test.mjs',"export * from '../../workbench/test/helper.mjs';");
 assert.throws(()=>auditBoundaries(root),/leaves package/);
 put('mcp/test/example.test.mjs','');put('mcp/src/server.mjs',"import '@studio-relay/workbench';");
 assert.throws(()=>auditBoundaries(root),/imports sibling/);
 put('mcp/src/server.mjs','');
 put('mcp/package.json','{"name":"@studio-relay/mcp","devDependencies":{"@studio-relay/workbench":"*"}}');
 assert.throws(()=>auditBoundaries(root),/declares a dependency/);
 put('mcp/package.json','{"name":"@studio-relay/mcp","dependencies":{"arbitrary-name":"file:../workbench"}}');
 assert.throws(()=>auditBoundaries(root),/local package dependency/);
});

test('workbench frontend/backend are independent; only the pure shared boundary is imported',t=>{
 const root=mkdtempSync(join(tmpdir(),'studio-workbench-layers-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const put=(path,data)=>{const f=join(root,'packages',path);mkdirSync(dirname(f),{recursive:true});writeFileSync(f,data);};
 put('mcp/package.json','{"name":"@studio-relay/mcp"}');put('workbench/package.json','{"name":"@studio-relay/workbench"}');
 put('workbench/frontend/package.json','{"name":"@studio-relay/workbench-frontend"}');put('workbench/backend/package.json','{"name":"@studio-relay/workbench-backend"}');
 put('workbench/shared/model.mjs','export const value=1;');
 const path='workbench/frontend/src/App.tsx';
 put(path,"import {value} from '../../shared/model.mjs'; export const App=()=> <div>{value}</div>;");
 put('workbench/backend/index.mjs',"import {value} from '../shared/model.mjs';");assert.equal(auditBoundaries(root).modules,3);
 put(path,"import {privateState} from '../../backend/index.mjs';");assert.throws(()=>auditBoundaries(root),/frontend imports backend/);
 put(path,"import type {Job} from '@studio-relay/mcp/types';");assert.throws(()=>auditBoundaries(root),/imports sibling/);
 put(path,"export const App=()=> <div/>;");
 put('workbench/backend/index.mjs',"import '../frontend/src/App.tsx';");assert.throws(()=>auditBoundaries(root),/backend imports frontend/);
 put('workbench/backend/index.mjs','');put('workbench/frontend/package.json','{"dependencies":{"@studio-relay/mcp":"*"}}');assert.throws(()=>auditBoundaries(root),/declares a dependency on mcp/);
});
