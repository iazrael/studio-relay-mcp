import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { flowPlan, flowRecipe, flowUrl, runFlow } from '../src/flow.mjs';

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
  '<div id="ready"></div><textarea id="text"></textarea><button id="go">Generate</button>'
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
const trimPage=(slider=false)=>'<div id=ready></div><div id=scene>'+clip('a')+clip('b',slider)+'</div>'+
  '<script>window.clicks=0;for(const el of document.querySelectorAll(".clip")) el.querySelector(".save").onclick=()=>{window.clicks++; for(const k of ["start","end"]) el.querySelector(".saved-"+k).textContent=el.querySelector("."+k).value;}</script>';

const enabled = process.env.FLOW_BROWSER_TEST==='1' || Boolean(process.env.FLOW_TEST_CHROMIUM);
const browserTest=(name,fn)=>test(name,{skip:!enabled},fn);
let browser;
before(async ()=>{if(!enabled) return; browser=await chromium.launch({executablePath:process.env.FLOW_TEST_CHROMIUM||undefined,headless:true});});
after(async ()=>{await browser?.close();});
async function scenario(html,kind,input,testFn,customConfig=config){
  const context=await browser.newContext();
  try{
    await context.route(url,route=>route.fulfill({contentType:'text/html',body:html}));
    const page=await context.newPage();await page.goto(url);
    const plan=flowPlan(customConfig,kind,input),r=flowRecipe(customConfig,kind,input,plan),trace=[];
    const run=()=>runFlow({page,r,kind,args:input,plan,stage:s=>trace.push(s),markSubmitted:()=>trace.push('marked'),
      protect:()=>trace.push('protected'),saveVideo:async(card)=>({path:await card.getAttribute('data-id')+'.mp4'}),
      signal:new AbortController().signal});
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
