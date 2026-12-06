// ══════════════════════════════════════════════════════════════════════
// Standalone Document Helpers & Pay-Per-Document M-Pesa Unlock Service
// - Resolves existing OR inline/walk-in recipients (and optional quick project)
// - Generates collision-safe automated Invoice / Quotation numbers
// - Handles dynamic SuperAdmin KES unlock payments via Platform Daraja M-Pesa
// ══════════════════════════════════════════════════════════════════════

import axios from 'axios';
import { Request, Response } from 'express';
import { query, withTransaction } from '../config/database';
import appConfig from '../config/app';
import PlatformPaymentSettingsModel, { isPlaceholderCredential } from '../models/platformSettings.model';
import { formatMpesaAccountReference, formatMpesaTransactionDesc } from '../utils/mpesa';
import logger from '../utils/logger';

const unlockLogger = logger.child('DocUnlockService');

export type DocUnlockType = 'INVOICE' | 'QUOTATION';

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
  return Boolean((req as any).isPayPerDocMode);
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

  const table = docType === 'INVOICE' ? 'invoices' : 'quotations';
  const col = docType === 'INVOICE' ? 'invoice_number' : 'quotation_number';
  const basePattern = `${rawPrefix}-${year}-`;

  const existingRes = await query(
    `SELECT ${col} AS num FROM ${table} WHERE tenant_id = $1 AND ${col} LIKE $2`,
    [tenantId, `${basePattern}%`]
  );

  let maxSeq = 0;
  for (const row of existingRes.rows) {
    const suffix = String(row.num || '').slice(basePattern.length);
    const parsed = parseInt(suffix, 10);
    if (Number.isFinite(parsed) && parsed > maxSeq) {
      maxSeq = parsed;
    }
  }

  // Fallback to total count if previous numbers used a different format
  if (maxSeq === 0) {
    const countRes = await query(`SELECT COUNT(*)::int AS cnt FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    maxSeq = countRes.rows[0]?.cnt || 0;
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
    const cRes = await query(
      `SELECT id, name, email, phone, address, city, kra_pin FROM clients WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [rawClientId, tenantId]
    );
    if (cRes.rows.length > 0) {
      const c = cRes.rows[0];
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
    const inserted = await query(
      `INSERT INTO clients (
         id, tenant_id, name, email, phone, address, city, country, kra_pin, is_active, created_at, updated_at
       ) VALUES (
         gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, 'Kenya', $7, TRUE, NOW(), NOW()
       ) RETURNING id`,
      [tenantId, inlineName.slice(0, 255), inlineEmail, inlinePhone, inlineAddress, inlineCity, inlineKraPin]
    );
    createdClientId = inserted.rows[0]?.id || null;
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
    const pRes = await query(
      `SELECT id FROM projects WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [rawProjectId, tenantId]
    );
    if (pRes.rows.length > 0) return pRes.rows[0].id;
  }

  const quickProjectName = String(body.quickProjectName || '').trim();
  if (!quickProjectName) return null;

  const countRes = await query(`SELECT COUNT(*)::int AS cnt FROM projects WHERE tenant_id = $1`, [tenantId]);
  const seq = (countRes.rows[0]?.cnt || 0) + 1;
  const code = `PRJ-${String(seq).padStart(3, '0')}`;
  const inserted = await query(
    `INSERT INTO projects (
       id, tenant_id, client_id, name, code, status, created_at, updated_at
     ) VALUES (
       gen_random_uuid()::text, $1, $2, $3, $4, 'IN_PROGRESS', NOW(), NOW()
     ) RETURNING id`,
    [tenantId, clientId, quickProjectName.slice(0, 255), code]
  );
  return inserted.rows[0]?.id || null;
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

  const table = params.docType === 'INVOICE' ? 'invoices' : 'quotations';
  const docRes = await query(
    `SELECT id, doc_payment_status, requires_doc_payment FROM ${table} WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    [params.docId, params.tenantId]
  );
  if (docRes.rows.length === 0) {
    return { success: false, message: 'Document not found.' };
  }
  if (docRes.rows[0].doc_payment_status === 'PAID') {
    return { success: true, alreadyPaid: true, message: 'This document is already paid and unlocked.' };
  }

  const amount = Math.max(
    1,
    Math.round(params.docType === 'INVOICE' ? settings.payPerInvoicePrice : settings.payPerQuotationPrice)
  );

  let checkoutRequestId = `WS_DOC_${Date.now()}_${Math.floor(100 + Math.random() * 900)}`;
  let isSimulated = true;

  try {
    const auth = await getDarajaPlatformAuth(settings);
    if (auth) {
      const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
      const password = Buffer.from(`${auth.shortcode}${auth.passkey}${timestamp}`).toString('base64');
      const callbackUrl = `${appConfig.appUrl.replace(/\/$/, '')}/api/payments/doc-unlock/mpesa-callback`;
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
      return {
        success: false,
        message: 'Could not reach Safaricom M-Pesa right now. Please try again in a moment or pay manually via Paybill/Till.',
      };
    }
  }

  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO document_unlock_payments (
         id, tenant_id, user_id, doc_type, doc_id, doc_number,
         amount, phone_number, checkout_request_id, payment_method, status, created_at, updated_at
       ) VALUES (
         gen_random_uuid()::text, $1, $2, $3, $4, $5,
         $6, $7, $8, 'MPESA_STK', 'PENDING', NOW(), NOW()
       )`,
      [params.tenantId, params.userId || null, params.docType, params.docId, params.docNumber, amount, cleanPhone, checkoutRequestId]
    );

    await client.query(
      `UPDATE ${table}
       SET requires_doc_payment = TRUE,
           doc_payment_status = CASE WHEN doc_payment_status = 'PAID' THEN 'PAID' ELSE 'PENDING' END,
           doc_payment_amount = $1,
           doc_payment_checkout_id = $2,
           doc_payment_phone = $3,
           updated_at = NOW()
       WHERE id = $4 AND tenant_id = $5`,
      [amount, checkoutRequestId, cleanPhone, params.docId, params.tenantId]
    );
  });

  return {
    success: true,
    isSimulated,
    checkoutRequestId,
    amount,
    message: `M-Pesa prompt for KES ${amount} sent to ${cleanPhone}. Enter your M-Pesa PIN to unlock ${params.docNumber}.`,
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
  const table = params.docType === 'INVOICE' ? 'invoices' : 'quotations';
  const cleanRef = String(params.mpesaReceipt || `UNLOCK_${Date.now()}`).trim().toUpperCase().slice(0, 120);

  return withTransaction(async (client) => {
    const updateSql = params.tenantId
      ? `UPDATE ${table}
         SET doc_payment_status = 'PAID',
             doc_payment_ref = $1,
             doc_payment_phone = COALESCE($2, doc_payment_phone),
             doc_payment_amount = COALESCE($3, doc_payment_amount),
             doc_paid_at = NOW(),
             updated_at = NOW()
         WHERE id = $4 AND tenant_id = $5
         RETURNING id`
      : `UPDATE ${table}
         SET doc_payment_status = 'PAID',
             doc_payment_ref = $1,
             doc_payment_phone = COALESCE($2, doc_payment_phone),
             doc_payment_amount = COALESCE($3, doc_payment_amount),
             doc_paid_at = NOW(),
             updated_at = NOW()
         WHERE id = $4
         RETURNING id`;

    const updateVals = params.tenantId
      ? [cleanRef, params.phoneNumber || null, params.amount ?? null, params.docId, params.tenantId]
      : [cleanRef, params.phoneNumber || null, params.amount ?? null, params.docId];

    const res = await client.query(updateSql, updateVals);
    if (res.rows.length === 0) return false;

    if (params.checkoutRequestId) {
      await client.query(
        `UPDATE document_unlock_payments
         SET status = 'COMPLETED', mpesa_receipt_number = $1, paid_at = NOW(), updated_at = NOW()
         WHERE checkout_request_id = $2`,
        [cleanRef, params.checkoutRequestId]
      );
    } else {
      await client.query(
        `UPDATE document_unlock_payments
         SET status = 'COMPLETED', mpesa_receipt_number = $1, paid_at = NOW(), updated_at = NOW()
         WHERE doc_type = $2 AND doc_id = $3 AND status = 'PENDING'`,
        [cleanRef, params.docType, params.docId]
      );
    }
    return true;
  });
}

/**
 * Poll unlock status — also checks live Safaricom STK Query when pending
 */
export async function checkDocumentUnlockStatus(params: {
  tenantId: string;
  docType: DocUnlockType;
  docId: string;
}): Promise<{ isPaid: boolean; status: string; receiptRef?: string | null; resultDesc?: string }> {
  const table = params.docType === 'INVOICE' ? 'invoices' : 'quotations';
  const res = await query(
    `SELECT doc_payment_status, doc_payment_ref, doc_payment_checkout_id, doc_payment_amount, doc_payment_phone
     FROM ${table} WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
    [params.docId, params.tenantId]
  );

  if (res.rows.length === 0) {
    return { isPaid: false, status: 'NOT_FOUND' };
  }

  const row = res.rows[0];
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
          const ref = `MPESA_${checkoutId.slice(-8).toUpperCase()}`;
          await markDocumentUnlocked({
            docType: params.docType,
            docId: params.docId,
            tenantId: params.tenantId,
            mpesaReceipt: ref,
            phoneNumber: row.doc_payment_phone,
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

    const pendingRes = await query(
      `SELECT * FROM document_unlock_payments WHERE checkout_request_id = $1 LIMIT 1`,
      [checkoutId]
    );

    if (pendingRes.rows.length === 0) {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    const record = pendingRes.rows[0];
    if (resultCode === 0) {
      const items: any[] = stkCallback.CallbackMetadata?.Item || [];
      const receiptItem = items.find((i: any) => i.Name === 'MpesaReceiptNumber');
      const phoneItem = items.find((i: any) => i.Name === 'PhoneNumber');
      const receiptNo = receiptItem?.Value ? String(receiptItem.Value) : `MPESA_${checkoutId.slice(-8)}`;
      const phoneNo = phoneItem?.Value ? String(phoneItem.Value) : record.phone_number;

      await markDocumentUnlocked({
        docType: record.doc_type as DocUnlockType,
        docId: record.doc_id,
        tenantId: record.tenant_id,
        mpesaReceipt: receiptNo,
        phoneNumber: phoneNo,
        checkoutRequestId: checkoutId,
        amount: parseFloat(record.amount),
      });

      unlockLogger.info('Pay-per-document unlocked via Daraja callback', {
        docType: record.doc_type,
        docId: record.doc_id,
        receiptNo,
      });
    } else {
      await query(
        `UPDATE document_unlock_payments SET status = 'FAILED', updated_at = NOW() WHERE checkout_request_id = $1`,
        [checkoutId]
      );
    }

    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (error) {
    unlockLogger.error('Error processing Daraja doc-unlock callback', { error: String(error) });
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  }
}
