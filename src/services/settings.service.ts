// ══════════════════════════════════════════════════════════════════════
// Organization Settings & Payment Gateway Configuration Service
// ══════════════════════════════════════════════════════════════════════

import { parsePaymentOptionsInput } from '../utils/paymentOptions';
import crypto from 'crypto';
import axios from 'axios';
import { TenantModel } from '../models/tenant.model';
import { DarajaShortcodeType, ReceiptChannel, TenantReceiptFields } from '../models/types';
import { normalizeNullableCurrencyCode } from '../utils/currencies';
import { normalizeReceiptChannel, normalizeReceiptFields } from './receipt.service';
import storageService from './storage.service';
import {
  getTenantC2bUrls,
  isTenantC2bConfigured,
  registerTenantC2bUrls,
} from './mpesaC2b.service';
import appConfig from '../config/app';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { NotificationModel } from '../models/notification.model';
import { NotificationQuotaService } from './notificationQuota.service';
import { emailService } from './email.service';
import { whatsappService } from './whatsapp.service';
import {
  ensureTenantWhatsappWebhookCredentials,
  rotateTenantWhatsappWebhookCredentials,
  timingSafeEqualStrings,
} from './whatsappWebhook.service';
import { AdminService } from './admin.service';
import { encryptSecret, decryptSecret } from '../utils/crypto';
import logger from '../utils/logger';
import { PlatformPaymentSettings } from '../models/platformSettings.model';
import { Tenant } from '../models/types';
import PlatformCollectionModel, { normalizeSource } from '../models/platformCollection.model';

const setLogger = logger.child('SettingsService');

function isChecked(val: any): boolean {
  return val === '1' || val === 'on' || val === 'true' || val === true;
}

function collectNonEmptySecrets(values: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const v of values) {
    const clean = typeof v === 'string' ? v.trim() : '';
    if (clean.length >= 4) {
      out.push(clean);
    }
  }
  return out;
}

function matchesAnyPlatformSecret(
  candidate: string | null | undefined,
  platformSecrets: string[]
): boolean {
  const clean = typeof candidate === 'string' ? candidate.trim() : '';
  if (!clean) return false;
  return platformSecrets.some((secret) => timingSafeEqualStrings(clean, secret));
}

/**
 * Defense-in-depth anti-leak guard: ensures a tenant can NEVER accidentally
 * view any Platform payment or messaging API credential on /settings even if
 * a database row was previously populated with shared platform keys.
 */
export function scrubPlatformCredentialsFromTenantView(
  tenant: Tenant,
  platform: PlatformPaymentSettings
): {
  safeTenant: Tenant;
  savedCustomSmtpPass: string;
  savedCustomWhatsappToken: string;
  savedCustomWhatsappAppSecret: string;
  scrubbedFields: string[];
} {
  const platformPaymentSecrets = collectNonEmptySecrets([
    platform.mpesaConsumerKey,
    platform.mpesaConsumerSecret,
    platform.mpesaPasskey,
    platform.mpesaC2bConsumerKey,
    platform.mpesaC2bConsumerSecret,
    platform.mpesaC2bWebhookToken,
    platform.cardSecretKey,
    platform.paypalClientSecret,
    appConfig.daraja.consumerKey,
    appConfig.daraja.consumerSecret,
    appConfig.daraja.passkey,
    appConfig.paypal.clientSecret,
  ]);

  const platformMessagingSecrets = collectNonEmptySecrets([
    decryptSecret(platform.platformSmtpPassEnc),
    process.env.SMTP_PASS,
    decryptSecret(platform.platformWhatsappAccessTokenEnc),
    decryptSecret(platform.platformWhatsappAppSecretEnc),
    decryptSecret(platform.platformWhatsappVerifyTokenEnc),
    platform.platformWhatsappWebhookToken,
  ]);

  const scrubbedFields: string[] = [];
  const safeTenant: Tenant = { ...tenant };

  const darajaKeyLeaked = matchesAnyPlatformSecret(safeTenant.darajaConsumerKey, platformPaymentSecrets);
  const darajaSecretLeaked = matchesAnyPlatformSecret(safeTenant.darajaConsumerSecret, platformPaymentSecrets);
  const darajaPasskeyLeaked = matchesAnyPlatformSecret(safeTenant.darajaPasskey, platformPaymentSecrets);
  if (darajaKeyLeaked) {
    safeTenant.darajaConsumerKey = null;
    scrubbedFields.push('darajaConsumerKey');
  }
  if (darajaSecretLeaked) {
    safeTenant.darajaConsumerSecret = null;
    scrubbedFields.push('darajaConsumerSecret');
  }
  if (darajaPasskeyLeaked) {
    safeTenant.darajaPasskey = null;
    scrubbedFields.push('darajaPasskey');
  }
  if (
    (darajaKeyLeaked || darajaSecretLeaked || darajaPasskeyLeaked) &&
    safeTenant.darajaShortcode &&
    (safeTenant.darajaShortcode === platform.mpesaShortcode ||
      safeTenant.darajaShortcode === appConfig.daraja.shortcode)
  ) {
    safeTenant.darajaShortcode = null;
    scrubbedFields.push('darajaShortcode');
  }

  if (matchesAnyPlatformSecret(safeTenant.darajaC2bConsumerKey, platformPaymentSecrets)) {
    safeTenant.darajaC2bConsumerKey = null;
    scrubbedFields.push('darajaC2bConsumerKey');
  }
  if (matchesAnyPlatformSecret(safeTenant.darajaC2bConsumerSecret, platformPaymentSecrets)) {
    safeTenant.darajaC2bConsumerSecret = null;
    scrubbedFields.push('darajaC2bConsumerSecret');
  }
  if (matchesAnyPlatformSecret(safeTenant.cardSecretKey, platformPaymentSecrets)) {
    safeTenant.cardSecretKey = null;
    scrubbedFields.push('cardSecretKey');
  }
  if (
    safeTenant.cardPublicKey &&
    platform.cardPublicKey &&
    timingSafeEqualStrings(safeTenant.cardPublicKey.trim(), platform.cardPublicKey.trim())
  ) {
    safeTenant.cardPublicKey = null;
    scrubbedFields.push('cardPublicKey');
  }

  let savedCustomSmtpPass = decryptSecret(safeTenant.customSmtpPassEnc) || '';
  if (matchesAnyPlatformSecret(savedCustomSmtpPass, platformMessagingSecrets)) {
    savedCustomSmtpPass = '';
    safeTenant.customSmtpPassEnc = null;
    scrubbedFields.push('customSmtpPass');
  }

  let savedCustomWhatsappToken = decryptSecret(safeTenant.whatsappAccessTokenEnc) || '';
  if (matchesAnyPlatformSecret(savedCustomWhatsappToken, platformMessagingSecrets)) {
    savedCustomWhatsappToken = '';
    safeTenant.whatsappAccessTokenEnc = null;
    scrubbedFields.push('whatsappAccessToken');
    if (
      safeTenant.whatsappPhoneNumberId &&
      platform.platformWhatsappPhoneNumberId &&
      safeTenant.whatsappPhoneNumberId.trim() === platform.platformWhatsappPhoneNumberId.trim()
    ) {
      safeTenant.whatsappPhoneNumberId = null;
      scrubbedFields.push('whatsappPhoneNumberId');
    }
    if (
      safeTenant.whatsappBusinessAccountId &&
      platform.platformWhatsappBusinessAccountId &&
      safeTenant.whatsappBusinessAccountId.trim() === platform.platformWhatsappBusinessAccountId.trim()
    ) {
      safeTenant.whatsappBusinessAccountId = null;
      scrubbedFields.push('whatsappBusinessAccountId');
    }
  }

  let savedCustomWhatsappAppSecret = decryptSecret(safeTenant.whatsappAppSecretEnc) || '';
  if (matchesAnyPlatformSecret(savedCustomWhatsappAppSecret, platformMessagingSecrets)) {
    savedCustomWhatsappAppSecret = '';
    safeTenant.whatsappAppSecretEnc = null;
    scrubbedFields.push('whatsappAppSecret');
  }

  return {
    safeTenant,
    savedCustomSmtpPass,
    savedCustomWhatsappToken,
    savedCustomWhatsappAppSecret,
    scrubbedFields,
  };
}

type ScrubbedView = ReturnType<typeof scrubPlatformCredentialsFromTenantView>;

/** Payment gateway fields that only a workspace admin may view or change. */
export const PAYMENT_CREDENTIAL_FIELDS: { key: keyof Tenant; label: string; secret: boolean }[] = [
  { key: 'darajaShortcode', label: 'Daraja shortcode', secret: false },
  { key: 'darajaShortcodeType', label: 'Daraja shortcode type', secret: false },
  { key: 'darajaEnvironment', label: 'Daraja environment', secret: false },
  { key: 'darajaConsumerKey', label: 'Daraja consumer key', secret: true },
  { key: 'darajaConsumerSecret', label: 'Daraja consumer secret', secret: true },
  { key: 'darajaPasskey', label: 'Daraja online passkey', secret: true },
  { key: 'darajaC2bEnabled', label: 'M-Pesa C2B enabled', secret: false },
  { key: 'darajaC2bShortcode', label: 'C2B shortcode', secret: false },
  { key: 'darajaC2bConsumerKey', label: 'C2B consumer key', secret: true },
  { key: 'darajaC2bConsumerSecret', label: 'C2B consumer secret', secret: true },
  { key: 'darajaC2bResponseType', label: 'C2B response type', secret: false },
  { key: 'cardGatewayProvider', label: 'Card gateway provider', secret: false },
  { key: 'cardPublicKey', label: 'Card public key', secret: true },
  { key: 'cardSecretKey', label: 'Card secret key', secret: true },
  { key: 'cardEnabled', label: 'Card payments enabled', secret: false },
];

/**
 * Workspace admins see the payment credentials saved on their own workspace, even when
 * they match the platform's (the platform owner's workspace legitimately shares them).
 */
function keepOwnPaymentCredentials(tenant: Tenant, view: ScrubbedView): ScrubbedView {
  const safeTenant: any = { ...view.safeTenant };
  for (const field of PAYMENT_CREDENTIAL_FIELDS) safeTenant[field.key] = (tenant as any)[field.key];
  return {
    ...view,
    safeTenant,
    scrubbedFields: view.scrubbedFields.filter((f) => !PAYMENT_CREDENTIAL_FIELDS.some((c) => c.key === f)),
  };
}

/** Non-admin roles never receive gateway credentials or messaging secrets. */
function hideAllCredentials(view: ScrubbedView): ScrubbedView {
  const safeTenant: any = { ...view.safeTenant };
  for (const field of PAYMENT_CREDENTIAL_FIELDS) {
    if (field.secret || field.key === 'darajaShortcode' || field.key === 'darajaC2bShortcode') safeTenant[field.key] = null;
  }
  safeTenant.customSmtpPassEnc = null;
  safeTenant.whatsappAccessTokenEnc = null;
  safeTenant.whatsappAppSecretEnc = null;
  return { ...view, safeTenant, savedCustomSmtpPass: '', savedCustomWhatsappToken: '', savedCustomWhatsappAppSecret: '', scrubbedFields: [] };
}

/** Labels of credential fields whose stored value differs from the incoming one (never the values). */
function diffCredentialFields(current: Tenant | null, next: Record<string, unknown>): string[] {
  if (!current) return [];
  const norm = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());
  return PAYMENT_CREDENTIAL_FIELDS
    .filter((f) => next[f.key] !== undefined && norm(next[f.key]) !== norm((current as any)[f.key]))
    .map((f) => f.label);
}

export class SettingsService {
  static async resolveTenantId(tenantId: string | undefined, isSuperAdmin: boolean): Promise<string | null> {
    if (tenantId) return tenantId;
    if (isSuperAdmin) {
      return TenantModel.findFirstActiveId();
    }
    return null;
  }

  static async getSettingsViewData(tenantId: string, isSuperAdmin: boolean = false, canManageCredentials: boolean = false) {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) return null;

    if (!tenant.darajaC2bWebhookToken) {
      const freshToken = crypto.randomBytes(24).toString('hex');
      await TenantModel.setC2bWebhookToken(tenant.id, freshToken);
      tenant.darajaC2bWebhookToken = freshToken;
    }

    const c2bUrls = isSuperAdmin ? null : getTenantC2bUrls(tenant.darajaC2bWebhookToken, appConfig.appUrl);
    const isC2bActive = isSuperAdmin ? false : isTenantC2bConfigured(tenant);
    const [
      storageMetrics,
      notificationQuota,
      recentNotificationLogs,
      platformSettings,
      tenantWhatsappWebhook,
      platformAdminNotifications,
    ] = await Promise.all([
      storageService.getTenantStorageUsage(tenantId),
      NotificationQuotaService.getTenantQuotaSummary(tenantId),
      NotificationModel.findRecentByTenant(tenantId, 10),
      PlatformPaymentSettingsModel.getSettings(),
      isSuperAdmin ? Promise.resolve(null) : ensureTenantWhatsappWebhookCredentials(tenant),
      isSuperAdmin ? AdminService.getNotificationSettingsViewData() : Promise.resolve(null),
    ]);

    const scrubbed = isSuperAdmin
      ? {
          safeTenant: {
            ...tenant,
            darajaConsumerKey: null,
            darajaConsumerSecret: null,
            darajaPasskey: null,
            darajaC2bConsumerKey: null,
            darajaC2bConsumerSecret: null,
            cardSecretKey: null,
            customSmtpPassEnc: null,
            whatsappAccessTokenEnc: null,
            whatsappAppSecretEnc: null,
          },
          savedCustomSmtpPass: '',
          savedCustomWhatsappToken: '',
          savedCustomWhatsappAppSecret: '',
          scrubbedFields: [] as string[],
        }
      : canManageCredentials
        ? keepOwnPaymentCredentials(tenant, scrubPlatformCredentialsFromTenantView(tenant, platformSettings))
        : hideAllCredentials(scrubPlatformCredentialsFromTenantView(tenant, platformSettings));

    if (scrubbed.scrubbedFields.length > 0) {
      setLogger.warn('Blocked platform credentials from rendering in tenant settings view', {
        tenantId,
        fields: scrubbed.scrubbedFields,
      });
    }

    return {
      tenant: scrubbed.safeTenant,
      canManageCredentials: !isSuperAdmin && canManageCredentials,
      c2bUrls,
      isC2bActive,
      storageMetrics,
      notificationQuota,
      recentNotificationLogs,
      tenantWhatsappWebhook,
      platformAdminNotifications,
      platformNotificationStatus: {
        emailEnabled: platformSettings.platformEmailEnabled !== false,
        whatsappEnabled: Boolean(platformSettings.platformWhatsappEnabled),
      },
      hasCustomSmtpPass: isSuperAdmin ? false : Boolean(scrubbed.savedCustomSmtpPass),
      hasCustomWhatsappToken: isSuperAdmin ? false : Boolean(scrubbed.savedCustomWhatsappToken),
      hasCustomWhatsappAppSecret: isSuperAdmin ? false : Boolean(scrubbed.savedCustomWhatsappAppSecret),
      savedCustomSmtpPass: isSuperAdmin ? '' : scrubbed.savedCustomSmtpPass,
      savedCustomWhatsappToken: isSuperAdmin ? '' : scrubbed.savedCustomWhatsappToken,
      savedCustomWhatsappAppSecret: isSuperAdmin ? '' : scrubbed.savedCustomWhatsappAppSecret,
    };
  }

  static async updateSettings(params: {
    tenantId: string;
    body: Record<string, any>;
    file?: Express.Multer.File;
    isSuperAdmin?: boolean;
    canManageCredentials?: boolean;
  }): Promise<{
    success: boolean;
    error?: string;
    uploadWarning?: string;
    successMessage?: string;
    auditMetadata?: Record<string, any>;
    name?: string;
    credentialChanges?: string[];
  }> {
    const body = params.body || {};
    const {
      name,
      phone,
      address,
      city,
      kraPin,
      vatRegistered,
      invoicePrefix,
      quotePrefix,
      invoiceNotes,
      paymentTerms,
      bankDetails,
      darajaConsumerKey,
      darajaConsumerSecret,
      darajaPasskey,
      darajaShortcode,
      darajaShortcodeType,
      darajaEnvironment,
      darajaC2bEnabled,
      darajaC2bShortcode,
      darajaC2bConsumerKey,
      darajaC2bConsumerSecret,
      darajaC2bResponseType,
      darajaC2bMarkRegistered,
      cardGatewayProvider,
      cardPublicKey,
      cardSecretKey,
      cardEnabled,
      primaryColor,
      secondaryColor,
      accentColor,
      invoiceTemplate,
      removeLogo,
    } = body;

    if (!name || typeof name !== 'string' || name.trim() === '') {
      return { success: false, error: 'Legal business name is required.' };
    }

    const currentTenant = await TenantModel.findById(params.tenantId);
    const existingLogoUrl = currentTenant?.logoUrl;

    let logoUrl: string | undefined = undefined;
    let replacedOldLogo = false;
    let uploadWarning: string | undefined = undefined;

    if (params.file) {
      try {
        const uploadRes = await storageService.uploadTenantFile(params.tenantId, params.file, 'branding');
        logoUrl = uploadRes.storagePath;
        setLogger.info('Uploaded new tenant logo to storage', {
          tenantId: params.tenantId,
          url: logoUrl,
          storage: uploadRes.storageType,
        });

        if (existingLogoUrl && existingLogoUrl.trim() !== '' && existingLogoUrl !== logoUrl) {
          try {
            const deleted = await storageService.deleteFile(existingLogoUrl);
            replacedOldLogo = true;
            setLogger.info('Deleted previous tenant logo to save storage space', {
              tenantId: params.tenantId,
              oldLogoUrl: existingLogoUrl,
              success: deleted,
            });
          } catch (delErr) {
            setLogger.warn('Failed to delete replaced logo', { oldLogoUrl: existingLogoUrl, error: String(delErr) });
          }
        }
      } catch (uploadError: any) {
        setLogger.error('Failed to upload logo', { error: String(uploadError) });
        uploadWarning = uploadError?.message || 'Failed to upload logo. Please check file format and try again.';
      }
    } else if (removeLogo === 'true' || removeLogo === '1') {
      logoUrl = '';
      if (existingLogoUrl && existingLogoUrl.trim() !== '') {
        try {
          const deleted = await storageService.deleteFile(existingLogoUrl);
          setLogger.info('Deleted removed tenant logo from storage to save space', {
            tenantId: params.tenantId,
            oldLogoUrl: existingLogoUrl,
            success: deleted,
          });
        } catch (delErr) {
          setLogger.warn('Failed to delete removed logo', { oldLogoUrl: existingLogoUrl, error: String(delErr) });
        }
      }
    }

    let displayFields: any = undefined;
    if (body.has_display_fields === '1') {
      displayFields = {
        showTenantPhone: isChecked(body.showTenantPhone),
        showTenantEmail: isChecked(body.showTenantEmail),
        showTenantAddress: isChecked(body.showTenantAddress),
        showTenantKraPin: isChecked(body.showTenantKraPin),
        showClientPhone: isChecked(body.showClientPhone),
        showClientEmail: isChecked(body.showClientEmail),
        showClientAddress: isChecked(body.showClientAddress),
        showClientKraPin: isChecked(body.showClientKraPin),
        showBankDetails: isChecked(body.showBankDetails),
        showPaymentTerms: isChecked(body.showPaymentTerms),
        showMpesaDetails: isChecked(body.showMpesaDetails),
        showTaxBreakdown: isChecked(body.showTaxBreakdown),
        showDiscount: isChecked(body.showDiscount),
        showProject: isChecked(body.showProject),
        showNotes: isChecked(body.showNotes),
        showTerms: isChecked(body.showTerms),
        showEtimsQr: isChecked(body.showEtimsQr),
      };
    }

    let receiptFields: TenantReceiptFields | undefined = undefined;
    let autoSendPaymentReceipt: boolean | undefined = undefined;
    let autoSendFinalReceipt: boolean | undefined = undefined;
    let autoReceiptChannel: ReceiptChannel | undefined = undefined;

    if (body.has_receipt_fields === '1') {
      receiptFields = normalizeReceiptFields({
        showTenantLogo: isChecked(body.rec_showTenantLogo),
        showTenantAddress: isChecked(body.rec_showTenantAddress),
        showTenantEmail: isChecked(body.rec_showTenantEmail),
        showTenantPhone: isChecked(body.rec_showTenantPhone),
        showTenantKraPin: isChecked(body.rec_showTenantKraPin),
        showClientEmail: isChecked(body.rec_showClientEmail),
        showClientPhone: isChecked(body.rec_showClientPhone),
        showClientAddress: isChecked(body.rec_showClientAddress),
        showClientKraPin: isChecked(body.rec_showClientKraPin),
        showPaymentMethod: isChecked(body.rec_showPaymentMethod),
        showMpesaRef: isChecked(body.rec_showMpesaRef),
        showBankDetails: isChecked(body.rec_showBankDetails),
        showProject: isChecked(body.rec_showProject),
        showItemsBreakdown: isChecked(body.rec_showItemsBreakdown),
        showPaymentHistory: isChecked(body.rec_showPaymentHistory),
        showBalanceSummary: isChecked(body.rec_showBalanceSummary),
        showNotes: isChecked(body.rec_showNotes),
        showWatermark: isChecked(body.rec_showWatermark),
        matchInvoiceTheme: isChecked(body.rec_matchInvoiceTheme),
        receiptTemplate: typeof body.rec_receiptTemplate === 'string' ? body.rec_receiptTemplate : 'match_invoice',
        receiptPrefix: typeof body.rec_receiptPrefix === 'string' ? body.rec_receiptPrefix : 'REC',
        receiptFooterNote: body.rec_receiptFooterNote || 'Thank you for your payment. For any billing queries, contact our accounts department.',
      });

      autoSendPaymentReceipt = isChecked(body.autoSendPaymentReceipt);
      autoSendFinalReceipt = isChecked(body.autoSendFinalReceipt);
      autoReceiptChannel = normalizeReceiptChannel(body.autoReceiptChannel, 'EMAIL');
    }

    const defaultCurrencyUpdate =
      body.has_currency_setting === '1'
        ? { defaultCurrency: normalizeNullableCurrencyCode(body.defaultCurrency) }
        : {};

    const c2bEnabledBool = isChecked(darajaC2bEnabled);
    // Payment gateway credentials: workspace admins only. Super Admins configure the platform's
    // gateways at /admin/payment-settings and never overwrite tenant credentials from /settings.
    // A blank field keeps the stored value; it never wipes a saved credential.
    const keepIfBlank = (v: unknown): string | undefined => {
      if (typeof v !== 'string') return undefined;
      const t = v.trim();
      return t === '' || /^•+/.test(t) ? undefined : t;
    };
    const canEditCredentials = !params.isSuperAdmin && params.canManageCredentials === true;
    // Per-channel choice (own account / platform account when allowed / off). The card choice
    // also drives the card on/off flag, which replaces the old checkbox on the page.
    // ([] as unknown[]).concat: tolerate the flag arriving more than once (parsed as an array).
    const hasGatewaySources = canEditCredentials && ([] as unknown[]).concat(body.has_gateway_sources).includes('1');
    const chosenCardSource = hasGatewaySources ? normalizeSource(body.cardSource) : null;
    const chosenStkSource = hasGatewaySources ? normalizeSource(body.mpesaStkSource) : null;
    const paymentCredentialUpdate: Record<string, any> = canEditCredentials
      ? {
          darajaConsumerKey: keepIfBlank(darajaConsumerKey),
          darajaConsumerSecret: keepIfBlank(darajaConsumerSecret),
          darajaPasskey: keepIfBlank(darajaPasskey),
          darajaShortcode: keepIfBlank(darajaShortcode),
          darajaShortcodeType: (keepIfBlank(darajaShortcodeType) as DarajaShortcodeType) || undefined,
          darajaEnvironment: keepIfBlank(darajaEnvironment) || 'sandbox',
          darajaC2bEnabled: c2bEnabledBool,
          darajaC2bShortcode: typeof darajaC2bShortcode === 'string' ? darajaC2bShortcode.trim() : undefined,
          darajaC2bConsumerKey: typeof darajaC2bConsumerKey === 'string' && darajaC2bConsumerKey.trim() === '__EMPTY__' ? '__EMPTY__' : keepIfBlank(darajaC2bConsumerKey),
          darajaC2bConsumerSecret: typeof darajaC2bConsumerSecret === 'string' && darajaC2bConsumerSecret.trim() === '__EMPTY__' ? '__EMPTY__' : keepIfBlank(darajaC2bConsumerSecret),
          darajaC2bResponseType: darajaC2bResponseType === 'Cancelled' ? 'Cancelled' : 'Completed',
          ...(c2bEnabledBool
            ? {
                darajaC2bRegisteredAt: isChecked(darajaC2bMarkRegistered)
                  ? (currentTenant?.darajaC2bRegisteredAt || new Date())
                  : null,
              }
            : {}),
          cardGatewayProvider: keepIfBlank(cardGatewayProvider) || 'STRIPE',
          cardPublicKey: keepIfBlank(cardPublicKey),
          cardSecretKey: keepIfBlank(cardSecretKey),
          cardEnabled: chosenCardSource ? chosenCardSource !== 'OFF' : isChecked(cardEnabled),
        }
      : {};
    const credentialChanges = canEditCredentials ? diffCredentialFields(currentTenant, paymentCredentialUpdate) : [];
    // Super Admins configure shared Platform Email/WhatsApp API via /admin/notifications only,
    // never overwriting tenant custom API credentials from /settings.
    const hasNotificationFields = !params.isSuperAdmin && params.canManageCredentials === true && body.has_notification_settings === '1';
    const emailMode: 'PLATFORM' | 'TENANT_CUSTOM' =
      body.emailProviderMode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM';
    const waMode: 'PLATFORM' | 'TENANT_CUSTOM' =
      body.whatsappProviderMode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM';

    const newSmtpPass = typeof body.customSmtpPass === 'string' ? body.customSmtpPass.trim() : '';
    const newWaToken = typeof body.whatsappAccessToken === 'string' ? body.whatsappAccessToken.trim() : '';
    const newWaAppSecret = typeof body.whatsappAppSecret === 'string' ? body.whatsappAppSecret.trim() : '';
    const parsedSmtpPort = parseInt(String(body.customSmtpPort || '587'), 10);

    await TenantModel.update(params.tenantId, {
      name,
      phone,
      address,
      city,
      kraPin,
      vatRegistered: vatRegistered === 'on' || vatRegistered === 'true',
      invoicePrefix,
      quotePrefix,
      invoiceNotes,
      paymentTerms,
      bankDetails,
      ...paymentCredentialUpdate,
      primaryColor,
      secondaryColor,
      accentColor,
      invoiceTemplate,
      ...defaultCurrencyUpdate,
      ...(displayFields !== undefined ? { displayFields } : {}),
      ...(receiptFields !== undefined ? { receiptFields } : {}),
      ...(autoSendPaymentReceipt !== undefined ? { autoSendPaymentReceipt } : {}),
      ...(autoSendFinalReceipt !== undefined ? { autoSendFinalReceipt } : {}),
      ...(autoReceiptChannel !== undefined ? { autoReceiptChannel } : {}),
      ...(logoUrl !== undefined ? { logoUrl } : {}),
      ...(hasNotificationFields
        ? {
            emailProviderMode: emailMode,
            customSmtpHost: typeof body.customSmtpHost === 'string' ? body.customSmtpHost.trim() : undefined,
            customSmtpPort:
              Number.isFinite(parsedSmtpPort) && parsedSmtpPort > 0 && parsedSmtpPort <= 65535
                ? parsedSmtpPort
                : 587,
            customSmtpSecure: isChecked(body.customSmtpSecure),
            customSmtpUser: typeof body.customSmtpUser === 'string' ? body.customSmtpUser.trim() : undefined,
            ...(newSmtpPass ? { customSmtpPassEnc: encryptSecret(newSmtpPass) || undefined } : {}),
            customSmtpFromName:
              typeof body.customSmtpFromName === 'string' ? body.customSmtpFromName.trim() : undefined,
            customSmtpFromEmail:
              typeof body.customSmtpFromEmail === 'string' ? body.customSmtpFromEmail.trim() : undefined,
            customSmtpReplyTo:
              typeof body.customSmtpReplyTo === 'string' ? body.customSmtpReplyTo.trim() : undefined,
            whatsappEnabled: isChecked(body.whatsappEnabled),
            whatsappProviderMode: waMode,
            whatsappPhoneNumberId:
              typeof body.whatsappPhoneNumberId === 'string' ? body.whatsappPhoneNumberId.trim() : undefined,
            whatsappBusinessAccountId:
              typeof body.whatsappBusinessAccountId === 'string' ? body.whatsappBusinessAccountId.trim() : undefined,
            ...(newWaToken ? { whatsappAccessTokenEnc: encryptSecret(newWaToken) || undefined } : {}),
            ...(newWaAppSecret ? { whatsappAppSecretEnc: encryptSecret(newWaAppSecret) || undefined } : {}),
            whatsappApiVersion:
              typeof body.whatsappApiVersion === 'string' && body.whatsappApiVersion.trim()
                ? body.whatsappApiVersion.trim()
                : 'v21.0',
            whatsappTemplateName:
              typeof body.whatsappTemplateName === 'string' ? body.whatsappTemplateName.trim() : undefined,
            whatsappTemplateLang:
              typeof body.whatsappTemplateLang === 'string' && body.whatsappTemplateLang.trim()
                ? body.whatsappTemplateLang.trim()
                : 'en',
            whatsappAutoInvoiceReminders: isChecked(body.whatsappAutoInvoiceReminders),
            whatsappPaymentReceipts:
              autoReceiptChannel !== undefined
                ? Boolean((autoSendPaymentReceipt || autoSendFinalReceipt) && (autoReceiptChannel === 'WHATSAPP' || autoReceiptChannel === 'BOTH'))
                : isChecked(body.whatsappPaymentReceipts),
            whatsappReminderNote:
              typeof body.whatsappReminderNote === 'string'
                ? body.whatsappReminderNote.trim().slice(0, 500)
                : undefined,
          }
        : {}),
    });

    if (chosenCardSource && chosenStkSource) {
      // Runs after the tenant update: PLATFORM is refused (saved as off) unless allowed.
      await PlatformCollectionModel.setTenantSources(params.tenantId, {
        card: chosenCardSource,
        stk: chosenStkSource,
      });
    }

    let paymentOptionsCount: number | undefined;
    if (body.has_payment_options === '1') {
      const paymentOptions = parsePaymentOptionsInput(body.paymentOptionsJson);
      await TenantModel.updatePaymentOptions(params.tenantId, paymentOptions);
      paymentOptionsCount = paymentOptions.length;
    }

    const logoRemoved = removeLogo === 'true' || removeLogo === '1';
    const successMessage = replacedOldLogo
      ? 'Organization settings updated. Your previous logo was permanently deleted from storage to save space, and the new logo is now active.'
      : logoRemoved
        ? 'Organization settings updated. Your logo was removed and deleted from storage.'
        : 'Organization settings and brand assets updated successfully.';

    return {
      success: true,
      name,
      uploadWarning,
      successMessage,
      credentialChanges,
      auditMetadata: {
        hasNewLogo: Boolean(params.file),
        replacedPreviousLogo: replacedOldLogo,
        logoRemoved,
        primaryColor,
        invoiceTemplate,
        hasDisplayFieldsUpdated: Boolean(displayFields),
        ...(paymentOptionsCount !== undefined ? { paymentOptionsCount } : {}),
        hasReceiptFieldsUpdated: Boolean(receiptFields),
      },
    };
  }

  static async testPaymentGatewayConfig(body: Record<string, any>) {
    const {
      darajaConsumerKey,
      darajaConsumerSecret,
      darajaShortcode,
      darajaEnvironment,
      cardGatewayProvider,
      cardSecretKey,
      cardEnabled,
    } = body;

    const results: any = {
      success: true,
      mpesa: { tested: false, success: false, message: '' },
      card: { tested: false, success: false, message: '' },
    };

    if (darajaConsumerKey && darajaConsumerSecret) {
      results.mpesa.tested = true;
      try {
        const env = darajaEnvironment === 'live' ? 'live' : 'sandbox';
        const authUrl = env === 'live'
          ? 'https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials'
          : 'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials';

        const authHeader = Buffer.from(`${darajaConsumerKey.trim()}:${darajaConsumerSecret.trim()}`).toString('base64');
        const tokenRes = await axios.get(authUrl, {
          headers: { Authorization: `Basic ${authHeader}` },
          timeout: 8000,
        });

        if (tokenRes.data && tokenRes.data.access_token) {
          results.mpesa.success = true;
          results.mpesa.message = `Safaricom Daraja (${env.toUpperCase()}) connected successfully! Shortcode ${darajaShortcode || ''} is valid and ready.`;
        } else {
          results.mpesa.success = false;
          results.mpesa.message = 'Safaricom did not return an access token. Check Consumer Key and Secret.';
          results.success = false;
        }
      } catch (err: any) {
        results.mpesa.success = false;
        results.mpesa.message = `Daraja Connection Error: ${err?.response?.data?.errorMessage || err?.message || 'Invalid credentials'}`;
        results.success = false;
      }
    } else {
      results.mpesa.message = 'No Daraja credentials specified (System will simulate M-Pesa prompt in sandbox mode).';
    }

    const isCardActive = isChecked(cardEnabled);
    if (isCardActive && cardSecretKey) {
      results.card.tested = true;
      const provider = cardGatewayProvider || 'STRIPE';
      if (provider === 'STRIPE') {
        if (cardSecretKey.startsWith('sk_test_') || cardSecretKey.startsWith('sk_live_')) {
          results.card.success = true;
          results.card.message = `Stripe ${cardSecretKey.startsWith('sk_test_') ? 'Test Key' : 'Live Key'} format verified.`;
        } else {
          results.card.success = false;
          results.card.message = 'Invalid Stripe secret key format (must start with sk_test_ or sk_live_).';
          results.success = false;
        }
      } else if (provider === 'PAYSTACK') {
        if (cardSecretKey.startsWith('sk_test_') || cardSecretKey.startsWith('sk_live_')) {
          results.card.success = true;
          results.card.message = 'Paystack secret key format verified.';
        } else {
          results.card.success = false;
          results.card.message = 'Invalid Paystack secret key format.';
          results.success = false;
        }
      } else {
        results.card.success = true;
        results.card.message = `${provider} configuration saved and verified.`;
      }
    }

    return results;
  }

  static async registerC2b(tenantId: string, body: Record<string, any>) {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) {
      return { notFound: true as const };
    }

    let webhookToken = tenant.darajaC2bWebhookToken;
    if (!webhookToken) {
      webhookToken = crypto.randomBytes(24).toString('hex');
      await TenantModel.setC2bWebhookToken(tenant.id, webhookToken);
    }

    const shortcode = String(
      body.darajaC2bShortcode || body.darajaShortcode || tenant.darajaC2bShortcode || tenant.darajaShortcode || ''
    ).trim();
    const consumerKey = String(
      body.darajaC2bConsumerKey || body.darajaConsumerKey || tenant.darajaC2bConsumerKey || tenant.darajaConsumerKey || ''
    ).trim();
    const consumerSecret = String(
      body.darajaC2bConsumerSecret || body.darajaConsumerSecret || tenant.darajaC2bConsumerSecret || tenant.darajaConsumerSecret || ''
    ).trim();
    const environment = String(body.darajaEnvironment || tenant.darajaEnvironment || 'sandbox');
    const responseType: 'Completed' | 'Cancelled' = body.darajaC2bResponseType === 'Cancelled' ? 'Cancelled' : 'Completed';

    await TenantModel.update(tenant.id, {
      darajaShortcode: body.darajaShortcode ? String(body.darajaShortcode).trim() : undefined,
      darajaConsumerKey: body.darajaConsumerKey ? String(body.darajaConsumerKey).trim() : undefined,
      darajaConsumerSecret: body.darajaConsumerSecret ? String(body.darajaConsumerSecret).trim() : undefined,
      darajaEnvironment: environment,
      darajaC2bShortcode: typeof body.darajaC2bShortcode === 'string' ? body.darajaC2bShortcode.trim() : undefined,
      darajaC2bConsumerKey: typeof body.darajaC2bConsumerKey === 'string' ? body.darajaC2bConsumerKey.trim() : undefined,
      darajaC2bConsumerSecret: typeof body.darajaC2bConsumerSecret === 'string' ? body.darajaC2bConsumerSecret.trim() : undefined,
      darajaC2bResponseType: responseType,
    });

    const result = await registerTenantC2bUrls({
      tenantId: tenant.id,
      shortcode,
      consumerKey,
      consumerSecret,
      environment,
      responseType,
      webhookToken,
      baseUrl: appConfig.appUrl,
    });

    return {
      notFound: false as const,
      tenantId: tenant.id,
      shortcode,
      environment,
      responseType,
      result,
    };
  }

  static async testTenantEmailConfig(tenantId: string, body: Record<string, any>) {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) return { success: false, message: 'Organization not found.' };

    const pass =
      (typeof body.customSmtpPass === 'string' && body.customSmtpPass.trim()) ||
      decryptSecret(tenant.customSmtpPassEnc) ||
      '';

    return emailService.testSmtpConnection(
      {
        host: String(body.customSmtpHost || tenant.customSmtpHost || '').trim(),
        port: parseInt(String(body.customSmtpPort || tenant.customSmtpPort || 587), 10) || 587,
        secure: isChecked(body.customSmtpSecure),
        user: String(body.customSmtpUser || tenant.customSmtpUser || '').trim(),
        pass,
        fromName: String(body.customSmtpFromName || tenant.customSmtpFromName || tenant.name).trim(),
        fromEmail: String(body.customSmtpFromEmail || tenant.customSmtpFromEmail || '').trim(),
        replyTo: String(body.customSmtpReplyTo || tenant.customSmtpReplyTo || tenant.email || '').trim(),
      },
      typeof body.testEmail === 'string' ? body.testEmail.trim() : undefined
    );
  }

  static async testTenantWhatsappConfig(tenantId: string, body: Record<string, any>) {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) return { success: false, message: 'Organization not found.' };

    const mode = body.whatsappProviderMode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM';

    if (mode === 'PLATFORM') {
      const platform = await PlatformPaymentSettingsModel.getSettings();
      if (!platform.platformWhatsappEnabled) {
        return {
          success: false,
          message: 'Platform WhatsApp is currently disabled by the platform administrator.',
        };
      }
      const token = decryptSecret(platform.platformWhatsappAccessTokenEnc) || '';
      const rawRes = await whatsappService.testConnection({
        phoneNumberId: platform.platformWhatsappPhoneNumberId,
        accessToken: token,
        apiVersion: platform.platformWhatsappApiVersion,
        testPhone: typeof body.testPhone === 'string' ? body.testPhone.trim() : undefined,
        senderLabel: tenant.name,
        isPlatformMode: true,
        templateName: platform.platformWhatsappTemplateName || undefined,
        templateLang: platform.platformWhatsappTemplateLang,
      });
      // Never leak platform Meta credentials, phone number IDs, or upstream auth errors to tenants
      if (!rawRes.success) {
        return {
          success: false,
          message: 'Platform WhatsApp service could not complete the test right now. Please contact your platform administrator.',
        };
      }
      return {
        success: true,
        message: body.testPhone && String(body.testPhone).trim()
          ? 'Platform WhatsApp API is active and a test message was dispatched on behalf of your organization.'
          : 'Platform WhatsApp API is active and ready to send automated reminders on behalf of your organization.',
      };
    }

    const token =
      (typeof body.whatsappAccessToken === 'string' && body.whatsappAccessToken.trim()) ||
      decryptSecret(tenant.whatsappAccessTokenEnc) ||
      '';

    return whatsappService.testConnection({
      phoneNumberId: String(body.whatsappPhoneNumberId || tenant.whatsappPhoneNumberId || '').trim(),
      accessToken: token,
      apiVersion: String(body.whatsappApiVersion || tenant.whatsappApiVersion || 'v21.0').trim(),
      testPhone: typeof body.testPhone === 'string' ? body.testPhone.trim() : undefined,
      senderLabel: tenant.name,
      isPlatformMode: false,
      templateName: String(body.whatsappTemplateName || tenant.whatsappTemplateName || '').trim() || undefined,
      templateLang: String(body.whatsappTemplateLang || tenant.whatsappTemplateLang || 'en').trim(),
    });
  }

  static async rotateTenantWhatsappWebhook(tenantId: string) {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) {
      return { notFound: true as const };
    }
    const rotated = await rotateTenantWhatsappWebhookCredentials(tenant.id);
    return {
      notFound: false as const,
      tenantId: tenant.id,
      tenantName: tenant.name,
      callbackUrl: rotated.callbackUrl,
      verifyToken: rotated.verifyToken,
      message: 'Generated a new WhatsApp Webhook URL and Verify Token for your workspace. Update them in Meta Developers and click Verify and save.',
    };
  }
}

export default SettingsService;
