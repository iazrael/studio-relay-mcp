// 仅管理独立网页服务。MCP 的 stdio 进程由客户端管理。
module.exports = {
  apps: [{
    name: 'studio-relay-workbench',
    cwd: __dirname,
    script: process.execPath,
    args: ['./packages/workbench/server/workbench.mjs'],
    interpreter: 'none',
    exec_mode: 'fork',
    instances: 1,
    watch: false,
    autorestart: true,
    restart_delay: 2000,
    kill_timeout: 10000,
    // 服务端口由 PM2 提供，workbench.mjs 读同名环境变量。
    env: { STUDIO_WORKBENCH_PORT: '6888' },
  }],
};
