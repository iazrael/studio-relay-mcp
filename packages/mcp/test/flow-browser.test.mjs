import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { flowPlan, flowRecipe, flowUrl, runFlow } from '../src/flow.mjs';
import { ProviderError } from '../src/errors.mjs';

const url='https://flow.google.com/project/dedicated-test';
const opts=Object.fromEntries(['mode','model','aspect_ratio','duration','outputs','resolution'].map(key=>[key,{type:'select',control:'#'+key}]));
const video={calibrated:true,projectUrl:url,ready:'#ready',blocker:'#blocked',prompt:'#text',run:'#go',
  results:'.result',resultIdAttribute:'data-id',receipt:'.receipt',pending:'.pending',done:'.done',
  download:'.download',resultError:'.failed',options:opts,timeoutMs:2000};
const trim={calibrated:true,projectUrl:url,ready:'#ready',blocker:'#blocked',scene:'#scene',openScene:'#open',
  clips:'.clip',clipIdAttribute:'data-id',start:'.start',end:'.end',save:'.save',
  savedStart:'.saved-start',savedEnd:'.saved-end',trimCommit:'draft',timeoutMs:2000};
const config={flow_video:video,flow_trim:trim};
const args={model:'Omni Flash 1.2',aspect_ratio:'9:16',duration_seconds:10,prompt:'test video'};
const bounds={clip_id:'b',start_seconds:1.5,end_seconds:5};
const select=(key,...values)=>'<select id="'+key+'">'+values.map(v=>'<option>'+v+'</option>').join('')+'</select>';
const videoPage=({wrong=false,missing=false,invalid=false,locked=false,drift=false}={})=>
  '<div id="ready">Ready</div><textarea id="text"></textarea><button id="go">Generate</button>'
  +(locked?'<div id="blocked">Permission denied</div>':'')
  +select('mode','Image','Video')+select('model','Veo 3.1 Lite','Omni Flash 1.2')+select('aspect_ratio','16:9','9:16')
  +select('duration','4',...(invalid?[]:['10']))+select('outputs','2','1')
  +'<section class="result" data-id="old"><span class="receipt">test video</span><span class="done">old clip</span></section>'
  +'<script>window.clicks = 0;'+(drift?"text.oninput=()=>{document.querySelector('#model').selectedIndex=0};":"")
  +'go.onclick=()=>{window.clicks++; window.applied=[mode.value,model.value,document.querySelector("#aspect_ratio").value,duration.value,outputs.value];'
  +(missing?'':"const card=document.createElement('section'); card.className='result'; card.dataset.id='fresh'; card.innerHTML='<span class=receipt></span><span class=done>done</span><button class=download>Download</button>'; card.firstChild.textContent="+(wrong?"'some other prompt'":"text.value")+";document.body.prepend(card);")
  +'}</script>';
const clip=(id,slider=false)=>
  '<div class="clip" data-id="'+id+'"><input class="start" type="'+(slider?'range':'number')+'" min="0" max="8" step="0.5" value="0"><input class="end" type="number" min="0" max="8" step="0.5" value="8"><span class="saved-start">0</span><span class="saved-end">8</span><button class="save">Save</button></div>';
const trimPage=(slider=false)=>'<div id=ready>Ready</div><div id=scene>'+clip('a')+clip('b',slider)+'</div>'+
  '<script>window.clicks=0;for(const el of document.querySelectorAll(".clip")) el.querySelector(".save").onclick=()=>{window.clicks++; for(const k of ["start","end"]) el.querySelector(".saved-"+k).textContent=el.querySelector("."+k).value;}</script>';

const enabled = process.env.FLOW_BROWSER_TEST==='1' || Boolean(process.env.FLOW_TEST_CHROMIUM);
const browserTest=(name,fn)=>{if(process.env.STUDIO_TEST_PROFILE==='unit')return;return test(name,{skip:!enabled},fn);};
let browser;
before(async ()=>{if(!enabled) return; browser=await chromium.launch({executablePath:process.env.FLOW_TEST_CHROMIUM||undefined,headless:true});});
after(async ()=>{await browser?.close();});
async function scenario(html,kind,input,testFn,customConfig=config){
  const context=await browser.newContext();
  try{
    // All requests stay in this fake DOM, including accidental navigation/subresources.
    await context.route('**/*',route=>route.abort());
    await context.route(url,route=>route.fulfill({contentType:'text/html; charset=utf-8',body:html}));
    const page=await context.newPage();await page.goto(url);
    const plan=flowPlan(customConfig,kind,input),r=flowRecipe(customConfig,kind,input,plan),trace=[];
    const run=(extra={})=>runFlow({page,r,kind,args:input,plan,stage:s=>trace.push(s),markSubmitted:()=>trace.push('marked'),
      protect:()=>trace.push('protected'),saveImage:async()=>({path:"fresh.png"}),saveVideo:async(card)=>({path:await card.getAttribute('data-id')+'.mp4'}),
      signal:new AbortController().signal,...extra});
    await testFn({page,run,trace});
  } finally {await context.close();}
}
test('Flow project and settings fail closed before browser work',()=>{
  assert.throws(()=>flowUrl('https://flow.google.com.evil.example/project/x'),/官方网页/);
  assert.throws(()=>flowUrl('https://aistudio.google.com/project/x'),/官方网页/);
  assert.throws(()=>flowPlan({flow_video:{...video,calibrated:false}},'flow_video',args),/未校准/);
  assert.throws(()=>flowPlan(config,'flow_video',{...args,resolution:'720p',duration_seconds:11.5}),/时长/);
  assert.throws(()=>flowRecipe(config,'flow_video',args,{newUrl:url+'1'}),/变更/);
});
browserTest('video applies and reads settings, marks once and identifies newly inserted result',()=>scenario(videoPage(),'flow_video',args,async({page,run,trace})=>{
  assert.deepEqual(await run(),{clip_id:'fresh',model:args.model,path:'fresh.mp4'});
  assert.deepEqual(await page.evaluate(()=>window.applied),['Video',args.model,'9:16','10','1']);
  assert.equal(await page.evaluate(()=>window.clicks),1);
  assert.deepEqual(trace,['prepare','marked','protected','generate','download']);
}));
browserTest('permission blocker prevents submission',()=>scenario(videoPage({locked:true}),'flow_video',args,async({page,run,trace})=>{
  await assert.rejects(run,/已停止/);assert.equal(await page.evaluate(()=>window.clicks),0);assert.ok(!trace.includes('marked'));
}));
browserTest('model drift at input is caught before submission',()=>scenario(videoPage({drift:true}),'flow_video',args,async({page,run,trace})=>{
  await assert.rejects(run,/本轮选项：model/);assert.equal(await page.evaluate(()=>window.clicks),0);assert.ok(!trace.includes('marked'));
}));
browserTest('old result with exact same prompt is not returned after timeout',()=>scenario(videoPage({missing:true}),'flow_video',args,async({page,run,trace})=>{
  await assert.rejects(run,/未确认结果/);assert.equal(await page.evaluate(()=>window.clicks),1);assert.ok(!trace.includes('download'));
}));
browserTest('new result must be attributable to this prompt',()=>scenario(videoPage({wrong:true}),'flow_video',args,async({page,run,trace})=>{
  await assert.rejects(run,/不能与本次请求唯一匹配/);assert.equal(await page.evaluate(()=>window.clicks),1);assert.ok(!trace.includes('download'));
}));
browserTest('trim changes only explicit clip and confirms stored bounds',()=>scenario(trimPage(),'flow_trim',bounds,async({page,run,trace})=>{
  assert.deepEqual(await run(),bounds);
  assert.equal(await page.locator('[data-id=a] .saved-start').innerText(),'0');
  assert.equal(await page.locator('[data-id=a] .saved-end').innerText(),'8');
  assert.equal(await page.evaluate(()=>window.clicks),1);
  assert.deepEqual(await run(),{...bounds,unchanged:true});
  assert.equal(await page.evaluate(()=>window.clicks),1);
  assert.equal(trace.filter(x=>x==='marked').length,1);
}));
browserTest('trim precisely moves a keyboard-readable range handle',()=>scenario(trimPage(true),'flow_trim',bounds,async({page,run})=>{
  assert.deepEqual(await run(),bounds);
  assert.equal(await page.locator('[data-id=b] .saved-start').innerText(),'1.5');
}));
browserTest('trim refuses an unrepresentable slider target without saving',()=>scenario(trimPage(true),'flow_trim',{...bounds,start_seconds:1.1},async({page,run,trace})=>{
  await assert.rejects(run,/无法精确/);assert.equal(await page.evaluate(()=>window.clicks),0);assert.ok(!trace.includes('marked'));
}));

const nativeConfig={
  flow_video:{calibrated:true,ui:'google-flow',projectUrl:url,fps:24,timeoutMs:4000},
  flow_trim:{calibrated:true,ui:'google-flow',projectUrl:url,fps:24,timeoutMs:4000},
};
const nativeArgs={model:'Veo 3.1 - Lite',aspect_ratio:'9:16',duration_seconds:8,resolution:'720p',prompt:'clay hook animation',start_frame:'hook.png'};
const nativeTrimArgs={clip_id:'clip-orig',start_seconds:0,end_seconds:6};
const tinyPng=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082','hex');
const pngData='data:image/png;base64,'+tinyPng.toString('base64');

async function nativeScenario(opts,kind,input,testFn){
  const state={
    clicks:0, splitClicks:0, deleteClicks:0, downloads:0, newScenes:0,
    videos:[{id:'clip-orig',img:pngData+'#orig',prompt:'old prompt',frames:192}],
    scenes:[{id:'scene-orig',title:'Original Scene',clips:[{id:'c0',frames:192}],savedClips:[{id:'c0',frames:192}]}],
    frames:opts.duplicateFrame?[opts.frameName??'job-frame.png']:[],
    model:'Veo 3.1 - Quality', mode:'Video', submode:'Ingredients', aspect:'16:9', outputs:'x2', seconds:5, resolution:'720p',
    agentOn:true, draft:opts.draft??'', hasFrame:Boolean(opts.existingFrame),
  };
  const context=await browser.newContext();
  try{
    await context.route('**/*',route=>route.abort());
    await context.route(url+'**',route=>{
      const reqUrl=new URL(route.request().url());
      const path=reqUrl.pathname;
      const editMatch=path.match(/\/edit\/([^/]+)$/);
      const sceneMatch=path.match(/\/scene\/([^/]+)$/);
      if(editMatch){
        const vid=state.videos.find(v=>v.id===editMatch[1]);
        const resLabel=opts.wrongResolution?'1080p':state.resolution;
        const body=`<!doctype html><html><head><style>flow-grid-tile-container{display:block;min-height:36px;}</style></head><body>
          <div class="prompt-text">${vid?.prompt??''}</div>
          <div class="playback-controls">
            <span class="timecode-label"><span class="timecode-value">00:00:00</span></span>
            <span class="duration-timecode-label"><span class="duration-timecode-value">${fmtTc(vid?.frames??192)}</span></span>
          </div>
          <button aria-label="Download media" id="dl">Download</button>
          <div id="menu" style="display:none">
            <div role="menuitem" id="orig">${resLabel} Original size</div>
          </div>
          <script>
            dl.onclick=()=>{menu.style.display='block';};
            orig.onclick=()=>{fetch('/__api/download',{method:'POST'});};
          </script></body></html>`;
        return route.fulfill({contentType:'text/html; charset=utf-8',body});
      }
      if(sceneMatch){
        const sc=state.scenes.find(s=>s.id===sceneMatch[1]);
        if(opts.reloadReverts && sc.reloaded) sc.clips=[...sc.savedClips];
        sc.reloaded=true;
        const body=`<!doctype html><html><head><style>
          body{margin:0;padding:0;}
          flow-scene-timeline{display:block;position:relative;width:1000px;height:120px;}
          .timeline-background{position:absolute;left:0;top:0;width:1000px;height:120px;z-index:1;}
          .track{position:absolute;left:20px;top:40px;display:flex;height:50px;z-index:2;}
          .split-playhead-button{position:relative;z-index:3;}
          .clip{display:block;height:50px;}
          .clip-body{height:50px;background:#ccc;}
          .clip.selected .clip-body{outline:2px solid blue;}
        </style></head><body>
          <input aria-label="Editable text" value="${sc.title}">
          ${opts.versioned?'<span id="revision">'+(sc.revision??'r1')+'</span>':''}
          <button aria-label="Done editing scene" id="donebtn">Done</button>
          <div class="playback-controls">
            <span class="timecode-label"><span class="timecode-value" id="cur">00:00:00</span></span>
            <span class="duration-timecode-label"><span class="duration-timecode-value" id="dur">00:00:00</span></span>
          </div>
          <flow-scene-timeline>
            <div class="timeline-background" id="ruler"></div>
            <div class="track" id="track"></div>
            <button class="split-playhead-button" aria-label="Split clip" id="split">Split</button>
          </flow-scene-timeline>
          <button aria-label="Download scene" id="dlscene">Download scene</button>
          <div id="ctx" style="display:none"><div role="menuitem" id="del">Delete</div></div>
          <script>
            const fps=24, pxPerFrame=4, skew=${opts.seekSkew?-3:0}, stuck=${Boolean(opts.seekStuck)};
            let clips=${JSON.stringify(sc.clips)}, curFrame=0, selectedIdx=-1, seekCount=0;
            const tc=f=>{const s=Math.floor(f/fps),m=Math.floor(s/60);return String(m).padStart(2,'0')+':'+String(s%60).padStart(2,'0')+':'+String(f%fps).padStart(2,'0');};
            const total=()=>clips.reduce((a,c)=>a+c.frames,0);
            function updateSelection(){
              [...track.children].forEach((el,idx)=>el.classList.toggle('selected',idx===selectedIdx));
            }
            function render(){
              track.innerHTML='';
              clips.forEach((c,i)=>{
                const wrap=document.createElement('div'); wrap.className='clip'+(i===selectedIdx?' selected':'');
                const body=document.createElement('div'); body.className='clip-body'; body.style.width=(c.frames*pxPerFrame)+'px';
                body.onclick=()=>{selectedIdx=i;updateSelection();};
                body.oncontextmenu=e=>{e.preventDefault();selectedIdx=i;updateSelection();ctx.style.display='block';};
                wrap.appendChild(body); track.appendChild(wrap);
              });
              cur.textContent=tc(curFrame);
              dur.textContent=tc(total());
            }
            setTimeout(render,40);
            ruler.onclick=e=>{
              const raw=Math.round((e.clientX-20)/pxPerFrame);
              seekCount++;
              curFrame=stuck?141:Math.max(0,Math.min(total(),raw+(seekCount===1?skew:0)));
              cur.textContent=tc(curFrame);
            };
            split.onclick=async()=>{
              await fetch('/__api/split',{method:'POST'});
              if(clips.length===1 && curFrame>0 && curFrame<clips[0].frames){
                clips=[{id:'p1',frames:curFrame},{id:'p2',frames:clips[0].frames-curFrame}];
                await fetch('/__api/scene/${sc.id}',{method:'POST',body:JSON.stringify(clips)});
                render();
              }
            };
            del.onclick=async()=>{
              await fetch('/__api/delete',{method:'POST'});
              if(selectedIdx>=0){
                clips.splice(selectedIdx,1);
                track.children[selectedIdx]?.remove();
                selectedIdx=-1; ctx.style.display='none';
                cur.textContent=tc(curFrame); dur.textContent=tc(total());
                await fetch('/__api/scene/${sc.id}',{method:'POST',body:JSON.stringify(clips)});
              }
            };
            donebtn.onclick=async()=>{
              await fetch('/__api/done',{method:'POST'});
              location.href='${url}';
            };
            dlscene.onclick=()=>{fetch('/__api/download',{method:'POST'});};
          </script></body></html>`;
        return route.fulfill({contentType:'text/html; charset=utf-8',body});
      }
      const body=`<!doctype html><html><head><style>flow-grid-tile-container{display:block;min-height:36px;}</style></head><body>
        ${opts.blocker?`<div role="dialog">${opts.blocker}</div>`:''}
        <button aria-label="Flow Agent" aria-pressed="${state.agentOn}" id="agent">Agent</button>
        <button aria-label="Add media menu" id="addmedia">Add</button>
        <div class="ProseMirror" contenteditable="true" aria-label="What do you want to create?" id="editor">${state.draft}</div>
        <button id="startbtn">Start</button>
        <button id="endbtn">End</button>
        <div id="chipwrap">${state.hasFrame?`<button aria-label="Image ingredient"><img src="${pngData}"></button>`:''}</div>
        <button aria-label="Settings trigger" id="settings">Video · ${state.resolution} · ${state.seconds}s crop_${state.aspect.replace(':','_')} ${state.outputs}</button>
        <button aria-label="Start generation" id="gen">Generate</button>
        <div id="settings-panel" class="cdk-overlay-pane" style="display:none">
          <button role="radio" aria-checked="true"><span class="toggle-text">Video</span></button>
          <button role="radio" aria-checked="${state.submode==='Ingredients'}"><span class="toggle-text">Ingredients</span></button>
          <button role="radio" aria-checked="${state.submode==='Frames'}"><span class="toggle-text">Frames</span></button>
          <button role="radio" aria-checked="${state.aspect==='16:9'}"><span class="toggle-text">16:9</span></button>
          <button role="radio" aria-checked="${state.aspect==='9:16'}"><span class="toggle-text">9:16</span></button>
          <button role="radio" aria-checked="${state.outputs==='x1'}"><span class="toggle-text">x1</span></button>
          <button role="radio" aria-checked="${state.outputs==='x2'}"><span class="toggle-text">x2</span></button>
          <button aria-label="Select model family" id="modelbtn"><span class="model-select-trigger-content">${state.model} arrow_drop_down</span></button>
          <div id="modelmenu" style="display:none">
            <div role="menuitem">Veo 3.1 - Lite</div>
            <div role="menuitem">Veo 3.1 - Quality</div>
          </div>
          <input type="range" aria-label="Length" min="4" max="10" value="${state.seconds}" id="len">
        </div>
        <div id="picker" class="cdk-overlay-pane" style="display:none">
          <div>Select a frame image</div>
          ${opts.pendingUpload?'<input placeholder="Search assets" oninput="empty.hidden=!this.value"><div id="empty" hidden>No assets found.</div>':''}
          <input type="file" id="filein" style="display:none">
          <button id="upbtn">Upload media</button>
          <div id="optlist">${state.frames.map(n=>`<div role="option" aria-selected="false">${n}</div>`).join('')}</div>
          <button id="addbtn">Add to prompt</button>
        </div>
        <div id="videos">${state.videos.map(v=>`<flow-grid-tile-container data-vid="${v.id}"><flow-video-tile><img src="${v.img}"><button aria-label="More options" class="more">More options</button></flow-video-tile></flow-grid-tile-container>`).join('')}</div>
        <div id="scenes">${state.scenes.map(s=>`<flow-grid-tile-container aria-label="${s.title}" data-sid="${s.id}"><flow-scene-tile>${s.title}</flow-scene-tile></flow-grid-tile-container>`).join('')}</div>
        <div id="tilemenu" style="display:none"><div role="menuitem" id="addscene">Add to scene</div></div>
        <div id="scenemenu" style="display:none"><div role="menuitem" id="newscene">New scene</div></div>
        <script>
          const st={model:${JSON.stringify(state.model)},submode:${JSON.stringify(state.submode)},aspect:${JSON.stringify(state.aspect)},outputs:${JSON.stringify(state.outputs)},seconds:${state.seconds},resolution:${JSON.stringify(state.resolution)}};
          const syncSettings=()=>{
            settings.textContent='Video · '+st.resolution+' · '+st.seconds+'s crop_'+st.aspect.replace(':','_')+' '+st.outputs;
            modelbtn.querySelector('.model-select-trigger-content').textContent=st.model+' arrow_drop_down';
            for(const b of document.querySelectorAll('#settings-panel button[role="radio"]')){
              const t=b.querySelector('.toggle-text').textContent;
              b.setAttribute('aria-checked',String(t==='Video'||t===st.submode||t===st.aspect||t===st.outputs));
            }
          };
          agent.onclick=()=>{agent.setAttribute('aria-pressed',agent.getAttribute('aria-pressed')==='true'?'false':'true');};
          settings.onclick=()=>{document.getElementById('settings-panel').style.display='block';};
          document.addEventListener('keydown',e=>{if(e.key==='Escape'){document.getElementById('settings-panel').style.display='none';picker.style.display='none';}});
          for(const b of document.querySelectorAll('#settings-panel button[role="radio"]')){
            b.onclick=()=>{
              const t=b.querySelector('.toggle-text').textContent;
              if(t==='Frames'||t==='Ingredients') st.submode=t;
              if(t==='9:16'||t==='16:9') st.aspect=t;
              if(t==='x1'||t==='x2') st.outputs=t;
              syncSettings();
            };
          }
          modelbtn.onclick=()=>{modelmenu.style.display='block';};
          for(const m of modelmenu.querySelectorAll('[role="menuitem"]')){
            m.onclick=()=>{st.model=m.textContent;modelmenu.style.display='none';syncSettings();};
          }
          len.onkeydown=e=>{
            if(e.key==='ArrowRight'){e.preventDefault();st.seconds=Math.min(10,st.seconds+1);len.value=st.seconds;syncSettings();}
            if(e.key==='ArrowLeft'){e.preventDefault();st.seconds=Math.max(4,st.seconds-1);len.value=st.seconds;syncSettings();}
          };
          ${opts.drift?`editor.addEventListener('input',()=>{st.model='Veo 3.1 - Quality';syncSettings();});`:''}
          window.__frameSlots=[];
          startbtn.onclick=()=>{window.__frameSlots.push('Start');picker.style.display='block';};
          endbtn.onclick=()=>{window.__frameSlots.push('End');picker.style.display='block';};
          for(const o of optlist.children){
            o.onclick=()=>{for(const x of optlist.children) x.setAttribute('aria-selected','false'); o.setAttribute('aria-selected','true');};
          }
          upbtn.onclick=()=>{filein.click();};
          filein.onchange=()=>{
            const f=filein.files[0]; if(!f) return;
            const opt=document.createElement('div'); opt.setAttribute('role','option'); opt.setAttribute('aria-selected','false'); opt.textContent=f.name;
            opt.onclick=()=>{for(const o of optlist.children) o.setAttribute('aria-selected','false'); opt.setAttribute('aria-selected','true');};
            optlist.appendChild(opt);
            if(${!!opts.pendingUpload}) {
              if(document.querySelector('[placeholder="Search assets"]').value) throw new Error('search filter still active');
              opt.textContent='Uploading '+f.name;
              setTimeout(()=>{opt.textContent=f.name+' Image';},500);
            }
          };
          addbtn.onclick=()=>{
            picker.style.display='none';
            const b=document.createElement('button');
            b.setAttribute('aria-label','Image ingredient');
            b.innerHTML='<img src="${pngData}">';
            chipwrap.appendChild(b);
          };
          gen.onclick=async()=>{
            const p=editor.innerText.trim();
            const res=await fetch('/__api/generate',{method:'POST',body:JSON.stringify({prompt:p})});
            const added=await res.json();
            if(${!!opts.recycled}) videos.replaceChildren();
            if(${JSON.stringify(opts.rejectCard??'')}) {
              const tile=document.createElement('flow-grid-tile-container');
              tile.innerHTML='<flow-video-tile><div class="error-text">'+${JSON.stringify(opts.rejectCard??'')}+'</div></flow-video-tile>';
              videos.prepend(tile);
              return;
            }
            for(const v of added){
              const tile=document.createElement('flow-grid-tile-container'); tile.dataset.vid=v.id;
              tile.innerHTML='<flow-video-tile><img src="'+v.img+'"><span>50%</span></flow-video-tile>';
              tile.ondblclick=()=>{location.href='${url}/edit/'+v.id;};
              videos.prepend(tile);
              setTimeout(()=>{tile.querySelector('span')?.remove();},80);
            }
          };
          for(const tile of videos.querySelectorAll('flow-grid-tile-container')){
            tile.ondblclick=()=>{location.href='${url}/edit/'+tile.dataset.vid;};
            tile.querySelector('.more').onclick=e=>{e.stopPropagation();tilemenu.style.display='block';};
          }
          addscene.onclick=()=>{scenemenu.style.display='block';};
          newscene.onclick=async()=>{
            tilemenu.style.display='none'; scenemenu.style.display='none';
            const res=await fetch('/__api/new-scene',{method:'POST'});
            const sc=await res.json();
            const tile=document.createElement('flow-grid-tile-container');
            tile.setAttribute('aria-label','Creating...'); tile.dataset.sid=sc.id;
            tile.innerHTML='<flow-scene-tile>Creating...</flow-scene-tile>';
            tile.ondblclick=()=>{location.href='${url}/scene/'+sc.id;};
            scenes.prepend(tile);
            setTimeout(()=>{tile.setAttribute('aria-label',sc.title);tile.firstChild.textContent=sc.title;},120);
          };
          for(const tile of scenes.querySelectorAll('flow-grid-tile-container')){
            tile.ondblclick=()=>{location.href='${url}/scene/'+tile.dataset.sid;};
          }
        </script></body></html>`;
      return route.fulfill({contentType:'text/html; charset=utf-8',body});
    });
    await context.route('https://flow.google.com/__api/**',async route=>{
      const p=new URL(route.request().url()).pathname;
      if(p==='/__api/generate'){
        state.clicks++;
        const {prompt}=JSON.parse(route.request().postData()||'{}');
        const created=[{id:'clip-new',img:pngData+'#new',prompt:opts.wrongReceipt?'other prompt':prompt,frames:192}];
        if(opts.extraResult) created.push({id:'clip-extra',img:pngData+'#extra',prompt,frames:192});
        state.videos.unshift(...created);
        return route.fulfill({contentType:'application/json',body:JSON.stringify(created)});
      }
      if(p==='/__api/new-scene'){
        state.newScenes++;
        const sc={id:'scene-copy-'+state.newScenes,title:'Untitled Scene Copy '+state.newScenes,clips:[{id:'c1',frames:192}],savedClips:[{id:'c1',frames:192}]};
        state.scenes.unshift(sc);
        return route.fulfill({contentType:'application/json',body:JSON.stringify(sc)});
      }
      if(p==='/__api/split'){ state.splitClicks++; return route.fulfill({status:200,body:'ok'}); }
      if(p==='/__api/delete'){ state.deleteClicks++; return route.fulfill({status:200,body:'ok'}); }
      if(p==='/__api/done'){ return route.fulfill({status:200,body:'ok'}); }
      if(p==='/__api/download'){ state.downloads++; return route.fulfill({status:200,body:'ok'}); }
      if(p.startsWith('/__api/scene/')){
        const id=p.split('/').pop();
        const sc=state.scenes.find(s=>s.id===id);
        if(sc) sc.clips=JSON.parse(route.request().postData());
        return route.fulfill({status:200,body:'ok'});
      }
      return route.fulfill({status:404});
    });
    const page=await context.newPage();
    await page.goto(url);
    const plan=flowPlan(nativeConfig,kind,input),r=flowRecipe(nativeConfig,kind,input,plan),trace=[];
    const frame=input.start_frame?{name:opts.frameName??'job-frame.png',buffer:tinyPng,mimeType:'image/png'}:undefined;
    const endFrame=input.end_frame?{name:opts.endFrameName??'job-frame-end.png',buffer:tinyPng,mimeType:'image/png'}:undefined;
    const run=(extra={})=>runFlow({
      page,r,kind,args:input,plan,frame,endFrame,...extra,
      stage:s=>trace.push(s),markSubmitted:extra.markSubmitted??(()=>trace.push('marked')),protect:()=>trace.push('protected'),
      saveVideo:extra.saveVideo??(async action=>{await action.click(); return {path:'out.mp4',bytes:1024,format:'mp4'};}),
      signal:new AbortController().signal,
    });
    await testFn({page,run,trace,state});
  } finally {await context.close();}
}
function fmtTc(frames,fps=24){
  const s=Math.floor(frames/fps),m=Math.floor(s/60);
  return String(m).padStart(2,'0')+':'+String(s%60).padStart(2,'0')+':'+String(frames%fps).padStart(2,'0');
}

browserTest('native video uploads start frame, verifies settings once, and downloads Original size',()=>nativeScenario({},'flow_video',nativeArgs,async({run,trace,state})=>{
  const out=await run();
  assert.deepEqual(out,{clip_id:'clip-new',model:nativeArgs.model,path:'out.mp4',bytes:1024,format:'mp4'});
  assert.equal(state.clicks,1); assert.equal(state.downloads,1);
  assert.deepEqual(trace,['prepare','marked','protected','generate','download']);
}));
browserTest('native video uploads both start and end frames and verifies two frame chips before submit',()=>nativeScenario({pendingUpload:true},'flow_video',{...nativeArgs,end_frame:'tail.png'},async({page,run,trace,state})=>{
  let chipsAtSubmit=0, slotsAtSubmit=[];
  const out=await run({markSubmitted:()=>{
    trace.push('marked');
    chipsAtSubmit=page.locator('button[aria-label="Image ingredient"] img').count();
    slotsAtSubmit=page.evaluate(()=>window.__frameSlots);
  }});
  assert.deepEqual(out,{clip_id:'clip-new',model:nativeArgs.model,path:'out.mp4',bytes:1024,format:'mp4'});
  assert.equal(await chipsAtSubmit,2);
  assert.deepEqual(await slotsAtSubmit,['Start','End']);
  assert.equal(state.clicks,1); assert.equal(state.downloads,1);
  assert.deepEqual(trace,['prepare','marked','protected','generate','download']);
}));
browserTest('native video rejects end_frame when editor already holds a frame',()=>nativeScenario({existingFrame:true},'flow_video',{...nativeArgs,start_frame:undefined,end_frame:'tail.png'},async({run,trace,state})=>{
  await assert.rejects(run,/已有尾帧/);
  assert.equal(state.clicks,0); assert.ok(!trace.includes('marked'));
}));

browserTest('native video refuses existing draft, duplicate frame, blocker, and settings drift before submit',async()=>{
  for(const [opts,reason] of [
    [{draft:'leftover'},/已有草稿/],
    [{existingFrame:true},/已有首帧/],
    [{duplicateFrame:true},/同名首帧/],
    [{blocker:'Not enough credits'},/额度提示/],
    [{drift:true},/未确认请求的模型/],
  ]){
    await nativeScenario(opts,'flow_video',nativeArgs,async({run,trace,state})=>{
      await assert.rejects(run,reason);
      assert.equal(state.clicks,0); assert.ok(!trace.includes('marked'));
    });
  }
});

browserTest('native video searches beyond the visible frame list before upload',()=>nativeScenario(
  {duplicateFrame:true},'flow_video',nativeArgs,async({page,run,state})=>{
    await page.locator('#optlist').evaluate(list=>{
      const input=document.createElement('input');
      input.placeholder='Search assets';
      list.before(input);
      list.hidden=true;
      input.oninput=()=>setTimeout(()=>{list.hidden=input.value!=='job-frame.png';},250);
    });
    let uploads=0;
    page.on('filechooser',()=>uploads++);
    await assert.rejects(run,/同名首帧/);
    assert.equal(uploads,0);
    assert.equal(state.clicks,0);
  }));

browserTest('native video never reuploads a pending frame with the same name',()=>nativeScenario(
  {duplicateFrame:true},'flow_video',nativeArgs,async({page,run,state})=>{
    await page.locator('#optlist [role=option]').evaluate(el=>el.prepend('Uploading '));
    let uploads=0;
    page.on('filechooser',()=>uploads++);
    await assert.rejects(run,/正在上传/);
    assert.equal(uploads,0);
    assert.equal(state.clicks,0);
  }));

browserTest('native video recognizes Image subtitle in Uploads and refuses a duplicate filename',()=>nativeScenario(
  {duplicateFrame:true},'flow_video',nativeArgs,async({page,run,state})=>{
    await page.locator('#optlist [role=option]').evaluate(el=>{
      el.innerHTML='<span class="asset-title">job-frame.png</span> <span class="type-subtitle">Image</span>';
    });
    await assert.rejects(run,/同名首帧/);
    assert.equal(state.clicks,0);
  }));

browserTest('native video reuses existing SHA-256 start frame only when content hash matches',async()=>{
  const realSha=createHash('sha256').update(tinyPng).digest('hex')+'.png';
  await nativeScenario({duplicateFrame:true,frameName:realSha},'flow_video',nativeArgs,async({run,state,page})=>{
    await page.locator('#optlist [role=option]').evaluate(el=>el.append(' Image'));
    let filechooserOpened=false;
    page.on('filechooser',()=>{filechooserOpened=true;});
    const out=await run();
    assert.equal(out.clip_id,'clip-new');
    assert.equal(filechooserOpened,false);
    assert.equal(state.clicks,1);
    assert.equal(state.downloads,1);
  });
  const fakeSha='a'.repeat(64)+'.png';
  await nativeScenario({duplicateFrame:true,frameName:fakeSha},'flow_video',nativeArgs,async({run,state})=>{
    await assert.rejects(run,/同名首帧/);
    assert.equal(state.clicks,0);
  });
});

browserTest('native video fast-fails on Veo third-party IP rejection without pausing platform',()=>{
  const rejection="I can't generate the video you requested right now due to interests of third-party content providers. Please edit your prompt and try again. You will be refunded";
  return nativeScenario({rejectCard:rejection},'flow_video',nativeArgs,async({run,state})=>{
    let submittedAt=0;
    await assert.rejects(()=>run({markSubmitted:()=>{submittedAt=Date.now();}}),err=>{
      assert.ok(!(err instanceof ProviderError),'single-shot IP rejection must not pause provider');
      assert.match(err.message,/策略或生成拦截/);
      assert.match(err.message,/third-party content providers/);
      return true;
    });
    assert.ok(submittedAt>0 && Date.now()-submittedAt<5000,'should fail fast after submit instead of waiting full timeout');
    assert.equal(state.clicks,1);
    assert.equal(state.downloads,0);
  });
});

browserTest('native video refuses wrong receipt, multiple results, and mismatched download resolution',async()=>{
  for(const [opts,reason] of [
    [{wrongReceipt:true},/提示词与本轮请求无法唯一匹配/],
    [{extraResult:true},/多个新结果/],
    [{wrongResolution:true},/分辨率与生成设置不一致/],
  ]){
    await nativeScenario(opts,'flow_video',nativeArgs,async({run,trace,state})=>{
      await assert.rejects(run,reason);
      assert.equal(state.clicks,1); assert.equal(state.downloads,0);
    });
  }
});

browserTest('native trim iterates seek from 00:05:21 to exact 00:06:00, splits in copy, reloads and preserves original',()=>nativeScenario({seekSkew:true},'flow_trim',nativeTrimArgs,async({run,trace,state})=>{
  const out=await run({confirmResult:()=>assert.fail('无版本证据不应标记可补取')});
  assert.equal(out.clip_id,'clip-orig');
  assert.equal(out.scene_id,'scene-copy-1');
  assert.equal(out.scene_url,url+'/scene/scene-copy-1');
  assert.equal(out.duration_seconds,6);
  assert.equal(state.splitClicks,1); assert.equal(state.deleteClicks,1); assert.equal(state.downloads,1);
  assert.equal(state.scenes.find(s=>s.id==='scene-orig').clips[0].frames,192);
  assert.deepEqual(trace,['prepare','marked','protected','generate','download']);
}));

browserTest('native trim refuses non-frame target, out-of-range end, unverified playhead seek, and unpersisted reload',async()=>{
  await nativeScenario({},'flow_trim',{...nativeTrimArgs,end_seconds:6.1},async({run,state})=>{
    await assert.rejects(run,/无法精确落在/); assert.equal(state.newScenes,0);
  });
  await nativeScenario({},'flow_trim',{...nativeTrimArgs,end_seconds:10},async({run,state})=>{
    await assert.rejects(run,/超出源视频/); assert.equal(state.newScenes,0);
  });
  await nativeScenario({seekStuck:true},'flow_trim',nativeTrimArgs,async({run,state})=>{
    await assert.rejects(run,/未精确读回目标帧/);
    assert.equal(state.splitClicks,0); assert.equal(state.deleteClicks,0); assert.equal(state.downloads,0);
  });
  await nativeScenario({reloadReverts:true},'flow_trim',nativeTrimArgs,async({run,state})=>{
    await assert.rejects(run,/重开场景后未确认目标裁剪时长/);
    assert.equal(state.downloads,0);
  });
});

browserTest('tracked Flow tolerates recycled tiles and recovers without submitting again',()=>nativeScenario({recycled:true},'flow_video',{...nativeArgs,track_result:true},async({run,state,page})=>{
  let pending,confirmed;
  const original=await run({markSubmitted:v=>pending=v,confirmResult:v=>confirmed=v});
  assert.equal(original.clip_id,'clip-new');
  assert.equal(confirmed.clip_id,'clip-new');
  for(const recovery of [pending,confirmed]){
    await page.goto(url);
    assert.equal((await run({recovery})).clip_id,'clip-new');
  }
  assert.equal(state.clicks,1);
  assert.equal(state.downloads,3);
}));

browserTest('tracked Flow refuses two matching receipts',()=>nativeScenario({extraResult:true},'flow_video',{...nativeArgs,track_result:true},async({run,state})=>{
  await assert.rejects(run,/多个匹配/);
  assert.equal(state.downloads,0);
  assert.equal(state.clicks,1);
}));

browserTest('read-only Flow checks identify a visible asset and reject stale keys',()=>nativeScenario({},'flow_video',nativeArgs,async({page,state})=>{
  const {inspectNative}=await import('../src/flow-native.mjs');
  const r=flowRecipe(nativeConfig,'flow_video',nativeArgs);
  const preflight=await inspectNative(page,r,'flow_preflight');
  assert.equal(preflight.draft,false);
  assert.equal(preflight.agent_enabled,true);
  const {assets}=await inspectNative(page,r,'flow_list_assets');
  assert.equal(assets.length,1);
  await assert.rejects(inspectNative(page,r,'flow_get_asset',{thumbnail_key:'0'.repeat(64)}),/无法唯一定位/);
  const asset=await inspectNative(page,r,'flow_get_asset',assets[0]);
  assert.deepEqual(asset,{clip_id:'clip-orig',prompt:'old prompt'});
  assert.equal(state.clicks,0);
  assert.equal(state.downloads,0);
}));

const imagePage=(duplicate=false)=>`<button aria-label="Flow Agent" aria-pressed="false">Agent</button>
<div class="ProseMirror" aria-label="What do you want to create?" contenteditable></div>
<button aria-label="Settings trigger" onclick="panel.hidden=!panel.hidden">Settings</button>
<div class="cdk-overlay-pane" id="panel" hidden>
${['Image','Video','x1'].map(x=>'<button role="radio" aria-checked="'+(x!=='Video')+'"><span class="toggle-text">'+x+'</span></button>').join('')}
<button aria-label="Aspect ratio: 9:16">9:16</button><span class="model-select-trigger-content">🍌 Nano Banana 3</span></div>
<button aria-label="Add ingredients to the prompt box" onclick="picker.hidden=false">Add</button>
<div class="cdk-overlay-pane" id="picker" hidden><button>Characters</button><input placeholder="Search assets">
${Array(duplicate?2:1).fill('<button role="option" onclick="this.ariaSelected=true"><img width=20 height=20 src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="><span class="asset-title">Ada</span><span class="type-subtitle">Character</span></button>').join('')}
<button onclick="picker.hidden=true;chip.append(picker.querySelector('img').cloneNode())">Add to prompt</button></div>
<button id="chip" aria-label="Ingredient"></button>
<button aria-label="Start generation" onclick="document.querySelector('.ProseMirror').innerText='';chip.replaceChildren();fresh.hidden=false">Go</button>
<flow-image-tile id="fresh" hidden><img data-media-id="fresh" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
<button aria-label="Reuse prompt" onclick="document.querySelector('.ProseMirror').innerText='rain'">Reuse</button>
<button aria-label="More options" onclick="dl.hidden=false">Menu</button></flow-image-tile>
<button role="menuitem" id="dl" hidden>Download</button>`;
const imageArgs={prompt:'rain',character:'Ada',aspect_ratio:'9:16'};
const imageConfig={flow_video:{calibrated:true,ui:'google-flow',projectUrl:url}};
const tabImagePage=(selected=true)=>imagePage()
  .replace('<button>Characters</button>',`<div role="tab" aria-selected="${selected}"><span>Characters</span></div>`)
  .replace('<span class="type-subtitle">Character</span>','');

browserTest('Flow image accepts a loaded portrait under the selected Characters tab',()=>scenario(tabImagePage(),'flow_image',imageArgs,async({run})=>{
  assert.equal((await run()).character,'Ada');
},imageConfig));
browserTest('Flow image verifies the portrait when the picker closes on selection',()=>scenario(
  tabImagePage().replace('this.ariaSelected=true',"picker.hidden=true;chip.append(this.querySelector('img').cloneNode())"),
  'flow_image',imageArgs,async({run})=>{
    assert.equal((await run()).character,'Ada');
  },imageConfig));
browserTest('Flow image rejects closed picker with no attached portrait',()=>scenario(
  tabImagePage().replace('this.ariaSelected=true','picker.hidden=true'),
  'flow_image',imageArgs,async({run,trace})=>{
    await assert.rejects(run,/角色|参考素材/);
    assert.ok(!trace.includes('marked'));
  },imageConfig));
browserTest('Flow image rejects an untyped asset outside Characters',()=>scenario(tabImagePage(false),'flow_image',imageArgs,async({run,trace})=>{
  await assert.rejects(run,/未确认角色分类/);
  assert.ok(!trace.includes('marked'));
},imageConfig));
browserTest('Flow image rejects an unavailable character portrait before selection',()=>scenario(
  tabImagePage().replace(/src="data:image[^"]+"/,'src="data:,"'),'flow_image',imageArgs,async({run,trace})=>{
    await assert.rejects(run,/角色头像尚未加载/);
    assert.ok(!trace.includes('marked'));
  },imageConfig));
browserTest('Flow preflight reuses its own project page and replaces a closed one',()=>scenario(imagePage(),'flow_image',imageArgs,async({page})=>{
  const {Studio}=await import('../src/studio.mjs');
  const context=page.context();
  const studio=new Studio('.',imageConfig,async()=>context);
  await studio.inspectFlow('flow_preflight',{});
  const owned=studio.pages.get('flow:'+url);
  assert.ok(owned && owned!==page && !owned.isClosed());
  await studio.inspectFlow('flow_preflight',{});
  assert.equal(studio.pages.get('flow:'+url),owned);
  await owned.close();
  await studio.inspectFlow('flow_preflight',{});
  assert.notEqual(studio.pages.get('flow:'+url),owned);
  assert.ok(!page.isClosed());
  const beforeList=context.pages().length;
  await studio.inspectFlow('flow_list_assets',{});
  assert.equal(context.pages().length,beforeList);
},imageConfig));
browserTest('Flow image downloads Original size when Download opens a submenu',()=>scenario(
  imagePage().replace(
    `<button role="menuitem" id="dl" hidden>Download</button>`,
    `<button role="menuitem" id="dl" aria-haspopup="menu" hidden onclick="orig.hidden=false">Download</button>
    <button role="menuitem" id="orig" hidden>2K Original size (2K)</button>`
  ),'flow_image',imageArgs,async({run})=>{
    let downloadedId;
    assert.deepEqual(await run({saveImage:async target=>{
      downloadedId=await target.getAttribute('id');
      return {path:'fresh.png'};
    }}),{image_id:'fresh',character:'Ada',model:'Nano Banana 3',path:'fresh.png'});
    assert.equal(downloadedId,'orig');
  },imageConfig));

browserTest('Flow image checks selected character and new image prompt before download',()=>scenario(imagePage(),'flow_image',imageArgs,async({run,trace})=>{
  assert.deepEqual(await run(),{image_id:'fresh',character:'Ada',model:'Nano Banana 3',path:'fresh.png'});
  assert.equal(trace.filter(x=>x==='marked').length,1);
},imageConfig));
browserTest('Flow image keeps hover overlay active when clicking tile action buttons',()=>scenario(
  `<style>
    flow-image-tile:not([hidden]){display:block;position:fixed;top:76px;left:248px;width:148px;height:263px}
    .hover-overlay{visibility:hidden;opacity:0;pointer-events:none}
    flow-image-tile.hovered .hover-overlay{visibility:visible;opacity:1}
    .hover-overlay button{position:absolute;top:12px;pointer-events:auto;width:28px;height:28px}
    .hover-overlay button[aria-label="Reuse prompt"]{right:42px}
    .hover-overlay button[aria-label="More options"]{right:12px}
  </style>`+imagePage()
    .replace(
      `<flow-image-tile id="fresh" hidden>`,
      `<flow-image-tile id="fresh" hidden onmouseenter="this.classList.add('hovered')" onmouseleave="window.__tileLeaves=(window.__tileLeaves||0)+1;this.classList.remove('hovered')">`
    )
    .replace(
      `<button aria-label="Reuse prompt" onclick="document.querySelector('.ProseMirror').innerText='rain'">Reuse</button>\n<button aria-label="More options" onclick="dl.hidden=false">Menu</button>`,
      `<div class="hover-overlay"><button aria-label="Reuse prompt" onclick="document.querySelector('.ProseMirror').innerText='rain'">Reuse</button><button aria-label="More options" onclick="dl.hidden=false">Menu</button></div>`
    ),'flow_image',imageArgs,async({page,run})=>{
    assert.deepEqual(await run(),{image_id:'fresh',character:'Ada',model:'Nano Banana 3',path:'fresh.png'});
    assert.equal(await page.evaluate(()=>window.__tileLeaves||0),0);
  },{flow_video:{...imageConfig.flow_video,timeoutMs:10000}}));
browserTest('Flow image waits for tile action buttons before hovering a new image',()=>scenario(
  // Keep the result card outside the generation controls' layout. Clearing
  // the inline ingredient chip can move a newly visible tile under the
  // existing cursor, causing a mouseenter without an actual hover action.
  `<style>
    #fresh:not([hidden]){display:block;position:fixed;top:180px;left:420px;width:148px;height:263px}
  </style><script>
    window.__revealFresh=()=>{
      fresh.hidden=false;
      setTimeout(()=>{
        const r=document.createElement('button');
        r.setAttribute('aria-label','Reuse prompt');
        r.textContent='Reuse';
        r.onclick=()=>{document.querySelector('.ProseMirror').innerText='rain';};
        const m=document.createElement('button');
        m.setAttribute('aria-label','More options');
        m.textContent='Menu';
        m.onclick=()=>{dl.hidden=false;};
        fresh.append(r,m);
      },1200);
    };
  </script>`+imagePage()
    .replace(`fresh.hidden=false`,`window.__revealFresh()`)
    .replace(
      `<flow-image-tile id="fresh" hidden><img data-media-id="fresh" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">\n<button aria-label="Reuse prompt" onclick="document.querySelector('.ProseMirror').innerText='rain'">Reuse</button>\n<button aria-label="More options" onclick="dl.hidden=false">Menu</button></flow-image-tile>`,
      `<flow-image-tile id="fresh" hidden onmouseenter="if(window.__hoveredReady===undefined)window.__hoveredReady=Boolean(this.querySelector('[aria-label=\\'Reuse prompt\\']'))"><img data-media-id="fresh" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></flow-image-tile>`
    ),'flow_image',imageArgs,async({page,run})=>{
    assert.deepEqual(await run(),{image_id:'fresh',character:'Ada',model:'Nano Banana 3',path:'fresh.png'});
    assert.equal(await page.evaluate(()=>window.__hoveredReady),true);
  },{flow_video:{...imageConfig.flow_video,timeoutMs:10000}}));
browserTest('Flow image closes lingering previous-image menu before typing prompt',()=>scenario(
  `<style>
    .ProseMirror{position:fixed;bottom:16px;left:16px;width:240px;height:40px}
    #prev{position:fixed;top:280px;left:420px}
    #prev-menu:not([hidden]){position:fixed;inset:0;z-index:20;background:rgba(0,0,0,0.4)}
  </style>
  <script>
    window.addEventListener('keydown',e=>{if(e.key==='Escape')document.getElementById('prev-menu').hidden=true;});
  </script>
  <flow-image-tile id="prev"><img data-media-id="prev" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">
  <span style="position:relative"><button aria-label="More options" onmouseenter="this.onmouseenter=null;mask.hidden=false;setTimeout(()=>mask.hidden=true,1800)" onclick="document.getElementById('prev-menu').hidden=false">PrevMenu</button>
  <span id="mask" hidden style="position:absolute;inset:-4px;z-index:10"></span></span></flow-image-tile>
  <div id="prev-menu" hidden><button role="menuitem" onclick="chip.append(document.querySelector('#prev img').cloneNode())">Add to prompt</button></div>`
  +imagePage(),'flow_image',{prompt:'rain',aspect_ratio:'9:16'},async({run})=>{
    assert.deepEqual(await run({plan:{modelId:'Nano Banana 3',previousImage:'prev',timeoutMs:10000}}),
      {image_id:'fresh',model:'Nano Banana 3',path:'fresh.png'});
  },{flow_video:{...imageConfig.flow_video,timeoutMs:10000}}));
browserTest('Flow image retries hover until transition overlay clears and Reuse prompt becomes visible',()=>scenario(
  `<style>
    flow-image-tile:not([hidden]){display:block;position:fixed;top:76px;left:248px;width:148px;height:263px}
    #blur-mask:not([hidden]){position:fixed;top:76px;left:248px;width:148px;height:263px;z-index:10;background:gray}
    .hover-overlay{visibility:hidden}
    flow-image-tile:hover .hover-overlay{visibility:visible}
  </style>
  <script>
    window.__startBlur=()=>{fresh.hidden=false;const m=document.getElementById('blur-mask');m.hidden=false;setTimeout(()=>{m.remove();},2400);};
  </script>
  <div id="blur-mask" hidden></div>`+imagePage()
    .replace(`fresh.hidden=false`,`window.__startBlur()`)
    .replace(
      `<button aria-label="Reuse prompt" onclick="document.querySelector('.ProseMirror').innerText='rain'">Reuse</button>\n<button aria-label="More options" onclick="dl.hidden=false">Menu</button>`,
      `<div class="hover-overlay"><button aria-label="Reuse prompt" onclick="document.querySelector('.ProseMirror').innerText='rain'">Reuse</button><button aria-label="More options" onclick="dl.hidden=false">Menu</button></div>`
    ),'flow_image',imageArgs,async({run})=>{
    assert.deepEqual(await run(),{image_id:'fresh',character:'Ada',model:'Nano Banana 3',path:'fresh.png'});
  },{flow_video:{...imageConfig.flow_video,timeoutMs:10000}}));
browserTest('Flow image refuses duplicate character names before submission',()=>scenario(imagePage(true),'flow_image',imageArgs,async({run,trace})=>{
  await assert.rejects(run,/唯一同名角色/);
  assert.ok(!trace.includes('marked'));
},imageConfig));

browserTest('Flow image does not download an unrelated new image',()=>scenario(imagePage(),'flow_image',{...imageArgs,prompt:'sun'},async({run,trace})=>{
  await assert.rejects(run,/图片提示词/);
  assert.ok(!trace.includes('download'));
},imageConfig));

browserTest('image transfer failure retains one confirmed ID; retry reads only that image without changing drafts',()=>scenario(
  imagePage(),'flow_image',imageArgs,async({page,run,trace})=>{
    let recovery;
    await assert.rejects(run({confirmResult:proof=>{recovery=proof;},saveImage:async()=>{
      assert.equal(recovery?.kind,'flow_image');
      assert.equal(recovery.image_id,'fresh');
      throw new Error('transfer interrupted');
    }}),/transfer interrupted/);
    await page.evaluate(()=>{
      document.querySelector('#dl').hidden=true;
      document.querySelector('.ProseMirror').innerText='existing draft';
      document.querySelector('[aria-label="Start generation"]').remove();
      document.querySelector('[aria-label="Reuse prompt"]').remove();
    });
    const result=await run({recovery});
    assert.equal(result.image_id,'fresh');
    assert.equal(result.character,'Ada');
    assert.equal(await page.locator('.ProseMirror').innerText(),'existing draft');
    assert.equal(trace.filter(x=>x==='marked').length,1);
    await assert.rejects(run({recovery:{...recovery,image_id:'other'}}),/证据不匹配/);
    await page.evaluate(()=>{
      document.querySelector('#dl').hidden=true;
      const tile=document.querySelector('#fresh');
      tile.after(tile.cloneNode(true));
    });
    await assert.rejects(run({recovery}),/唯一确认原图片/);
    assert.equal(trace.filter(x=>x==='download').length,2);
  },imageConfig));

browserTest('trim download recovery checks exact saved revision, not just equal length, and never edits a second scene',()=>nativeScenario(
  {versioned:true},'flow_trim',nativeTrimArgs,async({page,run,trace,state})=>{
    const r={...flowRecipe(nativeConfig,'flow_trim',nativeTrimArgs),sceneRevision:'#revision'};
    let recovery;
    await assert.rejects(run({r,confirmResult:p=>{recovery=p;},saveVideo:async()=>{
      assert.equal(recovery?.kind,'flow_trim');
      assert.equal(recovery.scene_id,'scene-copy-1');
      assert.ok(recovery.revision);
      throw new Error('transfer interrupted');
    }}),/transfer interrupted/);
    const resume=async(overrides={})=>{
      await page.goto(url);
      return run({r,recovery,...overrides});
    };
    assert.equal((await resume()).duration_seconds,6);
    await assert.rejects(resume({recovery:{...recovery,scene_id:'scene-orig'}}),/证据不匹配/);
    await assert.rejects(resume({r:{...r,fps:30}}),/证据不匹配/);
    const scene=state.scenes.find(s=>s.id===recovery.scene_id);
    scene.revision='replacement-same-duration';
    await assert.rejects(resume(),/版本不同/);
    scene.revision='r1';
    scene.clips[0].frames=120;
    await assert.rejects(resume(),/时长已变化/);
    assert.equal(state.newScenes,1);
    assert.equal(state.splitClicks,1);
    assert.equal(state.deleteClicks,1);
    assert.equal(state.downloads,1);
    assert.equal(trace.filter(x=>x==='marked').length,1);
  }));

browserTest('image attribution survives interruption before clearing Reuse prompt',()=>scenario(
  imagePage(),'flow_image',imageArgs,async({page,run,trace})=>{
    let recovery;
    await assert.rejects(run({confirmResult:proof=>{
      recovery=JSON.parse(JSON.stringify(proof));
      throw new Error('stopped after durable receipt');
    }}),/durable receipt/);
    assert.equal(recovery.image_id,'fresh');
    const editor=page.locator('.ProseMirror');
    assert.equal(await editor.innerText(),imageArgs.prompt);
    assert.equal((await run({recovery})).image_id,'fresh');
    assert.equal(await editor.innerText(),imageArgs.prompt);
    assert.equal(trace.filter(x=>x==='marked').length,1);
    assert.equal(trace.filter(x=>x==='download').length,1);
  },imageConfig));

for(const transient of [true,false]) browserTest('Flow 列表暂时缺卡后'+(transient?'恢复原集合只提交一次':'未恢复就停止'),()=>nativeScenario({},'flow_video',nativeArgs,async({page,run,state})=>{
  await page.evaluate(restore=>{
    document.querySelector('.ProseMirror').addEventListener('input',()=>{
      const tile=document.querySelector('#videos flow-grid-tile-container');
      tile.style.display='none';
      if(restore) setTimeout(()=>tile.style.removeProperty('display'),900);
    },{once:true});
  },transient);
  if(transient) await run();
  else await assert.rejects(run(),/结果列表已变化/);
  assert.equal(state.clicks,transient?1:0);
}));

browserTest('Flow 视口外虚拟滚动缓冲行增减旧卡不阻断提交且不误选为新结果',()=>nativeScenario({},'flow_video',{...nativeArgs,track_result:true},async({page,run,state})=>{
  await page.evaluate(img=>{
    const mountOffscreen=suffix=>{
      const tile=document.createElement('flow-grid-tile-container');
      tile.style.cssText='position:fixed;top:2400px;left:0;width:120px;height:180px;';
      tile.dataset.vid='clip-offscreen-'+suffix;
      tile.innerHTML='<flow-video-tile><img src="'+img+'#offscreen-'+suffix+'"><span>play_circle</span></flow-video-tile>';
      document.querySelector('#videos').appendChild(tile);
    };
    document.querySelector('.ProseMirror').addEventListener('input',()=>mountOffscreen('before'),{once:true});
    document.querySelector('button[aria-label="Start generation"]').addEventListener('click',()=>mountOffscreen('after'),{once:true});
  },pngData);
  const out=await run();
  assert.equal(out.clip_id,'clip-new');
  assert.equal(state.clicks,1);
  assert.equal(state.downloads,1);
}));

browserTest('Flow 视频卡悬停切换为预览 video 标签时仍保持同一资产身份',()=>nativeScenario({},'flow_video',nativeArgs,async({page,run,state})=>{
  await page.evaluate(()=>{
    document.querySelector('.ProseMirror').addEventListener('input',()=>{
      const tile=document.querySelector('#videos flow-video-tile');
      const img=tile?.querySelector('img');
      if(!img) return;
      const base=img.getAttribute('src');
      const video=document.createElement('video');
      video.setAttribute('src',base+'=mm,22,15');
      img.replaceWith(video);
    },{once:true});
  });
  const out=await run();
  assert.equal(out.clip_id,'clip-new');
  assert.equal(state.clicks,1);
  assert.equal(state.downloads,1);
}));

// ProseMirror renders a line as <p>, an empty line as <p><br>, and a line-end space as nbsp.
const typeAsProseMirror=(editor,value)=>{
  editor.addEventListener('input',()=>{
    editor.replaceChildren(...value.split('\n').map(line=>{
      const p=document.createElement('p');
      p.append(line ? line.replace(/ $/,'\u00a0') : document.createElement('br'));
      return p;
    }));
  },{once:true});
};

browserTest('native video prompt readback ignores whitespace differences and rejects changed wording',async()=>{
  const prompt='Opening  shot\n\nAt 1 s: lower hand.\nHold still.';
  // 空行被去掉、连续空格被折叠、行尾空格变成 nbsp：措辞未变，应当放行。
  const collapsed='Opening shot\nAt 1 s: lower hand. \nHold still.';
  for(const [value,error] of [[prompt,/verified before click/],[collapsed,/verified before click/],
    [prompt.replace('lower','raise'),/提示词未通过读回/],[prompt.replace('\nHold still.',''),/提示词未通过读回/]]) {
    await nativeScenario({},'flow_video',{...nativeArgs,prompt},async({page,run,state})=>{
      await page.locator('#editor').evaluate(typeAsProseMirror,value);
      await assert.rejects(run({markSubmitted(){throw new Error('verified before click');}}),error);
      assert.equal(state.clicks,0);
    });
  }
});

browserTest('native video readback judges wording, not the editor DOM shape',()=>nativeScenario(
  {},'flow_video',{...nativeArgs,prompt:'A\n\nB'},async({page,run,state})=>{
    await page.locator('#editor').evaluate(editor=>{
      editor.addEventListener('input',()=>{editor.innerHTML='<div><p>A</p><p>B</p></div>';},{once:true});
    });
    await assert.rejects(run({markSubmitted(){throw new Error('verified before click');}}),/verified before click/);
    assert.equal(state.clicks,0);
  }));

browserTest('Flow image accepts prompt wording across whitespace differences',()=>scenario(
  imagePage().replace("innerText='rain'","innerText='rain  now'"),'flow_image',{...imageArgs,prompt:'rain\nnow'},async({run})=>{
    assert.deepEqual(await run(),{image_id:'fresh',character:'Ada',model:'Nano Banana 3',path:'fresh.png'});
  },imageConfig));

browserTest('Flow recovery to /edit/<clip_id> preserves projectUrl query params such as ?hl=en',async()=>{
  const hlProjectUrl=url+'?hl=en';
  const hlConfig={
    flow_video:{...nativeConfig.flow_video,projectUrl:hlProjectUrl},
    flow_trim:{...nativeConfig.flow_trim,projectUrl:hlProjectUrl},
  };
  const context=await browser.newContext();
  try{
    await context.route('**/project/**',route=>{
      const reqUrl=new URL(route.request().url());
      const editMatch=reqUrl.pathname.match(/\/edit\/([^/]+)$/);
      if(editMatch){
        const isEn=reqUrl.searchParams.get('hl')==='en';
        const dlAria=isEn?'Download media':'下载媒体内容';
        const menuText=isEn?'720p Original size':'720p 原始尺寸';
        return route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><html><body>
          <div class="prompt-text">clay hook animation [reference tag-hl, do not display]</div>
          <button aria-label="${dlAria}" id="dl">Download</button>
          <div id="menu" style="display:none"><div role="menuitem" id="orig">${menuText}</div></div>
          <script>dl.onclick=()=>{menu.style.display='block';};</script>
        </body></html>`});
      }
      return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><html><body>project</body></html>'});
    });
    const page=await context.newPage();
    await page.goto(hlProjectUrl);
    const input={...nativeArgs,track_result:true};
    const plan=flowPlan(hlConfig,'flow_video',input),r=flowRecipe(hlConfig,'flow_video',input,plan);
    const out=await runFlow({
      page,r,kind:'flow_video',args:input,plan,
      stage:()=>{},markSubmitted:()=>{},protect:()=>{},
      saveVideo:async action=>{await action.click();return {path:'recovered.mp4'};},
      signal:new AbortController().signal,
      recovery:{clip_id:'clip-hl',resolution:'720p',tag:'tag-hl',before:[]},
    });
    assert.deepEqual(out,{clip_id:'clip-hl',model:input.model,path:'recovered.mp4'});
    assert.equal(page.url(),url+'/edit/clip-hl?hl=en');
  } finally {await context.close();}
});
