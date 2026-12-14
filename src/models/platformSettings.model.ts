// ══════════════════════════════════════════════════════════════════════
// Platform Payment Settings Model
// Platform-wide payment methods configured by SUPER_ADMIN for subscriptions
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { query } from '../config/database';
import appConfig from '../config/app';
import { encryptSecret, decryptSecret, generateSecureToken } from '../utils/crypto';

export function isPlaceholderCredential(value: string | null | undefined): boolean {
  const trimmed = (value || '').trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  return lower.includes('your_') || lower.includes('placeholder') || lower.includes('change_me');
}

export function normalizePaypalEnvironment(value: string | null | undefined): 'sandbox' | 'production' {
  return (value || '').trim().toLowerCase() === 'production' ? 'production' : 'sandbox';
}

function normalizeShortcodeType(value: string | null | undefined): 'PAYBILL' | 'TILL' {
  return (value || '').trim().toUpperCase() === 'TILL' ? 'TILL' : 'PAYBILL';
}

export interface PlatformPaymentSettings {
  id: string;
  mpesaEnabled: boolean;
  mpesaEnvironment: 'sandbox' | 'production';
  mpesaShortcode: string;
  mpesaShortcodeType: 'PAYBILL' | 'TILL';
  mpesaConsumerKey: string;
  mpesaConsumerSecret: string;
  mpesaPasskey: string;
  mpesaCallbackUrl: string;
  mpesaC2bEnabled: boolean;
  mpesaC2bEnvironment: '' | 'sandbox' | 'production';
  mpesaC2bShortcodeType: '' | 'PAYBILL' | 'TILL';
  mpesaC2bShortcode: string;
  mpesaC2bConsumerKey: string;
  mpesaC2bConsumerSecret: string;
  mpesaC2bResponseType: 'Completed' | 'Cancelled';
  mpesaC2bWebhookToken: string;
  mpesaC2bRegisteredAt: Date | null;
  cardEnabled: boolean;
  cardProvider: 'STRIPE' | 'PAYSTACK' | 'FLUTTERWAVE';
  cardPublicKey: string;
  cardSecretKey: string;
  paystackCurrency: string;
  bankEnabled: boolean;
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  bankInstructions: string;
  manualPesaEnabled: boolean;
  paypalEnabled: boolean;
  paypalEnvironment: 'sandbox' | 'production';
  paypalBusinessEmail: string;
  paypalClientId: string;
  paypalClientSecret: string;
  paypalCurrency: string;
  paypalExchangeRate: number;
  payPerDocEnabled: boolean;
  payPerInvoicePrice: number;
  payPerQuotationPrice: number;
  payPerInvoicePriceUsd: number | null;
  payPerQuotationPriceUsd: number | null;
  googleOauthEnabled: boolean;
  googleClientId: string;
  googleClientSecret: string;
  platformEmailEnabled: boolean;
  platformSmtpHost: string;
  platformSmtpPort: number;
  platformSmtpSecure: boolean;
  platformSmtpUser: string;
  platformSmtpPassEnc: string;
  platformSmtpFromName: string;
  platformSmtpFromEmail: string;
  platformWhatsappEnabled: boolean;
  platformWhatsappPhoneNumberId: string;
  platformWhatsappBusinessAccountId: string;
  platformWhatsappAccessTokenEnc: string;
  platformWhatsappApiVersion: string;
  platformWhatsappTemplateName: string;
  platformWhatsappTemplateLang: string;
  platformWhatsappWebhookToken: string;
  platformWhatsappVerifyTokenEnc: string;
  platformWhatsappAppSecretEnc: string;
  platformWhatsappWebhookVerifiedAt: Date | null;
  platformWhatsappWebhookLastEventAt: Date | null;
  payPerDocFreeEmails: number;
  payPerDocFreeWhatsapp: number;
  updatedAt: Date;
}

/**
 * Strict public-safe projection of PlatformPaymentSettings for tenant checkout views.
 * NEVER includes API keys, secrets, passkeys, SMTP passwords, WhatsApp tokens, or webhook tokens.
 */
export interface PublicPlatformPaymentConfig {
  mpesaEnabled: boolean;
  mpesaEnvironment: 'sandbox' | 'production';
  mpesaShortcode: string;
  mpesaShortcodeType: 'PAYBILL' | 'TILL';
  cardEnabled: boolean;
  cardProvider: 'STRIPE' | 'PAYSTACK' | 'FLUTTERWAVE';
  paystackCurrency: string;
  bankEnabled: boolean;
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  bankInstructions: string;
  manualPesaEnabled: boolean;
  paypalEnabled: boolean;
  paypalEnvironment: 'sandbox' | 'production';
  paypalBusinessEmail: string;
  paypalClientId: string; // Public PayPal JS SDK client-id only (never clientSecret)
  paypalCurrency: string;
  paypalExchangeRate: number;
  payPerDocEnabled: boolean;
  payPerInvoicePrice: number;
  payPerQuotationPrice: number;
  payPerInvoicePriceUsd: number | null;
  payPerQuotationPriceUsd: number | null;
}

export function toPublicPlatformPaymentConfig(
  settings: PlatformPaymentSettings
): PublicPlatformPaymentConfig {
  return {
    mpesaEnabled: Boolean(settings.mpesaEnabled),
    mpesaEnvironment: settings.mpesaEnvironment === 'sandbox' ? 'sandbox' : 'production',
    mpesaShortcode: settings.mpesaShortcode || '',
    mpesaShortcodeType: settings.mpesaShortcodeType === 'TILL' ? 'TILL' : 'PAYBILL',
    cardEnabled: Boolean(settings.cardEnabled),
    cardProvider: settings.cardProvider || 'PAYSTACK',
    paystackCurrency: settings.paystackCurrency || 'KES',
    bankEnabled: Boolean(settings.bankEnabled),
    bankName: settings.bankName || '',
    bankAccountName: settings.bankAccountName || '',
    bankAccountNumber: settings.bankAccountNumber || '',
    bankInstructions: settings.bankInstructions || '',
    manualPesaEnabled: Boolean(settings.manualPesaEnabled),
    paypalEnabled: Boolean(settings.paypalEnabled),
    paypalEnvironment: settings.paypalEnvironment === 'production' ? 'production' : 'sandbox',
    paypalBusinessEmail: settings.paypalBusinessEmail || '',
    paypalClientId: settings.paypalClientId || '',
    paypalCurrency: settings.paypalCurrency || 'USD',
    paypalExchangeRate: settings.paypalExchangeRate || 130,
    payPerDocEnabled: Boolean(settings.payPerDocEnabled),
    payPerInvoicePrice: settings.payPerInvoicePrice || 10,
    payPerQuotationPrice: settings.payPerQuotationPrice || 10,
    payPerInvoicePriceUsd: settings.payPerInvoicePriceUsd ?? null,
    payPerQuotationPriceUsd: settings.payPerQuotationPriceUsd ?? null,
  };
}

/** Platform credential columns stored as AES-256-GCM envelopes (legacy plaintext still readable). */
export const ENCRYPTED_PLATFORM_CREDENTIAL_COLUMNS = ['mpesa_consumer_key', 'mpesa_consumer_secret', 'mpesa_passkey', 'mpesa_c2b_consumer_key', 'mpesa_c2b_consumer_secret', 'card_secret_key', 'paypal_client_secret', 'google_client_secret'] as const;

function decryptPlatformCredentialColumns(row: any): any {
  if (!row) return row;
  const out = { ...row };
  for (const col of ENCRYPTED_PLATFORM_CREDENTIAL_COLUMNS) {
    if (out[col] !== undefined) out[col] = decryptSecret(out[col]);
  }
  return out;
}

/** Encrypt a credential for storage; empty stays '' to match the existing column contents. */
function sealCredential(value: string | null | undefined): string {
  return encryptSecret(value) || '';
}

export class PlatformPaymentSettingsModel {
  private static mapRow(rawRow: any): PlatformPaymentSettings {
    const row = decryptPlatformCredentialColumns(rawRow);
    const dbClientId = (row.paypal_client_id || '').trim();
    const dbClientSecret = (row.paypal_client_secret || '').trim();
    const hasDbPaypalCreds = !isPlaceholderCredential(dbClientId) && !isPlaceholderCredential(dbClientSecret);

    const envClientId = (appConfig.paypal.clientId || '').trim();
    const envClientSecret = (appConfig.paypal.clientSecret || '').trim();
    const hasEnvPaypalCreds = !isPlaceholderCredential(envClientId) && !isPlaceholderCredential(envClientSecret);

    // Keep PayPal credentials and environment paired from the same source so
    // production env credentials are never sent to the DB migration default 'sandbox' endpoint.
    const paypalClientId = hasDbPaypalCreds ? dbClientId : (hasEnvPaypalCreds ? envClientId : '');
    const paypalClientSecret = hasDbPaypalCreds ? dbClientSecret : (hasEnvPaypalCreds ? envClientSecret : '');
    const paypalEnvironment = hasDbPaypalCreds
      ? normalizePaypalEnvironment(row.paypal_environment || appConfig.paypal.environment)
      : hasEnvPaypalCreds
      ? normalizePaypalEnvironment(appConfig.paypal.environment)
      : normalizePaypalEnvironment(row.paypal_environment || appConfig.paypal.environment);

    const parsedRate = parseFloat(row.paypal_exchange_rate);
    const paypalExchangeRate = Number.isFinite(parsedRate) && parsedRate > 0
      ? parsedRate
      : (Number.isFinite(appConfig.paypal.exchangeRate) && appConfig.paypal.exchangeRate > 0 ? appConfig.paypal.exchangeRate : 130.00);

    const parsedInvPrice = parseFloat(row.pay_per_invoice_price);
    const payPerInvoicePrice = Number.isFinite(parsedInvPrice) && parsedInvPrice >= 1 ? parsedInvPrice : 10.00;
    const parsedQuoPrice = parseFloat(row.pay_per_quotation_price);
    const payPerQuotationPrice = Number.isFinite(parsedQuoPrice) && parsedQuoPrice >= 1 ? parsedQuoPrice : 10.00;
    const parsedInvPriceUsd = parseFloat(row.pay_per_invoice_price_usd);
    const payPerInvoicePriceUsd = Number.isFinite(parsedInvPriceUsd) && parsedInvPriceUsd > 0 ? parsedInvPriceUsd : null;
    const parsedQuoPriceUsd = parseFloat(row.pay_per_quotation_price_usd);
    const payPerQuotationPriceUsd = Number.isFinite(parsedQuoPriceUsd) && parsedQuoPriceUsd > 0 ? parsedQuoPriceUsd : null;

    const dbGoogleClientId = (row.google_client_id || '').trim();
    const dbGoogleClientSecret = (row.google_client_secret || '').trim();
    const hasDbGoogle = !isPlaceholderCredential(dbGoogleClientId) && !isPlaceholderCredential(dbGoogleClientSecret);
    const envGoogleClientId = (appConfig.google.clientId || '').trim();
    const envGoogleClientSecret = (appConfig.google.clientSecret || '').trim();
    const hasEnvGoogle = !isPlaceholderCredential(envGoogleClientId) && !isPlaceholderCredential(envGoogleClientSecret);
    const googleClientId = hasDbGoogle ? dbGoogleClientId : (hasEnvGoogle ? envGoogleClientId : '');
    const googleClientSecret = hasDbGoogle ? dbGoogleClientSecret : (hasEnvGoogle ? envGoogleClientSecret : '');
    const googleOauthEnabled = row.google_oauth_enabled === true || (row.google_oauth_enabled === null && hasEnvGoogle);

    return {
      id: row.id || 'default',
      mpesaEnabled: row.mpesa_enabled !== false,
      mpesaEnvironment: (row.mpesa_environment || appConfig.daraja.environment || 'production') as 'sandbox' | 'production',
      mpesaShortcode: (row.mpesa_shortcode || appConfig.daraja.shortcode || '4814641').trim(),
      mpesaShortcodeType: normalizeShortcodeType(row.mpesa_shortcode_type || appConfig.daraja.shortcodeType),
      mpesaConsumerKey: (row.mpesa_consumer_key || appConfig.daraja.consumerKey || '').trim(),
      mpesaConsumerSecret: (row.mpesa_consumer_secret || appConfig.daraja.consumerSecret || '').trim(),
      mpesaPasskey: (row.mpesa_passkey || appConfig.daraja.passkey || '').trim(),
      mpesaCallbackUrl: (row.mpesa_callback_url || appConfig.daraja.callbackUrl || '').trim(),
      mpesaC2bEnabled: Boolean(row.mpesa_c2b_enabled),
      mpesaC2bEnvironment:
        row.mpesa_c2b_environment === 'sandbox' || row.mpesa_c2b_environment === 'production'
          ? row.mpesa_c2b_environment
          : '',
      mpesaC2bShortcodeType:
        row.mpesa_c2b_shortcode_type === 'PAYBILL' || row.mpesa_c2b_shortcode_type === 'TILL'
          ? row.mpesa_c2b_shortcode_type
          : '',
      mpesaC2bShortcode: (row.mpesa_c2b_shortcode || '').trim(),
      mpesaC2bConsumerKey: (row.mpesa_c2b_consumer_key || '').trim(),
      mpesaC2bConsumerSecret: (row.mpesa_c2b_consumer_secret || '').trim(),
      mpesaC2bResponseType: row.mpesa_c2b_response_type === 'Cancelled' ? 'Cancelled' : 'Completed',
      mpesaC2bWebhookToken: (row.mpesa_c2b_webhook_token || '').trim(),
      mpesaC2bRegisteredAt: row.mpesa_c2b_registered_at ? new Date(row.mpesa_c2b_registered_at) : null,
      cardEnabled: row.card_enabled === true,
      cardProvider: (row.card_provider || 'PAYSTACK') as 'STRIPE' | 'PAYSTACK' | 'FLUTTERWAVE',
      cardPublicKey: (row.card_public_key || '').trim(),
      cardSecretKey: (row.card_secret_key || '').trim(),
      paystackCurrency: (row.paystack_currency || 'KES').trim().toUpperCase(),
      bankEnabled: row.bank_enabled !== false,
      bankName: row.bank_name || 'NCBA Bank Kenya / Equity Bank',
      bankAccountName: row.bank_account_name || 'Free Style Code Technologies Ltd',
      bankAccountNumber: row.bank_account_number || '0140 8920 1820',
      bankInstructions: row.bank_instructions || 'Pay to NCBA Bank Kenya / Equity Bank. Account Name: Free Style Code Technologies Ltd. Account Number: 0140 8920 1820. Use your Invoice Number as reference.',
      manualPesaEnabled: row.manual_pesa_enabled !== false,
      paypalEnabled: row.paypal_enabled === true || (row.paypal_enabled === null && appConfig.paypal.enabled),
      paypalEnvironment,
      paypalBusinessEmail: (row.paypal_business_email || appConfig.paypal.businessEmail || '').trim(),
      paypalClientId,
      paypalClientSecret,
      paypalCurrency: (row.paypal_currency || appConfig.paypal.currency || 'USD').trim().toUpperCase(),
      paypalExchangeRate,
      payPerDocEnabled: row.pay_per_doc_enabled !== false,
      payPerInvoicePrice,
      payPerQuotationPrice,
      payPerInvoicePriceUsd,
      payPerQuotationPriceUsd,
      googleOauthEnabled,
      googleClientId,
      googleClientSecret,
      platformEmailEnabled: row.platform_email_enabled !== false,
      platformSmtpHost: (row.platform_smtp_host || '').trim(),
      platformSmtpPort: parseInt(String(row.platform_smtp_port || 587), 10) || 587,
      platformSmtpSecure: Boolean(row.platform_smtp_secure),
      platformSmtpUser: (row.platform_smtp_user || '').trim(),
      platformSmtpPassEnc: (row.platform_smtp_pass_enc || '').trim(),
      platformSmtpFromName: (row.platform_smtp_from_name || '').trim(),
      platformSmtpFromEmail: (row.platform_smtp_from_email || '').trim(),
      platformWhatsappEnabled: Boolean(row.platform_whatsapp_enabled),
      platformWhatsappPhoneNumberId: (row.platform_whatsapp_phone_number_id || '').trim(),
      platformWhatsappBusinessAccountId: (row.platform_whatsapp_business_account_id || '').trim(),
      platformWhatsappAccessTokenEnc: (row.platform_whatsapp_access_token_enc || '').trim(),
      platformWhatsappApiVersion: (row.platform_whatsapp_api_version || 'v21.0').trim(),
      platformWhatsappTemplateName: (row.platform_whatsapp_template_name || '').trim(),
      platformWhatsappTemplateLang: (row.platform_whatsapp_template_lang || 'en').trim(),
      platformWhatsappWebhookToken: (row.platform_whatsapp_webhook_token || '').trim(),
      platformWhatsappVerifyTokenEnc: (row.platform_whatsapp_verify_token_enc || '').trim(),
      platformWhatsappAppSecretEnc: (row.platform_whatsapp_app_secret_enc || '').trim(),
      platformWhatsappWebhookVerifiedAt: row.platform_whatsapp_webhook_verified_at
        ? new Date(row.platform_whatsapp_webhook_verified_at)
        : null,
      platformWhatsappWebhookLastEventAt: row.platform_whatsapp_webhook_last_event_at
        ? new Date(row.platform_whatsapp_webhook_last_event_at)
        : null,
      payPerDocFreeEmails: Number.isFinite(parseInt(String(row.pay_per_doc_free_emails), 10))
        ? Math.max(0, parseInt(String(row.pay_per_doc_free_emails), 10))
        : 5,
      payPerDocFreeWhatsapp: Number.isFinite(parseInt(String(row.pay_per_doc_free_whatsapp), 10))
        ? Math.max(0, parseInt(String(row.pay_per_doc_free_whatsapp), 10))
        : 0,
      updatedAt: row.updated_at ? new Date(row.updated_at) : new Date(),
    };
  }

  /**
   * Get current platform payment settings
   */
  static async getSettings(): Promise<PlatformPaymentSettings> {
    try {
      const res = await query('SELECT * FROM platform_payment_settings WHERE id = $1 LIMIT 1', ['default']);
      if (res.rows.length > 0) {
        return this.mapRow(res.rows[0]);
      }
    } catch (err) {
      // Table may not exist yet or query failed, return fallback
    }

    // Default fallback from appConfig
    return {
      id: 'default',
      mpesaEnabled: true,
      mpesaEnvironment: (appConfig.daraja.environment as any) || 'production',
      mpesaShortcode: appConfig.daraja.shortcode || '4814641',
      mpesaShortcodeType: (appConfig.daraja.shortcodeType as any) || 'PAYBILL',
      mpesaConsumerKey: appConfig.daraja.consumerKey || '',
      mpesaConsumerSecret: appConfig.daraja.consumerSecret || '',
      mpesaPasskey: appConfig.daraja.passkey || '',
      mpesaCallbackUrl: appConfig.daraja.callbackUrl || '',
      mpesaC2bEnabled: false,
      mpesaC2bEnvironment: '',
      mpesaC2bShortcodeType: '',
      mpesaC2bShortcode: '',
      mpesaC2bConsumerKey: '',
      mpesaC2bConsumerSecret: '',
      mpesaC2bResponseType: 'Completed',
      mpesaC2bWebhookToken: '',
      mpesaC2bRegisteredAt: null,
      cardEnabled: false,
      cardProvider: 'PAYSTACK',
      cardPublicKey: '',
      cardSecretKey: '',
      paystackCurrency: 'KES',
      bankEnabled: true,
      bankName: 'NCBA Bank Kenya / Equity Bank',
      bankAccountName: 'Free Style Code Technologies Ltd',
      bankAccountNumber: '0140 8920 1820',
      bankInstructions: 'Pay to NCBA Bank Kenya / Equity Bank. Account Name: Free Style Code Technologies Ltd. Account Number: 0140 8920 1820. Use your Invoice Number as reference.',
      manualPesaEnabled: true,
      paypalEnabled: appConfig.paypal.enabled,
      paypalEnvironment: appConfig.paypal.environment,
      paypalBusinessEmail: appConfig.paypal.businessEmail,
      paypalClientId: appConfig.paypal.clientId,
      paypalClientSecret: appConfig.paypal.clientSecret,
      paypalCurrency: appConfig.paypal.currency,
      paypalExchangeRate: appConfig.paypal.exchangeRate,
      payPerDocEnabled: true,
      payPerInvoicePrice: 10.00,
      payPerQuotationPrice: 10.00,
      payPerInvoicePriceUsd: null,
      payPerQuotationPriceUsd: null,
      googleOauthEnabled: Boolean(appConfig.google.clientId && appConfig.google.clientSecret),
      googleClientId: appConfig.google.clientId || '',
      googleClientSecret: appConfig.google.clientSecret || '',
      platformEmailEnabled: true,
      platformSmtpHost: '',
      platformSmtpPort: 587,
      platformSmtpSecure: false,
      platformSmtpUser: '',
      platformSmtpPassEnc: '',
      platformSmtpFromName: '',
      platformSmtpFromEmail: '',
      platformWhatsappEnabled: false,
      platformWhatsappPhoneNumberId: '',
      platformWhatsappBusinessAccountId: '',
      platformWhatsappAccessTokenEnc: '',
      platformWhatsappApiVersion: 'v21.0',
      platformWhatsappTemplateName: '',
      platformWhatsappTemplateLang: 'en',
      platformWhatsappWebhookToken: '',
      platformWhatsappVerifyTokenEnc: '',
      platformWhatsappAppSecretEnc: '',
      platformWhatsappWebhookVerifiedAt: null,
      platformWhatsappWebhookLastEventAt: null,
      payPerDocFreeEmails: 5,
      payPerDocFreeWhatsapp: 0,
      updatedAt: new Date(),
    };
  }

  /**
   * Update platform payment settings (SUPER_ADMIN only)
   */
  static async updateSettings(data: Partial<PlatformPaymentSettings>): Promise<PlatformPaymentSettings> {
    const current = await this.getSettings();

    const sql = `
      INSERT INTO platform_payment_settings (
        id, mpesa_enabled, mpesa_environment, mpesa_shortcode, mpesa_shortcode_type,
        mpesa_consumer_key, mpesa_consumer_secret, mpesa_passkey, mpesa_callback_url,
        card_enabled, card_provider, card_public_key, card_secret_key,
        bank_enabled, bank_name, bank_account_name, bank_account_number, bank_instructions,
        manual_pesa_enabled, paypal_enabled, paypal_environment, paypal_business_email,
        paypal_client_id, paypal_client_secret, paypal_currency, paypal_exchange_rate,
        pay_per_doc_enabled, pay_per_invoice_price, pay_per_quotation_price,
        google_oauth_enabled, google_client_id, google_client_secret,
        mpesa_c2b_enabled, mpesa_c2b_shortcode, mpesa_c2b_consumer_key, mpesa_c2b_consumer_secret,
        mpesa_c2b_response_type, mpesa_c2b_webhook_token, mpesa_c2b_registered_at, paystack_currency,
        platform_email_enabled, platform_smtp_host, platform_smtp_port, platform_smtp_secure,
        platform_smtp_user, platform_smtp_pass_enc, platform_smtp_from_name, platform_smtp_from_email,
        platform_whatsapp_enabled, platform_whatsapp_phone_number_id, platform_whatsapp_business_account_id,
        platform_whatsapp_access_token_enc, platform_whatsapp_api_version,
        platform_whatsapp_template_name, platform_whatsapp_template_lang,
        pay_per_doc_free_emails, pay_per_doc_free_whatsapp,
        mpesa_c2b_environment, mpesa_c2b_shortcode_type,
        platform_whatsapp_webhook_token, platform_whatsapp_verify_token_enc,
        platform_whatsapp_app_secret_enc, platform_whatsapp_webhook_verified_at,
        platform_whatsapp_webhook_last_event_at,
        pay_per_invoice_price_usd, pay_per_quotation_price_usd, updated_at
      ) VALUES (
        'default', $1, $2, $3, $4,
        $5, $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14, $15, $16, $17,
        $18, $19, $20, $21,
        $22, $23, $24, $25,
        $26, $27, $28,
        $29, $30, $31,
        $32, $33, $34, $35,
        $36, $37, $38, $39,
        $40, $41, $42, $43,
        $44, $45, $46, $47,
        $48, $49, $50,
        $51, $52,
        $53, $54,
        $55, $56,
        $57, $58,
        $59, $60,
        $61, $62,
        $63, $64, $65, NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        mpesa_enabled = EXCLUDED.mpesa_enabled,
        mpesa_environment = EXCLUDED.mpesa_environment,
        mpesa_shortcode = EXCLUDED.mpesa_shortcode,
        mpesa_shortcode_type = EXCLUDED.mpesa_shortcode_type,
        mpesa_consumer_key = EXCLUDED.mpesa_consumer_key,
        mpesa_consumer_secret = EXCLUDED.mpesa_consumer_secret,
        mpesa_passkey = EXCLUDED.mpesa_passkey,
        mpesa_callback_url = EXCLUDED.mpesa_callback_url,
        card_enabled = EXCLUDED.card_enabled,
        card_provider = EXCLUDED.card_provider,
        card_public_key = EXCLUDED.card_public_key,
        card_secret_key = EXCLUDED.card_secret_key,
        bank_enabled = EXCLUDED.bank_enabled,
        bank_name = EXCLUDED.bank_name,
        bank_account_name = EXCLUDED.bank_account_name,
        bank_account_number = EXCLUDED.bank_account_number,
        bank_instructions = EXCLUDED.bank_instructions,
        manual_pesa_enabled = EXCLUDED.manual_pesa_enabled,
        paypal_enabled = EXCLUDED.paypal_enabled,
        paypal_environment = EXCLUDED.paypal_environment,
        paypal_business_email = EXCLUDED.paypal_business_email,
        paypal_client_id = EXCLUDED.paypal_client_id,
        paypal_client_secret = EXCLUDED.paypal_client_secret,
        paypal_currency = EXCLUDED.paypal_currency,
        paypal_exchange_rate = EXCLUDED.paypal_exchange_rate,
        pay_per_doc_enabled = EXCLUDED.pay_per_doc_enabled,
        pay_per_invoice_price = EXCLUDED.pay_per_invoice_price,
        pay_per_quotation_price = EXCLUDED.pay_per_quotation_price,
        google_oauth_enabled = EXCLUDED.google_oauth_enabled,
        google_client_id = EXCLUDED.google_client_id,
        google_client_secret = EXCLUDED.google_client_secret,
        mpesa_c2b_enabled = EXCLUDED.mpesa_c2b_enabled,
        mpesa_c2b_shortcode = EXCLUDED.mpesa_c2b_shortcode,
        mpesa_c2b_consumer_key = EXCLUDED.mpesa_c2b_consumer_key,
        mpesa_c2b_consumer_secret = EXCLUDED.mpesa_c2b_consumer_secret,
        mpesa_c2b_response_type = EXCLUDED.mpesa_c2b_response_type,
        mpesa_c2b_webhook_token = COALESCE(NULLIF(platform_payment_settings.mpesa_c2b_webhook_token, ''), EXCLUDED.mpesa_c2b_webhook_token),
        mpesa_c2b_registered_at = EXCLUDED.mpesa_c2b_registered_at,
        paystack_currency = EXCLUDED.paystack_currency,
        platform_email_enabled = EXCLUDED.platform_email_enabled,
        platform_smtp_host = EXCLUDED.platform_smtp_host,
        platform_smtp_port = EXCLUDED.platform_smtp_port,
        platform_smtp_secure = EXCLUDED.platform_smtp_secure,
        platform_smtp_user = EXCLUDED.platform_smtp_user,
        platform_smtp_pass_enc = EXCLUDED.platform_smtp_pass_enc,
        platform_smtp_from_name = EXCLUDED.platform_smtp_from_name,
        platform_smtp_from_email = EXCLUDED.platform_smtp_from_email,
        platform_whatsapp_enabled = EXCLUDED.platform_whatsapp_enabled,
        platform_whatsapp_phone_number_id = EXCLUDED.platform_whatsapp_phone_number_id,
        platform_whatsapp_business_account_id = EXCLUDED.platform_whatsapp_business_account_id,
        platform_whatsapp_access_token_enc = EXCLUDED.platform_whatsapp_access_token_enc,
        platform_whatsapp_api_version = EXCLUDED.platform_whatsapp_api_version,
        platform_whatsapp_template_name = EXCLUDED.platform_whatsapp_template_name,
        platform_whatsapp_template_lang = EXCLUDED.platform_whatsapp_template_lang,
        pay_per_doc_free_emails = EXCLUDED.pay_per_doc_free_emails,
        pay_per_doc_free_whatsapp = EXCLUDED.pay_per_doc_free_whatsapp,
        mpesa_c2b_environment = EXCLUDED.mpesa_c2b_environment,
        mpesa_c2b_shortcode_type = EXCLUDED.mpesa_c2b_shortcode_type,
        platform_whatsapp_webhook_token = COALESCE(NULLIF(EXCLUDED.platform_whatsapp_webhook_token, ''), platform_payment_settings.platform_whatsapp_webhook_token),
        platform_whatsapp_verify_token_enc = COALESCE(NULLIF(EXCLUDED.platform_whatsapp_verify_token_enc, ''), platform_payment_settings.platform_whatsapp_verify_token_enc),
        platform_whatsapp_app_secret_enc = EXCLUDED.platform_whatsapp_app_secret_enc,
        platform_whatsapp_webhook_verified_at = EXCLUDED.platform_whatsapp_webhook_verified_at,
        platform_whatsapp_webhook_last_event_at = EXCLUDED.platform_whatsapp_webhook_last_event_at,
        pay_per_invoice_price_usd = EXCLUDED.pay_per_invoice_price_usd,
        pay_per_quotation_price_usd = EXCLUDED.pay_per_quotation_price_usd,
        updated_at = NOW()
      RETURNING *
    `;

    const effectiveWebhookToken =
      (data.mpesaC2bWebhookToken && data.mpesaC2bWebhookToken.trim()) ||
      (current.mpesaC2bWebhookToken && current.mpesaC2bWebhookToken.trim()) ||
      crypto.randomBytes(24).toString('hex');

    const effectiveWaWebhookToken =
      (data.platformWhatsappWebhookToken && data.platformWhatsappWebhookToken.trim()) ||
      (current.platformWhatsappWebhookToken && current.platformWhatsappWebhookToken.trim()) ||
      generateSecureToken(24);

    const effectiveWaVerifyTokenEnc =
      (data.platformWhatsappVerifyTokenEnc && data.platformWhatsappVerifyTokenEnc.trim()) ||
      (current.platformWhatsappVerifyTokenEnc && current.platformWhatsappVerifyTokenEnc.trim()) ||
      (encryptSecret(`wa_plat_${generateSecureToken(24)}`) || '');

    const values = [
      data.mpesaEnabled !== undefined ? data.mpesaEnabled : current.mpesaEnabled,
      data.mpesaEnvironment !== undefined ? data.mpesaEnvironment : current.mpesaEnvironment,
      data.mpesaShortcode !== undefined ? data.mpesaShortcode : current.mpesaShortcode,
      data.mpesaShortcodeType !== undefined ? data.mpesaShortcodeType : current.mpesaShortcodeType,
      sealCredential(data.mpesaConsumerKey !== undefined ? data.mpesaConsumerKey : current.mpesaConsumerKey),
      sealCredential(data.mpesaConsumerSecret !== undefined ? data.mpesaConsumerSecret : current.mpesaConsumerSecret),
      sealCredential(data.mpesaPasskey !== undefined ? data.mpesaPasskey : current.mpesaPasskey),
      data.mpesaCallbackUrl !== undefined ? data.mpesaCallbackUrl : current.mpesaCallbackUrl,
      data.cardEnabled !== undefined ? data.cardEnabled : current.cardEnabled,
      data.cardProvider !== undefined ? data.cardProvider : current.cardProvider,
      data.cardPublicKey !== undefined ? data.cardPublicKey : current.cardPublicKey,
      sealCredential(data.cardSecretKey !== undefined ? data.cardSecretKey : current.cardSecretKey),
      data.bankEnabled !== undefined ? data.bankEnabled : current.bankEnabled,
      data.bankName !== undefined ? data.bankName : current.bankName,
      data.bankAccountName !== undefined ? data.bankAccountName : current.bankAccountName,
      data.bankAccountNumber !== undefined ? data.bankAccountNumber : current.bankAccountNumber,
      data.bankInstructions !== undefined ? data.bankInstructions : current.bankInstructions,
      data.manualPesaEnabled !== undefined ? data.manualPesaEnabled : current.manualPesaEnabled,
      data.paypalEnabled !== undefined ? data.paypalEnabled : current.paypalEnabled,
      data.paypalEnvironment !== undefined ? data.paypalEnvironment : current.paypalEnvironment,
      data.paypalBusinessEmail !== undefined ? data.paypalBusinessEmail : current.paypalBusinessEmail,
      data.paypalClientId !== undefined ? data.paypalClientId : current.paypalClientId,
      sealCredential(data.paypalClientSecret !== undefined ? data.paypalClientSecret : current.paypalClientSecret),
      data.paypalCurrency !== undefined ? data.paypalCurrency : current.paypalCurrency,
      data.paypalExchangeRate !== undefined ? data.paypalExchangeRate : current.paypalExchangeRate,
      data.payPerDocEnabled !== undefined ? data.payPerDocEnabled : current.payPerDocEnabled,
      data.payPerInvoicePrice !== undefined ? data.payPerInvoicePrice : current.payPerInvoicePrice,
      data.payPerQuotationPrice !== undefined ? data.payPerQuotationPrice : current.payPerQuotationPrice,
      data.googleOauthEnabled !== undefined ? data.googleOauthEnabled : current.googleOauthEnabled,
      data.googleClientId !== undefined ? data.googleClientId : current.googleClientId,
      sealCredential(data.googleClientSecret !== undefined ? data.googleClientSecret : current.googleClientSecret),
      data.mpesaC2bEnabled !== undefined ? data.mpesaC2bEnabled : current.mpesaC2bEnabled,
      data.mpesaC2bShortcode !== undefined ? data.mpesaC2bShortcode : current.mpesaC2bShortcode,
      sealCredential(data.mpesaC2bConsumerKey !== undefined ? data.mpesaC2bConsumerKey : current.mpesaC2bConsumerKey),
      sealCredential(data.mpesaC2bConsumerSecret !== undefined ? data.mpesaC2bConsumerSecret : current.mpesaC2bConsumerSecret),
      data.mpesaC2bResponseType !== undefined ? data.mpesaC2bResponseType : current.mpesaC2bResponseType,
      effectiveWebhookToken,
      data.mpesaC2bRegisteredAt !== undefined ? data.mpesaC2bRegisteredAt : current.mpesaC2bRegisteredAt,
      data.paystackCurrency !== undefined ? data.paystackCurrency : current.paystackCurrency,
      data.platformEmailEnabled !== undefined ? data.platformEmailEnabled : current.platformEmailEnabled,
      data.platformSmtpHost !== undefined ? data.platformSmtpHost : current.platformSmtpHost,
      data.platformSmtpPort !== undefined ? data.platformSmtpPort : current.platformSmtpPort,
      data.platformSmtpSecure !== undefined ? data.platformSmtpSecure : current.platformSmtpSecure,
      data.platformSmtpUser !== undefined ? data.platformSmtpUser : current.platformSmtpUser,
      data.platformSmtpPassEnc !== undefined ? data.platformSmtpPassEnc : current.platformSmtpPassEnc,
      data.platformSmtpFromName !== undefined ? data.platformSmtpFromName : current.platformSmtpFromName,
      data.platformSmtpFromEmail !== undefined ? data.platformSmtpFromEmail : current.platformSmtpFromEmail,
      data.platformWhatsappEnabled !== undefined ? data.platformWhatsappEnabled : current.platformWhatsappEnabled,
      data.platformWhatsappPhoneNumberId !== undefined ? data.platformWhatsappPhoneNumberId : current.platformWhatsappPhoneNumberId,
      data.platformWhatsappBusinessAccountId !== undefined ? data.platformWhatsappBusinessAccountId : current.platformWhatsappBusinessAccountId,
      data.platformWhatsappAccessTokenEnc !== undefined ? data.platformWhatsappAccessTokenEnc : current.platformWhatsappAccessTokenEnc,
      data.platformWhatsappApiVersion !== undefined ? data.platformWhatsappApiVersion : current.platformWhatsappApiVersion,
      data.platformWhatsappTemplateName !== undefined ? data.platformWhatsappTemplateName : current.platformWhatsappTemplateName,
      data.platformWhatsappTemplateLang !== undefined ? data.platformWhatsappTemplateLang : current.platformWhatsappTemplateLang,
      data.payPerDocFreeEmails !== undefined ? data.payPerDocFreeEmails : current.payPerDocFreeEmails,
      data.payPerDocFreeWhatsapp !== undefined ? data.payPerDocFreeWhatsapp : current.payPerDocFreeWhatsapp,
      data.mpesaC2bEnvironment !== undefined ? data.mpesaC2bEnvironment : current.mpesaC2bEnvironment,
      data.mpesaC2bShortcodeType !== undefined ? data.mpesaC2bShortcodeType : current.mpesaC2bShortcodeType,
      effectiveWaWebhookToken,
      effectiveWaVerifyTokenEnc,
      data.platformWhatsappAppSecretEnc !== undefined
        ? data.platformWhatsappAppSecretEnc
        : current.platformWhatsappAppSecretEnc,
      data.platformWhatsappWebhookVerifiedAt !== undefined
        ? data.platformWhatsappWebhookVerifiedAt
        : current.platformWhatsappWebhookVerifiedAt,
      data.platformWhatsappWebhookLastEventAt !== undefined
        ? data.platformWhatsappWebhookLastEventAt
        : current.platformWhatsappWebhookLastEventAt,
      data.payPerInvoicePriceUsd !== undefined
        ? data.payPerInvoicePriceUsd
        : current.payPerInvoicePriceUsd,
      data.payPerQuotationPriceUsd !== undefined
        ? data.payPerQuotationPriceUsd
        : current.payPerQuotationPriceUsd,
    ];

    const res = await query(sql, values);
    return this.mapRow(res.rows[0]);
  }

  /**
   * Ensure Platform WhatsApp webhook URL token & encrypted verify token exist.
   */
  static async ensurePlatformWhatsappWebhookCredentials(): Promise<{
    webhookToken: string;
    verifyToken: string;
    verifiedAt: Date | null;
    lastEventAt: Date | null;
    hasAppSecret: boolean;
  }> {
    const current = await this.getSettings();
    let webhookToken = current.platformWhatsappWebhookToken;
    let verifyToken = decryptSecret(current.platformWhatsappVerifyTokenEnc) || '';
    let needsSave = false;

    if (!webhookToken) {
      webhookToken = generateSecureToken(24);
      needsSave = true;
    }
    if (!verifyToken) {
      verifyToken = `wa_plat_${generateSecureToken(24)}`;
      needsSave = true;
    }

    if (needsSave) {
      const verifyTokenEnc = encryptSecret(verifyToken) || '';
      await query(
        `INSERT INTO platform_payment_settings (
           id, platform_whatsapp_webhook_token, platform_whatsapp_verify_token_enc, updated_at
         ) VALUES ('default', $1, $2, NOW())
         ON CONFLICT (id) DO UPDATE SET
           platform_whatsapp_webhook_token = $1,
           platform_whatsapp_verify_token_enc = $2,
           updated_at = NOW()`,
        [webhookToken, verifyTokenEnc]
      );
    }

    return {
      webhookToken,
      verifyToken,
      verifiedAt: current.platformWhatsappWebhookVerifiedAt,
      lastEventAt: current.platformWhatsappWebhookLastEventAt,
      hasAppSecret: Boolean(current.platformWhatsappAppSecretEnc),
    };
  }

  /**
   * Rotate Platform WhatsApp webhook URL token & verify token and reset Meta verification status.
   */
  static async rotatePlatformWhatsappWebhookCredentials(): Promise<{
    webhookToken: string;
    verifyToken: string;
  }> {
    const webhookToken = generateSecureToken(24);
    const verifyToken = `wa_plat_${generateSecureToken(24)}`;
    const verifyTokenEnc = encryptSecret(verifyToken) || '';

    await query(
      `INSERT INTO platform_payment_settings (
         id, platform_whatsapp_webhook_token, platform_whatsapp_verify_token_enc,
         platform_whatsapp_webhook_verified_at, updated_at
       ) VALUES ('default', $1, $2, NULL, NOW())
       ON CONFLICT (id) DO UPDATE SET
         platform_whatsapp_webhook_token = $1,
         platform_whatsapp_verify_token_enc = $2,
         platform_whatsapp_webhook_verified_at = NULL,
         updated_at = NOW()`,
      [webhookToken, verifyTokenEnc]
    );

    return { webhookToken, verifyToken };
  }

  static async markPlatformWhatsappWebhookVerified(): Promise<void> {
    await query(
      `UPDATE platform_payment_settings
       SET platform_whatsapp_webhook_verified_at = NOW(), updated_at = NOW()
       WHERE id = 'default'`
    );
  }

  static async markPlatformWhatsappWebhookEventReceived(): Promise<void> {
    await query(
      `UPDATE platform_payment_settings
       SET platform_whatsapp_webhook_last_event_at = NOW(), updated_at = NOW()
       WHERE id = 'default'`
    );
  }
}

export default PlatformPaymentSettingsModel;
