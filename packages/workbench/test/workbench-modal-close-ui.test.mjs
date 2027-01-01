import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {mockMcp,makeRecord} from './mcp-fixture.mjs';
import {createWorkbench as realWorkbench} from '../server/workbench.mjs';
import {offlineMcp as disconnectedMcp} from './mcp-fixture.mjs';
const createWorkbench=options=>realWorkbench({mcp:disconnectedMcp,...options});

// A complete local user journey, without an executor or external model.
// The tiny PCM fixture is silence, not music. Two projects keep desktop
// and mobile editing state independent.
function silentWav(){
  const b=Buffer.alloc(44+8000,128);
  b.write('RIFF',0);b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
  b.writeUInt32LE(8000,24);b.writeUInt32LE(8000,28);b.writeUInt16LE(1,32);
  b.writeUInt16LE(8,34);b.write('data',36);b.writeUInt32LE(8000,40);return b;
}
test('真实制作台弹层：纯关闭图标一致且44px命中，不改变取消、保存、筛选和键盘路径',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'workbench-modal-close-')));
  const projects=join(dir,'projects'),studio=join(dir,'studio');
  const img=await readFile(new URL('../../../examples/demo/jiangnan-portrait.jpg',import.meta.url));
  const names=['第01期-手机验收','第02期-桌面验收'];
  for(const name of names){
    const base=join(projects,name,'制作');await mkdir(join(base,'assets'),{recursive:true});
    for(const f of ['project','production','draft'])await writeFile(join(base,f+'.json'),JSON.stringify({shots:[],captions:[]}));
    await writeFile(join(base,'assets','portrait.jpg'),img);
    await writeFile(join(base,'assets','silence.wav'),silentWav());
  }
  await mkdir(join(studio,'outputs'),{recursive:true});await mkdir(join(studio,'inputs'));
  const output=join(studio,'outputs','task.jpg');await writeFile(output,img);
  const row=makeRecord('close-fixture','draw',{request_id:'close-fixture',prompt:'本机测试'},'complete',{path:output,bytes:img.length,sha256:createHash('sha256').update(img).digest('hex')});
  const rows=new Map([[row.id,row]]);
  const before=process.env.STUDIO_WORKBENCH_WRITE;process.env.STUDIO_WORKBENCH_WRITE='1';
  const wb=createWorkbench({projectsRoot:projects,mcp:mockMcp(()=>({rows,root:studio})),host:'127.0.0.1',port:0});
  if(before===undefined)delete process.env.STUDIO_WORKBENCH_WRITE;else process.env.STUDIO_WORKBENCH_WRITE=before;
  let browser;
  t.after(async()=>{try{await browser?.close();await wb.close();}finally{await rm(dir,{recursive:true,force:true});}});
  await wb.start();const origin='http://127.0.0.1:'+wb.server.address().port;
  browser=await chromium.launch();
  const out=process.env.WORKBENCH_CLOSE_CAPTURE;
  if(out)await mkdir(out,{recursive:true});
  for(const [i,width,height] of [[0,393,852],[1,1440,900]]){
    const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:i?1:3,isMobile:!i,hasTouch:!i});
    page.setDefaultTimeout(8000);
    const unexpected=[];await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():(unexpected.push(route.request().url()),route.abort()));
    const btn=(container,name)=>container.getByRole('button',{name,exact:true});
    const snap=async (name,control)=>{
      await control.waitFor();await control.scrollIntoViewIfNeeded();
      const actual=await control.evaluate(b=>{
        const r=b.getBoundingClientRect(),s=getComputedStyle(b),glyph=getComputedStyle(b,'::before');
        const hit=(x,y)=>b.contains(document.elementFromPoint(x,y));
        const corners=[[r.left+3,r.top+3],[r.right-3,r.top+3],[r.left+3,r.bottom-3],[r.right-3,r.bottom-3]];
        return {width:r.width,height:r.height,label:b.getAttribute('aria-label'),title:b.getAttribute('title'),text:b.textContent.trim(),glyph:b.dataset.glyph,visibleGlyph:glyph.maskImage!=='none'&&glyph.width!=='0px',hit:corners.every(([x,y])=>hit(x,y)),color:s.color,radius:s.borderRadius};
      });
      if(out)await page.screenshot({path:join(out,name+'-'+width+'.png'),animations:'disabled',scale:'device'});
      assert.equal(actual.text,'',name+' 无多余关闭文字');
      assert.ok(actual.label&&actual.title&&actual.glyph==='close'&&actual.visibleGlyph,name+' 可访问名称和X图标');
      assert.ok(actual.width>=44&&actual.height>=44&&actual.hit,name+' 44×44可点击四角 '+JSON.stringify(actual));
      const contrast=await control.evaluate(b=>{
        const rgb=value=>value.match(/[\d.]+/g).map(Number).slice(0,3);
        const lum=values=>values.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
        const foreground=rgb(getComputedStyle(b,'::before').backgroundColor),tint=rgb(getComputedStyle(b,'::after').backgroundColor);
        const l1=lum(foreground),l2=lum(tint);
        return (Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05);
      });
      assert.ok(contrast>=3,name+' 图标与浅衬底有可辨对比');
    };
    const close=async(name,dialog,label='关闭')=>{
      const control=btn(dialog,label);await snap(name,control);
      if(i){
        await control.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');
        assert.ok(await control.evaluate(e=>document.activeElement===e&&e.matches(':focus-visible')&&getComputedStyle(e).outlineStyle==='solid'));
        if(out&&name==='render-jobs')await page.screenshot({path:join(out,'keyboard-focus-'+width+'.png'),animations:'disabled'});
        await page.keyboard.press('Enter');
      }
      else await control.tap({position:{x:5,y:5}});
      await dialog.waitFor({state:'hidden'});
    };
    try{
      await page.goto(origin+'/');await btn(page,names[i]).click();await page.locator('#stage .card').first().waitFor();
      if(!i){
        await btn(page,'搜索与筛选').tap();const f=page.locator('#asset-filter-dialog');
        await f.locator('#kind-filter [data-kind=image]').tap();
        assert.equal(await f.locator('#kind-filter [data-kind=image]').getAttribute('aria-pressed'),'true');
        assert.equal(await page.locator('#stage .card').count(),1,'筛选实时生效而非关闭时提交');
        await close('asset-filter',f,'完成筛选');
        assert.equal(await page.locator('#asset-filter-toggle').evaluate(e=>e===document.activeElement),true);
        await btn(page,'搜索与筛选').tap();assert.equal(await f.locator('#kind-filter [data-kind=image]').getAttribute('aria-pressed'),'true');await btn(f,'完成筛选').tap();
        await btn(page,'更多项目操作').tap();await close('project-more',page.locator('#project-more-dialog'),'关闭更多项目操作');
      }
      await page.locator('#stage .card').filter({hasText:'portrait.jpg'}).click();await page.locator('#preview img').waitFor();
      await btn(page,'放大查看').click();await close('asset-lightbox',page.locator('#lightbox'),'关闭放大图');
      await page.goto(origin+'/tasks.html');await page.locator('.task-row[data-id="close-fixture"]').waitFor();
      if(!i){
        await btn(page,'任务筛选').tap();const f=page.locator('#task-filter-dialog');
        await f.locator('#state-filter [data-class=done]').tap();
        assert.equal(await f.locator('#state-filter [data-class=done]').getAttribute('aria-pressed'),'true');
        await close('task-filter',f,'完成筛选');
        assert.equal(await page.locator('#task-filter-toggle').evaluate(e=>e===document.activeElement),true);
        await btn(page,'更多任务操作').tap();await close('task-more',page.locator('#task-more-dialog'),'关闭更多任务操作');
      }
      await page.locator('.task-row[data-id="close-fixture"]').click();
      await page.locator('.media-item__zoom').first().click();await close('task-lightbox',page.locator('#media-lightbox'),'关闭放大图');
      await page.goto(origin+'/storyboard.html?project='+encodeURIComponent(names[i]));await page.locator('#plan-shots').waitFor();
      await page.locator('#plan-shots').click();const plan=page.locator('#planning-dialog');
      await close('planning',plan);assert.equal(await page.locator('#shot-list [data-id]').count(),0);
      await page.locator('#plan-shots').click();await plan.getByText('粘贴多行剧本',{exact:true}).click();
      await plan.locator('#planning-text').fill('4｜开场｜画面');await btn(plan,'读取到分镜').click();await btn(plan,'预览分镜').click();await btn(plan,'加入草稿').click();
      await page.locator('#save').click();await page.waitForFunction(()=>document.body.textContent.includes('已落盘版本 1'));
      if(!i){
        if(await page.locator('#back-to-list').isVisible())await page.locator('#back-to-list').click();
        await page.locator('#storyboard-more summary').tap();await btn(page,'制作进度').tap();await close('readiness',page.locator('#readiness-dialog'),'关闭制作进度');
      }
      if(i){
        if(await page.locator('.timeline-close').isVisible())await btn(page,'收起').click();
        await page.locator('#shot-list button[data-id]').first().click();
      }else if(!await page.locator('#back-to-list').isVisible())await page.locator('#shot-list button[data-id]').first().click();
      await page.locator('#bind-source').click();let binding=page.locator('#bind-source-dialog');
      await close('binding',binding);await page.locator('#bind-source').click();
      await btn(binding,'生成首帧').click();await binding.getByLabel('首帧图像描述').waitFor();await close('first-frame',binding);
      await page.locator('#bind-source').click();await btn(binding,'portrait.jpg').click();await btn(binding,'应用画面').click();await binding.waitFor({state:'hidden'});
      await page.locator('#save').click();await page.waitForFunction(()=>document.body.textContent.includes('已落盘版本 2'));
      await page.locator('#pick-ref').click();await close('reference-picker',page.locator('#ref-dialog'),'关闭');
      await page.locator('#timeline-open').click();if(await btn(page,'草稿预排').getAttribute('aria-pressed')!=='true')await btn(page,'草稿预排').click();
      const exportEntry=btn(page,'导出成片');await exportEntry.click();await close('render-jobs',page.locator('#timeline-render-jobs'));
      await btn(page,'添加字幕').click();await close('track-sheet',page.locator('dialog.timeline-track-sheet'));
      await btn(page,'添加音效').click();const sheet=page.locator('dialog.timeline-track-sheet');
      const choice=sheet.getByLabel('音频素材');await choice.selectOption({label:'silence.wav'});
      await btn(sheet,'应用').click();await sheet.waitFor({state:'hidden'});
      const zoom=btn(page,'缩放与监听');if(await zoom.isVisible())await zoom.click();
      const monitor=btn(page,'轨道监听');await monitor.click();const mixer=page.getByRole('dialog',{name:'轨道监听'});
      await btn(mixer,'静音音效轨').click();assert.equal(await btn(mixer,'静音音效轨').getAttribute('aria-pressed'),'true');
      await close('monitor-sheet',mixer);
      assert.deepEqual(unexpected,[]);
    }finally{await page.close();}
  }
});
