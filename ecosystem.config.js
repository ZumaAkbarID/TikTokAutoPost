module.exports = {
  apps: [
    {
      name: 'tiktok-api',
      script: './api/server.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
      },
      error_file: './logs/pm2-api-error.log',
      out_file: './logs/pm2-api-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
    },

    {
      name: 'tiktok-worker',
      script: './worker/index.js',
      instances: 1,       // Increase to 2-3 for higher throughput (each runs WORKER_CONCURRENCY jobs)
      exec_mode: 'fork',  // Use 'fork' not 'cluster' — Playwright doesn't support cluster mode
      autorestart: true,
      watch: false,
      max_memory_restart: '1G', // Workers use more RAM due to Chromium
      kill_timeout: 30000,      // Give workers 30s to finish current job before kill
      env: {
        NODE_ENV: 'production',
      },
      error_file: './logs/pm2-worker-error.log',
      out_file: './logs/pm2-worker-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
    },
  ],
};
