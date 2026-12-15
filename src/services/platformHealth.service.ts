// ══════════════════════════════════════════════════════════════════════
// Platform Health Overview (Super Admin, shown on the maintenance pages)
// One snapshot of the application, server, database, background worker,
// storage and every third-party integration.
//  - checks run in parallel, each with its own timeout, so one slow
//    provider never holds up the rest
//  - live provider calls (SMTP login, Daraja/PayPal OAuth, Paystack, R2
//    listing) are cached for minutes; the snapshot itself for seconds
//  - never returns credentials, only whether they work
// ══════════════════════════════════════════════════════════════════════

import os from 'os';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { monitorEventLoopDelay } from 'perf_hooks';
import axios from 'axios';
import appConfig from '../config/app';
import PlatformHealthModel from '../models/platformHealth.model';
import PlatformPaymentSettingsModel, { isPlaceholderCredential } from '../models/platformSettings.model';
import { SmsModel } from '../models/sms.model';
import { emailService } from './email.service';
import { storageService } from './storage.service';
import { isPushServerConfigured } from './push.service';
import logger from '../utils/logger';

const hLogger = logger.child('PlatformHealth');

export type HealthStatus = 'ok' | 'warn' | 'down' | 'off';

export interface HealthItem {
  key: string;
  name: string;
  status: HealthStatus;
  summary: string;
  detail?: string;
  checkedAt?: string;
  live?: boolean;
}

export interface HealthReport {
  generatedAt: string;
  overall: HealthStatus;
  counts: Record<HealthStatus, number>;
  app: {
    status: HealthStatus;
    version: string;
    nodeVersion: string;
    environment: string;
    uptimeSec: number;
    instance: string;
    memory: { rssBytes: number; heapUsedBytes: number; heapTotalBytes: number };
    eventLoopLagMs: { mean: number; p99: number };
    processes: Array<{ name: string; status: string; memoryBytes: number; cpu: number; restarts: number; uptimeSec: number }>;
  };
  server: {
    status: HealthStatus;
    hostname: string;
    platform: string;
    uptimeSec: number;
    cpu: { cores: number; load1: number; load5: number; load15: number; loadPct: number };
    memory: { totalBytes: number; usedBytes: number; availableBytes: number; pct: number };
    disk: { path: string; totalBytes: number; usedBytes: number; freeBytes: number; pct: number; inodesPct: number | null; writable: boolean } | null;
  };
  database: {
    status: HealthStatus;
    latencyMs: number | null;
    version: string | null;
    sizeBytes: number | null;
    connections: { used: number; max: number } | null;
    pool: { total: number; idle: number; waiting: number };
    error?: string;
  };
  queue: {
    status: HealthStatus;
    pending: number;
    running: number;
    failed24h: number;
    failedTotal: number;
    oldestPendingSec: number | null;
    schedulerLastTickSec: number | null;
  };
  storage: {
    status: HealthStatus;
    provider: 'r2' | 'local';
    label: string;
    bytes: number | null;
    objects: number | null;
    truncated: boolean;
    checkedAt: string | null;
    error?: string;
  };
  integrations: HealthItem[];
}

// ── Helpers ───────────────────────────────────────────────────────────

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label}: no response within ${Math.round(ms / 1000)}s`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

/** Cache a slow check for `ttlMs`; concurrent callers share one in-flight run. */
function cached<T>(ttlMs: number, fn: () => Promise<T>): (force?: boolean) => Promise<{ value: T; at: number }> {
  let entry: { value: T; at: number } | null = null;
  let inflight: Promise<{ value: T; at: number }> | null = null;
  return (force = false) => {
    if (!force && entry && Date.now() - entry.at < ttlMs) return Promise.resolve(entry);
    if (!inflight) {
      inflight = fn()
        .then((value) => (entry = { value, at: Date.now() }))
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  };
}

function errMessage(err: any): string {
  const status = err?.response?.status;
  const body = err?.response?.data;
  const providerMsg = body?.error_description || body?.message || body?.errorMessage || (typeof body?.error === 'string' ? body.error : '');
  const base = status ? `HTTP ${status}${providerMsg ? `: ${providerMsg}` : ''}` : String(err?.message || err);
  return base.split('\n')[0].slice(0, 200);
}

function worst(statuses: HealthStatus[]): HealthStatus {
  if (statuses.includes('down')) return 'down';
  if (statuses.includes('warn')) return 'warn';
  return 'ok';
}

let appVersion = '';
function readVersion(): string {
  if (appVersion) return appVersion;
  try {
    appVersion = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')).version || 'unknown';
  } catch {
    appVersion = 'unknown';
  }
  return appVersion;
}

function readMemInfo(): { totalBytes: number; availableBytes: number } {
  // MemAvailable counts reclaimable cache as available; os.freemem() does not and overstates usage.
  try {
    const text = fs.readFileSync('/proc/meminfo', 'utf8');
    const kb = (key: string) => {
      const m = new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text);
      return m ? parseInt(m[1], 10) * 1024 : null;
    };
    const total = kb('MemTotal');
    const available = kb('MemAvailable');
    if (total && available !== null) return { totalBytes: total, availableBytes: available };
  } catch {
    // not Linux
  }
  return { totalBytes: os.totalmem(), availableBytes: os.freemem() };
}

// ── Individual checks ─────────────────────────────────────────────────

function pm2Processes(): Promise<HealthReport['app']['processes']> {
  return new Promise((resolve) => {
    execFile('pm2', ['jlist'], { timeout: 4000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve([]);
      try {
        const list = JSON.parse(stdout.slice(stdout.indexOf('[')));
        const appDir = process.cwd();
        resolve(
          list
            .filter((p: any) => String(p.pm2_env?.pm_cwd || '').startsWith(appDir) || /^pm-erp/.test(p.name))
            .map((p: any) => ({
              name: `${p.name}${p.pm2_env?.NODE_APP_INSTANCE !== undefined ? ` #${p.pm2_env.NODE_APP_INSTANCE}` : ''}`,
              status: String(p.pm2_env?.status || 'unknown'),
              memoryBytes: Number(p.monit?.memory || 0),
              cpu: Number(p.monit?.cpu || 0),
              restarts: Number(p.pm2_env?.restart_time || 0),
              uptimeSec: p.pm2_env?.pm_uptime ? Math.round((Date.now() - p.pm2_env.pm_uptime) / 1000) : 0,
            }))
        );
      } catch {
        resolve([]);
      }
    });
  });
}

async function checkApp(): Promise<HealthReport['app']> {
  const mem = process.memoryUsage();
  const processes = await pm2Processes();
  const lag = { mean: Math.round(loopDelay.mean / 1e6), p99: Math.round(loopDelay.percentile(99) / 1e6) };
  loopDelay.reset();
  const unhealthy = processes.filter((p) => p.status !== 'online');
  const status: HealthStatus = unhealthy.length ? 'down' : lag.p99 > 500 ? 'warn' : 'ok';
  return {
    status,
    version: readVersion(),
    nodeVersion: process.version,
    environment: appConfig.nodeEnv,
    uptimeSec: Math.round(process.uptime()),
    instance: `${os.hostname()} pid ${process.pid}${process.env.NODE_APP_INSTANCE !== undefined ? ` (instance ${process.env.NODE_APP_INSTANCE})` : ''}`,
    memory: { rssBytes: mem.rss, heapUsedBytes: mem.heapUsed, heapTotalBytes: mem.heapTotal },
    eventLoopLagMs: lag,
    processes,
  };
}

function checkServer(): HealthReport['server'] {
  const cores = os.cpus().length || 1;
  const [l1, l5, l15] = os.loadavg();
  const loadPct = Math.round((l5 / cores) * 100);
  const memInfo = readMemInfo();
  const usedMem = memInfo.totalBytes - memInfo.availableBytes;
  const memPct = Math.round((usedMem / memInfo.totalBytes) * 100);

  let disk: HealthReport['server']['disk'] = null;
  try {
    const st = fs.statfsSync(process.cwd());
    const total = st.blocks * st.bsize;
    const free = st.bavail * st.bsize;
    const used = total - st.bfree * st.bsize;
    let writable = true;
    try {
      fs.accessSync(process.cwd(), fs.constants.W_OK);
    } catch {
      writable = false;
    }
    disk = {
      path: process.cwd(),
      totalBytes: total,
      usedBytes: used,
      freeBytes: free,
      pct: total ? Math.round((used / (used + free)) * 100) : 0,
      inodesPct: st.files ? Math.round(((st.files - st.ffree) / st.files) * 100) : null,
      writable,
    };
  } catch {
    disk = null;
  }

  const statuses: HealthStatus[] = [
    memPct >= 95 ? 'down' : memPct >= 85 ? 'warn' : 'ok',
    loadPct >= 200 ? 'down' : loadPct >= 100 ? 'warn' : 'ok',
  ];
  if (disk) {
    statuses.push(disk.pct >= 95 || !disk.writable ? 'down' : disk.pct >= 85 ? 'warn' : 'ok');
    if (disk.inodesPct !== null) statuses.push(disk.inodesPct >= 95 ? 'down' : disk.inodesPct >= 85 ? 'warn' : 'ok');
  }

  return {
    status: worst(statuses),
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    uptimeSec: Math.round(os.uptime()),
    cpu: { cores, load1: +l1.toFixed(2), load5: +l5.toFixed(2), load15: +l15.toFixed(2), loadPct },
    memory: { totalBytes: memInfo.totalBytes, usedBytes: usedMem, availableBytes: memInfo.availableBytes, pct: memPct },
    disk,
  };
}

async function checkDatabase(): Promise<HealthReport['database']> {
  const started = Date.now();
  try {
    await withTimeout(PlatformHealthModel.ping(), 5000, 'Database');
    const latencyMs = Date.now() - started;
    const r = await withTimeout(PlatformHealthModel.dbStats(), 5000, 'Database');
    const connPct = r.max ? (r.used / r.max) * 100 : 0;
    const poolNow = PlatformHealthModel.poolStats();
    const status: HealthStatus = latencyMs > 1000 || connPct >= 95 ? 'down' : latencyMs > 200 || connPct >= 80 || poolNow.waiting > 5 ? 'warn' : 'ok';
    return {
      status,
      latencyMs,
      version: `PostgreSQL ${r.version}`,
      sizeBytes: r.sizeBytes,
      connections: { used: r.used, max: r.max },
      pool: poolNow,
    };
  } catch (err: any) {
    return { status: 'down', latencyMs: null, version: null, sizeBytes: null, connections: null, pool: PlatformHealthModel.poolStats(), error: errMessage(err) };
  }
}

async function checkQueue(): Promise<HealthReport['queue']> {
  try {
    const r = await withTimeout(PlatformHealthModel.queueStats(), 5000, 'Job queue');
    const oldest = r.oldestPendingSec;
    const lastTick = r.schedulerLastTickSec;
    // cron.broadcasts claims a slot every minute, so a stale slot means no worker is running the scheduler.
    const status: HealthStatus =
      lastTick === null || lastTick > 300 || (oldest !== null && oldest > 1800)
        ? 'down'
        : (oldest !== null && oldest > 300) || r.failed24h > 0
          ? 'warn'
          : 'ok';
    return {
      status,
      pending: r.pending,
      running: r.running,
      failed24h: r.failed24h,
      failedTotal: r.failedTotal,
      oldestPendingSec: oldest,
      schedulerLastTickSec: lastTick,
    };
  } catch {
    return { status: 'down', pending: 0, running: 0, failed24h: 0, failedTotal: 0, oldestPendingSec: null, schedulerLastTickSec: null };
  }
}

const r2Usage = cached(10 * 60_000, () => withTimeout(storageService.getBucketUsage(), 25_000, 'Cloudflare R2'));
const localUsage = cached(10 * 60_000, async () => storageService.getLocalUploadsUsage());

async function checkStorage(force: boolean): Promise<HealthReport['storage']> {
  if (!storageService.usesR2) {
    const { value, at } = await localUsage(force);
    return {
      status: 'ok',
      provider: 'local',
      label: `Local disk (${value.path})`,
      bytes: value.bytes,
      objects: value.files,
      truncated: value.truncated,
      checkedAt: new Date(at).toISOString(),
    };
  }
  try {
    const { value, at } = await r2Usage(force);
    return {
      status: value.latencyMs > 15_000 ? 'warn' : 'ok',
      provider: 'r2',
      label: `Cloudflare R2 (${value.bucket})`,
      bytes: value.bytes,
      objects: value.objects,
      truncated: value.truncated,
      checkedAt: new Date(at).toISOString(),
    };
  } catch (err: any) {
    return { status: 'down', provider: 'r2', label: 'Cloudflare R2', bytes: null, objects: null, truncated: false, checkedAt: new Date().toISOString(), error: errMessage(err) };
  }
}

// Live provider credential checks (cached: they call external APIs)
const LIVE_TTL = 5 * 60_000;

const smtpCheck = cached(LIVE_TTL, () => emailService.checkPlatformSmtp(8000));

const darajaCheck = cached(LIVE_TTL, async () => {
  const s = await PlatformPaymentSettingsModel.getSettings();
  const base = s.mpesaEnvironment === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
  const auth = Buffer.from(`${s.mpesaConsumerKey.trim()}:${s.mpesaConsumerSecret.trim()}`).toString('base64');
  const started = Date.now();
  const res = await axios.get(`${base}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${auth}` },
    timeout: 8000,
  });
  if (!res.data?.access_token) throw new Error('No access token returned');
  return Date.now() - started;
});

const paystackCheck = cached(LIVE_TTL, async () => {
  const s = await PlatformPaymentSettingsModel.getSettings();
  const started = Date.now();
  // A light authenticated call: confirms the secret key is accepted.
  await axios.get('https://api.paystack.co/bank?perPage=1', {
    headers: { Authorization: `Bearer ${s.cardSecretKey.trim()}` },
    timeout: 8000,
  });
  return Date.now() - started;
});

const paypalCheck = cached(LIVE_TTL, async () => {
  const s = await PlatformPaymentSettingsModel.getSettings();
  const base = s.paypalEnvironment === 'production' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
  const auth = Buffer.from(`${s.paypalClientId.trim()}:${s.paypalClientSecret.trim()}`).toString('base64');
  const started = Date.now();
  await axios.post(`${base}/v1/oauth2/token`, 'grant_type=client_credentials', {
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 8000,
  });
  return Date.now() - started;
});

async function liveItem(
  base: Omit<HealthItem, 'status' | 'summary'>,
  check: (force?: boolean) => Promise<{ value: number; at: number }>,
  force: boolean,
  okSummary: (ms: number) => string
): Promise<HealthItem> {
  try {
    const { value, at } = await check(force);
    return { ...base, status: value > 4000 ? 'warn' : 'ok', summary: okSummary(value), checkedAt: new Date(at).toISOString(), live: true };
  } catch (err: any) {
    return { ...base, status: 'down', summary: 'Check failed', detail: errMessage(err), checkedAt: new Date().toISOString(), live: true };
  }
}

async function checkIntegrations(force: boolean): Promise<HealthItem[]> {
  let s: Awaited<ReturnType<typeof PlatformPaymentSettingsModel.getSettings>> | null = null;
  try {
    s = await PlatformPaymentSettingsModel.getSettings();
  } catch (err: any) {
    hLogger.warn('Could not load platform settings for health check', { error: err?.message });
  }
  const filled = (...vals: Array<string | null | undefined>) => vals.every((v) => v && !isPlaceholderCredential(v));
  const items: Array<Promise<HealthItem>> = [];

  // Email (SMTP)
  items.push(
    (async (): Promise<HealthItem> => {
      try {
        const { value: r, at } = await smtpCheck(force);
        const base = { key: 'smtp', name: 'Email (SMTP)', checkedAt: new Date(at).toISOString(), live: true };
        if (!r.configured) return { ...base, status: 'off', summary: 'Not configured: emails are only logged' };
        if (!r.ok) return { ...base, status: 'down', summary: 'Login failed', detail: r.error };
        return { ...base, status: r.enabled ? 'ok' : 'warn', summary: r.enabled ? 'Connected and authenticated' : 'Connected, but platform email is switched off' };
      } catch (err: any) {
        return { key: 'smtp', name: 'Email (SMTP)', status: 'down', summary: 'Check failed', detail: errMessage(err) };
      }
    })()
  );

  // M-Pesa Daraja
  if (s && s.mpesaEnabled && filled(s.mpesaConsumerKey, s.mpesaConsumerSecret)) {
    items.push(liveItem({ key: 'mpesa', name: `M-Pesa Daraja (${s.mpesaEnvironment})` }, darajaCheck, force, (ms) => `OAuth token issued in ${ms} ms`));
  } else {
    items.push(Promise.resolve({ key: 'mpesa', name: 'M-Pesa Daraja', status: 'off' as HealthStatus, summary: s?.mpesaEnabled ? 'Enabled, but credentials are missing' : 'Disabled' }));
  }

  // Paystack (cards)
  if (s && s.cardEnabled && s.cardProvider === 'PAYSTACK' && filled(s.cardSecretKey)) {
    items.push(liveItem({ key: 'paystack', name: 'Paystack (cards)' }, paystackCheck, force, (ms) => `Secret key accepted (${ms} ms)`));
  } else {
    items.push(Promise.resolve({ key: 'paystack', name: 'Paystack (cards)', status: 'off' as HealthStatus, summary: s?.cardEnabled ? 'Enabled, but the secret key is missing' : 'Disabled' }));
  }

  // PayPal
  if (s && s.paypalEnabled && filled(s.paypalClientId, s.paypalClientSecret)) {
    items.push(liveItem({ key: 'paypal', name: `PayPal (${s.paypalEnvironment})` }, paypalCheck, force, (ms) => `OAuth token issued in ${ms} ms`));
  } else {
    items.push(Promise.resolve({ key: 'paypal', name: 'PayPal', status: 'off' as HealthStatus, summary: s?.paypalEnabled ? 'Enabled, but credentials are missing' : 'Disabled' }));
  }

  // WhatsApp (configuration + webhook activity; no live call to Meta)
  items.push(
    Promise.resolve(((): HealthItem => {
      const base = { key: 'whatsapp', name: 'WhatsApp Business (Meta)' };
      if (!s || !s.platformWhatsappEnabled) return { ...base, status: 'off', summary: 'Disabled' };
      if (!filled(s.platformWhatsappPhoneNumberId, s.platformWhatsappAccessTokenEnc)) return { ...base, status: 'warn', summary: 'Enabled, but credentials are missing' };
      const last = s.platformWhatsappWebhookLastEventAt;
      return {
        ...base,
        status: s.platformWhatsappWebhookVerifiedAt ? 'ok' : 'warn',
        summary: s.platformWhatsappWebhookVerifiedAt ? 'Configured, webhook verified' : 'Configured, webhook not verified yet',
        detail: last ? `Last delivery receipt ${new Date(last).toISOString()}` : 'No delivery receipts received yet',
      };
    })())
  );

  // SMS providers (configuration, last test, and recent delivery failures)
  items.push(
    (async (): Promise<HealthItem> => {
      const base = { key: 'sms', name: 'SMS gateways' };
      try {
        const [settings, providers, recent] = await Promise.all([
          SmsModel.getPlatformSettings(),
          SmsModel.listPlatformProviders(),
          PlatformHealthModel.smsLast24h(),
        ]);
        const enabled = providers.filter((p) => p.isEnabled);
        const failedTests = enabled.filter((p) => p.lastTestOk === false).map((p) => p.provider);
        const traffic = recent.total ? `${recent.failed} of ${recent.total} SMS failed in 24 h` : 'No SMS sent in 24 h';
        if (!enabled.length) return { ...base, status: 'off', summary: 'No platform provider enabled', detail: traffic };
        const failRate = recent.total ? recent.failed / recent.total : 0;
        return {
          ...base,
          status: failRate > 0.5 && recent.total >= 5 ? 'down' : failedTests.length || failRate > 0.1 ? 'warn' : 'ok',
          summary: `${enabled.length} provider(s) enabled${settings.defaultProvider ? `, default ${settings.defaultProvider}` : ''}`,
          detail: failedTests.length ? `Last test failed: ${failedTests.join(', ')}. ${traffic}` : traffic,
        };
      } catch (err: any) {
        return { ...base, status: 'warn', summary: 'Could not read SMS status', detail: errMessage(err) };
      }
    })()
  );

  // Firebase push
  items.push(
    Promise.resolve({
      key: 'push',
      name: 'Firebase push notifications',
      status: (isPushServerConfigured() ? 'ok' : 'off') as HealthStatus,
      summary: isPushServerConfigured() ? 'Service account configured' : 'Not configured: in-app notifications only',
    })
  );

  // Google sign-in
  items.push(
    Promise.resolve(((): HealthItem => {
      const base = { key: 'google', name: 'Google sign-in (OAuth)' };
      if (!s || !s.googleOauthEnabled) return { ...base, status: 'off', summary: 'Disabled' };
      return filled(s.googleClientId, s.googleClientSecret)
        ? { ...base, status: 'ok', summary: 'Configured' }
        : { ...base, status: 'warn', summary: 'Enabled, but credentials are missing' };
    })())
  );

  // KRA eTIMS (tenant-level integration: report the submission queue)
  items.push(
    (async (): Promise<HealthItem> => {
      const base = { key: 'etims', name: 'KRA eTIMS e-invoicing' };
      try {
        const r = await PlatformHealthModel.etimsLast7d();
        if (!r.failed && !r.pending) return { ...base, status: 'ok', summary: 'No failed or waiting submissions (7 days)' };
        return {
          ...base,
          status: r.failed ? 'warn' : 'ok',
          summary: `${r.failed} failed, ${r.pending} waiting (7 days)`,
          detail: r.failed ? 'Failed invoices can be retried from the invoice page.' : undefined,
        };
      } catch {
        return { ...base, status: 'off', summary: 'Not in use' };
      }
    })()
  );

  return Promise.all(items);
}

// ── Report ────────────────────────────────────────────────────────────

let lastReport: { at: number; report: HealthReport } | null = null;
let reportInflight: Promise<HealthReport> | null = null;
const REPORT_TTL_MS = 20_000;

export class PlatformHealthService {
  /** `force` re-runs the live provider checks too (the admin's "Refresh" button). */
  static async getReport(force = false): Promise<HealthReport> {
    if (!force && lastReport && Date.now() - lastReport.at < REPORT_TTL_MS) return lastReport.report;
    if (reportInflight) return reportInflight;
    reportInflight = this.build(force).finally(() => {
      reportInflight = null;
    });
    return reportInflight;
  }

  private static async build(force: boolean): Promise<HealthReport> {
    const [app, database, queue, storage, integrations] = await Promise.all([
      checkApp(),
      checkDatabase(),
      checkQueue(),
      checkStorage(force).catch((err): HealthReport['storage'] => ({
        status: 'down', provider: storageService.usesR2 ? 'r2' : 'local', label: 'Storage', bytes: null, objects: null, truncated: false, checkedAt: null, error: errMessage(err),
      })),
      withTimeout(checkIntegrations(force), 20_000, 'Integrations').catch((err): HealthItem[] => [
        { key: 'integrations', name: 'Integrations', status: 'warn', summary: 'Checks did not finish', detail: errMessage(err) },
      ]),
    ]);
    const server = checkServer();

    const all: HealthStatus[] = [app.status, server.status, database.status, queue.status, storage.status, ...integrations.map((i) => i.status)];
    const counts: Record<HealthStatus, number> = { ok: 0, warn: 0, down: 0, off: 0 };
    for (const st of all) counts[st] += 1;
    // The platform is down when the database is; degraded when anything else is unhealthy.
    const overall: HealthStatus = database.status === 'down' ? 'down' : worst(all.filter((st) => st !== 'off'));

    const report: HealthReport = { generatedAt: new Date().toISOString(), overall, counts, app, server, database, queue, storage, integrations };
    lastReport = { at: Date.now(), report };
    return report;
  }
}

export default PlatformHealthService;
