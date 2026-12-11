// In-process Playwright double for testing the MCP/job contracts when no browser binary is available.
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { png } from './fixture.mjs';

export async function launchDouble(root) {
  const file=join(root,'fixture-turns.json');
  const threads=JSON.parse(await readFile(file,'utf8').catch(e=>e.code==='ENOENT'?'{}':Promise.reject(e)));
  const pages=new Set();
  function newPage() {
    let url='about:blank', closed=false, busy=false, draft='', refs=[], users=[], results=[], drawing=false, downloaded;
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
          if (selector==='a.download' && r.done) return [{ click:()=>downloaded({saveAs:path=>writeFile(path,Buffer.from(png,'base64'))}) }];
          return [];
        }));
      }
    }
    async function submit() {
      const input=draft, names=refs.slice();
      await appendFile(join(root,'clicks.jsonl'),JSON.stringify({input,names})+'\n');
      if (closed) return;
      if (!drawing && url.endsWith('/new_chat')) url=url.replace(/new_chat$/,'s-'+randomUUID().replaceAll('-',''));
      draft=''; busy=true; users.push(input);
      const row={text:'partial',done:false}; results.push(row);
      if (input==='CUT_AFTER_CLICK') return;
      setTimeout(async()=>{
        if (closed) return;
        const value='preview '+users.length+': '+users.join(' | ');
        if (!drawing) {
          threads[url]=users.map((u,i)=>[u,i===users.length-1?value:results[i].text]);
          await writeFile(file,JSON.stringify(threads));
        }
        Object.assign(row,{text:value,done:true}); busy=false;
      },60);
    }
    const page={
      url:()=>url, isClosed:()=>closed, bringToFront:()=>{},
      goto(target) {
        url=target; drawing=url.includes('/images/'); refs=[]; draft=''; busy=false;
        users=(threads[url]||[]).map(r=>r[0]);
        results=(threads[url]||[]).map(r=>({text:r[1],done:true}));
      },
      locator(selector) {
        return new Locator(()=>({
          '#model':[item(process.env.FIXTURE_WRONG_MODEL==='1'?'Wrong Model':drawing?'Nano Banana 3':'Gemini 4 Carbon')],
          '#prompt':[item(draft)], '#run':[{click:submit}], '.user':users.map(item),
          '.result':results, '#busy':busy?[item('busy')]:[],
          '#files':drawing?[item('files')]:[], '.attachment':refs.map(item)
        })[selector] || []);
      },
      waitForEvent(event) { if (event!=='download') throw new Error('unsupported event'); return new Promise(resolve=>{downloaded=resolve;}); },
      close() { closed=true; pages.delete(page); }
    };
    pages.add(page);
    return page;
  }
  return {newPage,close(){for(const page of pages)page.close();}};
}
