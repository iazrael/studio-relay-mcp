import { Studio } from '../src/studio.mjs';
import { chromium } from 'playwright';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';

// 模拟页面无需等待真实提交间隔。
Studio.submitIntervalMs=0;

export const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN6cAAAAASUVORK5CYII=';
export const wav='UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
// Complete mono MP3 frames without embedded tags (generated silence).
const mp3='//NExAAAAANIAAAAAExBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExFMAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKYAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMu//NExKwAAANIAAAAADEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NExKwAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NExKwAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV';
const ui={
  calibrated:true,model:'#model',prompt:'#prompt',run:'#run',users:'.user',
  results:'.result',done:'.done',output:'.output',busy:'#busy',blocker:'#wall'
};
const origin='https://aistudio.google.com';
const audio={...ui,opener:'#open',download:'a.download'};
export const config={timeoutMs:9000,
  discuss:{...ui,newUrl:origin+'/prompts/new_chat',sessionPath:'^/prompts/s-[a-z0-9]+$'},
  draw:{...ui,newUrl:origin+'/images/new',download:'a.download',imageViewer:{image:'img',dialog:'#viewer',download:'#viewer-download',close:'#viewer-close'},fileInput:'#files',attachments:'.attachment',attachmentsBusy:'.attachment-loading',resultError:'.model-error'},
  tts:{...audio,newUrl:origin+'/generate-speech'},
  lyria:{...audio,newUrl:origin+'/new_music'}
};
export function taggedMp3() {
  // AI Studio's MP3 files can have several kilobytes of ID3 metadata before the first frame.
  return Buffer.concat([
    Buffer.from([73,68,51,3,0,0,0,0,64,0]),
    Buffer.alloc(8192),
    Buffer.from(mp3,'base64')
  ]);
}
function audioHtml(kind,modelId) {
  const speech=kind==='tts';
  const name=speech?'Gemini 3.8 Flash TTS':modelId==='lyria-3-clip-preview'?'Lyria 3 Clip Preview':'Lyria 3.5';
  const speechBytes=Buffer.concat([Buffer.from(wav,'base64').subarray(0,44),Buffer.alloc(1600,128)]);
  speechBytes.writeUInt32LE(speechBytes.length-8,4);
  speechBytes.writeUInt32LE(speechBytes.length-44,40);
  const media=speech?'audio/wav;base64,'+speechBytes.toString('base64'):'audio/mpeg;base64,'+taggedMp3().toString('base64');
  return `<!doctype html><meta charset="utf-8">
<div id="model">${name}</div>
<button id="open">Open editor</button>
<section id="editor" hidden>
  <textarea id="prompt"></textarea><button id="run">Generate</button>
</section>
<div id="busy" hidden>Generating</div><div id="outputs"></div>
<script>
const q=selector=>document.querySelector(selector);
q('#open').onclick=()=>{q('#editor').hidden=false; q('#open').hidden=true;};
const page=crypto.randomUUID();
let serial=0;
async function submit(method) {
  const input=q('#prompt').value;
  q('#busy').hidden=false;
  await window.recordClick({input,names:[],page,method});
  const box=document.createElement('div');
  box.className='result';
  const player=document.createElement('audio');
  player.src=input==='STREAMING_AUDIO'?'data:audio/wav;base64,${wav}':'data:${media}#'+(++serial);
  const link=document.createElement('a');
  link.className='done download';
  link.textContent='Download';
  link.href=input==='BAD_AUDIO'?'data:image/png;base64,${png}':player.src;
  link.download=${JSON.stringify(speech?'result.wav':'result.mp3')};
  box.append(player,link);
  q('#outputs').append(box);
  if (input==='STREAMING_AUDIO') {
    await new Promise(resolve=>setTimeout(resolve,400));
    player.src='data:${media}#'+(++serial);
    link.href=player.src;
  }
  q('#busy').hidden=true;
}
if (${speech}) q('#prompt').addEventListener('keydown',event=>{
  if (event.key!=='Enter' || !event.${process.platform==='darwin'?'metaKey':'ctrlKey'} || event.repeat || q('#run').disabled) return;
  event.preventDefault();
  void submit('shortcut');
});
q('#run').onclick=()=>submit('button');
</script>`;
}
function html(draw,wrong,neon,modelId) { return `<!doctype html>
<meta charset="utf-8"><title>Local UI fixture</title>
<style>
  .image-result { width: 240px; margin-left: 260px; }
  .image-result .download { pointer-events: none; }
  .image-result:hover .download { pointer-events: auto; }
</style>
<div id="model">${wrong?'Wrong Model':draw?'Nano Banana 3':modelId==='gemini-4-carbon'?'Gemini 4 Carbon':'Gemini 4 Neon'}</div>
${neon&&!draw?'<button id="thinking">Low</button><button role="option" hidden>High</button><button role="option" hidden>Medium</button><button role="option" hidden>Low</button><button role="option" hidden>XHigh</button>':''}
<div id="history"></div><textarea id="prompt"></textarea>
${draw?'<input type="file" id="files" multiple><div id="attached"></div>':''}
<button id="run">Run</button><div id="busy" hidden>Generating</div>
<script>
const page=crypto.randomUUID();
const draw=${draw};
const neon=${neon};
const q=s=>document.querySelector(s),el=(tag,cls,value)=>{
  const n=document.createElement(tag); n.className=cls; n.textContent=value; return n;
};
const history=q('#history'), busy=q('#busy'), run=q('#run'), prompt=q('#prompt');
const files=q('#files');
const thinking=q('#thinking'), options=[...document.querySelectorAll('[role=option]')];
if (thinking) {
  thinking.onclick=()=>{ options.forEach(o=>o.hidden=false); };
  for (const option of options) option.onclick=()=>{ thinking.textContent=option.textContent; options.forEach(o=>o.hidden=true); };
}
if (files) files.onchange=()=>q('#attached').replaceChildren(...Array.from(files.files).map(f=>el('span','attachment',f.name)));
let turns=JSON.parse(localStorage.getItem(location.pathname)||'[]');
const resultView=(message)=>{
  const box=el('div','result','');
  const body=el('div','output',message);
  box.append(body);
  return {box,body};
};
for (const pair of turns) {
 history.append(el('div','user',pair[0]));
 const {box}=resultView(pair[1]);
 box.append(el('button','done','Copy'));
 history.append(box);
}
prompt.addEventListener('keydown',event=>{
  if (event.key!=='Enter' || !event.${process.platform==='darwin'?'metaKey':'ctrlKey'} || event.repeat || run.disabled) return;
  event.preventDefault();
  run.click();
});
run.onclick=async()=>{
  const input=prompt.value, names=files?Array.from(files.files).map(f=>f.name):[];
  if (!input) return;
  await window.recordClick({input,names,page});
  prompt.value='';
  if (files) { files.value=''; q('#attached').replaceChildren(); }
  if (!draw && (!neon || input==='写一份两人份的柠檬意面食谱') && location.pathname.endsWith('/new_chat')) window.history.pushState(null,'','/prompts/s-'+crypto.randomUUID().replaceAll('-','')+location.search);
  history.append(el('div','user',input));
  busy.hidden=false; run.disabled=true;
  const {box,body}=resultView('partial');
  if (thinking) history.append(el('div','result thought','Thinking activity'));
  history.append(box);
  if (input==='CUT_AFTER_CLICK') return;
  setTimeout(()=>{
    if (input==='帮我整理阳台薄荷的夏季养护要点') {
      box.append(el('div','model-error','Permission denied'));
      busy.hidden=true; run.disabled=false;
      return;
    }
    const answer='preview '+(turns.length+1)+': '+[...turns.map(t=>t[0]),input].join(' | ');
    body.textContent=answer;
    if (draw) {
      box.classList.add('image-result');
      const image=el('img','','');
      image.src='data:image/png;base64,${png}';
      image.width=48;
      image.height=48;
      const download=el('a','download done','Download');
      download.href='data:image/png;base64,${png}'; download.download='original.png';
      box.append(image,download);
      image.onclick=()=>{
        const viewer=el('div','','');
        viewer.id='viewer';
        const save=el('a','','Download');
        save.id='viewer-download'; save.href=download.href; save.download=download.download;
        const close=el('button','','Close');
        close.id='viewer-close'; close.onclick=()=>viewer.remove();
        viewer.append(save,close);
        document.body.append(viewer);
      };
    } else {
      if (neon && location.pathname.endsWith('/new_chat')) {
        const dialog=el('mat-dialog-container','','Save your conversations in Google Drive');
        const cancel=el('button','','Cancel and use Temporary chat');
        cancel.onclick=()=>dialog.remove();
        dialog.append(cancel,el('button','','Enable Google Drive'));
        document.body.append(dialog);
      }
      box.append(el('button','done','Copy'));
      turns.push([input,answer]);
      if (!location.pathname.endsWith('/new_chat')) localStorage.setItem(location.pathname,JSON.stringify(turns));
    }
    busy.hidden=true; run.disabled=false;
  },350);
};
</script>`; }
export async function launchFixture(root) {
  const context=await chromium.launchPersistentContext(join(root,'fixture-chrome'),{
    headless:true,acceptDownloads:true,handleSIGINT:false,handleSIGTERM:false,
    ...(process.env.TEST_CHROMIUM?{executablePath:process.env.TEST_CHROMIUM}:{})
  });
  await context.exposeBinding('recordClick',(_source,data)=>appendFile(join(root,'clicks.jsonl'),JSON.stringify(data)+'\n'));
  // No fallback to the internet if a local HTML fixture navigates off-origin.
  await context.route('**/*',route=>route.abort());
  await context.route(origin+'/**',async route=>{
    const url=new URL(route.request().url());
    if (!route.request().isNavigationRequest()) return route.abort();
    const kind=url.pathname==='/generate-speech'?'tts':url.pathname==='/new_music'?'lyria':null;
    await route.fulfill({status:200,contentType:'text/html; charset=utf-8',
      body:kind?audioHtml(kind,url.searchParams.get('model')):html(url.pathname.startsWith('/images'),process.env.FIXTURE_WRONG_MODEL==='1',process.env.FIXTURE_NEON==='1',url.searchParams.get('model'))});
  });
  return context;
}
