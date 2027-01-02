import { mkdir, copyFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { root,configPath,manualChromeProfile,studioUrl,readConfig,recipe,localChrome,expectedModel } from './config.mjs';
import { flowKinds, flowUrl, flowRecipe, flowCheck } from './flow.mjs';
import { launch, preflight } from './studio.mjs';
import { acquire } from './store.mjs';
import { listOptions } from './options.mjs';

const targetUrl=value=>URL.parse(value)?.origin==='https://flow.google.com'?flowUrl(value,{home:true,scene:true}):studioUrl(value);
const unlock=acquire(root);
let context, input;
try {
  await mkdir(join(root,'inputs'),{recursive:true,mode:0o700});
  try { await copyFile(new URL('../../../studio.example.json',import.meta.url),configPath,constants.COPYFILE_EXCL); } catch(err) { if (err.code!=='EEXIST') throw err; }
  const config=readConfig();
  const check=process.env.STUDIO_CHECK==='1';
  const inspect=process.env.STUDIO_INSPECT==='1';
  const endpoint=localChrome(config.chromeEndpoint);
  if (!check && !inspect && endpoint) {
    console.log('请先运行 npm run chrome 启动项目专用独立 Chrome，并在其中手动登录 Google AI Studio，然后运行网页检查。');
  } else if (!check && !inspect && process.platform==='darwin') {
    const target=targetUrl(process.argv[2] || 'https://aistudio.google.com/apps');
    const profile=join(root,manualChromeProfile);
    await mkdir(profile,{recursive:true,mode:0o700});
    await promisify(execFile)('/usr/bin/open',[
      '-na','Google Chrome','--args','--user-data-dir='+profile,
      '--no-first-run','--no-default-browser-check',target.href,
    ]);
    console.log('请在这扇独立的 Chrome 中手动登录 Google AI Studio。进入工作台后用 Chrome 菜单退出该实例，再运行网页检查。');
  } else {
    const kind=process.argv[2];
    const isFlow=flowKinds.includes(kind);
    if (check && !['discuss','draw','tts','lyria',...flowKinds].includes(kind)) throw new Error('用法：STUDIO_CHECK=1 npm run setup -- discuss|draw|tts|lyria|flow_image|flow_video|flow_trim');
    const r=check ? (isFlow?flowRecipe(config,kind):recipe(config,kind)) : undefined;
    const target=targetUrl(r?.url || r?.newUrl || process.argv[2] || 'https://aistudio.google.com/apps');
    context=await launch(root,config);
    const page=await context.newPage();
    await page.goto(target.href,{waitUntil:'domcontentloaded'});
    if (check) {
      if (isFlow) {
        await flowCheck(page,r,kind);
        console.log('Flow 页面结构通过检查；未提交生成、设置参数或保存裁剪。');
      } else {
        await preflight(page,r,kind);
        const keys=listOptions(r,expectedModel(r,kind).id).map(option=>option.key);
        console.log('入口、当前模型和执行控件通过检查。未发送提示词。');
        console.log('已校准选项：'+(keys.join('、') || '无')+'。');
        if (kind==='draw') {
          const upload=(r.fileInput || r.uploadButton) && r.attachments;
          console.log(upload ? '已检查参考图上传入口，文件名和上传完成状态在实际调用时验证。' : '参考图上传尚未完成校准，请检查上传入口和附件名称定位。');
          if (!keys.includes('aspect_ratio')) console.log('未配置画幅选项 aspect_ratio。');
          if (!keys.includes('background')) console.log('未配置透明背景选项 background。');
        }
        if (kind==='tts' && !keys.includes('voice')) console.log('未配置音色选项 voice。');
      }
    } else if (inspect) {
      if (new URL(page.url()).hostname==='accounts.google.com') throw new Error('独立 Chrome 尚未登录 Google，请先运行 npm run setup 手动登录。');
      console.error('用 Playwright Inspector 的 Pick Locator 记录定位。完成后点 Resume。');
      await page.pause();
    } else {
      input=createInterface({input:process.stdin,output:process.stdout});
      await input.question('请在这扇独立的 Chrome 中手动登录 Google。完成后回终端按回车保存登录会话。');
    }
  }
} finally {
  input?.close();
  try { await context?.close(); } finally { unlock(); }
}
