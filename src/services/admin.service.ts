// ══════════════════════════════════════════════════════════════════════
// Super Admin Platform Management Service
// ══════════════════════════════════════════════════════════════════════

import axios from 'axios';
import bcrypt from 'bcryptjs';
import {
  TenantModel,
  UserModel,
  SubscriptionModel,
  AuditLogModel,
  SubscriptionTier,
  AuditAction,
} from '../models';
import subscriptionBillingService from './subscriptionBilling.service';
import PlatformPaymentSettingsModel, { isPlaceholderCredential } from '../models/platformSettings.model';
import { NotificationModel, getCurrentUsageMonth } from '../models/notification.model';
import { emailService } from './email.service';
import { whatsappService } from './whatsapp.service';
import {
  ensurePlatformWhatsappWebhookCredentials,
  rotatePlatformWhatsappWebhookCredentials,
} from './whatsappWebhook.service';
import { encryptSecret, decryptSecret } from '../utils/crypto';
import logger from '../utils/logger';

const adminLogger = logger.child('AdminService');

function isChecked(val: any): boolean {
  return val === 'on' || val === '1' || val === 'true' || val === true;
}

function normalizeMonthlyPrice(price: number, frequency: string, intervalMonths: number): number {
  if (frequency === 'QUARTERLY') return price / 3;
  if (frequency === 'BIANNUAL') return price / 6;
  if (frequency === 'ANNUAL') return price / 12;
  if (frequency === 'CUSTOM' && intervalMonths > 0) return price / intervalMonths;
  return price;
}

export class AdminService {
  static async listTenants(params: {
    search?: string;
    startDate?: string;
    endDate?: string;
    limit: number;
    offset: number;
  }) {
    const [paginated, plans] = await Promise.all([
      TenantModel.findPaginatedAdmin(params),
      SubscriptionModel.findAllActivePlansRaw(),
    ]);
    return { tenants: paginated.rows, total: paginated.total, plans };
  }

  static async getActivePlansRaw() {
    return SubscriptionModel.findAllActivePlansRaw();
  }

  static async createTenant(
    body: Record<string, any>,
    actorUserId?: string
  ): Promise<{ success: boolean; error?: string; companyName?: string }> {
    const {
      companyName,
      email,
      phone,
      address,
      city,
      kraPin,
      planId,
      ownerFirstName,
      ownerLastName,
      ownerEmail,
      ownerPassword,
    } = body;

    if (!companyName || !email || !ownerEmail || !ownerPassword) {
      return {
        success: false,
        error: 'Company name, organization email, owner email, and password are required.',
      };
    }

    const existingUser = await UserModel.findByEmail(ownerEmail);
    if (existingUser) {
      return { success: false, error: 'A user with this owner email already exists.' };
    }

    const slug = companyName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const existingTenant = await TenantModel.findBySlug(slug);
    const finalSlug = existingTenant ? `${slug}-${Date.now().toString(36)}` : slug;
    const passwordHash = await bcrypt.hash(ownerPassword, 12);

    await TenantModel.createByAdminTx({
      companyName,
      slug: finalSlug,
      email,
      phone: phone || null,
      address: address || null,
      city: city || null,
      kraPin: kraPin || null,
      ownerEmail,
      ownerPasswordHash: passwordHash,
      ownerFirstName: ownerFirstName || 'Organization',
      ownerLastName: ownerLastName || 'Owner',
      planId,
      actorUserId,
    });

    return { success: true, companyName };
  }

  static async listPlansWithActiveCounts() {
    return SubscriptionModel.findAllPlansWithActiveCounts();
  }

  static async createPlan(
    body: Record<string, any>,
    actorUserId?: string
  ): Promise<{ success: boolean; error?: string; name?: string }> {
    const {
      name,
      tier,
      price,
      priceUsd,
      frequency,
      intervalMonths,
      annualPrice,
      maxUsers,
      maxProjects,
      maxStorageMb,
      freePlatformEmailsPerMonth,
      freePlatformWhatsappPerMonth,
      description,
    } = body;

    if (!name || !String(name).trim() || price === undefined || price === '') {
      return { success: false, error: 'Plan name and price are required.' };
    }

    const parsedPrice = parseFloat(price) || 0;
    const rawUsd = priceUsd !== undefined && String(priceUsd).trim() !== '' ? parseFloat(String(priceUsd)) : NaN;
    const parsedPriceUsd = Number.isFinite(rawUsd) && rawUsd > 0 ? Math.round(rawUsd * 100) / 100 : null;
    const parsedInterval = parseInt(intervalMonths, 10) || 1;
    const planFrequency = frequency || 'MONTHLY';
    const monthlyPrice = normalizeMonthlyPrice(parsedPrice, planFrequency, parsedInterval);
    const planTier =
      tier && Object.values(SubscriptionTier).includes(tier) ? tier : SubscriptionTier.STARTER;

    await SubscriptionModel.createPlan({
      name: String(name).trim(),
      tier: planTier,
      monthlyPrice,
      annualPrice: parseFloat(annualPrice) || monthlyPrice * 12 * 0.85,
      price: parsedPrice,
      priceUsd: parsedPriceUsd,
      frequency: planFrequency,
      intervalMonths: parsedInterval,
      description: description ? String(description).trim() : undefined,
      maxUsers: parseInt(maxUsers, 10) || 5,
      maxProjects: parseInt(maxProjects, 10) || 10,
      maxStorageMb: parseInt(maxStorageMb, 10) || 1000,
      freePlatformEmailsPerMonth:
        freePlatformEmailsPerMonth !== undefined && freePlatformEmailsPerMonth !== ''
          ? Math.max(0, parseInt(freePlatformEmailsPerMonth, 10) || 0)
          : 50,
      freePlatformWhatsappPerMonth:
        freePlatformWhatsappPerMonth !== undefined && freePlatformWhatsappPerMonth !== ''
          ? Math.max(0, parseInt(freePlatformWhatsappPerMonth, 10) || 0)
          : 20,
      isActive: true,
    });

    await AuditLogModel.create({
      userId: actorUserId,
      action: AuditAction.CREATE,
      entityType: 'SubscriptionPlan',
      description: `Created subscription plan "${String(name).trim()}" (${planFrequency} - KES ${parsedPrice.toLocaleString()})`,
    });

    return { success: true, name: String(name).trim() };
  }

  static async updatePlan(
    planId: string,
    body: Record<string, any>,
    actorUserId?: string
  ): Promise<{ success: boolean; error?: string; name?: string }> {
    const {
      name,
      tier,
      price,
      priceUsd,
      frequency,
      intervalMonths,
      annualPrice,
      maxUsers,
      maxProjects,
      maxStorageMb,
      freePlatformEmailsPerMonth,
      freePlatformWhatsappPerMonth,
      description,
    } = body;

    if (!name || !String(name).trim() || price === undefined || price === '') {
      return { success: false, error: 'Plan name and price are required.' };
    }

    const parsedPrice = parseFloat(price) || 0;
    const hasPriceUsdField = Object.prototype.hasOwnProperty.call(body, 'priceUsd');
    const rawUsd = hasPriceUsdField && String(priceUsd).trim() !== '' ? parseFloat(String(priceUsd)) : NaN;
    const parsedPriceUsd = Number.isFinite(rawUsd) && rawUsd > 0 ? Math.round(rawUsd * 100) / 100 : null;
    const parsedInterval = parseInt(intervalMonths, 10) || 1;
    const planFrequency = frequency || 'MONTHLY';
    const monthlyPrice = normalizeMonthlyPrice(parsedPrice, planFrequency, parsedInterval);
    const calculatedAnnualPrice = parseFloat(annualPrice) || monthlyPrice * 12 * 0.85;
    const planTier = tier && Object.values(SubscriptionTier).includes(tier) ? tier : null;

    await SubscriptionModel.updatePlan(planId, {
      name: String(name).trim() || null,
      tier: planTier,
      price: parsedPrice,
      priceUsd: parsedPriceUsd,
      hasPriceUsdField,
      monthlyPrice,
      annualPrice: calculatedAnnualPrice,
      frequency: planFrequency || null,
      intervalMonths: parsedInterval,
      maxUsers: maxUsers ? parseInt(maxUsers, 10) : null,
      maxProjects: maxProjects ? parseInt(maxProjects, 10) : null,
      maxStorageMb: maxStorageMb ? parseInt(maxStorageMb, 10) : null,
      freePlatformEmailsPerMonth:
        freePlatformEmailsPerMonth !== undefined && freePlatformEmailsPerMonth !== ''
          ? Math.max(0, parseInt(freePlatformEmailsPerMonth, 10) || 0)
          : null,
      freePlatformWhatsappPerMonth:
        freePlatformWhatsappPerMonth !== undefined && freePlatformWhatsappPerMonth !== ''
          ? Math.max(0, parseInt(freePlatformWhatsappPerMonth, 10) || 0)
          : null,
      description: description ? String(description).trim() : null,
    });

    await AuditLogModel.create({
      userId: actorUserId,
      action: AuditAction.UPDATE,
      entityType: 'SubscriptionPlan',
      entityId: planId,
      description: `Updated subscription plan "${String(name).trim()}" (${planFrequency} - KES ${parsedPrice.toLocaleString()})`,
    });

    return { success: true, name: String(name).trim() };
  }

  static async togglePlanStatus(planId: string): Promise<void> {
    await SubscriptionModel.togglePlanActive(planId);
  }

  static async suspendTenant(
    tenantId: string,
    actorUserId?: string
  ): Promise<{ success: boolean; error?: string; tenantName?: string }> {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) return { success: false, error: 'Organization not found.' };

    await TenantModel.suspendTenantTx(tenantId, actorUserId, tenant.name);
    return { success: true, tenantName: tenant.name };
  }

  static async activateTenant(
    tenantId: string,
    actorUserId?: string
  ): Promise<{ success: boolean; error?: string; tenantName?: string }> {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) return { success: false, error: 'Organization not found.' };

    await TenantModel.activateTenantTx(tenantId, actorUserId, tenant.name);
    return { success: true, tenantName: tenant.name };
  }

  static async toggleTenantWhitelist(
    tenantId: string,
    actorUserId?: string
  ): Promise<{ success: boolean; error?: string; tenantName?: string; newExemptStatus?: boolean }> {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) return { success: false, error: 'Organization not found.' };

    const newExemptStatus = !Boolean(tenant.subscriptionExempt);
    await TenantModel.toggleWhitelistTx(tenantId, actorUserId, tenant.name, newExemptStatus);
    return { success: true, tenantName: tenant.name, newExemptStatus };
  }

  static async updateTenantSubscription(
    tenantId: string,
    body: Record<string, any>
  ): Promise<{ success: boolean; error?: string }> {
    const { planId, extendMonths } = body;
    if (!planId) return { success: false, error: 'Plan selection is required.' };

    const months = parseInt(extendMonths, 10) || 1;
    const newEnd = new Date();
    newEnd.setMonth(newEnd.getMonth() + months);

    await TenantModel.updateSubscriptionPackageTx(tenantId, planId, newEnd);
    return { success: true };
  }

  static async runSubscriptionScan() {
    const remindersResult = await subscriptionBillingService.checkAndSendExpiringReminders();
    const expirationResult = await subscriptionBillingService.checkAndEnforceExpiredSubscriptions();
    return { remindersResult, expirationResult };
  }

  static async getPaymentSettings() {
    return PlatformPaymentSettingsModel.getSettings();
  }

  static async updatePaymentSettings(body: Record<string, any>): Promise<{
    warning?: string;
  }> {
    const {
      mpesaEnabled,
      mpesaEnvironment,
      mpesaShortcode,
      mpesaShortcodeType,
      mpesaConsumerKey,
      mpesaConsumerSecret,
      mpesaPasskey,
      cardEnabled,
      cardProvider,
      cardPublicKey,
      cardSecretKey,
      bankEnabled,
      bankName,
      bankAccountName,
      bankAccountNumber,
      bankInstructions,
      manualPesaEnabled,
      mpesaC2bEnabled,
      mpesaC2bShortcode,
      mpesaC2bConsumerKey,
      mpesaC2bConsumerSecret,
      mpesaC2bResponseType,
      mpesaC2bMarkRegistered,
    } = body;

    const isPaypalEnabled = isChecked(body.paypalEnabled);
    const paypalEnv: 'sandbox' | 'production' =
      body.paypalEnvironment === 'production' ? 'production' : 'sandbox';
    const cleanPaypalClientId = body.paypalClientId ? String(body.paypalClientId).trim() : '';
    const cleanPaypalClientSecret = body.paypalClientSecret ? String(body.paypalClientSecret).trim() : '';

    const payPerDocEnabled = isChecked(body.payPerDocEnabled);
    const parsedInvoicePrice = parseFloat(body.payPerInvoicePrice);
    const parsedQuotationPrice = parseFloat(body.payPerQuotationPrice);
    const payPerInvoicePrice =
      Number.isFinite(parsedInvoicePrice) && parsedInvoicePrice >= 1
        ? Math.round(parsedInvoicePrice * 100) / 100
        : 10.0;
    const payPerQuotationPrice =
      Number.isFinite(parsedQuotationPrice) && parsedQuotationPrice >= 1
        ? Math.round(parsedQuotationPrice * 100) / 100
        : 10.0;
    const parsedInvPriceUsd =
      body.payPerInvoicePriceUsd !== undefined && String(body.payPerInvoicePriceUsd).trim() !== ''
        ? parseFloat(String(body.payPerInvoicePriceUsd))
        : NaN;
    const payPerInvoicePriceUsd =
      Number.isFinite(parsedInvPriceUsd) && parsedInvPriceUsd > 0
        ? Math.round(parsedInvPriceUsd * 100) / 100
        : null;
    const parsedQuoPriceUsd =
      body.payPerQuotationPriceUsd !== undefined && String(body.payPerQuotationPriceUsd).trim() !== ''
        ? parseFloat(String(body.payPerQuotationPriceUsd))
        : NaN;
    const payPerQuotationPriceUsd =
      Number.isFinite(parsedQuoPriceUsd) && parsedQuoPriceUsd > 0
        ? Math.round(parsedQuoPriceUsd * 100) / 100
        : null;

    const googleOauthEnabled = isChecked(body.googleOauthEnabled);
    const cleanGoogleClientId = body.googleClientId ? String(body.googleClientId).trim() : '';
    const cleanGoogleClientSecret = body.googleClientSecret ? String(body.googleClientSecret).trim() : '';

    const existingSettings = await PlatformPaymentSettingsModel.getSettings();

    const c2bEnabledBool = isChecked(mpesaC2bEnabled);
    const c2bMarkRegBool = isChecked(mpesaC2bMarkRegistered);
    const nextC2bRegisteredAt = c2bEnabledBool
      ? (c2bMarkRegBool ? (existingSettings.mpesaC2bRegisteredAt || new Date()) : null)
      : existingSettings.mpesaC2bRegisteredAt;

    const rawC2bEnv = String(body.mpesaC2bEnvironment || '').trim().toLowerCase();
    const cleanC2bEnv: '' | 'sandbox' | 'production' =
      rawC2bEnv === 'sandbox' || rawC2bEnv === 'production' ? rawC2bEnv : '';
    const rawC2bType = String(body.mpesaC2bShortcodeType || '').trim().toUpperCase();
    const cleanC2bType: '' | 'PAYBILL' | 'TILL' =
      rawC2bType === 'PAYBILL' || rawC2bType === 'TILL' ? rawC2bType : '';

    await PlatformPaymentSettingsModel.updateSettings({
      mpesaEnabled: isChecked(mpesaEnabled),
      mpesaEnvironment: mpesaEnvironment || 'production',
      mpesaShortcode: mpesaShortcode || '4814641',
      mpesaShortcodeType: mpesaShortcodeType || 'PAYBILL',
      mpesaConsumerKey: mpesaConsumerKey ? String(mpesaConsumerKey).trim() : existingSettings.mpesaConsumerKey,
      mpesaConsumerSecret: mpesaConsumerSecret ? String(mpesaConsumerSecret).trim() : existingSettings.mpesaConsumerSecret,
      mpesaPasskey: mpesaPasskey ? String(mpesaPasskey).trim() : existingSettings.mpesaPasskey,
      mpesaC2bEnabled: c2bEnabledBool,
      mpesaC2bEnvironment: cleanC2bEnv,
      mpesaC2bShortcodeType: cleanC2bType,
      mpesaC2bShortcode: typeof mpesaC2bShortcode === 'string' ? mpesaC2bShortcode.trim() : existingSettings.mpesaC2bShortcode,
      mpesaC2bConsumerKey: typeof mpesaC2bConsumerKey === 'string' ? mpesaC2bConsumerKey.trim() : existingSettings.mpesaC2bConsumerKey,
      mpesaC2bConsumerSecret:
        typeof mpesaC2bConsumerSecret === 'string' && mpesaC2bConsumerSecret.trim()
          ? mpesaC2bConsumerSecret.trim()
          : (typeof mpesaC2bConsumerKey === 'string' && !mpesaC2bConsumerKey.trim() ? '' : existingSettings.mpesaC2bConsumerSecret),
      mpesaC2bResponseType: mpesaC2bResponseType === 'Cancelled' ? 'Cancelled' : 'Completed',
      mpesaC2bRegisteredAt: nextC2bRegisteredAt,
      cardEnabled: isChecked(cardEnabled),
      cardProvider: cardProvider || 'PAYSTACK',
      cardPublicKey: cardPublicKey ? String(cardPublicKey).trim() : '',
      cardSecretKey:
        cardSecretKey && String(cardSecretKey).trim()
          ? String(cardSecretKey).trim()
          : existingSettings.cardSecretKey,
      paystackCurrency: ['KES', 'USD', 'NGN', 'GHS', 'ZAR'].includes(String(body.paystackCurrency || '').trim().toUpperCase())
        ? String(body.paystackCurrency).trim().toUpperCase()
        : existingSettings.paystackCurrency || 'KES',
      bankEnabled: isChecked(bankEnabled),
      bankName: bankName ? String(bankName).trim() : '',
      bankAccountName: bankAccountName ? String(bankAccountName).trim() : '',
      bankAccountNumber: bankAccountNumber ? String(bankAccountNumber).trim() : '',
      bankInstructions: bankInstructions ? String(bankInstructions).trim() : '',
      manualPesaEnabled: c2bEnabledBool && Boolean(nextC2bRegisteredAt),
      paypalEnabled: isPaypalEnabled,
      paypalEnvironment: paypalEnv,
      paypalBusinessEmail: body.paypalBusinessEmail ? String(body.paypalBusinessEmail).trim() : '',
      paypalClientId: cleanPaypalClientId,
      paypalClientSecret: cleanPaypalClientSecret,
      paypalCurrency: body.paypalCurrency ? String(body.paypalCurrency).trim().toUpperCase() : 'USD',
      paypalExchangeRate: parseFloat(body.paypalExchangeRate) || 130.0,
      payPerDocEnabled,
      payPerInvoicePrice,
      payPerQuotationPrice,
      payPerInvoicePriceUsd,
      payPerQuotationPriceUsd,
      googleOauthEnabled,
      googleClientId: cleanGoogleClientId || existingSettings.googleClientId,
      googleClientSecret: cleanGoogleClientSecret || existingSettings.googleClientSecret,
    });

    if (
      isPaypalEnabled &&
      !isPlaceholderCredential(cleanPaypalClientId) &&
      !isPlaceholderCredential(cleanPaypalClientSecret)
    ) {
      try {
        const baseUrl =
          paypalEnv === 'production' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
        const auth = Buffer.from(`${cleanPaypalClientId}:${cleanPaypalClientSecret}`).toString('base64');
        await axios.post(`${baseUrl}/v1/oauth2/token`, 'grant_type=client_credentials', {
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          timeout: 8000,
        });
      } catch (ppErr: any) {
        if (ppErr?.response?.status === 401 || ppErr?.response?.data?.error === 'invalid_client') {
          adminLogger.warn('Saved PayPal credentials failed OAuth verification for selected environment', {
            environment: paypalEnv,
            clientIdPrefix: cleanPaypalClientId.slice(0, 8),
          });
          return {
            warning: `Settings saved, but PayPal rejected the Client ID/Secret for the "${paypalEnv}" environment (invalid_client). Please confirm your credentials match ${paypalEnv === 'production' ? 'Live' : 'Sandbox'} mode.`,
          };
        }
      }
    }

    return {};
  }

  static async getNotificationSettingsViewData() {
    const usageMonth = getCurrentUsageMonth();
    const [settings, tenantUsage, platformWhatsappWebhook] = await Promise.all([
      PlatformPaymentSettingsModel.getSettings(),
      NotificationModel.getAdminMonthlyPlatformUsage(usageMonth),
      ensurePlatformWhatsappWebhookCredentials(),
    ]);
    return {
      settings,
      usageMonth,
      tenantUsage,
      platformWhatsappWebhook,
      hasSavedSmtpPass: Boolean(settings.platformSmtpPassEnc),
      hasSavedWhatsappToken: Boolean(settings.platformWhatsappAccessTokenEnc),
      hasSavedWhatsappAppSecret: Boolean(settings.platformWhatsappAppSecretEnc),
      savedPlatformSmtpPass: decryptSecret(settings.platformSmtpPassEnc) || '',
      savedPlatformWhatsappToken: decryptSecret(settings.platformWhatsappAccessTokenEnc) || '',
      savedPlatformWhatsappAppSecret: decryptSecret(settings.platformWhatsappAppSecretEnc) || '',
    };
  }

  static async rotatePlatformWhatsappWebhook() {
    const rotated = await rotatePlatformWhatsappWebhookCredentials();
    return {
      success: true,
      callbackUrl: rotated.callbackUrl,
      verifyToken: rotated.verifyToken,
      message: 'Generated new Platform WhatsApp Webhook URL and Verify Token. Update them in Meta Developers and click Verify and save.',
    };
  }

  static async updateNotificationSettings(body: Record<string, any>): Promise<void> {
    const existing = await PlatformPaymentSettingsModel.getSettings();

    const newSmtpPassRaw = typeof body.platformSmtpPass === 'string' ? body.platformSmtpPass.trim() : '';
    const newWaTokenRaw = typeof body.platformWhatsappAccessToken === 'string' ? body.platformWhatsappAccessToken.trim() : '';
    const newWaAppSecretRaw = typeof body.platformWhatsappAppSecret === 'string' ? body.platformWhatsappAppSecret.trim() : '';

    const smtpPassEnc = newSmtpPassRaw
      ? (encryptSecret(newSmtpPassRaw) || existing.platformSmtpPassEnc)
      : existing.platformSmtpPassEnc;

    const waTokenEnc = newWaTokenRaw
      ? (encryptSecret(newWaTokenRaw) || existing.platformWhatsappAccessTokenEnc)
      : existing.platformWhatsappAccessTokenEnc;

    const waAppSecretEnc = newWaAppSecretRaw
      ? (encryptSecret(newWaAppSecretRaw) || existing.platformWhatsappAppSecretEnc)
      : existing.platformWhatsappAppSecretEnc;

    const smtpPort = parseInt(String(body.platformSmtpPort || '587'), 10);
    const payPerDocEmails =
      body.payPerDocFreeEmails !== undefined
        ? parseInt(String(body.payPerDocFreeEmails), 10)
        : existing.payPerDocFreeEmails;
    const payPerDocWa =
      body.payPerDocFreeWhatsapp !== undefined
        ? parseInt(String(body.payPerDocFreeWhatsapp), 10)
        : existing.payPerDocFreeWhatsapp;

    await PlatformPaymentSettingsModel.updateSettings({
      platformEmailEnabled: isChecked(body.platformEmailEnabled),
      platformSmtpHost: typeof body.platformSmtpHost === 'string' ? body.platformSmtpHost.trim() : existing.platformSmtpHost,
      platformSmtpPort: Number.isFinite(smtpPort) && smtpPort > 0 && smtpPort <= 65535 ? smtpPort : 587,
      platformSmtpSecure: isChecked(body.platformSmtpSecure),
      platformSmtpUser: typeof body.platformSmtpUser === 'string' ? body.platformSmtpUser.trim() : existing.platformSmtpUser,
      platformSmtpPassEnc: smtpPassEnc,
      platformSmtpFromName: typeof body.platformSmtpFromName === 'string' ? body.platformSmtpFromName.trim() : existing.platformSmtpFromName,
      platformSmtpFromEmail: typeof body.platformSmtpFromEmail === 'string' ? body.platformSmtpFromEmail.trim() : existing.platformSmtpFromEmail,
      platformWhatsappEnabled: isChecked(body.platformWhatsappEnabled),
      platformWhatsappPhoneNumberId: typeof body.platformWhatsappPhoneNumberId === 'string' ? body.platformWhatsappPhoneNumberId.trim() : existing.platformWhatsappPhoneNumberId,
      platformWhatsappBusinessAccountId: typeof body.platformWhatsappBusinessAccountId === 'string' ? body.platformWhatsappBusinessAccountId.trim() : existing.platformWhatsappBusinessAccountId,
      platformWhatsappAccessTokenEnc: waTokenEnc,
      platformWhatsappAppSecretEnc: waAppSecretEnc,
      platformWhatsappApiVersion: typeof body.platformWhatsappApiVersion === 'string' && body.platformWhatsappApiVersion.trim()
        ? body.platformWhatsappApiVersion.trim()
        : 'v21.0',
      platformWhatsappTemplateName: typeof body.platformWhatsappTemplateName === 'string' ? body.platformWhatsappTemplateName.trim() : '',
      platformWhatsappTemplateLang: typeof body.platformWhatsappTemplateLang === 'string' && body.platformWhatsappTemplateLang.trim()
        ? body.platformWhatsappTemplateLang.trim()
        : 'en',
      payPerDocFreeEmails: Number.isFinite(payPerDocEmails) && payPerDocEmails >= 0 ? payPerDocEmails : 5,
      payPerDocFreeWhatsapp: Number.isFinite(payPerDocWa) && payPerDocWa >= 0 ? payPerDocWa : 0,
    });
  }

  static async testPlatformSmtp(body: Record<string, any>) {
    const existing = await PlatformPaymentSettingsModel.getSettings();
    const pass =
      (typeof body.platformSmtpPass === 'string' && body.platformSmtpPass.trim()) ||
      decryptSecret(existing.platformSmtpPassEnc) ||
      (process.env.SMTP_PASS || '').trim();

    return emailService.testSmtpConnection(
      {
        host: String(body.platformSmtpHost || existing.platformSmtpHost || process.env.SMTP_HOST || '').trim(),
        port: parseInt(String(body.platformSmtpPort || existing.platformSmtpPort || 587), 10) || 587,
        secure: isChecked(body.platformSmtpSecure),
        user: String(body.platformSmtpUser || existing.platformSmtpUser || process.env.SMTP_USER || '').trim(),
        pass,
        fromName: String(body.platformSmtpFromName || existing.platformSmtpFromName || '').trim(),
        fromEmail: String(body.platformSmtpFromEmail || existing.platformSmtpFromEmail || '').trim(),
      },
      typeof body.testEmail === 'string' ? body.testEmail.trim() : undefined
    );
  }

  static async testPlatformWhatsapp(body: Record<string, any>) {
    const existing = await PlatformPaymentSettingsModel.getSettings();
    const token =
      (typeof body.platformWhatsappAccessToken === 'string' && body.platformWhatsappAccessToken.trim()) ||
      decryptSecret(existing.platformWhatsappAccessTokenEnc) ||
      '';

    return whatsappService.testConnection({
      phoneNumberId: String(body.platformWhatsappPhoneNumberId || existing.platformWhatsappPhoneNumberId || '').trim(),
      accessToken: token,
      apiVersion: String(body.platformWhatsappApiVersion || existing.platformWhatsappApiVersion || 'v21.0').trim(),
      testPhone: typeof body.testPhone === 'string' ? body.testPhone.trim() : undefined,
      senderLabel: 'Platform Admin Test',
      isPlatformMode: true,
      templateName: String(body.platformWhatsappTemplateName || existing.platformWhatsappTemplateName || '').trim() || undefined,
      templateLang: String(body.platformWhatsappTemplateLang || existing.platformWhatsappTemplateLang || 'en').trim(),
    });
  }
}

export default AdminService;
