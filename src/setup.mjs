import { mkdir, copyFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { root,configPath,studioUrl,readConfig,recipe } from './config.mjs';
import { launch, preflight } from './studio.mjs';
import { acquire } from './store.mjs';

const unlock=acquire(root);
let context, input;
try {
  await mkdir(join(root,'inputs'),{recursive:true,mode:0o700});
  try { await copyFile(new URL('../studio.example.json',import.meta.url),configPath,constants.COPYFILE_EXCL); } catch(err) { if (err.code!=='EEXIST') throw err; }
  const config=readConfig();
  context=await launch(root,config);
  const page=await context.newPage();
  if (process.env.STUDIO_CHECK!=='1') {
    const target=process.argv[2] || 'https://aistudio.google.com/welcome';
    await page.goto(studioUrl(target).href,{waitUntil:'domcontentloaded'});
  }
  if (process.env.STUDIO_CHECK==='1') {
    const kind=process.argv[2];
    if (!['discuss','draw','tts','lyria'].includes(kind)) throw new Error('用法：STUDIO_CHECK=1 npm run setup -- discuss|draw|tts|lyria');
    const r=recipe(config,kind);
    await page.goto(studioUrl(r.newUrl).href,{waitUntil:'domcontentloaded'});
    await preflight(page,r,kind);
    console.log('入口、当前模型和执行控件通过检查；未发送提示词。');
  } else if (process.env.STUDIO_INSPECT==='1') {
    console.error('在 Chrome 中登录并打开目标界面；用 Playwright Inspector 的 Pick Locator 记录定位。完成后点 Resume。');
    await page.pause();
  } else {
    input=createInterface({input:process.stdin,output:process.stdout});
    await input.question('请在这扇独立的 Chrome 中手动登录 Google。完成后回终端按回车保存登录会话。');
  }
} finally {
  input?.close();
  try { await context?.close(); } finally { unlock(); }
}
