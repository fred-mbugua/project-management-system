// ══════════════════════════════════════════════════════════════════════
// Universal Email Service with Attachment & Template Support
// ══════════════════════════════════════════════════════════════════════

import nodemailer, { Transporter } from 'nodemailer';
import appConfig from '../config/app'; // Ensure dotenv environment variables are loaded before transporter init
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { TenantModel } from '../models/tenant.model';
import { NotificationModel, getCurrentUsageMonth } from '../models/notification.model';
import { NotificationQuotaService } from './notificationQuota.service';
import { decryptSecret } from '../utils/crypto';
import logger from '../utils/logger';
import crypto from 'crypto';
import { JobQueue } from '../queue/jobQueue';
import {
  EmailPreferencesService,
  EmailStream,
  addSubscribeFooter,
  addSubscribeText,
  addUnsubscribeFooter,
  addUnsubscribeText,
  isMandatoryStream,
  preferenceUrl,
  unsubscribeHeaders,
} from './emailPreferences.service';

const emailLogger = logger.child('EmailService');

const TRANSIENT_SMTP_CODES = new Set([
  'ETIMEDOUT',
  'ESOCKET',
  'ECONNECTION',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'EAI_AGAIN',
  'EDNS',
]);

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = parseInt(String(raw ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function extractEmailAddress(raw: string): string {
  const cleaned = sanitizeHeaderValue(raw);
  const angleMatch = cleaned.match(/<([^<>]+)>/);
  return (angleMatch ? angleMatch[1] : cleaned).trim();
}

export function isTransientEmailError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  if (TRANSIENT_SMTP_CODES.has(code)) return true;

  const responseCode = Number(error.responseCode);
  if (Number.isFinite(responseCode) && responseCode >= 400 && responseCode < 500) {
    return true;
  }

  const msg = String(error.message || '');
  return /timeout|timed out|socket close|connection closed|temporarily|try again/i.test(msg);
}

export interface EmailAttachment {
  filename: string;
  content?: any;
  path?: string;
  contentType?: string;
}

export interface SendEmailOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
  fromName?: string;
  replyTo?: string;
  attachments?: EmailAttachment[];
  /** Extra headers (e.g. List-Unsubscribe for broadcasts). CR/LF are stripped from values. */
  headers?: Record<string, string>;
  /**
   * Which kind of email this is, so the recipient can unsubscribe from it. Every email gets an
   * unsubscribe footer and List-Unsubscribe headers, and is not sent to an address that
   * unsubscribed from this stream or from all email. TEST is only for test messages an admin
   * sends to an address they typed in: no footer, no suppression check.
   */
  stream: EmailStream | 'TEST';
  /**
   * Essential notices (an admin overrode platform-update unsubscribes): only an "unsubscribe from
   * all email" blocks the send. Never set for marketing.
   */
  essential?: boolean;
  /**
   * Must reach the recipient whatever their email settings (maintenance notices). Billing streams
   * (ACCOUNT, ORG) are always mandatory. Mandatory emails get no unsubscribe link; platform users
   * who don't receive platform updates see a subtle "Get product updates" link instead.
   */
  mandatory?: boolean;
}

export interface SmtpTransportConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  fromName?: string;
  fromEmail?: string;
  replyTo?: string;
}

export interface SendTenantEmailOptions extends Omit<SendEmailOptions, 'stream'> {
  tenantId: string;
  eventType?: 'RECURRING_INVOICE' | 'INVOICE_REMINDER' | 'PAYMENT_RECEIPT' | 'MANUAL_INVOICE' | 'TEST';
  entityType?: string | null;
  entityId?: string | null;
}

export interface TenantEmailSendResult {
  sent: boolean;
  simulated?: boolean;
  /** The recipient unsubscribed from this organization's emails (or from all email). */
  suppressed?: boolean;
  blockedByQuota?: boolean;
  providerMode: 'PLATFORM' | 'TENANT_CUSTOM';
  messageId?: string;
  error?: string;
}

export class EmailService {
  private transporter: Transporter | null = null;
  private isConfigured: boolean = false;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;

  constructor(options?: { maxRetries?: number; retryBaseDelayMs?: number }) {
    this.maxRetries = options?.maxRetries ?? parsePositiveInt(process.env.SMTP_MAX_RETRIES, 2);
    this.retryBaseDelayMs = options?.retryBaseDelayMs ?? parsePositiveInt(process.env.SMTP_RETRY_DELAY_MS, 1000);
    this.initTransporter();
  }

  private initTransporter(): void {
    const host = (process.env.SMTP_HOST || '').trim();
    const port = parsePositiveInt(process.env.SMTP_PORT, 587);
    const secure = process.env.SMTP_SECURE === 'true' || port === 465;
    const user = (process.env.SMTP_USER || '').trim();
    const pass = (process.env.SMTP_PASS || '').trim();

    const isDummy = !user || user.includes('your_email') || !pass || pass.includes('your_email') || pass.includes('your_app_password');

    if (host && user && pass && !isDummy) {
      const connectionTimeout = parsePositiveInt(process.env.SMTP_CONNECTION_TIMEOUT, 15000);
      const greetingTimeout = parsePositiveInt(process.env.SMTP_GREETING_TIMEOUT, 15000);
      const socketTimeout = parsePositiveInt(process.env.SMTP_SOCKET_TIMEOUT, 30000);
      const dnsTimeout = parsePositiveInt(process.env.SMTP_DNS_TIMEOUT, 10000);

      this.transporter = nodemailer.createTransport({
        pool: true,
        maxConnections: parsePositiveInt(process.env.SMTP_POOL_MAX_CONNECTIONS, 3),
        maxMessages: 100,
        host,
        port,
        secure,
        requireTLS: !secure && port === 587,
        auth: { user, pass },
        connectionTimeout,
        greetingTimeout,
        socketTimeout,
        dnsTimeout,
        tls: {
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
        },
      });
      this.isConfigured = true;
      emailLogger.info('SMTP transporter configured successfully', { host, port, secure });
    } else {
      this.isConfigured = false;
      emailLogger.info('SMTP not configured in .env. Outbound emails will be logged for development review.');
    }
  }

  private formatFromAddress(fromName?: string): { from: string; address: string } {
    const rawFrom = process.env.SMTP_FROM || process.env.SMTP_USER || 'billing@freestylecodetechnologies.com';
    const address = extractEmailAddress(rawFrom);
    const defaultFromName = sanitizeHeaderValue(process.env.APP_NAME || 'Free Style Code Technologies');
    const displayName = sanitizeHeaderValue(fromName || defaultFromName).replace(/"/g, '');
    return {
      from: displayName ? `"${displayName}" <${address}>` : address,
      address,
    };
  }

  /**
   * Pooled SMTP transports, cached per host/user/password fingerprint so repeated sends reuse
   * open connections. Entries idle for 10 minutes are closed.
   */
  private transportCache = new Map<string, { transporter: Transporter; lastUsed: number }>();

  private getPooledTransport(cfg: { host: string; port: number; secure: boolean; user: string; pass: string }): Transporter {
    const key = crypto
      .createHash('sha256')
      .update(`${cfg.host}|${cfg.port}|${cfg.secure}|${cfg.user}|${cfg.pass}`)
      .digest('hex');
    const now = Date.now();
    for (const [k, entry] of this.transportCache) {
      if (now - entry.lastUsed > 10 * 60 * 1000) {
        entry.transporter.close();
        this.transportCache.delete(k);
      }
    }
    const cached = this.transportCache.get(key);
    if (cached) {
      cached.lastUsed = now;
      return cached.transporter;
    }
    if (this.transportCache.size >= 500) {
      const oldest = [...this.transportCache.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      oldest[1].transporter.close();
      this.transportCache.delete(oldest[0]);
    }
    const transporter = this.createTransportFromConfig(cfg, true);
    this.transportCache.set(key, { transporter, lastUsed: now });
    return transporter;
  }

  private createTransportFromConfig(cfg: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
  }, pooled = false): Transporter {
    const connectionTimeout = parsePositiveInt(process.env.SMTP_CONNECTION_TIMEOUT, 15000);
    const greetingTimeout = parsePositiveInt(process.env.SMTP_GREETING_TIMEOUT, 15000);
    const socketTimeout = parsePositiveInt(process.env.SMTP_SOCKET_TIMEOUT, 30000);
    const dnsTimeout = parsePositiveInt(process.env.SMTP_DNS_TIMEOUT, 10000);

    return nodemailer.createTransport({
      ...(pooled ? { pool: true, maxConnections: parsePositiveInt(process.env.SMTP_POOL_MAX_CONNECTIONS, 3), maxMessages: 100 } : {}),
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      requireTLS: !cfg.secure && cfg.port === 587,
      auth: { user: cfg.user, pass: cfg.pass },
      connectionTimeout,
      greetingTimeout,
      socketTimeout,
      dnsTimeout,
      tls: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      },
    });
  }

  /**
   * Resolve active platform SMTP config (DB Platform Settings take priority over .env)
   */
  private async resolvePlatformSmtp(): Promise<{
    transporter: Transporter | null;
    fromEmail: string;
    fromName: string;
    configured: boolean;
    enabled: boolean;
  }> {
    try {
      const settings = await PlatformPaymentSettingsModel.getSettings();
      const dbHost = (settings.platformSmtpHost || '').trim();
      const dbUser = (settings.platformSmtpUser || '').trim();
      const dbPass = decryptSecret(settings.platformSmtpPassEnc) || '';

      if (dbHost && dbUser && dbPass) {
        const port = settings.platformSmtpPort || 587;
        const secure = settings.platformSmtpSecure || port === 465;
        return {
          transporter: this.getPooledTransport({
            host: dbHost,
            port,
            secure,
            user: dbUser,
            pass: dbPass,
          }),
          fromEmail: settings.platformSmtpFromEmail || dbUser,
          fromName: settings.platformSmtpFromName || appConfig.appName,
          configured: true,
          enabled: settings.platformEmailEnabled !== false,
        };
      }

      const fallbackFrom = extractEmailAddress(
        process.env.SMTP_FROM || process.env.SMTP_USER || 'billing@freestylecodetechnologies.com'
      );
      return {
        transporter: this.transporter,
        fromEmail: settings.platformSmtpFromEmail || fallbackFrom,
        fromName: settings.platformSmtpFromName || appConfig.appName,
        configured: this.isConfigured && Boolean(this.transporter),
        enabled: settings.platformEmailEnabled !== false,
      };
    } catch {
      const fallbackFrom = extractEmailAddress(
        process.env.SMTP_FROM || process.env.SMTP_USER || 'billing@freestylecodetechnologies.com'
      );
      return {
        transporter: this.transporter,
        fromEmail: fallbackFrom,
        fromName: appConfig.appName,
        configured: this.isConfigured && Boolean(this.transporter),
        enabled: true,
      };
    }
  }

  private async dispatchWithRetry(
    transporter: Transporter,
    mailOptions: {
      from: string;
      to: string;
      replyTo: string;
      subject: string;
      text: string;
      html: string;
      attachments?: EmailAttachment[];
      headers?: Record<string, string>;
    }
  ): Promise<{ ok: boolean; messageId?: string; error?: string; transient?: boolean }> {
    const totalAttempts = this.maxRetries + 1;

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      try {
        const info = await transporter.sendMail(mailOptions);
        emailLogger.info('Email dispatched successfully', {
          messageId: info.messageId,
          to: mailOptions.to,
          subject: mailOptions.subject,
          attempt,
        });
        return { ok: true, messageId: info.messageId };
      } catch (error: any) {
        const canRetry = attempt < totalAttempts && isTransientEmailError(error);
        if (canRetry) {
          const delayMs = this.retryBaseDelayMs * Math.pow(2, attempt - 1);
          emailLogger.warn('Transient SMTP failure, retrying email send', {
            to: mailOptions.to,
            subject: mailOptions.subject,
            attempt,
            maxAttempts: totalAttempts,
            nextRetryMs: delayMs,
            code: error?.code,
            error: error?.message || String(error),
          });
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }

        emailLogger.error('Failed to send email', {
          to: mailOptions.to,
          subject: mailOptions.subject,
          attempts: attempt,
          code: error?.code,
          error: error?.message || String(error),
        });
        return { ok: false, error: error?.message || String(error), transient: isTransientEmailError(error) };
      }
    }

    return { ok: false, error: 'Email delivery failed after retries.', transient: true };
  }

  /**
   * Send a platform-level system email (e.g. subscription reminders, platform receipts).
   * Does not count against tenant client-notification quotas.
   */
  async sendEmail(options: SendEmailOptions): Promise<boolean> {
    const res = await this.deliverPlatformEmail(options);
    return res.ok;
  }

  /**
   * Queue a platform email for the background worker (preferred from request handlers and
   * payment callbacks). Attachments are not supported here: queue payloads are stored as JSON.
   */
  queueEmail(options: Omit<SendEmailOptions, 'attachments'>, dedupeKey?: string): void {
    JobQueue.dispatch(
      'email.platform',
      {
        to: options.to,
        subject: options.subject,
        html: options.html,
        text: options.text,
        fromName: options.fromName,
        replyTo: options.replyTo,
        stream: options.stream,
        mandatory: options.mandatory,
      },
      dedupeKey ? { dedupeKey } : {}
    );
  }

  /** Send a platform email now and report whether a failure is worth retrying. */
  /**
   * Health check for the platform SMTP connection (admin health overview). Opens a connection and
   * authenticates without sending anything. Never returns credentials.
   */
  async checkPlatformSmtp(timeoutMs = 8000): Promise<{ configured: boolean; enabled: boolean; ok: boolean; error?: string }> {
    const smtp = await this.resolvePlatformSmtp();
    if (!smtp.configured || !smtp.transporter) return { configured: false, enabled: smtp.enabled, ok: false };
    try {
      await Promise.race([
        smtp.transporter.verify(),
        new Promise((_r, reject) => setTimeout(() => reject(new Error(`No response within ${timeoutMs / 1000}s`)), timeoutMs)),
      ]);
      return { configured: true, enabled: smtp.enabled, ok: true };
    } catch (err: any) {
      return { configured: true, enabled: smtp.enabled, ok: false, error: String(err?.message || err).split('\n')[0].slice(0, 200) };
    }
  }

  /**
   * Add the subtle "Get product updates" line when the recipient is a platform user who doesn't
   * receive product updates. The link opens a page where they confirm (consent). A failed lookup
   * only drops the line; it never blocks the email.
   */
  private async withSubscribeInvite(recipient: string, html: string, text: string): Promise<{ html: string; text: string }> {
    try {
      const updates = await EmailPreferencesService.updatesStatus(recipient);
      if (!updates.isUser || updates.subscribed) return { html, text };
      const url = preferenceUrl(recipient, 'PLATFORM_UPDATES');
      return { html: addSubscribeFooter(html, url), text: addSubscribeText(text, url) };
    } catch (err: any) {
      emailLogger.warn('Could not check product update subscription; sending without the subscribe link', { error: err?.message || String(err) });
      return { html, text };
    }
  }

  async deliverPlatformEmail(
    // stream is optional only for jobs queued before it existed (treated as ACCOUNT)
    options: Omit<SendEmailOptions, 'stream'> & { stream?: SendEmailOptions['stream'] }
  ): Promise<{ ok: boolean; transient?: boolean; error?: string; simulated?: boolean; suppressed?: boolean }> {
    // Emails queued before streams existed were all account/billing emails.
    const stream = options.stream || 'ACCOUNT';
    const recipient = extractEmailAddress(options.to);
    let headers = options.headers;
    let html = options.html;
    let text = options.text || '';
    if (stream !== 'TEST' && (options.mandatory || isMandatoryStream(stream))) {
      // Billing and maintenance emails always go out, with no unsubscribe link. Invite platform
      // users who don't get product updates to opt in. A failed lookup must never block the email.
      ({ html, text } = await this.withSubscribeInvite(recipient, html, text));
    } else if (stream !== 'TEST') {
      let blocked: string | null;
      try {
        blocked = options.essential
          ? ((await EmailPreferencesService.unsubscribedFromAll(recipient)) ? 'ALL' : null)
          : await EmailPreferencesService.blockedBy(recipient, stream);
      } catch (err: any) {
        // Fail closed: never risk emailing someone who unsubscribed. The job queue retries.
        return { ok: false, transient: true, error: `Could not check unsubscribe status: ${err?.message || err}` };
      }
      if (blocked) {
        emailLogger.info('Email not sent: recipient unsubscribed', { to: recipient, stream, blockedBy: blocked, subject: options.subject });
        return { ok: true, suppressed: true };
      }
      // Callers that manage their own unsubscribe link (email broadcasts) pass List-Unsubscribe.
      const hasOwnLink = Object.keys(headers || {}).some((k) => k.toLowerCase() === 'list-unsubscribe');
      if (!hasOwnLink) {
        const url = preferenceUrl(recipient, stream);
        html = addUnsubscribeFooter(html, url, stream);
        text = addUnsubscribeText(text, url, stream);
        headers = { ...(headers || {}), ...unsubscribeHeaders(url) };
      }
      // Users who don't get product updates (e.g. on a project invitation or an essential notice)
      // also see the subtle "Get product updates" link.
      ({ html, text } = await this.withSubscribeInvite(recipient, html, text));
    }

    const platformSmtp = await this.resolvePlatformSmtp();
    const displayName = sanitizeHeaderValue(options.fromName || platformSmtp.fromName).replace(/"/g, '');
    const address = extractEmailAddress(platformSmtp.fromEmail);
    const from = displayName ? `"${displayName}" <${address}>` : address;
    const replyTo = options.replyTo ? extractEmailAddress(options.replyTo) : address;
    const to = sanitizeHeaderValue(options.to);
    const subject = sanitizeHeaderValue(options.subject);

    if (!platformSmtp.configured || !platformSmtp.transporter) {
      emailLogger.info('📨 [EMAIL SIMULATED / DEV MODE]', {
        to,
        from,
        subject,
        attachmentsCount: options.attachments?.length || 0,
        attachmentNames: options.attachments?.map((a) => a.filename) || [],
      });
      return { ok: true, simulated: true };
    }

    const res = await this.dispatchWithRetry(platformSmtp.transporter, {
      from,
      to,
      replyTo,
      subject,
      text,
      html,
      attachments: options.attachments,
      headers: headers
        ? Object.fromEntries(
            Object.entries(headers).map(([k, v]) => [sanitizeHeaderValue(k), sanitizeHeaderValue(String(v))])
          )
        : undefined,
    });
    return { ok: res.ok, transient: res.transient, error: res.error };
  }

  /**
   * Send a tenant-to-client email using either Tenant Custom SMTP (unlimited)
   * or Platform SMTP (subject to per-package monthly free email quota).
   */
  async sendTenantEmail(options: SendTenantEmailOptions): Promise<TenantEmailSendResult> {
    const usageMonth = getCurrentUsageMonth();
    const eventType = options.eventType || 'INVOICE_REMINDER';
    const to = sanitizeHeaderValue(options.to);
    const subject = sanitizeHeaderValue(options.subject);

    const tenant = await TenantModel.findById(options.tenantId);
    if (!tenant) {
      return { sent: false, providerMode: 'PLATFORM', error: 'Tenant not found.' };
    }

    const providerMode: 'PLATFORM' | 'TENANT_CUSTOM' =
      tenant.emailProviderMode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM';

    // Organization emails are invoices, receipts and payment reminders: billing emails are always
    // sent and carry no unsubscribe link (see MANDATORY_STREAMS). They are the organization's own
    // emails to its clients, so they don't carry the platform's product-updates link either.
    const html = options.html;
    const text = options.text || '';
    const headers: Record<string, string> | undefined = undefined;

    if (providerMode === 'TENANT_CUSTOM') {
      const host = (tenant.customSmtpHost || '').trim();
      const user = (tenant.customSmtpUser || '').trim();
      const pass = decryptSecret(tenant.customSmtpPassEnc) || '';
      const port = tenant.customSmtpPort || 587;
      const secure = Boolean(tenant.customSmtpSecure) || port === 465;

      if (!host || !user || !pass) {
        const errMsg =
          'Custom SMTP email credentials are incomplete. Please enter Host, Username, and Password in Workspace Settings.';
        await NotificationModel.recordLog({
          tenantId: options.tenantId,
          channel: 'EMAIL',
          providerMode: 'TENANT_CUSTOM',
          eventType,
          recipient: to,
          entityType: options.entityType || null,
          entityId: options.entityId || null,
          status: 'FAILED',
          errorMessage: errMsg,
          usageMonth,
        });
        return { sent: false, providerMode: 'TENANT_CUSTOM', error: errMsg };
      }

      const customTransporter = this.getPooledTransport({ host, port, secure, user, pass });
      const fromAddress = extractEmailAddress(tenant.customSmtpFromEmail || user);
      const fromDisplay = sanitizeHeaderValue(
        options.fromName || tenant.customSmtpFromName || tenant.name
      ).replace(/"/g, '');
      const from = fromDisplay ? `"${fromDisplay}" <${fromAddress}>` : fromAddress;
      const replyTo = extractEmailAddress(
        options.replyTo || tenant.customSmtpReplyTo || tenant.email || fromAddress
      );

      const res = await this.dispatchWithRetry(customTransporter, {
        from,
        to,
        replyTo,
        subject,
        text,
        html,
        attachments: options.attachments,
        headers,
      });

      await NotificationModel.recordLog({
        tenantId: options.tenantId,
        channel: 'EMAIL',
        providerMode: 'TENANT_CUSTOM',
        eventType,
        recipient: to,
        entityType: options.entityType || null,
        entityId: options.entityId || null,
        status: res.ok ? 'SENT' : 'FAILED',
        providerMessageId: res.messageId || null,
        errorMessage: res.error || null,
        usageMonth,
      });

      return {
        sent: res.ok,
        providerMode: 'TENANT_CUSTOM',
        messageId: res.messageId,
        error: res.error,
      };
    }

    // PLATFORM mode: check platform enabled & enforce monthly free email quota
    const platformSmtp = await this.resolvePlatformSmtp();
    if (!platformSmtp.enabled) {
      const errMsg =
        'Platform-managed email delivery is disabled. Configure your own SMTP credentials in Workspace Settings.';
      await NotificationModel.recordLog({
        tenantId: options.tenantId,
        channel: 'EMAIL',
        providerMode: 'PLATFORM',
        eventType,
        recipient: to,
        entityType: options.entityType || null,
        entityId: options.entityId || null,
        status: 'FAILED',
        errorMessage: errMsg,
        usageMonth,
      });
      return { sent: false, providerMode: 'PLATFORM', error: errMsg };
    }

    const quota = await NotificationQuotaService.checkPlatformQuota(
      options.tenantId,
      'EMAIL',
      usageMonth
    );
    if (!quota.allowed) {
      await NotificationModel.recordLog({
        tenantId: options.tenantId,
        channel: 'EMAIL',
        providerMode: 'PLATFORM',
        eventType,
        recipient: to,
        entityType: options.entityType || null,
        entityId: options.entityId || null,
        status: 'BLOCKED_QUOTA',
        errorMessage: quota.reason,
        usageMonth,
      });
      return {
        sent: false,
        blockedByQuota: true,
        providerMode: 'PLATFORM',
        error: quota.reason,
      };
    }

    const displayName = sanitizeHeaderValue(
      options.fromName ? `${options.fromName} via ${platformSmtp.fromName}` : platformSmtp.fromName
    ).replace(/"/g, '');
    const fromAddress = extractEmailAddress(platformSmtp.fromEmail);
    const from = displayName ? `"${displayName}" <${fromAddress}>` : fromAddress;
    const replyTo = extractEmailAddress(options.replyTo || tenant.email || fromAddress);

    if (!platformSmtp.configured || !platformSmtp.transporter) {
      emailLogger.info('📨 [TENANT EMAIL SIMULATED / DEV MODE - PLATFORM]', {
        tenantId: options.tenantId,
        to,
        from,
        subject,
      });
      await NotificationModel.recordLog({
        tenantId: options.tenantId,
        channel: 'EMAIL',
        providerMode: 'PLATFORM',
        eventType,
        recipient: to,
        entityType: options.entityType || null,
        entityId: options.entityId || null,
        status: 'SIMULATED',
        providerMessageId: `sim_email_${Date.now()}`,
        usageMonth,
      });
      return { sent: true, simulated: true, providerMode: 'PLATFORM' };
    }

    const res = await this.dispatchWithRetry(platformSmtp.transporter, {
      from,
      to,
      replyTo,
      subject,
      text,
      html,
      attachments: options.attachments,
      headers,
    });

    await NotificationModel.recordLog({
      tenantId: options.tenantId,
      channel: 'EMAIL',
      providerMode: 'PLATFORM',
      eventType,
      recipient: to,
      entityType: options.entityType || null,
      entityId: options.entityId || null,
      status: res.ok ? 'SENT' : 'FAILED',
      providerMessageId: res.messageId || null,
      errorMessage: res.error || null,
      usageMonth,
    });

    return {
      sent: res.ok,
      providerMode: 'PLATFORM',
      messageId: res.messageId,
      error: res.error,
    };
  }

  /**
   * Verify an SMTP configuration and optionally dispatch a test email
   */
  async testSmtpConnection(
    config: SmtpTransportConfig,
    testRecipient?: string
  ): Promise<{ success: boolean; message: string }> {
    const host = String(config.host || '').trim();
    const user = String(config.user || '').trim();
    const pass = String(config.pass || '').trim();
    const port = Number(config.port) || 587;
    const secure = Boolean(config.secure) || port === 465;

    if (!host || !user || !pass) {
      return {
        success: false,
        message: 'SMTP Host, Username, and Password are required to test the connection.',
      };
    }

    try {
      const testTransporter = this.createTransportFromConfig({ host, port, secure, user, pass });
      await testTransporter.verify();

      if (testRecipient && testRecipient.trim()) {
        const cleanTo = sanitizeHeaderValue(testRecipient);
        const fromAddress = extractEmailAddress(config.fromEmail || user);
        const fromName = sanitizeHeaderValue(config.fromName || appConfig.appName).replace(/"/g, '');
        const from = fromName ? `"${fromName}" <${fromAddress}>` : fromAddress;

        await testTransporter.sendMail({
          from,
          to: cleanTo,
          replyTo: config.replyTo ? extractEmailAddress(config.replyTo) : fromAddress,
          subject: `SMTP Test Email from ${fromName || appConfig.appName}`,
          text: `Your SMTP email configuration (${host}:${port}) was verified successfully.`,
          html: `<div style="font-family:Inter,Arial,sans-serif;padding:24px;max-width:560px;margin:0 auto;border:1px solid #e2e8f0;border-radius:8px;color:#0f172a;">
            <h2 style="margin:0 0 12px 0;font-size:18px;">SMTP Connection Verified</h2>
            <p style="margin:0 0 12px 0;font-size:14px;color:#334155;line-height:1.5;">
              Your outbound email server (<strong>${this.escape(host)}:${port}</strong>) authenticated and delivered this test message.
            </p>
            <p style="margin:0;font-size:12px;color:#64748b;">Sent by ${this.escape(fromName || appConfig.appName)}</p>
          </div>`,
        });

        return {
          success: true,
          message: `SMTP authenticated (${host}:${port}) and test email sent to ${cleanTo}.`,
        };
      }

      return {
        success: true,
        message: `SMTP connection verified successfully (${host}:${port}).`,
      };
    } catch (err: any) {
      emailLogger.warn('SMTP connection test failed', { host, port, error: err?.message });
      return {
        success: false,
        message: `SMTP verification failed: ${err?.message || 'Unable to connect to mail server.'}`,
      };
    }
  }

  /**
   * Compose modern HTML email for recurring / auto-generated invoice
   */
  generateInvoiceEmailHtml(params: {
    tenantName: string;
    clientName: string;
    invoiceNumber: string;
    totalAmountFormatted: string;
    dueDateFormatted: string;
    paymentUrl: string;
    itemsSummary?: string;
    isPlatformManaged?: boolean;
    platformName?: string;
    isReminder?: boolean;
  }): string {
    const platformLabel = params.platformName || appConfig.appName || 'PM & ERP SaaS';
    const introCopy = params.isReminder
      ? `This is an automated payment reminder for invoice <strong>${this.escape(params.invoiceNumber)}</strong> from <strong>${this.escape(params.tenantName)}</strong>, due on <strong>${this.escape(params.dueDateFormatted)}</strong>.`
      : `Your recurring service maintenance invoice <strong>${this.escape(params.invoiceNumber)}</strong> has been generated and is ready for payment. A PDF copy of this invoice is attached to this email for your records.`;
    const footerNotice = params.isPlatformManaged
      ? `This is an automated message sent on behalf of <strong>${this.escape(params.tenantName)}</strong> via ${this.escape(platformLabel)}.<br>For billing inquiries, reply directly to ${this.escape(params.tenantName)}.`
      : `This is an automated commercial invoice sent by ${this.escape(params.tenantName)}.<br>For billing inquiries, contact your account manager.`;

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: 'Helvetica Neue', Arial, sans-serif; background-color: #f8fafc; color: #1e293b; margin: 0; padding: 0; }
    .email-container { max-width: 600px; margin: 24px auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; }
    .email-header { background: #1e293b; color: #ffffff; padding: 28px 24px; text-align: center; }
    .email-header h1 { margin: 0; font-size: 22px; font-weight: 700; }
    .email-header p { margin: 6px 0 0 0; opacity: 0.9; font-size: 14px; }
    .email-body { padding: 32px 24px; }
    .greeting { font-size: 16px; font-weight: 600; margin-bottom: 16px; }
    .info-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin: 20px 0; }
    .info-row { display: flex; justify-content: space-between; margin-bottom: 8px; font-size: 14px; }
    .info-row:last-child { margin-bottom: 0; }
    .info-label { color: #64748b; }
    .info-value { font-weight: 700; color: #0f172a; }
    .btn-container { text-align: center; margin: 32px 0 24px 0; }
    .pay-btn { display: inline-block; background: #c85206; color: #ffffff !important; text-decoration: none; padding: 14px 36px; border-radius: 8px; font-weight: 700; font-size: 15px; }
    .email-footer { background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 20px 24px; font-size: 12px; color: #475569; text-align: center; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="email-container">
    <div class="email-header">
      <h1>${this.escape(params.tenantName)}</h1>
      <p>${params.isReminder ? 'Payment Reminder' : 'Official Invoice'} &bull; ${this.escape(params.invoiceNumber)}</p>
    </div>
    <div class="email-body">
      <div class="greeting">Dear ${this.escape(params.clientName)},</div>
      <p style="font-size: 14px; line-height: 1.6; color: #334155;">
        ${introCopy}
      </p>

      <div class="info-box">
        <div class="info-row">
          <span class="info-label">Invoice Number:</span>
          <span class="info-value">${this.escape(params.invoiceNumber)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Due Date:</span>
          <span class="info-value">${this.escape(params.dueDateFormatted)}</span>
        </div>
        <div class="info-row" style="border-top: 1px solid #cbd5e1; padding-top: 8px; margin-top: 8px;">
          <span class="info-label" style="font-weight: 700;">Total Payable:</span>
          <span class="info-value" style="font-size: 18px; color: #c85206;">${this.escape(params.totalAmountFormatted)}</span>
        </div>
      </div>

      <div class="btn-container">
        <a href="${this.escape(params.paymentUrl)}" class="pay-btn" target="_blank">Pay Invoice Online (M-Pesa / Card) &rarr;</a>
      </div>

      <p style="font-size: 13px; color: #475569; text-align: center;">
        Or copy and paste this link in your browser:<br>
        <a href="${this.escape(params.paymentUrl)}" style="color: #c85206; word-break: break-all;">${this.escape(params.paymentUrl)}</a>
      </p>
    </div>
    <div class="email-footer">
      ${footerNotice}
    </div>
  </div>
</body>
</html>`;
  }

  /**
   * Compose modern HTML email for payment receipt (individual payment or full invoice settlement)
   */
  generateReceiptEmailHtml(params: {
    tenantName: string;
    clientName: string;
    receiptNumber: string;
    invoiceNumber: string;
    amountPaidFormatted: string;
    paymentMethod: string;
    paymentReference: string;
    paymentDateFormatted: string;
    receiptDownloadUrl?: string;
    isFullSettlement?: boolean;
    balanceDueFormatted?: string;
    accentColor?: string;
    isPlatformManaged?: boolean;
    platformName?: string;
  }): string {
    const safeAccent =
      params.accentColor && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(params.accentColor.trim())
        ? params.accentColor.trim()
        : '#059669';
    const isFull = Boolean(params.isFullSettlement);
    const headingText = isFull
      ? 'Invoice Paid in Full &bull; Final Receipt'
      : 'Payment Received &bull; Thank You!';
    const introText = isFull
      ? `Your invoice <strong>${this.escape(params.invoiceNumber)}</strong> has been settled in full for <strong>${this.escape(params.amountPaidFormatted)}</strong>. Your official completed payment receipt is attached to this email.`
      : `We have successfully received and recorded your payment of <strong>${this.escape(params.amountPaidFormatted)}</strong> for invoice <strong>${this.escape(params.invoiceNumber)}</strong>. Your official payment receipt is attached to this email.`;
    const platformLabel = params.platformName || appConfig.appName || 'PM & ERP SaaS';
    const footerNotice = params.isPlatformManaged
      ? `Official Payment Receipt sent on behalf of <strong>${this.escape(params.tenantName)}</strong> via ${this.escape(platformLabel)}.<br>For billing queries, reply directly to ${this.escape(params.tenantName)}.`
      : `Official Payment Receipt issued by ${this.escape(params.tenantName)}.<br>For any billing queries, contact accounts or your account representative.`;

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: 'Helvetica Neue', Arial, sans-serif; background-color: #f8fafc; color: #1e293b; margin: 0; padding: 0; }
    .email-container { max-width: 600px; margin: 24px auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; }
    .email-header { background: ${safeAccent}; color: #ffffff; padding: 30px 24px; text-align: center; }
    .email-header h1 { margin: 0; font-size: 21px; font-weight: 700; }
    .email-header p { margin: 6px 0 0 0; opacity: 0.92; font-size: 14px; }
    .email-body { padding: 30px 24px; }
    .greeting { font-size: 16px; font-weight: 600; margin-bottom: 14px; }
    .info-box { background: #f8fafc; border-radius: 8px; padding: 18px 20px; margin: 20px 0; border: 1px solid #e2e8f0; border-left: 4px solid ${safeAccent}; }
    .info-row { display: flex; justify-content: space-between; margin-bottom: 8px; font-size: 14px; gap: 12px; }
    .info-row:last-child { margin-bottom: 0; }
    .info-label { color: #475569; }
    .info-value { font-weight: 700; color: #0f172a; text-align: right; }
    .btn-container { text-align: center; margin: 24px 0 18px 0; }
    .receipt-btn { display: inline-block; background: ${safeAccent}; color: #ffffff !important; text-decoration: none; padding: 12px 28px; border-radius: 8px; font-weight: 700; font-size: 14px; }
    .email-footer { background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 18px 24px; font-size: 12px; color: #64748b; text-align: center; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="email-container">
    <div class="email-header">
      <h1>${headingText}</h1>
      <p>${this.escape(params.tenantName)} &bull; Receipt ${this.escape(params.receiptNumber)}</p>
    </div>
    <div class="email-body">
      <div class="greeting">Dear ${this.escape(params.clientName)},</div>
      <p style="font-size: 14px; line-height: 1.6; color: #334155;">
        ${introText}
      </p>

      <div class="info-box">
        <div class="info-row">
          <span class="info-label">Receipt Number:</span>
          <span class="info-value">${this.escape(params.receiptNumber)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Invoice Reference:</span>
          <span class="info-value">${this.escape(params.invoiceNumber)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">${isFull ? 'Settlement Date:' : 'Payment Date:'}</span>
          <span class="info-value">${this.escape(params.paymentDateFormatted)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Payment Method:</span>
          <span class="info-value">${this.escape(params.paymentMethod)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Transaction Reference:</span>
          <span class="info-value">${this.escape(params.paymentReference)}</span>
        </div>
        <div class="info-row" style="border-top: 1px solid #cbd5e1; padding-top: 8px; margin-top: 8px;">
          <span class="info-label" style="font-weight: 700;">${isFull ? 'Total Settled:' : 'Amount Received:'}</span>
          <span class="info-value" style="font-size: 17px; color: ${safeAccent};">${this.escape(params.amountPaidFormatted)}</span>
        </div>
        ${params.balanceDueFormatted ? `
        <div class="info-row">
          <span class="info-label">Remaining Balance:</span>
          <span class="info-value">${this.escape(params.balanceDueFormatted)}</span>
        </div>
        ` : ''}
      </div>

      ${params.receiptDownloadUrl ? `
      <div class="btn-container">
        <a href="${this.escape(params.receiptDownloadUrl)}" class="receipt-btn" target="_blank">Download Receipt (PDF) &rarr;</a>
      </div>
      ` : ''}

      <p style="font-size: 13px; color: #64748b; line-height: 1.5;">
        Thank you for your business and continued partnership.
      </p>
    </div>
    <div class="email-footer">
      ${footerNotice}
    </div>
  </div>
</body>
</html>`;
  }

  /**
   * Compose modern HTML email for 3-day subscription expiration reminders (sent once per day)
   */
  generateSubscriptionReminderEmailHtml(params: {
    tenantName: string;
    recipientName: string;
    planName: string;
    daysRemaining: number;
    expiryDateFormatted: string;
    amountFormatted: string;
    paymentUrl: string;
    paymentInstructions?: string;
  }): string {
    const isLastDay = params.daysRemaining <= 1;
    const badgeColor = isLastDay ? '#dc2626' : (params.daysRemaining === 2 ? '#ea580c' : '#d97706');
    const badgeBg = isLastDay ? '#fef2f2' : (params.daysRemaining === 2 ? '#fff7ed' : '#fffbeb');
    const badgeBorder = isLastDay ? '#fca5a5' : (params.daysRemaining === 2 ? '#fdba74' : '#fde68a');
    const headerTitle = isLastDay
      ? '⚠️ Urgent: Subscription Expires Tomorrow / Today'
      : `Reminder: Subscription Expires in ${params.daysRemaining} Days`;

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: 'Helvetica Neue', Arial, sans-serif; background-color: #f8fafc; color: #1e293b; margin: 0; padding: 0; }
    .email-container { max-width: 620px; margin: 24px auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; }
    .email-header { background: ${badgeColor}; color: #ffffff; padding: 32px 24px; text-align: center; }
    .email-header h1 { margin: 0; font-size: 22px; font-weight: 700; }
    .email-header p { margin: 6px 0 0 0; opacity: 0.95; font-size: 14px; }
    .email-body { padding: 32px 24px; }
    .greeting { font-size: 16px; font-weight: 700; margin-bottom: 16px; }
    .countdown-banner { background: ${badgeBg}; border: 1.5px solid ${badgeBorder}; border-radius: 10px; padding: 18px 20px; margin: 20px 0; text-align: center; }
    .countdown-number { font-size: 32px; font-weight: 800; color: ${badgeColor}; line-height: 1; }
    .countdown-label { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.5px; color: ${badgeColor}; margin-top: 4px; }
    .info-box { background: #f8fafc; border-radius: 8px; padding: 20px; margin: 20px 0; border: 1px solid #e2e8f0; }
    .info-row { display: flex; justify-content: space-between; margin-bottom: 10px; font-size: 14px; }
    .info-row:last-child { margin-bottom: 0; }
    .info-label { color: #64748b; font-weight: 500; }
    .info-value { font-weight: 700; color: #0f172a; }
    .btn-container { text-align: center; margin: 28px 0; }
    .pay-btn { display: inline-block; background: #4f46e5; color: #ffffff !important; text-decoration: none; padding: 14px 36px; border-radius: 8px; font-weight: 700; font-size: 15px; box-shadow: 0 4px 14px rgba(79, 70, 229, 0.3); }
    .instructions-box { background: #f0fdf4; border: 1.5px solid #86efac; border-radius: 8px; padding: 16px; margin: 20px 0; font-size: 13px; color: #166534; line-height: 1.6; }
    .email-footer { background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 22px 24px; font-size: 12px; color: #64748b; text-align: center; }
  </style>
</head>
<body>
  <div class="email-container">
    <div class="email-header">
      <h1>${headerTitle}</h1>
      <p>${this.escape(params.tenantName)} &bull; ${this.escape(params.planName)} Plan</p>
    </div>
    <div class="email-body">
      <div class="greeting">Hello ${this.escape(params.recipientName)},</div>
      
      <p style="font-size: 14px; line-height: 1.6; color: #334155;">
        This is an automated reminder that your organization's subscription for the <strong>${this.escape(params.planName)}</strong> package will end on <strong>${this.escape(params.expiryDateFormatted)}</strong>.
      </p>

      <div class="countdown-banner">
        <div class="countdown-number">${params.daysRemaining}</div>
        <div class="countdown-label">${params.daysRemaining === 1 ? 'Day Remaining Before Workspace Deactivation' : 'Days Remaining Before Workspace Deactivation'}</div>
      </div>

      <div class="info-box">
        <div class="info-row">
          <span class="info-label">Subscription Tier:</span>
          <span class="info-value">${this.escape(params.planName)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Expiration Date:</span>
          <span class="info-value" style="color: ${badgeColor};">${this.escape(params.expiryDateFormatted)}</span>
        </div>
        <div class="info-row" style="border-top: 1px solid #cbd5e1; padding-top: 10px; margin-top: 10px;">
          <span class="info-label" style="font-weight: 700;">Renewal Amount:</span>
          <span class="info-value" style="font-size: 18px; color: #4f46e5;">${this.escape(params.amountFormatted)}</span>
        </div>
      </div>

      <p style="font-size: 14px; line-height: 1.6; color: #334155;">
        To ensure uninterrupted access to your projects, invoices, tax compliance, and team collaboration, please renew your subscription now:
      </p>

      <div class="btn-container">
        <a href="${this.escape(params.paymentUrl)}" class="pay-btn" target="_blank">Renew Subscription Online (M-Pesa / Card) &rarr;</a>
      </div>

      ${params.paymentInstructions ? `
        <div class="instructions-box">
          <strong>Quick Settlement Instructions:</strong><br>
          <pre style="white-space: pre-wrap; font-family: inherit; margin: 8px 0 0 0;">${this.escape(params.paymentInstructions)}</pre>
        </div>
      ` : ''}

      <p style="font-size: 13px; color: #64748b; line-height: 1.5; text-align: center;">
        Payment link: <a href="${this.escape(params.paymentUrl)}" style="color: #4f46e5;">${this.escape(params.paymentUrl)}</a>
      </p>
    </div>
    <div class="email-footer">
      Automated Subscription Notification &bull; Free Style Code Technologies Ltd<br>
      Continuous uptime, rock-solid security, and automated cloud backups for your business.
    </div>
  </div>
</body>
</html>`;
  }

  /**
   * Compose modern HTML email for subscription payment success & workspace activation
   */
  generateSubscriptionPaymentSuccessEmailHtml(params: {
    tenantName: string;
    recipientName: string;
    planName: string;
    invoiceNumber: string;
    amountPaidFormatted: string;
    paymentMethod: string;
    paymentReference: string;
    newExpiryDateFormatted: string;
    portalUrl: string;
  }): string {
    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: 'Helvetica Neue', Arial, sans-serif; background-color: #f8fafc; color: #1e293b; margin: 0; padding: 0; }
    .email-container { max-width: 620px; margin: 24px auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; }
    .email-header { background: #059669; color: #ffffff; padding: 32px 24px; text-align: center; }
    .email-header h1 { margin: 0; font-size: 22px; font-weight: 700; }
    .email-header p { margin: 6px 0 0 0; opacity: 0.95; font-size: 14px; }
    .email-body { padding: 32px 24px; }
    .greeting { font-size: 16px; font-weight: 700; margin-bottom: 16px; }
    .success-box { background: #ecfdf5; border: 1.5px solid #6ee7b7; border-radius: 8px; padding: 18px 20px; margin: 18px 0; color: #065f46; font-size: 14px; line-height: 1.6; }
    .info-box { background: #f8fafc; border-radius: 8px; padding: 20px; margin: 20px 0; border: 1px solid #e2e8f0; }
    .info-row { display: flex; justify-content: space-between; margin-bottom: 10px; font-size: 14px; }
    .info-row:last-child { margin-bottom: 0; }
    .info-label { color: #64748b; font-weight: 500; }
    .info-value { font-weight: 700; color: #0f172a; }
    .btn-container { text-align: center; margin: 28px 0; }
    .dashboard-btn { display: inline-block; background: #059669; color: #ffffff !important; text-decoration: none; padding: 14px 36px; border-radius: 8px; font-weight: 700; font-size: 15px; box-shadow: 0 4px 14px rgba(5, 150, 105, 0.3); }
    .email-footer { background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 22px 24px; font-size: 12px; color: #64748b; text-align: center; }
  </style>
</head>
<body>
  <div class="email-container">
    <div class="email-header">
      <h1>Payment Confirmed &bull; Workspace Activated</h1>
      <p>${this.escape(params.tenantName)} &bull; ${this.escape(params.planName)} Plan</p>
    </div>
    <div class="email-body">
      <div class="greeting">Hello ${this.escape(params.recipientName)},</div>

      <div class="success-box">
        <strong>🎉 Payment Successful!</strong> We have received your payment of <strong>${this.escape(params.amountPaidFormatted)}</strong> for renewal invoice <strong>${this.escape(params.invoiceNumber)}</strong>. 
        Your organization workspace is now fully active and unrestricted.
      </div>

      <div class="info-box">
        <div class="info-row">
          <span class="info-label">Invoice Settled:</span>
          <span class="info-value">${this.escape(params.invoiceNumber)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Subscription Tier:</span>
          <span class="info-value">${this.escape(params.planName)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Payment Method:</span>
          <span class="info-value">${this.escape(params.paymentMethod)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Transaction Reference:</span>
          <span class="info-value" style="font-family: monospace; font-size: 15px; color: #059669;">${this.escape(params.paymentReference)}</span>
        </div>
        <div class="info-row" style="border-top: 1px solid #cbd5e1; padding-top: 10px; margin-top: 10px;">
          <span class="info-label">New Subscription End Date:</span>
          <span class="info-value" style="color: #059669; font-size: 15px;">${this.escape(params.newExpiryDateFormatted)}</span>
        </div>
        <div class="info-row" style="border-top: 1px solid #cbd5e1; padding-top: 10px; margin-top: 10px;">
          <span class="info-label" style="font-weight: 700;">Total Amount Paid:</span>
          <span class="info-value" style="font-size: 18px; color: #059669;">${this.escape(params.amountPaidFormatted)}</span>
        </div>
      </div>

      <p style="font-size: 14px; line-height: 1.6; color: #334155;">
        You and your team members can now access all features including projects, tasks, client invoices, maintenance schedules, and analytics without interruption.
      </p>

      <div class="btn-container">
        <a href="${this.escape(params.portalUrl)}" class="dashboard-btn" target="_blank">Access Your Workspace Dashboard &rarr;</a>
      </div>
    </div>
    <div class="email-footer">
      Official Subscription Confirmation &bull; Free Style Code Technologies Ltd<br>
      Thank you for choosing our platform for your business operations.
    </div>
  </div>
</body>
</html>`;
  }

  /**
   * Project invitation email (team member or client) with an accept link.
   */
  generateProjectInviteEmailHtml(params: {
    tenantName: string;
    inviterName: string;
    projectName: string;
    projectCode?: string | null;
    accessRole: 'MEMBER' | 'CLIENT';
    roleInProject?: string | null;
    message?: string | null;
    acceptUrl: string;
    expiresOnFormatted: string;
    hasAccount: boolean;
    platformName: string;
  }): string {
    const isClient = params.accessRole === 'CLIENT';
    const roleLine = isClient
      ? 'as a client. You will be able to follow progress, leave notes and propose changes, and view, pay and download the invoices for this project.'
      : `as ${params.roleInProject ? `<strong>${this.escape(params.roleInProject)}</strong>` : 'a team member'}.`;
    const accountLine = params.hasAccount
      ? `Sign in with your existing ${this.escape(params.platformName)} account to accept.`
      : `You will be asked to set a password for your free ${this.escape(params.platformName)} account when you accept.`;

    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: 'Helvetica Neue', Arial, sans-serif; background-color: #f8fafc; color: #1e293b; margin: 0; padding: 0; }
    .email-container { max-width: 620px; margin: 24px auto; background: #ffffff; border-radius: 12px; overflow: hidden; border: 1px solid #e2e8f0; }
    .email-header { background: #4f46e5; color: #ffffff; padding: 28px 24px; text-align: center; }
    .email-header h1 { margin: 0; font-size: 21px; font-weight: 700; }
    .email-header p { margin: 6px 0 0 0; opacity: 0.95; font-size: 14px; }
    .email-body { padding: 28px 24px; font-size: 14px; line-height: 1.6; color: #334155; }
    .project-box { background: #f8fafc; border-radius: 8px; padding: 16px 20px; margin: 18px 0; border: 1px solid #e2e8f0; }
    .project-name { font-size: 17px; font-weight: 700; color: #0f172a; }
    .project-code { font-size: 12px; color: #64748b; margin-top: 2px; }
    .note-box { border-left: 3px solid #4f46e5; padding: 8px 14px; margin: 18px 0; color: #475569; background: #f5f3ff; white-space: pre-wrap; }
    .btn-container { text-align: center; margin: 26px 0; }
    .accept-btn { display: inline-block; background: #4f46e5; color: #ffffff !important; text-decoration: none; padding: 14px 34px; border-radius: 8px; font-weight: 700; font-size: 15px; }
    .muted { font-size: 12px; color: #64748b; }
    .email-footer { background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 18px 24px; font-size: 12px; color: #64748b; text-align: center; }
  </style>
</head>
<body>
  <div class="email-container">
    <div class="email-header">
      <h1>You're invited to a project</h1>
      <p>${this.escape(params.tenantName)}</p>
    </div>
    <div class="email-body">
      <p><strong>${this.escape(params.inviterName)}</strong> invited you to join this project ${roleLine}</p>
      <div class="project-box">
        <div class="project-name">${this.escape(params.projectName)}</div>
        ${params.projectCode ? `<div class="project-code">${this.escape(params.projectCode)}</div>` : ''}
      </div>
      ${params.message ? `<div class="note-box">${this.escape(params.message)}</div>` : ''}
      <div class="btn-container">
        <a href="${this.escape(params.acceptUrl)}" class="accept-btn" target="_blank">Review invitation &rarr;</a>
      </div>
      <p>${accountLine}</p>
      <p class="muted">This invitation expires on ${this.escape(params.expiresOnFormatted)}. If you were not expecting it, you can ignore this email.<br>
      Link: <a href="${this.escape(params.acceptUrl)}" style="color: #4f46e5;">${this.escape(params.acceptUrl)}</a></p>
    </div>
    <div class="email-footer">
      Sent by ${this.escape(params.platformName)} on behalf of ${this.escape(params.tenantName)}
    </div>
  </div>
</body>
</html>`;
  }

  private escape(str: any): string {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}

export const emailService = new EmailService();
export default emailService;
