// ══════════════════════════════════════════════════════════════════════
// Subscription & Workspace Billing Service
// Handles subscription dashboard, renewal invoicing, Daraja STK, PayPal Orders, and cancellations
// ══════════════════════════════════════════════════════════════════════

import axios from 'axios';
import { TenantModel } from '../models/tenant.model';
import { SubscriptionModel } from '../models/subscription.model';
import { TenantCardModel } from '../models/tenantCard.model';
import PlatformPaymentSettingsModel, {
  PlatformPaymentSettings,
  isPlaceholderCredential,
  normalizePaypalEnvironment,
  toPublicPlatformPaymentConfig,
} from '../models/platformSettings.model';
import {
  isPaystackConfigured,
  getVerificationHoldAmount,
} from './paystackBilling.service';
import emailService from './email.service';
import storageService from './storage.service';
import { NotificationQuotaService } from './notificationQuota.service';
import appConfig from '../config/app';
import logger from '../utils/logger';
import { formatKES } from '../utils/taxCalculator';
import { resolveUsdPrice, resolveSubscriptionInvoiceUsd } from '../utils/pricingCurrency';
import { formatMpesaAccountReference, formatMpesaTransactionDesc } from '../utils/mpesa';
import { simulatedPaymentsAllowed } from '../utils/paymentSimulation';
import {
  isPlatformC2bConfigured,
  getEffectivePlatformC2bShortcode,
  getEffectivePlatformC2bShortcodeType,
  reconcilePlatformC2bForSubscription,
  queryPlatformSubscriptionStkIfPending,
} from './platformMpesaC2b.service';

const subLogger = logger.child('SubscriptionService');

const PAYPAL_ORDER_ID_REGEX = /^[A-Za-z0-9_-]{5,64}$/;

export class PayPalClientAuthError extends Error {
  public readonly environment: 'sandbox' | 'production';
  constructor(environment: 'sandbox' | 'production', message: string) {
    super(message);
    this.name = 'PayPalClientAuthError';
    this.environment = environment;
  }
}

interface CachedPaypalToken {
  accessToken: string;
  expiresAt: number;
}

export class SubscriptionService {
  private paypalTokenCache = new Map<string, CachedPaypalToken>();

  private getPaypalBaseUrl(environment: 'sandbox' | 'production'): string {
    return environment === 'production'
      ? 'https://api-m.paypal.com'
      : 'https://api-m.sandbox.paypal.com';
  }

  private getConfiguredPaypalCredentials(settings: PlatformPaymentSettings): {
    environment: 'sandbox' | 'production';
    baseUrl: string;
    clientId: string;
    clientSecret: string;
  } | null {
    const clientId = (settings.paypalClientId || '').trim();
    const clientSecret = (settings.paypalClientSecret || '').trim();
    if (isPlaceholderCredential(clientId) || isPlaceholderCredential(clientSecret)) {
      return null;
    }
    const environment = normalizePaypalEnvironment(settings.paypalEnvironment);
    return {
      environment,
      baseUrl: this.getPaypalBaseUrl(environment),
      clientId,
      clientSecret,
    };
  }

  private async getPaypalAccessToken(creds: {
    environment: 'sandbox' | 'production';
    baseUrl: string;
    clientId: string;
    clientSecret: string;
  }): Promise<string> {
    const cacheKey = `${creds.environment}:${creds.clientId}`;
    const cached = this.paypalTokenCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() + 60_000) {
      return cached.accessToken;
    }

    const auth = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
    try {
      const tokenRes = await axios.post(
        `${creds.baseUrl}/v1/oauth2/token`,
        'grant_type=client_credentials',
        {
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          timeout: 15000,
        }
      );

      const accessToken: string = tokenRes.data?.access_token;
      if (!accessToken) {
        throw new Error('PayPal OAuth2 response did not include an access_token');
      }

      const expiresInSec = Number(tokenRes.data?.expires_in) || 3000;
      this.paypalTokenCache.set(cacheKey, {
        accessToken,
        expiresAt: Date.now() + expiresInSec * 1000,
      });

      return accessToken;
    } catch (err: any) {
      this.paypalTokenCache.delete(cacheKey);
      const oauthError = err?.response?.data?.error;
      if (err?.response?.status === 401 || oauthError === 'invalid_client') {
        subLogger.error(
          'PayPal client authentication failed (invalid_client). Verify Client ID, Client Secret, and Sandbox/Production environment match in Platform Payment Settings.',
          {
            environment: creds.environment,
            baseUrl: creds.baseUrl,
            clientIdPrefix: creds.clientId.slice(0, 8),
            error: oauthError || 'invalid_client',
          }
        );
        throw new PayPalClientAuthError(
          creds.environment,
          'PayPal checkout is temporarily unavailable due to a payment gateway configuration issue. Please use M-Pesa or contact support.'
        );
      }
      throw err;
    }
  }

  async getSubscriptionDashboard(tenantId: string) {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) return null;

    const subscription = await SubscriptionModel.findDetailedByTenantId(tenantId);

    let daysRemaining = 0;
    let isExpired = false;
    let isExpiringSoon = false;

    if (subscription && subscription.current_period_end) {
      const expiryDate = new Date(subscription.current_period_end);
      const diffMs = expiryDate.getTime() - Date.now();
      daysRemaining = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
      if (daysRemaining <= 0 || subscription.subscription_status === 'EXPIRED') {
        isExpired = true;
        daysRemaining = 0;
      } else if (daysRemaining <= 3) {
        isExpiringSoon = true;
      }
    }

    const [plansRaw, usageCounts, invoices, storageMetrics, paymentSettings, savedCards, recentCardAttempts, notificationQuota] =
      await Promise.all([
        SubscriptionModel.findAllActivePlansRaw(),
        SubscriptionModel.getTenantResourceUsageCounts(tenantId),
        SubscriptionModel.findSubscriptionInvoicesByTenant(tenantId),
        storageService.getTenantStorageUsage(tenantId),
        PlatformPaymentSettingsModel.getSettings(),
        TenantCardModel.listActiveByTenant(tenantId),
        TenantCardModel.listRecentAttemptsByTenant(tenantId, 8),
        NotificationQuotaService.getTenantQuotaSummary(tenantId),
      ]);

    const exchangeRate = paymentSettings.paypalExchangeRate || 130;

    const availablePlans = plansRaw.map((p) => {
      const kesPrice = parseFloat(p.price || p.monthly_price || 0);
      return {
        id: p.id,
        name: p.name,
        tier: p.tier,
        price: kesPrice,
        priceUsd: resolveUsdPrice(kesPrice, p.price_usd, exchangeRate, 1),
        frequency: p.frequency || 'MONTHLY',
        intervalMonths: p.interval_months || 1,
        maxUsers: p.max_users,
        maxProjects: p.max_projects,
        maxStorageMb: p.max_storage_mb,
        freePlatformEmailsPerMonth: p.free_platform_emails_per_month ?? 50,
        freePlatformWhatsappPerMonth: p.free_platform_whatsapp_per_month ?? 20,
        features: typeof p.features === 'string' ? JSON.parse(p.features) : p.features || {},
        description: p.description,
      };
    });

    const subscriptionPriceUsd = subscription
      ? resolveUsdPrice(subscription.plan_price || 0, subscription.plan_price_usd, exchangeRate, 1)
      : 0;
    const payPerInvoicePriceUsd = resolveUsdPrice(
      paymentSettings.payPerInvoicePrice,
      paymentSettings.payPerInvoicePriceUsd,
      exchangeRate,
      0.1
    );
    const payPerQuotationPriceUsd = resolveUsdPrice(
      paymentSettings.payPerQuotationPrice,
      paymentSettings.payPerQuotationPriceUsd,
      exchangeRate,
      0.1
    );

    const isCancelled = Boolean(
      subscription &&
        (subscription.subscription_status === 'CANCELLED' ||
          subscription.subscription_status === 'CANCELED')
    );

    const paystackConfigured = isPaystackConfigured(paymentSettings);
    const paystackCurrency = (paymentSettings.paystackCurrency || 'KES').toUpperCase();
    const cardVerificationAmount = getVerificationHoldAmount(paystackCurrency);

    return {
      tenant,
      subscription,
      subscriptionPriceUsd,
      exchangeRate,
      payPerInvoicePriceUsd,
      payPerQuotationPriceUsd,
      daysRemaining,
      isExpired,
      isExpiringSoon,
      isCancelled,
      subscriptionExempt: Boolean(tenant.subscriptionExempt),
      storageMetrics,
      notificationQuota,
      availablePlans,
      usage: {
        usersCount: usageCounts.usersCount,
        projectsCount: usageCounts.projectsCount,
        storageMb: storageMetrics.usedMb,
      },
      invoices,
      savedCards,
      recentCardAttempts,
      paystackConfigured,
      paystackCurrency,
      cardVerificationAmount,
      lastBillingError: subscription?.last_billing_error || null,
      lastBillingErrorAt: subscription?.last_billing_error_at || null,
    };
  }

  async preparePayPageData(tenantId: string, requestedPlanId?: string) {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) return null;

    let targetPlan: any = null;
    if (requestedPlanId) {
      targetPlan = await SubscriptionModel.findPlanById(requestedPlanId);
    }

    let invoice = await SubscriptionModel.findLatestUnpaidInvoiceWithPlan(tenantId);

    if (invoice && targetPlan && invoice.plan_id !== targetPlan.id) {
      const newAmount = targetPlan.price || targetPlan.monthlyPrice;
      await SubscriptionModel.updateSubscriptionInvoicePlan(invoice.id, targetPlan.id, newAmount);
      invoice.plan_id = targetPlan.id;
      invoice.amount = newAmount;
      invoice.total_amount = newAmount;
      invoice.plan_name = targetPlan.name;
      invoice.plan_tier = targetPlan.tier;
      invoice.plan_price_usd = targetPlan.priceUsd ?? null;
    }

    if (!invoice) {
      let planId = targetPlan?.id;
      let planName = targetPlan?.name;
      let planPriceUsd: number | null = targetPlan?.priceUsd ?? null;
      let amount = targetPlan ? targetPlan.price || targetPlan.monthlyPrice : 0;
      let intervalMonths = targetPlan?.intervalMonths || 1;

      if (!planId) {
        const currentSub = await SubscriptionModel.findCurrentPlanForTenant(tenantId);
        if (currentSub) {
          planId = currentSub.plan_id;
          planName = currentSub.plan_name;
          planPriceUsd = currentSub.plan_price_usd != null ? parseFloat(currentSub.plan_price_usd) : null;
          amount = parseFloat(currentSub.plan_price || 0);
          intervalMonths = currentSub.interval_months || 1;
        } else {
          const def = await SubscriptionModel.findCheapestActivePlanRaw();
          if (def) {
            planId = def.id;
            planName = def.name;
            planPriceUsd = def.price_usd != null ? parseFloat(def.price_usd) : null;
            amount = parseFloat(def.price || def.monthly_price || 0);
            intervalMonths = def.interval_months || 1;
          }
        }
      }

      const year = new Date().getFullYear();
      const rand = Math.floor(100000 + Math.random() * 900000);
      const invoiceNumber = `SUB-INV-${year}-${rand}`;

      const periodStart = new Date();
      const periodEnd = new Date();
      periodEnd.setMonth(periodEnd.getMonth() + intervalMonths);

      const dueDate = new Date();
      dueDate.setDate(dueDate.getDate() + 7);

      const created = await SubscriptionModel.createSubscriptionInvoice({
        tenantId,
        planId,
        invoiceNumber,
        amount,
        periodStart,
        periodEnd,
        dueDate,
      });

      invoice = {
        ...created,
        plan_name: planName,
        plan_price_usd: planPriceUsd,
        interval_months: intervalMonths,
      };
    }

    const [paymentSettings, ownerContact, lastSubscription, savedCards, recentCardAttempts] = await Promise.all([
      PlatformPaymentSettingsModel.getSettings(),
      SubscriptionModel.findTenantOwnerContact(tenantId),
      SubscriptionModel.findDetailedByTenantId(tenantId),
      TenantCardModel.listActiveByTenant(tenantId),
      TenantCardModel.listRecentAttemptsByTenant(tenantId, 5),
    ]);

    const lastSubscribedAt =
      lastSubscription?.current_period_start || lastSubscription?.created_at || null;
    const lastExpiredAt = lastSubscription?.current_period_end || null;
    const isCancelledSub = Boolean(
      lastSubscription &&
        (lastSubscription.subscription_status === 'CANCELLED' ||
          lastSubscription.subscription_status === 'CANCELED')
    );
    const isExpiredSub = Boolean(
      lastSubscription &&
        !isCancelledSub &&
        (lastSubscription.subscription_status === 'EXPIRED' ||
          (lastExpiredAt && new Date(lastExpiredAt) < new Date()))
    );
    const daysSinceExpired =
      lastExpiredAt && new Date(lastExpiredAt) < new Date()
        ? Math.max(1, Math.floor((Date.now() - new Date(lastExpiredAt).getTime()) / (1000 * 60 * 60 * 24)))
        : 0;

    const platformC2bEnabled = isPlatformC2bConfigured(paymentSettings);
    const platformC2bShortcode = getEffectivePlatformC2bShortcode(paymentSettings);
    const platformC2bShortcodeType = getEffectivePlatformC2bShortcodeType(paymentSettings);
    const paystackConfigured = isPaystackConfigured(paymentSettings);
    const paystackCurrency = (paymentSettings.paystackCurrency || 'KES').toUpperCase();
    const exchangeRate = paymentSettings.paypalExchangeRate || 130;
    const invoiceUsdAmount = resolveSubscriptionInvoiceUsd(invoice.total_amount, invoice, exchangeRate, 0.5);
    const hasFixedUsdPrice =
      invoice.plan_price_usd !== null &&
      invoice.plan_price_usd !== undefined &&
      parseFloat(String(invoice.plan_price_usd)) > 0;
    const payPerInvoicePriceUsd = resolveUsdPrice(
      paymentSettings.payPerInvoicePrice,
      paymentSettings.payPerInvoicePriceUsd,
      exchangeRate,
      0.1
    );
    const payPerQuotationPriceUsd = resolveUsdPrice(
      paymentSettings.payPerQuotationPrice,
      paymentSettings.payPerQuotationPriceUsd,
      exchangeRate,
      0.1
    );

    return {
      tenant,
      invoice,
      invoiceUsdAmount,
      hasFixedUsdPrice,
      exchangeRate,
      payPerInvoicePriceUsd,
      payPerQuotationPriceUsd,
      paymentSettings: toPublicPlatformPaymentConfig(paymentSettings),
      ownerPhone: ownerContact?.phone || tenant.phone || '',
      lastSubscription,
      lastSubscribedAt,
      lastExpiredAt,
      isExpiredSub,
      isCancelledSub,
      daysSinceExpired,
      platformC2bEnabled,
      platformC2bShortcode,
      platformC2bShortcodeType,
      savedCards,
      recentCardAttempts,
      paystackConfigured,
      paystackCurrency,
      lastBillingError: lastSubscription?.last_billing_error || null,
      lastBillingErrorAt: lastSubscription?.last_billing_error_at || null,
    };
  }

  async initiateMpesaStk(tenantId: string, invoiceId: string, phoneNumber: string) {
    if (!invoiceId) {
      return { statusCode: 400, payload: { success: false, message: 'Invoice ID is required' } };
    }
    if (!phoneNumber || typeof phoneNumber !== 'string') {
      return {
        statusCode: 400,
        payload: { success: false, message: 'Enter a valid Safaricom phone number' },
      };
    }

    let cleanPhone = phoneNumber.replace(/[^0-9]/g, '');
    if (cleanPhone.startsWith('0')) {
      cleanPhone = '254' + cleanPhone.substring(1);
    } else if (cleanPhone.startsWith('+254')) {
      cleanPhone = cleanPhone.substring(1);
    } else if (!cleanPhone.startsWith('254') && cleanPhone.length === 9) {
      cleanPhone = '254' + cleanPhone;
    }

    if (cleanPhone.length !== 12 || !cleanPhone.startsWith('254')) {
      return {
        statusCode: 400,
        payload: {
          success: false,
          message: 'Invalid Kenyan phone number format. Use 07XXXXXXXX or 2547XXXXXXXX',
        },
      };
    }

    const invoice = await SubscriptionModel.findUnpaidSubscriptionInvoiceById(invoiceId, tenantId);
    if (!invoice) {
      return { statusCode: 404, payload: { success: false, message: 'Unpaid invoice not found' } };
    }

    const amount = Math.round(parseFloat(invoice.total_amount));
    const settings = await PlatformPaymentSettingsModel.getSettings();
    if (!settings.mpesaEnabled) {
      return {
        statusCode: 400,
        payload: { success: false, message: 'M-Pesa payment is currently disabled by administrator.' },
      };
    }

    const { mpesaShortcode, mpesaPasskey, mpesaConsumerKey, mpesaConsumerSecret, mpesaEnvironment } = settings;
    const hasLiveCredentials = Boolean(
      mpesaConsumerKey && mpesaConsumerSecret && mpesaPasskey && !mpesaConsumerKey.includes('your_')
    );

    let checkoutRequestId = `WS_SUB_${Date.now()}`;

    if (hasLiveCredentials) {
      try {
        const authUrl =
          mpesaEnvironment === 'production'
            ? 'https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials'
            : 'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials';

        const authHeader = Buffer.from(`${mpesaConsumerKey}:${mpesaConsumerSecret}`).toString('base64');
        const tokenRes = await axios.get(authUrl, {
          headers: { Authorization: `Basic ${authHeader}` },
          timeout: 10000,
        });

        const accessToken = tokenRes.data.access_token;
        const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
        const password = Buffer.from(`${mpesaShortcode}${mpesaPasskey}${timestamp}`).toString('base64');

        const stkUrl =
          mpesaEnvironment === 'production'
            ? 'https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest'
            : 'https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest';

        const callbackUrl = `${appConfig.appUrl.replace(/\/$/, '')}/api/payments/subscription/stk-callback`;

        const stkRes = await axios.post(
          stkUrl,
          {
            BusinessShortCode: mpesaShortcode,
            Password: password,
            Timestamp: timestamp,
            TransactionType:
              settings.mpesaShortcodeType === 'TILL' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
            Amount: amount > 0 ? amount : 1,
            PartyA: cleanPhone,
            PartyB: mpesaShortcode,
            PhoneNumber: cleanPhone,
            CallBackURL: callbackUrl,
            AccountReference: formatMpesaAccountReference(invoice.invoice_number),
            TransactionDesc: formatMpesaTransactionDesc(invoice.invoice_number),
          },
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            timeout: 15000,
          }
        );

        if (stkRes.data && stkRes.data.CheckoutRequestID) {
          checkoutRequestId = stkRes.data.CheckoutRequestID;
        }
      } catch (apiErr: any) {
        subLogger.warn('Daraja API dispatch failed or in simulation fallback', {
          error: apiErr.response?.data || apiErr.message,
        });
      }
    }

    await SubscriptionModel.saveSubscriptionInvoiceStkCheckout(invoiceId, checkoutRequestId, cleanPhone);

    return {
      statusCode: 200,
      payload: {
        success: true,
        checkoutRequestId,
        phoneNumber: cleanPhone,
        invoiceNumber: invoice.invoice_number,
        amount,
        isSandbox: mpesaEnvironment === 'sandbox' || !hasLiveCredentials,
        message: `M-Pesa STK push initiated to ${cleanPhone}. Please check your phone and enter your M-Pesa PIN.`,
      },
    };
  }

  async createPaypalOrder(tenantId: string, invoiceId: string) {
    if (!invoiceId) {
      return { statusCode: 400, payload: { success: false, message: 'Invoice ID is required' } };
    }

    const invoice = await SubscriptionModel.findSubscriptionInvoiceWithDetails(invoiceId, tenantId);
    if (!invoice) {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found' } };
    }

    if (invoice.status === 'PAID') {
      return {
        statusCode: 200,
        payload: { success: true, isPaid: true, message: 'Invoice already paid', redirectUrl: '/dashboard' },
      };
    }

    const settings = await PlatformPaymentSettingsModel.getSettings();
    if (!settings.paypalEnabled) {
      return {
        statusCode: 400,
        payload: { success: false, message: 'PayPal payment is currently disabled by administrator.' },
      };
    }

    const totalKES = parseFloat(invoice.total_amount);
    if (!Number.isFinite(totalKES) || totalKES <= 0) {
      return {
        statusCode: 400,
        payload: { success: false, message: 'Invalid invoice total amount for PayPal checkout.' },
      };
    }

    const exchangeRate =
      Number.isFinite(settings.paypalExchangeRate) && settings.paypalExchangeRate > 0
        ? settings.paypalExchangeRate
        : 130.0;
    const currency = (settings.paypalCurrency || 'USD').trim().toUpperCase();
    const resolvedAmount =
      currency === 'USD'
        ? resolveSubscriptionInvoiceUsd(totalKES, invoice, exchangeRate, 0.01)
        : Math.max(0.01, totalKES / exchangeRate);
    const amountValue = resolvedAmount.toFixed(2);

    const paypalCreds = this.getConfiguredPaypalCredentials(settings);

    if (paypalCreds) {
      const accessToken = await this.getPaypalAccessToken(paypalCreds);
      const orderRes = await axios.post(
        `${paypalCreds.baseUrl}/v2/checkout/orders`,
        {
          intent: 'CAPTURE',
          purchase_units: [
            {
              reference_id: invoice.invoice_number,
              description: `Subscription: ${invoice.plan_name || 'Standard'} (${invoice.invoice_number})`,
              custom_id: invoice.id,
              amount: {
                currency_code: currency,
                value: amountValue,
              },
            },
          ],
          application_context: {
            brand_name: 'Free Style Code Technologies',
            user_action: 'PAY_NOW',
            shipping_preference: 'NO_SHIPPING',
            landing_page: 'NO_PREFERENCE',
            return_url: `${appConfig.appUrl}/subscription/pay?status=paypal-success`,
            cancel_url: `${appConfig.appUrl}/subscription/pay?status=paypal-cancelled`,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );

      return {
        statusCode: 200,
        payload: {
          success: true,
          orderId: orderRes.data.id,
          currency,
          amountValue,
          isLive: paypalCreds.environment === 'production',
        },
      };
    }

    return {
      statusCode: 200,
      payload: {
        success: true,
        orderId: `PAYPAL_SIM_${Date.now()}`,
        currency,
        amountValue,
        isSimulated: true,
      },
    };
  }

  async capturePaypalOrder(tenantId: string, invoiceId: string, orderId: string) {
    if (!invoiceId || !orderId || typeof orderId !== 'string') {
      return {
        statusCode: 400,
        payload: { success: false, message: 'Invoice ID and PayPal Order ID are required' },
      };
    }

    const cleanOrderId = orderId.trim();
    if (!PAYPAL_ORDER_ID_REGEX.test(cleanOrderId)) {
      return { statusCode: 400, payload: { success: false, message: 'Invalid PayPal order ID' } };
    }

    const settings = await PlatformPaymentSettingsModel.getSettings();
    let transactionCaptureId = cleanOrderId;

    const paypalCreds = !cleanOrderId.startsWith('PAYPAL_SIM_')
      ? this.getConfiguredPaypalCredentials(settings)
      : null;

    if (paypalCreds) {
      const accessToken = await this.getPaypalAccessToken(paypalCreds);
      const captureRes = await axios.post(
        `${paypalCreds.baseUrl}/v2/checkout/orders/${encodeURIComponent(cleanOrderId)}/capture`,
        {},
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );

      const captureData = captureRes.data;
      if (captureData.status !== 'COMPLETED') {
        return {
          statusCode: 400,
          payload: {
            success: false,
            message: `PayPal payment not completed (status: ${captureData.status})`,
          },
        };
      }

      const captureItem = captureData.purchase_units?.[0]?.payments?.captures?.[0];
      if (captureItem?.id) {
        transactionCaptureId = captureItem.id;
      }
    }

    return this.verifyPayment(tenantId, {
      invoiceId,
      paymentMethod: 'PAYPAL',
      transactionRef: transactionCaptureId,
    });
  }

  async verifyPayment(
    tenantId: string,
    body: { invoiceId?: string; paymentMethod?: string; transactionRef?: string; phoneNumber?: string }
  ): Promise<{
    statusCode: number;
    payload: Record<string, any>;
    flashSuccess?: string;
  }> {
    const { invoiceId, paymentMethod, transactionRef, phoneNumber } = body;
    if (!invoiceId) {
      return { statusCode: 400, payload: { success: false, message: 'Invoice ID is required' } };
    }

    const allowedMethods = ['MPESA_STK', 'MPESA_PAYBILL', 'CARD', 'PAYPAL', 'BANK', 'MANUAL'];
    const method = paymentMethod && allowedMethods.includes(paymentMethod) ? paymentMethod : 'MPESA_PAYBILL';

    const settings = await PlatformPaymentSettingsModel.getSettings();

    // Manual M-Pesa Paybill / Till MUST be gated by Platform C2B API and verified against C2B ledger
    if (method === 'MPESA_PAYBILL') {
      return reconcilePlatformC2bForSubscription({
        tenantId,
        invoiceId,
        transCode: String(transactionRef || ''),
      });
    }

    // Paystack Card payments MUST be verified via Paystack Checkout or /paystack/charge-saved
    if (method === 'CARD' && settings.cardProvider === 'PAYSTACK') {
      return {
        statusCode: 400,
        payload: {
          success: false,
          message: 'Please complete card payment through Paystack checkout or charge a saved card.',
        },
      };
    }

    // In live production with Daraja credentials, do not allow blind client-side STK self-confirmation
    if (method === 'MPESA_STK') {
      const hasLiveCredentials = Boolean(
        settings.mpesaConsumerKey &&
          settings.mpesaConsumerSecret &&
          settings.mpesaPasskey &&
          !isPlaceholderCredential(settings.mpesaConsumerKey) &&
          !isPlaceholderCredential(settings.mpesaConsumerSecret) &&
          !isPlaceholderCredential(settings.mpesaPasskey)
      );
      if ((settings.mpesaEnvironment === 'production' && hasLiveCredentials) || !simulatedPaymentsAllowed()) {
        const settledNow = await queryPlatformSubscriptionStkIfPending(invoiceId, tenantId);
        const currentInv = await SubscriptionModel.findSubscriptionInvoiceStatus(invoiceId, tenantId);
        if (settledNow || currentInv?.status === 'PAID') {
          return {
            statusCode: 200,
            flashSuccess: 'Payment confirmed! Your subscription is now active and full workspace access is unlocked.',
            payload: {
              success: true,
              message: 'Payment confirmed! Workspace active.',
              redirectUrl: '/dashboard',
            },
          };
        }
        return {
          statusCode: 202,
          payload: {
            success: false,
            pending: true,
            message:
              'Awaiting Safaricom M-Pesa confirmation. Once you enter your M-Pesa PIN, your workspace will activate automatically.',
          },
        };
      }
    }

    // Below this point the subscription is activated on the tenant's word alone. In production
    // every method must be verified with its gateway (PayPal checkout, Paystack, Daraja) instead.
    if (!simulatedPaymentsAllowed()) {
      return {
        statusCode: 400,
        payload: {
          success: false,
          message:
            method === 'PAYPAL'
              ? 'Please complete payment through the PayPal checkout button so it can be verified with PayPal.'
              : 'This payment method cannot be confirmed automatically. Please use one of the checkout options shown.',
        },
      };
    }

    const cleanRef =
      transactionRef && typeof transactionRef === 'string'
        ? transactionRef.trim().toUpperCase()
        : `REC_${Date.now()}`;

    if (!cleanRef || cleanRef.length < 5) {
      return {
        statusCode: 400,
        payload: {
          success: false,
          message: 'Valid transaction reference code is required (min 5 characters).',
        },
      };
    }

    const invoice = await SubscriptionModel.findSubscriptionInvoiceWithDetails(invoiceId, tenantId);
    if (!invoice) {
      return {
        statusCode: 404,
        payload: { success: false, message: 'Invoice not found or already processed' },
      };
    }

    if (invoice.status === 'PAID') {
      return {
        statusCode: 200,
        payload: {
          success: true,
          message: 'This invoice has already been settled and your workspace is active.',
          redirectUrl: '/dashboard',
        },
      };
    }

    const intervalMonths = parseInt(invoice.interval_months, 10) || 1;
    const tenantName = invoice.tenant_name;
    const planName = invoice.plan_name || 'Standard';
    const amount = parseFloat(invoice.total_amount);

    const { newExpiryDate } = await SubscriptionModel.settleSubscriptionPaymentTx({
      tenantId,
      tenantName,
      invoiceId,
      invoiceNumber: invoice.invoice_number,
      planId: invoice.plan_id,
      amount,
      intervalMonths,
      method,
      cleanRef,
      phoneNumber: phoneNumber || null,
    });

    const ownerContact = await SubscriptionModel.findTenantOwnerContact(tenantId);
    const ownerEmail = ownerContact?.email || invoice.tenant_email;
    const ownerName = ownerContact?.first_name
      ? `${ownerContact.first_name} ${ownerContact.last_name || ''}`.trim()
      : tenantName;

    if (ownerEmail) {
      const portalUrl = `${appConfig.appUrl}/dashboard`;
      const emailHtml = emailService.generateSubscriptionPaymentSuccessEmailHtml({
        tenantName,
        recipientName: ownerName,
        planName,
        invoiceNumber: invoice.invoice_number,
        amountPaidFormatted: formatKES(amount),
        paymentMethod:
          method === 'MPESA_STK'
            ? 'M-Pesa STK Push'
            : method === 'MPESA_PAYBILL'
              ? 'M-Pesa Paybill / Till'
              : method,
        paymentReference: cleanRef,
        newExpiryDateFormatted: newExpiryDate.toLocaleDateString('en-KE', { dateStyle: 'full' }),
        portalUrl,
      });

      emailService.queueEmail(
        {
          stream: 'ACCOUNT',
          to: ownerEmail,
          subject: `Payment Confirmed: Subscription Activated for ${tenantName}`,
          html: emailHtml,
        },
        `subscription-paid:${invoice.invoice_number}:${cleanRef}`
      );

      subLogger.info(`📧 Queued payment confirmation email for ${tenantName}`);
    }

    return {
      statusCode: 200,
      flashSuccess: `Payment received successfully! Your subscription for ${planName} is active and full workspace access is unlocked.`,
      payload: {
        success: true,
        message: 'Payment confirmed! Workspace active.',
        redirectUrl: '/dashboard',
      },
    };
  }

  async checkInvoiceStatus(invoiceId: string, tenantId: string) {
    let inv = await SubscriptionModel.findSubscriptionInvoiceStatus(invoiceId, tenantId);
    if (!inv) {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found' } };
    }
    if (inv.status !== 'PAID') {
      const settled = await queryPlatformSubscriptionStkIfPending(invoiceId, tenantId);
      if (settled) {
        const refreshed = await SubscriptionModel.findSubscriptionInvoiceStatus(invoiceId, tenantId);
        if (refreshed) inv = refreshed;
      }
    }
    return {
      statusCode: 200,
      payload: {
        success: true,
        isPaid: inv.status === 'PAID',
        status: inv.status,
        paymentReference: inv.payment_reference,
        paidAt: inv.paid_at,
      },
    };
  }

  async validatePlanChange(planId: string): Promise<{ valid: boolean; error?: string }> {
    const plan = await SubscriptionModel.findPlanById(planId);
    if (!plan || !plan.isActive) {
      return { valid: false, error: 'Selected subscription plan is not available.' };
    }
    return { valid: true };
  }

  async switchToPayPerDoc(tenantId: string): Promise<{
    success: boolean;
    error?: string;
    payPerInvoicePrice?: number;
    payPerQuotationPrice?: number;
  }> {
    const settings = await PlatformPaymentSettingsModel.getSettings();
    if (!settings.payPerDocEnabled) {
      return {
        success: false,
        error: 'Pay-Per-Document mode is currently disabled by the platform administrator.',
      };
    }

    await SubscriptionModel.switchTenantToPayPerDoc(tenantId);
    return {
      success: true,
      payPerInvoicePrice: settings.payPerInvoicePrice,
      payPerQuotationPrice: settings.payPerQuotationPrice,
    };
  }

  async cancelSubscription(
    tenantId: string,
    actorUserId: string | undefined,
    actorFirstName: string
  ): Promise<{ status: 'NOT_FOUND' | 'EXEMPT' | 'OK' }> {
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant) return { status: 'NOT_FOUND' };
    if (tenant.subscriptionExempt) return { status: 'EXEMPT' };

    await SubscriptionModel.cancelTenantSubscriptionTx(tenantId, actorUserId, actorFirstName);
    return { status: 'OK' };
  }
}

export const subscriptionService = new SubscriptionService();
export default subscriptionService;
