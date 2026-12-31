import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {JobQueue} from '../src/queue.mjs';
import {config,launchFixture} from './fixture.mjs';
for(const layout of ['single','br','blocks']) for(const changed of [false,true]) test('rendered bold prompt '+layout+' '+(changed?'rejects changed content':'keeps exact identity'),async t=>{
 const home=await mkdtemp(join(tmpdir(),'prompt-markdown-'));
 const browser=await launchFixture(home);
 await browser.addInitScript(({changed,layout})=>{
  new MutationObserver(()=>{
   for(const el of document.querySelectorAll('.user:not([data-checked])')) {
    el.dataset.checked='1';
    const text=el.textContent;const parts=text.split('**');el.replaceChildren();
    parts.forEach((part,i)=>{const n=document.createElement(i%2?'strong':'span');n.textContent=(changed&&i===1)?'different cow':part;el.append(n);});
    if(layout==='br') {el.lastChild.textContent='on hill';el.insertBefore(document.createElement('br'),el.lastChild);}
    if(layout==='blocks') {const end=el.lastChild;end.textContent='on hill';const p=document.createElement('p');while(el.firstChild!==end)p.append(el.firstChild);const q=document.createElement('p');q.append(end);el.append(p,q);}
   }
  }).observe(document,{childList:true,subtree:true});
 },{changed,layout});
 const q=new JobQueue(home,{...config,draw:{...config.draw,timeoutMs:4000}},async()=>browser);
 t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
 q.submit('draw',{request_id:'bold',prompt:layout==='single'?'show **black cows** on hill':layout==='br'?'show **black cows**\non hill':'show **black cows**\n\non hill',session:'bold'});
 await q.worker;
 assert.equal(q.status('bold').status,changed?'uncertain':'complete',q.status('bold').error);
 assert.equal((await readFile(join(home,'clicks.jsonl'),'utf8')).trim().split('\n').length,1);
});
