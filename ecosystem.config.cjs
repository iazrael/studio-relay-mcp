// 仅管理独立网页服务。MCP 的 stdio 进程由客户端管理。
module.exports = {
  apps: [{
    name: 'studio-relay-workbench',
    cwd: __dirname,
    script: process.execPath,
    args: ['./tools/workbench.mjs'],
    interpreter: 'none',
    exec_mode: 'fork',
    instances: 1,
    watch: false,
    autorestart: true,
    restart_delay: 2000,
    kill_timeout: 10000,
    env: { STUDIO_WORKBENCH_WRITE: '0', STUDIO_WORKBENCH_CLOUDCLI: '1' },
  }],
};
