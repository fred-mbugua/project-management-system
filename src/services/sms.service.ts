// ══════════════════════════════════════════════════════════════════════
// SMS Service (Dual-Mode: Tenant's own gateway vs paid Platform SMS)
//
//  - TENANT_CUSTOM: the tenant connects its own gateway account; unlimited,
//    never billed by the platform.
//  - PLATFORM: only when a platform admin has enabled platform SMS and at
//    least one provider. Paid per SMS segment (minimum KES 1), added to the
//    tenant's next subscription invoice, or to the next pay-per-document
//    unlock payment. Requires the tenant's recorded consent to the current
//    price; manual sends also require consent on each send.
//
// Every SMS is written to sms_messages before its job is queued (in one
// transaction), so a crash or an unreachable gateway never loses a message:
// the worker retries transient failures and a sweep re-queues stuck rows.
// ══════════════════════════════════════════════════════════════════════

import appConfig from '../config/app';
import { JobQueue } from '../queue/jobQueue';
import { SmsModel, SmsProviderMode, TenantSmsSettings, PlatformSmsSettings } from '../models/sms.model';
import { SubscriptionModel } from '../models/subscription.model';
import { TenantModel } from '../models/tenant.model';
import { getCurrentUsageMonth } from '../models/notification.model';
import { encryptSecret, decryptSecret } from '../utils/crypto';
import { formatCurrency } from '../utils/currencies';
import logger from '../utils/logger';
import {
  SMS_PROVIDERS,
  SmsProviderKey,
  ProviderCredentials,
  isSmsProviderKey,
  sendViaProvider,
  verifyProviderCredentials,
  missingProviderFields,
  assertSafeGatewayUrl,
} from './sms/providers';
import { countSmsSegments, computeSmsCost, normalizeSmsPhone, sanitizeSmsText, maskPhone } from './sms/smsText';

const smsLogger = logger.child('SmsService');

export interface QueueSmsParams {
  tenantId: string;
  to: string;
  message: string;
  eventType: string;
  entityType?: string | null;
  entityId?: string | null;
  /** Set for sends a person triggered; platform SMS then also needs `consent`. */
  requestedByUserId?: string | null;
  /** The person ticked "I agree to be billed" for this send (platform SMS). */
  consent?: boolean;
}

export interface QueueSmsResult {
  queued: boolean;
  messageId?: string;
  providerMode?: SmsProviderMode;
  segments?: number;
  cost?: number;
  error?: string;
  needsConsent?: boolean;
}

export interface TenantSmsStatus {
  enabled: boolean;
  providerMode: SmsProviderMode;
  provider: SmsProviderKey | null;
  providerName: string | null;
  platformAvailable: boolean;
  pricePerSms: number;
  pricingVersion: number;
  consentValid: boolean;
  consentAt: Date | null;
  consentPrice: number | null;
  autoInvoiceReminders: boolean;
  paymentReceipts: boolean;
  unbilledAmount: number;
  unbilledCount: number;
  maxUnbilledAmount: number;
  billingMode: 'SUBSCRIPTION' | 'PAY_PER_DOC';
  /** Whether a send would be attempted right now, and if not why. */
  ready: boolean;
  reason: string | null;
}

function readSecrets(enc: string | null): Record<string, string> {
  if (!enc) return {};
  try {
    const parsed = JSON.parse(decryptSecret(enc) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Split submitted form values into (non-secret config, secrets) for a provider, keeping saved secrets when left blank. */
export function splitProviderInput(
  provider: SmsProviderKey,
  body: Record<string, any>,
  prefix: string,
  existingSecretsEnc: string | null
): { config: Record<string, string>; secretsEnc: string | null } {
  const existing = readSecrets(existingSecretsEnc);
  const config: Record<string, string> = {};
  const secrets: Record<string, string> = { ...existing };
  for (const field of SMS_PROVIDERS[provider].fields) {
    const raw = body[`${prefix}${field.key}`];
    const value = typeof raw === 'string' ? raw.trim().slice(0, field.type === 'textarea' ? 4000 : 500) : '';
    if (field.secret) {
      if (value) secrets[field.key] = value;
    } else {
      config[field.key] = value;
    }
  }
  const keep = Object.fromEntries(
    Object.entries(secrets).filter(([k]) => SMS_PROVIDERS[provider].fields.some((f) => f.secret && f.key === k))
  );
  return { config, secretsEnc: Object.keys(keep).length ? encryptSecret(JSON.stringify(keep)) : null };
}

export function savedSecretKeys(secretsEnc: string | null): string[] {
  const secrets = readSecrets(secretsEnc);
  return Object.keys(secrets).filter((k) => secrets[k]);
}

/** Short SMS texts. Kept compact: every 160 characters is another billable segment. */
export const SmsTemplates = {
  invoiceReminder(p: { tenantName: string; clientName: string; invoiceNumber: string; amount: string; dueDate: string; paymentUrl: string; isOverdue?: boolean }): string {
    const first = (p.clientName || '').split(/\s+/)[0] || 'there';
    const lead = p.isOverdue ? `invoice ${p.invoiceNumber} of ${p.amount} is due` : `invoice ${p.invoiceNumber} of ${p.amount} is ready, due ${p.dueDate}`;
    return `${p.tenantName}: Hi ${first}, ${lead}. Pay online: ${p.paymentUrl}`;
  },
  paymentReceipt(p: { tenantName: string; clientName: string; invoiceNumber: string; amountPaid: string; reference?: string | null; balance?: string | null }): string {
    const first = (p.clientName || '').split(/\s+/)[0] || 'there';
    const ref = p.reference ? ` Ref ${p.reference}.` : '';
    const bal = p.balance ? ` Balance: ${p.balance}.` : ' Paid in full.';
    return `${p.tenantName}: Hi ${first}, we received ${p.amountPaid} for invoice ${p.invoiceNumber}.${ref}${bal} Thank you.`;
  },
};

export class SmsService {
  // ── Configuration lookups ──────────────────────────────────────────

  /** The platform provider to use: the default if enabled & complete, otherwise the first enabled & complete one. */
  static async resolvePlatformProvider(settings?: PlatformSmsSettings): Promise<{ provider: SmsProviderKey; creds: ProviderCredentials } | null> {
    const s = settings || (await SmsModel.getPlatformSettings());
    const rows = (await SmsModel.listPlatformProviders()).filter((r) => r.isEnabled && isSmsProviderKey(r.provider));
    const usable = rows
      .map((r) => ({ provider: r.provider, creds: { config: r.config, secrets: readSecrets(r.secretsEnc) } }))
      .filter((r) => missingProviderFields(r.provider, r.creds).length === 0);
    if (!usable.length) return null;
    return usable.find((r) => r.provider === s.defaultProvider) || usable[0];
  }

  static async isPlatformSmsAvailable(settings?: PlatformSmsSettings): Promise<boolean> {
    const s = settings || (await SmsModel.getPlatformSettings());
    if (!s.platformSmsEnabled) return false;
    return Boolean(await this.resolvePlatformProvider(s));
  }

  static consentIsValid(tenant: TenantSmsSettings, platform: PlatformSmsSettings): boolean {
    return Boolean(tenant.platformConsentAt) && tenant.platformConsentVersion === platform.pricingVersion;
  }

  static async getTenantSmsStatus(tenantId: string): Promise<TenantSmsStatus> {
    const [tenantSettings, platform, unbilled, allowance] = await Promise.all([
      SmsModel.getTenantSettings(tenantId),
      SmsModel.getPlatformSettings(),
      SmsModel.getUnbilledSummary(tenantId).catch(() => ({ amount: 0, count: 0, segments: 0 })),
      SubscriptionModel.getTenantNotificationAllowance(tenantId),
    ]);
    const platformAvailable = await this.isPlatformSmsAvailable(platform);
    const consentValid = this.consentIsValid(tenantSettings, platform);

    let reason: string | null = null;
    if (!tenantSettings.smsEnabled) reason = 'SMS is turned off in SMS settings.';
    else if (tenantSettings.providerMode === 'PLATFORM') {
      if (!platformAvailable) reason = 'Platform SMS is not currently offered by the platform administrator.';
      else if (!consentValid) reason = 'Accept the current platform SMS pricing in SMS settings to use platform SMS.';
    } else if (!tenantSettings.provider || !isSmsProviderKey(tenantSettings.provider)) {
      reason = 'Choose and connect your SMS provider in SMS settings.';
    } else {
      const missing = missingProviderFields(tenantSettings.provider, {
        config: tenantSettings.config,
        secrets: readSecrets(tenantSettings.secretsEnc),
      });
      if (missing.length) reason = `Your SMS provider settings are incomplete (${missing.join(', ')}).`;
    }

    const provider = tenantSettings.providerMode === 'PLATFORM' ? null : tenantSettings.provider;
    return {
      enabled: tenantSettings.smsEnabled,
      providerMode: tenantSettings.providerMode,
      provider,
      providerName: provider && isSmsProviderKey(provider) ? SMS_PROVIDERS[provider].name : null,
      platformAvailable,
      pricePerSms: platform.pricePerSms,
      pricingVersion: platform.pricingVersion,
      consentValid,
      consentAt: tenantSettings.platformConsentAt,
      consentPrice: tenantSettings.platformConsentPrice,
      autoInvoiceReminders: tenantSettings.autoInvoiceReminders,
      paymentReceipts: tenantSettings.paymentReceipts,
      unbilledAmount: unbilled.amount,
      unbilledCount: unbilled.count,
      maxUnbilledAmount: platform.maxUnbilledAmount,
      billingMode: allowance.billingMode,
      ready: reason === null,
      reason,
    };
  }

  // ── Queueing ───────────────────────────────────────────────────────

  /**
   * Validate, price and persist an SMS, then queue it for the worker (one transaction).
   * Never throws for business reasons: returns { queued: false, error }.
   */
  static async queueSms(params: QueueSmsParams): Promise<QueueSmsResult> {
    const to = normalizeSmsPhone(params.to);
    if (!to) return { queued: false, error: 'The phone number is missing or invalid for SMS.' };

    const text = sanitizeSmsText(params.message);
    if (!text) return { queued: false, error: 'The SMS message is empty.' };

    const [tenantSettings, platform] = await Promise.all([
      SmsModel.getTenantSettings(params.tenantId),
      SmsModel.getPlatformSettings(),
    ]);
    if (!tenantSettings.smsEnabled) return { queued: false, error: 'SMS is turned off in SMS settings.' };

    const seg = countSmsSegments(text);
    const mode: SmsProviderMode = tenantSettings.providerMode;
    let provider: SmsProviderKey | null = null;
    let billable = false;
    let unitPrice = 0;
    let cost = 0;
    let billingStatus: 'NOT_BILLABLE' | 'PENDING' | 'WAIVED' = 'NOT_BILLABLE';

    if (mode === 'PLATFORM') {
      if (!(await this.isPlatformSmsAvailable(platform))) {
        return { queued: false, providerMode: mode, error: 'Platform SMS is not currently offered by the platform administrator.' };
      }
      if (!this.consentIsValid(tenantSettings, platform)) {
        return {
          queued: false,
          providerMode: mode,
          needsConsent: true,
          error: `Platform SMS pricing is KES ${platform.pricePerSms.toFixed(2)} per SMS. Accept the pricing in SMS settings before sending.`,
        };
      }
      if (params.requestedByUserId && !params.consent) {
        return {
          queued: false,
          providerMode: mode,
          needsConsent: true,
          error: `Confirm that you accept the platform SMS charge (KES ${platform.pricePerSms.toFixed(2)} per SMS) for this message.`,
        };
      }
      if (seg.segments > platform.maxSegmentsPerMessage) {
        return {
          queued: false,
          providerMode: mode,
          error: `The message is ${seg.segments} SMS long; platform SMS allows up to ${platform.maxSegmentsPerMessage}.`,
        };
      }

      const allowance = await SubscriptionModel.getTenantNotificationAllowance(params.tenantId);
      unitPrice = platform.pricePerSms;
      cost = computeSmsCost(seg.segments, unitPrice);
      billable = true;
      billingStatus = allowance.subscriptionExempt ? 'WAIVED' : 'PENDING';
    } else {
      if (!tenantSettings.provider || !isSmsProviderKey(tenantSettings.provider)) {
        return { queued: false, providerMode: mode, error: 'Choose and connect your SMS provider in SMS settings.' };
      }
      provider = tenantSettings.provider;
      if (seg.segments > 10) return { queued: false, providerMode: mode, error: 'The message is too long for SMS (over 10 parts).' };
    }

    try {
      const messageId = await SmsModel.insertQueued(
        {
          tenantId: params.tenantId,
          providerMode: mode,
          provider,
          recipient: to,
          message: text,
          segments: seg.segments,
          encoding: seg.encoding,
          eventType: params.eventType,
          entityType: params.entityType,
          entityId: params.entityId,
          billable,
          unitPrice,
          cost,
          billingStatus,
          consentUserId: mode === 'PLATFORM' ? params.requestedByUserId || tenantSettings.platformConsentBy : null,
          requestedByUserId: params.requestedByUserId,
          usageMonth: getCurrentUsageMonth(),
        },
        billingStatus === 'PENDING' ? platform.maxUnbilledAmount : null,
        async (client, id) => {
          await JobQueue.enqueue('sms.send', { messageId: id }, { client, dedupeKey: `sms:${id}` });
        }
      );
      return { queued: true, messageId, providerMode: mode, segments: seg.segments, cost };
    } catch (err: any) {
      if (err?.code === 'CREDIT_LIMIT') {
        return {
          queued: false,
          providerMode: mode,
          error: `Unbilled platform SMS charges have reached the KES ${platform.maxUnbilledAmount.toLocaleString()} limit. They are cleared when your next invoice or document payment is settled.`,
        };
      }
      smsLogger.error('Failed to queue SMS', { tenantId: params.tenantId, error: err?.message });
      return { queued: false, providerMode: mode, error: 'The SMS could not be queued. Please try again.' };
    }
  }

  // ── Worker side ────────────────────────────────────────────────────

  /**
   * Deliver one queued SMS. Returns 'retry' when a transient failure should be retried later.
   * Idempotent: a message that is not QUEUED (already sent, failed or being sent) is left alone.
   */
  static async deliver(messageId: string, isFinalAttempt: boolean): Promise<'done' | 'retry'> {
    const msg = await SmsModel.claimForSending(messageId);
    if (!msg) return 'done';

    let provider: SmsProviderKey | null = null;
    let creds: ProviderCredentials | null = null;

    if (msg.providerMode === 'PLATFORM') {
      const resolved = await this.resolvePlatformProvider();
      if (resolved) {
        provider = resolved.provider;
        creds = resolved.creds;
      } else if (appConfig.nodeEnv !== 'production') {
        smsLogger.info('[SMS SIMULATED / DEV MODE - PLATFORM]', { to: maskPhone(msg.recipient), segments: msg.segments });
        await SmsModel.markSent(msg.id, { providerMessageId: `sim_sms_${Date.now()}`, simulated: true });
        return 'done';
      } else {
        await SmsModel.markFailed(msg.id, 'No platform SMS provider is enabled.');
        return 'done';
      }
    } else if (msg.tenantId) {
      const settings = await SmsModel.getTenantSettings(msg.tenantId);
      if (settings.provider && isSmsProviderKey(settings.provider)) {
        provider = settings.provider;
        creds = { config: settings.config, secrets: readSecrets(settings.secretsEnc) };
      }
    }

    if (!provider || !creds) {
      await SmsModel.markFailed(msg.id, 'SMS provider is not configured.');
      return 'done';
    }

    // Record which gateway actually carried the message.
    await SmsModel.setProvider(msg.id, provider);

    const res = await sendViaProvider(provider, creds, msg.recipient, msg.message);
    if (res.ok) {
      await SmsModel.markSent(msg.id, { providerMessageId: res.messageId });
      return 'done';
    }

    const error = res.error || 'SMS gateway rejected the message.';
    if (res.transient && !isFinalAttempt) {
      await SmsModel.requeue(msg.id, error);
      smsLogger.warn('Transient SMS failure, will retry', { id: msg.id, provider, error });
      return 'retry';
    }
    await SmsModel.markFailed(msg.id, error);
    smsLogger.warn('SMS delivery failed', { id: msg.id, provider, error });
    return 'done';
  }

  /** Re-queue messages stuck in the ledger (lost job, crashed worker) and release stale billing reservations. */
  static async sweep(): Promise<{ requeued: number; expired: number; released: number }> {
    const expired = await SmsModel.expireAncient();
    const ids = await SmsModel.findStale();
    let requeued = 0;
    for (const id of ids) {
      const jobId = await JobQueue.enqueue('sms.send', { messageId: id }, { dedupeKey: `sms:${id}` });
      if (jobId) requeued++;
    }
    const released = await SmsModel.releaseStaleReservations();
    return { requeued, expired, released };
  }

  // ── Business triggers ──────────────────────────────────────────────

  /** Automatic SMS for a payment that was just received (worker side, after receipts). */
  static async queuePaymentReceiptSms(params: { tenantId: string; invoiceId: string; paymentId?: string }): Promise<void> {
    const settings = await SmsModel.getTenantSettings(params.tenantId);
    if (!settings.smsEnabled || !settings.paymentReceipts) return;

    const row = await SmsModel.findPaymentReceiptContext(params.invoiceId, params.tenantId, params.paymentId || null);
    if (!row || !row.client_phone || row.paid_amount == null) return;

    const currency = row.currency || row.default_currency || 'KES';
    const balance = parseFloat(row.balance_due || 0);
    const result = await this.queueSms({
      tenantId: params.tenantId,
      to: row.client_phone,
      message: SmsTemplates.paymentReceipt({
        tenantName: row.tenant_name,
        clientName: row.client_name,
        invoiceNumber: row.invoice_number,
        amountPaid: formatCurrency(parseFloat(row.paid_amount), currency),
        reference: row.reference,
        balance: balance > 0 ? formatCurrency(balance, currency) : null,
      }),
      eventType: 'PAYMENT_RECEIPT',
      entityType: 'INVOICE',
      entityId: params.invoiceId,
    });
    if (!result.queued) smsLogger.info('Payment receipt SMS not queued', { invoiceId: params.invoiceId, reason: result.error });
  }

  /** Automatic invoice SMS for recurring billing / due reminders. Respects the tenant's auto-reminder toggle. */
  static async queueAutomaticInvoiceSms(params: {
    tenantId: string;
    tenantName: string;
    clientName: string;
    clientPhone: string | null | undefined;
    invoiceId: string;
    invoiceNumber: string;
    amountFormatted: string;
    dueDateFormatted: string;
    paymentUrl: string;
    eventType: 'RECURRING_INVOICE' | 'INVOICE_REMINDER';
    isOverdue?: boolean;
  }): Promise<boolean> {
    if (!params.clientPhone) return false;
    const settings = await SmsModel.getTenantSettings(params.tenantId);
    if (!settings.smsEnabled || !settings.autoInvoiceReminders) return false;
    const result = await this.queueSms({
      tenantId: params.tenantId,
      to: params.clientPhone,
      message: SmsTemplates.invoiceReminder({
        tenantName: params.tenantName,
        clientName: params.clientName,
        invoiceNumber: params.invoiceNumber,
        amount: params.amountFormatted,
        dueDate: params.dueDateFormatted,
        paymentUrl: params.paymentUrl,
        isOverdue: params.isOverdue,
      }),
      eventType: params.eventType,
      entityType: 'INVOICE',
      entityId: params.invoiceId,
    });
    if (!result.queued) smsLogger.info('Automatic invoice SMS not queued', { invoiceId: params.invoiceId, reason: result.error });
    return result.queued;
  }

  // ── Tenant settings ────────────────────────────────────────────────

  static async saveTenantSettings(params: {
    tenantId: string;
    userId: string;
    body: Record<string, any>;
  }): Promise<{ ok: boolean; message: string }> {
    const b = params.body || {};
    const checked = (v: any) => v === '1' || v === 'on' || v === true || v === 'true';
    const existing = await SmsModel.getTenantSettings(params.tenantId);
    const platform = await SmsModel.getPlatformSettings();

    const smsEnabled = checked(b.smsEnabled);
    const providerMode: SmsProviderMode = b.providerMode === 'PLATFORM' ? 'PLATFORM' : 'TENANT_CUSTOM';
    const provider = isSmsProviderKey(b.provider) ? b.provider : existing.provider;

    let config = existing.config;
    let secretsEnc = existing.secretsEnc;
    if (provider && isSmsProviderKey(provider)) {
      // Switching provider discards the previous provider's secrets.
      const baseSecrets = provider === existing.provider ? existing.secretsEnc : null;
      const split = splitProviderInput(provider, b, 'cfg_', baseSecrets);
      config = split.config;
      secretsEnc = split.secretsEnc;
    }

    let consent: { userId: string; price: number; version: number } | null = null;
    let clearConsent = false;
    if (providerMode === 'PLATFORM') {
      const alreadyValid = this.consentIsValid(existing, platform);
      if (!alreadyValid && !checked(b.platformConsent)) {
        return {
          ok: false,
          message: `To use platform SMS you must accept the charge of KES ${platform.pricePerSms.toFixed(2)} per SMS, billed with your platform invoices.`,
        };
      }
      if (!alreadyValid) consent = { userId: params.userId, price: platform.pricePerSms, version: platform.pricingVersion };
    } else if (checked(b.withdrawConsent)) {
      clearConsent = true;
    }

    if (smsEnabled && providerMode === 'TENANT_CUSTOM' && provider === 'GENERIC_HTTP' && config.url) {
      try {
        await assertSafeGatewayUrl(config.url);
      } catch (err: any) {
        return { ok: false, message: err.message };
      }
    }

    await SmsModel.upsertTenantSettings({
      tenantId: params.tenantId,
      smsEnabled,
      providerMode,
      provider: provider && isSmsProviderKey(provider) ? provider : null,
      config,
      secretsEnc,
      autoInvoiceReminders: checked(b.autoInvoiceReminders),
      paymentReceipts: checked(b.paymentReceipts),
      consent,
      clearConsent,
    });
    return { ok: true, message: 'SMS settings saved.' };
  }

  /** Verify credentials and optionally send a real test SMS (directly, so the result is immediate). */
  static async testTenantConnection(params: { tenantId: string; userId: string; body: Record<string, any> }): Promise<{ success: boolean; message: string }> {
    const b = params.body || {};
    const existing = await SmsModel.getTenantSettings(params.tenantId);
    const tenant = await TenantModel.findById(params.tenantId);
    const testPhone = typeof b.testPhone === 'string' ? b.testPhone.trim() : '';

    if (b.providerMode === 'PLATFORM') {
      if (!testPhone) return { success: false, message: 'Enter a phone number to receive the test SMS.' };
      const res = await this.queueSms({
        tenantId: params.tenantId,
        to: testPhone,
        message: `${tenant?.name || 'Your workspace'}: platform SMS is working.`,
        eventType: 'TEST',
        requestedByUserId: params.userId,
        consent: b.consent === true || b.consent === '1',
      });
      return res.queued
        ? { success: true, message: `Test SMS queued (KES ${res.cost?.toFixed(2)} will be billed).` }
        : { success: false, message: res.error || 'Test SMS could not be queued.' };
    }

    const provider = isSmsProviderKey(b.provider) ? b.provider : existing.provider;
    if (!provider || !isSmsProviderKey(provider)) return { success: false, message: 'Choose an SMS provider first.' };
    const split = splitProviderInput(provider, b, 'cfg_', provider === existing.provider ? existing.secretsEnc : null);
    const creds: ProviderCredentials = { config: split.config, secrets: readSecrets(split.secretsEnc) };

    if (!testPhone) {
      const verified = await verifyProviderCredentials(provider, creds);
      return { success: verified.ok, message: verified.message };
    }
    const to = normalizeSmsPhone(testPhone);
    if (!to) return { success: false, message: 'The test phone number is invalid. Use e.g. 254712345678.' };
    const sent = await sendViaProvider(provider, creds, to, `${tenant?.name || 'Your workspace'}: your SMS gateway is connected.`);
    return sent.ok
      ? { success: true, message: `Test SMS sent to +${to} via ${SMS_PROVIDERS[provider].name}.` }
      : { success: false, message: sent.error || 'The gateway rejected the test SMS.' };
  }

  // ── Platform admin ─────────────────────────────────────────────────

  static async savePlatformSettings(userId: string | null, body: Record<string, any>): Promise<{ ok: boolean; message: string }> {
    const checked = (v: any) => v === '1' || v === 'on' || v === true || v === 'true';
    const price = parseFloat(String(body.pricePerSms ?? '1'));
    if (!Number.isFinite(price) || price < 1) {
      return { ok: false, message: 'The price per SMS must be at least KES 1.00.' };
    }
    const maxUnbilled = parseFloat(String(body.maxUnbilledAmount ?? '5000'));
    const maxSegments = parseInt(String(body.maxSegmentsPerMessage ?? '4'), 10);

    for (const key of Object.keys(SMS_PROVIDERS) as SmsProviderKey[]) {
      const existing = await SmsModel.getPlatformProvider(key);
      const split = splitProviderInput(key, body, `p_${key}_`, existing?.secretsEnc || null);
      const enabled = checked(body[`p_${key}_enabled`]);
      if (enabled && key === 'GENERIC_HTTP' && split.config.url) {
        try {
            await assertSafeGatewayUrl(split.config.url);
        } catch (err: any) {
          return { ok: false, message: `Generic gateway: ${err.message}` };
        }
      }
      await SmsModel.upsertPlatformProvider({ provider: key, isEnabled: enabled, config: split.config, secretsEnc: split.secretsEnc });
    }

    const defaultProvider = isSmsProviderKey(body.defaultProvider) ? body.defaultProvider : null;
    const before = await SmsModel.getPlatformSettings();
    const saved = await SmsModel.updatePlatformSettings(
      {
        platformSmsEnabled: checked(body.platformSmsEnabled),
        defaultProvider,
        pricePerSms: price,
        maxUnbilledAmount: Number.isFinite(maxUnbilled) ? maxUnbilled : 5000,
        maxSegmentsPerMessage: Number.isFinite(maxSegments) ? maxSegments : 4,
      },
      userId
    );
    const priceChanged = saved.pricingVersion !== before.pricingVersion;
    return {
      ok: true,
      message: priceChanged
        ? 'SMS settings saved. The price changed, so tenants on platform SMS must accept the new price before sending again.'
        : 'SMS settings saved.',
    };
  }

  static async testPlatformProvider(params: { provider: string; testPhone?: string; body: Record<string, any> }): Promise<{ success: boolean; message: string }> {
    if (!isSmsProviderKey(params.provider)) return { success: false, message: 'Unknown provider.' };
    const provider = params.provider;
    const existing = await SmsModel.getPlatformProvider(provider);
    const split = splitProviderInput(provider, params.body || {}, `p_${provider}_`, existing?.secretsEnc || null);
    const creds: ProviderCredentials = { config: split.config, secrets: readSecrets(split.secretsEnc) };

    let result: { success: boolean; message: string };
    const phone = (params.testPhone || '').trim();
    if (phone) {
      const to = normalizeSmsPhone(phone);
      if (!to) return { success: false, message: 'The test phone number is invalid. Use e.g. 254712345678.' };
      const sent = await sendViaProvider(provider, creds, to, `${appConfig.appName}: platform SMS via ${SMS_PROVIDERS[provider].name} is connected.`);
      result = sent.ok
        ? { success: true, message: `Test SMS sent to +${to}.` }
        : { success: false, message: sent.error || 'The gateway rejected the test SMS.' };
    } else {
      const v = await verifyProviderCredentials(provider, creds);
      result = { success: v.ok, message: v.message };
    }
    if (existing) await SmsModel.recordPlatformProviderTest(provider, result.success, result.message).catch(() => undefined);
    return result;
  }
}

export default SmsService;
