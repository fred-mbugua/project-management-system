// ══════════════════════════════════════════════════════════════════════
// Platform Payment Settings Model
// Platform-wide payment methods configured by SUPER_ADMIN for subscriptions
// ══════════════════════════════════════════════════════════════════════

import { query } from '../config/database';
import appConfig from '../config/app';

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
  cardEnabled: boolean;
  cardProvider: 'STRIPE' | 'PAYSTACK' | 'FLUTTERWAVE';
  cardPublicKey: string;
  cardSecretKey: string;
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
  googleOauthEnabled: boolean;
  googleClientId: string;
  googleClientSecret: string;
  updatedAt: Date;
}

export class PlatformPaymentSettingsModel {
  private static mapRow(row: any): PlatformPaymentSettings {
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
      cardEnabled: row.card_enabled === true,
      cardProvider: (row.card_provider || 'STRIPE') as 'STRIPE' | 'PAYSTACK' | 'FLUTTERWAVE',
      cardPublicKey: (row.card_public_key || '').trim(),
      cardSecretKey: (row.card_secret_key || '').trim(),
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
      googleOauthEnabled,
      googleClientId,
      googleClientSecret,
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
      cardEnabled: false,
      cardProvider: 'STRIPE',
      cardPublicKey: '',
      cardSecretKey: '',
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
      googleOauthEnabled: Boolean(appConfig.google.clientId && appConfig.google.clientSecret),
      googleClientId: appConfig.google.clientId || '',
      googleClientSecret: appConfig.google.clientSecret || '',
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
        google_oauth_enabled, google_client_id, google_client_secret, updated_at
      ) VALUES (
        'default', $1, $2, $3, $4,
        $5, $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14, $15, $16, $17,
        $18, $19, $20, $21,
        $22, $23, $24, $25,
        $26, $27, $28,
        $29, $30, $31, NOW()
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
        updated_at = NOW()
      RETURNING *
    `;

    const values = [
      data.mpesaEnabled !== undefined ? data.mpesaEnabled : current.mpesaEnabled,
      data.mpesaEnvironment !== undefined ? data.mpesaEnvironment : current.mpesaEnvironment,
      data.mpesaShortcode !== undefined ? data.mpesaShortcode : current.mpesaShortcode,
      data.mpesaShortcodeType !== undefined ? data.mpesaShortcodeType : current.mpesaShortcodeType,
      data.mpesaConsumerKey !== undefined ? data.mpesaConsumerKey : current.mpesaConsumerKey,
      data.mpesaConsumerSecret !== undefined ? data.mpesaConsumerSecret : current.mpesaConsumerSecret,
      data.mpesaPasskey !== undefined ? data.mpesaPasskey : current.mpesaPasskey,
      data.mpesaCallbackUrl !== undefined ? data.mpesaCallbackUrl : current.mpesaCallbackUrl,
      data.cardEnabled !== undefined ? data.cardEnabled : current.cardEnabled,
      data.cardProvider !== undefined ? data.cardProvider : current.cardProvider,
      data.cardPublicKey !== undefined ? data.cardPublicKey : current.cardPublicKey,
      data.cardSecretKey !== undefined ? data.cardSecretKey : current.cardSecretKey,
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
      data.paypalClientSecret !== undefined ? data.paypalClientSecret : current.paypalClientSecret,
      data.paypalCurrency !== undefined ? data.paypalCurrency : current.paypalCurrency,
      data.paypalExchangeRate !== undefined ? data.paypalExchangeRate : current.paypalExchangeRate,
      data.payPerDocEnabled !== undefined ? data.payPerDocEnabled : current.payPerDocEnabled,
      data.payPerInvoicePrice !== undefined ? data.payPerInvoicePrice : current.payPerInvoicePrice,
      data.payPerQuotationPrice !== undefined ? data.payPerQuotationPrice : current.payPerQuotationPrice,
      data.googleOauthEnabled !== undefined ? data.googleOauthEnabled : current.googleOauthEnabled,
      data.googleClientId !== undefined ? data.googleClientId : current.googleClientId,
      data.googleClientSecret !== undefined ? data.googleClientSecret : current.googleClientSecret,
    ];

    const res = await query(sql, values);
    return this.mapRow(res.rows[0]);
  }
}

export default PlatformPaymentSettingsModel;
