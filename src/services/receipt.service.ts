// ══════════════════════════════════════════════════════════════════════
// Payment Receipt Generation & Multi-Channel Dispatch Service
// Supports:
//  - Individual receipt for every completed payment on an invoice
//  - Consolidated Full / Completed Payment Receipt for settled invoices
//  - Tenant-customizable receipt fields & invoice theme/color matching
//  - Automatic & manual dispatch over Email, WhatsApp, or Both
// ══════════════════════════════════════════════════════════════════════

import { JobQueue } from '../queue/jobQueue';
import { InvoiceModel } from '../models/invoice.model';
import { PaymentModel } from '../models/payment.model';
import { TenantModel } from '../models/tenant.model';
import { ReceiptChannel, TenantReceiptFields } from '../models/types';
import { pdfService, ReceiptPdfData, ReceiptPaymentHistoryItem } from './pdf.service';
import { emailService } from './email.service';
import { whatsappService } from './whatsapp.service';
import { formatCurrency, normalizeCurrencyCode } from '../utils/currencies';
import appConfig from '../config/app';
import logger from '../utils/logger';

const receiptLogger = logger.child('ReceiptService');

export const DEFAULT_RECEIPT_FIELDS: Required<TenantReceiptFields> = {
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

const VALID_RECEIPT_TEMPLATES = new Set([
  'match_invoice',
  'modern',
  'corporate',
  'classic',
  'creative',
  'executive',
  'compact',
  'minimal',
  'bold',
]);

export function normalizeReceiptFields(raw: any): TenantReceiptFields {
  let parsed: Record<string, any> = {};
  if (raw) {
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = {};
      }
    } else if (typeof raw === 'object') {
      parsed = raw;
    }
  }

  const merged: TenantReceiptFields = {
    ...DEFAULT_RECEIPT_FIELDS,
    ...parsed,
  };

  const rawTpl = String(merged.receiptTemplate || 'match_invoice').trim().toLowerCase();
  merged.receiptTemplate = VALID_RECEIPT_TEMPLATES.has(rawTpl) ? rawTpl : 'match_invoice';

  const rawPrefix = String(merged.receiptPrefix || 'REC')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .slice(0, 12);
  merged.receiptPrefix = rawPrefix || 'REC';

  merged.receiptFooterNote =
    typeof merged.receiptFooterNote === 'string' && merged.receiptFooterNote.trim()
      ? merged.receiptFooterNote.trim().slice(0, 500)
      : DEFAULT_RECEIPT_FIELDS.receiptFooterNote;

  return merged;
}

export function normalizeReceiptChannel(raw: unknown, fallback: ReceiptChannel = 'EMAIL'): ReceiptChannel {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase();
    if (upper === 'EMAIL' || upper === 'WHATSAPP' || upper === 'BOTH') {
      return upper;
    }
  }
  return fallback;
}

export function formatPaymentMethodLabel(method?: string | null): string {
  const key = String(method || '').trim().toUpperCase();
  switch (key) {
    case 'MPESA_STK':
      return 'M-Pesa STK Push';
    case 'MPESA_C2B':
      return 'M-Pesa Paybill / Till';
    case 'MPESA_B2C':
      return 'M-Pesa B2C';
    case 'BANK_TRANSFER':
      return 'Bank Transfer / Wire';
    case 'CASH':
      return 'Cash';
    case 'CHEQUE':
      return 'Cheque';
    case 'CARD':
      return 'Credit / Debit Card';
    case 'PAYPAL':
      return 'PayPal';
    case 'MANUAL':
      return 'Manual Payment';
    case 'OTHER':
      return 'Other';
    default:
      return key ? key.replace(/_/g, ' ') : 'Manual Settlement';
  }
}

export interface ReceiptDispatchOutcome {
  success: boolean;
  message: string;
  receiptNumber?: string;
  receiptType?: 'PAYMENT' | 'FULL_SETTLEMENT';
  email: { attempted: boolean; sent: boolean; blockedByQuota?: boolean; error?: string };
  whatsapp: { attempted: boolean; sent: boolean; blockedByQuota?: boolean; error?: string };
}

export class ReceiptService {
  /**
   * Generate a clean sequential receipt number using tenant's configured receiptPrefix.
   */
  static async generateNextReceiptNumber(
    tenantId: string,
    receiptPrefix: string = 'REC'
  ): Promise<string> {
    const safePrefix =
      String(receiptPrefix || 'REC')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9-]/g, '')
        .slice(0, 12) || 'REC';
    const year = new Date().getFullYear();
    const count = await PaymentModel.countWithReceiptsByTenant(tenantId);
    const seq = String(count + 1).padStart(4, '0');
    const suffix = Math.floor(10 + Math.random() * 90);
    return `${safePrefix}-${year}-${seq}-${suffix}`;
  }

  /**
   * Build the full-settlement receipt number and persist it on the invoice once.
   */
  static async ensureFullReceiptNumber(
    invoice: any,
    receiptFields: TenantReceiptFields
  ): Promise<string> {
    if (invoice.full_receipt_number) {
      return String(invoice.full_receipt_number);
    }
    const prefix = receiptFields.receiptPrefix || 'REC';
    const cleanInv = String(invoice.invoice_number || invoice.id.slice(0, 8))
      .replace(/[^A-Za-z0-9-]/g, '')
      .toUpperCase();
    const candidate = `${prefix}-FULL-${cleanInv}`;
    return InvoiceModel.ensureFullReceiptNumber(invoice.id, candidate);
  }

  /**
   * Resolve effective theme template & accent color for a receipt matching its invoice.
   */
  private static resolveThemeAndColor(
    invoice: any,
    rf: TenantReceiptFields,
    templateOverride?: string,
    colorOverride?: string
  ): { template: string; customColor: string } {
    const invoiceTemplate =
      templateOverride ||
      invoice.template ||
      invoice.tenant_invoice_template ||
      'modern';
    const effectiveTemplate =
      !templateOverride && rf.matchInvoiceTheme === false && rf.receiptTemplate && rf.receiptTemplate !== 'match_invoice'
        ? rf.receiptTemplate
        : invoiceTemplate;

    const effectiveColor =
      colorOverride ||
      invoice.custom_color ||
      invoice.tenant_primary_color ||
      '#4F46E5';

    return {
      template: effectiveTemplate,
      customColor: effectiveColor,
    };
  }

  /**
   * Build ReceiptPdfData for a SPECIFIC completed payment on an invoice.
   */
  static async buildPaymentReceiptPayload(params: {
    invoiceId: string;
    paymentId: string;
    tenantId?: string | null;
    templateOverride?: string;
    colorOverride?: string;
  }): Promise<
    | { status: 'NOT_FOUND' }
    | { status: 'PAYMENT_NOT_FOUND' }
    | { status: 'PAYMENT_NOT_COMPLETED' }
    | { status: 'OK'; invoice: any; payment: any; payload: ReceiptPdfData }
  > {
    const invoice = await InvoiceModel.findDetailById(
      params.invoiceId,
      params.tenantId || null,
      true
    );
    if (!invoice) return { status: 'NOT_FOUND' };

    const payment = await PaymentModel.findByIdAndInvoice(
      params.paymentId,
      invoice.id,
      params.tenantId || null
    );
    if (!payment) return { status: 'PAYMENT_NOT_FOUND' };
    if (payment.status !== 'COMPLETED') return { status: 'PAYMENT_NOT_COMPLETED' };

    const [items, allCompleted] = await Promise.all([
      InvoiceModel.findItemsByInvoiceId(invoice.id),
      PaymentModel.findCompletedByInvoice(invoice.id),
    ]);

    const rf = normalizeReceiptFields(invoice.tenant_receipt_fields || invoice.receipt_fields);
    let receiptNumber = payment.receipt_number;
    if (!receiptNumber) {
      const generated = await this.generateNextReceiptNumber(invoice.tenant_id, rf.receiptPrefix);
      receiptNumber = await PaymentModel.ensureReceiptNumber(payment.id, generated);
    }

    const currency = normalizeCurrencyCode(invoice.currency || invoice.tenant_default_currency);
    const { template, customColor } = this.resolveThemeAndColor(
      invoice,
      rf,
      params.templateOverride,
      params.colorOverride
    );

    // Calculate cumulative amount settled up to this payment for accurate receipt history
    const totalInvoiceAmount = parseFloat(String(invoice.total_amount || 0)) || 0;
    const thisPaymentAmount = parseFloat(String(payment.amount || 0)) || 0;
    let cumulativePaid = 0;
    for (const p of allCompleted) {
      cumulativePaid += parseFloat(String(p.amount || 0)) || 0;
      if (p.id === payment.id) break;
    }
    if (cumulativePaid <= 0) {
      cumulativePaid = parseFloat(String(invoice.amount_paid || thisPaymentAmount)) || thisPaymentAmount;
    }
    const balanceAfterThisPayment = Math.max(0, Math.round((totalInvoiceAmount - cumulativePaid) * 100) / 100);

    const payload: ReceiptPdfData = {
      receiptNumber,
      receiptType: 'PAYMENT',
      invoiceNumber: invoice.invoice_number,
      invoiceTitle: invoice.title || null,
      currency,
      template,
      customColor,
      paymentDate: payment.payment_date || payment.created_at || new Date(),
      paymentMethod: formatPaymentMethodLabel(payment.payment_method),
      paymentReference: payment.mpesa_receipt_number || payment.reference_number || receiptNumber,
      paymentNotes: payment.notes || null,
      amountPaid: thisPaymentAmount,
      totalPaidToDate: cumulativePaid,
      totalInvoiceAmount,
      balanceDue: balanceAfterThisPayment,
      tenant: {
        name: invoice.tenant_name || 'Organization',
        email: invoice.tenant_email,
        phone: invoice.tenant_phone,
        address: invoice.tenant_address,
        city: invoice.tenant_city,
        country: invoice.tenant_country,
        kraPin: invoice.tenant_kra_pin,
        logoUrl: invoice.tenant_logo_url,
        primaryColor: invoice.tenant_primary_color,
        secondaryColor: invoice.tenant_secondary_color,
        accentColor: invoice.tenant_accent_color,
        bankDetails: invoice.tenant_bank_details,
        paymentOptions: invoice.tenant_payment_options,
        darajaShortcode: invoice.tenant_daraja_shortcode || invoice.daraja_shortcode,
        darajaShortcodeType: invoice.tenant_daraja_shortcode_type || invoice.daraja_shortcode_type,
      },
      client: {
        name: invoice.client_name || 'Valued Client',
        email: invoice.client_email,
        phone: invoice.client_phone,
        address: invoice.client_address,
        city: invoice.client_city,
        kraPin: invoice.client_kra_pin,
      },
      project: invoice.project_name
        ? { name: invoice.project_name, code: invoice.project_code }
        : null,
      items: items.map((it: any) => ({
        description: it.description,
        quantity: it.quantity,
        unitPrice: it.unit_price,
        lineTotal: it.line_total,
      })),
      receiptFields: rf,
    };

    return { status: 'OK', invoice, payment, payload };
  }

  /**
   * Build ReceiptPdfData for the ENTIRE COMPLETED PAYMENT of a fully paid invoice.
   * Works whether settled via one payment, multiple installments, or marked PAID directly.
   */
  static async buildFullInvoiceReceiptPayload(params: {
    invoiceId: string;
    tenantId?: string | null;
    templateOverride?: string;
    colorOverride?: string;
  }): Promise<
    | { status: 'NOT_FOUND' }
    | { status: 'NOT_FULLY_PAID' }
    | { status: 'OK'; invoice: any; payments: any[]; payload: ReceiptPdfData }
  > {
    const invoice = await InvoiceModel.findDetailById(
      params.invoiceId,
      params.tenantId || null,
      true
    );
    if (!invoice) return { status: 'NOT_FOUND' };

    const balanceDue = parseFloat(String(invoice.balance_due ?? 0)) || 0;
    const isFullyPaid = invoice.status === 'PAID' || balanceDue <= 0.01;
    if (!isFullyPaid) {
      return { status: 'NOT_FULLY_PAID' };
    }

    const [items, completedPayments] = await Promise.all([
      InvoiceModel.findItemsByInvoiceId(invoice.id),
      PaymentModel.findCompletedByInvoice(invoice.id),
    ]);

    const rf = normalizeReceiptFields(invoice.tenant_receipt_fields || invoice.receipt_fields);
    const fullReceiptNumber = await this.ensureFullReceiptNumber(invoice, rf);
    const currency = normalizeCurrencyCode(invoice.currency || invoice.tenant_default_currency);
    const { template, customColor } = this.resolveThemeAndColor(
      invoice,
      rf,
      params.templateOverride,
      params.colorOverride
    );

    const totalInvoiceAmount = parseFloat(String(invoice.total_amount || 0)) || 0;
    const sumPayments = completedPayments.reduce(
      (acc: number, p: any) => acc + (parseFloat(String(p.amount || 0)) || 0),
      0
    );
    const totalSettled = Math.max(
      totalInvoiceAmount,
      parseFloat(String(invoice.amount_paid || 0)) || 0,
      sumPayments
    );

    const latestPayment = completedPayments.length > 0 ? completedPayments[completedPayments.length - 1] : null;
    const uniqueMethods = Array.from(
      new Set(completedPayments.map((p: any) => formatPaymentMethodLabel(p.payment_method)))
    );
    const paymentMethodSummary =
      uniqueMethods.length === 0
        ? 'Full Settlement (Marked Paid)'
        : uniqueMethods.length === 1
          ? uniqueMethods[0]
          : `Multiple (${uniqueMethods.join(', ')})`;

    const refs = completedPayments
      .map((p: any) => p.mpesa_receipt_number || p.reference_number)
      .filter((v: any) => Boolean(v && String(v).trim()));
    const paymentRefSummary =
      refs.length === 0
        ? fullReceiptNumber
        : refs.length === 1
          ? String(refs[0])
          : `${refs.length} Payments (${refs.slice(-2).join(', ')})`;

    const paymentsHistory: ReceiptPaymentHistoryItem[] = completedPayments.map((p: any) => ({
      receiptNumber: p.receipt_number || `REC-${String(p.id).slice(0, 8).toUpperCase()}`,
      paymentDate: p.payment_date || p.created_at,
      paymentMethod: formatPaymentMethodLabel(p.payment_method),
      paymentReference: p.mpesa_receipt_number || p.reference_number || 'SETTLED',
      amount: parseFloat(String(p.amount || 0)) || 0,
      notes: p.notes || null,
    }));

    const paymentNotes =
      completedPayments.length > 1
        ? `Consolidated final receipt confirming full settlement of Invoice ${invoice.invoice_number} across ${completedPayments.length} completed payments.`
        : latestPayment?.notes || `Full settlement confirmed for Invoice ${invoice.invoice_number}.`;

    const payload: ReceiptPdfData = {
      receiptNumber: fullReceiptNumber,
      receiptType: 'FULL_SETTLEMENT',
      invoiceNumber: invoice.invoice_number,
      invoiceTitle: invoice.title || null,
      currency,
      template,
      customColor,
      paymentDate: latestPayment?.payment_date || invoice.updated_at || new Date(),
      paymentMethod: paymentMethodSummary,
      paymentReference: paymentRefSummary,
      paymentNotes,
      amountPaid: totalSettled,
      totalPaidToDate: totalSettled,
      totalInvoiceAmount,
      balanceDue: 0,
      tenant: {
        name: invoice.tenant_name || 'Organization',
        email: invoice.tenant_email,
        phone: invoice.tenant_phone,
        address: invoice.tenant_address,
        city: invoice.tenant_city,
        country: invoice.tenant_country,
        kraPin: invoice.tenant_kra_pin,
        logoUrl: invoice.tenant_logo_url,
        primaryColor: invoice.tenant_primary_color,
        secondaryColor: invoice.tenant_secondary_color,
        accentColor: invoice.tenant_accent_color,
        bankDetails: invoice.tenant_bank_details,
        paymentOptions: invoice.tenant_payment_options,
        darajaShortcode: invoice.tenant_daraja_shortcode || invoice.daraja_shortcode,
        darajaShortcodeType: invoice.tenant_daraja_shortcode_type || invoice.daraja_shortcode_type,
      },
      client: {
        name: invoice.client_name || 'Valued Client',
        email: invoice.client_email,
        phone: invoice.client_phone,
        address: invoice.client_address,
        city: invoice.client_city,
        kraPin: invoice.client_kra_pin,
      },
      project: invoice.project_name
        ? { name: invoice.project_name, code: invoice.project_code }
        : null,
      items: items.map((it: any) => ({
        description: it.description,
        quantity: it.quantity,
        unitPrice: it.unit_price,
        lineTotal: it.line_total,
      })),
      paymentsHistory,
      receiptFields: rf,
    };

    return { status: 'OK', invoice, payments: completedPayments, payload };
  }

  /**
   * Dispatch a generated receipt payload over Email, WhatsApp, or Both.
   */
  static async dispatchReceiptPayload(params: {
    invoice: any;
    payload: ReceiptPdfData;
    channel: ReceiptChannel;
    paymentId?: string;
    overrideEmail?: string;
    overridePhone?: string;
    isManual?: boolean;
  }): Promise<ReceiptDispatchOutcome> {
    const { invoice, payload } = params;
    const channel = normalizeReceiptChannel(params.channel, 'EMAIL');
    const wantEmail = channel === 'EMAIL' || channel === 'BOTH';
    const wantWhatsapp = channel === 'WHATSAPP' || channel === 'BOTH';

    const tenant = await TenantModel.findById(invoice.tenant_id);
    if (!tenant) {
      return {
        success: false,
        message: 'Organization not found.',
        email: { attempted: false, sent: false },
        whatsapp: { attempted: false, sent: false },
      };
    }

    const currency = normalizeCurrencyCode(payload.currency || invoice.currency || tenant.defaultCurrency);
    const amountPaidFormatted = formatCurrency(payload.amountPaid, currency);
    const balanceDueFormatted = formatCurrency(payload.balanceDue, currency);
    const isFullSettlement = payload.receiptType === 'FULL_SETTLEMENT';
    const paymentDateFormatted = new Date(payload.paymentDate).toLocaleDateString('en-KE', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });

    const baseUrl = (process.env.APP_URL || appConfig.appUrl || 'http://localhost:3000').replace(/\/$/, '');
    const receiptDownloadUrl = invoice.public_token
      ? isFullSettlement || !params.paymentId
        ? `${baseUrl}/pay/${encodeURIComponent(invoice.public_token)}/receipt`
        : `${baseUrl}/pay/${encodeURIComponent(invoice.public_token)}/payments/${encodeURIComponent(params.paymentId)}/receipt`
      : undefined;

    const recipientName = invoice.client_name || invoice.recipient_name || 'Valued Client';
    const recipientEmail = (params.overrideEmail || invoice.client_email || invoice.recipient_email || '').trim();
    const recipientPhone = (params.overridePhone || invoice.client_phone || invoice.recipient_phone || '').trim();

    const emailOutcome = {
      attempted: false,
      sent: false,
      blockedByQuota: false,
      error: undefined as string | undefined,
    };
    const waOutcome = {
      attempted: false,
      sent: false,
      blockedByQuota: false,
      error: undefined as string | undefined,
    };

    if (wantEmail) {
      emailOutcome.attempted = true;
      if (!recipientEmail) {
        emailOutcome.error = 'No client email address available.';
      } else {
        try {
          const pdfBuffer = await pdfService.generateReceiptPdf(payload);
          const isPlatformEmail = tenant.emailProviderMode !== 'TENANT_CUSTOM';
          const emailHtml = emailService.generateReceiptEmailHtml({
            tenantName: tenant.name,
            clientName: recipientName,
            receiptNumber: payload.receiptNumber,
            invoiceNumber: payload.invoiceNumber,
            amountPaidFormatted,
            paymentMethod: payload.paymentMethod,
            paymentReference: payload.paymentReference,
            paymentDateFormatted,
            receiptDownloadUrl,
            isFullSettlement,
            balanceDueFormatted,
            accentColor: payload.customColor || tenant.primaryColor,
            isPlatformManaged: isPlatformEmail,
            platformName: appConfig.appName,
          });

          const subjectPrefix = isFullSettlement ? 'Final Payment Receipt' : 'Payment Receipt';
          const emailRes = await emailService.sendTenantEmail({
            tenantId: invoice.tenant_id,
            eventType: 'PAYMENT_RECEIPT',
            entityType: 'INVOICE',
            entityId: invoice.id,
            to: recipientEmail,
            fromName: tenant.name,
            replyTo: tenant.email,
            subject: `${subjectPrefix} ${payload.receiptNumber} for Invoice ${payload.invoiceNumber} (${amountPaidFormatted})`,
            html: emailHtml,
            attachments: [
              {
                filename: `Receipt-${payload.receiptNumber.replace(/[^A-Za-z0-9._-]/g, '')}.pdf`,
                content: pdfBuffer,
                contentType: 'application/pdf',
              },
            ],
          });

          emailOutcome.sent = emailRes.sent;
          emailOutcome.blockedByQuota = Boolean(emailRes.blockedByQuota);
          emailOutcome.error = emailRes.error;
        } catch (err: any) {
          emailOutcome.error = err?.message || 'Failed to generate or email receipt PDF.';
          receiptLogger.warn('Failed to send receipt email', {
            invoiceId: invoice.id,
            receiptNumber: payload.receiptNumber,
            error: emailOutcome.error,
          });
        }
      }
    }

    if (wantWhatsapp) {
      waOutcome.attempted = true;
      if (!tenant.whatsappEnabled) {
        waOutcome.error = 'WhatsApp notifications are disabled in Workspace Settings.';
      } else if (!recipientPhone) {
        waOutcome.error = 'No client WhatsApp phone number available.';
      } else {
        try {
          const waRes = await whatsappService.sendPaymentReceipt({
            tenantId: invoice.tenant_id,
            tenantName: tenant.name,
            clientName: recipientName,
            clientPhone: recipientPhone,
            invoiceId: invoice.id,
            invoiceNumber: payload.invoiceNumber,
            receiptNumber: payload.receiptNumber,
            amountPaidFormatted,
            paymentMethod: payload.paymentMethod,
            paymentReference: payload.paymentReference,
            isFullSettlement,
            balanceDueFormatted,
            receiptDownloadUrl,
            skipPolicyCheck: true,
          });

          waOutcome.sent = waRes.sent;
          waOutcome.blockedByQuota = Boolean(waRes.blockedByQuota);
          waOutcome.error = waRes.error;
        } catch (err: any) {
          waOutcome.error = err?.message || 'Failed to dispatch WhatsApp receipt.';
          receiptLogger.warn('Failed to send WhatsApp receipt', {
            invoiceId: invoice.id,
            receiptNumber: payload.receiptNumber,
            error: waOutcome.error,
          });
        }
      }
    }

    const anySent = emailOutcome.sent || waOutcome.sent;
    const sentParts: string[] = [];
    if (emailOutcome.sent) sentParts.push(`Email (${recipientEmail})`);
    if (waOutcome.sent) sentParts.push(`WhatsApp (${recipientPhone})`);

    const errParts: string[] = [];
    if (emailOutcome.attempted && !emailOutcome.sent && emailOutcome.error) {
      errParts.push(`Email: ${emailOutcome.error}`);
    }
    if (waOutcome.attempted && !waOutcome.sent && waOutcome.error) {
      errParts.push(`WhatsApp: ${waOutcome.error}`);
    }

    const receiptLabel = isFullSettlement ? 'Final receipt' : 'Payment receipt';
    const message = anySent
      ? `${receiptLabel} ${payload.receiptNumber} sent via ${sentParts.join(' and ')}.${errParts.length ? ' Notice: ' + errParts.join(' ') : ''}`
      : errParts.join(' ') || `Could not dispatch ${receiptLabel.toLowerCase()}.`;

    return {
      success: anySent,
      message,
      receiptNumber: payload.receiptNumber,
      receiptType: payload.receiptType,
      email: emailOutcome,
      whatsapp: waOutcome,
    };
  }

  /**
   * Automatic receipt dispatch orchestrator called after:
   *  - Any completed payment (Manual, M-Pesa STK, M-Pesa C2B, Card)
   *  - Marking an invoice status as PAID
   */
  static async handleAutomaticReceiptDispatch(params: {
    invoiceId: string;
    tenantId: string;
    trigger: 'PAYMENT_RECEIVED' | 'MARKED_PAID';
    paymentId?: string;
    invoiceIsNowPaid: boolean;
    overrideSend?: boolean;
    overrideChannel?: ReceiptChannel;
  }): Promise<{ dispatched: boolean; queued: boolean; outcomes: ReceiptDispatchOutcome[] }> {
    // Every payment path (manual, STK, C2B, card, PayPal, marked paid) passes through here.
    // PDF rendering and delivery run on the background worker so payment callbacks and
    // HTTP requests return immediately and nothing is lost if this process restarts.
    const eventKey = params.paymentId ? `payment:${params.paymentId}` : `invoice-paid:${params.invoiceId}`;

    JobQueue.dispatch(
      'notify.paymentReceived',
      {
        tenantId: params.tenantId,
        invoiceId: params.invoiceId,
        paymentId: params.paymentId || null,
        trigger: params.trigger,
      },
      { dedupeKey: `notify-payment:${eventKey}` }
    );

    let willSend = true;
    try {
      const tenant = await TenantModel.findById(params.tenantId);
      if (!tenant) return { dispatched: false, queued: false, outcomes: [] };
      if (params.overrideSend !== undefined) {
        willSend = params.overrideSend;
      } else if (params.trigger === 'MARKED_PAID') {
        willSend = tenant.autoSendFinalReceipt !== false;
      } else {
        willSend = tenant.autoSendPaymentReceipt !== false || (params.invoiceIsNowPaid && tenant.autoSendFinalReceipt !== false);
      }
    } catch {
      // Let the worker make the final decision.
    }
    if (!willSend) return { dispatched: false, queued: false, outcomes: [] };

    try {
      const jobId = await JobQueue.enqueue(
        'receipt.auto',
        {
          invoiceId: params.invoiceId,
          tenantId: params.tenantId,
          trigger: params.trigger,
          paymentId: params.paymentId,
          invoiceIsNowPaid: params.invoiceIsNowPaid,
          overrideSend: params.overrideSend,
          overrideChannel: params.overrideChannel,
        },
        { dedupeKey: `receipt-auto:${params.trigger}:${eventKey}` }
      );
      return { dispatched: false, queued: Boolean(jobId), outcomes: [] };
    } catch (err: any) {
      receiptLogger.error('Could not queue automatic receipt dispatch', {
        invoiceId: params.invoiceId,
        error: err?.message,
      });
      return { dispatched: false, queued: false, outcomes: [] };
    }
  }

  /**
   * Worker side of handleAutomaticReceiptDispatch: builds the receipt PDF(s) and delivers
   * them according to the tenant's receipt settings. Runs on the background worker.
   */
  static async processAutomaticReceiptDispatch(params: {
    invoiceId: string;
    tenantId: string;
    trigger: 'PAYMENT_RECEIVED' | 'MARKED_PAID';
    paymentId?: string;
    invoiceIsNowPaid: boolean;
    overrideSend?: boolean;
    overrideChannel?: ReceiptChannel;
  }): Promise<{ dispatched: boolean; outcomes: ReceiptDispatchOutcome[] }> {
    const outcomes: ReceiptDispatchOutcome[] = [];

    try {
      const tenant = await TenantModel.findById(params.tenantId);
      if (!tenant) return { dispatched: false, outcomes };

      const autoSendPayment =
        params.overrideSend !== undefined ? params.overrideSend : tenant.autoSendPaymentReceipt !== false;
      const autoSendFinal =
        params.overrideSend !== undefined ? params.overrideSend : tenant.autoSendFinalReceipt !== false;
      const channel = normalizeReceiptChannel(
        params.overrideChannel || tenant.autoReceiptChannel,
        'EMAIL'
      );

      if (params.trigger === 'MARKED_PAID') {
        if (!autoSendFinal) {
          return { dispatched: false, outcomes };
        }
        const built = await this.buildFullInvoiceReceiptPayload({
          invoiceId: params.invoiceId,
          tenantId: params.tenantId,
        });
        if (built.status === 'OK') {
          const outcome = await this.dispatchReceiptPayload({
            invoice: built.invoice,
            payload: built.payload,
            channel,
          });
          outcomes.push(outcome);
        }
        return { dispatched: outcomes.some((o) => o.success), outcomes };
      }

      // Trigger === 'PAYMENT_RECEIVED'
      const completedPayments = await PaymentModel.findCompletedByInvoice(params.invoiceId);
      const isSingleFullPayment = params.invoiceIsNowPaid && completedPayments.length <= 1;

      if (isSingleFullPayment) {
        // Single payment settled 100% of invoice — send one consolidated receipt without duplicate spam
        if (autoSendFinal) {
          const builtFull = await this.buildFullInvoiceReceiptPayload({
            invoiceId: params.invoiceId,
            tenantId: params.tenantId,
          });
          if (builtFull.status === 'OK') {
            const outcome = await this.dispatchReceiptPayload({
              invoice: builtFull.invoice,
              payload: builtFull.payload,
              channel,
              paymentId: params.paymentId,
            });
            outcomes.push(outcome);
          }
        } else if (autoSendPayment && params.paymentId) {
          const builtPay = await this.buildPaymentReceiptPayload({
            invoiceId: params.invoiceId,
            paymentId: params.paymentId,
            tenantId: params.tenantId,
          });
          if (builtPay.status === 'OK') {
            const outcome = await this.dispatchReceiptPayload({
              invoice: builtPay.invoice,
              payload: builtPay.payload,
              channel,
              paymentId: params.paymentId,
            });
            outcomes.push(outcome);
          }
        }
      } else {
        // Partial installment OR final installment of a multi-payment invoice
        if (autoSendPayment && params.paymentId) {
          const builtPay = await this.buildPaymentReceiptPayload({
            invoiceId: params.invoiceId,
            paymentId: params.paymentId,
            tenantId: params.tenantId,
          });
          if (builtPay.status === 'OK') {
            const outcome = await this.dispatchReceiptPayload({
              invoice: builtPay.invoice,
              payload: builtPay.payload,
              channel,
              paymentId: params.paymentId,
            });
            outcomes.push(outcome);
          }
        }

        if (params.invoiceIsNowPaid && autoSendFinal) {
          const builtFull = await this.buildFullInvoiceReceiptPayload({
            invoiceId: params.invoiceId,
            tenantId: params.tenantId,
          });
          if (builtFull.status === 'OK') {
            const outcome = await this.dispatchReceiptPayload({
              invoice: builtFull.invoice,
              payload: builtFull.payload,
              channel,
            });
            outcomes.push(outcome);
          }
        }
      }

      return { dispatched: outcomes.some((o) => o.success), outcomes };
    } catch (err: any) {
      receiptLogger.warn('Automatic receipt dispatch failed', {
        invoiceId: params.invoiceId,
        trigger: params.trigger,
        error: err?.message,
      });
      return { dispatched: false, outcomes };
    }
  }
}

export default ReceiptService;
