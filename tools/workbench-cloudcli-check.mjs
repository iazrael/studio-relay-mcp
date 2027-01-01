import { pathToFileURL } from 'node:url';
// 仅由本机用户手动运行。当前 Agent API 无法证明工具隔离与模型固定。
import { constants, existsSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

const config = join(homedir(), '.config/studio-relay/cloudcli.env');

export async function checkCloudCLI(path = config, request = fetch) {
  let key;
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 8192)
        return '配置必须是本人所有的私有小文件，请检查文件和权限 600。';
      key = parseEnv(await file.readFile('utf8')).CLOUDCLI_API_KEY;
    } finally {
      await file.close();
    }
  } catch {
    return '无法读取 CloudCLI 配置，请检查文件、格式和权限。';
  }
  if (!key) return '尚未填写 CLOUDCLI_API_KEY。';
  try {
    const response = await request('http://127.0.0.1:3030/api/agent/capabilities', {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'x-api-key': key },
    });
    if (response.status === 401 || response.status === 403) return 'CloudCLI 拒绝访问，请核对 key 和授权。';
    if (!response.ok) return 'CloudCLI 能力查询失败。';
    const modes = (await response.json())?.permissionModes?.zcode;
    if (Array.isArray(modes) && modes.length === 1 && modes[0] === 'bypassPermissions')
      return 'ZCode 仅支持 bypassPermissions，不能限制工具执行。';
    return '未验证工具隔离和模型固定，需复核 CloudCLI 接口。';
  } catch {
    // 不输出可能含有请求头的上游异常。
    return '无法确认 CloudCLI 能力，请检查本机服务和响应。';
  }
}

const entry = process.argv[1];
if (import.meta.main ?? (entry && existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href)) {
  console.error('zcode / GLM-5.3-Flash 仍停用。' + await checkCloudCLI());
  process.exitCode = 1;
}
