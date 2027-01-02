// Architecture guard only: parse module declarations without linking/evaluating
// their code. Neither service, CLI nor its test fixtures may use sibling code.
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {dirname,extname,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SourceTextModule} from 'node:vm';

function* sourceFiles(dir){
  for(const entry of readdirSync(dir,{withFileTypes:true})){
    const path=resolve(dir,entry.name);
    if(entry.isDirectory()){
      if(entry.name.startsWith('.')||['node_modules','dist','coverage','__pycache__'].includes(entry.name))continue;
      yield* sourceFiles(path);
    } else if(entry.isFile() && ['.js','.mjs','.cjs','.ts','.tsx','.py'].includes(extname(entry.name)))yield path;
    else if(entry.isSymbolicLink())throw Error(path+': source symlink cannot hide another package');
  }
}
const inside=(parent,file)=>{const p=relative(parent,file);return p!=='..'&&!p.startsWith('..'+sep)&&!p.startsWith(sep);};
function imports(source,file,isTest){
  if(extname(file)==='.py')return [];
  // TS/TSX cannot be parsed by SourceTextModule before workspace install.
  // Scan declarative module specifiers conservatively; actual Vite/TS build
  // and the independent layer checks below also enforce resolvability.
  let requests;
  if (['.ts','.tsx'].includes(extname(file))) {
    requests=[...source.matchAll(/(?:\bfrom\s*|\bimport\s*)(['\"])([^'\"\r\n]+)\1/g)].map(m=>m[2]);
  } else {
    const parsed=new SourceTextModule(source,{identifier:file});
    requests=parsed.moduleRequests?.map(r=>r.specifier)??[...parsed.dependencySpecifiers];
  }
  for(const m of source.matchAll(/(?<![\w$.])(?:import(?:\s*\.\s*meta\s*\.\s*resolve)?|require)\s*\(\s*/g)){
    const arg=/^(['"])([^'"\\\r\n]+)\1\s*[,)]/.exec(source.slice(m.index+m[0].length));
    if(!arg){
      // Tests also emit helper scripts/worker source as template strings.
      // Their literal paths are inspected below; production computed imports
      // remain prohibited because their target cannot be statically checked.
      if(!isTest)throw Error(file+': computed/non-literal module import');
      continue;
    }
    requests.push(arg[2]);
  }
  return requests;
}
function manifestDependencies(pkg){
  return Object.keys({...pkg.dependencies,...pkg.devDependencies,...pkg.optionalDependencies,...pkg.peerDependencies,
    ...Object.fromEntries((pkg.bundleDependencies??pkg.bundledDependencies??[]).map(x=>[x,true]))});
}
export function auditBoundaries(root){
  const owners=['mcp','workbench'];
  const roots=Object.fromEntries(owners.map(o=>[o,resolve(root,'packages',o)]));
  const manifest=Object.fromEntries(owners.map(o=>[o,JSON.parse(readFileSync(resolve(roots[o],'package.json'),'utf8'))]));
  let modules=0;
  for(const owner of owners){
    const other=owner==='mcp'?'workbench':'mcp',dir=roots[owner],sibling=roots[other],name=manifest[other].name;
    if(manifestDependencies(manifest[owner]).some(dep=>dep===name||dep.startsWith(name+'/')||(owner==='mcp'&&dep.startsWith(name+'-'))))
      throw Error(owner+' declares a dependency on '+other);
    const dependencyValues=Object.values({...manifest[owner].dependencies,...manifest[owner].devDependencies,...manifest[owner].optionalDependencies,...manifest[owner].peerDependencies});
    if(dependencyValues.some(value=>typeof value==='string' && /^(?:file:|link:|workspace:)/.test(value)))
      throw Error(owner+': local package dependency may bypass service boundary');
    if(owner==='workbench')for(const layer of ['frontend','backend']){
      const nested=resolve(dir,layer,'package.json');
      if(!existsSync(nested))continue;
      if(manifestDependencies(JSON.parse(readFileSync(nested,'utf8'))).some(dep=>dep===name||dep.startsWith(name+'/')))throw Error(layer+' declares a dependency on '+other);
    }
    for(const file of sourceFiles(dir)){
      modules++;
      const source=readFileSync(file,'utf8'),isTest=inside(resolve(dir,'test'),file);
      // Import declarations and literal dynamic imports (including require
      // calls). Browser tests may import an HTTP-root-relative static module.
      for(const spec of imports(source,file,isTest)){
        if(owner==='workbench'&&inside(resolve(dir,'frontend'),file)){
          const resolved=spec.startsWith('.')?resolve(dirname(file),spec):null;
          if(spec.startsWith('@studio-relay/workbench-backend')||(resolved&&inside(resolve(dir,'backend'),resolved)))throw Error(file+': frontend imports backend code '+spec);
        }
        if(owner==='workbench'&&inside(resolve(dir,'backend'),file)){
          const resolved=spec.startsWith('.')?resolve(dirname(file),spec):null;
          if(spec.startsWith('@studio-relay/workbench-frontend')||(resolved&&inside(resolve(dir,'frontend'),resolved)))throw Error(file+': backend imports frontend code '+spec);
        }
        if(spec===name||spec.startsWith(name+'/')||(owner==='mcp'&&spec.startsWith(name+'-')))throw Error(file+': imports sibling package '+spec);
        if(spec.startsWith('.')){
          const target=resolve(dirname(file),spec);
          if(!inside(dir,target))throw Error(file+': relative import leaves package '+spec);
        }else if(spec.startsWith('file:')||spec.startsWith('#')||(spec.startsWith('/')&&!isTest))
          throw Error(file+': absolute/alias import bypasses package boundary '+spec);
      }
      // Catch direct paths to sibling code even when passed to new URL,
      // spawn, execFile, readFile or a Python module rather than imported.
      const direct=new RegExp('(?:^|[/\\\\])(?:packages[/\\\\])?'+other+'[/\\\\]');
      for(const match of source.matchAll(/(['"`])([^'"`\r\n]+)\1/g)){
        const value=match[2];
        if(value===name||value.startsWith(name+'/')||(!/^[a-z]+:\/\//i.test(value)&&direct.test(value)))
          throw Error(file+': references sibling package path '+value);
        if(value.startsWith('.')&&inside(sibling,resolve(dirname(file),value)))
          throw Error(file+': references sibling relative path '+value);
      }
    }
  }
  return {modules};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {modules}=auditBoundaries(resolve(dirname(fileURLToPath(import.meta.url)),'../..'));
  console.log('Independent package boundaries verified: '+modules+' source and test files.');
}
