import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {BlockList, isIPv4} from 'node:net';

const network = new BlockList();
network.addSubnet('100.64.0.0', 10);
const run = promisify(execFile);

export async function tailnetStatus() {
  const {stdout} = await run('tailscale', ['status', '--json'], {timeout: 4000, maxBuffer: 4194304});
  return JSON.parse(stdout);
}

export function tailnetPair(status, deviceId) {
  const self = status.Self;
  const phone = Object.values(status.Peer ?? {}).find(peer => peer.ID === deviceId);
  const address = node => node?.TailscaleIPs?.find(ip => isIPv4(ip) && network.check(ip));
  const local = address(self), remote = address(phone);
  if (status.BackendState !== 'Running' || !deviceId || !local || !remote || local === remote ||
      !self.UserID || phone.UserID !== self.UserID || phone.OS !== 'iOS' || phone.Expired) {
    throw new Error('未找到已授权的同账号 Tailscale iOS 设备');
  }
  return {local, remote};
}

// Refresh the device binding on each new TCP connection, including after IP changes.
export async function allowTailnet(socket, pair, readStatus = tailnetStatus) {
  if (socket.localAddress !== pair.local || socket.remoteAddress !== pair.remote) return false;
  try {
    const current = tailnetPair(await readStatus(), pair.deviceId);
    return current.local === pair.local && current.remote === pair.remote;
  } catch (err) {
    console.error('无法核实 Tailscale 设备，已拒绝连接', err.name);
    return false;
  }
}
