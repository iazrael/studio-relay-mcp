// options.mjs picker 的单元级验证：commit 控件缺席（面板已关闭）时尽力而为，不阻塞选项生效。
// 行为来源：2026-12-12 真机校准 TTS 音色面板（选中后面板保持打开、commit 定位面板关闭键）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchDouble } from './double.mjs';
import { optionBindings, applyOptions, verifyOptions } from '../src/options.mjs';

test('picker 选项生效，commit 缺席不阻塞；相同值跳过选择',async()=>{
  const root=await mkdtemp(join(tmpdir(),'studio-options-unit-'));
  const ctx=await launchDouble(root);
  const page=await ctx.newPage();
  await page.goto('https://aistudio.google.com/generate-speech');
  const bindings={voice:{type:'picker',control:'#voice',read:'.voice-current',menu:'.voice-menu',choice:'.voice-option',commit:'.voice-commit-btn'}};
  await applyOptions(page,bindings,{voice:'Lumi'});
  await verifyOptions(page,bindings,{voice:'Lumi'});
  // 当前值已等于请求值：跳过选择流程，缺席的 commit 不报错
  await applyOptions(page,bindings,{voice:'Lumi'});
  await verifyOptions(page,bindings,{voice:'Lumi'});
  await assert.rejects(verifyOptions(page,bindings,{voice:'Fola'}),/未确认本轮选项：voice/);
  await ctx.close();
});

// 2026-12-16 第六期 T01：AI Studio 音色面板本身是 mat-dialog-container，commit（close 键）
// 点击后面板还有关闭动画，通用弹窗守卫会把它拦成“未识别弹窗”。picker 提交后必须等
// def.menu 真正隐藏再返回；本桩页记录调用顺序，并用延迟模拟关闭动画。
test('picker commit 后等待面板隐藏再返回',async()=>{
  const calls=[]; const hideDelay=200;
  const state={voice:'Fola',menuVisible:false,armed:false};
  const defs={
    '#voice':()=>({tag:'open',n:1,onClick:()=>{state.menuVisible=true;state.armed=true;}}),
    '.voice-menu':()=>({tag:'menu',n:state.menuVisible?1:0}),
    '.voice-option':()=>({tag:'choice',n:state.menuVisible?1:0,onClick:()=>{state.voice='Puck';}}),
    '.voice-commit-btn':()=>({tag:'commit',n:state.armed&&state.menuVisible?1:0,
      onClick:()=>{state.armed=false;}}),
    '.voice-current':()=>({tag:'read',n:1,value:state.voice}),
  };
  const mk=get=>({
    filter(){return mk(get);},
    count:async()=>get().n,
    first(){return mk(get);},
    locator(selector){return mk(defs[selector]??(()=>({n:0})));},
    async waitFor(pred={}){
      calls.push(['waitFor',pred.state??'visible']);
      if(pred.state==='visible'&&get().n<1) throw new Error('missing locator');
      if(pred.state==='hidden'){
        const until=Date.now()+hideDelay;
        while(Date.now()<until) await new Promise(r=>setTimeout(r,20));
        state.menuVisible=false;
      }
    },
    async click(){calls.push(['click',get().tag]);get().onClick?.();},
    evaluate:async fn=>fn({value:get().value},false),
  });
  const page={locator:selector=>{
    const def=defs[selector];
    if(!def) throw new Error('桩页未定义定位：'+selector);
    return mk(def);
  }};
  const bindings={voice:{type:'picker',control:'#voice',read:'.voice-current',menu:'.voice-menu',choice:'.voice-option',commit:'.voice-commit-btn'}};
  const started=Date.now();
  await applyOptions(page,bindings,{voice:'Puck'});
  const elapsed=Date.now()-started;
  await verifyOptions(page,bindings,{voice:'Puck'});
  assert.equal(state.voice,'Puck');
  const tags=calls.map(c=>c.join(':'));
  assert.ok(tags.includes('click:open')&&tags.includes('click:commit'),'应先打开面板再点 commit：'+JSON.stringify(tags));
  const commitIdx=calls.findIndex(c=>c[0]==='click'&&c[1]==='commit');
  const hiddenIdx=calls.findIndex(c=>c[0]==='waitFor'&&c[1]==='hidden');
  assert.ok(hiddenIdx>commitIdx,'commit 点击后必须等待面板 hidden：'+JSON.stringify(tags));
  assert.ok(elapsed>=hideDelay,'必须真实等待关闭动画，不能立即返回');
  assert.equal(await page.locator('.voice-menu').filter({visible:true}).count(),0,'返回时面板应已关闭');
});

// 2026-12-17 评审补：open+read 面板式 picker 走另一条 commit 分支，同样必须等面板 hidden。
// 复盘验收口径是“picker commit 后等待面板 hidden（≤5s）”，不分支别。
test('open+read 面板 picker commit 后同样等待面板隐藏再返回',async()=>{
  const calls=[]; const hideDelay=200;
  const state={voice:'Fola',menuVisible:false,armed:false};
  const defs={
    '.voice-open':()=>({tag:'open',n:1,onClick:()=>{state.menuVisible=true;state.armed=true;}}),
    '#voice':()=>({tag:'control',n:1,onClick:()=>{state.menuVisible=true;}}),
    '.voice-menu':()=>({tag:'menu',n:state.menuVisible?1:0}),
    '.voice-option':()=>({tag:'choice',n:state.menuVisible?1:0,onClick:()=>{state.voice='Puck';}}),
    '.voice-commit-btn':()=>({tag:'commit',n:state.armed&&state.menuVisible?1:0,
      onClick:()=>{state.armed=false;}}),
    '.voice-current':()=>({tag:'read',n:1,value:state.voice}),
  };
  const mk=get=>({
    filter(){return mk(get);},
    count:async()=>get().n,
    first(){return mk(get);},
    locator(selector){return mk(defs[selector]??(()=>({n:0})));},
    async waitFor(pred={}){
      calls.push(['waitFor',pred.state??'visible']);
      if(pred.state==='visible'&&get().n<1) throw new Error('missing locator');
      if(pred.state==='hidden'){
        const until=Date.now()+hideDelay;
        while(Date.now()<until) await new Promise(r=>setTimeout(r,20));
        state.menuVisible=false;
      }
    },
    async click(){calls.push(['click',get().tag]);get().onClick?.();},
    evaluate:async fn=>fn({value:get().value},false),
  });
  const page={locator:selector=>{
    const def=defs[selector];
    if(!def) throw new Error('桩页未定义定位：'+selector);
    return mk(def);
  }};
  const bindings={voice:{type:'picker',control:'#voice',read:'.voice-current',menu:'.voice-menu',choice:'.voice-option',commit:'.voice-commit-btn',open:'.voice-open'}};
  await applyOptions(page,bindings,{voice:'Puck'});
  await verifyOptions(page,bindings,{voice:'Puck'});
  assert.equal(state.voice,'Puck');
  const commitIdx=calls.findIndex(c=>c[0]==='click'&&c[1]==='commit');
  const hiddenIdx=calls.findIndex(c=>c[0]==='waitFor'&&c[1]==='hidden');
  const tags=JSON.stringify(calls.map(c=>c.join(':')));
  assert.ok(commitIdx>-1&&hiddenIdx>commitIdx,'open 分支 commit 后也必须等待面板 hidden：'+tags);
  assert.equal(await page.locator('.voice-menu').filter({visible:true}).count(),0,'返回时面板应已关闭');
});

// 2026-12-17 评审补：面板关闭卡住（hidden 等到超时上限仍未隐藏）时 applyOptions 不得抛错，
// 真实等满上限后返回，弹窗与取值判定交调用方 checkPage 守卫与 verifyOptions（提交处注释的降级契约）。
test('面板关闭卡住时等满超时上限返回，不抛错',async()=>{
  const calls=[]; const timeoutMs=5000;
  const state={voice:'Fola',menuVisible:false,armed:false};
  const defs={
    '#voice':()=>({tag:'open',n:1,onClick:()=>{state.menuVisible=true;state.armed=true;}}),
    '.voice-menu':()=>({tag:'menu',n:state.menuVisible?1:0}),
    '.voice-option':()=>({tag:'choice',n:state.menuVisible?1:0,onClick:()=>{state.voice='Puck';}}),
    '.voice-commit-btn':()=>({tag:'commit',n:state.armed&&state.menuVisible?1:0,
      onClick:()=>{state.armed=false;}}),
    '.voice-current':()=>({tag:'read',n:1,value:state.voice}),
  };
  const mk=get=>({
    filter(){return mk(get);},
    count:async()=>get().n,
    first(){return mk(get);},
    locator(selector){return mk(defs[selector]??(()=>({n:0})));},
    async waitFor(pred={}){
      calls.push(['waitFor',pred.state??'visible']);
      if(pred.state==='visible'&&get().n<1) throw new Error('missing locator');
      if(pred.state==='hidden'){
        // 模拟 playwright 契约：等满 timeout 仍未隐藏则超时抛错，面板保持可见。
        const limit=pred.timeout??1000;
        const until=Date.now()+limit;
        while(Date.now()<until) await new Promise(r=>setTimeout(r,20));
        throw new Error('Timeout '+limit+'ms exceeded.');
      }
    },
    async click(){calls.push(['click',get().tag]);get().onClick?.();},
    evaluate:async fn=>fn({value:get().value},false),
  });
  const page={locator:selector=>{
    const def=defs[selector];
    if(!def) throw new Error('桩页未定义定位：'+selector);
    return mk(def);
  }};
  const bindings={voice:{type:'picker',control:'#voice',read:'.voice-current',menu:'.voice-menu',choice:'.voice-option',commit:'.voice-commit-btn'}};
  const started=Date.now();
  await applyOptions(page,bindings,{voice:'Puck'});
  const elapsed=Date.now()-started;
  assert.equal(state.voice,'Puck');
  assert.ok(calls.some(c=>c[0]==='waitFor'&&c[1]==='hidden'),'应等待过面板 hidden：'+JSON.stringify(calls));
  assert.ok(elapsed>=timeoutMs,'必须真实等待 hidden 超时上限，实测 '+elapsed+'ms');
  assert.equal(await page.locator('.voice-menu').filter({visible:true}).count(),1,'面板未隐藏不得假装已关闭');
  await verifyOptions(page,bindings,{voice:'Puck'});
});

test('面板式文本选项支持 commitKey 与 dismissKey 提交关闭，拒绝非法按键',async()=>{
  assert.throws(()=>optionBindings({options:{style:{type:'text',open:'#open',control:'#ta',read:'#open',commitKey:'Space'}}},'m'),/按键不受支持/);
  const calls=[];
  const state={menuVisible:false,draft:'',saved:'Style'};
  const defs={
    '#open':()=>({tag:'open',n:1,title:state.saved,onClick:()=>{state.menuVisible=true;}}),
    '#ta':()=>({tag:'ta',n:state.menuVisible?1:0,onFill:v=>{state.draft=v;},onPress:k=>{calls.push(['press',k]);if(k==='Enter') state.saved=state.draft;}}),
    '.style-menu':()=>({tag:'menu',n:state.menuVisible?1:0}),
  };
  const mk=get=>({
    filter(){return mk(get);},
    count:async()=>get().n,
    first(){return mk(get);},
    async waitFor(pred={}){
      if((pred.state??'visible')==='visible'&&get().n<1) throw new Error('missing');
      if(pred.state==='hidden'&&get().n>0) throw new Error('still visible');
    },
    async click(){calls.push(['click',get().tag]);get().onClick?.();},
    async fill(v){calls.push(['fill',v]);get().onFill?.(v);},
    async press(k){get().onPress?.(k);},
    async getAttribute(attr){return attr==='title'?get().title:null;},
  });
  const page={
    locator:selector=>mk(defs[selector]??(()=>({n:0}))),
    keyboard:{async press(k){calls.push(['kbd',k]);if(k==='Escape') state.menuVisible=false;}},
  };
  const bindings=optionBindings({options:{style:{type:'text',open:'#open',control:'#ta',read:'#open',readAttribute:'title',menu:'.style-menu',commitKey:'Enter',dismissKey:'Escape'}}},'m');
  await applyOptions(page,bindings,{style:'温柔知心老师，松弛自然'});
  await verifyOptions(page,bindings,{style:'温柔知心老师，松弛自然'});
  assert.equal(state.menuVisible,false);
  assert.ok(calls.some(c=>c[0]==='press'&&c[1]==='Enter'));
  assert.ok(calls.some(c=>c[0]==='kbd'&&c[1]==='Escape'));

  // open + !read：值未变时不触发 commitKey，仅安全 dismissKey 关闭
  assert.throws(()=>optionBindings({options:{style:{type:'text',open:'#open',control:'#ta',dismissKey:'Space'}}},'m'),/按键不受支持/);
  calls.length=0;
  state.draft='已有值';
  const noReadDefs={
    '#open':()=>({tag:'open',n:1,onClick:()=>{state.menuVisible=true;}}),
    '#ta':()=>({tag:'ta',n:state.menuVisible?1:0,value:state.draft,onFill:v=>{state.draft=v;},onPress:k=>{calls.push(['press',k]);}}),
    '.style-menu':()=>({tag:'menu',n:state.menuVisible?1:0}),
  };
  const mk2=get=>({
    filter(){return mk2(get);},
    count:async()=>get().n,
    first(){return mk2(get);},
    async waitFor(pred={}){
      if((pred.state??'visible')==='visible'&&get().n<1) throw new Error('missing');
      if(pred.state==='hidden'&&get().n>0) throw new Error('still visible');
    },
    async click(){calls.push(['click',get().tag]);get().onClick?.();},
    async fill(v){calls.push(['fill',v]);get().onFill?.(v);},
    async press(k){get().onPress?.(k);},
    evaluate:async fn=>fn({value:get().value},false),
  });
  const page2={
    locator:selector=>mk2(noReadDefs[selector]??(()=>({n:0}))),
    keyboard:{async press(k){calls.push(['kbd',k]);if(k==='Escape') state.menuVisible=false;}},
  };
  const noReadBindings=optionBindings({options:{style:{type:'text',open:'#open',control:'#ta',menu:'.style-menu',commitKey:'Enter',dismissKey:'Escape'}}},'m');
  await applyOptions(page2,noReadBindings,{style:'已有值'});
  assert.equal(state.menuVisible,false);
  assert.ok(!calls.some(c=>c[0]==='press'),'值未变化时不应误触发 commitKey');
  assert.ok(calls.some(c=>c[0]==='kbd'&&c[1]==='Escape'));
  await verifyOptions(page2,noReadBindings,{style:'已有值'});
  assert.equal(state.menuVisible,false);
});
