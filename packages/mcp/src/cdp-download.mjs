import { lstat, rename } from 'node:fs/promises';
import { basename, join } from 'node:path';

// An attached Chrome can use its profile's Downloads directory even though
// Playwright reports completion against a different local artifacts directory.
export async function restoreCdpDownloads(browser) {
  const session=await browser.newBrowserCDPSession();
  try { await session.send('Browser.setDownloadBehavior',{behavior:'default',eventsEnabled:false}); }
  finally { await session.detach(); }
}

export async function withCdpDownload(browser,scratch,action) {
  const session=await browser.newBrowserCDPSession();
  try {
    await session.send('Browser.setDownloadBehavior',{behavior:'allowAndName',downloadPath:scratch,eventsEnabled:true});
    return await action(async (download,tmp)=>{
      // Playwright's event is scoped to the page. Chrome and Playwright agree
      // on its GUID even when they disagree on the local directory.
      const name=basename(await download.path());
      if (!/^[a-f0-9-]{36}$/i.test(name)) throw new Error('浏览器未能确认本轮下载文件。');
      const downloaded=join(scratch,name);
      if (!(await lstat(downloaded)).isFile()) throw new Error('Chrome 下载未写入本次任务的临时文件。');
      await rename(downloaded,tmp);
    });
  } finally {
    if (browser.isConnected()) {
      try { await session.send('Browser.setDownloadBehavior',{behavior:'default',eventsEnabled:false}); }
      finally { await session.detach(); }
    }
  }
}
