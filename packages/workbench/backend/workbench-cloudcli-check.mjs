import { pathToFileURL } from 'node:url';
// 凭证仅在本机服务端读取。
import { constants, existsSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

const config = join(homedir(), '.config/studio-relay/cloudcli.env');

async function readPrivateConfig(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 8192)
      throw new Error('工作台配置需要本人所有的私有小文件');
    return parseEnv(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
}

// 独立工作台只取工作台配置，不将密钥或其他字段导入进程环境。
export async function workbenchSettings(path = config, env = process.env) {
  let local = {};
  try {
    local = await readPrivateConfig(path);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('无法安全读取 cloudcli.env，请检查文件、所有者和权限 600。仅启用本机只读模式。');
      return {write: false, cloudCLI: false, lanAddress: ''};
    }
  }
  return {
    write: (local.STUDIO_WORKBENCH_WRITE ?? env.STUDIO_WORKBENCH_WRITE) === '1',
    cloudCLI: (local.STUDIO_WORKBENCH_CLOUDCLI ?? env.STUDIO_WORKBENCH_CLOUDCLI) === '1',
    ...(local.STUDIO_WORKBENCH_IOS_ID ? {iosId: local.STUDIO_WORKBENCH_IOS_ID} : {}),
    lanAddress: local.STUDIO_WORKBENCH_LAN ?? env.STUDIO_WORKBENCH_LAN ?? '',
  };
}

export async function connectCloudCLI(path = config, request = fetch) {
  let key;
  try {
    key = (await readPrivateConfig(path)).CLOUDCLI_API_KEY;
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
export async function main() {
  const error = await checkCloudCLI();
  if (error) {
    console.error('zcode / GLM-5.3-Flash 仍停用。' + error);
    process.exitCode = 1;
  } else console.log('zcode / GLM-5.3-Flash / max 可用，权限 bypassPermissions。未派发任务。');
}

if (import.meta.main ?? (entry && existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href)) await main();
