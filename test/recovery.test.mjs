import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { waitForRun } from '../src/studio.mjs';
import { recipe } from '../src/config.mjs';
import { JobQueue } from '../src/queue.mjs';
import { launchDouble } from './double.mjs';
import { config } from './fixture.mjs';

for(const kind of ['draw','tts','lyria']) test(kind+' 迟到的产物须重新核实，原号只补下载',async t=>{
  const home=await mkdtemp(join(tmpdir(),'claim-'));
  const q=new JobQueue(home,{...config,[kind]:{...config[kind],timeoutMs:1}},launchDouble);
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  q.submit(kind,{request_id:'late',prompt:'late',session:'episode'});
  await q.worker;
  assert.equal(q.status('late').status,'uncertain');
  await sleep(2050);
  const before=q.db.get('late');
  const {fingerprint}=await q.reconcileStudio('late');
  assert.match(fingerprint,/^[a-f0-9]{64}$/);
  assert.deepEqual(q.db.get('late'),before);
  await assert.rejects(q.reconcileStudio('late','0'.repeat(64)),/变化/);
  assert.deepEqual(q.db.get('late'),before);
  await q.reconcileStudio('late',fingerprint);
  await q.worker;
  assert.equal(q.status('late').status,'complete',q.status('late').error);
  assert.equal((await readFile(join(home,'clicks.jsonl'),'utf8')).trim().split('\n').length,1);
  await assert.rejects(q.reconcileStudio('late'),/未确认/);
});

for(const stuck of [false,true]) test('准备阶段关闭 Drive 提示，附件等待'+(stuck?'超过 90s 停止':'超过 7s 可提交'),async t=>{
  let now=0,dialog=true;
  t.mock.method(Date,'now',()=>now);
  const page={url:()=>config.draw.newUrl,locator(selector){
    return {filter(){return this;},first(){return this;},locator:page.locator,waitFor(){},
      click(){assert.match(selector,/Cancel and use Temporary chat/);dialog=false;},
      count(){
        if(selector.includes('Save your conversations')) return Number(dialog);
        if(selector.includes('Cancel and use') || selector==='#run') return 1;
        if(selector==='.attachment-loading') {
          assert.equal(dialog,false);
          now+=stuck?91000:8000;
          return Number(stuck || now===8000);
        }
        return 0;
      },
      isEnabled(){return true;}};
  }};
  const ready=waitForRun(page,{...config.draw,temporaryChat:true});
  if(stuck) await assert.rejects(ready,/长时间/);
  else assert.ok(await ready);
});

test('reconcileStudio 补下载时若音频变化退回 uncertain，保留 pending 且可二次核对；缺少 pending 但绑定 intact 也可安全恢复',async t=>{
  const home=await mkdtemp(join(tmpdir(),'claim-reconcile-'));
  const browser=await launchDouble(home);
  const q=new JobQueue(home,{...config,tts:{...config.tts,timeoutMs:1}},async()=>browser);
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  q.submit('tts',{request_id:'late-tts',prompt:'late',session:'ep04'});
  await q.worker;
  assert.equal(q.status('late-tts').status,'uncertain');
  await sleep(2050);

  // 第一次 reconcile 拿到旧指纹；在补下载前模拟网页音频更新（如流式拼接变化）
  const [page]=[...browser.pages()];
  let audioSrc='data:audio/wav;base64,OLD';
  const origLocator=page.locator.bind(page);
  page.locator=selector=>{
    const base=origLocator(selector);
    if(selector!==config.tts.results) return base;
    const origChild=base.locator.bind(base);
    const wrap=loc=>{
      const child=loc.locator.bind(loc);
      loc.locator=sel=>{
        const res=child(sel);
        if(sel==='audio') {
          const origEval=res.evaluate.bind(res);
          res.evaluate=(fn,arg)=>origEval((el,a)=>fn({...el,src:audioSrc,currentSrc:audioSrc},a),arg);
        }
        return res;
      };
      const origNth=loc.nth.bind(loc);
      loc.nth=i=>wrap(origNth(i));
      return loc;
    };
    return wrap(base);
  };

  const first=await q.reconcileStudio('late-tts');
  assert.match(first.fingerprint,/^[a-f0-9]{64}$/);
  // 音频在 reconcile 确认排队与真正补下载之间发生变化
  const origRetry=q.studio.retryDownload.bind(q.studio);
  let mutated=false;
  q.studio.retryDownload=async(...args)=>{
    if(!mutated) { mutated=true; audioSrc='data:audio/wav;base64,FINAL'; }
    return origRetry(...args);
  };
  await q.reconcileStudio('late-tts',first.fingerprint);
  await q.worker;
  assert.equal(q.status('late-tts').status,'uncertain');
  assert.match(q.status('late-tts').error,/音频已变化/);

  // 场景 A：应仍保留 pending，允许重新 reconcile 并成功补下载
  const second=await q.reconcileStudio('late-tts');
  assert.notEqual(second.fingerprint,first.fingerprint);

  // 场景 B：兼容旧版本已覆盖清掉 pending、只剩 browserResult + bound tab 的遗留 uncertain 任务
  const row=JSON.parse(q.db.get('late-tts').result);
  assert.ok(row.pending,'补下载失败后应保留 pending');
  q.db.set('late-tts','uncertain',{browserResult:row.browserResult},'旧版本遗留');
  const legacy=await q.reconcileStudio('late-tts');
  assert.match(legacy.fingerprint,/^[a-f0-9]{64}$/);
  await q.reconcileStudio('late-tts',legacy.fingerprint);
  await q.worker;
  assert.equal(q.status('late-tts').status,'complete',q.status('late-tts').error);
});

test('reconcileStudio 拒绝仍在流式更新的音频指纹',async t=>{
  const home=await mkdtemp(join(tmpdir(),'claim-stream-'));
  const browser=await launchDouble(home);
  const q=new JobQueue(home,{...config,tts:{...config.tts,timeoutMs:1}},async()=>browser);
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  q.submit('tts',{request_id:'stream-tts',prompt:'late',session:'ep04s'});
  await q.worker;
  await sleep(2050);

  const [page]=[...browser.pages()];
  let seq=0;
  const origLocator=page.locator.bind(page);
  page.locator=selector=>{
    const base=origLocator(selector);
    if(selector!==config.tts.results) return base;
    const wrap=loc=>{
      const child=loc.locator.bind(loc);
      loc.locator=sel=>{
        const res=child(sel);
        if(sel==='audio') {
          const origEval=res.evaluate.bind(res);
          res.evaluate=(fn,arg)=>{
            const src='data:audio/wav;base64,CHUNK_'+(++seq);
            return origEval((el,a)=>fn({...el,src,currentSrc:src},a),arg);
          };
        }
        return res;
      };
      const origNth=loc.nth.bind(loc);
      loc.nth=i=>wrap(origNth(i));
      return loc;
    };
    return wrap(base);
  };

  await assert.rejects(q.reconcileStudio('stream-tts'),/音频仍在更新/);
});

test('TTS 页面弹出 permission denied 提示横幅时立即识别拒绝，不盲等超时且不重按',async t=>{
  const home=await mkdtemp(join(tmpdir(),'claim-toast-'));
  const browser=await launchDouble(home);
  const origNewPage=browser.newPage.bind(browser);
  browser.newPage=()=>{
    const page=origNewPage();
    let clicked=false;
    const origLocator=page.locator.bind(page);
    page.locator=selector=>{
      if(selector.includes('mat-snack-bar-container') || selector.includes('[role="alert"]')) {
        const list=()=>{
          if(!clicked) return [];
          const msg='error\nFailed to generate content: permission denied. Please try again.\nclose';
          const required=[...selector.matchAll(/:has-text\("([^"]+)"\)/g)].map(m=>m[1]);
          return required.every(s=>msg.includes(s)) ? [{text:msg}] : [];
        };
        const make=read=>({
          filter(pred){
            if(!pred?.hasText) return make(read);
            const h=pred.hasText;
            return make(()=>read().filter(x=>typeof h==='string'?x.text.includes(h):h.test(x.text)));
          },
          count(){ return read().length; },
          allInnerTexts(){ return read().map(x=>x.text); },
          first(){ return make(()=>read().slice(0,1)); },
          innerText(){ return read()[0]?.text ?? ''; },
        });
        return make(list);
      }
      if(clicked && (selector===config.tts.results || selector.includes('Stop') || selector===config.tts.busy)) {
        return { filter(){return this;}, count(){return 0;}, allInnerTexts(){return [];}, first(){return this;}, nth(){return this;} };
      }
      const base=origLocator(selector);
      if(selector===config.tts.run) {
        const origClick=base.click.bind(base);
        base.click=async opts=>{
          clicked=true;
          await origClick(opts);
        };
      }
      return base;
    };
    return page;
  };
  const q=new JobQueue(home,{...config,tts:{...config.tts,timeoutMs:12000}},async()=>browser);
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  q.submit('tts',{request_id:'toast-deny',prompt:'CUT_AFTER_CLICK',session:'ep04t'});
  await q.worker;
  const st=q.status('toast-deny');
  assert.equal(st.status,'uncertain');
  assert.match(st.error,/模型请求被拒绝/);
  assert.equal((await readFile(join(home,'clicks.jsonl'),'utf8')).trim().split('\n').length,1);
});

for(const scenario of ['saved','other-url','changed-prompt']) test('首次生图超时后自动保存地址，恢复核对 '+scenario,async t=>{
  const home=await mkdtemp(join(tmpdir(),'claim-first-draw-'));
  const browser=await launchDouble(home);
  const draw={...config.draw,newUrl:'https://aistudio.google.com/prompts/new_chat?model=gemini-nano-banana-3',sessionPath:'^/prompts/[a-zA-Z0-9_-]{33}$',timeoutMs:1};
  const q=new JobQueue(home,{...config,draw},async()=>browser);
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  q.submit('draw',{request_id:'first-saved',prompt:'first-image',session:'first-draw'});
  await q.worker;
  assert.equal(q.status('first-saved').status,'uncertain');
  await sleep(100);
  const [page]=[...browser.pages()];
  page.url=()=>scenario==='other-url'?'https://aistudio.google.com/apps':'https://aistudio.google.com/prompts/'+'A'.repeat(33);
  if(scenario==='changed-prompt') {
    const locator=page.locator.bind(page);
    page.locator=selector=>selector!==draw.users?locator(selector):{
      filter(){return this;},count(){return 1;},nth(){return {innerText:()=> 'different-image',evaluate:()=>null};},
    };
  }
  if(scenario!=='saved') {
    await assert.rejects(q.reconcileStudio('first-saved'),/原页面|提示词|归属/);
    assert.equal(q.status('first-saved').status,'uncertain');
  } else {
    const {fingerprint}=await q.reconcileStudio('first-saved');
    assert.match(fingerprint,/^[a-f0-9]{64}$/);
    await q.reconcileStudio('first-saved',fingerprint);
    await q.worker;
    assert.equal(q.status('first-saved').status,'complete',q.status('first-saved').error);
  }
  assert.equal((await readFile(join(home,'clicks.jsonl'),'utf8')).trim().split('\n').length,1);
});

test('recipe 兼容旧英文 Download/Close 配置与默认 imageViewer，并保留自定义选择器',()=>{
  const base={
    tts:{calibrated:true,newUrl:'https://aistudio.google.com/generate-speech?model=gemini-3.8-flash-tts',model:'#m',opener:'#o',prompt:'#p',run:'#r',results:'#res',done:'button[aria-label="Download"]',download:'button[aria-label="Download"]'},
    draw:{calibrated:true,newUrl:'https://aistudio.google.com/prompts/new_chat?model=gemini-nano-banana-3',model:'#m',prompt:'#p',run:'#r',users:'.u',results:'.res',done:'img.loaded-image'},
    lyria:{calibrated:true,newUrl:'https://aistudio.google.com/new_music?model=lyria-3.5',model:'#m',opener:'#o',prompt:'#p',run:'#r',results:'#res',done:'button.custom-done',download:'button.custom-dl'},
  };
  const ttsR=recipe(base,'tts');
  assert.match(ttsR.done,/button\.download-button/);
  assert.match(ttsR.done,/button\[aria-label="Download"\]/);
  assert.match(ttsR.download,/button\.download-button/);
  const drawR=recipe(base,'draw');
  assert.match(drawR.imageViewer.download,/button\.download-button/);
  assert.match(drawR.imageViewer.close,/button\.close-button/);
  const lyriaR=recipe(base,'lyria');
  assert.equal(lyriaR.done,'button.custom-done');
  assert.equal(lyriaR.download,'button.custom-dl');
});

for(const mode of ['unique','missing','duplicate']) test('本地化下载按钮范围与唯一性核对 '+mode,async t=>{
  const home=await mkdtemp(join(tmpdir(),'claim-i18n-'));
  const browser=await launchDouble(home);
  const origNewPage=browser.newPage.bind(browser);
  browser.newPage=()=>{
    const page=origNewPage();
    const origLocator=page.locator.bind(page);
    page.locator=selector=>{
      const base=origLocator(selector);
      if(selector!==config.tts.results) return base;
      const wrap=loc=>{
        const origChild=loc.locator.bind(loc);
        loc.locator=sel=>{
          const matchesLocalized=sel.includes('button.download-button');
          if(sel.includes('aria-label="Download"') || matchesLocalized) {
            const count=()=>matchesLocalized ? (mode==='unique'?1:mode==='duplicate'?2:0) : 0;
            const realBtn=origChild('a.download');
            return {
              filter(){return this;},
              count,
              first(){return this;},
              waitFor(){if(!count()) throw new Error('Timeout');},
              click(opts){return realBtn.click(opts);},
            };
          }
          return origChild(sel);
        };
        const origNth=loc.nth.bind(loc);
        loc.nth=i=>wrap(origNth(i));
        return loc;
      };
      return wrap(base);
    };
    return page;
  };
  const tts={...config.tts,done:'button[aria-label="Download"]',download:'button[aria-label="Download"]',timeoutMs:1200};
  const q=new JobQueue(home,{...config,tts},async()=>browser);
  t.after(async()=>{await q.close();await rm(home,{recursive:true,force:true});});
  q.submit('tts',{request_id:'i18n-'+mode,prompt:'hello',session:'i18n-'+mode});
  await q.worker;
  const st=q.status('i18n-'+mode);
  if(mode==='unique') {
    assert.equal(st.status,'complete',st.error);
  } else {
    assert.equal(st.status,'uncertain');
  }
  const raw=JSON.parse(q.db.get('i18n-'+mode).result ?? '{}');
  assert.ok(raw.timings_ms && typeof raw.timings_ms.generate==='number','应记录各阶段耗时 timings_ms');
});
