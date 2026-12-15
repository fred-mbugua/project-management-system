// ══════════════════════════════════════════════════════════════════════
// Job Runner
// Drains the PostgreSQL job queue with bounded per-queue concurrency.
//  - LISTEN/NOTIFY wakes idle loops as soon as a job is enqueued; a slow
//    poll is the fallback for delayed jobs and missed notifications
//  - heartbeats keep long jobs locked; a reaper returns jobs of dead
//    workers to the queue
//  - optional per-queue start rate (e.g. stay under an SMTP provider limit)
//  - graceful shutdown waits for in-flight jobs, then releases the rest
// ══════════════════════════════════════════════════════════════════════

import os from 'os';
import crypto from 'crypto';
import { Client } from 'pg';
import appConfig from '../config/app';
import { parseDatabaseUrl } from '../config/database';
import logger from '../utils/logger';
import { JobQueue, JobRow, JOB_NOTIFY_CHANNEL, STALE_LOCK_SECONDS } from '../queue/jobQueue';
import { JobName, JobPayloads, QueueName } from '../queue/jobTypes';

const runnerLogger = logger.child('JobRunner');

export type JobHandler<N extends JobName = JobName> = (payload: JobPayloads[N], job: JobRow<N>) => Promise<void>;
export type JobHandlerMap = { [N in JobName]: JobHandler<N> };

export interface QueueSettings {
  concurrency: number;
  /** Max job starts per second for this queue across this process (0 = unlimited). */
  ratePerSecond?: number;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  const n = parseInt(String(raw ?? ''), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Defaults sized for a small server; raise via env when scaling out. */
export function loadQueueSettings(): Record<QueueName, QueueSettings> {
  const env = process.env;
  return {
    email: {
      concurrency: parseNonNegativeInt(env.QUEUE_EMAIL_CONCURRENCY, 5),
      ratePerSecond: parseNonNegativeInt(env.QUEUE_EMAIL_RATE_PER_SEC, 0),
    },
    // Receipts render PDFs in headless Chrome: keep this modest.
    messaging: {
      concurrency: parseNonNegativeInt(env.QUEUE_MESSAGING_CONCURRENCY, 3),
      ratePerSecond: parseNonNegativeInt(env.QUEUE_MESSAGING_RATE_PER_SEC, 0),
    },
    notifications: { concurrency: parseNonNegativeInt(env.QUEUE_NOTIFICATIONS_CONCURRENCY, 10) },
    scheduled: { concurrency: parseNonNegativeInt(env.QUEUE_SCHEDULED_CONCURRENCY, 2) },
    sms: {
      concurrency: parseNonNegativeInt(env.QUEUE_SMS_CONCURRENCY, 5),
      ratePerSecond: parseNonNegativeInt(env.QUEUE_SMS_RATE_PER_SEC, 0),
    },
    // Broadcast batches send many emails each; keep them from crowding out transactional mail.
    broadcast: {
      concurrency: parseNonNegativeInt(env.QUEUE_BROADCAST_CONCURRENCY, 1),
      ratePerSecond: parseNonNegativeInt(env.QUEUE_BROADCAST_RATE_PER_SEC, 0),
    },
  };
}

const IDLE_POLL_MS = 2000;
const HEARTBEAT_MS = 30_000;
const REAPER_MS = 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class QueueLoop {
  private running = new Map<string, Promise<void>>();
  private wakeResolver: (() => void) | null = null;
  private nextStartAt = 0;
  private stopped = false;
  private loopPromise: Promise<void> | null = null;

  constructor(
    readonly queue: QueueName,
    private readonly settings: QueueSettings,
    private readonly workerId: string,
    private readonly handlers: JobHandlerMap
  ) {}

  get runningIds(): string[] {
    return Array.from(this.running.keys());
  }

  start(): void {
    if (this.settings.concurrency <= 0) {
      runnerLogger.info(`Queue "${this.queue}" disabled on this worker (concurrency 0)`);
      return;
    }
    this.loopPromise = this.loop();
  }

  wake(): void {
    const resolve = this.wakeResolver;
    this.wakeResolver = null;
    resolve?.();
  }

  private waitForWake(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wakeResolver = null;
        resolve();
      }, ms);
      this.wakeResolver = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const free = this.settings.concurrency - this.running.size;
      if (free <= 0) {
        // Wait until any in-flight job settles.
        await Promise.race(this.running.values());
        continue;
      }

      let limit = free;
      const rate = this.settings.ratePerSecond || 0;
      if (rate > 0) {
        const waitMs = this.nextStartAt - Date.now();
        if (waitMs > 0) await sleep(waitMs);
        limit = 1;
      }

      let jobs: JobRow[] = [];
      try {
        jobs = await JobQueue.claim(this.queue, limit, this.workerId);
      } catch (err: any) {
        runnerLogger.error('Failed to claim jobs', { queue: this.queue, error: err?.message });
        await sleep(5000);
        continue;
      }

      if (!jobs.length) {
        await this.waitForWake(IDLE_POLL_MS);
        continue;
      }

      if (rate > 0) this.nextStartAt = Date.now() + Math.ceil(1000 / rate);
      for (const job of jobs) {
        const p = this.execute(job).finally(() => this.running.delete(job.id));
        this.running.set(job.id, p);
      }
    }
  }

  private async execute(job: JobRow): Promise<void> {
    const handler = this.handlers[job.name] as JobHandler | undefined;
    const started = Date.now();
    try {
      if (!handler) throw Object.assign(new Error(`No handler registered for job "${job.name}"`), { permanent: true });
      await handler(job.payload as any, job as any);
      await JobQueue.complete(job.id);
      runnerLogger.debug('Job completed', { id: job.id, job: job.name, ms: Date.now() - started });
    } catch (err: any) {
      const permanent = Boolean(err?.permanent);
      try {
        const outcome = await JobQueue.fail(job, err, permanent);
        const log = outcome === 'FAILED' ? runnerLogger.error.bind(runnerLogger) : runnerLogger.warn.bind(runnerLogger);
        log(outcome === 'FAILED' ? 'Job failed permanently' : 'Job failed, will retry', {
          id: job.id,
          job: job.name,
          attempt: job.attempts,
          maxAttempts: job.maxAttempts,
          error: err?.message || String(err),
        });
      } catch (recordErr: any) {
        // The reaper will recover the job once its heartbeat goes stale.
        runnerLogger.error('Could not record job failure', { id: job.id, error: recordErr?.message });
      }
    }
  }

  async stop(timeoutMs: number): Promise<void> {
    this.stopped = true;
    this.wake();
    const inflight = Promise.allSettled(this.running.values());
    await Promise.race([inflight, sleep(timeoutMs)]);
    await this.loopPromise?.catch(() => undefined);
  }
}

export class JobRunner {
  readonly workerId = `${os.hostname()}:${process.pid}:${crypto.randomBytes(3).toString('hex')}`;
  private loops: QueueLoop[] = [];
  private listener: Client | null = null;
  private timers: NodeJS.Timeout[] = [];
  private stopping = false;

  constructor(
    private readonly handlers: JobHandlerMap,
    private readonly settings: Record<QueueName, QueueSettings> = loadQueueSettings(),
    private readonly queues: QueueName[] = Object.keys(settings) as QueueName[]
  ) {}

  async start(): Promise<void> {
    this.loops = this.queues.map((q) => new QueueLoop(q, this.settings[q], this.workerId, this.handlers));
    this.loops.forEach((l) => l.start());
    await this.connectListener();

    this.timers.push(
      setInterval(() => {
        const ids = this.loops.flatMap((l) => l.runningIds);
        JobQueue.heartbeat(ids, this.workerId).catch((err) =>
          runnerLogger.warn('Heartbeat failed', { error: err?.message })
        );
      }, HEARTBEAT_MS)
    );
    this.timers.push(
      setInterval(() => {
        JobQueue.reclaimStale()
          .then((n) => n && runnerLogger.warn('Reclaimed jobs from unresponsive workers', { count: n }))
          .catch((err) => runnerLogger.warn('Stale job reaper failed', { error: err?.message }));
      }, REAPER_MS)
    );
    this.timers.forEach((t) => t.unref());

    runnerLogger.info('Job runner started', {
      workerId: this.workerId,
      queues: this.queues.map((q) => `${q}×${this.settings[q].concurrency}`).join(', '),
      staleLockSeconds: STALE_LOCK_SECONDS,
    });
  }

  private wakeQueue(queue: string): void {
    for (const loop of this.loops) {
      if (queue === 'all' || loop.queue === queue) loop.wake();
    }
  }

  /** Dedicated connection for LISTEN; reconnects with backoff if it drops. */
  private async connectListener(attempt = 0): Promise<void> {
    if (this.stopping) return;
    // LISTEN needs a dedicated session, which PgBouncer's transaction pooling cannot provide,
    // so this connection goes straight to PostgreSQL when DATABASE_DIRECT_URL is set.
    const client = new Client({ connectionString: parseDatabaseUrl(appConfig.databaseDirectUrl) });
    client.on('notification', (msg) => this.wakeQueue(msg.payload || 'all'));
    client.on('error', (err) => {
      runnerLogger.warn('Job LISTEN connection error', { error: err.message });
    });
    client.on('end', () => {
      if (this.listener === client) this.listener = null;
      if (!this.stopping) {
        const delay = Math.min(30_000, 1000 * Math.pow(2, attempt));
        setTimeout(() => void this.connectListener(attempt + 1), delay).unref();
      }
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${JOB_NOTIFY_CHANNEL}`);
      this.listener = client;
      if (attempt > 0) runnerLogger.info('Job LISTEN connection restored');
      this.wakeQueue('all'); // catch anything enqueued while disconnected
    } catch (err: any) {
      runnerLogger.warn('Could not open job LISTEN connection; falling back to polling', { error: err?.message });
      client.end().catch(() => undefined);
    }
  }

  async stop(timeoutMs = 25_000): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    this.timers.forEach((t) => clearInterval(t));
    runnerLogger.info('Job runner stopping, waiting for in-flight jobs...', { workerId: this.workerId });
    // Jobs still running after the timeout are not handed back here: the reaper
    // returns them once their heartbeat is stale, honouring each job's retry
    // policy, so a single-attempt message is never sent twice.
    await Promise.all(this.loops.map((l) => l.stop(timeoutMs)));
    await this.listener?.end().catch(() => undefined);
    runnerLogger.info('Job runner stopped', { workerId: this.workerId });
  }
}
