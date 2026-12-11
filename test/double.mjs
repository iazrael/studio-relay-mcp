// In-process Playwright double for testing the MCP/job contracts when no browser binary is available.
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { png, wav, taggedMp3 } from './fixture.mjs';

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
    let url='about:blank', closed=false, busy=false, draft='', refs=[], users=[], results=[], drawing=false, audio=null, editor=false, thinking='Low', menu=false, downloaded;
    const item=(value)=>({text:value});
    class Locator {
      constructor(read) { this.read=read; }
      filter() { return this; }
      count() { return this.read().length; }
      nth(index) { return new Locator(()=>this.read().slice(index,index+1)); }
      first() { return this.nth(0); }
      async waitFor() { if (!this.count()) throw new Error('missing locator'); }
      innerText() { return this.read()[0].text; }
      allInnerTexts() { return this.read().map(r=>r.text); }
      evaluate(fn) { return fn({value:draft}); }
      fill(value) { draft=value; }
      setInputFiles(files) { refs=files.map(f=>f.name); }
      click({trial=false}={}) { if (!trial) return this.read()[0].click?.(); }
      locator(selector) {
        return new Locator(()=>this.read().flatMap(r=>{
          if (selector==='.output') return [item(r.text)];
          if (selector==='.done' && r.done) return [item('Done')];
          if (selector==='audio' && r.done && audio) return [item('Audio')];
          if (selector==='a.download' && r.done) return [{ click:()=>downloaded({
            saveAs:async path=>{
              if (r.input==='STALL_DOWNLOAD') {
                await writeFile(path,Buffer.from('partial'));
                return new Promise(()=>{});
              }
              const bytes=r.input==='BAD_AUDIO' ? Buffer.from(png,'base64')
                : r.input==='TRUNCATED_MP3' ? Buffer.from('ffe318c4','hex')
                : audio==='lyria' ? taggedMp3()
                : Buffer.from(audio==='tts'?wav:png,'base64');
              return writeFile(path,bytes);
            },
            cancel:()=>appendFile(join(root,'cancellations.log'),r.input+'\n'),
          }) }];
          return [];
        }));
      }
    }
    async function submit() {
      const input=draft, names=refs.slice();
      await appendFile(join(root,'clicks.jsonl'),JSON.stringify({input,names})+'\n');
      if (closed) return;
      if (input==='DISCONNECT_AFTER_CLICK') { close(); throw new Error('Browser has disconnected'); }
      if (!drawing && !audio && new URL(url).pathname.endsWith('/new_chat')) url=url.replace(/new_chat(?=\?|$)/,'s-'+randomUUID().replaceAll('-',''));
      if (!audio) draft='';
      busy=true; users.push(input);
      const row={text:'partial',done:false,input}; results.push(row);
      if (input==='CUT_AFTER_CLICK') return;
      setTimeout(async()=>{
        if (closed) return;
        const value='preview '+users.length+': '+users.join(' | ');
        if (!drawing && !audio) {
          threads[url]=users.map((u,i)=>[u,i===users.length-1?value:results[i].text]);
          await writeFile(file,JSON.stringify(threads));
        }
        Object.assign(row,{text:value,done:true}); busy=false;
      },60);
    }
    const page={
      url:()=>url, isClosed:()=>closed, bringToFront:()=>{},
      goto(target) {
        url=target; drawing=url.includes('/images/');
        audio=url.includes('/generate-speech')?'tts':url.includes('/new_music')?'lyria':null;
        editor=false; thinking='Low'; menu=false; refs=[]; draft=''; busy=false;
        users=(threads[url]||[]).map(r=>r[0]);
        results=(threads[url]||[]).map(r=>({text:r[1],done:true}));
      },
      locator(selector) {
        return new Locator(()=>({
          '#model':[item(process.env.FIXTURE_WRONG_MODEL==='1'?'Wrong Model':audio==='tts'?'Gemini 3.8 Flash TTS':audio==='lyria'?((process.env.FIXTURE_CLIP_PAGE==='1' || new URL(url).searchParams.get('model')==='lyria-3-clip-preview')?'Lyria 3 Clip Preview':'Lyria 3.5'):drawing?'Nano Banana 3':new URL(url).searchParams.get('model')==='gemini-4-carbon'?'Gemini 4 Carbon':'Gemini 4 Neon')],
          '#thinking':[{text:thinking,click:()=>{menu=true;}}],
          '#prompt':!audio || editor ? [item(draft)] : [], '#open':[{click:()=>{editor=true;}}], '#run':[{click:submit}], '.user':users.map(item),
          '.result':results, '#busy':busy?[item('busy')]:[],
          '#files':drawing?[item('files')]:[], '.attachment':refs.map(item)
        })[selector] || []);
      },
      getByRole(role,{name}) {
        return new Locator(()=>role==='option' && menu ? ['Low','Medium','High','XHigh'].filter(x=>name.test(x)).map(x=>({
          text:x,click:()=>{thinking=x;menu=false},
        })) : []);
      },
      waitForEvent(event) { if (event!=='download') throw new Error('unsupported event'); return new Promise(resolve=>{downloaded=resolve;}); },
      close() { closed=true; pages.delete(page); }
    };
    pages.add(page);
    return page;
  }
  return {newPage,close,isConnected:()=>connected,onDisconnect(callback){onDisconnect=callback;}};
}
