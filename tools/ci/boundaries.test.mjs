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
