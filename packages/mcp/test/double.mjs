// In-process Playwright double for testing the MCP/job contracts when no browser binary is available.
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PNG } from 'pngjs';
import { png, wav, taggedMp3 } from './fixture.mjs';

export const imageFixture=alpha=>PNG.sync.write({width:2,height:1,data:Buffer.from([255,0,0,255,0,0,0,alpha])});

export async function launchDouble(root) {
  const file=join(root,'fixture-turns.json');
  const threads=JSON.parse(await readFile(file,'utf8').catch(e=>e.code==='ENOENT'?'{}':Promise.reject(e)));
  const pages=new Set();
  let connected=true;
  let onDisconnect;
  function close() {
    connected=false;
    for (const page of pages) page.close();
    onDisconnect?.();
  }
  function newPage() {
    if (!connected) throw new Error('Browser has disconnected');
    const pageId=randomUUID();
    let viewer, failedViewer=false;
    const responseListeners=new Set();
    let foreground=false;
    let url='about:blank', closed=false, busy=false, draft='', refs=[], users=[], results=[], drawing=false, audio=null, editor=false, thinking='Low', menu=false, downloaded, deniedOnce=false, lastSubmitted='', drawRetried=false, uploadBusyUntil=0;
    const withOptions=process.env.FIXTURE_OPTIONS==='1';
    let background='Opaque', ratio='1:1', voice='Mako', query='', system='';
    const item=(value)=>({text:value});
    const viewerEvent=event=>appendFile(join(root,'viewer.log'),event+'\n');
    const downloadRow=r=>({click:()=>downloaded({
      saveAs:async path=>{
        if (r.input==='RETRY_VIEWER' && !failedViewer) {
          failedViewer=true;
          throw new Error('test transient transfer error');
        }
        if (r.input==='STALL_DOWNLOAD') {
          await writeFile(path,Buffer.from('partial'));
          return new Promise(()=>{});
        }
        const bytes=r.input==='BAD_AUDIO' ? Buffer.from(png,'base64')
          : r.input==='TRUNCATED_MP3' ? Buffer.from('ffe318c4','hex')
          : withOptions && drawing ? imageFixture(background==='Transparent' && r.input!=='FORCE_OPAQUE'?0:255)
          : audio==='lyria' ? taggedMp3()
          : Buffer.from(audio==='tts'?wav:png,'base64');
        return writeFile(path,bytes);
      },
      cancel:()=>appendFile(join(root,'cancellations.log'),r.input+'\n'),
    })});
    let historyHidden=false;
    class Locator {
      constructor(read) { this.read=read; }
      filter(pred) {
        if (!pred) return this;
        const {hasText}=pred;
        if (!hasText) return this;
        return new Locator(()=>this.read().filter(r=>typeof hasText==='string'?(r.text||'').includes(hasText):hasText.test?.(r.text)));
      }
      count() {
        const items=this.read();
        if (items===results && historyHidden) { historyHidden=false; return 0; }
        return items.length;
      }
      nth(index) { return new Locator(()=>this.read().slice(index,index+1)); }
      first() { return this.nth(0); }
      last() { return new Locator(()=>this.read().slice(-1)); }
      async hover() {}
      async waitFor({state}={}) { if (state==='hidden' ? this.count() : !this.count()) throw new Error('missing locator'); }
      innerText() { return this.read()[0].text; }
      allInnerTexts() { return this.read().map(r=>r.text); }
      evaluate(fn,arg) { return fn(this.read()[0]?.node?.() ?? {value:draft},arg); }
      fill(value) { foreground=false; const row=this.read()[0]; if(row?.fill) row.fill(value); else draft=value;
        if (value==='HISTORY_DELAY') historyHidden=true;
        if (value==='HISTORY_ADDED') users.push('other'); }
      setInputFiles(files) { refs=files.map(f=>f.name); if (files[0]?.name?.startsWith('slow-')) uploadBusyUntil=Date.now()+2000; }
      async click({trial=false}={}) { if (!trial) return this.read()[0].click?.(); }
      isEnabled() { return this.read()[0]?.enabled !== false && Boolean(this.count()); }
      press(key) {
        if (key!=='ControlOrMeta+Enter' || !this.read()[0]?.press) throw new Error('unexpected shortcut');
        return this.read()[0].press();
      }
      locator(selector) {
        return new Locator(()=>this.read().flatMap(r=>{
          if (selector==='.output') return [item(r.text)];
          if (selector==='.done' && r.done) return [item('Done')];
          if (selector==='.model-error' && r.errorText) return [item(r.errorText)];
          if (selector==='button[name="rerun-button"]' && r.rerun) return [{text:'Rerun',click:()=>{draft=r.input;return submit('rerun');}}];
          if (selector==='.voice-option' && r.text==='voice-menu' && menu==='voice') return ['Bodi','Lumi','Fola'].map(x=>({text:x,click:()=>{voice=x;menu=false;}}));
          if (selector==='audio' && r.done && audio) return [{node:()=>({src:r.src,readyState:4,duration:r.duration})}];
          if (selector==='img' && r.done && drawing) return [{node:()=>{page.onImageRead?.(results.indexOf(r));return {src:'data:image/png;base64,'+(page.imageData ?? png)};},click:async()=>{viewer=r;await viewerEvent('open');}}];
          if (selector==='a.download' && r.done) return [downloadRow(r)];
          if (r===viewer && selector==='#viewer-close') return [{click:async()=>{viewer=undefined;await viewerEvent('close');}}];
          if (r===viewer && selector==='#viewer-download') return [{click:async()=>{await viewerEvent('download');downloadRow(r).click();}}];
          return [];
        }));
      }
    }
    async function submit(method) {
      if(!foreground) throw new Error('提交前没有重新置前。');
      const input=method==='rerun'?lastSubmitted:draft, names=refs.slice();
      if (method!=='rerun') lastSubmitted=input;
      const applied=withOptions?{background,ratio,voice,system}:undefined;
      await appendFile(join(root,'clicks.jsonl'),JSON.stringify({input,names,page:pageId,method,...(applied?{applied}:{})})+'\n');
      if (closed) return;
      if (input==='TTS_LATE_DENY') {
        // 生成已完成，迟到的 403：工具应忽略并照常交付（不重按）。
        results.push({text:'partial',done:true,input,src:randomUUID(),duration:0.1});
        for (const listener of responseListeners) listener({
          status:()=>403,
          url:()=>'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
        });
        return;
      }
      if (input==='DRAW_RETRY_OK' && !drawRetried) {
        // 瞬时生成错误：带 rerun 按钮的错误轮，重跑后替换为正常结果。
        drawRetried=true;
        busy=false; users.push(input);
        results.push({text:'Model returned an error',done:false,rerun:true,errorText:'Model returned an error',input});
        return;
      }
      if (input==='TTS_RETRY_OK' && !deniedOnce) {
        deniedOnce=true;
        results.push({text:'Permission denied',done:false,rerun:true,input});
        for (const listener of responseListeners) listener({
          status:()=>403,
          url:()=>'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
        });
        return;
      }
      if (input==='TTS_DENIED' || input==='TTS_LIMIT') {
        for (const listener of responseListeners) listener({
          status:()=>input==='TTS_LIMIT'?429:403,
          url:()=>'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
        });
        return;
      }
      if (input==='DISCONNECT_AFTER_CLICK') { close(); throw new Error('Browser has disconnected'); }
      if (!drawing && !audio && new URL(url).pathname.endsWith('/new_chat')) url=url.replace(/new_chat(?=\?|$)/,'s-'+randomUUID().replaceAll('-',''));
      if (!audio) draft='';
      refs=[];
      busy=true;
      const rerunning=method==='rerun';
      if (!rerunning) users.push(input);
      // 重跑会替换原错误轮，而不是追加新结果
      const prev=results[results.length-1];
      const row=(rerunning && prev && prev.rerun && !prev.done) ? prev : {text:'partial',done:input==='STREAMING_AUDIO',input,src:'placeholder',duration:0.01};
      if (row===prev) { row.rerun=false; delete row.errorText; }
      if (input==='DRAW_TRANSIENT') row.errorText='Model returned an error';
      if (row!==prev) results.push(row);
      if (input==='CUT_AFTER_CLICK') return;
      setTimeout(async()=>{
        if (closed) return;
        const value='preview '+users.length+': '+users.join(' | ');
        if (!drawing && !audio) {
          threads[url]=users.map((u,i)=>[u,i===users.length-1?value:results[i].text]);
          await writeFile(file,JSON.stringify(threads));
        }
        delete row.errorText;
        Object.assign(row,{text:value,done:true,src:randomUUID(),duration:0.1}); busy=false;
      },input==='late'?2000:60);
    }
    const page={
      pageId, url:()=>url, isClosed:()=>closed, bringToFront:()=>{foreground=true;},
      on(event,listener) { if (event==='response') responseListeners.add(listener); },
      off(event,listener) { if (event==='response') responseListeners.delete(listener); },
      goto(target) {
        url=target; drawing=url.includes('/images/') || new URL(url).searchParams.get('model')==='gemini-nano-banana-3';
        audio=url.includes('/generate-speech')?'tts':url.includes('/new_music')?'lyria':null;
        editor=false; thinking='Low'; menu=false; refs=[]; draft=''; busy=false;
        background='Opaque'; ratio='1:1'; voice='Mako'; query=''; system=''; deniedOnce=false; lastSubmitted=''; drawRetried=false; uploadBusyUntil=0;
        users=(threads[url]||[]).map(r=>r[0]);
        results=(threads[url]||[]).map(r=>({text:r[1],done:true}));
      },
      locator(selector) {
        return new Locator(()=>({
          '#model':[item(process.env.FIXTURE_WRONG_MODEL==='1'?'Wrong Model':audio==='tts'?'Gemini 3.8 Flash TTS':audio==='lyria'?((process.env.FIXTURE_CLIP_PAGE==='1' || new URL(url).searchParams.get('model')==='lyria-3-clip-preview')?'Lyria 3 Clip Preview':'Lyria 3.5'):drawing?'Nano Banana 3':new URL(url).searchParams.get('model')==='gemini-4-carbon'?'Gemini 4 Carbon':'Gemini 4 Neon')],
          '#thinking':[{text:thinking,click:()=>{menu='thinking';}}],
          '#background':[{node:()=>({innerText:background}),click:()=>{menu='background';}}],
          '#ratio':[{node:()=>({innerText:ratio}),click:()=>{menu='ratio';}}],
          '#voice':[{node:()=>({innerText:voice}),click:()=>{menu='voice';}}],
          '#voice-query':menu==='voice'?[{fill:value=>{query=value;}}]:[],
          '#system':[{node:()=>({value:system}),fill:value=>{system=value;}}],

          '#prompt':!audio || editor ? [{...item(draft),press:()=>submit('shortcut')}] : [], '#open':[{click:()=>{editor=true;}}], '#run':[{enabled:draft!=='DISABLED_RUN' && !busy,click:()=>submit('button')}], '.user':users.map(item),
          '.result':results,'button[name="rerun-button"]':results.flatMap(r=>r.rerun?[{text:'Rerun',click:()=>submit('rerun')}]:[]),'#viewer':viewer?[viewer]:[], '#busy':busy?[item('busy')]:[], '.attachment-loading':Date.now()<uploadBusyUntil?[item('Loading')]:[], '.voice-current':[{text:voice,node:()=>({innerText:voice})}], '.voice-menu':menu==='voice'?[{text:'voice-menu'}]:[], '.voice-option':menu==='voice'?['Bodi','Lumi','Fola'].map(x=>({text:x,click:()=>{voice=x;menu=false;}})):[], '.voice-commit-btn':[],
          '#files':drawing?[item('files')]:[], '.attachment':refs.map(item)
        })[selector] || []);
      },
      getByRole(role,{name}) {
        return new Locator(()=>{
          if (role!=='option' || !menu) return [];
          const data={thinking:['Low','Medium','High','XHigh'],background:['Auto','Opaque','Transparent'],
            ratio:['1:1','9:16','3:2'],voice:['Mako','Lumi','Ludo'].filter(x=>x.toLowerCase().includes(query.toLowerCase()))};
          return data[menu].filter(x=>name.test(x)).map(x=>({text:x,click:()=>{
            if (menu==='thinking') thinking=x;
            if (menu==='background') background=x;
            if (menu==='ratio') ratio=x;
            if (menu==='voice') voice=x;
            menu=false; query='';
          }}));
        });
      },
      waitForEvent(event) { if (event!=='download') throw new Error('unsupported event'); return new Promise(resolve=>{downloaded=resolve;}); },
      close() { closed=true; pages.delete(page); }
    };
    pages.add(page);
    return page;
  }
  const context={newPage,close,epoch:randomUUID(),pages:()=>[...pages],pageId:page=>page.pageId,
    targetPage(id) {
      if(!connected) throw new Error('Browser has disconnected');
      return [...pages].find(page=>page.pageId===id) ?? null;
    },isConnected:()=>connected,onDisconnect(callback){onDisconnect=callback;}};
  if (process.env.FIXTURE_OTHER_DOWNLOAD==='1') {
    context.withDownload=async (scratch,action)=>{
      await writeFile(join(scratch,'another-download'),'another tab');
      return action((download,target)=>download.saveAs(target));
    };
  }
  return context;
}
