// ══════════════════════════════════════════════════════════════════════
// WhatsApp Business Cloud API Service (Dual-Mode: Platform vs Tenant Custom)
// Sends automated invoice payment reminders & payment confirmations with
// online payment links via Meta WhatsApp Business Platform Graph API.
// ══════════════════════════════════════════════════════════════════════

import axios from 'axios';
import appConfig from '../config/app';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { TenantModel } from '../models/tenant.model';
import { NotificationModel, getCurrentUsageMonth } from '../models/notification.model';
import { NotificationQuotaService } from './notificationQuota.service';
import { decryptSecret } from '../utils/crypto';
import logger from '../utils/logger';

const waLogger = logger.child('WhatsAppService');

const GRAPH_VERSION_REGEX = /^v\d+\.\d+$/;
const PHONE_NUMBER_ID_REGEX = /^\d{5,30}$/;

export interface WhatsAppSendResult {
  sent: boolean;
  simulated?: boolean;
  blockedByQuota?: boolean;
  providerMode: 'PLATFORM' | 'TENANT_CUSTOM';
  messageId?: string;
  error?: string;
}

export interface InvoiceWhatsAppReminderParams {
  tenantId: string;
  tenantName: string;
  clientName: string;
  clientPhone: string;
  invoiceId: string;
  invoiceNumber: string;
  amountFormatted: string;
  dueDateFormatted: string;
  paymentUrl: string;
  eventType?: 'RECURRING_INVOICE' | 'INVOICE_REMINDER' | 'MANUAL_INVOICE';
  isOverdue?: boolean;
}

export interface PaymentReceiptWhatsAppParams {
  tenantId: string;
  tenantName: string;
  clientName: string;
  clientPhone: string;
  invoiceId: string;
  invoiceNumber: string;
  receiptNumber: string;
  amountPaidFormatted: string;
  paymentMethod: string;
  paymentReference: string;
  isFullSettlement?: boolean;
  balanceDueFormatted?: string;
  receiptDownloadUrl?: string;
  skipPolicyCheck?: boolean;
}

/**
 * Normalize a phone number to Meta WhatsApp Cloud API format (digits-only E.164, no "+").
 * Defaults Kenyan local formats (07xxxxxxxx / 01xxxxxxxx) to 254xxxxxxxxx.
 */
export function normalizeWhatsAppPhone(
  rawPhone: string | null | undefined,
  defaultCountryCode: string = '254'
): string | null {
  if (!rawPhone) return null;
  let digits = String(rawPhone).trim().replace(/[^0-9+]/g, '');
  if (!digits) return null;

  if (digits.startsWith('+')) {
    digits = digits.slice(1);
  } else if (digits.startsWith('00')) {
    digits = digits.slice(2);
  } else if (digits.startsWith('0') && digits.length === 10) {
    digits = `${defaultCountryCode}${digits.slice(1)}`;
  } else if (digits.length === 9 && (digits.startsWith('7') || digits.startsWith('1'))) {
    digits = `${defaultCountryCode}${digits}`;
  }

  digits = digits.replace(/[^0-9]/g, '');
  if (digits.length < 8 || digits.length > 15) {
    return null;
  }
  return digits;
}

/**
 * Sanitize Meta Graph API version string against allow-list pattern (SSRF / path-injection safe).
 */
export function sanitizeGraphApiVersion(version?: string | null): string {
  const cleaned = String(version || 'v21.0').trim();
  return GRAPH_VERSION_REGEX.test(cleaned) ? cleaned : 'v21.0';
}

/**
 * Build Platform-managed automated WhatsApp reminder text.
 * Explicitly states this is an automated message and prominently shows the Tenant Name.
 */
export function buildPlatformInvoiceReminderMessage(params: {
  platformName?: string;
  tenantName: string;
  clientName: string;
  invoiceNumber: string;
  amountFormatted: string;
  dueDateFormatted: string;
  paymentUrl: string;
  isOverdue?: boolean;
}): string {
  const platformName = (params.platformName || appConfig.appName || 'PM & ERP SaaS').trim();
  const statusLine = params.isOverdue
    ? `Invoice *${params.invoiceNumber}* is now due for payment.`
    : `Invoice *${params.invoiceNumber}* has been issued and is ready for payment.`;

  return [
    `[Automated Message via ${platformName}]`,
    `Sent on behalf of *${params.tenantName}*`,
    '',
    `Hello ${params.clientName},`,
    statusLine,
    '',
    `Amount Due: *${params.amountFormatted}*`,
    `Due Date: ${params.dueDateFormatted}`,
    '',
    `Pay securely online (M-Pesa / Card):`,
    params.paymentUrl,
    '',
    `This is an automated billing notification sent on behalf of ${params.tenantName}.`,
  ].join('\n');
}

/**
 * Build Tenant-custom WhatsApp reminder text (sent directly from tenant's own WhatsApp number).
 */
export function buildTenantCustomInvoiceReminderMessage(params: {
  tenantName: string;
  clientName: string;
  invoiceNumber: string;
  amountFormatted: string;
  dueDateFormatted: string;
  paymentUrl: string;
  customNote?: string | null;
  isOverdue?: boolean;
}): string {
  const statusLine = params.isOverdue
    ? `This is a reminder that invoice *${params.invoiceNumber}* from *${params.tenantName}* is due for payment.`
    : `Your invoice *${params.invoiceNumber}* from *${params.tenantName}* is ready for payment.`;

  const lines = [
    `Hello ${params.clientName},`,
    '',
    statusLine,
    `Amount Due: *${params.amountFormatted}*`,
    `Due Date: ${params.dueDateFormatted}`,
    '',
    `Pay online (M-Pesa / Card):`,
    params.paymentUrl,
  ];

  if (params.customNote && params.customNote.trim()) {
    lines.push('', params.customNote.trim());
  }

  lines.push('', `Thank you,`, params.tenantName);
  return lines.join('\n');
}

export function buildPaymentReceiptMessage(params: {
  isPlatformManaged: boolean;
  platformName?: string;
  tenantName: string;
  clientName: string;
  receiptNumber: string;
  invoiceNumber: string;
  amountPaidFormatted: string;
  paymentMethod: string;
  paymentReference: string;
  isFullSettlement?: boolean;
  balanceDueFormatted?: string;
  receiptDownloadUrl?: string;
}): string {
  const platformName = (params.platformName || appConfig.appName || 'PM & ERP SaaS').trim();
  const header = params.isPlatformManaged
    ? [`[Automated Receipt via ${platformName}]`, `Sent on behalf of *${params.tenantName}*`, '']
    : [];

  const introLine = params.isFullSettlement
    ? `Invoice *${params.invoiceNumber}* has been *paid in full* (*${params.amountPaidFormatted}*).`
    : `We have received your payment of *${params.amountPaidFormatted}* for invoice *${params.invoiceNumber}*.`;

  const lines = [
    ...header,
    `Hello ${params.clientName},`,
    introLine,
    '',
    `Receipt: *${params.receiptNumber}*`,
    `Method: ${params.paymentMethod}`,
    `Reference: ${params.paymentReference}`,
  ];

  if (params.balanceDueFormatted) {
    lines.push(`Balance Due: ${params.balanceDueFormatted}`);
  }

  if (params.receiptDownloadUrl) {
    lines.push('', `Download Official Receipt (PDF):`, params.receiptDownloadUrl);
  }

  lines.push(
    '',
    params.isPlatformManaged
      ? `This is an automated payment receipt sent on behalf of ${params.tenantName}.`
      : `Thank you for your payment — ${params.tenantName}.`
  );

  return lines.join('\n');
}

export class WhatsAppService {
  /**
   * Dispatch a Meta WhatsApp Cloud API request (template or plain text).
   */
  private async callMetaCloudApi(config: {
    phoneNumberId: string;
    accessToken: string;
    apiVersion: string;
    toPhone: string;
    textBody: string;
    templateName?: string | null;
    templateLang?: string | null;
    templateBodyParams?: string[];
  }): Promise<{ ok: boolean; messageId?: string; error?: string }> {
    const cleanPhoneNumberId = String(config.phoneNumberId || '').trim();
    if (!PHONE_NUMBER_ID_REGEX.test(cleanPhoneNumberId)) {
      return { ok: false, error: 'WhatsApp phone number ID must be numeric.' };
    }

    const version = sanitizeGraphApiVersion(config.apiVersion);
    const endpoint = `https://graph.facebook.com/${version}/${cleanPhoneNumberId}/messages`;

    const hasTemplate = Boolean(config.templateName && config.templateName.trim());
    const payload: Record<string, any> = hasTemplate
      ? {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: config.toPhone,
          type: 'template',
          template: {
            name: config.templateName!.trim(),
            language: { code: (config.templateLang || 'en').trim() || 'en' },
            ...(config.templateBodyParams && config.templateBodyParams.length > 0
              ? {
                  components: [
                    {
                      type: 'body',
                      parameters: config.templateBodyParams.map((val) => ({
                        type: 'text',
                        text: String(val).slice(0, 1024),
                      })),
                    },
                  ],
                }
              : {}),
          },
        }
      : {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: config.toPhone,
          type: 'text',
          text: {
            preview_url: true,
            body: config.textBody,
          },
        };

    try {
      const response = await axios.post(endpoint, payload, {
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
          'Content-Type': 'application/json',
        },
        timeout: 15000,
      });

      const messageId = response.data?.messages?.[0]?.id || undefined;
      return { ok: true, messageId };
    } catch (err: any) {
      const metaErr = err?.response?.data?.error;
      const msg = metaErr?.message || err?.message || 'WhatsApp API request failed.';
      waLogger.error('Meta WhatsApp Cloud API call failed', {
        status: err?.response?.status,
        metaCode: metaErr?.code,
        error: msg,
      });
      return { ok: false, error: msg };
    }
  }

  /**
   * Resolve credentials for a tenant (Platform-managed vs Tenant Custom) and send an invoice reminder.
   */
  async sendInvoiceReminder(params: InvoiceWhatsAppReminderParams): Promise<WhatsAppSendResult> {
    const usageMonth = getCurrentUsageMonth();
    const tenant = await TenantModel.findById(params.tenantId);
    if (!tenant) {
      return { sent: false, providerMode: 'PLATFORM', error: 'Tenant not found.' };
    }

    const providerMode: 'PLATFORM' | 'TENANT_CUSTOM' =
      tenant.whatsappProviderMode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM';

    const normalizedPhone = normalizeWhatsAppPhone(params.clientPhone);
    if (!normalizedPhone) {
      return {
        sent: false,
        providerMode,
        error: 'Client phone number is missing or invalid for WhatsApp delivery.',
      };
    }

    const eventType = params.eventType || 'INVOICE_REMINDER';

    if (providerMode === 'PLATFORM') {
      const platformSettings = await PlatformPaymentSettingsModel.getSettings();
      if (!platformSettings.platformWhatsappEnabled) {
        return {
          sent: false,
          providerMode: 'PLATFORM',
          error: 'Platform-level WhatsApp delivery is currently disabled by the administrator.',
        };
      }

      // Enforce per-package monthly free WhatsApp quota
      const quota = await NotificationQuotaService.checkPlatformQuota(
        params.tenantId,
        'WHATSAPP',
        usageMonth
      );
      if (!quota.allowed) {
        await NotificationModel.recordLog({
          tenantId: params.tenantId,
          channel: 'WHATSAPP',
          providerMode: 'PLATFORM',
          eventType,
          recipient: normalizedPhone,
          entityType: 'INVOICE',
          entityId: params.invoiceId,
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

      const accessToken = decryptSecret(platformSettings.platformWhatsappAccessTokenEnc);
      const phoneNumberId = platformSettings.platformWhatsappPhoneNumberId;
      const textBody = buildPlatformInvoiceReminderMessage({
        platformName: appConfig.appName,
        tenantName: params.tenantName,
        clientName: params.clientName,
        invoiceNumber: params.invoiceNumber,
        amountFormatted: params.amountFormatted,
        dueDateFormatted: params.dueDateFormatted,
        paymentUrl: params.paymentUrl,
        isOverdue: params.isOverdue,
      });

      if (!phoneNumberId || !accessToken) {
        if (appConfig.nodeEnv !== 'production') {
          waLogger.info('[WHATSAPP SIMULATED / DEV MODE - PLATFORM]', {
            tenantId: params.tenantId,
            to: normalizedPhone,
            invoiceNumber: params.invoiceNumber,
          });
          await NotificationModel.recordLog({
            tenantId: params.tenantId,
            channel: 'WHATSAPP',
            providerMode: 'PLATFORM',
            eventType,
            recipient: normalizedPhone,
            entityType: 'INVOICE',
            entityId: params.invoiceId,
            status: 'SIMULATED',
            providerMessageId: `sim_wa_${Date.now()}`,
            usageMonth,
          });
          return { sent: true, simulated: true, providerMode: 'PLATFORM' };
        }
        const errMsg = 'Platform WhatsApp API credentials are not configured yet.';
        await NotificationModel.recordLog({
          tenantId: params.tenantId,
          channel: 'WHATSAPP',
          providerMode: 'PLATFORM',
          eventType,
          recipient: normalizedPhone,
          entityType: 'INVOICE',
          entityId: params.invoiceId,
          status: 'FAILED',
          errorMessage: errMsg,
          usageMonth,
        });
        return { sent: false, providerMode: 'PLATFORM', error: errMsg };
      }

      const apiRes = await this.callMetaCloudApi({
        phoneNumberId,
        accessToken,
        apiVersion: platformSettings.platformWhatsappApiVersion,
        toPhone: normalizedPhone,
        textBody,
        templateName: platformSettings.platformWhatsappTemplateName,
        templateLang: platformSettings.platformWhatsappTemplateLang,
        templateBodyParams: [
          params.tenantName,
          params.clientName,
          params.invoiceNumber,
          params.amountFormatted,
          params.dueDateFormatted,
          params.paymentUrl,
        ],
      });

      await NotificationModel.recordLog({
        tenantId: params.tenantId,
        channel: 'WHATSAPP',
        providerMode: 'PLATFORM',
        eventType,
        recipient: normalizedPhone,
        entityType: 'INVOICE',
        entityId: params.invoiceId,
        status: apiRes.ok ? 'SENT' : 'FAILED',
        providerMessageId: apiRes.messageId || null,
        errorMessage: apiRes.error || null,
        usageMonth,
      });

      return {
        sent: apiRes.ok,
        providerMode: 'PLATFORM',
        messageId: apiRes.messageId,
        error: apiRes.error,
      };
    }

    // TENANT_CUSTOM mode: unlimited sending using tenant's own Meta WhatsApp Cloud API credentials
    const tenantToken = decryptSecret(tenant.whatsappAccessTokenEnc);
    const tenantPhoneId = (tenant.whatsappPhoneNumberId || '').trim();
    if (!tenantPhoneId || !tenantToken) {
      const errMsg =
        'Custom WhatsApp API credentials are incomplete. Please add your Phone Number ID and Access Token in Workspace Settings.';
      await NotificationModel.recordLog({
        tenantId: params.tenantId,
        channel: 'WHATSAPP',
        providerMode: 'TENANT_CUSTOM',
        eventType,
        recipient: normalizedPhone,
        entityType: 'INVOICE',
        entityId: params.invoiceId,
        status: 'FAILED',
        errorMessage: errMsg,
        usageMonth,
      });
      return { sent: false, providerMode: 'TENANT_CUSTOM', error: errMsg };
    }

    const textBody = buildTenantCustomInvoiceReminderMessage({
      tenantName: params.tenantName,
      clientName: params.clientName,
      invoiceNumber: params.invoiceNumber,
      amountFormatted: params.amountFormatted,
      dueDateFormatted: params.dueDateFormatted,
      paymentUrl: params.paymentUrl,
      customNote: tenant.whatsappReminderNote,
      isOverdue: params.isOverdue,
    });

    const apiRes = await this.callMetaCloudApi({
      phoneNumberId: tenantPhoneId,
      accessToken: tenantToken,
      apiVersion: tenant.whatsappApiVersion || 'v21.0',
      toPhone: normalizedPhone,
      textBody,
      templateName: tenant.whatsappTemplateName,
      templateLang: tenant.whatsappTemplateLang,
      templateBodyParams: [
        params.clientName,
        params.invoiceNumber,
        params.amountFormatted,
        params.dueDateFormatted,
        params.paymentUrl,
      ],
    });

    await NotificationModel.recordLog({
      tenantId: params.tenantId,
      channel: 'WHATSAPP',
      providerMode: 'TENANT_CUSTOM',
      eventType,
      recipient: normalizedPhone,
      entityType: 'INVOICE',
      entityId: params.invoiceId,
      status: apiRes.ok ? 'SENT' : 'FAILED',
      providerMessageId: apiRes.messageId || null,
      errorMessage: apiRes.error || null,
      usageMonth,
    });

    return {
      sent: apiRes.ok,
      providerMode: 'TENANT_CUSTOM',
      messageId: apiRes.messageId,
      error: apiRes.error,
    };
  }

  /**
   * Send payment confirmation via WhatsApp when tenant has enabled whatsappPaymentReceipts.
   */
  async sendPaymentReceipt(params: PaymentReceiptWhatsAppParams): Promise<WhatsAppSendResult> {
    const usageMonth = getCurrentUsageMonth();
    const tenant = await TenantModel.findById(params.tenantId);
    if (!tenant || !tenant.whatsappEnabled) {
      return { sent: false, providerMode: 'PLATFORM', error: 'WhatsApp notifications are disabled in Workspace Settings.' };
    }
    const channelAllowsWa =
      tenant.autoReceiptChannel === 'WHATSAPP' ||
      tenant.autoReceiptChannel === 'BOTH' ||
      Boolean(tenant.whatsappPaymentReceipts);
    if (!params.skipPolicyCheck && !channelAllowsWa) {
      return { sent: false, providerMode: 'PLATFORM', error: 'WhatsApp receipts disabled.' };
    }

    const providerMode: 'PLATFORM' | 'TENANT_CUSTOM' =
      tenant.whatsappProviderMode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM';

    const normalizedPhone = normalizeWhatsAppPhone(params.clientPhone);
    if (!normalizedPhone) {
      return { sent: false, providerMode, error: 'Invalid client phone number.' };
    }

    let phoneNumberId = '';
    let accessToken: string | null = null;
    let apiVersion = 'v21.0';

    if (providerMode === 'PLATFORM') {
      const platformSettings = await PlatformPaymentSettingsModel.getSettings();
      if (!platformSettings.platformWhatsappEnabled) {
        return { sent: false, providerMode: 'PLATFORM', error: 'Platform WhatsApp disabled.' };
      }
      const quota = await NotificationQuotaService.checkPlatformQuota(
        params.tenantId,
        'WHATSAPP',
        usageMonth
      );
      if (!quota.allowed) {
        await NotificationModel.recordLog({
          tenantId: params.tenantId,
          channel: 'WHATSAPP',
          providerMode: 'PLATFORM',
          eventType: 'PAYMENT_RECEIPT',
          recipient: normalizedPhone,
          entityType: 'INVOICE',
          entityId: params.invoiceId,
          status: 'BLOCKED_QUOTA',
          errorMessage: quota.reason,
          usageMonth,
        });
        return { sent: false, blockedByQuota: true, providerMode: 'PLATFORM', error: quota.reason };
      }
      phoneNumberId = platformSettings.platformWhatsappPhoneNumberId;
      accessToken = decryptSecret(platformSettings.platformWhatsappAccessTokenEnc);
      apiVersion = platformSettings.platformWhatsappApiVersion;
    } else {
      phoneNumberId = (tenant.whatsappPhoneNumberId || '').trim();
      accessToken = decryptSecret(tenant.whatsappAccessTokenEnc);
      apiVersion = tenant.whatsappApiVersion || 'v21.0';
    }

    const textBody = buildPaymentReceiptMessage({
      isPlatformManaged: providerMode === 'PLATFORM',
      platformName: appConfig.appName,
      tenantName: params.tenantName,
      clientName: params.clientName,
      receiptNumber: params.receiptNumber,
      invoiceNumber: params.invoiceNumber,
      amountPaidFormatted: params.amountPaidFormatted,
      paymentMethod: params.paymentMethod,
      paymentReference: params.paymentReference,
      isFullSettlement: params.isFullSettlement,
      balanceDueFormatted: params.balanceDueFormatted,
      receiptDownloadUrl: params.receiptDownloadUrl,
    });

    if (!phoneNumberId || !accessToken) {
      if (providerMode === 'PLATFORM' && appConfig.nodeEnv !== 'production') {
        waLogger.info('[WHATSAPP RECEIPT SIMULATED / DEV MODE - PLATFORM]', {
          tenantId: params.tenantId,
          to: normalizedPhone,
          receiptNumber: params.receiptNumber,
        });
        await NotificationModel.recordLog({
          tenantId: params.tenantId,
          channel: 'WHATSAPP',
          providerMode: 'PLATFORM',
          eventType: 'PAYMENT_RECEIPT',
          recipient: normalizedPhone,
          entityType: 'INVOICE',
          entityId: params.invoiceId,
          status: 'SIMULATED',
          providerMessageId: `sim_wa_rec_${Date.now()}`,
          usageMonth,
        });
        return { sent: true, simulated: true, providerMode: 'PLATFORM' };
      }
      return { sent: false, providerMode, error: 'WhatsApp credentials not configured.' };
    }

    const apiRes = await this.callMetaCloudApi({
      phoneNumberId,
      accessToken,
      apiVersion,
      toPhone: normalizedPhone,
      textBody,
    });

    await NotificationModel.recordLog({
      tenantId: params.tenantId,
      channel: 'WHATSAPP',
      providerMode,
      eventType: 'PAYMENT_RECEIPT',
      recipient: normalizedPhone,
      entityType: 'INVOICE',
      entityId: params.invoiceId,
      status: apiRes.ok ? 'SENT' : 'FAILED',
      providerMessageId: apiRes.messageId || null,
      errorMessage: apiRes.error || null,
      usageMonth,
    });

    return {
      sent: apiRes.ok,
      providerMode,
      messageId: apiRes.messageId,
      error: apiRes.error,
    };
  }

  /**
   * Verify WhatsApp Cloud API credentials (and optionally send a test message).
   */
  async testConnection(params: {
    phoneNumberId: string;
    accessToken: string;
    apiVersion?: string;
    testPhone?: string;
    senderLabel?: string;
    isPlatformMode?: boolean;
    templateName?: string;
    templateLang?: string;
  }): Promise<{ success: boolean; message: string; displayPhone?: string; verifiedName?: string }> {
    const cleanPhoneId = String(params.phoneNumberId || '').trim();
    const cleanToken = String(params.accessToken || '').trim();

    if (!cleanPhoneId || !PHONE_NUMBER_ID_REGEX.test(cleanPhoneId)) {
      return {
        success: false,
        message: 'Enter a valid numeric WhatsApp phone number ID.',
      };
    }
    if (!cleanToken) {
      return {
        success: false,
        message: 'Access token is required to verify the WhatsApp Cloud API connection.',
      };
    }

    const version = sanitizeGraphApiVersion(params.apiVersion);
    const verifyUrl = `https://graph.facebook.com/${version}/${cleanPhoneId}?fields=display_phone_number,verified_name,quality_rating`;

    let displayPhone = '';
    let verifiedName = '';

    try {
      const verifyRes = await axios.get(verifyUrl, {
        headers: { Authorization: `Bearer ${cleanToken}` },
        timeout: 10000,
      });
      displayPhone = verifyRes.data?.display_phone_number || cleanPhoneId;
      verifiedName = verifyRes.data?.verified_name || 'Verified Business Number';
    } catch (err: any) {
      const metaErr = err?.response?.data?.error;
      return {
        success: false,
        message: `Meta API verification failed: ${metaErr?.message || err?.message || 'Invalid credentials or phone number ID.'}`,
      };
    }

    if (params.testPhone && params.testPhone.trim()) {
      const normalized = normalizeWhatsAppPhone(params.testPhone);
      if (!normalized) {
        return {
          success: false,
          displayPhone,
          verifiedName,
          message: `Credentials verified (${verifiedName} — ${displayPhone}), but test phone number format is invalid. Use format 254712345678.`,
        };
      }

      const label = params.senderLabel || appConfig.appName;
      const bodyText = params.isPlatformMode
        ? `[Automated Test via ${appConfig.appName}]\nSent on behalf of *${label}*\n\nYour WhatsApp Business API integration is connected and ready to deliver automated invoice payment links.`
        : `WhatsApp test from *${label}*: Your workspace WhatsApp Business API integration is connected and ready to send automated invoice reminders.`;

      const sendRes = await this.callMetaCloudApi({
        phoneNumberId: cleanPhoneId,
        accessToken: cleanToken,
        apiVersion: version,
        toPhone: normalized,
        textBody: bodyText,
        templateName: params.templateName,
        templateLang: params.templateLang,
        templateBodyParams: params.templateName
          ? params.isPlatformMode
            ? [label, 'Test Recipient', 'INV-TEST-0001', 'KES 1,000.00', 'Today', `${appConfig.appUrl}/pay/demo`]
            : ['Test Recipient', 'INV-TEST-0001', 'KES 1,000.00', 'Today', `${appConfig.appUrl}/pay/demo`]
          : undefined,
      });

      if (!sendRes.ok) {
        return {
          success: false,
          displayPhone,
          verifiedName,
          message: `Credentials verified (${verifiedName} — ${displayPhone}), but sending the test message failed: ${sendRes.error}`,
        };
      }

      return {
        success: true,
        displayPhone,
        verifiedName,
        message: `Connected (${verifiedName} — ${displayPhone}) and test message dispatched to +${normalized}.`,
      };
    }

    return {
      success: true,
      displayPhone,
      verifiedName,
      message: `Connected successfully to WhatsApp Business number ${verifiedName} (${displayPhone}).`,
    };
  }
}

export const whatsappService = new WhatsAppService();
export default whatsappService;
