// ══════════════════════════════════════════════════════════════════════
// Platform Paystack Card Billing & Saved Cards Service
// - PCI-DSS safe tokenization via Paystack Checkout (authorization_code)
// - Save card during checkout OR add cards via auto-refunded verification
// - Repeated automated & manual charging via /transaction/charge_authorization
// - Transparent error persistence whenever a card charge fails
// - HMAC-SHA512 verified Paystack webhooks
// ══════════════════════════════════════════════════════════════════════

import axios from 'axios';
import crypto from 'crypto';
import { Request, Response } from 'express';
import PlatformPaymentSettingsModel, {
  PlatformPaymentSettings,
  isPlaceholderCredential,
} from '../models/platformSettings.model';
import { SubscriptionModel } from '../models/subscription.model';
import { TenantCardModel, TenantPaymentCard } from '../models/tenantCard.model';
import emailService from './email.service';
import appConfig from '../config/app';
import { formatKES } from '../utils/taxCalculator';
import { resolveUsdPrice, resolveSubscriptionInvoiceUsd } from '../utils/pricingCurrency';
import logger from '../utils/logger';

const psLogger = logger.child('PaystackBillingService');

const REFERENCE_REGEX = /^[A-Za-z0-9_-]{6,100}$/;

export function getPaystackApiBase(): string {
  const override = (process.env.PAYSTACK_API_BASE_URL || '').trim();
  if (override && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(override)) {
    return override.replace(/\/$/, '');
  }
  return 'https://api.paystack.co';
}

export function isPaystackConfigured(settings: PlatformPaymentSettings | null | undefined): boolean {
  if (!settings || !settings.cardEnabled || settings.cardProvider !== 'PAYSTACK') return false;
  return (
    !isPlaceholderCredential(settings.cardPublicKey) &&
    !isPlaceholderCredential(settings.cardSecretKey)
  );
}

export function isPaystackLiveKeys(settings: PlatformPaymentSettings | null | undefined): boolean {
  if (!settings) return false;
  return (
    String(settings.cardPublicKey || '').startsWith('pk_live_') ||
    String(settings.cardSecretKey || '').startsWith('sk_live_')
  );
}

export function getPaystackWebhookUrl(baseUrl?: string): string {
  const cleanBase = String(baseUrl || appConfig.appUrl || 'http://localhost:3002').replace(/\/$/, '');
  return `${cleanBase}/api/payments/platform/paystack/webhook`;
}

export function getVerificationHoldAmount(currency: string): number {
  const c = (currency || 'KES').toUpperCase();
  if (c === 'USD') return 1;
  if (c === 'GHS') return 2;
  if (c === 'ZAR') return 10;
  return 50; // KES / NGN standard refundable Paystack card verification amount
}

export function formatCardLabel(brand?: string | null, last4?: string | null): string {
  const cleanBrand = String(brand || 'Card')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
  return last4 ? `${cleanBrand} •••• ${last4}` : cleanBrand;
}

export function formatPaystackError(rawReason: string | null | undefined, brand?: string | null, last4?: string | null): string {
  const reason = String(rawReason || '').trim() || 'Your bank or card issuer declined the transaction.';
  const cardText = last4 ? ` on ${formatCardLabel(brand, last4)}` : '';
  return `Card payment failed${cardText}: ${reason}`;
}

async function resolveBillingEmail(tenantId: string, fallbackEmail?: string | null): Promise<string> {
  const owner = await SubscriptionModel.findTenantOwnerContact(tenantId);
  const candidate = (owner?.email || fallbackEmail || '').trim();
  if (candidate && candidate.includes('@')) return candidate;
  return `billing+${tenantId.slice(0, 8)}@freestylecodetechnologies.com`;
}

async function sendSubscriptionPaidEmail(params: {
  tenantId: string;
  tenantName: string;
  tenantEmail?: string | null;
  planName: string;
  invoiceNumber: string;
  amount: number;
  reference: string;
  cardLabel?: string;
  newExpiryDate: Date;
}): Promise<void> {
  try {
    const ownerContact = await SubscriptionModel.findTenantOwnerContact(params.tenantId);
    const ownerEmail = ownerContact?.email || params.tenantEmail;
    if (!ownerEmail) return;
    const ownerName = ownerContact?.first_name
      ? `${ownerContact.first_name} ${ownerContact.last_name || ''}`.trim()
      : params.tenantName;

    const emailHtml = emailService.generateSubscriptionPaymentSuccessEmailHtml({
      tenantName: params.tenantName,
      recipientName: ownerName,
      planName: params.planName || 'Standard',
      invoiceNumber: params.invoiceNumber,
      amountPaidFormatted: formatKES(params.amount),
      paymentMethod: params.cardLabel ? `Paystack (${params.cardLabel})` : 'Paystack Card',
      paymentReference: params.reference,
      newExpiryDateFormatted: params.newExpiryDate.toLocaleDateString('en-KE', { dateStyle: 'full' }),
      portalUrl: `${appConfig.appUrl}/dashboard`,
    });

    emailService.queueEmail(
      {
        stream: 'ACCOUNT',
        to: ownerEmail,
        subject: `Payment Confirmed: Subscription Activated for ${params.tenantName}`,
        html: emailHtml,
      },
      `subscription-paid:${params.reference}`
    );
  } catch (err: any) {
    psLogger.warn('Failed to send Paystack confirmation email', { error: err?.message });
  }
}

async function triggerPaystackRefund(secretKey: string, reference: string): Promise<void> {
  try {
    await axios.post(
      `${getPaystackApiBase()}/refund`,
      { transaction: reference },
      {
        headers: {
          Authorization: `Bearer ${secretKey}`,
          'Content-Type': 'application/json',
        },
        timeout: 12000,
      }
    );
    psLogger.info('Triggered automatic Paystack card verification refund', { reference });
  } catch (err: any) {
    psLogger.warn('Automatic Paystack verification refund warning', {
      reference,
      error: err?.response?.data?.message || err?.message,
    });
  }
}

export class PaystackBillingService {
  /**
   * Initialize a Paystack hosted card checkout for an unpaid subscription renewal invoice.
   * Optionally saves the card authorization for automated repeated renewals.
   */
  static async initializeSubscriptionCheckout(params: {
    tenantId: string;
    invoiceId: string;
    saveCard?: boolean;
    setAsDefault?: boolean;
  }): Promise<{
    statusCode: number;
    payload: Record<string, any>;
  }> {
    const settings = await PlatformPaymentSettingsModel.getSettings();
    if (!isPaystackConfigured(settings)) {
      return {
        statusCode: 400,
        payload: {
          success: false,
          message: 'Paystack card payments are not configured yet. Please use M-Pesa or contact support.',
        },
      };
    }

    const invoice = await SubscriptionModel.findSubscriptionInvoiceWithDetails(params.invoiceId, params.tenantId);
    if (!invoice) {
      return { statusCode: 404, payload: { success: false, message: 'Subscription invoice not found.' } };
    }
    if (invoice.status === 'PAID') {
      return {
        statusCode: 200,
        payload: {
          success: true,
          isPaid: true,
          message: 'This subscription invoice is already paid.',
          redirectUrl: '/dashboard',
        },
      };
    }

    const amountKes = parseFloat(String(invoice.total_amount || 0));
    if (!Number.isFinite(amountKes) || amountKes <= 0) {
      return { statusCode: 400, payload: { success: false, message: 'Invalid invoice amount for card payment.' } };
    }

    const currency = (settings.paystackCurrency || 'KES').toUpperCase();
    const amount =
      currency === 'USD'
        ? resolveSubscriptionInvoiceUsd(amountKes, invoice, settings.paypalExchangeRate || 130, 0.5)
        : amountKes;
    const amountMinor = Math.round(amount * 100);
    const email = await resolveBillingEmail(params.tenantId, invoice.tenant_email);
    const reference = `SUB_PS_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const callbackUrl = `${appConfig.appUrl.replace(/\/$/, '')}/subscription/paystack/callback`;
    const saveCard = params.saveCard !== false;
    const setAsDefault = params.setAsDefault !== false;

    await TenantCardModel.recordChargeAttempt({
      tenantId: params.tenantId,
      subscriptionInvoiceId: invoice.id,
      reference,
      chargeType: 'CHECKOUT',
      amount,
      currency,
      status: 'PENDING',
    });

    try {
      const initRes = await axios.post(
        `${getPaystackApiBase()}/transaction/initialize`,
        {
          email,
          amount: amountMinor,
          currency,
          reference,
          channels: ['card'],
          callback_url: callbackUrl,
          metadata: {
            purpose: 'SUBSCRIPTION_PAYMENT',
            tenantId: params.tenantId,
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoice_number,
            saveCard,
            setAsDefault,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${settings.cardSecretKey}`,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );

      const data = initRes.data?.data;
      if (!initRes.data?.status || !data?.authorization_url) {
        const errMsg = formatPaystackError(initRes.data?.message || 'Could not initialize Paystack checkout.');
        await TenantCardModel.recordChargeAttempt({
          tenantId: params.tenantId,
          subscriptionInvoiceId: invoice.id,
          reference,
          chargeType: 'CHECKOUT',
          amount,
          currency,
          status: 'FAILED',
          gatewayResponse: initRes.data?.message || null,
          errorMessage: errMsg,
        });
        await SubscriptionModel.recordBillingError(params.tenantId, errMsg);
        return { statusCode: 400, payload: { success: false, message: errMsg } };
      }

      return {
        statusCode: 200,
        payload: {
          success: true,
          authorizationUrl: data.authorization_url,
          accessCode: data.access_code,
          reference: data.reference || reference,
        },
      };
    } catch (err: any) {
      const rawMsg = err?.response?.data?.message || err?.message || 'Unable to connect to Paystack.';
      const errMsg = formatPaystackError(rawMsg);
      await TenantCardModel.recordChargeAttempt({
        tenantId: params.tenantId,
        subscriptionInvoiceId: invoice.id,
        reference,
        chargeType: 'CHECKOUT',
        amount,
        currency,
        status: 'FAILED',
        gatewayResponse: rawMsg,
        errorMessage: errMsg,
      });
      await SubscriptionModel.recordBillingError(params.tenantId, errMsg);
      psLogger.warn('Paystack subscription checkout init failed', { tenantId: params.tenantId, error: rawMsg });
      return { statusCode: 502, payload: { success: false, message: errMsg } };
    }
  }

  /**
   * Initialize a Paystack card tokenization checkout (small auto-refunded verification hold)
   * so a tenant can add another card without waiting for a billing cycle.
   */
  static async initializeAddCardCheckout(params: {
    tenantId: string;
    tenantEmail?: string | null;
    setAsDefault?: boolean;
  }): Promise<{
    statusCode: number;
    payload: Record<string, any>;
  }> {
    const settings = await PlatformPaymentSettingsModel.getSettings();
    if (!isPaystackConfigured(settings)) {
      return {
        statusCode: 400,
        payload: {
          success: false,
          message: 'Paystack card payments are not currently enabled. Please contact the platform administrator.',
        },
      };
    }

    const currency = (settings.paystackCurrency || 'KES').toUpperCase();
    const verificationAmount = getVerificationHoldAmount(currency);
    const amountMinor = Math.round(verificationAmount * 100);
    const email = await resolveBillingEmail(params.tenantId, params.tenantEmail);
    const reference = `CARD_PS_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const callbackUrl = `${appConfig.appUrl.replace(/\/$/, '')}/subscription/paystack/callback`;
    const setAsDefault = params.setAsDefault !== false;

    await TenantCardModel.recordChargeAttempt({
      tenantId: params.tenantId,
      reference,
      chargeType: 'CARD_VERIFICATION',
      amount: verificationAmount,
      currency,
      status: 'PENDING',
    });

    try {
      const initRes = await axios.post(
        `${getPaystackApiBase()}/transaction/initialize`,
        {
          email,
          amount: amountMinor,
          currency,
          reference,
          channels: ['card'],
          callback_url: callbackUrl,
          metadata: {
            purpose: 'ADD_CARD',
            tenantId: params.tenantId,
            saveCard: true,
            setAsDefault,
            autoRefund: true,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${settings.cardSecretKey}`,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
        }
      );

      const data = initRes.data?.data;
      if (!initRes.data?.status || !data?.authorization_url) {
        const errMsg = formatPaystackError(initRes.data?.message || 'Could not start card verification.');
        await TenantCardModel.recordChargeAttempt({
          tenantId: params.tenantId,
          reference,
          chargeType: 'CARD_VERIFICATION',
          amount: verificationAmount,
          currency,
          status: 'FAILED',
          gatewayResponse: initRes.data?.message || null,
          errorMessage: errMsg,
        });
        return { statusCode: 400, payload: { success: false, message: errMsg } };
      }

      return {
        statusCode: 200,
        payload: {
          success: true,
          authorizationUrl: data.authorization_url,
          accessCode: data.access_code,
          reference: data.reference || reference,
          verificationAmount,
          currency,
        },
      };
    } catch (err: any) {
      const rawMsg = err?.response?.data?.message || err?.message || 'Unable to connect to Paystack.';
      const errMsg = formatPaystackError(rawMsg);
      await TenantCardModel.recordChargeAttempt({
        tenantId: params.tenantId,
        reference,
        chargeType: 'CARD_VERIFICATION',
        amount: verificationAmount,
        currency,
        status: 'FAILED',
        gatewayResponse: rawMsg,
        errorMessage: errMsg,
      });
      psLogger.warn('Paystack add-card init failed', { tenantId: params.tenantId, error: rawMsg });
      return { statusCode: 502, payload: { success: false, message: errMsg } };
    }
  }

  /**
   * Verify a Paystack transaction server-side by reference (used by both browser callback and webhook).
   * - Saves reusable card authorization when requested
   * - Settles subscription invoice if SUBSCRIPTION_PAYMENT
   * - Auto-refunds verification hold if ADD_CARD
   * - Persists transparent error message whenever the card failed/declined
   */
  static async verifyAndProcessTransaction(
    referenceRaw: string,
    expectedTenantId?: string
  ): Promise<{
    success: boolean;
    purpose: 'SUBSCRIPTION_PAYMENT' | 'ADD_CARD';
    message: string;
    redirectUrl: string;
    card?: TenantPaymentCard | null;
  }> {
    const reference = String(referenceRaw || '').trim();
    if (!REFERENCE_REGEX.test(reference)) {
      return {
        success: false,
        purpose: 'SUBSCRIPTION_PAYMENT',
        message: 'Invalid Paystack transaction reference.',
        redirectUrl: '/subscription/pay',
      };
    }

    const settings = await PlatformPaymentSettingsModel.getSettings();
    if (!isPaystackConfigured(settings)) {
      return {
        success: false,
        purpose: 'SUBSCRIPTION_PAYMENT',
        message: 'Paystack payment gateway is not configured.',
        redirectUrl: '/subscription/pay',
      };
    }

    let txData: any;
    try {
      const verifyRes = await axios.get(
        `${getPaystackApiBase()}/transaction/verify/${encodeURIComponent(reference)}`,
        {
          headers: { Authorization: `Bearer ${settings.cardSecretKey}` },
          timeout: 15000,
        }
      );
      if (!verifyRes.data?.status || !verifyRes.data?.data) {
        return {
          success: false,
          purpose: 'SUBSCRIPTION_PAYMENT',
          message: verifyRes.data?.message || 'Could not verify Paystack payment.',
          redirectUrl: '/subscription/pay',
        };
      }
      txData = verifyRes.data.data;
    } catch (err: any) {
      const rawMsg = err?.response?.data?.message || err?.message || 'Paystack verification request failed.';
      psLogger.warn('Paystack transaction verify error', { reference, error: rawMsg });
      return {
        success: false,
        purpose: 'SUBSCRIPTION_PAYMENT',
        message: formatPaystackError(rawMsg),
        redirectUrl: '/subscription/pay',
      };
    }

    const metadata = (txData.metadata && typeof txData.metadata === 'object') ? txData.metadata : {};
    const existingAttempt = await TenantCardModel.findAttemptByReference(reference);
    const tenantId = String(metadata.tenantId || existingAttempt?.tenantId || '').trim();
    const purpose: 'SUBSCRIPTION_PAYMENT' | 'ADD_CARD' =
      metadata.purpose === 'ADD_CARD' || existingAttempt?.chargeType === 'CARD_VERIFICATION'
        ? 'ADD_CARD'
        : 'SUBSCRIPTION_PAYMENT';

    if (!tenantId) {
      return {
        success: false,
        purpose,
        message: 'Unable to match this Paystack transaction to a workspace.',
        redirectUrl: '/subscription/pay',
      };
    }

    // Strict tenant isolation check on authenticated redirect callbacks
    if (expectedTenantId && tenantId !== expectedTenantId) {
      psLogger.warn('Tenant mismatch on Paystack callback verification', { expectedTenantId, tenantId, reference });
      return {
        success: false,
        purpose,
        message: 'Unauthorized payment reference for this organization.',
        redirectUrl: '/subscription/pay',
      };
    }

    const auth = txData.authorization || {};
    const cardBrand = auth.brand || auth.card_type || 'card';
    const cardLast4 = auth.last4 || null;
    const paidAmount = Number(txData.amount || 0) / 100;
    const currency = String(txData.currency || settings.paystackCurrency || 'KES').toUpperCase();
    const invoiceId = String(metadata.invoiceId || existingAttempt?.subscriptionInvoiceId || '').trim() || null;

    if (txData.status !== 'success') {
      const gatewayResp = txData.gateway_response || txData.message || `Transaction status: ${txData.status}`;
      const errorMsg = formatPaystackError(gatewayResp, cardBrand, cardLast4);

      await TenantCardModel.recordChargeAttempt({
        tenantId,
        subscriptionInvoiceId: invoiceId,
        reference,
        chargeType: purpose === 'ADD_CARD' ? 'CARD_VERIFICATION' : 'CHECKOUT',
        amount: paidAmount || existingAttempt?.amount || 0,
        currency,
        status: 'FAILED',
        gatewayResponse: gatewayResp,
        errorMessage: errorMsg,
        cardBrand,
        cardLast4,
      });

      if (purpose === 'SUBSCRIPTION_PAYMENT') {
        await SubscriptionModel.recordBillingError(tenantId, errorMsg);
      }

      return {
        success: false,
        purpose,
        message: errorMsg,
        redirectUrl: purpose === 'ADD_CARD' ? '/subscription' : '/subscription/pay',
      };
    }

    // Transaction SUCCEEDED on Paystack — save card authorization if reusable & requested
    const saveCardRequested = purpose === 'ADD_CARD' || metadata.saveCard !== false;
    const setAsDefaultRequested = metadata.setAsDefault !== false;
    const customerEmail = String(txData.customer?.email || (await resolveBillingEmail(tenantId))).trim();
    const customerCode = txData.customer?.customer_code ? String(txData.customer.customer_code) : null;

    let savedCard: TenantPaymentCard | null = null;
    if (saveCardRequested && auth.authorization_code && auth.reusable) {
      savedCard = await TenantCardModel.upsertCardTx({
        tenantId,
        provider: 'PAYSTACK',
        authorizationCode: String(auth.authorization_code),
        cardSignature: auth.signature ? String(auth.signature) : null,
        customerEmail,
        customerCode,
        cardBrand: String(cardBrand).trim().toLowerCase(),
        cardType: auth.card_type ? String(auth.card_type) : null,
        last4: String(auth.last4 || '0000'),
        bin: auth.bin ? String(auth.bin) : null,
        expMonth: String(auth.exp_month || ''),
        expYear: String(auth.exp_year || ''),
        bank: auth.bank ? String(auth.bank) : null,
        countryCode: auth.country_code ? String(auth.country_code) : null,
        accountName: auth.account_name ? String(auth.account_name) : null,
        reusable: true,
        setAsDefault: setAsDefaultRequested,
      });
    }

    // Handle ADD_CARD flow
    if (purpose === 'ADD_CARD') {
      if (!savedCard) {
        const reason = 'Your card issuer did not authorize this card for reusable automated billing. Please try another Visa or Mastercard.';
        await TenantCardModel.recordChargeAttempt({
          tenantId,
          reference,
          chargeType: 'CARD_VERIFICATION',
          amount: paidAmount,
          currency,
          status: 'FAILED',
          gatewayResponse: 'Non-reusable card authorization',
          errorMessage: reason,
          cardBrand,
          cardLast4,
        });
        await triggerPaystackRefund(settings.cardSecretKey, reference);
        return {
          success: false,
          purpose: 'ADD_CARD',
          message: reason,
          redirectUrl: '/subscription',
        };
      }

      await SubscriptionModel.setAutoRenew(tenantId, true);
      await TenantCardModel.recordChargeAttempt({
        tenantId,
        cardId: savedCard.id,
        reference,
        chargeType: 'CARD_VERIFICATION',
        amount: paidAmount,
        currency,
        status: 'SUCCESS',
        gatewayResponse: txData.gateway_response || 'Approved',
        cardBrand: savedCard.cardBrand,
        cardLast4: savedCard.last4,
      });

      if (metadata.autoRefund !== false) {
        await triggerPaystackRefund(settings.cardSecretKey, reference);
      }

      return {
        success: true,
        purpose: 'ADD_CARD',
        card: savedCard,
        message: `${formatCardLabel(savedCard.cardBrand, savedCard.last4)} saved for automated billing! The verification hold has been automatically refunded.`,
        redirectUrl: '/subscription',
      };
    }

    // Handle SUBSCRIPTION_PAYMENT flow
    if (!invoiceId) {
      return {
        success: false,
        purpose: 'SUBSCRIPTION_PAYMENT',
        message: 'Subscription invoice reference was missing from payment metadata.',
        redirectUrl: '/subscription/pay',
      };
    }

    const invoice = await SubscriptionModel.findSubscriptionInvoiceWithDetails(invoiceId, tenantId);
    if (!invoice) {
      return {
        success: false,
        purpose: 'SUBSCRIPTION_PAYMENT',
        message: 'Subscription invoice not found.',
        redirectUrl: '/subscription/pay',
      };
    }

    const amountKes = parseFloat(String(invoice.total_amount || 0));
    const expectedAmount =
      currency === 'USD'
        ? resolveSubscriptionInvoiceUsd(amountKes, invoice, settings.paypalExchangeRate || 130, 0.5)
        : amountKes;
    const tolerance = currency === 'USD' ? 0.05 : 1;
    if (paidAmount < expectedAmount - tolerance) {
      const errMsg = `Paystack payment amount (${currency} ${paidAmount.toFixed(2)}) is less than invoice total (${currency} ${expectedAmount.toFixed(2)}).`;
      await TenantCardModel.recordChargeAttempt({
        tenantId,
        subscriptionInvoiceId: invoice.id,
        cardId: savedCard?.id || null,
        reference,
        chargeType: 'CHECKOUT',
        amount: paidAmount,
        currency,
        status: 'FAILED',
        gatewayResponse: 'Amount mismatch',
        errorMessage: errMsg,
        cardBrand,
        cardLast4,
      });
      await SubscriptionModel.recordBillingError(tenantId, errMsg);
      return {
        success: false,
        purpose: 'SUBSCRIPTION_PAYMENT',
        message: errMsg,
        redirectUrl: '/subscription/pay',
      };
    }

    if (invoice.status !== 'PAID') {
      const intervalMonths = parseInt(invoice.interval_months, 10) || 1;
      const { newExpiryDate } = await SubscriptionModel.settleSubscriptionPaymentTx({
        tenantId,
        tenantName: invoice.tenant_name,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoice_number,
        planId: invoice.plan_id,
        amount: expectedAmount,
        intervalMonths,
        method: 'CARD_PAYSTACK',
        cleanRef: reference,
        phoneNumber: null,
      });

      if (savedCard) {
        await SubscriptionModel.setAutoRenew(tenantId, true);
        await TenantCardModel.markCardChargeSuccess(savedCard.id, tenantId);
      }

      await sendSubscriptionPaidEmail({
        tenantId,
        tenantName: invoice.tenant_name,
        tenantEmail: invoice.tenant_email,
        planName: invoice.plan_name || 'Standard',
        invoiceNumber: invoice.invoice_number,
        amount: expectedAmount,
        reference,
        cardLabel: formatCardLabel(cardBrand, cardLast4),
        newExpiryDate,
      });
    }

    await TenantCardModel.recordChargeAttempt({
      tenantId,
      subscriptionInvoiceId: invoice.id,
      cardId: savedCard?.id || null,
      reference,
      chargeType: 'CHECKOUT',
      amount: expectedAmount,
      currency,
      status: 'SUCCESS',
      gatewayResponse: txData.gateway_response || 'Approved',
      cardBrand,
      cardLast4,
    });

    const savedNote = savedCard
      ? ` Your card (${formatCardLabel(savedCard.cardBrand, savedCard.last4)}) has been saved for automated renewals.`
      : '';

    return {
      success: true,
      purpose: 'SUBSCRIPTION_PAYMENT',
      card: savedCard,
      message: `Card payment confirmed! Your ${invoice.plan_name || 'Standard'} subscription is active.${savedNote}`,
      redirectUrl: '/dashboard',
    };
  }

  /**
   * Charge a saved reusable Paystack card via /transaction/charge_authorization.
   * Used for BOTH:
   *  - One-click saved-card checkout on /subscription/pay
   *  - Automated background subscription renewal when a billing period expires
   * Always records and returns the exact Paystack decline/error message on failure.
   */
  static async chargeSavedCard(params: {
    tenantId: string;
    invoiceId: string;
    cardId?: string | null;
    chargeType: 'SAVED_CARD_MANUAL' | 'AUTO_RENEWAL';
  }): Promise<{
    success: boolean;
    statusCode: number;
    reference?: string;
    card?: TenantPaymentCard | null;
    gatewayResponse?: string | null;
    errorMessage?: string;
    message: string;
    newExpiryDate?: Date;
    redirectUrl?: string;
  }> {
    const settings = await PlatformPaymentSettingsModel.getSettings();
    if (!isPaystackConfigured(settings)) {
      return {
        success: false,
        statusCode: 400,
        errorMessage: 'Paystack card payments are not configured.',
        message: 'Paystack card payments are not configured.',
      };
    }

    const card = params.cardId
      ? await TenantCardModel.findByIdForTenant(params.cardId, params.tenantId)
      : await TenantCardModel.findDefaultForTenant(params.tenantId);

    if (!card) {
      return {
        success: false,
        statusCode: 404,
        errorMessage: 'No saved card found. Please add a card or pay with a new card.',
        message: 'No saved card found. Please add a card or pay with a new card.',
      };
    }

    if (!card.reusable || !card.authorizationCode) {
      const msg = formatPaystackError('This card is not eligible for automated recurring charges.', card.cardBrand, card.last4);
      await TenantCardModel.markCardChargeFailure(card.id, params.tenantId, msg);
      await SubscriptionModel.recordBillingError(params.tenantId, msg, params.chargeType === 'AUTO_RENEWAL');
      return { success: false, statusCode: 402, card, errorMessage: msg, message: msg };
    }

    const invoice = await SubscriptionModel.findSubscriptionInvoiceWithDetails(params.invoiceId, params.tenantId);
    if (!invoice) {
      return {
        success: false,
        statusCode: 404,
        card,
        errorMessage: 'Subscription invoice not found.',
        message: 'Subscription invoice not found.',
      };
    }

    if (invoice.status === 'PAID') {
      return {
        success: true,
        statusCode: 200,
        card,
        message: 'Subscription invoice is already paid.',
        redirectUrl: '/dashboard',
      };
    }

    const amountKes = parseFloat(String(invoice.total_amount || 0));
    const currency = (settings.paystackCurrency || 'KES').toUpperCase();
    const amount =
      currency === 'USD'
        ? resolveSubscriptionInvoiceUsd(amountKes, invoice, settings.paypalExchangeRate || 130, 0.5)
        : amountKes;
    const amountMinor = Math.round(amount * 100);
    const prefix = params.chargeType === 'AUTO_RENEWAL' ? 'AUTO_PS' : 'SAVED_PS';
    const reference = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    await TenantCardModel.recordChargeAttempt({
      tenantId: params.tenantId,
      subscriptionInvoiceId: invoice.id,
      cardId: card.id,
      reference,
      chargeType: params.chargeType,
      amount,
      currency,
      status: 'PENDING',
      cardBrand: card.cardBrand,
      cardLast4: card.last4,
    });

    try {
      const chargeRes = await axios.post(
        `${getPaystackApiBase()}/transaction/charge_authorization`,
        {
          authorization_code: card.authorizationCode,
          email: card.customerEmail,
          amount: amountMinor,
          currency,
          reference,
          metadata: {
            purpose: 'SUBSCRIPTION_PAYMENT',
            tenantId: params.tenantId,
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoice_number,
            cardId: card.id,
            chargeType: params.chargeType,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${settings.cardSecretKey}`,
            'Content-Type': 'application/json',
          },
          timeout: 18000,
        }
      );

      const data = chargeRes.data?.data;
      const isChargeSuccess = Boolean(chargeRes.data?.status && data && data.status === 'success');

      if (!isChargeSuccess) {
        const rawReason =
          data?.gateway_response ||
          chargeRes.data?.message ||
          (data?.status ? `Transaction ${data.status}` : 'Card charge declined.');
        const errMsg = formatPaystackError(rawReason, card.cardBrand, card.last4);

        await TenantCardModel.recordChargeAttempt({
          tenantId: params.tenantId,
          subscriptionInvoiceId: invoice.id,
          cardId: card.id,
          reference,
          chargeType: params.chargeType,
          amount,
          currency,
          status: 'FAILED',
          gatewayResponse: rawReason,
          errorMessage: errMsg,
          cardBrand: card.cardBrand,
          cardLast4: card.last4,
        });
        await TenantCardModel.markCardChargeFailure(card.id, params.tenantId, errMsg);
        await SubscriptionModel.recordBillingError(params.tenantId, errMsg, params.chargeType === 'AUTO_RENEWAL');

        psLogger.warn('Paystack saved card charge declined', {
          tenantId: params.tenantId,
          cardId: card.id,
          last4: card.last4,
          chargeType: params.chargeType,
          gatewayResponse: rawReason,
        });

        return {
          success: false,
          statusCode: 402,
          reference,
          card,
          gatewayResponse: rawReason,
          errorMessage: errMsg,
          message: errMsg,
        };
      }

      // Charge succeeded! Settle subscription atomically & clear any previous billing error
      const intervalMonths = parseInt(invoice.interval_months, 10) || 1;
      const { newExpiryDate } = await SubscriptionModel.settleSubscriptionPaymentTx({
        tenantId: params.tenantId,
        tenantName: invoice.tenant_name,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoice_number,
        planId: invoice.plan_id,
        amount,
        intervalMonths,
        method: 'CARD_PAYSTACK',
        cleanRef: reference,
        phoneNumber: null,
      });

      await TenantCardModel.markCardChargeSuccess(card.id, params.tenantId);
      await TenantCardModel.recordChargeAttempt({
        tenantId: params.tenantId,
        subscriptionInvoiceId: invoice.id,
        cardId: card.id,
        reference,
        chargeType: params.chargeType,
        amount,
        currency,
        status: 'SUCCESS',
        gatewayResponse: data.gateway_response || 'Approved',
        cardBrand: card.cardBrand,
        cardLast4: card.last4,
      });

      await sendSubscriptionPaidEmail({
        tenantId: params.tenantId,
        tenantName: invoice.tenant_name,
        tenantEmail: invoice.tenant_email,
        planName: invoice.plan_name || 'Standard',
        invoiceNumber: invoice.invoice_number,
        amount,
        reference,
        cardLabel: formatCardLabel(card.cardBrand, card.last4),
        newExpiryDate,
      });

      psLogger.info('Paystack saved card charged & subscription settled', {
        tenantId: params.tenantId,
        invoiceNumber: invoice.invoice_number,
        last4: card.last4,
        chargeType: params.chargeType,
      });

      return {
        success: true,
        statusCode: 200,
        reference,
        card,
        newExpiryDate,
        message: `Charged ${formatKES(amount)} to ${formatCardLabel(card.cardBrand, card.last4)}. Your subscription is active!`,
        redirectUrl: '/dashboard',
      };
    } catch (err: any) {
      const rawReason =
        err?.response?.data?.data?.gateway_response ||
        err?.response?.data?.message ||
        err?.message ||
        'Unable to charge card through Paystack.';
      const errMsg = formatPaystackError(rawReason, card.cardBrand, card.last4);

      await TenantCardModel.recordChargeAttempt({
        tenantId: params.tenantId,
        subscriptionInvoiceId: invoice.id,
        cardId: card.id,
        reference,
        chargeType: params.chargeType,
        amount,
        currency,
        status: 'FAILED',
        gatewayResponse: rawReason,
        errorMessage: errMsg,
        cardBrand: card.cardBrand,
        cardLast4: card.last4,
      });
      await TenantCardModel.markCardChargeFailure(card.id, params.tenantId, errMsg);
      await SubscriptionModel.recordBillingError(params.tenantId, errMsg, params.chargeType === 'AUTO_RENEWAL');

      psLogger.warn('Paystack saved card charge error', {
        tenantId: params.tenantId,
        cardId: card.id,
        error: rawReason,
      });

      return {
        success: false,
        statusCode: 402,
        reference,
        card,
        gatewayResponse: rawReason,
        errorMessage: errMsg,
        message: errMsg,
      };
    }
  }

  /**
   * Public Webhook: Paystack Events (HMAC-SHA512 verified)
   * POST /api/payments/platform/paystack/webhook
   */
  static async handlePaystackWebhook(req: Request, res: Response): Promise<void> {
    try {
      const signature = String(req.headers['x-paystack-signature'] || '').trim();
      const rawBody: Buffer | undefined = (req as any).rawBody;
      const settings = await PlatformPaymentSettingsModel.getSettings();

      if (!signature || !rawBody || isPlaceholderCredential(settings.cardSecretKey)) {
        res.status(401).json({ received: false, error: 'Invalid webhook signature' });
        return;
      }

      const expectedSig = crypto
        .createHmac('sha512', settings.cardSecretKey)
        .update(rawBody)
        .digest('hex');

      const sigBuf = Buffer.from(signature, 'utf8');
      const expBuf = Buffer.from(expectedSig, 'utf8');
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        psLogger.warn('Rejected Paystack webhook with invalid HMAC signature');
        res.status(401).json({ received: false, error: 'Invalid webhook signature' });
        return;
      }

      const event = String(req.body?.event || '');
      const data = req.body?.data || {};
      const reference = String(data.reference || '').trim();

      // Tenant invoices collected through the platform's account (shared card channel)
      // carry PC- references and are verified and settled by the tenant gateway service.
      if ((event === 'charge.success' || event === 'charge.failed') && reference.startsWith('PC-')) {
        const { handlePlatformCollectionPaystackEvent } = await import('./tenantGateway.service');
        await handlePlatformCollectionPaystackEvent(reference);
      } else if (event === 'charge.success' && reference) {
        await PaystackBillingService.verifyAndProcessTransaction(reference);
      } else if (event === 'charge.failed' && reference) {
        const metadata = (data.metadata && typeof data.metadata === 'object') ? data.metadata : {};
        const existingAttempt = await TenantCardModel.findAttemptByReference(reference);
        const tenantId = String(metadata.tenantId || existingAttempt?.tenantId || '').trim();
        if (tenantId) {
          const auth = data.authorization || {};
          const brand = auth.brand || existingAttempt?.cardBrand || 'card';
          const last4 = auth.last4 || existingAttempt?.cardLast4 || null;
          const gatewayResp = data.gateway_response || data.message || 'Card payment failed';
          const errMsg = formatPaystackError(gatewayResp, brand, last4);
          const cardId = metadata.cardId || existingAttempt?.cardId || null;

          await TenantCardModel.recordChargeAttempt({
            tenantId,
            subscriptionInvoiceId: metadata.invoiceId || existingAttempt?.subscriptionInvoiceId || null,
            cardId,
            reference,
            chargeType: (metadata.chargeType as any) || existingAttempt?.chargeType || 'CHECKOUT',
            amount: Number(data.amount || 0) / 100 || existingAttempt?.amount || 0,
            currency: String(data.currency || settings.paystackCurrency || 'KES').toUpperCase(),
            status: 'FAILED',
            gatewayResponse: gatewayResp,
            errorMessage: errMsg,
            cardBrand: brand,
            cardLast4: last4,
          });
          if (cardId) {
            await TenantCardModel.markCardChargeFailure(cardId, tenantId, errMsg);
          }
          await SubscriptionModel.recordBillingError(tenantId, errMsg);
        }
      }

      res.status(200).json({ received: true });
    } catch (err: any) {
      psLogger.error('Paystack webhook processing error', { error: err?.message });
      res.status(200).json({ received: true });
    }
  }
}

export default PaystackBillingService;
