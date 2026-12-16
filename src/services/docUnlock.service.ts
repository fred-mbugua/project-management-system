// ══════════════════════════════════════════════════════════════════════
// Standalone Document Helpers & Pay-Per-Document M-Pesa Unlock Service
// - Resolves existing OR inline/walk-in recipients (and optional quick project)
// - Generates collision-safe automated Invoice / Quotation numbers
// - Handles dynamic SuperAdmin KES unlock payments via Platform Daraja M-Pesa
// ══════════════════════════════════════════════════════════════════════

import axios from 'axios';
import { Request, Response } from 'express';
import appConfig from '../config/app';
import PlatformPaymentSettingsModel, { isPlaceholderCredential } from '../models/platformSettings.model';
import { DocUnlockModel, DocUnlockType } from '../models/docUnlock.model';
import { SmsModel } from '../models/sms.model';
import { SubscriptionModel } from '../models/subscription.model';
import { formatMpesaAccountReference, formatMpesaTransactionDesc } from '../utils/mpesa';
import logger from '../utils/logger';

const unlockLogger = logger.child('DocUnlockService');

export type { DocUnlockType };

export interface ResolvedRecipientResult {
  valid: boolean;
  error?: string;
  clientId: string | null;
  recipientName: string;
  recipientEmail: string | null;
  recipientPhone: string | null;
  recipientAddress: string | null;
  recipientCity: string | null;
  recipientKraPin: string | null;
}

export function isDocumentLocked(doc: any, req: Request): boolean {
  if (!doc) return false;
  if (req.user?.role === 'SUPER_ADMIN') return false;
  if ((req as any).subscriptionExempt) return false;
  return Boolean(doc.requires_doc_payment) && doc.doc_payment_status !== 'PAID';
}

export function shouldRequireDocPayment(req: Request): boolean {
  if (req.user?.role === 'SUPER_ADMIN') return false;
  if ((req as any).subscriptionExempt) return false;
  if ((req as any).isPayPerDocMode) return true;
  const isRestricted = Boolean(
    (req as any).isSubscriptionExpired ||
      (req as any).isSubscriptionCancelled ||
      (req as any).isSubscriptionRestricted
  );
  return isRestricted && (req as any).payPerDocEnabled !== false;
}

/**
 * Generate a unique sequential document number (INV-YYYY-0001 / QUO-YYYY-0001)
 */
export async function generateNextDocNumber(
  tenantId: string,
  docType: DocUnlockType,
  prefixOverride?: string | null
): Promise<string> {
  const year = new Date().getFullYear();
  const rawPrefix = (prefixOverride || (docType === 'INVOICE' ? 'INV' : 'QUO'))
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '') || (docType === 'INVOICE' ? 'INV' : 'QUO');

  const basePattern = `${rawPrefix}-${year}-`;

  const existingNumbers = await DocUnlockModel.findDocNumbersWithPrefix(tenantId, docType, basePattern);

  let maxSeq = 0;
  for (const numStr of existingNumbers) {
    const suffix = numStr.slice(basePattern.length);
    const parsed = parseInt(suffix, 10);
    if (Number.isFinite(parsed) && parsed > maxSeq) {
      maxSeq = parsed;
    }
  }

  // Fallback to total count if previous numbers used a different format
  if (maxSeq === 0) {
    maxSeq = await DocUnlockModel.countDocsByTenant(tenantId, docType);
  }

  return `${basePattern}${String(maxSeq + 1).padStart(4, '0')}`;
}

/**
 * Resolve either an existing Client ID OR standalone inline recipient details
 * (optionally saving the new client into the tenant's Clients directory).
 */
export async function resolveDocumentRecipient(
  tenantId: string,
  body: Record<string, any>
): Promise<ResolvedRecipientResult> {
  const mode = String(body.clientMode || '').trim().toLowerCase();
  const rawClientId = String(body.clientId || '').trim();
  const inlineName = String(body.recipientName || body.newClientName || '').trim();
  const inlineEmail = String(body.recipientEmail || body.newClientEmail || '').trim() || null;
  const inlinePhone = String(body.recipientPhone || body.newClientPhone || '').trim() || null;
  const inlineAddress = String(body.recipientAddress || body.newClientAddress || '').trim() || null;
  const inlineCity = String(body.recipientCity || body.newClientCity || '').trim() || null;
  const inlineKraPin = String(body.recipientKraPin || body.newClientKraPin || '').trim().toUpperCase() || null;
  const saveClient = body.saveClient === 'true' || body.saveClient === 'on' || body.saveClient === '1' || body.saveClient === true;

  // Mode 1: Existing client selected
  if (mode !== 'new' && rawClientId) {
    const c = await DocUnlockModel.findClientRecipient(rawClientId, tenantId);
    if (c) {
      return {
        valid: true,
        clientId: c.id,
        recipientName: c.name,
        recipientEmail: c.email || null,
        recipientPhone: c.phone || null,
        recipientAddress: c.address || null,
        recipientCity: c.city || null,
        recipientKraPin: c.kra_pin || null,
      };
    }
  }

  // Mode 2: Standalone / inline recipient
  if (!inlineName) {
    return {
      valid: false,
      error: 'Please select an existing client or enter a client / recipient name.',
      clientId: null,
      recipientName: '',
      recipientEmail: null,
      recipientPhone: null,
      recipientAddress: null,
      recipientCity: null,
      recipientKraPin: null,
    };
  }

  let createdClientId: string | null = null;
  if (saveClient) {
    createdClientId = await DocUnlockModel.createInlineClient(tenantId, {
      name: inlineName.slice(0, 255),
      email: inlineEmail,
      phone: inlinePhone,
      address: inlineAddress,
      city: inlineCity,
      kraPin: inlineKraPin,
    });
  }

  return {
    valid: true,
    clientId: createdClientId,
    recipientName: inlineName.slice(0, 255),
    recipientEmail: inlineEmail,
    recipientPhone: inlinePhone,
    recipientAddress: inlineAddress,
    recipientCity: inlineCity,
    recipientKraPin: inlineKraPin,
  };
}

/**
 * Optionally resolve an existing projectId OR quick-create a lightweight project inline.
 */
export async function resolveOptionalProject(
  tenantId: string,
  body: Record<string, any>,
  clientId: string | null
): Promise<string | null> {
  const rawProjectId = String(body.projectId || '').trim();
  if (rawProjectId && rawProjectId !== '__new__') {
    const foundId = await DocUnlockModel.findProjectIdForTenant(rawProjectId, tenantId);
    if (foundId) return foundId;
  }

  const quickProjectName = String(body.quickProjectName || '').trim();
  if (!quickProjectName) return null;

  const existingCount = await DocUnlockModel.countProjectsByTenant(tenantId);
  const seq = existingCount + 1;
  const code = `PRJ-${String(seq).padStart(3, '0')}`;
  return DocUnlockModel.createQuickProject(tenantId, clientId, quickProjectName.slice(0, 255), code);
}

function normalizeKenyanPhone(raw: string): string | null {
  let clean = String(raw || '').trim().replace(/[^0-9]/g, '');
  if (clean.startsWith('0')) clean = '254' + clean.substring(1);
  else if (!clean.startsWith('254') && clean.length === 9) clean = '254' + clean;
  return clean.length === 12 && clean.startsWith('254') ? clean : null;
}

async function getDarajaPlatformAuth(settings: any): Promise<{ accessToken: string; baseUrl: string; shortcode: string; passkey: string } | null> {
  const consumerKey = (settings.mpesaConsumerKey || appConfig.daraja.consumerKey || '').trim();
  const consumerSecret = (settings.mpesaConsumerSecret || appConfig.daraja.consumerSecret || '').trim();
  const passkey = (settings.mpesaPasskey || appConfig.daraja.passkey || '').trim();
  const shortcode = (settings.mpesaShortcode || appConfig.daraja.shortcode || '').trim();

  if (
    isPlaceholderCredential(consumerKey) ||
    isPlaceholderCredential(consumerSecret) ||
    isPlaceholderCredential(passkey) ||
    !shortcode
  ) {
    return null;
  }

  const baseUrl = settings.mpesaEnvironment === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';

  const authHeader = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');
  const tokenRes = await axios.get(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${authHeader}` },
    timeout: 10000,
  });

  if (!tokenRes.data?.access_token) return null;
  return { accessToken: tokenRes.data.access_token, baseUrl, shortcode, passkey };
}

/**
 * Initiate M-Pesa STK Push to unlock an individual invoice or quotation
 * Price is ALWAYS fetched dynamically from SuperAdmin's PlatformPaymentSettings (never client input).
 */
export async function initiateDocumentUnlockStk(params: {
  tenantId: string;
  userId?: string;
  docType: DocUnlockType;
  docId: string;
  docNumber: string;
  phoneNumber: string;
}): Promise<{
  success: boolean;
  alreadyPaid?: boolean;
  isSimulated?: boolean;
  checkoutRequestId?: string;
  amount?: number;
  message: string;
}> {
  const settings = await PlatformPaymentSettingsModel.getSettings();
  if (!settings.payPerDocEnabled) {
    return { success: false, message: 'Pay-Per-Document checkout is currently disabled.' };
  }

  const cleanPhone = normalizeKenyanPhone(params.phoneNumber);
  if (!cleanPhone) {
    return { success: false, message: 'Please enter a valid Safaricom M-Pesa number (e.g. 0712345678).' };
  }

  const docMeta = await DocUnlockModel.findDocPaymentMeta(params.docType, params.docId, params.tenantId);
  if (!docMeta) {
    return { success: false, message: 'Document not found.' };
  }
  if (docMeta.doc_payment_status === 'PAID') {
    return { success: true, alreadyPaid: true, message: 'This document is already paid and unlocked.' };
  }

  const docAmount = Math.max(
    1,
    Math.round(params.docType === 'INVOICE' ? settings.payPerInvoicePrice : settings.payPerQuotationPrice)
  );

  // Pay-per-document workspaces settle platform SMS charges together with their next document payment.
  const smsReserveRef = `TMP_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}`;
  let smsCharges = { amount: 0, count: 0 };
  try {
    const allowance = await SubscriptionModel.getTenantNotificationAllowance(params.tenantId);
    if (allowance.billingMode === 'PAY_PER_DOC') {
      smsCharges = await SmsModel.reserveForDocUnlock(params.tenantId, smsReserveRef);
    }
  } catch (err: any) {
    if (err?.code !== '42P01') throw err;
  }
  // M-Pesa only accepts whole shillings.
  const amount = docAmount + Math.ceil(smsCharges.amount);

  let checkoutRequestId = `WS_DOC_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
  let isSimulated = true;

  try {
    const auth = await getDarajaPlatformAuth(settings);
    if (auth) {
      const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
      const password = Buffer.from(`${auth.shortcode}${auth.passkey}${timestamp}`).toString('base64');
      const callbackUrl = `${appConfig.appUrl.replace(/\/$/, '')}/api/payments/doc-unlock/stk-callback`;
      const accountReference = formatMpesaAccountReference(params.docNumber);
      const transactionDesc = formatMpesaTransactionDesc(params.docNumber);

      const stkRes = await axios.post(
        `${auth.baseUrl}/mpesa/stkpush/v1/processrequest`,
        {
          BusinessShortCode: auth.shortcode,
          Password: password,
          Timestamp: timestamp,
          TransactionType: settings.mpesaShortcodeType === 'TILL' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
          Amount: amount,
          PartyA: cleanPhone,
          PartyB: auth.shortcode,
          PhoneNumber: cleanPhone,
          CallBackURL: callbackUrl,
          AccountReference: accountReference,
          TransactionDesc: transactionDesc,
        },
        {
          headers: { Authorization: `Bearer ${auth.accessToken}`, 'Content-Type': 'application/json' },
          timeout: 15000,
        }
      );

      if (stkRes.data?.CheckoutRequestID) {
        checkoutRequestId = stkRes.data.CheckoutRequestID;
        isSimulated = false;
      }
    }
  } catch (err: any) {
    unlockLogger.warn('Daraja doc-unlock STK dispatch failed', {
      docType: params.docType,
      docId: params.docId,
      error: err?.response?.data || err?.message,
    });
    if (settings.mpesaEnvironment === 'production') {
      if (smsCharges.count) await SmsModel.releaseDocUnlockReservation(smsReserveRef).catch(() => undefined);
      return {
        success: false,
        message: 'Could not reach Safaricom M-Pesa right now. Please try again in a moment.',
      };
    }
  }

  if (smsCharges.count) await SmsModel.rekeyDocUnlockReservation(smsReserveRef, checkoutRequestId);

  await DocUnlockModel.recordPendingUnlockPaymentTx({
    tenantId: params.tenantId,
    userId: params.userId || null,
    docType: params.docType,
    docId: params.docId,
    docNumber: params.docNumber,
    amount,
    phoneNumber: cleanPhone,
    checkoutRequestId,
    smsChargesAmount: smsCharges.count ? Math.ceil(smsCharges.amount) : 0,
  });

  const smsNote = smsCharges.count
    ? ` This includes KES ${Math.ceil(smsCharges.amount)} for ${smsCharges.count} platform SMS sent since your last payment.`
    : '';
  return {
    success: true,
    isSimulated,
    checkoutRequestId,
    amount,
    message: `M-Pesa prompt for KES ${amount} sent to ${cleanPhone}. Enter your M-Pesa PIN to unlock ${params.docNumber}.${smsNote}`,
  };
}

/**
 * Mark an invoice or quotation unlocked atomically
 */
export async function markDocumentUnlocked(params: {
  docType: DocUnlockType;
  docId: string;
  tenantId?: string;
  mpesaReceipt: string;
  phoneNumber?: string | null;
  checkoutRequestId?: string | null;
  amount?: number | null;
}): Promise<boolean> {
  const cleanRef = String(params.mpesaReceipt || `UNLOCK_${Date.now()}`).trim().toUpperCase().slice(0, 120);

  const unlocked = await DocUnlockModel.markDocumentUnlockedTx({
    docType: params.docType,
    docId: params.docId,
    tenantId: params.tenantId,
    cleanRef,
    phoneNumber: params.phoneNumber || null,
    checkoutRequestId: params.checkoutRequestId || null,
    amount: params.amount ?? null,
  });
  if (unlocked && params.checkoutRequestId) {
    await SmsModel.settleDocUnlockReservation(params.checkoutRequestId).catch((err) =>
      unlockLogger.warn('Could not settle SMS charges for document unlock', { error: err?.message })
    );
  }
  return unlocked;
}

/**
 * Poll unlock status — also checks live Safaricom STK Query when pending
 */
export async function checkDocumentUnlockStatus(params: {
  tenantId: string;
  docType: DocUnlockType;
  docId: string;
  receiptHint?: string;
  phoneHint?: string;
}): Promise<{ isPaid: boolean; status: string; receiptRef?: string | null; resultDesc?: string }> {
  const row = await DocUnlockModel.findDocUnlockStatusRow(params.docType, params.docId, params.tenantId);

  if (!row) {
    return { isPaid: false, status: 'NOT_FOUND' };
  }
  if (row.doc_payment_status === 'PAID') {
    return { isPaid: true, status: 'PAID', receiptRef: row.doc_payment_ref };
  }

  // If pending with a real Daraja checkout ID, query Safaricom directly as fallback
  const checkoutId: string = row.doc_payment_checkout_id || '';
  if (checkoutId && !checkoutId.startsWith('WS_DOC_')) {
    try {
      const settings = await PlatformPaymentSettingsModel.getSettings();
      const auth = await getDarajaPlatformAuth(settings);
      if (auth) {
        const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
        const password = Buffer.from(`${auth.shortcode}${auth.passkey}${timestamp}`).toString('base64');
        const qRes = await axios.post(
          `${auth.baseUrl}/mpesa/stkpushquery/v1/query`,
          {
            BusinessShortCode: auth.shortcode,
            Password: password,
            Timestamp: timestamp,
            CheckoutRequestID: checkoutId,
          },
          {
            headers: { Authorization: `Bearer ${auth.accessToken}`, 'Content-Type': 'application/json' },
            timeout: 10000,
          }
        );

        const resultCode = String(qRes.data?.ResultCode ?? '');
        if (resultCode === '0') {
          const ref = params.receiptHint || `MPESA_${checkoutId.slice(-8).toUpperCase()}`;
          await markDocumentUnlocked({
            docType: params.docType,
            docId: params.docId,
            tenantId: params.tenantId,
            mpesaReceipt: ref,
            phoneNumber: params.phoneHint || row.doc_payment_phone,
            checkoutRequestId: checkoutId,
            amount: row.doc_payment_amount,
          });
          return { isPaid: true, status: 'PAID', receiptRef: ref };
        }
        if (resultCode && resultCode !== '0' && resultCode !== '1037' && resultCode !== '4999') {
          return {
            isPaid: false,
            status: 'FAILED',
            resultDesc: qRes.data?.ResultDesc || 'M-Pesa payment was cancelled or declined.',
          };
        }
      }
    } catch {
      // Safaricom STK query returns 500.001.1001 while transaction is still in progress
    }
  }

  return { isPaid: false, status: row.doc_payment_status || 'PENDING' };
}

/**
 * Public Safaricom Daraja STK Push Callback for Pay-Per-Document Unlock Payments
 */
export async function handleDarajaDocUnlockCallback(req: Request, res: Response): Promise<void> {
  try {
    const stkCallback = req.body?.Body?.stkCallback;
    if (!stkCallback || !stkCallback.CheckoutRequestID) {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    const checkoutId = String(stkCallback.CheckoutRequestID);
    const resultCode = Number(stkCallback.ResultCode);

    const record = await DocUnlockModel.findPendingByCheckoutRequestId(checkoutId);

    if (!record) {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    if (resultCode === 0) {
      const items: any[] = stkCallback.CallbackMetadata?.Item || [];
      const receiptItem = items.find((i: any) => i.Name === 'MpesaReceiptNumber');
      const phoneItem = items.find((i: any) => i.Name === 'PhoneNumber');
      const receiptNo = receiptItem?.Value ? String(receiptItem.Value) : undefined;
      const phoneNo = phoneItem?.Value ? String(phoneItem.Value) : undefined;

      // Public endpoint: the body is only a hint. Unlock only once Safaricom's STK query confirms.
      const status = await checkDocumentUnlockStatus({
        tenantId: record.tenant_id,
        docType: record.doc_type as DocUnlockType,
        docId: record.doc_id,
        receiptHint: receiptNo,
        phoneHint: phoneNo,
      });

      if (status.isPaid) {
        unlockLogger.info('Pay-per-document unlocked via Daraja callback', {
          docType: record.doc_type,
          docId: record.doc_id,
          receiptNo,
        });
      } else {
        unlockLogger.warn('Doc-unlock STK callback reported success but Safaricom did not confirm it; left pending', {
          docType: record.doc_type,
          docId: record.doc_id,
          checkoutId,
        });
      }
    } else {
      // A failure report is only acted on once Safaricom confirms it, so a forged callback
      // cannot cancel a payment the customer actually made.
      const status = await checkDocumentUnlockStatus({
        tenantId: record.tenant_id,
        docType: record.doc_type as DocUnlockType,
        docId: record.doc_id,
      });
      if (status.status === 'FAILED') {
        await DocUnlockModel.markUnlockPaymentFailed(checkoutId);
        await SmsModel.releaseDocUnlockReservation(checkoutId).catch(() => undefined);
      }
    }

    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (error) {
    unlockLogger.error('Error processing Daraja doc-unlock callback', { error: String(error) });
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  }
}
