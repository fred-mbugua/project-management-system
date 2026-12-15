// ══════════════════════════════════════════════════════════════════════
// Email preferences: unsubscribe links for every email the platform sends.
//
// Each email belongs to a stream.
//  - Optional emails (platform updates, project invitations) carry a signed
//    unsubscribe link to /e/p/<token> (plus RFC 8058 one-click headers) and
//    are not sent to an address that unsubscribed from that stream or from all.
//  - Billing emails (ACCOUNT, ORG) and maintenance notices are mandatory:
//    always sent, no unsubscribe link. Platform ones to users who don't get
//    platform updates carry a subtle "Get product updates" link instead,
//    which asks for consent before subscribing. Tokens are stateless (HMAC), so a link keeps working for
// as long as the secret stays the same, and nobody can build a link for
// someone else's address without it.
// ══════════════════════════════════════════════════════════════════════
import crypto from 'crypto';
import appConfig from '../config/app';
import EmailSuppressionModel, { SuppressionScope, SuppressionStatus } from '../models/emailSuppression.model';

export type EmailStream = 'PLATFORM_UPDATES' | 'ACCOUNT' | 'PROJECT_INVITES' | 'ORG';

export const EMAIL_STREAMS: EmailStream[] = ['PLATFORM_UPDATES', 'ACCOUNT', 'PROJECT_INVITES', 'ORG'];

/** What each stream contains, phrased for the recipient. */
export const STREAM_INFO: Record<EmailStream, { label: string; description: string }> = {
  PLATFORM_UPDATES: { label: 'Product updates', description: 'Product news, offers, announcements and service notices.' },
  ACCOUNT: { label: 'Billing emails', description: 'Subscription reminders, renewal invoices and payment confirmations.' },
  PROJECT_INVITES: { label: 'Project invitations', description: 'Invitations to collaborate on a project.' },
  ORG: { label: 'Emails from this organization', description: 'Invoices, receipts and payment reminders.' },
};

export interface PreferenceTokenData { email: string; stream: EmailStream; tenantId: string | null }
export type PreferenceAction = 'stream' | 'all' | 'resubscribe-stream' | 'resubscribe-all' | 'subscribe-updates' | 'unsubscribe-updates';

/**
 * Billing emails are always sent and can't be unsubscribed from: platform billing (ACCOUNT) and
 * invoices, receipts and payment reminders organizations send their clients (ORG).
 * Maintenance notices are mandatory too (EmailService `mandatory` option).
 */
export const MANDATORY_STREAMS: EmailStream[] = ['ACCOUNT', 'ORG'];
export const isMandatoryStream = (stream: EmailStream | 'TEST'): boolean => (MANDATORY_STREAMS as string[]).includes(stream);

function secret(): string {
  return process.env.EMAIL_LINK_SECRET || process.env.BROADCAST_LINK_SECRET || appConfig.sessionSecret;
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', secret()).update(`email-pref|${payload}`).digest('base64url').slice(0, 32);
}

function baseUrl(): string {
  return (process.env.APP_URL || appConfig.appUrl || 'http://localhost:3000').replace(/\/$/, '');
}

function escapeHtml(value: string): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

const isStream = (s: string): s is EmailStream => (EMAIL_STREAMS as string[]).includes(s);

export function createPreferenceToken(email: string, stream: EmailStream, tenantId?: string | null): string {
  const payload = Buffer.from([String(email).trim().toLowerCase(), stream, stream === 'ORG' ? tenantId || '' : ''].join('\n')).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function readPreferenceToken(token: string): PreferenceTokenData | null {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig || sig.length !== 32) return null;
  const expected = sign(payload);
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const [email, stream, tenantId] = Buffer.from(payload, 'base64url').toString('utf8').split('\n');
  if (!email || !email.includes('@') || !isStream(stream)) return null;
  if (stream === 'ORG' && !tenantId) return null;
  return { email, stream, tenantId: stream === 'ORG' ? tenantId : null };
}

export function preferenceUrl(email: string, stream: EmailStream, tenantId?: string | null): string {
  return `${baseUrl()}/e/p/${createPreferenceToken(email, stream, tenantId)}`;
}

/** Headers mail apps use to show their own "Unsubscribe" button (RFC 2369 / RFC 8058). */
export function unsubscribeHeaders(url: string): Record<string, string> {
  return { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' };
}

function footerReason(stream: EmailStream, orgName?: string | null): string {
  const app = appConfig.appName;
  if (stream === 'ORG') return `${orgName || 'An organization'} sent you this email using ${app}.`;
  if (stream === 'PROJECT_INVITES') return `You received this because someone invited this address to a project on ${app}.`;
  if (stream === 'ACCOUNT') return `You are receiving this because you have an account on ${app}.`;
  return `You are receiving this email because you have an account on ${app}.`;
}

function insertBeforeBody(html: string, fragment: string): string {
  const at = html.toLowerCase().lastIndexOf('</body>');
  return at === -1 ? `${html}${fragment}` : `${html.slice(0, at)}${fragment}${html.slice(at)}`;
}

/**
 * A subtle line inviting a user who doesn't get platform updates to subscribe.
 * The link opens a page where they confirm (consent); nothing changes on click alone.
 */
export function addSubscribeFooter(html: string, url: string): string {
  const footer =
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" data-email-subscribe="1"><tr>` +
    `<td align="center" style="padding:12px 12px 20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:#9ca3af">` +
    `Want product news and offers from ${escapeHtml(appConfig.appName)}? ` +
    `<a href="${escapeHtml(url)}" style="color:#9ca3af;text-decoration:underline">Get product updates</a>` +
    `</td></tr></table>`;
  return insertBeforeBody(html, footer);
}

export function addSubscribeText(text: string, url: string): string {
  return `${String(text || '').trimEnd()}\n\n--\nWant product news and offers from ${appConfig.appName}? Get product updates: ${url}\n`;
}

/** Add the unsubscribe footer to an HTML email (before </body> when there is one). */
export function addUnsubscribeFooter(html: string, url: string, stream: EmailStream, orgName?: string | null): string {
  const footer =
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" data-email-unsubscribe="1"><tr>` +
    `<td align="center" style="padding:16px 12px 24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:#6b7280">` +
    `${escapeHtml(footerReason(stream, orgName))}<br>` +
    `<a href="${escapeHtml(url)}" style="color:#6b7280;text-decoration:underline">Unsubscribe or choose which emails you get</a>` +
    `</td></tr></table>`;
  return insertBeforeBody(html, footer);
}

export function addUnsubscribeText(text: string, url: string, stream: EmailStream, orgName?: string | null): string {
  return `${String(text || '').trimEnd()}\n\n--\n${footerReason(stream, orgName)}\nUnsubscribe or choose which emails you get: ${url}\n`;
}

function scopeOf(stream: EmailStream): SuppressionScope | 'PLATFORM_UPDATES' {
  return stream === 'PLATFORM_UPDATES' ? 'PLATFORM_UPDATES' : stream;
}

export class EmailPreferencesService {
  /** The reason this address must not get this email, or null when sending is allowed. */
  static async blockedBy(email: string, stream: EmailStream, tenantId?: string | null): Promise<string | null> {
    if (isMandatoryStream(stream)) return null;
    return EmailSuppressionModel.blockingScope(email, scopeOf(stream), tenantId);
  }

  /** Is this a platform user, and do they get platform updates? (decides subscribe vs. unsubscribe links) */
  static updatesStatus(email: string): Promise<{ isUser: boolean; subscribed: boolean }> {
    return EmailSuppressionModel.updatesStatus(email);
  }

  /** The user actively asked for platform updates: record consent and lift opt-outs. */
  static subscribeToUpdates(email: string, opts: { userId?: string | null; source?: string } = {}): Promise<void> {
    return EmailSuppressionModel.recordUpdatesConsent(email, opts.userId || null, opts.source || 'LINK');
  }

  /** True when the address stopped every email from the platform. */
  static async unsubscribedFromAll(email: string): Promise<boolean> {
    return (await EmailSuppressionModel.blockingScope(email, 'ALL')) === 'ALL';
  }

  static status(email: string): Promise<SuppressionStatus> {
    return EmailSuppressionModel.status(email);
  }

  static tenantName(tenantId: string): Promise<string | null> {
    return EmailSuppressionModel.tenantName(tenantId);
  }

  /** Subscribe or unsubscribe one stream for an address. */
  static async setStream(email: string, stream: EmailStream, tenantId: string | null, subscribed: boolean, opts: { userId?: string | null; source?: string } = {}): Promise<void> {
    // Billing emails can't be switched off.
    if (isMandatoryStream(stream)) return;
    if (stream === 'PLATFORM_UPDATES') {
      if (subscribed) await EmailSuppressionModel.recordUpdatesConsent(email, opts.userId || null, opts.source || 'LINK');
      else await EmailSuppressionModel.addPlatformUpdates(email, opts.userId || null);
      return;
    }
    if (subscribed) await EmailSuppressionModel.remove(email, stream, tenantId);
    else await EmailSuppressionModel.add(email, stream, tenantId, opts.source || 'LINK');
  }

  static async setAll(email: string, subscribed: boolean, source = 'LINK'): Promise<void> {
    if (subscribed) await EmailSuppressionModel.remove(email, 'ALL', null);
    else await EmailSuppressionModel.add(email, 'ALL', null, source);
  }

  /** Apply an action from the public preference page. */
  static async apply(data: PreferenceTokenData, action: PreferenceAction): Promise<void> {
    switch (action) {
      case 'stream':
        return this.setStream(data.email, data.stream, data.tenantId, false);
      case 'resubscribe-stream':
        return this.setStream(data.email, data.stream, data.tenantId, true);
      case 'all':
        return this.setAll(data.email, false);
      case 'resubscribe-all':
        return this.setAll(data.email, true);
      case 'subscribe-updates':
        return this.subscribeToUpdates(data.email, { source: 'LINK' });
      case 'unsubscribe-updates':
        return this.setStream(data.email, 'PLATFORM_UPDATES', null, false);
    }
  }
}

export default EmailPreferencesService;
