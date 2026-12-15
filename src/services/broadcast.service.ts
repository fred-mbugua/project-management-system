// ══════════════════════════════════════════════════════════════════════
// Platform Email Broadcasts
// Promotional emails, notices and changelog updates from the platform
// admin to organization owners or all users.
//  - rich HTML from the WYSIWYG editor is sanitised on save
//  - sending is queued: broadcast.start expands the audience into
//    recipient rows, broadcast.sendBatch sends them in small batches and
//    re-queues itself; a cron resumes stalled campaigns, so a crash or
//    deploy mid-send never loses or abandons recipients
//  - opens (pixel), clicks (signed redirect) and one-click unsubscribe
//    are tracked per recipient for reports
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import sanitizeHtml from 'sanitize-html';
import appConfig from '../config/app';
import { JobQueue } from '../queue/jobQueue';
import {
  BroadcastModel,
  BroadcastRow,
  BroadcastAudience,
  BroadcastCategory,
  AudienceFilters,
  BROADCAST_CATEGORIES,
  BROADCAST_AUDIENCES,
  AUDIENCE_ROLES,
  ALWAYS_RESPECT_UNSUBSCRIBE,
  isAlwaysSend,
} from '../models/broadcast.model';
import { emailService } from './email.service';
import { isPlausibleEmail } from '../utils/emailAddress';
import logger from '../utils/logger';
import { replaceTimeTokens } from '../utils/zonedTime';

const bLogger = logger.child('BroadcastService');

export const BATCH_SIZE = Math.max(1, parseInt(process.env.BROADCAST_BATCH_SIZE || '25', 10) || 25);
const MAX_ATTEMPTS_PER_RECIPIENT = 3;
const MAX_HTML_LENGTH = 400_000;

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'h1', 'h2', 'h3', 'h4', 'p', 'br', 'hr', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'sub', 'sup',
    'a', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'font', 'small',
  ],
  allowedAttributes: {
    a: ['href', 'title', 'target', 'style', 'data-button'],
    img: ['src', 'alt', 'width', 'height', 'style'],
    td: ['colspan', 'rowspan', 'style', 'align'],
    th: ['colspan', 'rowspan', 'style', 'align'],
    font: ['color'],
    '*': ['style', 'align'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['https', 'http', 'data'] },
  allowedStyles: {
    '*': {
      color: [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s,.%]+\)$/i, /^[a-z]+$/i],
      'background-color': [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s,.%]+\)$/i, /^[a-z]+$/i],
      'text-align': [/^(left|right|center|justify)$/],
      'font-size': [/^\d{1,2}(px|em|rem|%)$/],
      'font-weight': [/^(bold|normal|[1-9]00)$/],
      'font-style': [/^(italic|normal)$/],
      'text-decoration': [/^[a-z\s-]+$/],
      padding: [/^[\d\s.]+(px|em)?([\s\d.]+(px|em)?)*$/],
      margin: [/^[\d\s.a-z-]+$/],
      'border-radius': [/^\d{1,3}px$/],
      display: [/^(inline-block|block|inline)$/],
      width: [/^\d{1,4}(px|%)$/, /^auto$/],
      'max-width': [/^\d{1,4}(px|%)$/],
      height: [/^\d{1,4}px$/, /^auto$/],
      border: [/^[\w\s#().,%-]+$/],
      'line-height': [/^[\d.]+(px|em)?$/],
    },
  },
  transformTags: {
    a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }),
  },
};

export function sanitizeBroadcastHtml(html: string): string {
  return sanitizeHtml(String(html || '').slice(0, MAX_HTML_LENGTH), SANITIZE_OPTIONS);
}

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function linkSecret(): string {
  return process.env.BROADCAST_LINK_SECRET || appConfig.sessionSecret;
}

export function signClick(token: string, url: string): string {
  return crypto.createHmac('sha256', linkSecret()).update(`${token}|${url}`).digest('hex').slice(0, 32);
}

export function verifyClick(token: string, url: string, sig: string): boolean {
  const expected = signClick(token, url);
  if (typeof sig !== 'string' || sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
}

function baseUrl(): string {
  return (process.env.APP_URL || appConfig.appUrl || 'http://localhost:3000').replace(/\/$/, '');
}

/**
 * Replace personalisation tokens with HTML-escaped values. {{time:ISO}} becomes that moment in the
 * recipient's time zone (from their notification preferences), or in UTC when it is unknown.
 */
export function personalize(
  html: string,
  vars: { firstName?: string | null; email?: string; organization?: string | null; timeZone?: string | null }
): string {
  return replaceTimeTokens(html, vars.timeZone, escapeHtml)
    .replace(/\{\{\s*first_name\s*\}\}/gi, escapeHtml(vars.firstName || 'there'))
    .replace(/\{\{\s*email\s*\}\}/gi, escapeHtml(vars.email || ''))
    .replace(/\{\{\s*organization\s*\}\}/gi, escapeHtml(vars.organization || 'your organization'));
}

/** Point every http(s) link at the signed click-tracking redirect. */
export function rewriteLinks(html: string, token: string): string {
  return html.replace(/(<a\b[^>]*?\bhref=")(https?:\/\/[^"]+)(")/gi, (_m, pre, rawUrl, post) => {
    const url = rawUrl.replace(/&amp;/g, '&');
    const tracked = `${baseUrl()}/e/c/${token}?u=${encodeURIComponent(url)}&s=${signClick(token, url)}`;
    return `${pre}${escapeHtml(tracked)}${post}`;
  });
}

const CATEGORY_LABEL: Record<string, string> = Object.fromEntries(BROADCAST_CATEGORIES.map((c) => [c.value, c.label]));

/** Wrap campaign content in the platform's email layout. */
export function renderBroadcastEmail(params: {
  broadcast: Pick<BroadcastRow, 'subject' | 'preheader' | 'category' | 'htmlBody'>;
  recipient?: { token?: string; firstName?: string | null; email?: string; organization?: string | null; timeZone?: string | null } | null;
  forPreview?: boolean;
}): string {
  const { broadcast, recipient } = params;
  const appName = escapeHtml(appConfig.appName);
  let body = personalize(broadcast.htmlBody || '', {
    firstName: recipient?.firstName,
    email: recipient?.email,
    organization: recipient?.organization,
    timeZone: recipient?.timeZone,
  });
  // CTA buttons inserted by the editor carry data-button; give them email-safe inline styling.
  body = body.replace(/<a\b([^>]*?)data-button="1"([^>]*)>/gi, (_m, a, b) => {
    const attrs = `${a}${b}`.replace(/\sstyle="[^"]*"/i, '');
    return `<a${attrs} style="display:inline-block;background-color:#4f46e5;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600">`;
  });

  const token = recipient?.token;
  if (token && !params.forPreview) body = rewriteLinks(body, token);

  const unsubscribeUrl = token ? `${baseUrl()}/e/u/${token}` : `${baseUrl()}/e/u/preview`;
  // Maintenance notices are mandatory: no unsubscribe link (EmailService adds a subtle
  // "Get product updates" line for users who don't receive platform updates).
  const mandatory = isAlwaysSend(broadcast.category);
  const footer = mandatory
    ? `You are receiving this maintenance notice because you have an account on ${appName}. Maintenance notices are sent to every user.`
    : `You are receiving this email because you have an account on ${appName}.<br>
      <a href="${escapeHtml(unsubscribeUrl)}" style="color:#6b7280;text-decoration:underline">Unsubscribe from product updates</a>`;
  const pixel = token && !params.forPreview
    ? `<img src="${baseUrl()}/e/o/${token}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">`
    : '';
  const preheader = broadcast.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escapeHtml(broadcast.preheader)}</div>`
    : '';
  const categoryLabel = escapeHtml(CATEGORY_LABEL[broadcast.category] || 'Update');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(broadcast.subject)}</title></head>
<body style="margin:0;padding:0;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f5f7;padding:24px 12px">
<tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:620px;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb">
    <tr><td style="padding:20px 28px;border-bottom:1px solid #eef0f3">
      <span style="font-size:18px;font-weight:700;color:#111827">${appName}</span>
      <span style="float:right;font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:#4f46e5;background-color:#eef2ff;padding:4px 10px;border-radius:999px">${categoryLabel}</span>
    </td></tr>
    <tr><td style="padding:28px;font-size:15px;line-height:1.65">${body}</td></tr>
    <tr><td style="padding:18px 28px;background-color:#f9fafb;border-top:1px solid #eef0f3;font-size:12px;line-height:1.6;color:#6b7280">
      ${footer}
    </td></tr>
  </table>
</td></tr></table>
${pixel}
</body></html>`;
}

export function htmlToText(html: string): string {
  return sanitizeHtml(
    String(html || '')
      .replace(/<\/(p|div|h[1-4]|li|tr|blockquote)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n'),
    { allowedTags: [], allowedAttributes: {} }
  )
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface BroadcastInput {
  name: string;
  subject: string;
  preheader: string | null;
  category: BroadcastCategory;
  htmlBody: string;
  audience: BroadcastAudience;
  audienceFilters: AudienceFilters;
  respectUnsubscribes: boolean;
  fromName: string | null;
  replyTo: string | null;
}

export function parseBroadcastInput(body: Record<string, any>): { input?: BroadcastInput; error?: string } {
  const str = (v: any, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const arr = (v: any): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []).map(String);

  const subject = str(body.subject, 250);
  if (!subject) return { error: 'A subject line is required.' };
  const name = str(body.name, 200) || subject;
  const category = (BROADCAST_CATEGORIES.map((c) => c.value) as string[]).includes(body.category)
    ? (body.category as BroadcastCategory)
    : 'ANNOUNCEMENT';
  const audience = (BROADCAST_AUDIENCES.map((a) => a.value) as string[]).includes(body.audience)
    ? (body.audience as BroadcastAudience)
    : 'TENANT_OWNERS';
  const htmlBody = sanitizeBroadcastHtml(typeof body.htmlBody === 'string' ? body.htmlBody : '');
  const replyTo = str(body.replyTo, 255);
  if (replyTo && !isPlausibleEmail(replyTo)) return { error: 'The reply-to address is not a valid email.' };
  const billingMode = ['SUBSCRIPTION', 'PAY_PER_DOC'].includes(body.billingMode) ? body.billingMode : 'ANY';

  const respect = ALWAYS_RESPECT_UNSUBSCRIBE.includes(category) ? true : body.ignoreUnsubscribes !== '1';

  return {
    input: {
      name,
      subject,
      preheader: str(body.preheader, 250) || null,
      category,
      htmlBody,
      audience,
      audienceFilters: {
        roles: arr(body.roles).filter((r) => AUDIENCE_ROLES.includes(r)),
        billingMode,
        planIds: arr(body.planIds).slice(0, 50),
        includeInactiveTenants: body.includeInactiveTenants === '1',
        includeClientPortal: body.includeClientPortal === '1',
      },
      respectUnsubscribes: respect,
      fromName: str(body.fromName, 150) || null,
      replyTo: replyTo || null,
    },
  };
}

export class BroadcastService {
  static async create(input: BroadcastInput, userId: string | null): Promise<string> {
    return BroadcastModel.create({ ...input, createdBy: userId });
  }

  static async update(id: string, input: BroadcastInput): Promise<{ ok: boolean; message: string }> {
    const b = await BroadcastModel.findById(id);
    if (!b) return { ok: false, message: 'Broadcast not found.' };
    if (!['DRAFT', 'SCHEDULED'].includes(b.status)) return { ok: false, message: 'Only drafts and scheduled broadcasts can be edited.' };
    await BroadcastModel.update(id, input);
    return { ok: true, message: 'Broadcast saved.' };
  }

  static validateForSend(b: BroadcastRow): string | null {
    if (!b.subject.trim()) return 'Add a subject line before sending.';
    if (!htmlToText(b.htmlBody) && !/<img\b/i.test(b.htmlBody)) return 'The email body is empty.';
    return null;
  }

  static async sendNow(id: string): Promise<{ ok: boolean; message: string }> {
    const b = await BroadcastModel.findById(id);
    if (!b) return { ok: false, message: 'Broadcast not found.' };
    const problem = this.validateForSend(b);
    if (problem) return { ok: false, message: problem };
    const audience = await BroadcastModel.countAudience(b.audience, b.audienceFilters, b.respectUnsubscribes, b.category);
    if (audience.total === 0) return { ok: false, message: 'No recipients match this audience.' };
    if (!(await BroadcastModel.setStatus(id, 'SENDING', ['DRAFT', 'SCHEDULED']))) {
      return { ok: false, message: 'This broadcast has already been sent or is sending.' };
    }
    await JobQueue.enqueue('broadcast.start', { broadcastId: id }, { dedupeKey: `broadcast-start:${id}` });
    return { ok: true, message: `Sending to ${audience.total.toLocaleString()} recipient(s). Progress updates on the report page.` };
  }

  static async schedule(id: string, when: Date): Promise<{ ok: boolean; message: string }> {
    if (!(when instanceof Date) || Number.isNaN(when.getTime())) return { ok: false, message: 'Choose a valid date and time.' };
    if (when.getTime() < Date.now() + 60_000) return { ok: false, message: 'Schedule at least one minute in the future.' };
    const b = await BroadcastModel.findById(id);
    if (!b) return { ok: false, message: 'Broadcast not found.' };
    const problem = this.validateForSend(b);
    if (problem) return { ok: false, message: problem };
    const ok = await BroadcastModel.setStatus(id, 'SCHEDULED', ['DRAFT', 'SCHEDULED'], { scheduledAt: when });
    return ok ? { ok: true, message: `Scheduled for ${when.toUTCString()}.` } : { ok: false, message: 'Only drafts can be scheduled.' };
  }

  static async unschedule(id: string): Promise<{ ok: boolean; message: string }> {
    const ok = await BroadcastModel.setStatus(id, 'DRAFT', ['SCHEDULED']);
    return ok ? { ok: true, message: 'Moved back to drafts.' } : { ok: false, message: 'This broadcast is not scheduled.' };
  }

  static async pause(id: string): Promise<{ ok: boolean; message: string }> {
    const ok = await BroadcastModel.setStatus(id, 'PAUSED', ['SENDING']);
    return ok ? { ok: true, message: 'Sending paused. Emails already sent are not affected.' } : { ok: false, message: 'This broadcast is not sending.' };
  }

  static async resume(id: string): Promise<{ ok: boolean; message: string }> {
    const ok = await BroadcastModel.setStatus(id, 'SENDING', ['PAUSED']);
    if (!ok) return { ok: false, message: 'This broadcast is not paused.' };
    await JobQueue.enqueue('broadcast.sendBatch', { broadcastId: id });
    return { ok: true, message: 'Sending resumed.' };
  }

  static async cancel(id: string): Promise<{ ok: boolean; message: string }> {
    const ok = await BroadcastModel.setStatus(id, 'CANCELLED', ['SENDING', 'PAUSED', 'SCHEDULED']);
    if (!ok) return { ok: false, message: 'This broadcast cannot be cancelled.' };
    await BroadcastModel.cancelPending(id);
    await BroadcastModel.refreshProgress(id);
    return { ok: true, message: 'Broadcast cancelled. Remaining recipients will not be emailed.' };
  }

  static async duplicate(id: string, userId: string | null): Promise<string | null> {
    const b = await BroadcastModel.findById(id);
    if (!b) return null;
    return BroadcastModel.create({
      ...b,
      name: `${b.name} (copy)`.slice(0, 200),
      createdBy: userId,
    });
  }

  static async sendTest(params: { broadcast: BroadcastInput; to: string; firstName?: string }): Promise<{ ok: boolean; message: string }> {
    const to = String(params.to || '').trim();
    if (!isPlausibleEmail(to)) return { ok: false, message: 'Enter a valid email address for the test.' };
    const html = renderBroadcastEmail({
      broadcast: { ...params.broadcast, htmlBody: params.broadcast.htmlBody },
      recipient: { firstName: params.firstName || 'Test', email: to, organization: 'Test Organization' },
      forPreview: true,
    });
    const res = await emailService.deliverPlatformEmail({
      to,
      subject: `[TEST] ${params.broadcast.subject}`,
      html,
      text: htmlToText(html),
      fromName: params.broadcast.fromName || undefined,
      replyTo: params.broadcast.replyTo || undefined,
      stream: 'TEST',
    });
    if (!res.ok) return { ok: false, message: `Test email failed: ${res.error || 'unknown error'}` };
    return { ok: true, message: res.simulated ? `SMTP is not configured: the test to ${to} was only logged.` : `Test email sent to ${to}.` };
  }

  // ── Worker ─────────────────────────────────────────────────────────

  static async startJob(broadcastId: string): Promise<void> {
    const b = await BroadcastModel.findById(broadcastId);
    if (!b || b.status !== 'SENDING') return;
    const { total } = await BroadcastModel.materializeRecipients(b);
    bLogger.info('Broadcast audience expanded', { broadcastId, total });
    if (total === 0) {
      await BroadcastModel.refreshProgress(broadcastId);
      return;
    }
    await JobQueue.enqueue('broadcast.sendBatch', { broadcastId });
  }

  /** Send one batch; re-queue the next batch until no pending recipients remain. */
  static async sendBatchJob(broadcastId: string): Promise<void> {
    const b = await BroadcastModel.findById(broadcastId);
    if (!b || b.status !== 'SENDING') return;

    const batch = await BroadcastModel.claimBatch(broadcastId, BATCH_SIZE);
    if (batch.length) {
      const [orgNames, timeZones] = await Promise.all([
        BroadcastModel.findTenantNames(batch.map((r) => r.tenant_id).filter(Boolean)),
        BroadcastModel.findUserTimeZones(batch.map((r) => r.user_id).filter(Boolean)),
      ]);
      for (const r of batch) {
        const html = renderBroadcastEmail({
          broadcast: b,
          recipient: {
            token: r.token,
            firstName: r.first_name,
            email: r.email,
            organization: orgNames.get(r.tenant_id) || null,
            timeZone: timeZones.get(r.user_id) || null,
          },
        });
        const unsubscribeUrl = `${baseUrl()}/e/u/${r.token}`;
        const mandatory = isAlwaysSend(b.category);
        try {
          const res = await emailService.deliverPlatformEmail({
            to: r.email,
            subject: personalize(b.subject, { firstName: r.first_name, email: r.email, organization: orgNames.get(r.tenant_id), timeZone: timeZones.get(r.user_id) })
              .replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
            html,
            text: mandatory ? htmlToText(html) : `${htmlToText(html)}\n\nUnsubscribe: ${unsubscribeUrl}`,
            fromName: b.fromName || undefined,
            replyTo: b.replyTo || undefined,
            stream: 'PLATFORM_UPDATES',
            // Maintenance notices reach everyone. Essential notices may reach people who left
            // platform updates, never people who left all email.
            mandatory,
            essential: !b.respectUnsubscribes,
            headers: mandatory
              ? { 'X-Broadcast-Id': b.id }
              : {
                  'List-Unsubscribe': `<${unsubscribeUrl}>`,
                  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                  'X-Broadcast-Id': b.id,
                },
          });
          if (res.suppressed) {
            // Unsubscribed after the audience was built.
            await BroadcastModel.markRecipient(r.id, 'CANCELLED', 'Unsubscribed before this email was sent');
          } else if (res.ok) {
            await BroadcastModel.markRecipient(r.id, 'SENT');
          } else if (res.transient && r.attempts < MAX_ATTEMPTS_PER_RECIPIENT) {
            await BroadcastModel.markRecipient(r.id, 'PENDING', res.error);
          } else {
            await BroadcastModel.markRecipient(r.id, 'FAILED', res.error || 'Rejected by mail server');
          }
        } catch (err: any) {
          const retry = r.attempts < MAX_ATTEMPTS_PER_RECIPIENT;
          await BroadcastModel.markRecipient(r.id, retry ? 'PENDING' : 'FAILED', err?.message || 'Unexpected error');
        }
      }
    }

    const remaining = await BroadcastModel.refreshProgress(broadcastId);
    if (remaining > 0) {
      // Recipients that failed transiently wait a little before their next try.
      const onlyRetries = batch.length === 0;
      await JobQueue.enqueue('broadcast.sendBatch', { broadcastId }, onlyRetries ? { delayMs: 30_000 } : {});
    } else {
      bLogger.info('Broadcast completed', { broadcastId });
    }
  }

  /** Cron: start due scheduled campaigns and resume ones whose batch chain stopped (crash, deploy). */
  static async runScheduler(): Promise<{ started: number; resumed: number }> {
    const due = await BroadcastModel.claimDueScheduled();
    for (const id of due) {
      await JobQueue.enqueue('broadcast.start', { broadcastId: id }, { dedupeKey: `broadcast-start:${id}` });
    }
    const stalled = await BroadcastModel.findStalled();
    for (const id of stalled) {
      const b = await BroadcastModel.findById(id);
      if (!b) continue;
      if (b.totalRecipients === 0) {
        await JobQueue.enqueue('broadcast.start', { broadcastId: id }, { dedupeKey: `broadcast-start:${id}` });
      } else {
        await JobQueue.enqueue('broadcast.sendBatch', { broadcastId: id });
      }
    }
    return { started: due.length, resumed: stalled.length };
  }
}

export default BroadcastService;
