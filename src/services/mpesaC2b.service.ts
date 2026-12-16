// ══════════════════════════════════════════════════════════════════════
// Safaricom M-Pesa C2B & STK Push Reconciliation Service
// Handles:
//  - C2B readiness checks & URL registration (/mpesa/c2b/v2/registerurl)
//  - Authenticated per-tenant C2B Validation & Confirmation webhooks
//  - Automatic BillRefNumber / Till invoice matching & settlement
//  - Verified M-Pesa TransID manual reconciliation (anti-spoofing)
//  - Tenant STK Push callback & Daraja STK Query fallback
// ══════════════════════════════════════════════════════════════════════

import { decryptSecret } from '../utils/crypto';
import { Request, Response } from 'express';
import axios from 'axios';
import { TenantModel } from '../models/tenant.model';
import { MpesaC2bModel } from '../models/mpesaC2b.model';
import { InvoiceModel } from '../models/invoice.model';
import PlatformCollectionModel from '../models/platformCollection.model';
import PlatformPaymentSettingsModel from '../models/platformSettings.model';
import { resolveStkGatewayForInvoice, StkGateway } from './tenantGateway.service';
import { ReceiptService } from './receipt.service';
import { formatCurrency } from '../utils/currencies';
import appConfig from '../config/app';
import logger from '../utils/logger';

const c2bLogger = logger.child('MpesaC2bService');

export interface C2bTenantFields {
  daraja_c2b_enabled?: boolean | null;
  darajaC2bEnabled?: boolean | null;
  daraja_c2b_registered_at?: Date | string | null;
  darajaC2bRegisteredAt?: Date | string | null;
  daraja_shortcode?: string | null;
  darajaShortcode?: string | null;
  daraja_c2b_shortcode?: string | null;
  darajaC2bShortcode?: string | null;
  daraja_consumer_key?: string | null;
  darajaConsumerKey?: string | null;
  daraja_consumer_secret?: string | null;
  darajaConsumerSecret?: string | null;
  daraja_c2b_consumer_key?: string | null;
  darajaC2bConsumerKey?: string | null;
  daraja_c2b_consumer_secret?: string | null;
  darajaC2bConsumerSecret?: string | null;
  daraja_c2b_webhook_token?: string | null;
  darajaC2bWebhookToken?: string | null;
}

export function getEffectiveC2bShortcode(row: C2bTenantFields): string {
  return String(
    row.daraja_c2b_shortcode ??
      row.darajaC2bShortcode ??
      row.daraja_shortcode ??
      row.darajaShortcode ??
      ''
  ).trim();
}

export function getEffectiveC2bConsumerKey(row: C2bTenantFields): string {
  // Stored encrypted; decryptSecret passes legacy plaintext through
  return String(
    decryptSecret(
    row.daraja_c2b_consumer_key ??
      row.darajaC2bConsumerKey ??
      row.daraja_consumer_key ??
      row.darajaConsumerKey ??
      ''
    ) ?? ''
  ).trim();
}

export function getEffectiveC2bConsumerSecret(row: C2bTenantFields): string {
  // Stored encrypted; decryptSecret passes legacy plaintext through
  return String(
    decryptSecret(
    row.daraja_c2b_consumer_secret ??
      row.darajaC2bConsumerSecret ??
      row.daraja_consumer_secret ??
      row.darajaConsumerSecret ??
      ''
    ) ?? ''
  ).trim();
}

/**
 * Manual M-Pesa (Paybill / Till) is allowed to display ONLY when the tenant
 * has toggled C2B ON and completed C2B API setup (credentials + shortcode +
 * webhook token + registered C2B URLs).
 */
export function isTenantC2bConfigured(row: C2bTenantFields | null | undefined): boolean {
  if (!row) return false;
  const enabled = Boolean(row.daraja_c2b_enabled ?? row.darajaC2bEnabled);
  if (!enabled) return false;

  const shortcode = getEffectiveC2bShortcode(row);
  const consumerKey = getEffectiveC2bConsumerKey(row);
  const consumerSecret = getEffectiveC2bConsumerSecret(row);
  const webhookToken = String(row.daraja_c2b_webhook_token ?? row.darajaC2bWebhookToken ?? '').trim();
  const registeredAt = row.daraja_c2b_registered_at ?? row.darajaC2bRegisteredAt;

  return Boolean(shortcode && consumerKey && consumerSecret && webhookToken && registeredAt);
}

/**
 * Build per-tenant C2B Validation & Confirmation callback URLs.
 */
export function getTenantC2bUrls(webhookToken: string, baseUrl?: string): {
  validationUrl: string;
  confirmationUrl: string;
} {
  const cleanBase = String(baseUrl || appConfig.appUrl || 'http://localhost:3002').replace(/\/$/, '');
  const cleanToken = encodeURIComponent(String(webhookToken || '').trim());
  // Note: Safaricom Daraja rejects C2B URLs containing reserved words like "mpesa" or "safaricom"
  return {
    validationUrl: `${cleanBase}/api/payments/c2b/${cleanToken}/validate`,
    confirmationUrl: `${cleanBase}/api/payments/c2b/${cleanToken}/confirm`,
  };
}

/**
 * Register tenant C2B Validation & Confirmation URLs with Safaricom Daraja.
 */
export async function registerTenantC2bUrls(params: {
  tenantId: string;
  shortcode: string;
  consumerKey: string;
  consumerSecret: string;
  environment: string;
  responseType: 'Completed' | 'Cancelled';
  webhookToken: string;
  baseUrl?: string;
}): Promise<{ success: boolean; message: string; alreadyRegistered?: boolean; validationUrl: string; confirmationUrl: string }> {
  const env = params.environment === 'live' ? 'live' : 'sandbox';
  const baseApi = env === 'live' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
  const { validationUrl, confirmationUrl } = getTenantC2bUrls(params.webhookToken, params.baseUrl);

  if (!params.shortcode || !params.consumerKey || !params.consumerSecret) {
    return {
      success: false,
      message: 'Business shortcode, consumer key and consumer secret are required before registering C2B URLs.',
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
        message: 'Safaricom OAuth did not return an access token. Verify your Consumer Key and Consumer Secret.',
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
      const v2ErrText = JSON.stringify(v2Err?.response?.data || '').toLowerCase();

      // Safaricom live returns "Url already registered" when registering an already-bound shortcode
      if (v2ErrText.includes('already registered') || v2ErrText.includes('url already exist')) {
        await TenantModel.markC2bRegistered(params.tenantId, true);
        return {
          success: true,
          alreadyRegistered: true,
          message: `Safaricom confirmed C2B URLs are already registered for shortcode ${params.shortcode}. Manual M-Pesa Paybill/Till auto-reconciliation is now active.`,
          validationUrl,
          confirmationUrl,
        };
      }

      // Fallback to C2B v1 endpoint if v2 is unavailable in sandbox
      if (v2Status === 404 || env === 'sandbox') {
        regRes = await axios.post(`${baseApi}/mpesa/c2b/v1/registerurl`, payload, {
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          timeout: 12000,
        });
      } else {
        throw v2Err;
      }
    }

    const respCode = String(regRes?.data?.ResponseCode ?? '');
    const respDesc = String(regRes?.data?.ResponseDescription || 'C2B URLs registered successfully.');

    if (respCode === '0' || respCode === '00000000' || respDesc.toLowerCase().includes('success')) {
      await TenantModel.markC2bRegistered(params.tenantId, false);
      return {
        success: true,
        message: `C2B Validation & Confirmation URLs registered with Safaricom (${env.toUpperCase()}) for shortcode ${params.shortcode}.`,
        validationUrl,
        confirmationUrl,
      };
    }

    return {
      success: false,
      message: `Safaricom rejected C2B URL registration: ${respDesc}`,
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
      await TenantModel.markC2bRegistered(params.tenantId, true);
      return {
        success: true,
        alreadyRegistered: true,
        message: `C2B URLs are already registered on Safaricom for shortcode ${params.shortcode}. C2B auto-reconciliation is active.`,
        validationUrl,
        confirmationUrl,
      };
    }
    c2bLogger.warn('Daraja C2B registerurl failed', { tenantId: params.tenantId, error: remoteMsg });
    return {
      success: false,
      message: `Daraja C2B Registration Error: ${remoteMsg}`,
      validationUrl,
      confirmationUrl,
    };
  }
}

/**
 * Normalize an invoice/account reference for resilient matching
 * (e.g. "INV-2026-0009" and "INV20260009" both normalize to "INV20260009").
 */
export function normalizeBillRef(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Match a tenant's open invoice using BillRefNumber (exact or normalized)
 * with optional unambiguous Buy Goods Till fallback (exact amount + phone).
 */
export async function findOpenInvoiceForC2b(
  tenantId: string,
  billRefNumber: string,
  transAmount: number,
  msisdn?: string | null
): Promise<any | null> {
  const cleanRef = String(billRefNumber || '').trim().toUpperCase();
  const normalizedRef = normalizeBillRef(cleanRef);

  if (cleanRef) {
    // 1. Exact case-insensitive match
    const exactMatch = await MpesaC2bModel.findOpenInvoiceByExactRef(tenantId, cleanRef);
    if (exactMatch) return exactMatch;

    // 2. Normalized alphanumeric match (matches INV20260009 -> INV-2026-0009)
    if (normalizedRef.length >= 4) {
      const normMatch = await MpesaC2bModel.findOpenInvoiceByNormalizedRef(tenantId, normalizedRef);
      if (normMatch) return normMatch;
    }
  }

  // 3. Unambiguous Buy Goods Till fallback (only when BillRefNumber is empty)
  if (!normalizedRef && transAmount > 0) {
    const phoneDigits = String(msisdn || '').replace(/[^0-9]/g, '');
    const phoneTail = phoneDigits.length >= 9 ? phoneDigits.slice(-9) : '';

    if (phoneTail) {
      const phoneMatches = await MpesaC2bModel.findOpenInvoicesByAmountAndPhoneTail(
        tenantId,
        transAmount,
        phoneTail
      );
      if (phoneMatches.length === 1) {
        return phoneMatches[0];
      }
    }
  }

  return null;
}

/**
 * Atomically reconcile a confirmed M-Pesa payment (STK Push or C2B) to an invoice,
 * update invoice balance & status (PAID / PARTIALLY_PAID), and email the PDF receipt.
 */
export async function reconcileInvoicePayment(params: {
  tenantId: string;
  invoiceId: string;
  amount: number;
  paymentMethod: 'MPESA_STK' | 'MPESA_C2B' | 'CARD';
  mpesaReceipt: string;
  phoneNumber?: string | null;
  checkoutRequestId?: string | null;
  notes?: string;
}): Promise<{
  settled: boolean;
  alreadySettled?: boolean;
  paymentId: string;
  receiptNumber: string;
  invoiceStatus: string;
  balanceDue: number;
  amountPaid: number;
}> {
  const cleanReceipt = String(params.mpesaReceipt || `MPESA_${Date.now()}`).trim().toUpperCase().slice(0, 120);
  const settledAmount = Math.max(0, Number(params.amount || 0));

  const txResult = await MpesaC2bModel.reconcileInvoicePaymentTx({
    tenantId: params.tenantId,
    invoiceId: params.invoiceId,
    settledAmount,
    paymentMethod: params.paymentMethod,
    cleanReceipt,
    phoneNumber: params.phoneNumber,
    checkoutRequestId: params.checkoutRequestId,
    notes: params.notes,
  });

  // Dispatch automatic receipt(s) asynchronously according to tenant receipt channel settings (non-blocking)
  if (!txResult.alreadySettled) {
    ReceiptService.handleAutomaticReceiptDispatch({
      invoiceId: params.invoiceId,
      tenantId: params.tenantId,
      trigger: 'PAYMENT_RECEIVED',
      paymentId: txResult.paymentId,
      invoiceIsNowPaid: txResult.invoiceStatus === 'PAID',
    }).catch((err) => {
      c2bLogger.warn('Async automatic receipt dispatch failed', {
        invoiceId: params.invoiceId,
        paymentId: txResult.paymentId,
        error: String(err),
      });
    });
  }

  return txResult;
}

/**
 * Reconcile a customer-entered M-Pesa confirmation code against verified Safaricom C2B
 * transactions stored in mpesa_c2b_transactions (never trusts an unverified code!).
 */
export async function reconcileC2bTransactionByCode(params: {
  tenantId: string;
  invoiceId: string;
  invoiceNumber: string;
  shortcode: string;
  transCode: string;
}): Promise<{
  success: boolean;
  statusCode: number;
  message: string;
  receiptNumber?: string;
  amount?: number;
  invoiceStatus?: string;
}> {
  const cleanCode = String(params.transCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleanCode.length < 8 || cleanCode.length > 20) {
    return {
      success: false,
      statusCode: 400,
      message: 'Please enter a valid M-Pesa confirmation code (e.g. QGH47DX89K).',
    };
  }

  const tx = await MpesaC2bModel.findTransactionByTenantAndCode(params.tenantId, cleanCode);
  if (!tx) {
    return {
      success: false,
      statusCode: 404,
      message: `No confirmed M-Pesa C2B payment has arrived yet for code ${cleanCode}. If you just paid to ${params.shortcode || 'the Paybill/Till'}, please wait 10–15 seconds and click Verify again.`,
    };
  }

  if (tx.status === 'RECONCILED') {
    if (tx.invoice_id === params.invoiceId) {
      const receiptNo = await MpesaC2bModel.findPaymentReceiptNumber(tx.payment_id);
      return {
        success: true,
        statusCode: 200,
        message: 'Payment already reconciled to this invoice.',
        receiptNumber: receiptNo || undefined,
        amount: parseFloat(String(tx.trans_amount || 0)),
        invoiceStatus: 'PAID',
      };
    }
    return {
      success: false,
      statusCode: 409,
      message: `M-Pesa code ${cleanCode} has already been reconciled to another invoice.`,
    };
  }

  const verifiedAmount = parseFloat(String(tx.trans_amount || 0));
  if (verifiedAmount <= 0) {
    return {
      success: false,
      statusCode: 400,
      message: 'Confirmed transaction amount is invalid.',
    };
  }

  const settled = await reconcileInvoicePayment({
    tenantId: params.tenantId,
    invoiceId: params.invoiceId,
    amount: verifiedAmount,
    paymentMethod: 'MPESA_C2B',
    mpesaReceipt: cleanCode,
    phoneNumber: tx.msisdn || null,
    notes: `Reconciled M-Pesa C2B payment ${cleanCode}${tx.payer_name ? ` from ${tx.payer_name}` : ''}`,
  });

  await MpesaC2bModel.markTransactionReconciled(tx.id, params.invoiceId, settled.paymentId);

  return {
    success: true,
    statusCode: 200,
    message:
      settled.invoiceStatus === 'PAID'
        ? `M-Pesa payment ${cleanCode} (${formatCurrency(verifiedAmount, 'KES')}) reconciled. Invoice marked as PAID.`
        : `M-Pesa payment ${cleanCode} (${formatCurrency(verifiedAmount, 'KES')}) applied. Remaining balance: ${formatCurrency(settled.balanceDue, 'KES')}.`,
    receiptNumber: settled.receiptNumber,
    amount: verifiedAmount,
    invoiceStatus: settled.invoiceStatus,
  };
}

/**
 * Public Webhook: Safaricom Daraja C2B Validation URL
 * POST /api/payments/mpesa/c2b/:webhookToken/validation
 */
export async function handleDarajaC2bValidation(req: Request, res: Response): Promise<void> {
  try {
    const webhookToken = String(req.params.webhookToken || '').trim();
    if (!webhookToken || webhookToken.length < 16) {
      res.status(200).json({ ResultCode: 'C2B00016', ResultDesc: 'Rejected' });
      return;
    }

    const tenant = await TenantModel.findByC2bWebhookToken(webhookToken);
    if (!tenant || !tenant.daraja_c2b_enabled) {
      res.status(200).json({ ResultCode: 'C2B00016', ResultDesc: 'Rejected' });
      return;
    }

    const body = req.body || {};
    const billRef = String(body.BillRefNumber || '').trim();
    const transAmount = parseFloat(String(body.TransAmount || 0)) || 0;
    const msisdn = body.MSISDN ? String(body.MSISDN) : null;

    if (tenant.daraja_c2b_response_type === 'Cancelled' && billRef) {
      const matched = await findOpenInvoiceForC2b(tenant.id, billRef, transAmount, msisdn);
      if (!matched) {
        c2bLogger.info('C2B validation rejected unmatched BillRefNumber', { tenantId: tenant.id, billRef });
        res.status(200).json({ ResultCode: 'C2B00012', ResultDesc: 'Invalid Account Number' });
        return;
      }
    }

    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (err: any) {
    c2bLogger.error('C2B validation handler error', { error: err?.message });
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  }
}

/**
 * Public Webhook: Safaricom Daraja C2B Confirmation URL
 * POST /api/payments/mpesa/c2b/:webhookToken/confirmation
 * Automatically reconciles manual M-Pesa Paybill/Till payments to matching invoices.
 */
export async function handleDarajaC2bConfirmation(req: Request, res: Response): Promise<void> {
  try {
    const webhookToken = String(req.params.webhookToken || '').trim();
    if (!webhookToken || webhookToken.length < 16) {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    const tenant = await TenantModel.findByC2bWebhookToken(webhookToken);
    if (!tenant || !tenant.daraja_c2b_enabled) {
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
    const payerName = [body.FirstName, body.MiddleName, body.LastName]
      .filter((p) => p && String(p).trim())
      .map((p) => String(p).trim())
      .join(' ') || null;

    if (!transId || transAmount <= 0) {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    // Store idempotently in ledger
    const txRow = await MpesaC2bModel.insertTransactionIfNotExists({
      tenantId: tenant.id,
      transId,
      transType,
      transTime,
      transAmount,
      businessShortCode: businessShortCode || null,
      billRefNumber: billRefNumber || null,
      invoiceNumberRaw: body.InvoiceNumber ? String(body.InvoiceNumber).trim() : null,
      msisdn,
      payerName,
      rawPayload: body,
    });
    if (!txRow) {
      // Duplicate callback already processed
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    // Attempt automatic invoice matching and reconciliation
    const matchedInvoice = await findOpenInvoiceForC2b(tenant.id, billRefNumber, transAmount, msisdn);
    if (matchedInvoice) {
      const settled = await reconcileInvoicePayment({
        tenantId: tenant.id,
        invoiceId: matchedInvoice.id,
        amount: transAmount,
        paymentMethod: 'MPESA_C2B',
        mpesaReceipt: transId,
        phoneNumber: msisdn,
        notes: `Automatic M-Pesa C2B payment (${transId})${payerName ? ` from ${payerName}` : ''}${billRefNumber ? ` [Ref: ${billRefNumber}]` : ''}`,
      });

      await MpesaC2bModel.markTransactionReconciled(txRow.id, matchedInvoice.id, settled.paymentId);

      c2bLogger.info('C2B payment automatically reconciled to invoice', {
        tenantId: tenant.id,
        invoiceId: matchedInvoice.id,
        invoiceNumber: matchedInvoice.invoice_number,
        transId,
        amount: transAmount,
        newStatus: settled.invoiceStatus,
      });
    } else {
      c2bLogger.info('C2B payment logged as UNMATCHED awaiting code reconciliation', {
        tenantId: tenant.id,
        transId,
        billRefNumber,
        amount: transAmount,
      });
    }

    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (err: any) {
    c2bLogger.error('C2B confirmation handler error', { error: err?.message });
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  }
}

/**
 * Public Webhook: Safaricom Daraja STK Push Callback for Tenant Invoices
 * POST /api/payments/mpesa/callback
 */
export async function handleDarajaTenantStkCallback(req: Request, res: Response): Promise<void> {
  try {
    const stkCallback = req.body?.Body?.stkCallback;
    if (!stkCallback || !stkCallback.CheckoutRequestID) {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    const checkoutRequestId = String(stkCallback.CheckoutRequestID);
    const pendingPay = await MpesaC2bModel.findLatestPaymentByCheckoutId(checkoutRequestId);
    if (!pendingPay || pendingPay.status !== 'PENDING') {
      res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
      return;
    }

    // This endpoint is public and the checkout ID is shown to the paying client, so the body
    // (success or failure) is only a hint: Safaricom's own STK query decides. The query settles
    // the invoice on success and marks the payment failed on a final failure.
    const items: Array<{ Name: string; Value?: any }> = stkCallback.CallbackMetadata?.Item || [];
    const receipt = items.find((i) => i.Name === 'MpesaReceiptNumber')?.Value;
    const receiptHint = Number(stkCallback.ResultCode) === 0 && receipt ? String(receipt) : undefined;

    const invoice = await InvoiceModel.findByPublicTokenWithDetails(String(pendingPay.invoice_id));
    const confirmed = invoice ? await queryTenantStkStatusIfPending(invoice, pendingPay, { receiptHint }) : false;

    if (confirmed) {
      c2bLogger.info('Tenant invoice STK Push reconciled via callback', {
        invoiceId: pendingPay.invoice_id,
        receipt: receiptHint,
      });
    } else if (Number(stkCallback.ResultCode) === 0) {
      c2bLogger.warn('Tenant STK callback reported success but Safaricom did not confirm it; not settled', {
        invoiceId: pendingPay.invoice_id,
        checkoutRequestId,
      });
    }

    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  } catch (err: any) {
    c2bLogger.error('Tenant STK callback error', { error: err?.message });
    res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
  }
}

/**
 * Live Daraja STK Push Query fallback when polling status
 */
export async function queryTenantStkStatusIfPending(
  invoice: any,
  payment: any,
  opts: { receiptHint?: string } = {}
): Promise<boolean> {
  if (
    !payment ||
    payment.status !== 'PENDING' ||
    !payment.mpesa_checkout_request_id ||
    String(payment.mpesa_checkout_request_id).startsWith('WS_')
  ) {
    return false;
  }

  // Query with the account that sent the prompt: a platform collection record means the
  // platform's Daraja app, whatever the tenant's setting is now.
  const ledger = await PlatformCollectionModel.findByGatewayReference(String(payment.mpesa_checkout_request_id));
  let gw: StkGateway | null;
  if (ledger) {
    const settings = await PlatformPaymentSettingsModel.getSettings();
    gw = settings.mpesaConsumerKey && settings.mpesaConsumerSecret && settings.mpesaPasskey && settings.mpesaShortcode
      ? {
          source: 'PLATFORM',
          consumerKey: settings.mpesaConsumerKey.trim(),
          consumerSecret: settings.mpesaConsumerSecret.trim(),
          passkey: settings.mpesaPasskey.trim(),
          shortcode: settings.mpesaShortcode.trim(),
          shortcodeType: settings.mpesaShortcodeType === 'TILL' ? 'TILL' : 'PAYBILL',
          env: settings.mpesaEnvironment === 'production' ? 'live' : 'sandbox',
        }
      : null;
  } else {
    gw = await resolveStkGatewayForInvoice(invoice);
    if (gw && gw.source !== 'OWN') gw = null;
  }
  if (!gw) return false;

  try {
    const baseApi = gw.env === 'live' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';

    const authHeader = Buffer.from(`${gw.consumerKey}:${gw.consumerSecret}`).toString('base64');
    const tokenRes = await axios.get(`${baseApi}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${authHeader}` },
      timeout: 7000,
    });
    const accessToken = tokenRes.data?.access_token;
    if (!accessToken) return false;

    const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
    const password = Buffer.from(`${gw.shortcode}${gw.passkey}${timestamp}`).toString('base64');

    const queryRes = await axios.post(
      `${baseApi}/mpesa/stkpushquery/v1/query`,
      {
        BusinessShortCode: gw.shortcode,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: payment.mpesa_checkout_request_id,
      },
      { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 7000 }
    );

    const rc = String(queryRes.data?.ResultCode ?? '');
    if (rc === '0') {
      await reconcileInvoicePayment({
        tenantId: invoice.tenant_id,
        invoiceId: invoice.id,
        amount: parseFloat(String(payment.amount || invoice.balance_due || invoice.total_amount)),
        paymentMethod: 'MPESA_STK',
        mpesaReceipt: opts.receiptHint || `STK-${String(payment.mpesa_checkout_request_id).slice(-10).toUpperCase()}`,
        phoneNumber: payment.mpesa_phone_number,
        checkoutRequestId: payment.mpesa_checkout_request_id,
        notes: opts.receiptHint
          ? `M-Pesa STK Push payment confirmed (${opts.receiptHint})`
          : 'M-Pesa STK Push confirmed via Daraja status query',
      });
      if (ledger) {
        await PlatformCollectionModel.markSuccess(ledger.id, {
          amount: parseFloat(String(payment.amount || ledger.amount)),
          gatewayReceipt: opts.receiptHint || null,
          payerPhone: payment.mpesa_phone_number || null,
        });
      }
      return true;
    } else if (rc && rc !== '1037' && rc !== '4999') {
      // Terminal user cancellation / insufficient balance / wrong PIN
      await MpesaC2bModel.markPendingPaymentFailed(
        payment.id,
        String(queryRes.data?.ResultDesc || 'STK Push cancelled or failed')
      );
      if (ledger) {
        await PlatformCollectionModel.markFailed(ledger.id, String(queryRes.data?.ResultDesc || 'STK Push cancelled or failed'));
      }
    }
  } catch {
    // Non-fatal; polling will retry cleanly
  }
  return false;
}
