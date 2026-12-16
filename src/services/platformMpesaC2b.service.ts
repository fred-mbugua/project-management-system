// ══════════════════════════════════════════════════════════════════════
// Platform Safaricom M-Pesa C2B & Subscription STK Reconciliation Service
// Handles SuperAdmin-configured platform C2B API for:
//  - Subscription renewal invoices (SUB-INV-YYYY-XXXXXX)
//  - Pay-Per-Document unlocks (INV-YYYY-XXXX / QUO-YYYY-XXXX)
//  - Live subscription STK Push callbacks & Daraja STK query fallback
// ══════════════════════════════════════════════════════════════════════

import { Request, Response } from 'express';
import axios from 'axios';
import crypto from 'crypto';
import PlatformMpesaC2bModel from '../models/platformMpesaC2b.model';
import PlatformPaymentSettingsModel, {
  PlatformPaymentSettings,
  isPlaceholderCredential,
} from '../models/platformSettings.model';
import { SubscriptionModel } from '../models/subscription.model';
import { markDocumentUnlocked, DocUnlockType } from './docUnlock.service';
import emailService from './email.service';
import appConfig from '../config/app';
import { formatKES } from '../utils/taxCalculator';
import logger from '../utils/logger';

const platC2bLogger = logger.child('PlatformMpesaC2bService');

export function getEffectivePlatformC2bShortcode(settings: PlatformPaymentSettings | null | undefined): string {
  if (!settings) return '';
  return String(settings.mpesaC2bShortcode || settings.mpesaShortcode || '').trim();
}

export function getEffectivePlatformC2bEnvironment(
  settings: PlatformPaymentSettings | null | undefined
): 'sandbox' | 'production' {
  if (!settings) return 'production';
  if (settings.mpesaC2bEnvironment === 'sandbox' || settings.mpesaC2bEnvironment === 'production') {
    return settings.mpesaC2bEnvironment;
  }
  return settings.mpesaEnvironment === 'sandbox' ? 'sandbox' : 'production';
}

export function getEffectivePlatformC2bShortcodeType(
  settings: PlatformPaymentSettings | null | undefined
): 'PAYBILL' | 'TILL' {
  if (!settings) return 'PAYBILL';
  if (settings.mpesaC2bShortcodeType === 'PAYBILL' || settings.mpesaC2bShortcodeType === 'TILL') {
    return settings.mpesaC2bShortcodeType;
  }
  return settings.mpesaShortcodeType === 'TILL' ? 'TILL' : 'PAYBILL';
}

export function getEffectivePlatformC2bConsumerKey(settings: PlatformPaymentSettings | null | undefined): string {
  if (!settings) return '';
  return String(settings.mpesaC2bConsumerKey || settings.mpesaConsumerKey || '').trim();
}

export function getEffectivePlatformC2bConsumerSecret(settings: PlatformPaymentSettings | null | undefined): string {
  if (!settings) return '';
  return String(settings.mpesaC2bConsumerSecret || settings.mpesaConsumerSecret || '').trim();
}

/**
 * Manual M-Pesa (Paybill / Till) is ONLY displayed on subscription renewal &
 * pay-per-document checkout when Platform C2B API is toggled ON, credentials +
 * shortcode are configured, and C2B URLs have been registered with Safaricom.
 */
export function isPlatformC2bConfigured(settings: PlatformPaymentSettings | null | undefined): boolean {
  if (!settings || !settings.mpesaC2bEnabled) return false;
  const shortcode = getEffectivePlatformC2bShortcode(settings);
  const key = getEffectivePlatformC2bConsumerKey(settings);
  const secret = getEffectivePlatformC2bConsumerSecret(settings);
  const token = String(settings.mpesaC2bWebhookToken || '').trim();
  return Boolean(
    shortcode &&
      !isPlaceholderCredential(key) &&
      !isPlaceholderCredential(secret) &&
      token &&
      settings.mpesaC2bRegisteredAt
  );
}

export function getPlatformC2bUrls(webhookToken: string, baseUrl?: string): {
  validationUrl: string;
  confirmationUrl: string;
} {
  const cleanBase = String(baseUrl || appConfig.appUrl || 'http://localhost:3002').replace(/\/$/, '');
  const cleanToken = encodeURIComponent(String(webhookToken || '').trim());
  // Note: Safaricom Daraja rejects C2B URLs containing reserved words like "mpesa" or "safaricom"
  return {
    validationUrl: `${cleanBase}/api/payments/platform/c2b/${cleanToken}/validate`,
    confirmationUrl: `${cleanBase}/api/payments/platform/c2b/${cleanToken}/confirm`,
  };
}

export function normalizePlatformBillRef(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Register Platform C2B Validation & Confirmation URLs with Safaricom Daraja
 */
export async function registerPlatformC2bUrls(params: {
  shortcode: string;
  consumerKey: string;
  consumerSecret: string;
  environment: 'sandbox' | 'production';
  responseType: 'Completed' | 'Cancelled';
  webhookToken: string;
  baseUrl?: string;
}): Promise<{
  success: boolean;
  message: string;
  alreadyRegistered?: boolean;
  validationUrl: string;
  confirmationUrl: string;
}> {
  const isProd = params.environment === 'production';
  const baseApi = isProd ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
  const { validationUrl, confirmationUrl } = getPlatformC2bUrls(params.webhookToken, params.baseUrl);

  if (
    !params.shortcode ||
    isPlaceholderCredential(params.consumerKey) ||
    isPlaceholderCredential(params.consumerSecret)
  ) {
    return {
      success: false,
      message: 'Platform shortcode, consumer key and consumer secret are required before registering C2B URLs.',
      validationUrl,
      confirmationUrl,
    };
  }

  try {
    const authHeader = Buffer.from(`${params.consumerKey.trim()}:${params.consumerSecret.trim()}`).toString('base64');
    const tokenRes = await axios.get(`${baseApi}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${authHeader}` },
      timeout: 10000,
    });

    const accessToken = tokenRes.data?.access_token;
    if (!accessToken) {
      return {
        success: false,
        message: 'Safaricom OAuth did not return an access token. Verify Consumer Key and Consumer Secret.',
        validationUrl,
        confirmationUrl,
      };
    }

    const payload = {
      ShortCode: params.shortcode.trim(),
      ResponseType: params.responseType === 'Cancelled' ? 'Cancelled' : 'Completed',
      ConfirmationURL: confirmationUrl,
      ValidationURL: validationUrl,
    };

    let regRes: any;
    try {
      regRes = await axios.post(`${baseApi}/mpesa/c2b/v2/registerurl`, payload, {
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        timeout: 12000,
      });
    } catch (v2Err: any) {
      const v2Status = v2Err?.response?.status;
      const v2Text = JSON.stringify(v2Err?.response?.data || '').toLowerCase();
      if (v2Text.includes('already registered') || v2Text.includes('url already exist')) {
        await PlatformPaymentSettingsModel.updateSettings({
          mpesaC2bEnabled: true,
          mpesaC2bRegisteredAt: new Date(),
        });
        return {
          success: true,
          alreadyRegistered: true,
          message: `Safaricom confirmed Platform C2B URLs are already registered for shortcode ${params.shortcode}. Manual Paybill/Till auto-reconciliation is now active.`,
          validationUrl,
          confirmationUrl,
        };
      }
      if (v2Status === 404 || !isProd) {
        regRes = await axios.post(`${baseApi}/mpesa/c2b/v1/registerurl`, payload, {
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          timeout: 12000,
        });
      } else {
        throw v2Err;
      }
    }

    const respCode = String(regRes?.data?.ResponseCode ?? '');
    const respDesc = String(regRes?.data?.ResponseDescription || 'Platform C2B URLs registered successfully.');

    if (respCode === '0' || respCode === '00000000' || respDesc.toLowerCase().includes('success')) {
      await PlatformPaymentSettingsModel.updateSettings({
        mpesaC2bEnabled: true,
        mpesaC2bRegisteredAt: new Date(),
      });
      return {
        success: true,
        message: `Platform C2B Validation & Confirmation URLs registered with Safaricom (${isProd ? 'LIVE' : 'SANDBOX'}) for shortcode ${params.shortcode}.`,
        validationUrl,
        confirmationUrl,
      };
    }

    return {
      success: false,
      message: `Safaricom rejected Platform C2B URL registration: ${respDesc}`,
      validationUrl,
      confirmationUrl,
    };
  } catch (err: any) {
    const remoteMsg =
      err?.response?.data?.errorMessage ||
      err?.response?.data?.ResponseDescription ||
      err?.message ||
      'Daraja C2B registration request failed.';
    if (String(remoteMsg).toLowerCase().includes('already registered')) {
      await PlatformPaymentSettingsModel.updateSettings({
        mpesaC2bEnabled: true,
        mpesaC2bRegisteredAt: new Date(),
      });
      return {
        success: true,
        alreadyRegistered: true,
        message: `Platform C2B URLs are already registered on Safaricom for shortcode ${params.shortcode}. Auto-reconciliation is active.`,
        validationUrl,
        confirmationUrl,
      };
    }
    platC2bLogger.warn('Platform C2B registerurl failed', { error: remoteMsg });
    return {
      success: false,
      message: `Daraja C2B Registration Error: ${remoteMsg}`,
      validationUrl,
      confirmationUrl,
    };
  }
}

async function verifyWebhookToken(incomingToken: string): Promise<PlatformPaymentSettings | null> {
  const clean = String(incomingToken || '').trim();
  if (!clean || clean.length < 16) return null;

  const settings = await PlatformPaymentSettingsModel.getSettings();
  const expected = String(settings.mpesaC2bWebhookToken || '').trim();
  if (!expected || expected.length !== clean.length) return null;

  const match = crypto.timingSafeEqual(Buffer.from(clean), Buffer.from(expected));
  return match ? settings : null;
}

/**
 * Find an open UNPAID subscription invoice matching BillRefNumber (exact or normalized)
 */
async function findUnpaidSubInvoiceByBillRef(billRef: string): Promise<any | null> {
  const cleanRef = String(billRef || '').trim().toUpperCase();
  const normRef = normalizePlatformBillRef(cleanRef);
  if (!cleanRef) return null;

  return PlatformMpesaC2bModel.findUnpaidSubInvoiceByBillRef(cleanRef, normRef);
}

/**
 * Find a locked Pay-Per-Document invoice or quotation matching BillRefNumber
 */
async function findLockedDocByBillRef(billRef: string): Promise<{ docType: DocUnlockType; doc: any } | null> {
  const cleanRef = String(billRef || '').trim().toUpperCase();
  const normRef = normalizePlatformBillRef(cleanRef);
  if (!cleanRef || normRef.length < 4) return null;

  const invRow = await PlatformMpesaC2bModel.findLockedInvoiceByBillRef(cleanRef, normRef);
  if (invRow) {
    return { docType: 'INVOICE', doc: invRow };
  }

  const quoRow = await PlatformMpesaC2bModel.findLockedQuotationByBillRef(cleanRef, normRef);
  if (quoRow) {
    return { docType: 'QUOTATION', doc: quoRow };
  }

  return null;
}

async function settleSubscriptionAndEmail(params: {
  invoice: any;
  method: string;
  cleanRef: string;
  phoneNumber: string | null;
}): Promise<{ newExpiryDate: Date }> {
  const intervalMonths = parseInt(params.invoice.interval_months, 10) || 1;
  const amount = parseFloat(String(params.invoice.total_amount || 0));

  const { newExpiryDate } = await SubscriptionModel.settleSubscriptionPaymentTx({
    tenantId: params.invoice.tenant_id,
    tenantName: params.invoice.tenant_name,
    invoiceId: params.invoice.id,
    invoiceNumber: params.invoice.invoice_number,
    planId: params.invoice.plan_id,
    amount,
    intervalMonths,
    method: params.method,
    cleanRef: params.cleanRef,
    phoneNumber: params.phoneNumber,
  });

  // Non-blocking confirmation email
  SubscriptionModel.findTenantOwnerContact(params.invoice.tenant_id)
    .then(async (ownerContact) => {
      const ownerEmail = ownerContact?.email || params.invoice.tenant_email;
      if (!ownerEmail) return;
      const ownerName = ownerContact?.first_name
        ? `${ownerContact.first_name} ${ownerContact.last_name || ''}`.trim()
        : params.invoice.tenant_name;
      const emailHtml = emailService.generateSubscriptionPaymentSuccessEmailHtml({
        tenantName: params.invoice.tenant_name,
        recipientName: ownerName,
        planName: params.invoice.plan_name || 'Standard',
        invoiceNumber: params.invoice.invoice_number,
        amountPaidFormatted: formatKES(amount),
        paymentMethod: params.method === 'MPESA_STK' ? 'M-Pesa STK Push' : 'M-Pesa Paybill / Till',
        paymentReference: params.cleanRef,
        newExpiryDateFormatted: newExpiryDate.toLocaleDateString('en-KE', { dateStyle: 'full' }),
        portalUrl: `${appConfig.appUrl}/dashboard`,
      });
      emailService.queueEmail(
        {
          stream: 'ACCOUNT',
          to: ownerEmail,
          subject: `Payment Confirmed: Subscription Activated for ${params.invoice.tenant_name}`,
          html: emailHtml,
        },
        `subscription-paid:${params.invoice.invoice_number}:${params.cleanRef}`
      );
    })
    .catch((err) => platC2bLogger.warn('Subscription confirmation email failed', { error: String(err) }));

  return { newExpiryDate };
}

/**
 * Public Webhook: Platform M-Pesa C2B Validation URL
 * POST /api/payments/platform/mpesa/c2b/:webhookToken/validation
 */
export async function handlePlatformC2bValidation(req: Request, res: Response): Promise<void> {
  try {
    const settings = await verifyWebhookToken(String(req.params.webhookToken || ''));
    if (!settings || !settings.mpesaC2bEnabled) {
      res.status(200).json({ ResultCode: 'C2B00016', ResultDesc: 'Rejected' });
      return;
    }

    const body = req.body || {};
    const billRef = String(body.BillRefNumber || '').trim();

    if (settings.mpesaC2bResponseType === 'Cancelled' && billRef) {
      const subInv = await findUnpaidSubInvoiceByBillRef(billRef);
      const lockedDoc = subInv ? null : await findLockedDocByBillRef(billRef);
      if (!subInv && !lockedDoc) {
        platC2bLogger.info('Platform C2B validation rejected unknown reference', { billRef });
        res.status(200).json({ ResultCode: 'C2B00012', ResultDesc: 'Invalid Account Number' });
        return;
      }
    }

    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (err: any) {
    platC2bLogger.error('Platform C2B validation error', { error: err?.message });
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  }
}

/**
 * Public Webhook: Platform M-Pesa C2B Confirmation URL
 * POST /api/payments/platform/mpesa/c2b/:webhookToken/confirmation
 * Automatically reconciles manual M-Pesa subscription payments & doc unlock payments.
 */
export async function handlePlatformC2bConfirmation(req: Request, res: Response): Promise<void> {
  try {
    const settings = await verifyWebhookToken(String(req.params.webhookToken || ''));
    if (!settings || !settings.mpesaC2bEnabled) {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    const body = req.body || {};
    const transId = String(body.TransID || '').trim().toUpperCase();
    const transAmount = parseFloat(String(body.TransAmount || 0)) || 0;
    const billRefNumber = String(body.BillRefNumber || '').trim();
    const businessShortCode = String(body.BusinessShortCode || '').trim();
    const msisdn = body.MSISDN ? String(body.MSISDN).trim() : null;
    const transType = body.TransactionType ? String(body.TransactionType).trim() : 'Pay Bill';
    const transTime = body.TransTime ? String(body.TransTime).trim() : null;
    const payerName =
      [body.FirstName, body.MiddleName, body.LastName]
        .filter((p) => p && String(p).trim())
        .map((p) => String(p).trim())
        .join(' ') || null;

    if (!transId || transAmount <= 0) {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    const txRow = await PlatformMpesaC2bModel.insertC2bTransaction({
      transId,
      transType,
      transTime,
      transAmount,
      businessShortCode: businessShortCode || null,
      billRefNumber: billRefNumber || null,
      msisdn,
      payerName,
      rawPayloadJson: JSON.stringify(body),
    });
    if (!txRow) {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    // 0. Tenant invoice prompts sent through the platform's shortcode (shared M-Pesa channel)
    // use PCxxxxxxxx account references. They are settled by the STK flow, so never match them
    // against subscription or pay-per-document invoices here.
    if (/^PC[A-Z0-9]{8}$/i.test(billRefNumber)) {
      platC2bLogger.info('Platform C2B confirmation for a shared-channel tenant collection; left to the STK flow', {
        billRefNumber,
        transId,
        transAmount,
      });
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    // 1. Try matching an unpaid Subscription Invoice
    const subInv = await findUnpaidSubInvoiceByBillRef(billRefNumber);
    if (subInv && transAmount >= parseFloat(String(subInv.total_amount || 0)) - 1) {
      await settleSubscriptionAndEmail({
        invoice: subInv,
        method: 'MPESA_PAYBILL',
        cleanRef: transId,
        phoneNumber: msisdn,
      });
      await PlatformMpesaC2bModel.markC2bTransactionReconciled({
        txId: txRow.id,
        targetType: 'SUBSCRIPTION_INVOICE',
        targetId: subInv.id,
        tenantId: subInv.tenant_id,
      });
      platC2bLogger.info('Platform C2B auto-reconciled subscription invoice', {
        invoiceNumber: subInv.invoice_number,
        tenantId: subInv.tenant_id,
        transId,
        transAmount,
      });
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    // 2. Try matching a locked Pay-Per-Document Invoice or Quotation
    const lockedDoc = await findLockedDocByBillRef(billRefNumber);
    if (lockedDoc) {
      const requiredAmt =
        parseFloat(String(lockedDoc.doc.doc_payment_amount || 0)) ||
        (lockedDoc.docType === 'INVOICE' ? settings.payPerInvoicePrice : settings.payPerQuotationPrice);
      if (transAmount >= requiredAmt - 0.5) {
        await markDocumentUnlocked({
          docType: lockedDoc.docType,
          docId: lockedDoc.doc.id,
          tenantId: lockedDoc.doc.tenant_id,
          mpesaReceipt: transId,
          phoneNumber: msisdn,
          amount: transAmount,
        });
        await PlatformMpesaC2bModel.markC2bTransactionReconciled({
          txId: txRow.id,
          targetType: lockedDoc.docType === 'INVOICE' ? 'DOC_UNLOCK_INVOICE' : 'DOC_UNLOCK_QUOTATION',
          targetId: lockedDoc.doc.id,
          tenantId: lockedDoc.doc.tenant_id,
        });
        platC2bLogger.info('Platform C2B auto-unlocked pay-per-document', {
          docType: lockedDoc.docType,
          docNumber: lockedDoc.doc.doc_number,
          transId,
        });
      }
    }

    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (err: any) {
    platC2bLogger.error('Platform C2B confirmation error', { error: err?.message });
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  }
}

/**
 * Reconcile a customer-entered M-Pesa code against verified Platform C2B ledger
 * for a Subscription Renewal Invoice.
 */
export async function reconcilePlatformC2bForSubscription(params: {
  tenantId: string;
  invoiceId: string;
  transCode: string;
}): Promise<{
  statusCode: number;
  payload: Record<string, any>;
  flashSuccess?: string;
}> {
  const settings = await PlatformPaymentSettingsModel.getSettings();
  if (!isPlatformC2bConfigured(settings)) {
    return {
      statusCode: 403,
      payload: {
        success: false,
        message: 'Manual M-Pesa Paybill / Till is not enabled. Please use M-Pesa STK Push.',
      },
    };
  }

  const cleanCode = String(params.transCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleanCode.length < 8 || cleanCode.length > 20) {
    return {
      statusCode: 400,
      payload: { success: false, message: 'Please enter a valid M-Pesa confirmation code (e.g. QGH47DX89K).' },
    };
  }

  const invoice = await SubscriptionModel.findSubscriptionInvoiceWithDetails(params.invoiceId, params.tenantId);
  if (!invoice) {
    return { statusCode: 404, payload: { success: false, message: 'Subscription invoice not found.' } };
  }
  if (invoice.status === 'PAID') {
    return {
      statusCode: 200,
      payload: { success: true, message: 'This invoice is already paid and active.', redirectUrl: '/dashboard' },
    };
  }

  const tx = await PlatformMpesaC2bModel.findC2bTransactionByCode(cleanCode);
  if (!tx) {
    const shortcode = getEffectivePlatformC2bShortcode(settings);
    return {
      statusCode: 404,
      payload: {
        success: false,
        message: `No confirmed M-Pesa C2B payment has arrived yet for code ${cleanCode}. If you just paid to ${shortcode}, please wait 10–15 seconds and click Verify again.`,
      },
    };
  }

  if (tx.status === 'RECONCILED') {
    if (tx.target_type === 'SUBSCRIPTION_INVOICE' && tx.target_id === invoice.id) {
      return {
        statusCode: 200,
        payload: { success: true, message: 'Payment already reconciled.', redirectUrl: '/dashboard' },
      };
    }
    return {
      statusCode: 409,
      payload: { success: false, message: `M-Pesa code ${cleanCode} has already been used for another payment.` },
    };
  }

  const paidAmount = parseFloat(String(tx.trans_amount || 0));
  const requiredAmount = parseFloat(String(invoice.total_amount || 0));
  if (paidAmount < requiredAmount - 1) {
    return {
      statusCode: 400,
      payload: {
        success: false,
        message: `M-Pesa payment ${cleanCode} was for ${formatKES(paidAmount)}, which is less than the required ${formatKES(requiredAmount)}.`,
      },
    };
  }

  await settleSubscriptionAndEmail({
    invoice,
    method: 'MPESA_PAYBILL',
    cleanRef: cleanCode,
    phoneNumber: tx.msisdn || null,
  });

  await PlatformMpesaC2bModel.markC2bTransactionReconciled({
    txId: tx.id,
    targetType: 'SUBSCRIPTION_INVOICE',
    targetId: invoice.id,
    tenantId: params.tenantId,
  });

  return {
    statusCode: 200,
    flashSuccess: `M-Pesa payment ${cleanCode} verified! Your ${invoice.plan_name || 'Standard'} subscription is now active.`,
    payload: {
      success: true,
      message: 'Payment reconciled! Workspace active.',
      redirectUrl: '/dashboard',
    },
  };
}

/**
 * Reconcile a customer-entered M-Pesa code against verified Platform C2B ledger
 * for Pay-Per-Document unlock.
 */
export async function reconcilePlatformC2bForDocUnlock(params: {
  tenantId: string;
  docType: DocUnlockType;
  docId: string;
  transCode: string;
  requiredAmount: number;
}): Promise<{ statusCode: number; payload: Record<string, any> }> {
  const settings = await PlatformPaymentSettingsModel.getSettings();
  if (!isPlatformC2bConfigured(settings)) {
    return {
      statusCode: 403,
      payload: {
        success: false,
        message: 'Manual M-Pesa Paybill / Till is disabled. Please complete the M-Pesa STK Push prompt.',
      },
    };
  }

  const cleanCode = String(params.transCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleanCode.length < 8 || cleanCode.length > 20) {
    return {
      statusCode: 400,
      payload: { success: false, message: 'Please enter a valid M-Pesa confirmation code (e.g. QGH47DX89K).' },
    };
  }

  const tx = await PlatformMpesaC2bModel.findC2bTransactionByCode(cleanCode);
  if (!tx) {
    return {
      statusCode: 404,
      payload: {
        success: false,
        message: `No confirmed M-Pesa C2B payment received yet for code ${cleanCode}. Wait a few seconds and try again.`,
      },
    };
  }

  const targetType = params.docType === 'INVOICE' ? 'DOC_UNLOCK_INVOICE' : 'DOC_UNLOCK_QUOTATION';
  if (tx.status === 'RECONCILED') {
    if (tx.target_type === targetType && tx.target_id === params.docId) {
      return { statusCode: 200, payload: { success: true, message: 'Document already unlocked!' } };
    }
    return {
      statusCode: 409,
      payload: { success: false, message: `M-Pesa code ${cleanCode} has already been applied to another payment.` },
    };
  }

  const paidAmount = parseFloat(String(tx.trans_amount || 0));
  if (paidAmount < params.requiredAmount - 0.5) {
    return {
      statusCode: 400,
      payload: {
        success: false,
        message: `M-Pesa payment ${cleanCode} was for ${formatKES(paidAmount)}, less than required ${formatKES(params.requiredAmount)}.`,
      },
    };
  }

  const unlocked = await markDocumentUnlocked({
    docType: params.docType,
    docId: params.docId,
    tenantId: params.tenantId,
    mpesaReceipt: cleanCode,
    phoneNumber: tx.msisdn || null,
    amount: paidAmount,
  });

  if (!unlocked) {
    return { statusCode: 404, payload: { success: false, message: 'Document not found.' } };
  }

  await PlatformMpesaC2bModel.markC2bTransactionReconciled({
    txId: tx.id,
    targetType,
    targetId: params.docId,
    tenantId: params.tenantId,
  });

  return { statusCode: 200, payload: { success: true, message: 'M-Pesa payment reconciled! Document unlocked.' } };
}

/**
 * Public Webhook: Safaricom Daraja STK Push Callback for Subscription Renewals
 * POST /api/payments/subscription/mpesa-callback (and /subscription/mpesa-callback)
 */
export async function handlePlatformSubscriptionStkCallback(req: Request, res: Response): Promise<void> {
  try {
    const stkCallback = req.body?.Body?.stkCallback;
    if (!stkCallback || !stkCallback.CheckoutRequestID) {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    const checkoutId = String(stkCallback.CheckoutRequestID);
    const resultCode = Number(stkCallback.ResultCode);

    const invoice = await PlatformMpesaC2bModel.findSubInvoiceByCheckoutRequestId(checkoutId);
    if (!invoice || invoice.status === 'PAID') {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    if (resultCode === 0) {
      const items: any[] = stkCallback.CallbackMetadata?.Item || [];
      const receiptItem = items.find((i: any) => i.Name === 'MpesaReceiptNumber');
      const phoneItem = items.find((i: any) => i.Name === 'PhoneNumber');
      const receiptHint = receiptItem?.Value ? String(receiptItem.Value).toUpperCase() : undefined;
      const phoneHint = phoneItem?.Value ? String(phoneItem.Value) : undefined;

      // Public endpoint: the body is only a hint. Settle only once Safaricom's STK query confirms.
      const confirmed = await queryPlatformSubscriptionStkIfPending(invoice.id, invoice.tenant_id, {
        receiptHint,
        phoneHint,
      });

      if (confirmed) {
        platC2bLogger.info('Subscription invoice settled via Daraja STK Push callback', {
          invoiceNumber: invoice.invoice_number,
          tenantId: invoice.tenant_id,
          receiptNo: receiptHint,
        });
      } else {
        platC2bLogger.warn('Subscription STK callback reported success but Safaricom did not confirm it; left pending', {
          invoiceNumber: invoice.invoice_number,
          checkoutId,
        });
      }
    }

    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (err: any) {
    platC2bLogger.error('Platform subscription STK callback error', { error: err?.message });
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  }
}

/**
 * Live Daraja STK Query fallback when polling /subscription/status/:invoiceId
 */
export async function queryPlatformSubscriptionStkIfPending(
  invoiceId: string,
  tenantId: string,
  opts: { receiptHint?: string; phoneHint?: string } = {}
): Promise<boolean> {
  const invoice = await PlatformMpesaC2bModel.findSubInvoiceByIdAndTenant(invoiceId, tenantId);
  if (
    !invoice ||
    invoice.status === 'PAID' ||
    !invoice.mpesa_checkout_request_id ||
    String(invoice.mpesa_checkout_request_id).startsWith('WS_SUB_')
  ) {
    return false;
  }

  try {
    const settings = await PlatformPaymentSettingsModel.getSettings();
    if (
      !settings.mpesaEnabled ||
      isPlaceholderCredential(settings.mpesaConsumerKey) ||
      isPlaceholderCredential(settings.mpesaConsumerSecret) ||
      isPlaceholderCredential(settings.mpesaPasskey)
    ) {
      return false;
    }

    const baseApi =
      settings.mpesaEnvironment === 'production'
        ? 'https://api.safaricom.co.ke'
        : 'https://sandbox.safaricom.co.ke';
    const authHeader = Buffer.from(
      `${settings.mpesaConsumerKey.trim()}:${settings.mpesaConsumerSecret.trim()}`
    ).toString('base64');
    const tokenRes = await axios.get(`${baseApi}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${authHeader}` },
      timeout: 7000,
    });
    const accessToken = tokenRes.data?.access_token;
    if (!accessToken) return false;

    const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
    const password = Buffer.from(`${settings.mpesaShortcode}${settings.mpesaPasskey}${timestamp}`).toString('base64');
    const qRes = await axios.post(
      `${baseApi}/mpesa/stkpushquery/v1/query`,
      {
        BusinessShortCode: settings.mpesaShortcode,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: invoice.mpesa_checkout_request_id,
      },
      { headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, timeout: 7000 }
    );

    if (String(qRes.data?.ResultCode ?? '') === '0') {
      await settleSubscriptionAndEmail({
        invoice,
        method: 'MPESA_STK',
        cleanRef: opts.receiptHint || `STK_${String(invoice.mpesa_checkout_request_id).slice(-8).toUpperCase()}`,
        phoneNumber: opts.phoneHint || invoice.mpesa_phone_number || null,
      });
      return true;
    }
  } catch {
    // Still pending or transient timeout; next poll will retry
  }
  return false;
}
