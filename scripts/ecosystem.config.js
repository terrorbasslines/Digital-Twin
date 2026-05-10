// PM2 process manager config for MetaRoom production deployment
// Usage:
//   pm2 start ecosystem.config.js          # start both services
//   pm2 logs                               # tail logs
//   pm2 save && pm2 startup                # auto-start on boot

module.exports = {
  apps: [
    {
      name: 'metaroom-server',
      script: 'server/index.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 10,
      watch: false,
      env: {
        NODE_ENV: 'production'
      },
      // Logs end up in ~/.pm2/logs/ by default
      out_file: './logs/server-out.log',
      error_file: './logs/server-err.log',
      merge_logs: true,
      time: true
    },
    {
      name: 'metaroom-ai',
      script: 'scripts/start-ai.sh',
      interpreter: 'bash',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 10,
      watch: false,
      env: {
        PYTHONUNBUFFERED: '1'
      },
      out_file: './logs/ai-out.log',
      error_file: './logs/ai-err.log',
      merge_logs: true,
      time: true
    }
  ]
};
