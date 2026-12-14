// ══════════════════════════════════════════════════════════════════════
// PM2 Ecosystem Configuration File
// Production Process Management for PM & ERP SaaS System
//
// Secrets are NOT stored in this file. They are read from .env.production
// (git-ignored, chmod 600) next to this file. Copy .env.example to start one.
//
// Processes:
//   pm-erp-saas    web servers (cluster mode, one per WEB_INSTANCES)
//   pm-erp-worker  background jobs: emails, WhatsApp, receipt PDFs, push
//                  notifications and all scheduled tasks (crons)
//
//   npm run build && pm2 start ecosystem.config.js --env production
//   pm2 reload ecosystem.config.js --env production   (zero-downtime)
// ══════════════════════════════════════════════════════════════════════

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const envFile = path.join(__dirname, process.env.PM2_ENV_FILE || '.env.production');
if (!fs.existsSync(envFile)) {
  throw new Error(
    `Missing ${envFile}. Create it from .env.example with production values (it must never be committed).`
  );
}
const productionEnv = { ...dotenv.parse(fs.readFileSync(envFile)), NODE_ENV: 'production' };

// Size these to the server. Each web instance keeps its own DB pool (DB_POOL_MAX), so
// WEB_INSTANCES × DB_POOL_MAX + worker pool must stay below PostgreSQL max_connections
// (or put PgBouncer in front of PostgreSQL when scaling further).
const webInstances = parseInt(productionEnv.WEB_INSTANCES || '2', 10);
const workerInstances = parseInt(productionEnv.WORKER_INSTANCES || '1', 10);

const webEnv = {
  ...productionEnv,
  START_EMBEDDED_WORKER: 'false', // jobs run in pm-erp-worker
  DB_POOL_MAX: productionEnv.WEB_DB_POOL_MAX || productionEnv.DB_POOL_MAX || '15',
};

const workerEnv = {
  ...productionEnv,
  DB_POOL_MAX: productionEnv.WORKER_DB_POOL_MAX || '10',
};

module.exports = {
  apps: [
    {
      name: 'pm-erp-saas',
      script: './dist/app.js',
      cwd: __dirname,
      instances: webInstances,
      exec_mode: 'cluster',
      watch: false,
      max_memory_restart: '1G',
      autorestart: true,
      restart_delay: 4000,
      kill_timeout: 30000, // allow graceful shutdown of in-flight requests
      listen_timeout: 15000,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      error_file: './logs/pm2-error.log',
      out_file: './logs/pm2-out.log',
      merge_logs: true,
      env: webEnv,
      env_production: webEnv,
    },
    {
      name: 'pm-erp-worker',
      script: './dist/worker.js',
      cwd: __dirname,
      instances: workerInstances,
      exec_mode: 'fork',
      watch: false,
      max_memory_restart: '1536M', // headless Chrome renders receipt PDFs here
      autorestart: true,
      restart_delay: 4000,
      kill_timeout: 30000, // let running jobs finish on restart/deploy
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      error_file: './logs/pm2-worker-error.log',
      out_file: './logs/pm2-worker-out.log',
      merge_logs: true,
      env: workerEnv,
      env_production: workerEnv,
    },
  ],
};
