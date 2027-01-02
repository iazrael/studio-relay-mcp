import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright';
import {createWorkbench} from './workbench-fixture.mjs';
import {decodedMix,mixedVideo} from './playback-mix-evidence.mjs';

const stem='第01期-轨道编辑';
async function fixture(t,shots=[],captions=[]){
  const projects=await mkdtemp(join(tmpdir(),'authoring-ui-')),dir=join(projects,stem,'制作');
  await mkdir(join(dir,'assets'),{recursive:true});
  for(const [file,doc] of [['draft',{shots,captions}],['project',{shots}]])await writeFile(join(dir,file+'.json'),JSON.stringify(doc));
  const before=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_WRITE='1';
  const wb=createWorkbench({projectsRoot:projects,port:0});
  await wb.start();const origin='http://127.0.0.1:'+wb.server.address().port;
  let browser;t.after(async()=>{await browser?.close();await wb.close();await rm(projects,{recursive:true,force:true});if(before===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=before;});
  browser=await chromium.launch();const page=await browser.newPage({viewport:{width:320,height:780},hasTouch:true});
  page.setDefaultTimeout(5000);
  await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  await page.goto(origin+'/storyboard.html?project='+encodeURIComponent(stem)+'#timeline');
  await page.getByRole('button',{name:'草稿预排',exact:true}).click();
  return page;
}
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const add=(p,kind)=>button(p,'添加'+kind).click();
const sheet=p=>p.locator('dialog.timeline-track-sheet');
const apply=async p=>{await button(sheet(p),'应用').click();await sheet(p).waitFor({state:'hidden'});};
function wav(){
  // One second silence, then a steady calibration tone (not a musical sample).
  const samples=16000,b=Buffer.alloc(44+samples,128);
  b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(8000,28);b.writeUInt16LE(1,32);b.writeUInt16LE(8,34);b.write('data',36);b.writeUInt32LE(samples,40);
  for(let i=8000;i<samples;i++)b[44+i]=128+Math.round(100*Math.sin(i*2*Math.PI*250/8000));return b;
}
test('320px：从空项目写字幕和旁白，不消费 TTS；重载草稿可再编辑',async t=>{
  const page=await fixture(t),writes=[],saves=[];page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/narrations'))writes.push(r.url());if(r.method()==='PUT'&&r.url().includes('/storyboard-draft'))saves.push(r.url());});
  await add(page,'字幕');await sheet(page).getByLabel('字幕文本').fill('开场');await sheet(page).getByLabel('位置').selectOption('top');await apply(page);
  await page.locator('.timeline-captions [data-authored-id]').waitFor();
  await add(page,'旁白');await sheet(page).getByText('旁白文稿与生成').click();await sheet(page).getByLabel('旁白文稿',{exact:true}).fill('欢迎来到制作台。');await button(sheet(page),'带入草稿').click();await sheet(page).waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
  const save=button(page,'保存草稿');
  assert.match(await page.locator('#dirty').textContent(),/尚未保存/);
  await page.setViewportSize({width:1440,height:900});
  assert.equal(await save.count(),1);
  await page.setViewportSize({width:320,height:780});
  assert.equal(await save.getAttribute('id'),'save');assert.equal(await save.isVisible(),true);
  assert.ok(await page.locator('#undo').isVisible(),'时间轴也可访问同一全局撤回入口');
  await save.click();await page.waitForFunction(()=>document.querySelector('#dirty').textContent.includes('已落盘版本 1'));
  assert.equal(saves.length,1);assert.equal(await save.isVisible(),true);
  await page.reload();await page.locator('.timeline-captions [data-authored-id]').click();
  assert.equal(await sheet(page).getByLabel('字幕文本').inputValue(),'开场');assert.equal(await sheet(page).getByLabel('位置').inputValue(),'top');
  await button(sheet(page),'关闭').click();await add(page,'旁白');await sheet(page).getByText('旁白文稿与生成').click();
  assert.equal(await sheet(page).getByLabel('旁白文稿',{exact:true}).inputValue(),'欢迎来到制作台。');assert.deepEqual(writes,[]);
});
test('导入实音，波形忠于静音段；两条具有相同素材的重叠音效分别播出，收起停播',async t=>{
  const page=await fixture(t,[{id:'s1',start:0,end:4,duration:4}]);
  await add(page,'音效');
  await sheet(page).locator('input[type=file]').setInputFiles({name:'校准.wav',mimeType:'audio/wav',buffer:wav()});
  await sheet(page).locator('canvas[data-wave-asset]').waitFor();
  const [quiet,loud]=await sheet(page).locator('canvas').evaluate(el=>{const w=el.width,h=el.height,d=el.getContext('2d').getImageData(0,0,w,h).data;
    return [0,w>>1].map(x=>{let n=0;for(let y=0;y<h;y++)for(let i=x;i<x+(w>>1);i++)if(d[4*(y*w+i)+3])n++;return n;});});
  assert.ok(loud>quiet*5,'真实后半段有波形，前半只有基线');
  const id=await sheet(page).getByLabel('音频素材').inputValue();
  await apply(page);await add(page,'音效');await sheet(page).getByLabel('音频素材').selectOption(id);await sheet(page).locator('canvas[data-wave-asset]').waitFor();
  await sheet(page).getByLabel('源入点（秒）').fill('0.3');await sheet(page).getByLabel('增益（dB）').fill('-6');await apply(page);
  assert.equal(await page.locator('.timeline-sfx [data-authored-id]').count(),2);
  assert.equal(await page.locator('.timeline-note--info').count(),0,'独立音效不应显示旧轨说明');
  await page.locator('.timeline-play').click();
  await page.waitForFunction(()=>{const v=document.querySelector('.timeline-preview--continuous video');return v&&!v.paused&&v.currentTime>0;},null,{timeout:30000});
  const mix=await decodedMix(page);
  // The first clip is silent until 1s; the second clip is trimmed by 0.3s
  // and arrives at -6dB from 0.7s. At 1.2s, both physically overlap.
  const quietBand=mix.amplitude(250,.2,.5),early=mix.amplitude(250,.8,.9),overlap=mix.amplitude(250,1.2,1.4);
  assert.ok(quietBand<.0015&&early>.01,`静音区和第二条源入点: ${quietBand}, ${early}`);
  assert.ok(overlap>early*1.4,`两条真实音效应叠加: ${overlap} vs ${early}`);
  await button(page,'缩放与监听').click();await button(page,'轨道监听').click();await button(page,'静音音效轨').click();
  await button(page.getByRole('dialog',{name:'轨道监听'}),'关闭').click();
  const silent=await decodedMix(page);assert.notEqual(silent.url,mix.url);
  assert.ok(silent.amplitude(250,1.2,1.4)<.0015,'音效轨静音后混音不再包含任一音效');
  await button(page,'收起').click();assert.equal(await mixedVideo(page).count(),0);
});
test('拖动在播放头附近吸附，取消不写入；键盘仍可精确设置边界',async t=>{
 const page=await fixture(t,[{id:'s1',start:0,end:5,duration:5}]);await page.setViewportSize({width:1000,height:800});
 await add(page,'字幕');const dlg=sheet(page);
 await dlg.getByLabel('字幕文本').fill('精剪');
 await dlg.getByLabel('开始（秒）').fill('1');await dlg.getByLabel('结束（秒）').fill('3');await apply(page);
 const c=page.locator('.timeline-captions [data-authored-id]');const box=await c.boundingBox();
 const x=box.x+box.width/2,y=box.y+box.height/2;
 // First establish a real pointer capture, then simulate a touch interruption.
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+28,y,{steps:3});
 await c.evaluate(el=>el.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,pointerId:1})));
 await page.mouse.up();if(await dlg.count())await button(dlg,'关闭').click();
 assert.equal(await c.getAttribute('title'),'字幕 1–3 秒');
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-56,y,{steps:6});await page.mouse.up();
 await page.waitForFunction(()=>document.querySelector('.timeline-captions [data-authored-id]')?.title==='字幕 0–2 秒');
 await c.focus();await page.keyboard.press('Enter');await dlg.getByLabel('开始（秒）').fill('0.07');await apply(page);
 assert.equal(await c.getAttribute('title'),'字幕 0.07–2 秒');
});
test('画面裁切和字幕使用同一吸附开关；关闭后保留细调',async t=>{
  const page=await fixture(t,[{id:'s1',start:0,end:5,duration:5}]);await page.setViewportSize({width:1000,height:800});
  await page.getByRole('slider',{name:'播放头'}).focus();await page.keyboard.press('ArrowRight');
  const picture=page.locator('.timeline-picture .timeline-clip').first();
  const trim=async(dx)=>{const h=await picture.locator('.timeline-trim-in').boundingBox();const x=h.x+h.width/2,y=h.y+h.height/2;await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx,y,{steps:6});await page.mouse.up();};
  await trim(56);
  await page.waitForFunction(()=>document.querySelector('.timeline-picture .timeline-clip')?.title==='画面 0–4 秒');
  await button(page,'切点吸附').click();await trim(56);
  assert.equal(await picture.getAttribute('title'),'画面 0–3.07 秒');
});

test('仅存续的旧轨有切点说明：转换独立字幕不留误导性文字',async t=>{
  const page=await fixture(t,[{id:'s1',start:0,end:5,duration:5}],[{shotId:'s1',start:0,end:1,text:'原稿'}]);
  assert.match(await page.locator('.timeline-note--info').textContent(),/镜头绑定字幕随画面移动/);
  await add(page,'字幕');const dlg=sheet(page);
  await dlg.getByLabel('字幕文本').fill('独立字幕');
  await dlg.getByLabel('开始（秒）').fill('1');await dlg.getByLabel('结束（秒）').fill('3');
  await dlg.getByRole('checkbox',{name:/复制原字幕文字和时间/}).check();
  await apply(page);
  assert.equal(await page.locator('.timeline-captions [data-authored-id]').count(),2);
  assert.equal(await page.locator('.timeline-note--info').count(),0);
  assert.equal(await page.getByText(/镜头绑定字幕随画面移动/).count(),0);
});

test('手机时间轴的统一保存保留无效表单，返回字段校验并一次提交',async t=>{
  const page=await fixture(t,[{id:'s1',start:0,end:5,duration:5}]);
  let saves=0;page.on('request',r=>{if(r.method()==='PUT'&&r.url().includes('/storyboard-draft'))saves++;});
  await button(page,'收起').click();
  await page.locator('.sb-shot').click();
  const field=page.locator('#f-duration');
  await field.fill('0');
  assert.match(await page.locator('#dirty').textContent(),/未保存输入/);
  await page.locator('#timeline-open').click();
  assert.ok(await page.locator('#timeline').isVisible());
  const save=button(page,'保存草稿');
  assert.equal(await save.count(),1);
  await save.click();
  await page.locator('#timeline').waitFor({state:'hidden'});
  assert.match(await page.locator('#form-error').textContent(),/目标时长必须是正数/);
  assert.equal(await field.inputValue(),'0');
  await page.waitForFunction(()=>document.activeElement?.id==='f-duration');
  assert.equal(saves,0);
  await field.fill('4.5');
  await save.click();
  await page.waitForFunction(()=>document.querySelector('#dirty').textContent.includes('已落盘版本 1'));
  assert.equal(saves,1);
});

test('移动端选中画面后一键精剪，错误留焦，应用后焦点稳定',async t=>{
 const p=await fixture(t,[{id:'s1',start:0,end:5,duration:5}]);await p.setViewportSize({width:393,height:852});
 const edit=button(p,'精剪画面');await edit.tap();
 const entry=p.getByLabel('入点',{exact:true}),out=p.getByLabel('出点',{exact:true}),apply=button(p,'应用入出点');
 assert.ok(await entry.isVisible());await entry.fill('6');await apply.tap();
 assert.equal(await entry.evaluate(el=>el===document.activeElement),true);
 assert.equal(await entry.getAttribute('aria-invalid'),'true');
 assert.ok(await entry.getAttribute('aria-describedby'));
 await entry.fill('0.2');await apply.tap();
 assert.equal(await apply.evaluate(el=>el===document.activeElement),true);
 assert.equal(await out.inputValue(),'5');assert.match(await p.locator('.timeline-picture .timeline-clip').first().innerText(),/4.8秒/);
 await button(p,'完成').tap();await edit.evaluate(el=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));assert.equal(await edit.evaluate(el=>el===document.activeElement),true);
 await p.setViewportSize({width:1440,height:920});await edit.click();await entry.fill('6');await apply.click();
 assert.equal(await entry.getAttribute('aria-invalid'),'true');await button(p,'完成').click();
});

test('选择音频前仅展示素材入口，读取后可精确调节并展开淡化',async t=>{
 const p=await fixture(t,[{id:'s1',start:0,end:5,duration:5}]);await add(p,'音效');const d=sheet(p);
 assert.equal(await button(d,'应用').isDisabled(),true);
 assert.equal(await d.getByLabel('源出点（秒）').isVisible(),false);
 await d.locator('input[type=file]').setInputFiles({name:'校准.wav',mimeType:'audio/wav',buffer:wav()});
 await d.locator('canvas[data-wave-asset]').waitFor();
 assert.ok(await button(d,'应用').isEnabled());assert.ok(await d.getByLabel('源入点（秒）').isVisible());
 assert.equal(await d.getByLabel('淡入（秒）').isVisible(),false);
 await d.getByText('淡入与淡出',{exact:true}).click();
 await d.getByLabel('淡入（秒）').fill('0.2');await apply(p);
});

test('完整原稿 V0 显式保存只建立一次快照，无更改也可导出',async t=>{
 const p=await fixture(t,[{id:'s1',start:0,end:4,duration:4}]);const saves=[];
 p.on('request',r=>{if(r.method()==='PUT'&&r.url().includes('/storyboard-draft'))saves.push(r.postDataJSON());});
 await p.locator('#save').click();await p.waitForFunction(()=>document.querySelector('#dirty').textContent.includes('已落盘版本 1'),undefined,{timeout:2000});
 assert.equal(saves.length,1);assert.equal(saves[0].baseRevision,0);assert.equal(saves[0].doc.shots[0].duration,4);
 await p.locator('#save').click();assert.equal(saves.length,1);
});
