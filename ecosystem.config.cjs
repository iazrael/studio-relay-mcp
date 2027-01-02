// Two independent local services. PM2 never embeds one service inside another
// or starts a new execution queue for each HTTP request.
const common = {
  cwd: __dirname,
  script: process.execPath,
  interpreter: 'none',
  exec_mode: 'fork',
  instances: 1,
  watch: false,
  autorestart: true,
  restart_delay: 2000,
  kill_timeout: 10000,
};
module.exports = {
  apps: [{
    ...common,
    name: 'studio-relay-mcp',
    args: ['./packages/mcp/src/server.mjs'],
    env: { STUDIO_MCP_PORT: '6889' },
  }, {
    ...common,
    name: 'studio-relay-workbench',
    args: ['./packages/workbench/backend/workbench.mjs'],
    env: { STUDIO_WORKBENCH_PORT: '6888', STUDIO_MCP_URL: 'http://127.0.0.1:6889/mcp' },
  }],
};
