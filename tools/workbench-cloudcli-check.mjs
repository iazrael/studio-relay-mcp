import { pathToFileURL } from 'node:url';
// 凭证仅在本机服务端读取。
import { constants, existsSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

const config = join(homedir(), '.config/studio-relay/cloudcli.env');

export async function connectCloudCLI(path = config, request = fetch) {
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
  async function api(route, body) {
    const response = await request('http://127.0.0.1:3030/api/' + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'x-api-key': key, ...(body && {'Content-Type':'application/json'}) },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw Object.assign(new Error('CloudCLI 请求失败'), {status:response.status});
    return response.json();
  }
  try {
    const modes = (await api('agent/capabilities'))?.permissionModes?.zcode;
    if (!Array.isArray(modes) || !modes.includes('bypassPermissions')) return '未验证 ZCode 权限模式。';
    const catalog = await api('providers/zcode/models');
    const model = catalog.data?.models?.OPTIONS?.find(m => m.value === combination.model);
    if (!model?.effort?.values?.some(e => e.value === combination.effort)) return '未找到指定模型或思考等级。';
    return api;
  } catch (error) {
    if ([401,403].includes(error.status)) return 'CloudCLI 拒绝访问，请核对 key 和授权。';
    return '无法确认 CloudCLI 能力，请检查本机服务和响应。';
  }
}

export const combination = Object.freeze({provider:'zcode', model:'GLM-5.3-Flash', effort:'max'});

export async function checkCloudCLI(path, request) {
  const result = await connectCloudCLI(path, request);
  return typeof result === 'string' ? result : null;
}

const entry = process.argv[1];
if (import.meta.main ?? (entry && existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href)) {
  const error = await checkCloudCLI();
  if (error) {
    console.error('zcode / GLM-5.3-Flash 仍停用。' + error);
    process.exitCode = 1;
  } else console.log('zcode / GLM-5.3-Flash / max 可用，权限 bypassPermissions。未派发任务。');
}
