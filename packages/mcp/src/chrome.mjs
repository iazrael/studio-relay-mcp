import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { root, readConfig, localChrome } from './config.mjs';

const CHROME_MAC = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function resolvePort() {
  try {
    const endpoint = localChrome(readConfig().chromeEndpoint);
    if (endpoint) return Number(new URL(endpoint).port);
  } catch {}
  return 9223;
}

async function isReady(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const port = resolvePort();
  const profileDir = join(root, `chrome-${port}`);
  const startUrl = process.argv[2] || 'about:blank';

  if (await isReady(port)) {
    console.log(`独立 Chrome 已在端口 ${port} 运行（配置目录约定：${profileDir}）。`);
    return;
  }

  const chromeBin = process.env.STUDIO_CHROME_BIN || (process.platform === 'darwin' ? CHROME_MAC : 'google-chrome');
  if (process.platform === 'darwin' && !existsSync(chromeBin)) {
    throw new Error(`未找到 Chrome 可执行文件：${chromeBin}`);
  }

  await mkdir(profileDir, { recursive: true, mode: 0o700 });

  const args = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    '--use-mock-keychain',
    '--password-store=basic',
    '--no-first-run',
    '--no-default-browser-check',
    startUrl,
  ];

  const child = spawn(chromeBin, args, {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await isReady(port)) {
      console.log(`已启动独立 Chrome（PID ${child.pid}，端口 ${port}，配置目录 ${profileDir}）。`);
      return;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`启动独立 Chrome 超时，端口 ${port} 未就绪。`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
