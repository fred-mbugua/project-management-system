// ══════════════════════════════════════════════════════════════════════
// Background Worker Process Entry Point
// Runs queued jobs (emails, WhatsApp, receipt PDFs, push notifications)
// and every scheduled task, separately from the web servers so slow
// third-party APIs and PDF rendering never hold up an HTTP request.
//
//   node dist/worker.js            (PM2 app "pm-erp-worker")
//   WORKER_QUEUES=email,messaging  run only some queues on this instance
// ══════════════════════════════════════════════════════════════════════

import appConfig from './config/app';
import { pool } from './config/database';
import logger from './utils/logger';
import { ensureBackgroundJobsSchema } from './scripts/migrate_background_jobs';
import { JobRunner, loadQueueSettings } from './workers/jobRunner';
import { Scheduler } from './workers/scheduler';
import { jobHandlers } from './workers/handlers';
import { ALL_QUEUES, QueueName } from './queue/jobTypes';
import { runSecurityConfigChecks } from './config/securityChecks';

const workerLogger = logger.child('Worker');

export interface StartedWorker {
  stop: () => Promise<void>;
}

/** Start the job runner (+ scheduler). Used by the standalone worker and by embedded mode. */
export async function startWorker(options: { embedded?: boolean } = {}): Promise<StartedWorker> {
  await ensureBackgroundJobsSchema();

  const requested = (process.env.WORKER_QUEUES || '')
    .split(',')
    .map((q) => q.trim())
    .filter(Boolean) as QueueName[];
  const queues = requested.length ? requested.filter((q) => ALL_QUEUES.includes(q)) : ALL_QUEUES;

  const runner = new JobRunner(jobHandlers, loadQueueSettings(), queues);
  await runner.start();

  const runScheduler = process.env.WORKER_RUN_SCHEDULER !== 'false';
  const scheduler = runScheduler ? new Scheduler(runner.workerId) : null;
  scheduler?.start();

  workerLogger.info(options.embedded ? 'Embedded background worker started' : 'Background worker started', {
    env: appConfig.nodeEnv,
    queues,
    scheduler: runScheduler,
  });

  return {
    stop: async () => {
      scheduler?.stop();
      await runner.stop();
    },
  };
}

if (require.main === module) {
  runSecurityConfigChecks();

  let worker: StartedWorker | null = null;
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    workerLogger.info(`Received ${signal}, shutting down worker`);
    try {
      await worker?.stop();
      await pool.end();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason: any) => {
    workerLogger.error('Unhandled Promise Rejection in worker', { reason: reason?.message || String(reason) });
  });
  process.on('uncaughtException', (err: Error) => {
    workerLogger.fatal('Uncaught exception in worker', { message: err.message, stack: err.stack });
  });

  startWorker()
    .then((w) => {
      worker = w;
    })
    .catch((err) => {
      workerLogger.fatal('Worker failed to start', { error: err?.message });
      process.exit(1);
    });
}
