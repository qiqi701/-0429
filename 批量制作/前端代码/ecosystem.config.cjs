/**
 * PM2 进程配置：在本目录执行
 *   npx pm2 start ecosystem.config.cjs
 *   npx pm2 save
 *   npx pm2 startup   # 按屏幕提示执行一行 sudo
 */
const path = require('path');
const appDir = __dirname;

module.exports = {
  apps: [
    {
      name: 'batch-api',
      cwd: appDir,
      script: 'npm',
      args: 'run api:lan',
      interpreter: 'none',
      env: { NODE_ENV: 'production', HOST: '0.0.0.0', PORT: '8787' },
    },
  ],
};
