// A PR always gets a check, even when no business suite is relevant. Unknown
// input, missing git history or an unrecognised event must expand, never shrink, CI.
import {execFileSync} from 'node:child_process';
import {appendFileSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const jobs = Object.freeze({
  'mcp-unit':'mcp', 'flow-browser':'flow', integration:'integration',
  'workbench-unit':'workbench', 'workbench-browser':'workbench', 'workbench-media':'workbench',
  'workbench-phase4':'workbench', 'workbench-phase5':'workbench', 'workbench-phase6':'workbench',
  'video-release':'native',
});
const scopes = [...new Set(Object.values(jobs))];
const all = () => Object.fromEntries(scopes.map(key=>[key,true]));
// Public contracts currently re-export MCP types/plan helpers with transitive
// dependencies on these files. Their behavior is also consumed by workbench.
const commonSource = /^packages\/mcp\/(?:(?:contracts|workbench-port)\.mjs|src\/(?:schemas|model-catalog|queue-actions|config|options|flow|flow-native|artifact|audio|errors|store)\.mjs)$/;
const prose = path => /^(?:README(?:\.[A-Za-z-]+)?\.md|DESIGN\.md|LICENSE)$/.test(path) || /^docs\/.+\.md$/.test(path) || /^packages\/(?:mcp|workbench)\/README\.md$/.test(path);

export function classify(paths) {
  const impact=Object.fromEntries(scopes.map(key=>[key,false]));
  for(const path of paths) {
    if(prose(path)) continue;
    if(commonSource.test(path)) return all();
    if(/^packages\/[^/]+\/(?:package\.json|(?:package-lock|npm-shrinkwrap)\.json)$/.test(path)) return all();
    if(/^packages\/mcp\/tools\/.+\.py$/.test(path) || /^tools\/(?:videokit|overlay_cards|sfx_synth|release)\.py$/.test(path)) {
      // These tools serve both production CLI and timeline export, not the provider browser.
      impact.native=impact.mcp=impact.workbench=impact.integration=true;
    } else if(/^packages\/mcp\/test\/.+_test\.py$/.test(path) || path==='test/integration/video.test.mjs') {
      impact.native=true;
    } else if(/^packages\/mcp\/test\/(?:double|fixture|start|suite-profile)\.mjs$/.test(path)) {
      // These fixtures are shared by integration and workbench suites.
      return all();
    } else if(path.startsWith('packages/mcp/')) {
      impact.mcp=impact.integration=true;
      // CLI-only tooling never loads Google browser tests; src and test
      // changes may affect the local fixture provider contract.
      if(!path.startsWith('packages/mcp/tools/')) impact.flow=true;
      // Native video accepts media through flow-batch and its flow-job helper.
      if(/^packages\/mcp\/tools\/flow-(?:batch|job)\.mjs$/.test(path)) impact.native=true;
      // Workbench shot review imports production.syncVideoIds. production
      // imports flow-batch, which in turn imports flow-job.
      if(/^packages\/mcp\/tools\/(?:production|flow-batch|flow-job)\.mjs$/.test(path)) impact.workbench=true;
      // The owner is injected through the public runtime port. Its actual
      // semantics aren't discoverable in static imports of that port.
      if(/^packages\/mcp\/src\/(?:queue|studio|tab-slots|cdp-download|png-alpha)\.mjs$/.test(path))
        impact.workbench=true;
    } else if(path.startsWith('packages/workbench/web/')) {
      impact.workbench=true;
    } else if(path.startsWith('packages/workbench/')) {
      impact.workbench=impact.integration=true;
    } else if(path.startsWith('tools/acceptance/')) {
      impact.workbench=true;
    } else if(path.startsWith('test/integration/')) {
      impact.integration=true;
    } else {
      // Root entry shims, shared fixtures, examples, lockfile, workflow
      // definitions, legacy directories (including renames), unknown files.
      return all();
    }
  }
  return impact;
}
const oid=value=>typeof value==='string' && /^[0-9a-f]{40}$/.test(value) && !/^0+$/.test(value);

export function eventImpact(event, payload, cwd=process.cwd()) {
  let range;
  if(event==='pull_request' && oid(payload.pull_request?.base?.sha) && oid(payload.pull_request?.head?.sha))
    range=payload.pull_request.base.sha+'...'+payload.pull_request.head.sha;
  else if(event==='push' && oid(payload.before) && oid(payload.after))
    range=payload.before+'..'+payload.after;
  if(!range) return {impact:all(),reason:'full check (manual, new branch or missing comparison)'};
  try {
    // -z handles whitespace/newlines; --no-renames yields BOTH original and
    // destination paths across package moves. No GitHub paths / 300-file truncation.
    const out=execFileSync('git',['diff','--no-renames','--name-only','-z',range,'--'],
      {cwd,encoding:'utf8',maxBuffer:32*1024*1024,stdio:['ignore','pipe','pipe']});
    const paths=out.split('\0').filter(Boolean);
    return {impact:classify(paths),reason:paths.length+' changed path(s) in '+range};
  } catch {
    return {impact:all(),reason:'full check (unable to read complete git diff)'};
  }
}

export function verifyGate(needs) {
  if(needs.plan?.result!=='success') throw Error('Impact planner did not complete successfully');
  const outputs=needs.plan.outputs ?? {};
  for(const [name,scope] of Object.entries(jobs)) {
    if(!['true','false'].includes(outputs[scope])) throw Error('Missing impact decision: '+scope);
    const expected=outputs[scope]==='true'?'success':'skipped';
    if(needs[name]?.result!==expected)
      throw Error(name+': expected '+expected+', got '+(needs[name]?.result??'missing'));
  }
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(process.argv[2]==='gate') {
    verifyGate(JSON.parse(process.env.CI_NEEDS));
    console.log('All selected suites passed.');
  } else {
    const event=JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8'));
    const {impact,reason}=eventImpact(process.env.GITHUB_EVENT_NAME,event);
    console.log(reason,impact);
    appendFileSync(process.env.GITHUB_OUTPUT,Object.entries(impact).map(([k,v])=>k+'='+v+'\n').join(''));
  }
}
