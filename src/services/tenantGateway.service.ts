// ══════════════════════════════════════════════════════════════════════
// Tenant invoice gateways: whose account collects each payment
//
// For each channel a tenant picks their own account, the platform's account (only
// once a platform admin has allowed that channel for them) or off. Platform
// credentials never leave the server; the tenant only sees that the channel is on.
//
// Card payments go through Paystack's hosted checkout (no card details touch this
// app) and are settled only after the transaction is verified with Paystack.
// Every payment collected through a platform account is written to
// platform_collected_payments under a reference that names the tenant.
// ══════════════════════════════════════════════════════════════════════

import axios from 'axios';
import crypto from 'crypto';
import { Request, Response } from 'express';
import PlatformPaymentSettingsModel, {
  PlatformPaymentSettings,
  isPlaceholderCredential,
} from '../models/platformSettings.model';
import PlatformCollectionModel, {
  CollectedPayment,
  TenantGatewayConfig,
  tenantTag,
} from '../models/platformCollection.model';
import { InvoiceModel } from '../models/invoice.model';
import { PaymentModel } from '../models/payment.model';
import { MpesaC2bModel } from '../models/mpesaC2b.model';
import { reconcileInvoicePayment } from './mpesaC2b.service';
import { getPaystackApiBase } from './paystackBilling.service';
import appConfig from '../config/app';
import logger from '../utils/logger';

const gwLogger = logger.child('TenantGatewayService');

const PAYSTACK_CURRENCIES = ['KES', 'USD', 'NGN', 'GHS', 'ZAR'];
const CARD_REFERENCE_REGEX = /^(PC-[A-Z0-9]{1,12}-[A-Z0-9]{8}|TI-[A-F0-9]{20})$/;

export interface CardGateway {
  source: 'OWN' | 'PLATFORM';
  secretKey: string;
}

export interface StkGateway {
  source: 'OWN' | 'PLATFORM';
  consumerKey: string;
  consumerSecret: string;
  passkey: string;
  shortcode: string;
  shortcodeType: 'PAYBILL' | 'TILL';
  env: 'live' | 'sandbox';
}

function filled(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== '' && !isPlaceholderCredential(v);
}

export function platformCardReady(settings: PlatformPaymentSettings): boolean {
  return Boolean(
    settings.cardEnabled &&
      settings.cardProvider === 'PAYSTACK' &&
      filled(settings.cardPublicKey) &&
      filled(settings.cardSecretKey)
  );
}

export function platformStkReady(settings: PlatformPaymentSettings): boolean {
  return Boolean(
    settings.mpesaEnabled &&
      filled(settings.mpesaConsumerKey) &&
      filled(settings.mpesaConsumerSecret) &&
      filled(settings.mpesaPasskey) &&
      filled(settings.mpesaShortcode)
  );
}

/** The card account for a tenant invoice row (findByPublicTokenWithDetails), or null when cards are unavailable. */
export function resolveCardGateway(
  cfg: TenantGatewayConfig,
  invoice: any,
  settings: PlatformPaymentSettings
): CardGateway | null {
  if (cfg.cardSource === 'PLATFORM') {
    return cfg.grants.has('CARD') && platformCardReady(settings)
      ? { source: 'PLATFORM', secretKey: settings.cardSecretKey.trim() }
      : null;
  }
  if (cfg.cardSource === 'OWN' && invoice.card_gateway_provider === 'PAYSTACK' && filled(invoice.card_secret_key)) {
    return { source: 'OWN', secretKey: String(invoice.card_secret_key).trim() };
  }
  return null;
}

/** The M-Pesa STK account for a tenant invoice row, or null when the prompt is unavailable. */
export function resolveStkGateway(
  cfg: TenantGatewayConfig | null,
  invoice: any,
  settings: PlatformPaymentSettings | null
): StkGateway | null {
  const source = cfg ? cfg.stkSource : 'OWN';
  if (source === 'PLATFORM') {
    if (!cfg || !settings || !cfg.grants.has('MPESA_STK') || !platformStkReady(settings)) return null;
    return {
      source: 'PLATFORM',
      consumerKey: settings.mpesaConsumerKey.trim(),
      consumerSecret: settings.mpesaConsumerSecret.trim(),
      passkey: settings.mpesaPasskey.trim(),
      shortcode: settings.mpesaShortcode.trim(),
      shortcodeType: settings.mpesaShortcodeType === 'TILL' ? 'TILL' : 'PAYBILL',
      env: settings.mpesaEnvironment === 'production' ? 'live' : 'sandbox',
    };
  }
  if (source === 'OWN' && filled(invoice.daraja_consumer_key) && filled(invoice.daraja_consumer_secret) && filled(invoice.daraja_passkey) && filled(invoice.daraja_shortcode)) {
    return {
      source: 'OWN',
      consumerKey: String(invoice.daraja_consumer_key).trim(),
      consumerSecret: String(invoice.daraja_consumer_secret).trim(),
      passkey: String(invoice.daraja_passkey).trim(),
      shortcode: String(invoice.daraja_shortcode).trim(),
      shortcodeType: invoice.daraja_shortcode_type === 'TILL' ? 'TILL' : 'PAYBILL',
      env: invoice.daraja_environment === 'live' ? 'live' : 'sandbox',
    };
  }
  return null;
}

/** Loads what resolveStkGateway needs for an invoice row. */
export async function resolveStkGatewayForInvoice(invoice: any): Promise<StkGateway | null> {
  const [cfg, settings] = await Promise.all([
    PlatformCollectionModel.getTenantGatewayConfig(invoice.tenant_id),
    PlatformPaymentSettingsModel.getSettings(),
  ]);
  return resolveStkGateway(cfg, invoice, settings);
}

/** Which online channels the public invoice page may offer. */
export async function getPortalChannels(invoice: any): Promise<{ card: boolean; stk: boolean; stkEnv: 'live' | 'sandbox' | null }> {
  const [cfg, settings] = await Promise.all([
    PlatformCollectionModel.getTenantGatewayConfig(invoice.tenant_id),
    PlatformPaymentSettingsModel.getSettings(),
  ]);
  if (!cfg) return { card: false, stk: false, stkEnv: null };
  const stk = resolveStkGateway(cfg, invoice, settings);
  return { card: Boolean(resolveCardGateway(cfg, invoice, settings)), stk: Boolean(stk), stkEnv: stk ? stk.env : null };
}

function invoiceCurrency(invoice: any): string {
  return String(invoice.currency || invoice.tenant_default_currency || 'KES').toUpperCase();
}

// ── Card checkout ─────────────────────────────────────────────────────

export async function startInvoiceCardCheckout(token: string): Promise<{ ok: true; redirectUrl: string } | { ok: false; message: string }> {
  const invoice = await InvoiceModel.findByPublicTokenWithDetails(token);
  if (!invoice || invoice.public_token !== token || (invoice.requires_doc_payment && invoice.doc_payment_status !== 'PAID')) {
    return { ok: false, message: 'Invoice not found.' };
  }
  if (invoice.status === 'PAID') return { ok: false, message: 'This invoice is already paid.' };

  const [cfg, settings] = await Promise.all([
    PlatformCollectionModel.getTenantGatewayConfig(invoice.tenant_id),
    PlatformPaymentSettingsModel.getSettings(),
  ]);
  const gw = cfg ? resolveCardGateway(cfg, invoice, settings) : null;
  if (!cfg || !gw) return { ok: false, message: 'Card payments are not available for this invoice.' };

  const amount = Math.round(parseFloat(String(invoice.balance_due || 0)) * 100) / 100;
  if (!(amount > 0)) return { ok: false, message: 'Nothing is left to pay on this invoice.' };
  const currency = invoiceCurrency(invoice);
  if (!PAYSTACK_CURRENCIES.includes(currency)) {
    return { ok: false, message: `Card payments are not available for invoices in ${currency}.` };
  }
  const email = String(invoice.client_email || invoice.tenant_email || '').trim();
  if (!email) return { ok: false, message: 'This invoice has no email address for the card receipt. Please contact the business.' };

  let ledger: CollectedPayment | null = null;
  let reference: string;
  if (gw.source === 'PLATFORM') {
    ledger = await PlatformCollectionModel.createPending({
      tenantId: cfg.tenantId,
      tenantName: cfg.tenantName,
      tenantSlug: cfg.tenantSlug,
      channel: 'CARD',
      gateway: 'PAYSTACK',
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoice_number,
      amount,
      currency,
      payerEmail: email,
    });
    reference = ledger.reference;
    await PlatformCollectionModel.attachGatewayReference(ledger.id, reference);
  } else {
    reference = `TI-${crypto.randomBytes(10).toString('hex').toUpperCase()}`;
  }

  await PaymentModel.createPendingPortalCardPayment({
    tenantId: invoice.tenant_id,
    invoiceId: invoice.id,
    amount,
    reference,
    notes: `Card checkout started by client for ${invoice.invoice_number}`,
  });

  try {
    const initRes = await axios.post(
      `${getPaystackApiBase()}/transaction/initialize`,
      {
        email,
        amount: Math.round(amount * 100),
        currency,
        reference,
        channels: ['card'],
        callback_url: `${appConfig.appUrl.replace(/\/$/, '')}/pay/${encodeURIComponent(token)}/card/return`,
        metadata: {
          purpose: 'TENANT_INVOICE',
          tenantId: invoice.tenant_id,
          invoiceId: invoice.id,
          invoiceNumber: invoice.invoice_number,
          collectedBy: gw.source,
          ...(ledger ? { platformCollectionRef: ledger.reference, tenantRef: tenantTag(cfg.tenantSlug, cfg.tenantId) } : {}),
        },
      },
      { headers: { Authorization: `Bearer ${gw.secretKey}`, 'Content-Type': 'application/json' }, timeout: 15000 }
    );
    const url = initRes.data?.data?.authorization_url;
    if (!initRes.data?.status || !url) throw new Error(initRes.data?.message || 'No checkout URL returned');
    return { ok: true, redirectUrl: String(url) };
  } catch (err: any) {
    const reason = err?.response?.data?.message || err?.message || 'Paystack error';
    gwLogger.warn('Could not start invoice card checkout', { invoiceId: invoice.id, source: gw.source, reason });
    const pending = await MpesaC2bModel.findLatestPaymentByCheckoutId(reference);
    if (pending) await MpesaC2bModel.markPendingPaymentFailed(pending.id, `Card checkout could not start: ${reason}`);
    if (ledger) await PlatformCollectionModel.markFailed(ledger.id, `Checkout could not start: ${reason}`);
    return { ok: false, message: 'Card checkout is unavailable right now. Please try again shortly or use another payment option.' };
  }
}

export type CardOutcome = 'PAID' | 'PENDING' | 'FAILED' | 'UNKNOWN';

/**
 * Verifies a card reference with Paystack and settles the invoice when it succeeded.
 * Safe to call repeatedly (return URL, tenant webhook, platform webhook): settlement is idempotent.
 */
export async function completeInvoiceCardPayment(referenceRaw: string): Promise<{ outcome: CardOutcome; invoiceId?: string }> {
  const reference = String(referenceRaw || '').trim();
  if (!CARD_REFERENCE_REGEX.test(reference)) return { outcome: 'UNKNOWN' };

  const pending = await MpesaC2bModel.findLatestPaymentByCheckoutId(reference);
  if (!pending || pending.payment_method !== 'CARD') return { outcome: 'UNKNOWN' };
  if (pending.status === 'COMPLETED') return { outcome: 'PAID', invoiceId: pending.invoice_id };

  const invoice = await InvoiceModel.findByPublicTokenWithDetails(String(pending.invoice_id));
  if (!invoice || invoice.tenant_id !== pending.tenant_id) return { outcome: 'UNKNOWN' };

  // The account is fixed by how the checkout was started (a ledger row means the platform's),
  // not by the tenant's current setting, which may have changed since.
  const ledger = reference.startsWith('PC-') ? await PlatformCollectionModel.findByReference(reference) : null;
  let secretKey: string;
  if (ledger) {
    const settings = await PlatformPaymentSettingsModel.getSettings();
    if (!filled(settings.cardSecretKey)) return { outcome: 'PENDING', invoiceId: invoice.id };
    secretKey = settings.cardSecretKey.trim();
  } else {
    if (!filled(invoice.card_secret_key)) return { outcome: 'PENDING', invoiceId: invoice.id };
    secretKey = String(invoice.card_secret_key).trim();
  }

  let tx: any;
  try {
    const verifyRes = await axios.get(`${getPaystackApiBase()}/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${secretKey}` },
      timeout: 15000,
    });
    tx = verifyRes.data?.data;
  } catch (err: any) {
    gwLogger.warn('Paystack verify failed for invoice card payment', { reference, error: err?.response?.data?.message || err?.message });
    return { outcome: 'PENDING', invoiceId: invoice.id };
  }

  const status = String(tx?.status || '').toLowerCase();
  const expectedCurrency = ledger ? ledger.currency : invoiceCurrency(invoice);
  if (status === 'success') {
    const paidCurrency = String(tx.currency || '').toUpperCase();
    const paidAmount = Number(tx.amount || 0) / 100;
    if (String(tx.reference) !== reference || paidCurrency !== expectedCurrency || !(paidAmount > 0)) {
      gwLogger.error('Paystack transaction does not match the invoice payment; not settling', {
        reference,
        paidCurrency,
        expectedCurrency,
        paidAmount,
      });
      return { outcome: 'PENDING', invoiceId: invoice.id };
    }

    const brand = tx.authorization?.brand ? String(tx.authorization.brand) : 'Card';
    const last4 = tx.authorization?.last4 ? ` ending ${tx.authorization.last4}` : '';
    await reconcileInvoicePayment({
      tenantId: invoice.tenant_id,
      invoiceId: invoice.id,
      amount: paidAmount,
      paymentMethod: 'CARD',
      mpesaReceipt: reference,
      checkoutRequestId: reference,
      notes: `${brand}${last4} paid via Paystack (${reference})${ledger ? ', collected by the platform' : ''}`,
    });
    if (ledger) {
      await PlatformCollectionModel.markSuccess(ledger.id, {
        amount: paidAmount,
        currency: paidCurrency,
        gatewayReceipt: tx.id ? String(tx.id) : null,
        payerEmail: tx.customer?.email || null,
      });
    }
    return { outcome: 'PAID', invoiceId: invoice.id };
  }

  if (status === 'failed' || status === 'reversed') {
    const reason = String(tx?.gateway_response || 'Card payment failed');
    await MpesaC2bModel.markPendingPaymentFailed(pending.id, reason);
    if (ledger) await PlatformCollectionModel.markFailed(ledger.id, reason);
    return { outcome: 'FAILED', invoiceId: invoice.id };
  }
  return { outcome: 'PENDING', invoiceId: invoice.id };
}

// ── Webhooks ──────────────────────────────────────────────────────────

function signatureMatches(rawBody: Buffer, signature: string, secretKey: string): boolean {
  const expected = crypto.createHmac('sha512', secretKey).update(rawBody).digest('hex');
  const a = Buffer.from(signature, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * POST /api/payments/tenant/paystack/:webhookToken/webhook
 * The tenant's own Paystack account. Signed with the tenant's secret key; the event is
 * only a prompt to verify the transaction with Paystack, never trusted on its own.
 */
export async function handleTenantPaystackWebhook(req: Request, res: Response): Promise<void> {
  try {
    const tenantId = await PlatformCollectionModel.findTenantIdByPaystackWebhookToken(String(req.params.webhookToken || ''));
    const signature = String(req.headers['x-paystack-signature'] || '').trim();
    const rawBody: Buffer | undefined = (req as any).rawBody;
    if (!tenantId || !signature || !rawBody) {
      res.status(401).json({ received: false });
      return;
    }
    const { TenantModel } = await import('../models/tenant.model');
    const tenant = await TenantModel.findById(tenantId);
    if (!tenant || !filled(tenant.cardSecretKey) || !signatureMatches(rawBody, signature, String(tenant.cardSecretKey).trim())) {
      gwLogger.warn('Rejected tenant Paystack webhook with invalid signature', { tenantId });
      res.status(401).json({ received: false });
      return;
    }

    const event = String(req.body?.event || '');
    const reference = String(req.body?.data?.reference || '').trim();
    if ((event === 'charge.success' || event === 'charge.failed') && reference.startsWith('TI-')) {
      const pending = await MpesaC2bModel.findLatestPaymentByCheckoutId(reference);
      if (pending && pending.tenant_id === tenantId) await completeInvoiceCardPayment(reference);
    }
    res.status(200).json({ received: true });
  } catch (err: any) {
    gwLogger.error('Tenant Paystack webhook error', { error: err?.message });
    res.status(200).json({ received: true });
  }
}

/** Platform webhook hook: true when the reference belongs to a tenant invoice collected by the platform. */
export async function handlePlatformCollectionPaystackEvent(reference: string): Promise<boolean> {
  if (!/^PC-/.test(reference)) return false;
  await completeInvoiceCardPayment(reference);
  return true;
}

export function getTenantPaystackWebhookUrl(token: string): string {
  return `${appConfig.appUrl.replace(/\/$/, '')}/api/payments/tenant/paystack/${token}/webhook`;
}

/** What the tenant settings page shows about shared channels. Never includes platform credentials. */
export async function getTenantSharingView(tenantId: string): Promise<{
  cardSource: 'OFF' | 'OWN' | 'PLATFORM';
  stkSource: 'OFF' | 'OWN' | 'PLATFORM';
  cardPlatformAllowed: boolean;
  stkPlatformAllowed: boolean;
  cardPlatformReady: boolean;
  stkPlatformReady: boolean;
  paystackWebhookUrl: string;
} | null> {
  const [cfg, settings] = await Promise.all([
    PlatformCollectionModel.getTenantGatewayConfig(tenantId),
    PlatformPaymentSettingsModel.getSettings(),
  ]);
  if (!cfg) return null;
  const token = cfg.paystackWebhookToken || (await PlatformCollectionModel.ensurePaystackWebhookToken(tenantId));
  return {
    cardSource: cfg.cardSource,
    stkSource: cfg.stkSource,
    cardPlatformAllowed: cfg.grants.has('CARD'),
    stkPlatformAllowed: cfg.grants.has('MPESA_STK'),
    cardPlatformReady: platformCardReady(settings),
    stkPlatformReady: platformStkReady(settings),
    paystackWebhookUrl: getTenantPaystackWebhookUrl(token),
  };
}
