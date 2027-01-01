// Lightweight architecture guard, not a security sandbox. The VM only parses
// module declarations; it never links/evaluates user code or starts either service.
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,extname,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SourceTextModule} from 'node:vm';
import {classify} from './impact.mjs';

const publicForWorkbench=new Set(['@studio-relay/mcp/contracts','@studio-relay/mcp/videokit']);
function* sourceFiles(dir, base=dir) {
  for(const entry of readdirSync(dir,{withFileTypes:true})){
    const path=resolve(dir,entry.name);
    if(entry.isDirectory()){
      if(entry.name==='node_modules'||entry.name==='dist'||entry.name==='coverage'||(dir===base && entry.name==='test')) continue;
      yield* sourceFiles(path,base);
    } else if(entry.isFile() && ['.js','.mjs','.cjs'].includes(extname(entry.name))) yield path;
  }
}
const inside=(parent,file)=>{const p=relative(parent,file);return !p.startsWith('..'+sep)&&p!=='..'&&!p.startsWith(sep);};
function imports(source,file) {
  const parsed=new SourceTextModule(source,{identifier:file});
  const requests=parsed.moduleRequests?.map(r=>r.specifier) ?? [...parsed.dependencySpecifiers];
  // All lazy imports and resource resolutions here use plain string literals.
  // Fail on computed ones so they cannot hide a new cross-workspace dependency.
  for(const m of source.matchAll(/(?<![\w$.])(?:import(?:\s*\.\s*meta\s*\.\s*resolve)?|require)\s*\(\s*/g)){
    const arg=/^(['"])([^'"\\\r\n]+)\1\s*[,)]/.exec(source.slice(m.index+m[0].length));
    if(!arg)throw Error(file+': computed/non-literal module import: use a literal or extend the architecture guard');
    requests.push(arg[2]);
  }
  return requests;
}
function manifestDependencies(pkg) {
  return Object.keys({...pkg.dependencies,...pkg.optionalDependencies,...pkg.peerDependencies});
}
export function auditBoundaries(root) {
  const owners=['mcp','workbench'];
  const roots=Object.fromEntries(owners.map(owner=>[owner,resolve(root,'packages',owner)]));
  const manifest=Object.fromEntries(owners.map(owner=>[owner,JSON.parse(readFileSync(resolve(roots[owner],'package.json'),'utf8'))]));
  const mcp=manifest.mcp;
  if(manifestDependencies(mcp).includes(manifest.workbench.name)) throw Error('MCP declares a reverse dependency on workbench');
  const deps=new Map();
  for(const owner of owners) {
    const dir=roots[owner];
    for(const file of sourceFiles(dir)) {
      const local=[];
      for(const spec of imports(readFileSync(file,'utf8'),file)){
        if(spec.startsWith('.')){
          const target=resolve(dirname(file),spec);
          if(!inside(dir,target)) throw Error(file+': relative import crosses package boundary: '+spec);
          local.push(target);continue;
        }
        if(spec.startsWith('file:')||spec.startsWith('/')||spec.startsWith('#'))
          throw Error(file+': absolute/alias import bypasses package boundary: '+spec);
        if(owner==='mcp' && (spec===manifest.workbench.name||spec.startsWith(manifest.workbench.name+'/')))
          throw Error(file+': MCP cannot import workbench: '+spec);
        if(owner==='workbench' && (spec===mcp.name||spec.startsWith(mcp.name+'/'))){
          if(!publicForWorkbench.has(spec)||!Object.hasOwn(mcp.exports,'.'+spec.slice(mcp.name.length)))
            throw Error(file+': workbench must use a public data/media contract: '+spec);
        }
      }
      deps.set(file,local);
    }
  }
  // Shared entrypoints and their internal helpers affect both sides. Catch
  // future transitive helper additions instead of silently under-testing them.
  const visited=new Set();
  const visit=p=>{
    if(visited.has(p)) return;
    visited.add(p);
    const key=relative(root,p).split(sep).join('/');
    const scope=classify([key]);
    if(!scope.mcp || !scope.workbench || !scope.integration)throw Error(key+': shared dependency is missing from CI impact rules');
    for(const d of deps.get(p)??[])visit(d);
  };
  for(const pub of ['./contracts','./workbench-port']) {
    if(typeof mcp.exports?.[pub]!=='string')throw Error('Missing MCP public entrypoint '+pub);
    visit(resolve(roots.mcp,mcp.exports[pub]));
  }
  return {modules:deps.size,sharedModules:visited.size};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const {modules,sharedModules}=auditBoundaries(resolve(dirname(fileURLToPath(import.meta.url)),'../..'));
  console.log('Package boundaries verified: '+modules+' modules; '+sharedModules+' shared inputs checked against CI.');
}
