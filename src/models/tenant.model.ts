// ══════════════════════════════════════════════════════════════════════
// Tenant Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { PoolClient } from 'pg';
import { query, withTransaction } from '../config/database';
import { resolveMediaUrl } from '../utils/mediaUrl';
import { encryptSecret, decryptSecret, generateSecureToken } from '../utils/crypto';
import { normalizeStoredPaymentOptions, PaymentOption } from '../utils/paymentOptions';
import {
  Tenant,
  TaxType,
  TaxEinvoicingStatus,
  DarajaShortcodeType,
  TenantDisplayFields,
  TenantReceiptFields,
  ReceiptChannel,
  User,
  UserRole,
  SubscriptionTier,
  SubscriptionStatus,
  AuditAction,
} from './types';
import { UserModel } from './user.model';
import { SubscriptionModel } from './subscription.model';
import { AuditLogModel } from './auditLog.model';

export interface CreateTenantInput {
  id?: string;
  name: string;
  slug: string;
  email: string;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string;
  kraPin?: string | null;
  vatRegistered?: boolean;
  defaultTaxType?: TaxType;
  logoUrl?: string | null;
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  invoicePrefix?: string;
  quotePrefix?: string;
  defaultCurrency?: string | null;
  invoiceTemplate?: string;
  displayFields?: TenantDisplayFields;
  invoiceNotes?: string | null;
  paymentTerms?: string | null;
  bankDetails?: string | null;
  darajaConsumerKey?: string | null;
  darajaConsumerSecret?: string | null;
  darajaPasskey?: string | null;
  darajaShortcode?: string | null;
  darajaShortcodeType?: DarajaShortcodeType;
  darajaEnvironment?: string;
  darajaC2bEnabled?: boolean;
  darajaC2bShortcode?: string | null;
  darajaC2bConsumerKey?: string | null;
  darajaC2bConsumerSecret?: string | null;
  darajaC2bResponseType?: 'Completed' | 'Cancelled';
  darajaC2bWebhookToken?: string | null;
  darajaC2bRegisteredAt?: Date | null;
  cardGatewayProvider?: string;
  cardPublicKey?: string | null;
  cardSecretKey?: string | null;
  cardEnabled?: boolean;
  receiptFields?: TenantReceiptFields | null;
  autoSendPaymentReceipt?: boolean;
  autoSendFinalReceipt?: boolean;
  autoReceiptChannel?: ReceiptChannel;
  billingMode?: 'SUBSCRIPTION' | 'PAY_PER_DOC';
  emailProviderMode?: 'PLATFORM' | 'TENANT_CUSTOM';
  customSmtpHost?: string | null;
  customSmtpPort?: number | null;
  customSmtpSecure?: boolean;
  customSmtpUser?: string | null;
  customSmtpPassEnc?: string | null;
  customSmtpFromName?: string | null;
  customSmtpFromEmail?: string | null;
  customSmtpReplyTo?: string | null;
  whatsappEnabled?: boolean;
  whatsappProviderMode?: 'PLATFORM' | 'TENANT_CUSTOM';
  whatsappPhoneNumberId?: string | null;
  whatsappBusinessAccountId?: string | null;
  whatsappAccessTokenEnc?: string | null;
  whatsappApiVersion?: string | null;
  whatsappTemplateName?: string | null;
  whatsappTemplateLang?: string | null;
  whatsappAutoInvoiceReminders?: boolean;
  whatsappPaymentReceipts?: boolean;
  whatsappReminderNote?: string | null;
  whatsappWebhookToken?: string | null;
  whatsappVerifyTokenEnc?: string | null;
  whatsappAppSecretEnc?: string | null;
  whatsappWebhookVerifiedAt?: Date | null;
  whatsappWebhookLastEventAt?: Date | null;
}

/** Tenant columns holding gateway credentials, encrypted at rest (AES-256-GCM). */
export const ENCRYPTED_TENANT_CREDENTIAL_COLUMNS = [
  'daraja_consumer_key',
  'daraja_consumer_secret',
  'daraja_passkey',
  'daraja_c2b_consumer_key',
  'daraja_c2b_consumer_secret',
  'card_secret_key',
] as const;

/** Decrypts credential columns on a raw query row (joined tenant columns). Plaintext legacy values pass through. */
export function decryptTenantCredentialColumns<T extends Record<string, any>>(row: T | null | undefined): T | null | undefined {
  if (!row) return row;
  for (const col of ENCRYPTED_TENANT_CREDENTIAL_COLUMNS) {
    if (col in row) (row as any)[col] = decryptSecret((row as any)[col]);
  }
  return row;
}

export class TenantModel {
  /** Replace the tenant's payment options (already validated & sanitised). */
  static async updatePaymentOptions(tenantId: string, options: PaymentOption[]): Promise<void> {
    await query(`UPDATE tenants SET payment_options = $2::jsonb, updated_at = NOW() WHERE id = $1`, [
      tenantId,
      JSON.stringify(options),
    ]);
  }

  private static mapRow(row: any): Tenant {
    let displayFields: TenantDisplayFields = {
      showTenantPhone: true,
      showTenantEmail: true,
      showTenantAddress: true,
      showTenantKraPin: true,
      showClientPhone: true,
      showClientEmail: true,
      showClientAddress: true,
      showClientKraPin: true,
      showBankDetails: true,
      showPaymentTerms: true,
      showMpesaDetails: true,
      showTaxBreakdown: true,
      showDiscount: true,
      showProject: true,
      showNotes: true,
      showTerms: true,
      showEtimsQr: true,
    };

    if (row.display_fields) {
      try {
        const parsed = typeof row.display_fields === 'string' ? JSON.parse(row.display_fields) : row.display_fields;
        displayFields = { ...displayFields, ...parsed };
      } catch {}
    }

    let receiptFields: TenantReceiptFields = {
      showTenantLogo: true,
      showTenantAddress: true,
      showTenantEmail: true,
      showTenantPhone: true,
      showTenantKraPin: true,
      showClientEmail: true,
      showClientPhone: true,
      showClientAddress: true,
      showClientKraPin: true,
      showPaymentMethod: true,
      showMpesaRef: true,
      showBankDetails: true,
      showProject: true,
      showItemsBreakdown: true,
      showPaymentHistory: true,
      showBalanceSummary: true,
      showNotes: true,
      showWatermark: true,
      matchInvoiceTheme: true,
      receiptTemplate: 'match_invoice',
      receiptPrefix: 'REC',
      receiptFooterNote: 'Thank you for your payment. For any billing queries, contact our accounts department.',
    };

    if (row.receipt_fields) {
      try {
        const parsedRec = typeof row.receipt_fields === 'string' ? JSON.parse(row.receipt_fields) : row.receipt_fields;
        if (parsedRec && typeof parsedRec === 'object') {
          receiptFields = { ...receiptFields, ...parsedRec };
        }
      } catch {}
    }

    const rawAutoChannel = String(row.auto_receipt_channel || '').toUpperCase();
    const autoReceiptChannel: ReceiptChannel =
      rawAutoChannel === 'WHATSAPP' || rawAutoChannel === 'BOTH'
        ? (rawAutoChannel as ReceiptChannel)
        : (row.whatsapp_payment_receipts ? 'BOTH' : 'EMAIL');

    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      email: row.email,
      phone: row.phone,
      address: row.address,
      city: row.city,
      country: row.country,
      kraPin: row.kra_pin,
      vatRegistered: row.vat_registered,
      defaultTaxType: row.default_tax_type,
      logoUrl: resolveMediaUrl(row.logo_url),
      primaryColor: row.primary_color,
      secondaryColor: row.secondary_color,
      accentColor: row.accent_color,
      invoicePrefix: row.invoice_prefix,
      quotePrefix: row.quote_prefix,
      defaultCurrency: row.default_currency ? String(row.default_currency).trim().toUpperCase() : null,
      invoiceTemplate: row.invoice_template || 'modern',
      displayFields,
      invoiceNotes: row.invoice_notes,
      paymentTerms: row.payment_terms,
      bankDetails: row.bank_details,
      paymentOptions: normalizeStoredPaymentOptions(row.payment_options),
      darajaConsumerKey: decryptSecret(row.daraja_consumer_key),
      darajaConsumerSecret: decryptSecret(row.daraja_consumer_secret),
      darajaPasskey: decryptSecret(row.daraja_passkey),
      darajaShortcode: row.daraja_shortcode,
      darajaShortcodeType: row.daraja_shortcode_type,
      darajaEnvironment: row.daraja_environment || 'sandbox',
      darajaC2bEnabled: Boolean(row.daraja_c2b_enabled),
      darajaC2bShortcode: row.daraja_c2b_shortcode || null,
      darajaC2bConsumerKey: decryptSecret(row.daraja_c2b_consumer_key),
      darajaC2bConsumerSecret: decryptSecret(row.daraja_c2b_consumer_secret),
      darajaC2bResponseType: row.daraja_c2b_response_type === 'Cancelled' ? 'Cancelled' : 'Completed',
      darajaC2bWebhookToken: row.daraja_c2b_webhook_token || null,
      darajaC2bRegisteredAt: row.daraja_c2b_registered_at ? new Date(row.daraja_c2b_registered_at) : null,
      taxEinvoicingStatus: (row.tax_einvoicing_status || 'NOT_CONFIGURED') as TaxEinvoicingStatus,
      taxEinvoicingActivatedAt: row.tax_einvoicing_activated_at ? new Date(row.tax_einvoicing_activated_at) : null,
      etimsEnvironment: row.etims_environment === 'production' ? 'production' : 'sandbox',
      etimsBranchId: row.etims_branch_id || '00',
      etimsDeviceSerial: row.etims_device_serial || null,
      etimsSdcId: row.etims_sdc_id || null,
      etimsItemClassCode: row.etims_item_class_code || null,
      etimsLastError: row.etims_last_error || null,
      cardGatewayProvider: row.card_gateway_provider || 'STRIPE',
      cardPublicKey: row.card_public_key,
      cardSecretKey: decryptSecret(row.card_secret_key),
      cardEnabled: Boolean(row.card_enabled),
      receiptFields,
      autoSendPaymentReceipt: row.auto_send_payment_receipt !== false,
      autoSendFinalReceipt: row.auto_send_final_receipt !== false,
      autoReceiptChannel,
      subscriptionExempt: Boolean(row.subscription_exempt),
      billingMode: (row.billing_mode === 'PAY_PER_DOC' ? 'PAY_PER_DOC' : 'SUBSCRIPTION') as 'SUBSCRIPTION' | 'PAY_PER_DOC',
      emailProviderMode: (row.email_provider_mode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM') as 'PLATFORM' | 'TENANT_CUSTOM',
      customSmtpHost: row.custom_smtp_host || null,
      customSmtpPort: row.custom_smtp_port != null ? parseInt(String(row.custom_smtp_port), 10) : 587,
      customSmtpSecure: Boolean(row.custom_smtp_secure),
      customSmtpUser: row.custom_smtp_user || null,
      customSmtpPassEnc: row.custom_smtp_pass_enc || null,
      customSmtpFromName: row.custom_smtp_from_name || null,
      customSmtpFromEmail: row.custom_smtp_from_email || null,
      customSmtpReplyTo: row.custom_smtp_reply_to || null,
      whatsappEnabled: Boolean(row.whatsapp_enabled),
      whatsappProviderMode: (row.whatsapp_provider_mode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM') as 'PLATFORM' | 'TENANT_CUSTOM',
      whatsappPhoneNumberId: row.whatsapp_phone_number_id || null,
      whatsappBusinessAccountId: row.whatsapp_business_account_id || null,
      whatsappAccessTokenEnc: row.whatsapp_access_token_enc || null,
      whatsappApiVersion: row.whatsapp_api_version || 'v21.0',
      whatsappTemplateName: row.whatsapp_template_name || null,
      whatsappTemplateLang: row.whatsapp_template_lang || 'en',
      whatsappAutoInvoiceReminders: row.whatsapp_auto_invoice_reminders !== false,
      whatsappPaymentReceipts: Boolean(row.whatsapp_payment_receipts),
      whatsappReminderNote: row.whatsapp_reminder_note || null,
      whatsappWebhookToken: row.whatsapp_webhook_token || null,
      whatsappVerifyTokenEnc: row.whatsapp_verify_token_enc || null,
      whatsappAppSecretEnc: row.whatsapp_app_secret_enc || null,
      whatsappWebhookVerifiedAt: row.whatsapp_webhook_verified_at ? new Date(row.whatsapp_webhook_verified_at) : null,
      whatsappWebhookLastEventAt: row.whatsapp_webhook_last_event_at ? new Date(row.whatsapp_webhook_last_event_at) : null,
      isActive: row.is_active,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  /**
   * Find tenant by ID
   */
  static async findById(id: string, client?: PoolClient): Promise<Tenant | null> {
    const sql = `
      SELECT * FROM tenants
      WHERE id = $1
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  /**
   * Find tenant by URL-safe slug
   */
  static async findBySlug(slug: string, client?: PoolClient): Promise<Tenant | null> {
    const sql = `
      SELECT * FROM tenants
      WHERE slug = $1
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [slug.toLowerCase().trim()]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  /**
   * Create a new tenant
   */
  static async create(data: CreateTenantInput, client?: PoolClient): Promise<Tenant> {
    const sql = `
      INSERT INTO tenants (
        id, name, slug, email, phone, address, city, country,
        kra_pin, vat_registered, default_tax_type, logo_url,
        primary_color, secondary_color, accent_color, invoice_prefix,
        quote_prefix, invoice_notes, payment_terms, bank_details,
        daraja_consumer_key, daraja_consumer_secret, daraja_passkey,
        daraja_shortcode, daraja_shortcode_type, daraja_environment, billing_mode, daraja_c2b_webhook_token,
        whatsapp_webhook_token, whatsapp_verify_token_enc, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14, $15, $16,
        $17, $18, $19, $20,
        $21, $22, $23,
        $24, $25, $26, $27, $28,
        $29, $30, NOW()
      )
      RETURNING *
    `;
    const values = [
      data.id || null,
      data.name.trim(),
      data.slug.toLowerCase().trim(),
      data.email.toLowerCase().trim(),
      data.phone || null,
      data.address || null,
      data.city || null,
      data.country || 'Kenya',
      data.kraPin || null,
      data.vatRegistered ?? false,
      data.defaultTaxType || TaxType.VAT_16,
      data.logoUrl || null,
      data.primaryColor || '#4F46E5',
      data.secondaryColor || '#1E293B',
      data.accentColor || '#06B6D4',
      data.invoicePrefix || 'INV',
      data.quotePrefix || 'QUO',
      data.invoiceNotes || null,
      data.paymentTerms || null,
      data.bankDetails || null,
      encryptSecret(data.darajaConsumerKey),
      encryptSecret(data.darajaConsumerSecret),
      encryptSecret(data.darajaPasskey),
      data.darajaShortcode || null,
      data.darajaShortcodeType || DarajaShortcodeType.PAYBILL,
      data.darajaEnvironment || 'sandbox',
      data.billingMode === 'PAY_PER_DOC' ? 'PAY_PER_DOC' : 'SUBSCRIPTION',
      data.darajaC2bWebhookToken || crypto.randomBytes(24).toString('hex'),
      data.whatsappWebhookToken || generateSecureToken(24),
      data.whatsappVerifyTokenEnc || encryptSecret(`wa_tnt_${generateSecureToken(24)}`),
    ];

    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapRow(res.rows[0]);
  }

  /**
   * Upsert tenant (for seed scripts)
   */
  static async upsert(data: CreateTenantInput, client?: PoolClient): Promise<Tenant> {
    const existing = await this.findBySlug(data.slug, client);
    if (existing) {
      return existing;
    }
    return await this.create(data, client);
  }

  /**
   * Update tenant configuration
   */
  static async update(id: string, data: Partial<CreateTenantInput>, client?: PoolClient): Promise<Tenant | null> {
    const sql = `
      UPDATE tenants SET
        name = COALESCE($2, name),
        phone = COALESCE($3, phone),
        address = COALESCE($4, address),
        city = COALESCE($5, city),
        kra_pin = COALESCE($6, kra_pin),
        vat_registered = COALESCE($7, vat_registered),
        invoice_prefix = COALESCE($8, invoice_prefix),
        quote_prefix = COALESCE($9, quote_prefix),
        invoice_notes = COALESCE($10, invoice_notes),
        payment_terms = COALESCE($11, payment_terms),
        bank_details = COALESCE($12, bank_details),
        daraja_shortcode = COALESCE($13, daraja_shortcode),
        daraja_shortcode_type = COALESCE($14, daraja_shortcode_type),
        daraja_environment = COALESCE($15, daraja_environment),
        primary_color = COALESCE($16, primary_color),
        invoice_template = COALESCE($17, invoice_template),
        logo_url = CASE WHEN CAST($18 AS TEXT) = '__NULL__' THEN NULL WHEN CAST($18 AS TEXT) IS NOT NULL THEN CAST($18 AS TEXT) ELSE logo_url END,
        secondary_color = COALESCE($19, secondary_color),
        accent_color = COALESCE($20, accent_color),
        display_fields = COALESCE($21::jsonb, display_fields),
        daraja_consumer_key = COALESCE($22, daraja_consumer_key),
        daraja_consumer_secret = COALESCE($23, daraja_consumer_secret),
        daraja_passkey = COALESCE($24, daraja_passkey),
        card_gateway_provider = COALESCE($25, card_gateway_provider),
        card_public_key = COALESCE($26, card_public_key),
        card_secret_key = COALESCE($27, card_secret_key),
        card_enabled = COALESCE($28, card_enabled),
        receipt_fields = COALESCE($29::jsonb, receipt_fields),
        daraja_c2b_enabled = COALESCE($30, daraja_c2b_enabled),
        daraja_c2b_shortcode = CASE WHEN $31::text = '__EMPTY__' THEN NULL WHEN $31::text IS NOT NULL THEN $31::text ELSE daraja_c2b_shortcode END,
        daraja_c2b_consumer_key = CASE WHEN $32::text = '__EMPTY__' THEN NULL WHEN $32::text IS NOT NULL THEN $32::text ELSE daraja_c2b_consumer_key END,
        daraja_c2b_consumer_secret = CASE WHEN $33::text = '__EMPTY__' THEN NULL WHEN $33::text IS NOT NULL THEN $33::text ELSE daraja_c2b_consumer_secret END,
        daraja_c2b_response_type = COALESCE($34, daraja_c2b_response_type),
        daraja_c2b_registered_at = CASE WHEN $35::text = '__CLEAR__' THEN NULL WHEN $35::text IS NOT NULL THEN $35::timestamptz ELSE daraja_c2b_registered_at END,
        daraja_c2b_webhook_token = COALESCE(daraja_c2b_webhook_token, $36),
        email_provider_mode = COALESCE($37, email_provider_mode),
        custom_smtp_host = CASE WHEN $38::text = '__EMPTY__' THEN NULL WHEN $38::text IS NOT NULL THEN $38::text ELSE custom_smtp_host END,
        custom_smtp_port = COALESCE($39, custom_smtp_port),
        custom_smtp_secure = COALESCE($40, custom_smtp_secure),
        custom_smtp_user = CASE WHEN $41::text = '__EMPTY__' THEN NULL WHEN $41::text IS NOT NULL THEN $41::text ELSE custom_smtp_user END,
        custom_smtp_pass_enc = CASE WHEN $42::text = '__EMPTY__' THEN NULL WHEN $42::text IS NOT NULL THEN $42::text ELSE custom_smtp_pass_enc END,
        custom_smtp_from_name = CASE WHEN $43::text = '__EMPTY__' THEN NULL WHEN $43::text IS NOT NULL THEN $43::text ELSE custom_smtp_from_name END,
        custom_smtp_from_email = CASE WHEN $44::text = '__EMPTY__' THEN NULL WHEN $44::text IS NOT NULL THEN $44::text ELSE custom_smtp_from_email END,
        custom_smtp_reply_to = CASE WHEN $45::text = '__EMPTY__' THEN NULL WHEN $45::text IS NOT NULL THEN $45::text ELSE custom_smtp_reply_to END,
        whatsapp_enabled = COALESCE($46, whatsapp_enabled),
        whatsapp_provider_mode = COALESCE($47, whatsapp_provider_mode),
        whatsapp_phone_number_id = CASE WHEN $48::text = '__EMPTY__' THEN NULL WHEN $48::text IS NOT NULL THEN $48::text ELSE whatsapp_phone_number_id END,
        whatsapp_business_account_id = CASE WHEN $49::text = '__EMPTY__' THEN NULL WHEN $49::text IS NOT NULL THEN $49::text ELSE whatsapp_business_account_id END,
        whatsapp_access_token_enc = CASE WHEN $50::text = '__EMPTY__' THEN NULL WHEN $50::text IS NOT NULL THEN $50::text ELSE whatsapp_access_token_enc END,
        whatsapp_api_version = COALESCE($51, whatsapp_api_version),
        whatsapp_template_name = CASE WHEN $52::text = '__EMPTY__' THEN NULL WHEN $52::text IS NOT NULL THEN $52::text ELSE whatsapp_template_name END,
        whatsapp_template_lang = COALESCE($53, whatsapp_template_lang),
        whatsapp_auto_invoice_reminders = COALESCE($54, whatsapp_auto_invoice_reminders),
        whatsapp_payment_receipts = COALESCE($55, whatsapp_payment_receipts),
        whatsapp_reminder_note = CASE WHEN $56::text = '__EMPTY__' THEN NULL WHEN $56::text IS NOT NULL THEN $56::text ELSE whatsapp_reminder_note END,
        whatsapp_app_secret_enc = CASE WHEN $57::text = '__EMPTY__' THEN NULL WHEN $57::text IS NOT NULL THEN $57::text ELSE whatsapp_app_secret_enc END,
        whatsapp_webhook_token = COALESCE(whatsapp_webhook_token, $58),
        whatsapp_verify_token_enc = COALESCE(whatsapp_verify_token_enc, $59),
        default_currency = CASE WHEN $60::text = '__NULL__' THEN NULL WHEN $60::text IS NOT NULL THEN $60::text ELSE default_currency END,
        auto_send_payment_receipt = COALESCE($61, auto_send_payment_receipt),
        auto_send_final_receipt = COALESCE($62, auto_send_final_receipt),
        auto_receipt_channel = COALESCE($63, auto_receipt_channel),
        updated_at = NOW()
      WHERE id = $1
      RETURNING *
    `;
    const values = [
      id,
      data.name || null,
      data.phone || null,
      data.address || null,
      data.city || null,
      data.kraPin || null,
      data.vatRegistered !== undefined ? data.vatRegistered : null,
      data.invoicePrefix || null,
      data.quotePrefix || null,
      data.invoiceNotes || null,
      data.paymentTerms || null,
      data.bankDetails || null,
      data.darajaShortcode || null,
      data.darajaShortcodeType || null,
      data.darajaEnvironment || null,
      data.primaryColor || null,
      data.invoiceTemplate || null,
      data.logoUrl !== undefined ? (data.logoUrl === '' || data.logoUrl === null ? '__NULL__' : data.logoUrl) : null,
      data.secondaryColor || null,
      data.accentColor || null,
      data.displayFields !== undefined ? JSON.stringify(data.displayFields) : null,
      data.darajaConsumerKey !== undefined ? encryptSecret(data.darajaConsumerKey) : null,
      data.darajaConsumerSecret !== undefined ? encryptSecret(data.darajaConsumerSecret) : null,
      data.darajaPasskey !== undefined ? encryptSecret(data.darajaPasskey) : null,
      data.cardGatewayProvider || null,
      data.cardPublicKey !== undefined ? data.cardPublicKey : null,
      data.cardSecretKey !== undefined ? encryptSecret(data.cardSecretKey) : null,
      data.cardEnabled !== undefined ? data.cardEnabled : null,
      data.receiptFields !== undefined ? JSON.stringify(data.receiptFields) : null,
      data.darajaC2bEnabled !== undefined ? data.darajaC2bEnabled : null,
      data.darajaC2bShortcode !== undefined ? (data.darajaC2bShortcode ? data.darajaC2bShortcode.trim() : '__EMPTY__') : null,
      data.darajaC2bConsumerKey !== undefined ? (data.darajaC2bConsumerKey && data.darajaC2bConsumerKey.trim() !== '__EMPTY__' ? encryptSecret(data.darajaC2bConsumerKey) : '__EMPTY__') : null,
      data.darajaC2bConsumerSecret !== undefined ? (data.darajaC2bConsumerSecret && data.darajaC2bConsumerSecret.trim() !== '__EMPTY__' ? encryptSecret(data.darajaC2bConsumerSecret) : '__EMPTY__') : null,
      data.darajaC2bResponseType || null,
      data.darajaC2bRegisteredAt !== undefined
        ? (data.darajaC2bRegisteredAt === null ? '__CLEAR__' : data.darajaC2bRegisteredAt.toISOString())
        : null,
      crypto.randomBytes(24).toString('hex'),
      data.emailProviderMode || null,
      data.customSmtpHost !== undefined ? (data.customSmtpHost ? data.customSmtpHost.trim() : '__EMPTY__') : null,
      data.customSmtpPort !== undefined && data.customSmtpPort !== null ? data.customSmtpPort : null,
      data.customSmtpSecure !== undefined ? data.customSmtpSecure : null,
      data.customSmtpUser !== undefined ? (data.customSmtpUser ? data.customSmtpUser.trim() : '__EMPTY__') : null,
      data.customSmtpPassEnc !== undefined ? (data.customSmtpPassEnc ? data.customSmtpPassEnc.trim() : '__EMPTY__') : null,
      data.customSmtpFromName !== undefined ? (data.customSmtpFromName ? data.customSmtpFromName.trim() : '__EMPTY__') : null,
      data.customSmtpFromEmail !== undefined ? (data.customSmtpFromEmail ? data.customSmtpFromEmail.trim() : '__EMPTY__') : null,
      data.customSmtpReplyTo !== undefined ? (data.customSmtpReplyTo ? data.customSmtpReplyTo.trim() : '__EMPTY__') : null,
      data.whatsappEnabled !== undefined ? data.whatsappEnabled : null,
      data.whatsappProviderMode || null,
      data.whatsappPhoneNumberId !== undefined ? (data.whatsappPhoneNumberId ? data.whatsappPhoneNumberId.trim() : '__EMPTY__') : null,
      data.whatsappBusinessAccountId !== undefined ? (data.whatsappBusinessAccountId ? data.whatsappBusinessAccountId.trim() : '__EMPTY__') : null,
      data.whatsappAccessTokenEnc !== undefined ? (data.whatsappAccessTokenEnc ? data.whatsappAccessTokenEnc.trim() : '__EMPTY__') : null,
      data.whatsappApiVersion || null,
      data.whatsappTemplateName !== undefined ? (data.whatsappTemplateName ? data.whatsappTemplateName.trim() : '__EMPTY__') : null,
      data.whatsappTemplateLang || null,
      data.whatsappAutoInvoiceReminders !== undefined ? data.whatsappAutoInvoiceReminders : null,
      data.whatsappPaymentReceipts !== undefined ? data.whatsappPaymentReceipts : null,
      data.whatsappReminderNote !== undefined ? (data.whatsappReminderNote ? data.whatsappReminderNote.trim() : '__EMPTY__') : null,
      data.whatsappAppSecretEnc !== undefined ? (data.whatsappAppSecretEnc ? data.whatsappAppSecretEnc.trim() : '__EMPTY__') : null,
      generateSecureToken(24),
      encryptSecret(`wa_tnt_${generateSecureToken(24)}`),
      data.defaultCurrency !== undefined
        ? (data.defaultCurrency === null || data.defaultCurrency === '' ? '__NULL__' : String(data.defaultCurrency).trim().toUpperCase())
        : null,
      data.autoSendPaymentReceipt !== undefined ? data.autoSendPaymentReceipt : null,
      data.autoSendFinalReceipt !== undefined ? data.autoSendFinalReceipt : null,
      data.autoReceiptChannel || null,
    ];
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  /**
   * Quick-set tenant default currency (used when setting default currency directly from invoice/quotation creation)
   */
  static async setDefaultCurrency(id: string, currency: string | null, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE tenants SET default_currency = $1, updated_at = NOW() WHERE id = $2`,
      [currency ? currency.trim().toUpperCase() : null, id]
    );
  }

  /**
   * Set or toggle subscription fee exemption (whitelist)
   */
  static async setSubscriptionExemption(id: string, exempt: boolean, client?: PoolClient): Promise<Tenant | null> {
    const sql = `
      UPDATE tenants
      SET subscription_exempt = $1, updated_at = NOW()
      WHERE id = $2
      RETURNING *
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [exempt, id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  /**
   * Find first active tenant ID (fallback context for SUPER_ADMIN views)
   */
  static async findFirstActiveId(client?: PoolClient): Promise<string | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id FROM tenants WHERE is_active = TRUE ORDER BY created_at ASC LIMIT 1`
    );
    return res.rows[0]?.id || null;
  }

  /**
   * Fetch tenant storage allocation and subscription exemption status
   */
  static async getStorageAllocation(
    tenantId: string,
    client?: PoolClient
  ): Promise<{ subscriptionExempt: boolean; maxStorageMb: number }> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT 
         t.subscription_exempt,
         COALESCE(sp.max_storage_mb, 1000)::int as max_storage_mb
       FROM tenants t
       LEFT JOIN tenant_subscriptions ts ON t.id = ts.tenant_id
       LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id
       WHERE t.id = $1
       LIMIT 1`,
      [tenantId]
    );
    return {
      subscriptionExempt: Boolean(res.rows[0]?.subscription_exempt),
      maxStorageMb: res.rows[0]?.max_storage_mb || 1000,
    };
  }

  /**
   * Mark tenant Daraja C2B URLs as registered and active
   */
  static async markC2bRegistered(
    tenantId: string,
    preserveExistingTimestamp: boolean = false,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    const sql = preserveExistingTimestamp
      ? `UPDATE tenants
         SET daraja_c2b_registered_at = COALESCE(daraja_c2b_registered_at, NOW()),
             daraja_c2b_enabled = TRUE,
             updated_at = NOW()
         WHERE id = $1`
      : `UPDATE tenants
         SET daraja_c2b_registered_at = NOW(),
             daraja_c2b_enabled = TRUE,
             updated_at = NOW()
         WHERE id = $1`;
    await runner(sql, [tenantId]);
  }

  /**
   * Find tenant C2B configuration by webhook token
   */
  static async findByC2bWebhookToken(webhookToken: string, client?: PoolClient): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id, daraja_c2b_enabled, daraja_c2b_response_type, daraja_c2b_shortcode, daraja_shortcode
       FROM tenants
       WHERE daraja_c2b_webhook_token = $1
       LIMIT 1`,
      [webhookToken]
    );
    return res.rows[0] || null;
  }

  /**
   * Persist generated C2B webhook token on a tenant
   */
  static async setC2bWebhookToken(tenantId: string, token: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE tenants SET daraja_c2b_webhook_token = $1, updated_at = NOW() WHERE id = $2`,
      [token, tenantId]
    );
  }

  /**
   * Find tenant custom WhatsApp webhook configuration by webhook URL token
   */
  static async findByWhatsappWebhookToken(
    webhookToken: string,
    client?: PoolClient
  ): Promise<{
    id: string;
    name: string;
    isActive: boolean;
    whatsappEnabled: boolean;
    whatsappProviderMode: 'PLATFORM' | 'TENANT_CUSTOM';
    whatsappPhoneNumberId: string | null;
    whatsappWebhookToken: string;
    whatsappVerifyTokenEnc: string | null;
    whatsappAppSecretEnc: string | null;
  } | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id, name, is_active, whatsapp_enabled, whatsapp_provider_mode,
              whatsapp_phone_number_id, whatsapp_webhook_token,
              whatsapp_verify_token_enc, whatsapp_app_secret_enc
       FROM tenants
       WHERE whatsapp_webhook_token = $1
       LIMIT 1`,
      [webhookToken]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      isActive: Boolean(row.is_active),
      whatsappEnabled: Boolean(row.whatsapp_enabled),
      whatsappProviderMode: row.whatsapp_provider_mode === 'TENANT_CUSTOM' ? 'TENANT_CUSTOM' : 'PLATFORM',
      whatsappPhoneNumberId: row.whatsapp_phone_number_id || null,
      whatsappWebhookToken: row.whatsapp_webhook_token,
      whatsappVerifyTokenEnc: row.whatsapp_verify_token_enc || null,
      whatsappAppSecretEnc: row.whatsapp_app_secret_enc || null,
    };
  }

  /**
   * Persist (or rotate) a tenant's WhatsApp webhook URL token & encrypted verify token
   */
  static async setWhatsappWebhookCredentials(
    tenantId: string,
    webhookToken: string,
    verifyTokenEnc: string,
    resetVerified: boolean = false,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    if (resetVerified) {
      await runner(
        `UPDATE tenants
         SET whatsapp_webhook_token = $1,
             whatsapp_verify_token_enc = $2,
             whatsapp_webhook_verified_at = NULL,
             updated_at = NOW()
         WHERE id = $3`,
        [webhookToken, verifyTokenEnc, tenantId]
      );
      return;
    }
    await runner(
      `UPDATE tenants
       SET whatsapp_webhook_token = $1,
           whatsapp_verify_token_enc = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [webhookToken, verifyTokenEnc, tenantId]
    );
  }

  static async markWhatsappWebhookVerified(tenantId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE tenants
       SET whatsapp_webhook_verified_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [tenantId]
    );
  }

  static async markWhatsappWebhookEventReceived(tenantId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE tenants
       SET whatsapp_webhook_last_event_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [tenantId]
    );
  }

  /**
   * Atomically provision a new tenant workspace, TENANT_OWNER user, optional trial subscription, and audit entry
   */
  static async provisionWorkspaceTx(params: {
    companyName: string;
    slug: string;
    email: string;
    phone?: string | null;
    firstName: string;
    lastName: string;
    passwordHash: string;
    avatarUrl?: string | null;
    googleId?: string | null;
    authProvider: 'LOCAL' | 'GOOGLE';
    isPayPerDoc: boolean;
    planId?: string;
    billingCycle?: string;
    auditDescriptionBuilder: (planName: string) => string;
    ipAddress: string;
  }): Promise<{ tenant: Tenant; user: User; planName: string }> {
    return withTransaction(async (client) => {
      const tenant = await TenantModel.create(
        {
          name: params.companyName,
          slug: params.slug,
          email: params.email,
          phone: params.phone || null,
          billingMode: params.isPayPerDoc ? 'PAY_PER_DOC' : 'SUBSCRIPTION',
        },
        client
      );

      const user = await UserModel.create(
        {
          tenantId: tenant.id,
          email: params.email,
          passwordHash: params.passwordHash,
          firstName: params.firstName,
          lastName: params.lastName,
          phone: params.phone || null,
          avatarUrl: params.avatarUrl || null,
          role: UserRole.TENANT_OWNER,
          googleId: params.googleId || null,
          authProvider: params.authProvider,
        },
        client
      );

      let chosenPlanName = 'Pay-Per-Document';
      if (!params.isPayPerDoc) {
        let chosenPlan = null;
        if (params.planId) {
          chosenPlan = await SubscriptionModel.findPlanById(params.planId, client);
        }
        if (!chosenPlan) {
          chosenPlan = await SubscriptionModel.findPlanByTier(SubscriptionTier.STARTER, client);
        }

        if (chosenPlan) {
          chosenPlanName = chosenPlan.name;
          await SubscriptionModel.createTenantSubscription(
            {
              tenantId: tenant.id,
              planId: chosenPlan.id,
              status: SubscriptionStatus.TRIAL,
              billingCycle: params.billingCycle || 'monthly',
              currentPeriodStart: new Date(),
              currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
              autoRenew: true,
            },
            client
          );
        }
      }

      await AuditLogModel.create(
        {
          tenantId: tenant.id,
          userId: user.id,
          action: AuditAction.CREATE,
          entityType: 'Tenant',
          entityId: tenant.id,
          description: params.auditDescriptionBuilder(chosenPlanName),
          ipAddress: params.ipAddress,
        },
        client
      );

      return { tenant, user, planName: chosenPlanName };
    });
  }

  /**
   * Paginated organizations list for Super Admin
   */
  static async findPaginatedAdmin(
    params: {
      search?: string;
      startDate?: string;
      endDate?: string;
      limit: number;
      offset: number;
    },
    client?: PoolClient
  ): Promise<{ rows: any[]; total: number }> {
    const runner = client ? client.query.bind(client) : query;
    const conditions: string[] = [];
    const values: any[] = [];
    let paramIdx = 1;

    if (params.search) {
      conditions.push(`(
        t.name ILIKE $${paramIdx} OR
        t.slug ILIKE $${paramIdx} OR
        t.email ILIKE $${paramIdx} OR
        t.kra_pin ILIKE $${paramIdx} OR
        t.city ILIKE $${paramIdx}
      )`);
      values.push(`%${params.search}%`);
      paramIdx++;
    }
    if (params.startDate) {
      conditions.push(`t.created_at >= $${paramIdx++}::timestamptz`);
      values.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      conditions.push(`t.created_at <= $${paramIdx++}::timestamptz`);
      values.push(`${params.endDate}T23:59:59Z`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await runner(`SELECT COUNT(*)::int as total FROM tenants t ${whereClause}`, values);
    const total = countRes.rows[0]?.total || 0;

    const dataRes = await runner(
      `SELECT 
        t.*,
        sp.name as plan_name,
        sp.tier as plan_tier,
        ts.status as subscription_status,
        (SELECT COUNT(*)::int FROM users u WHERE u.tenant_id = t.id) as user_count,
        (SELECT COUNT(*)::int FROM projects p WHERE p.tenant_id = t.id) as project_count
       FROM tenants t
       LEFT JOIN tenant_subscriptions ts ON t.id = ts.tenant_id
       LEFT JOIN subscription_plans sp ON ts.plan_id = sp.id
       ${whereClause}
       ORDER BY t.created_at DESC
       LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      [...values, params.limit, params.offset]
    );

    return { rows: dataRes.rows, total };
  }

  /**
   * Create tenant + owner + active subscription via Super Admin atomically
   */
  static async createByAdminTx(params: {
    companyName: string;
    slug: string;
    email: string;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
    kraPin?: string | null;
    ownerEmail: string;
    ownerPasswordHash: string;
    ownerFirstName: string;
    ownerLastName: string;
    planId?: string;
    actorUserId?: string;
  }): Promise<void> {
    await withTransaction(async (client) => {
      const tenant = await TenantModel.create(
        {
          name: params.companyName,
          slug: params.slug,
          email: params.email,
          phone: params.phone || null,
          address: params.address || null,
          city: params.city || null,
          kraPin: params.kraPin || null,
        },
        client
      );

      await UserModel.create(
        {
          tenantId: tenant.id,
          email: params.ownerEmail,
          passwordHash: params.ownerPasswordHash,
          firstName: params.ownerFirstName,
          lastName: params.ownerLastName,
          role: UserRole.TENANT_OWNER,
          phone: params.phone || null,
        },
        client
      );

      const selectedPlanId =
        params.planId || (await SubscriptionModel.findPlanByTier(SubscriptionTier.STARTER, client))?.id;
      if (selectedPlanId) {
        await SubscriptionModel.createTenantSubscription(
          {
            tenantId: tenant.id,
            planId: selectedPlanId,
            status: SubscriptionStatus.ACTIVE,
            billingCycle: 'monthly',
            currentPeriodStart: new Date(),
            currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            autoRenew: true,
          },
          client
        );
      }

      await AuditLogModel.create(
        {
          tenantId: tenant.id,
          userId: params.actorUserId,
          action: AuditAction.CREATE,
          entityType: 'Tenant',
          entityId: tenant.id,
          description: `Tenant "${params.companyName}" created by Super Admin`,
        },
        client
      );
    });
  }

  static async suspendTenantTx(tenantId: string, actorUserId: string | undefined, tenantName: string): Promise<void> {
    await withTransaction(async (client) => {
      await client.query(`UPDATE tenants SET is_active = FALSE, updated_at = NOW() WHERE id = $1`, [tenantId]);
      await client.query(`UPDATE tenant_subscriptions SET status = 'SUSPENDED', updated_at = NOW() WHERE tenant_id = $1`, [tenantId]);
      await client.query(
        `INSERT INTO audit_logs (id, tenant_id, user_id, action, entity_type, entity_id, description, created_at)
         VALUES (gen_random_uuid()::text, $1, $2, 'UPDATE', 'Tenant', $1, $3, NOW())`,
        [tenantId, actorUserId, `Super Admin suspended organization "${tenantName}"`]
      );
    });
  }

  static async activateTenantTx(tenantId: string, actorUserId: string | undefined, tenantName: string): Promise<void> {
    await withTransaction(async (client) => {
      await client.query(`UPDATE tenants SET is_active = TRUE, updated_at = NOW() WHERE id = $1`, [tenantId]);
      await client.query(`UPDATE tenant_subscriptions SET status = 'ACTIVE', updated_at = NOW() WHERE tenant_id = $1`, [tenantId]);
      await client.query(
        `INSERT INTO audit_logs (id, tenant_id, user_id, action, entity_type, entity_id, description, created_at)
         VALUES (gen_random_uuid()::text, $1, $2, 'UPDATE', 'Tenant', $1, $3, NOW())`,
        [tenantId, actorUserId, `Super Admin activated organization "${tenantName}"`]
      );
    });
  }

  static async toggleWhitelistTx(
    tenantId: string,
    actorUserId: string | undefined,
    tenantName: string,
    newExemptStatus: boolean
  ): Promise<void> {
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE tenants SET subscription_exempt = $1, updated_at = NOW() WHERE id = $2`,
        [newExemptStatus, tenantId]
      );

      if (newExemptStatus) {
        await client.query(`UPDATE tenants SET is_active = TRUE, updated_at = NOW() WHERE id = $1`, [tenantId]);
        await client.query(
          `UPDATE tenant_subscriptions SET status = 'ACTIVE', updated_at = NOW() WHERE tenant_id = $1`,
          [tenantId]
        );
      }

      await client.query(
        `INSERT INTO audit_logs (id, tenant_id, user_id, action, entity_type, entity_id, description, created_at)
         VALUES (gen_random_uuid()::text, $1, $2, 'UPDATE', 'Tenant', $1, $3, NOW())`,
        [
          tenantId,
          actorUserId,
          newExemptStatus
            ? `Super Admin whitelisted organization "${tenantName}" from paying subscription fees (Complimentary Exemption).`
            : `Super Admin revoked subscription fee whitelist for organization "${tenantName}".`,
        ]
      );
    });
  }

  static async updateSubscriptionPackageTx(tenantId: string, planId: string, newPeriodEnd: Date): Promise<void> {
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE tenant_subscriptions 
         SET plan_id = $1, status = 'ACTIVE', current_period_end = $2, updated_at = NOW()
         WHERE tenant_id = $3`,
        [planId, newPeriodEnd, tenantId]
      );
      await client.query(
        `UPDATE tenants SET is_active = TRUE, updated_at = NOW() WHERE id = $1`,
        [tenantId]
      );
    });
  }
}
