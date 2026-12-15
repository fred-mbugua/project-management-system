// ══════════════════════════════════════════════════════════════════════
// Distributed Scheduler
// Cron ticks turn into queue jobs. Each tick first claims its slot in
// scheduled_job_runs (task + minute), so with N worker instances the task
// still runs once. Jobs carry a dedupe key, so a run that is still going
// when the next tick fires is not started twice.
// ══════════════════════════════════════════════════════════════════════

import cron, { ScheduledTask } from 'node-cron';
import { query } from '../config/database';
import logger from '../utils/logger';
import { JobQueue } from '../queue/jobQueue';
import { JobName } from '../queue/jobTypes';

const schedLogger = logger.child('Scheduler');

interface ScheduleEntry {
  job: JobName;
  cron: string;
  description: string;
  /** Also run shortly after the worker boots (matches the old in-process behaviour). */
  runOnStart?: boolean;
}

export const SCHEDULE: ScheduleEntry[] = [
  { job: 'cron.recurringBilling', cron: '5 0 * * *', description: 'Generate due recurring maintenance invoices (00:05 daily)' },
  { job: 'cron.dueInvoiceReminders', cron: '30 8 * * *', description: 'Automated due-invoice reminders (08:30 daily)' },
  { job: 'cron.subscriptionChecks', cron: '0 * * * *', description: 'Subscription expiry reminders & enforcement (hourly)', runOnStart: true },
  { job: 'cron.etimsQueue', cron: '*/5 * * * *', description: 'KRA eTIMS submission queue (every 5 minutes)' },
  { job: 'cron.deadlineReminders', cron: '15 * * * *', description: 'Task & project deadline reminders (hourly at :15)' },
  { job: 'cron.notificationHousekeeping', cron: '40 3 * * *', description: 'Purge old notifications & stale push tokens (03:40 daily)' },
  { job: 'cron.smsSweep', cron: '*/5 * * * *', description: 'Re-queue stuck SMS & release stale SMS billing reservations (every 5 minutes)' },
  { job: 'cron.broadcasts', cron: '* * * * *', description: 'Start scheduled email broadcasts & resume stalled ones (every minute)', runOnStart: true },
  { job: 'cron.expensePlanAccrual', cron: '10 0 * * *', description: 'Post completed periods of ongoing expense plans (00:10 daily)', runOnStart: true },
  { job: 'cron.queueHousekeeping', cron: '20 4 * * *', description: 'Purge old failed jobs, scheduler slots & rate-limit buckets (04:20 daily)' },
];

function minuteSlot(date: Date = new Date()): Date {
  const d = new Date(date);
  d.setSeconds(0, 0);
  return d;
}

async function fire(entry: ScheduleEntry, workerId: string, slot: Date): Promise<void> {
  const claimed = await query(
    `INSERT INTO scheduled_job_runs (task, slot, claimed_by) VALUES ($1, $2, $3)
     ON CONFLICT (task, slot) DO NOTHING RETURNING task`,
    [entry.job, slot, workerId]
  );
  if (!claimed.rowCount) return; // another worker owns this tick

  const jobId = await JobQueue.enqueue(entry.job, {} as any, { dedupeKey: `cron:${entry.job}` });
  if (!jobId) {
    schedLogger.warn('Skipped scheduled run: previous run still pending or in progress', { task: entry.job });
  }
}

export class Scheduler {
  private tasks: ScheduledTask[] = [];

  constructor(private readonly workerId: string) {}

  start(): void {
    for (const entry of SCHEDULE) {
      const task = cron.schedule(entry.cron, () => {
        fire(entry, this.workerId, minuteSlot()).catch((err) =>
          schedLogger.error('Scheduler tick failed', { task: entry.job, error: err?.message })
        );
      });
      this.tasks.push(task);

      if (entry.runOnStart) {
        setTimeout(() => {
          // Boot runs share one slot per minute too, so restarting several workers at once is safe.
          fire(entry, this.workerId, minuteSlot()).catch((err) =>
            schedLogger.warn('Startup run failed', { task: entry.job, error: err?.message })
          );
        }, 15_000).unref();
      }
    }
    schedLogger.info('Scheduler started', { tasks: SCHEDULE.map((s) => `${s.job} [${s.cron}]`) });
  }

  stop(): void {
    this.tasks.forEach((t) => t.stop());
    this.tasks = [];
  }
}
