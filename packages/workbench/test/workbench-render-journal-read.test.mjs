import test from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdtemp,mkdir,writeFile,rename,rm,symlink,unlink,realpath} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createRenderJobs} from '../backend/workbench-render-jobs.mjs';

const projectId='第01期-原子日志';
const row=()=>{const data={id:randomUUID(),projectId,status:'completed',stage:'done'};return {id:data.id,status:data.status,pid:process.pid,owner:'fixture',data};};
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'wb-journal-reads-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,projectId,'制作','renders'),file=join(dir,'.jobs.json');
  await mkdir(dir,{recursive:true});
  const initial=row(),next=row(),write=(name,jobs)=>writeFile(name,JSON.stringify({schemaVersion:1,jobs}));
  await write(file,[initial]);const manager=createRenderJobs({root});t.after(()=>manager.close());
  return {file,root,manager,initial,next,write};
}
// Schedule a real filesystem change strictly between fstat and read on the
// opened inode; no timer race, synthetic fs errors or production hooks needed.
async function onJournalRead(file,action,read){
  const original=fs.open;
  let triggered=false;
  fs.open=async function(path,...args){
    const fd=await original(path,...args);
    if(path===file&&!triggered){
      const readFile=fd.readFile.bind(fd);
      fd.readFile=async function(...options){
        triggered=true;
        await delay(25); // make ctime/mtime changes observable even on coarse clocks
        await action(fd);
        return readFile(...options);
      };
    }
    return fd;
  };
  syncBuiltinESMExports();
  try{return await read();}finally{fs.open=original;syncBuiltinESMExports();assert.equal(triggered,true);}
}
test('轮询遇到原子日志替换应返回完整旧或新记录，不因旧 inode 的 ctime 变化失败',async t=>{
  const {file,manager,initial,next,write}=await fixture(t),temp=file+'.next';
  await write(temp,[initial,next]);
  const result=await onJournalRead(file,async fd=>{
    const before=await fd.stat();
    await rename(temp,file);
    const after=await fd.stat();
    assert.equal(after.nlink,0);
    // Linux/macOS unlink of the opened inode changes ctime, not bytes.
    assert.notEqual(after.ctimeMs,before.ctimeMs);
    assert.equal(after.mtimeMs,before.mtimeMs);
  },()=>manager.get(projectId,initial.id));
  assert.deepEqual(result,initial.data);
  assert.deepEqual(await manager.list(projectId),[next.data,initial.data]);
});
test('原地篡改、破损日志及软链接仍拒绝读，不伪装为空历史',async t=>{
  const {file,manager,initial,next,write}=await fixture(t);
  await assert.rejects(onJournalRead(file,()=>write(file,[initial,next]),()=>manager.get(projectId,initial.id)),e=>e.code==='LOCAL_RENDER_INVALID');
  await writeFile(file,'{malformed');
  await assert.rejects(manager.list(projectId));
  const external=file+'.valid-snapshot';await write(external,[initial]);await unlink(file);await symlink(external,file);
  await assert.rejects(manager.list(projectId),e=>e.code==='LOCAL_RENDER_INVALID');
});
