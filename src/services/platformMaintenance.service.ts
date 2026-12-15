// ══════════════════════════════════════════════════════════════════════
// Platform Maintenance Windows
//  - the admin schedules a window with a WYSIWYG description
//  - users see a banner while it runs (and, optionally, an advance notice)
//  - optional lockdown: every create / edit / delete by non-admin users is
//    refused while the window is active (see middleware/platformMaintenance)
//  - optional email notice to a chosen audience, sent through the email
//    broadcast pipeline (batched, retried, reported like any broadcast)
// ══════════════════════════════════════════════════════════════════════

import appConfig from '../config/app';
import {
  PlatformMaintenanceModel,
  MaintenanceWindow,
  MaintenanceWindowInput,
  maintenanceState,
} from '../models/platformMaintenance.model';
import {
  AudienceFilters,
  BroadcastAudience,
  BroadcastModel,
  BROADCAST_AUDIENCES,
  AUDIENCE_ROLES,
} from '../models/broadcast.model';
import { BroadcastService, BroadcastInput, sanitizeBroadcastHtml, htmlToText } from './broadcast.service';
import logger from '../utils/logger';
import { formatUtc, timeToken } from '../utils/zonedTime';

const mLogger = logger.child('PlatformMaintenance');

const MAX_WINDOW_DAYS = 14;
const CACHE_TTL_MS = Math.max(1000, parseInt(process.env.MAINTENANCE_CACHE_TTL_MS || '15000', 10) || 15000);

// ── Formatting ────────────────────────────────────────────────────────
// Users are spread across time zones: pages show times in the viewer's zone (converted in the
// browser), emails in each recipient's chosen zone, and server text falls back to UTC.

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatDuration(startsAt: Date, endsAt: Date): string {
  const mins = Math.max(0, Math.round((endsAt.getTime() - startsAt.getTime()) / 60000));
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const rest = mins % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days} day${days === 1 ? '' : 's'}`);
  if (hours) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
  if (rest || !parts.length) parts.push(`${rest} minute${rest === 1 ? '' : 's'}`);
  return parts.join(' ');
}

// ── Input parsing ─────────────────────────────────────────────────────

/**
 * Turn the browser's local "YYYY-MM-DDTHH:MM" plus its getTimezoneOffset()
 * (minutes, positive west of UTC) into an absolute time.
 */
function parseAbsolute(raw: unknown): Date | null {
  const value = String(raw || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(value)) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseLocalDateTime(raw: unknown, tzOffsetMin: number): Date | null {
  const value = String(raw || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const d = new Date(new Date(`${value}:00Z`).getTime() + tzOffsetMin * 60_000);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function defaultEmailSubject(title: string): string {
  return `Scheduled maintenance: ${title}`.slice(0, 250);
}

export function parseMaintenanceInput(
  body: Record<string, any>,
  opts: { existing?: MaintenanceWindow | null; forPreview?: boolean } = {}
): { input?: MaintenanceWindowInput; error?: string } {
  const str = (v: any, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const arr = (v: any): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []).map(String);

  const title = str(body.title, 200);
  if (!title) return { error: 'Give the maintenance a title.' };

  const tzOffset = Math.max(-840, Math.min(840, parseInt(String(body.tzOffset ?? '0'), 10) || 0));
  // The browser sends the exact moment in UTC (startsAtUtc), computed with the zone rules for the
  // chosen date, so a daylight-saving change before the window cannot shift it. The local value
  // plus today's offset is only a fallback.
  const startsAt = parseAbsolute(body.startsAtUtc) || parseLocalDateTime(body.startsAt, tzOffset);
  const endsAt = parseAbsolute(body.endsAtUtc) || parseLocalDateTime(body.endsAt, tzOffset);
  if (!startsAt) return { error: 'Choose the date and time the maintenance starts.' };
  if (!endsAt) return { error: 'Choose the date and time the maintenance ends.' };
  if (endsAt.getTime() <= startsAt.getTime()) return { error: 'The end time must be after the start time.' };
  if (endsAt.getTime() - startsAt.getTime() > MAX_WINDOW_DAYS * 86_400_000) {
    return { error: `A maintenance window can last at most ${MAX_WINDOW_DAYS} days.` };
  }
  if (!opts.forPreview && endsAt.getTime() <= Date.now()) return { error: 'The end time is already in the past.' };
  // A new window may not start in the past (more than a minute of form-filling slack);
  // an existing one that has already started keeps its start time.
  const alreadyStarted = opts.existing && opts.existing.startsAt.getTime() <= Date.now();
  if (!opts.forPreview && !alreadyStarted && startsAt.getTime() < Date.now() - 5 * 60_000) {
    return { error: 'The start time is in the past. Use "Start now" on an existing window, or pick a future time.' };
  }

  const noticeHours = Math.max(0, Math.min(336, parseInt(String(body.noticeHours ?? '24'), 10) || 0));
  const descriptionHtml = sanitizeBroadcastHtml(typeof body.descriptionHtml === 'string' ? body.descriptionHtml : '');

  const emailEnabled = body.emailEnabled === '1' || body.emailEnabled === true;
  const audience = (BROADCAST_AUDIENCES.map((a) => a.value) as string[]).includes(body.audience)
    ? (body.audience as BroadcastAudience)
    : 'ALL_USERS';
  const roles = arr(body.roles).filter((r) => AUDIENCE_ROLES.includes(r));
  if (emailEnabled && audience === 'CUSTOM_ROLES' && !roles.length) {
    return { error: 'Pick at least one role to email, or choose another audience.' };
  }
  const billingMode = ['SUBSCRIPTION', 'PAY_PER_DOC'].includes(body.billingMode) ? body.billingMode : 'ANY';

  return {
    input: {
      title,
      descriptionHtml,
      startsAt: alreadyStarted ? opts.existing!.startsAt : startsAt,
      endsAt,
      lockWrites: body.lockWrites === '1' || body.lockWrites === true,
      noticeHours,
      emailEnabled,
      emailSubject: str(body.emailSubject, 250) || null,
      emailAudience: audience,
      emailAudienceFilters: {
        roles,
        billingMode,
        planIds: arr(body.planIds).slice(0, 50),
        includeInactiveTenants: body.includeInactiveTenants === '1',
        includeClientPortal: body.includeClientPortal === '1',
      } as AudienceFilters,
      // Maintenance is a service notice: the admin may choose to reach unsubscribed users too.
      emailRespectUnsubscribes: body.ignoreUnsubscribes !== '1',
    },
  };
}

// ── Email notice ──────────────────────────────────────────────────────

type EmailSource = Pick<MaintenanceWindow, 'title' | 'descriptionHtml' | 'startsAt' | 'endsAt' | 'lockWrites'>;

/** Body of the email notice: a summary table of the window followed by the admin's description. */
export function buildMaintenanceEmailBody(w: EmailSource, opts: { updated?: boolean } = {}): string {
  const appName = escapeHtml(appConfig.appName);
  const cell = 'padding:8px 12px;border-bottom:1px solid #eef0f3;font-size:14px;vertical-align:top';
  const label = `${cell};color:#6b7280;width:120px`;
  const row = (k: string, v: string) => `<tr><td style="${label}">${k}</td><td style="${cell}">${v}</td></tr>`;

  const impact = w.lockWrites
    ? '<strong>Read-only.</strong> You can sign in and view your data, but creating, editing and deleting records is paused until the maintenance ends.'
    : 'You can keep working as normal. Some pages may be briefly slower or unavailable.';

  const intro = opts.updated
    ? `<p>The scheduled maintenance on ${appName} has been <strong>updated</strong>. Here are the new details.</p>`
    : `<p>We have scheduled maintenance on ${appName}. Here is what to expect.</p>`;

  const description = w.descriptionHtml && (htmlToText(w.descriptionHtml) || /<img\b/i.test(w.descriptionHtml))
    ? `<div style="margin:20px 0">${w.descriptionHtml}</div>`
    : '';

  return sanitizeBroadcastHtml(`
<p>Hi {{first_name}},</p>
${intro}
<h2 style="font-size:18px;margin:20px 0 8px">${escapeHtml(w.title)}</h2>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e5e7eb;border-radius:8px;margin:12px 0">
<tbody>
${row('Starts', timeToken(w.startsAt))}
${row('Ends', timeToken(w.endsAt))}
${row('Duration', escapeHtml(formatDuration(w.startsAt, w.endsAt)))}
${row('Impact', impact)}
</tbody>
</table>
${description}
<p style="font-size:13px;color:#6b7280">Times are shown in the time zone set in your notification preferences, or in UTC if you have not set one. In the app they appear in your device's local time.</p>
<p>A banner in the app will show while the maintenance is underway. Thank you for your patience.</p>
<p>The ${appName} team</p>`);
}

function toBroadcastInput(w: MaintenanceWindow | MaintenanceWindowInput, opts: { updated?: boolean } = {}): BroadcastInput {
  const subject = (w.emailSubject || defaultEmailSubject(w.title)).slice(0, 250);
  return {
    name: `Maintenance: ${w.title}${opts.updated ? ' (update)' : ''}`.slice(0, 200),
    subject: opts.updated && !/^updated\b/i.test(subject) ? `Updated: ${subject}`.slice(0, 250) : subject,
    preheader: `${formatUtc(w.startsAt)} to ${formatUtc(w.endsAt)}`.slice(0, 250),
    category: 'MAINTENANCE',
    htmlBody: buildMaintenanceEmailBody(w, opts),
    audience: w.emailAudience,
    audienceFilters: w.emailAudienceFilters,
    respectUnsubscribes: w.emailRespectUnsubscribes,
    fromName: null,
    replyTo: null,
  };
}

/** The broadcast-shaped input used for the preview, test send and audience count. */
export function previewBroadcastInput(input: MaintenanceWindowInput): BroadcastInput {
  return toBroadcastInput(input);
}

// ── Live state (cached per process) ───────────────────────────────────

export interface LiveMaintenance {
  /** The window running now (a locking one is preferred when several overlap). */
  active: MaintenanceWindow | null;
  /** The next window whose advance-notice period has begun. */
  upcoming: MaintenanceWindow | null;
  /** True while an active window halts create / edit / delete. */
  lockdown: boolean;
  /** When the lockdown lifts (latest end among active locking windows). */
  lockdownEndsAt: Date | null;
}

const EMPTY: LiveMaintenance = { active: null, upcoming: null, lockdown: false, lockdownEndsAt: null };
let cache: { at: number; value: LiveMaintenance; windows: MaintenanceWindow[] } | null = null;
let inflight: Promise<MaintenanceWindow[]> | null = null;
let warnedMissingTable = false;

function computeLive(windows: MaintenanceWindow[], now: Date = new Date()): LiveMaintenance {
  const active = windows.filter((w) => maintenanceState(w, now) === 'ACTIVE');
  const locking = active.filter((w) => w.lockWrites);
  const upcoming = windows.find((w) => maintenanceState(w, now) === 'UPCOMING') || null;
  return {
    active: locking[0] || active[0] || null,
    upcoming,
    lockdown: locking.length > 0,
    lockdownEndsAt: locking.length ? new Date(Math.max(...locking.map((w) => w.endsAt.getTime()))) : null,
  };
}

export class PlatformMaintenanceService {
  /**
   * Current banner / lockdown state. Read on every request, so the query
   * result is cached briefly; state is recomputed against the clock on each
   * call so a window starts and ends on time even within the cache period.
   */
  static async getLive(): Promise<LiveMaintenance> {
    const now = Date.now();
    if (cache && now - cache.at < CACHE_TTL_MS) return computeLive(cache.windows);
    try {
      inflight = inflight || PlatformMaintenanceModel.findLive();
      const windows = await inflight;
      cache = { at: Date.now(), windows, value: computeLive(windows) };
      return cache.value;
    } catch (err: any) {
      // Before the migration runs the table is missing: stay quiet and show nothing.
      if (err?.code === '42P01') {
        if (!warnedMissingTable) {
          warnedMissingTable = true;
          mLogger.warn('platform_maintenance_windows table is missing; run the database migration');
        }
      } else {
        mLogger.error('Could not load maintenance windows', { error: err?.message });
      }
      // Keep serving the last known state rather than dropping an active lockdown on a DB blip.
      return cache ? computeLive(cache.windows) : EMPTY;
    } finally {
      inflight = null;
    }
  }

  /** Drop this process's cache after an admin change (other processes refresh within the TTL). */
  static invalidate(): void {
    cache = null;
  }

  static async create(input: MaintenanceWindowInput, userId: string | null): Promise<{ id: string; emailMessage: string | null }> {
    const id = await PlatformMaintenanceModel.create(input, userId);
    this.invalidate();
    const emailMessage = input.emailEnabled ? await this.sendEmailNotice(id, { updated: false }) : null;
    return { id, emailMessage };
  }

  static async update(
    id: string,
    input: MaintenanceWindowInput,
    opts: { resendEmail: boolean }
  ): Promise<{ ok: boolean; message: string }> {
    const ok = await PlatformMaintenanceModel.update(id, input);
    this.invalidate();
    if (!ok) return { ok: false, message: 'Finished or cancelled maintenance can no longer be edited.' };
    const w = await PlatformMaintenanceModel.findById(id);
    let message = 'Maintenance updated.';
    if (w && w.emailEnabled && (!w.emailSentAt || opts.resendEmail)) {
      message += ` ${await this.sendEmailNotice(id, { updated: Boolean(w.emailSentAt) })}`;
    }
    return { ok: true, message };
  }

  /** Create a MAINTENANCE broadcast for the window and queue it for sending now. */
  static async sendEmailNotice(id: string, opts: { updated: boolean }): Promise<string> {
    const w = await PlatformMaintenanceModel.findById(id);
    if (!w) return 'Email not sent: maintenance not found.';
    if (maintenanceState(w) === 'COMPLETED' || maintenanceState(w) === 'CANCELLED') {
      return 'Email not sent: this maintenance is no longer scheduled.';
    }
    try {
      const input = toBroadcastInput(w, opts);
      const audience = await BroadcastModel.countAudience(input.audience, input.audienceFilters, input.respectUnsubscribes, input.category);
      if (audience.total === 0) return 'Email not sent: no users match the chosen audience.';
      const broadcastId = await BroadcastService.create(input, w.createdBy);
      const sent = await BroadcastService.sendNow(broadcastId);
      if (!sent.ok) return `Email not sent: ${sent.message}`;
      await PlatformMaintenanceModel.markEmailQueued(id, broadcastId);
      return `Emailing ${audience.total.toLocaleString()} user(s).`;
    } catch (err: any) {
      mLogger.error('Could not queue maintenance email', { id, error: err?.message });
      return 'The maintenance was saved, but the email could not be queued.';
    }
  }

  static async cancel(id: string): Promise<{ ok: boolean; message: string }> {
    const ok = await PlatformMaintenanceModel.cancel(id);
    this.invalidate();
    return ok
      ? { ok: true, message: 'Maintenance cancelled. Banners and any lockdown are lifted.' }
      : { ok: false, message: 'Only upcoming or active maintenance can be cancelled.' };
  }

  static async startNow(id: string): Promise<{ ok: boolean; message: string }> {
    const ok = await PlatformMaintenanceModel.startNow(id);
    this.invalidate();
    return ok ? { ok: true, message: 'Maintenance started.' } : { ok: false, message: 'Only upcoming maintenance can be started.' };
  }

  static async endNow(id: string): Promise<{ ok: boolean; message: string }> {
    const ok = await PlatformMaintenanceModel.endNow(id);
    this.invalidate();
    return ok
      ? { ok: true, message: 'Maintenance ended. Users can create and edit again.' }
      : { ok: false, message: 'Only active maintenance can be ended.' };
  }

  static async extend(id: string, minutes: number): Promise<{ ok: boolean; message: string }> {
    const mins = Math.round(minutes);
    if (!Number.isFinite(mins) || mins < 5 || mins > 24 * 60) return { ok: false, message: 'Extend by between 5 minutes and 24 hours.' };
    const ok = await PlatformMaintenanceModel.extend(id, mins);
    this.invalidate();
    return ok ? { ok: true, message: `Maintenance extended by ${formatDuration(new Date(0), new Date(mins * 60_000))}.` } : { ok: false, message: 'Only upcoming or active maintenance can be extended.' };
  }

  static async delete(id: string): Promise<{ ok: boolean; message: string }> {
    const ok = await PlatformMaintenanceModel.delete(id);
    return ok ? { ok: true, message: 'Removed from history.' } : { ok: false, message: 'Only finished or cancelled maintenance can be deleted.' };
  }
}

// ── Lockdown rules ────────────────────────────────────────────────────

/** Writes that stay open during a lockdown (sign in/out, provider webhooks, unsubscribe, cookie choice, notifications). */
const WRITE_ALLOWLIST: RegExp[] = [
  /^\/auth\/(login|logout)$/,
  /^\/api\//, // payment & messaging provider callbacks: dropping them would lose payments
  /^\/subscription\/mpesa-callback$/, // legacy callback alias outside /api
  /^\/e\//, // broadcast unsubscribe
  /^\/analytics\/consent$/,
  /^\/notifications(\/|$)/, // mark read, device tokens: not business records
];

/** GET pages whose only purpose is to create or edit something. */
const FORM_PAGE = /\/(new|create|edit)$/i;

export function isBlockedDuringLockdown(method: string, originalUrl: string): boolean {
  const m = String(method || 'GET').toUpperCase();
  const path = String(originalUrl || '').split('?')[0].replace(/\/+$/, '') || '/';
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') {
    if (path.startsWith('/auth/') || path.startsWith('/docs')) return false;
    return FORM_PAGE.test(path);
  }
  return !WRITE_ALLOWLIST.some((re) => re.test(path));
}

export function lockdownMessage(endsAt: Date | null): string {
  const until = endsAt ? ` until ${formatUtc(endsAt)} (see the banner for your local time)` : '';
  return `Platform maintenance is underway${until}. Creating, editing and deleting are paused; you can still view your data.`;
}

export default PlatformMaintenanceService;
