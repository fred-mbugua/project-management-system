jest.mock('puppeteer-core', () => ({
  __esModule: true,
  default: { launch: jest.fn() },
}));
jest.mock('uuid', () => ({
  v4: () => '00000000-0000-4000-8000-000000000000',
}));

import fs from 'fs';
import path from 'path';
import { encryptSecret } from '../src/utils/crypto';
import PlatformPaymentSettingsModel, {
  PlatformPaymentSettings,
  toPublicPlatformPaymentConfig,
} from '../src/models/platformSettings.model';
import { TenantModel } from '../src/models/tenant.model';
import { InvoiceModel } from '../src/models/invoice.model';
import { PaymentModel } from '../src/models/payment.model';
import PlatformCollectionModel from '../src/models/platformCollection.model';
import {
  SettingsService,
  scrubPlatformCredentialsFromTenantView,
} from '../src/services/settings.service';
import { PaymentPortalService } from '../src/services/paymentPortal.service';
import { whatsappService } from '../src/services/whatsapp.service';
import { requireSuperAdmin } from '../src/middleware/rbac';
import { UserRole } from '../src/models/types';

function makeMockPlatformSettings(): PlatformPaymentSettings {
  return {
    id: 'default',
    mpesaEnabled: true,
    mpesaEnvironment: 'production',
    mpesaShortcode: '4814641',
    mpesaShortcodeType: 'PAYBILL',
    mpesaConsumerKey: 'PLAT_DARAJA_KEY_SECRET_123',
    mpesaConsumerSecret: 'PLAT_DARAJA_SECRET_456',
    mpesaPasskey: 'PLAT_DARAJA_PASSKEY_789',
    mpesaCallbackUrl: 'https://example.com/api/mpesa/callback',
    mpesaC2bEnabled: true,
    mpesaC2bEnvironment: 'production',
    mpesaC2bShortcodeType: 'PAYBILL',
    mpesaC2bShortcode: '4814641',
    mpesaC2bConsumerKey: 'PLAT_C2B_KEY_111',
    mpesaC2bConsumerSecret: 'PLAT_C2B_SECRET_222',
    mpesaC2bResponseType: 'Completed',
    mpesaC2bWebhookToken: 'plat_c2b_webhook_token_secret',
    mpesaC2bRegisteredAt: new Date(),
    cardEnabled: true,
    cardProvider: 'PAYSTACK',
    cardPublicKey: 'pk_live_platform_public_key',
    cardSecretKey: 'sk_live_platform_secret_key_999',
    paystackCurrency: 'KES',
    bankEnabled: true,
    bankName: 'Test Bank',
    bankAccountName: 'Platform Ltd',
    bankAccountNumber: '123456',
    bankInstructions: 'Pay here',
    manualPesaEnabled: true,
    paypalEnabled: true,
    paypalEnvironment: 'production',
    paypalBusinessEmail: 'billing@platform.test',
    paypalClientId: 'PAYPAL_PUBLIC_CLIENT_ID',
    paypalClientSecret: 'PAYPAL_TOP_SECRET_999',
    paypalCurrency: 'USD',
    paypalExchangeRate: 130,
    payPerDocEnabled: true,
    payPerInvoicePrice: 10,
    payPerQuotationPrice: 10,
    payPerInvoicePriceUsd: 0.1,
    payPerQuotationPriceUsd: 0.1,
    googleOauthEnabled: true,
    googleClientId: 'GOOGLE_CLIENT_ID',
    googleClientSecret: 'GOOGLE_TOP_SECRET_999',
    platformEmailEnabled: true,
    platformSmtpHost: 'smtp.platform.internal',
    platformSmtpPort: 587,
    platformSmtpSecure: false,
    platformSmtpUser: 'platform_smtp_user@platform.test',
    platformSmtpPassEnc: encryptSecret('PLAT_SMTP_PASSWORD_SECRET') || '',
    platformSmtpFromName: 'Platform',
    platformSmtpFromEmail: 'noreply@platform.test',
    platformWhatsappEnabled: true,
    platformWhatsappPhoneNumberId: '198497653345649',
    platformWhatsappBusinessAccountId: '211262218731223',
    platformWhatsappAccessTokenEnc: encryptSecret('EAAG_PLAT_WHATSAPP_TOKEN_SECRET') || '',
    platformWhatsappApiVersion: 'v21.0',
    platformWhatsappTemplateName: 'platform_invoice_reminder',
    platformWhatsappTemplateLang: 'en',
    platformWhatsappWebhookToken: 'a'.repeat(48),
    platformWhatsappVerifyTokenEnc: encryptSecret('wa_plat_' + 'b'.repeat(48)) || '',
    platformWhatsappAppSecretEnc: encryptSecret('PLAT_META_APP_SECRET_999') || '',
    platformWhatsappWebhookVerifiedAt: new Date(),
    platformWhatsappWebhookLastEventAt: null,
    payPerDocFreeEmails: 5,
    payPerDocFreeWhatsapp: 0,
    updatedAt: new Date(),
  };
}

describe('Platform Messaging & Payment Credential Isolation', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('toPublicPlatformPaymentConfig strips every payment and messaging secret', () => {
    const raw = makeMockPlatformSettings();
    const pub = toPublicPlatformPaymentConfig(raw);
    const serialized = JSON.stringify(pub);

    // Public checkout fields preserved
    expect(pub.mpesaShortcode).toBe('4814641');
    expect(pub.paypalClientId).toBe('PAYPAL_PUBLIC_CLIENT_ID');
    expect(pub.cardProvider).toBe('PAYSTACK');

    // Zero platform payment or messaging secrets present
    const forbiddenValues = [
      'PLAT_DARAJA_KEY_SECRET_123',
      'PLAT_DARAJA_SECRET_456',
      'PLAT_DARAJA_PASSKEY_789',
      'PLAT_C2B_KEY_111',
      'PLAT_C2B_SECRET_222',
      'plat_c2b_webhook_token_secret',
      'sk_live_platform_secret_key_999',
      'PAYPAL_TOP_SECRET_999',
      'GOOGLE_TOP_SECRET_999',
      'platform_smtp_user@platform.test',
      'PLAT_SMTP_PASSWORD_SECRET',
      '198497653345649',
      'EAAG_PLAT_WHATSAPP_TOKEN_SECRET',
      'PLAT_META_APP_SECRET_999',
      'a'.repeat(48),
      'wa_plat_',
    ];
    for (const secret of forbiddenValues) {
      expect(serialized).not.toContain(secret);
    }

    const forbiddenKeys = [
      'mpesaConsumerKey',
      'mpesaConsumerSecret',
      'mpesaPasskey',
      'mpesaC2bConsumerKey',
      'mpesaC2bConsumerSecret',
      'mpesaC2bWebhookToken',
      'cardSecretKey',
      'paypalClientSecret',
      'googleClientSecret',
      'platformSmtpPassEnc',
      'platformSmtpUser',
      'platformWhatsappAccessTokenEnc',
      'platformWhatsappAppSecretEnc',
      'platformWhatsappVerifyTokenEnc',
      'platformWhatsappWebhookToken',
      'platformWhatsappPhoneNumberId',
    ];
    for (const key of forbiddenKeys) {
      expect(Object.prototype.hasOwnProperty.call(pub, key)).toBe(false);
    }
  });

  test('scrubPlatformCredentialsFromTenantView strips leaked platform credentials while keeping tenant own credentials', () => {
    const platform = makeMockPlatformSettings();

    const pollutedTenant: any = {
      id: 'tenant-1',
      name: 'Polluted Tenant',
      darajaShortcode: '4814641',
      darajaConsumerKey: 'PLAT_DARAJA_KEY_SECRET_123',
      darajaConsumerSecret: 'PLAT_DARAJA_SECRET_456',
      darajaPasskey: 'PLAT_DARAJA_PASSKEY_789',
      darajaC2bConsumerKey: 'PLAT_C2B_KEY_111',
      darajaC2bConsumerSecret: 'PLAT_C2B_SECRET_222',
      cardPublicKey: 'pk_live_platform_public_key',
      cardSecretKey: 'sk_live_platform_secret_key_999',
      customSmtpPassEnc: encryptSecret('PLAT_SMTP_PASSWORD_SECRET'),
      whatsappPhoneNumberId: '198497653345649',
      whatsappBusinessAccountId: '211262218731223',
      whatsappAccessTokenEnc: encryptSecret('EAAG_PLAT_WHATSAPP_TOKEN_SECRET'),
      whatsappAppSecretEnc: encryptSecret('PLAT_META_APP_SECRET_999'),
    };

    const scrubbed = scrubPlatformCredentialsFromTenantView(pollutedTenant, platform);
    expect(scrubbed.safeTenant.darajaConsumerKey).toBeNull();
    expect(scrubbed.safeTenant.darajaConsumerSecret).toBeNull();
    expect(scrubbed.safeTenant.darajaPasskey).toBeNull();
    expect(scrubbed.safeTenant.darajaShortcode).toBeNull();
    expect(scrubbed.safeTenant.darajaC2bConsumerKey).toBeNull();
    expect(scrubbed.safeTenant.darajaC2bConsumerSecret).toBeNull();
    expect(scrubbed.safeTenant.cardSecretKey).toBeNull();
    expect(scrubbed.safeTenant.cardPublicKey).toBeNull();
    expect(scrubbed.savedCustomSmtpPass).toBe('');
    expect(scrubbed.savedCustomWhatsappToken).toBe('');
    expect(scrubbed.savedCustomWhatsappAppSecret).toBe('');
    expect(scrubbed.safeTenant.whatsappPhoneNumberId).toBeNull();
    expect(scrubbed.safeTenant.whatsappBusinessAccountId).toBeNull();
    expect(scrubbed.scrubbedFields.length).toBeGreaterThanOrEqual(10);

    // Tenant's own distinct credentials remain intact
    const cleanTenant: any = {
      id: 'tenant-2',
      name: 'Clean Tenant',
      darajaShortcode: '999888',
      darajaConsumerKey: 'TENANT_OWN_KEY',
      darajaConsumerSecret: 'TENANT_OWN_SECRET',
      darajaPasskey: 'TENANT_OWN_PASSKEY',
      cardSecretKey: 'sk_live_tenant_own_card',
      customSmtpPassEnc: encryptSecret('TENANT_OWN_SMTP_PASS'),
      whatsappPhoneNumberId: '555666777888999',
      whatsappAccessTokenEnc: encryptSecret('EAAG_TENANT_OWN_TOKEN'),
      whatsappAppSecretEnc: encryptSecret('TENANT_OWN_META_SECRET'),
    };
    const intact = scrubPlatformCredentialsFromTenantView(cleanTenant, platform);
    expect(intact.scrubbedFields).toEqual([]);
    expect(intact.safeTenant.darajaConsumerKey).toBe('TENANT_OWN_KEY');
    expect(intact.savedCustomSmtpPass).toBe('TENANT_OWN_SMTP_PASS');
    expect(intact.savedCustomWhatsappToken).toBe('EAAG_TENANT_OWN_TOKEN');
    expect(intact.savedCustomWhatsappAppSecret).toBe('TENANT_OWN_META_SECRET');
  });

  test('Super Admin updating /settings never writes payment or messaging credentials onto a tenant row', async () => {
    jest.spyOn(TenantModel, 'findById').mockResolvedValue({ id: 'tenant-1', logoUrl: null } as any);
    const updateSpy = jest.spyOn(TenantModel, 'update').mockResolvedValue({ id: 'tenant-1' } as any);

    await SettingsService.updateSettings({
      tenantId: 'tenant-1',
      isSuperAdmin: true,
      body: {
        name: 'Workspace Name',
        darajaConsumerKey: 'PLAT_DARAJA_KEY',
        darajaConsumerSecret: 'PLAT_DARAJA_SECRET',
        darajaPasskey: 'PLAT_PASSKEY',
        cardSecretKey: 'PLAT_CARD_SECRET',
        has_notification_settings: '1',
        whatsappProviderMode: 'TENANT_CUSTOM',
        whatsappAccessToken: 'PLAT_WA_TOKEN',
      },
    });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    const updateArg = updateSpy.mock.calls[0][1] as Record<string, any>;
    expect(updateArg.darajaConsumerKey).toBeUndefined();
    expect(updateArg.darajaConsumerSecret).toBeUndefined();
    expect(updateArg.darajaPasskey).toBeUndefined();
    expect(updateArg.cardSecretKey).toBeUndefined();
    expect(updateArg.whatsappAccessTokenEnc).toBeUndefined();
    expect(updateArg.whatsappProviderMode).toBeUndefined();
  });

  test('Tenant testing Platform WhatsApp mode never exposes raw platform Meta errors or credentials', async () => {
    jest.spyOn(TenantModel, 'findById').mockResolvedValue({ id: 'tenant-1', name: 'Acme' } as any);
    jest.spyOn(PlatformPaymentSettingsModel, 'getSettings').mockResolvedValue(makeMockPlatformSettings());
    jest.spyOn(whatsappService, 'testConnection').mockResolvedValue({
      success: false,
      message: 'Meta API verification failed: Invalid OAuth token for 198497653345649',
    });

    const result = await SettingsService.testTenantWhatsappConfig('tenant-1', {
      whatsappProviderMode: 'PLATFORM',
    });
    expect(result.success).toBe(false);
    expect(result.message).not.toContain('198497653345649');
    expect(result.message).not.toContain('OAuth');
  });

  test('Public PaymentPortalService strips tenant gateway secrets from rendered invoice object', async () => {
    jest.spyOn(InvoiceModel, 'findByPublicTokenWithDetails').mockResolvedValue({
      id: 'inv-1',
      invoice_number: 'INV-001',
      requires_doc_payment: false,
      daraja_shortcode: '4814641',
      daraja_consumer_key: 'SECRET_KEY',
      daraja_consumer_secret: 'SECRET_VAL',
      daraja_passkey: 'SECRET_PASSKEY',
      daraja_c2b_consumer_key: 'C2B_KEY',
      daraja_c2b_consumer_secret: 'C2B_SECRET',
      daraja_c2b_webhook_token: 'C2B_TOKEN',
      card_secret_key: 'CARD_SECRET',
    } as any);
    jest.spyOn(InvoiceModel, 'findItemsByInvoiceId').mockResolvedValue([]);
    jest.spyOn(PaymentModel, 'findLatestCompletedByInvoice').mockResolvedValue(null);
    jest.spyOn(PaymentModel, 'findCompletedByInvoice').mockResolvedValue([]);
    // Tenant collects through the platform's accounts: the page learns only that the channels are on.
    jest.spyOn(PlatformPaymentSettingsModel, 'getSettings').mockResolvedValue(makeMockPlatformSettings());
    jest.spyOn(PlatformCollectionModel, 'getTenantGatewayConfig').mockResolvedValue({
      tenantId: 't-1',
      tenantName: 'Tenant',
      tenantSlug: 'tenant',
      cardSource: 'PLATFORM',
      stkSource: 'PLATFORM',
      paystackWebhookToken: null,
      grants: new Set(['CARD', 'MPESA_STK'] as const),
    } as any);

    const data = await PaymentPortalService.getPortalPageData('tok-123');
    expect(data).not.toBeNull();
    expect(data!.portalChannels).toEqual({ card: true, stk: true, stkEnv: 'live' });
    const serialized = JSON.stringify(data);
    for (const platformSecret of ['sk_live_platform_secret_key_999', 'PLAT_DARAJA_SECRET_456', 'PLAT_DARAJA_PASSKEY_789', 'PLAT_DARAJA_KEY_SECRET_123']) {
      expect(serialized).not.toContain(platformSecret);
    }
    expect(data!.invoice.daraja_shortcode).toBe('4814641');
    expect((data!.invoice as any).daraja_consumer_key).toBeUndefined();
    expect((data!.invoice as any).daraja_consumer_secret).toBeUndefined();
    expect((data!.invoice as any).daraja_passkey).toBeUndefined();
    expect((data!.invoice as any).daraja_c2b_consumer_secret).toBeUndefined();
    expect((data!.invoice as any).card_secret_key).toBeUndefined();
  });

  test('requireSuperAdmin blocks all non-Super-Admin roles with 403 and admin routes guard everything', () => {
    const nonAdminRoles = [
      UserRole.TENANT_OWNER,
      UserRole.PROJECT_MANAGER,
      UserRole.ACCOUNTANT,
      UserRole.TEAM_MEMBER,
      UserRole.CLIENT_PORTAL,
    ];

    for (const role of nonAdminRoles) {
      const next = jest.fn();
      const render = jest.fn();
      const status = jest.fn().mockReturnValue({ render });
      requireSuperAdmin(
        { user: { id: 'u1', role }, path: '/payment-settings' } as any,
        { status } as any,
        next
      );
      expect(next).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith(403);
    }

    const ROOT = process.cwd();
    const adminRoutesSrc = fs.readFileSync(path.join(ROOT, 'src/routes/admin.routes.ts'), 'utf8');
    expect(adminRoutesSrc).toContain('router.use(requireAuth, requireSuperAdmin);');

    const subCtrlSrc = fs.readFileSync(path.join(ROOT, 'src/controllers/SubscriptionController.ts'), 'utf8');
    expect(subCtrlSrc).not.toContain('appConfig');

    const settingsView = fs.readFileSync(path.join(ROOT, 'src/views/pages/settings/index.ejs'), 'utf8');
    expect(settingsView).toContain('id="platform-payment-gateways-notice"');
    expect(settingsView).not.toMatch(/<style\b|\bstyle\s*=|\bon[a-z]+\s*=|javascript:/i);
  });
});
