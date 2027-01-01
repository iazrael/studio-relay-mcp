import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {classify,eventImpact,jobs,verifyGate} from './impact.mjs';

const enabled=x=>Object.keys(x).filter(k=>x[k]).sort();
const full=enabled(classify(['unknown']));
test('business suites follow ownership and real shared dependencies',()=>{
  for(const [paths,expected] of [
    [['docs/设计/方案.md','README.md'], []],
    [['packages/workbench/web/style.css'],['integration','workbench']],
    [['packages/workbench/server/workbench.mjs'],['integration','workbench']],
    [['packages/workbench/tools/production.mjs'],['integration','workbench']],
    [['packages/workbench/tools/videokit.py'],['integration','workbench']],
    [['packages/workbench/test/release_test.py'],['workbench']],
    [['packages/workbench/test/acceptance/workbench-phase6.mjs'],['workbench']],
    [['packages/mcp/test/fixture.mjs'],['integration','mcp','mcp_browser']],
    [['packages/mcp/test/start.mjs'],['integration','mcp','mcp_browser']],
    [['packages/mcp/test/double.mjs'],['integration','mcp','mcp_browser']],
    [['packages/mcp/test/queue.test.mjs'],['mcp','mcp_browser']],
    [['packages/mcp/src/studio.mjs'],['integration','mcp','mcp_browser']],
    [['packages/mcp/src/queue.mjs'],['integration','mcp','mcp_browser']],
    [['packages/mcp/src/schemas.mjs'],full],
    [['packages/mcp/src/server.mjs'],full],
    [['packages/mcp/src/http.mjs'],full],
    [['packages/mcp/src/transfer.mjs'],full],
    [['packages/mcp/src/task-view.mjs'],full],
    [['packages/workbench/package.json'],full],
    [['package-lock.json'],full],
    [['test/integration/workbench-mcp.test.mjs'],['integration']],
    [['tools/test-suites.mjs'],full],
    [['test/fixture.mjs'],full],
    [['new-root/runner.js'],full],
    [['.github/workflows/local-sdk-test.yml'],full],
    [['docs/tooling.mjs'],full],
  ]) assert.deepEqual(enabled(classify(paths)),expected,paths.join(','));
});

test('real PR merge-base vs push range, cross-package rename, delete, unseen base',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'studio-impact-'));
  t.after(()=>rmSync(cwd,{force:true,recursive:true}));
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const put=(path,content)=>{mkdirSync(dirname(join(cwd,path)),{recursive:true});writeFileSync(join(cwd,path),content);};
  const commit=m=>{git('add','-A');git('commit','-qm',m);return git('rev-parse','HEAD');};
  git('init','-q','-b','main');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  const from='packages/mcp/tools/original.mjs',to='packages/workbench/web/spaced\nname.mjs';
  put(from,'export const a = 1');const base=commit('initial');git('switch','-qc','head');
  mkdirSync(dirname(join(cwd,to)),{recursive:true});renameSync(join(cwd,from),join(cwd,to));const head=commit('moved');
  git('switch','-q','main');put('package-lock.json','{}');const diverged=commit('base moves on');
  const pr=(base,head)=>enabled(eventImpact('pull_request',{pull_request:{base:{sha:base},head:{sha:head}}},cwd).impact);
  assert.deepEqual(pr(diverged,head),['integration','mcp','mcp_browser','workbench'],'rename checks both ends; base-only lockfile not part of PR');
  assert.deepEqual(enabled(eventImpact('push',{before:diverged,after:head},cwd).impact),full,'push uses direct diff');
  git('switch','-q','head');rmSync(join(cwd,to));const after=commit('deleted');
  assert.deepEqual(enabled(eventImpact('push',{before:head,after},cwd).impact),['integration','workbench']);
  assert.deepEqual(pr('1'.repeat(40),head),full);
  assert.deepEqual(enabled(eventImpact('push',{before:'0'.repeat(40),after:base},cwd).impact),full);
  assert.deepEqual(enabled(eventImpact('workflow_dispatch',{},cwd).impact),full);
});
test('gate permits intentional skips only; missing, failed and cancelled jobs block',()=>{
  const scope=classify(['packages/workbench/web/style.css']);
  const outputs=Object.fromEntries(Object.entries(scope).map(([k,v])=>[k,String(v)]));
  const results=Object.fromEntries(Object.entries(jobs).map(([k,v])=>[k,{result:scope[v]?'success':'skipped'}]));
  const good={...results,plan:{result:'success',outputs}};
  verifyGate(good);
  for(const result of ['skipped','failure','cancelled',undefined]) assert.throws(()=>verifyGate({...good,'workbench-browser':{result}}));
  assert.throws(()=>verifyGate({...good,plan:{result:'failure',outputs}}));
  assert.throws(()=>verifyGate({...good,plan:{result:'success',outputs:{}}}));
  assert.throws(()=>verifyGate({...good,integration:undefined}));
});
