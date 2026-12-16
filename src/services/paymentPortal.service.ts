// ══════════════════════════════════════════════════════════════════════
// Public Client Payment Portal Service
// Handles public invoice resolution, M-Pesa STK/C2B settlement, PDF & Receipt payloads
// ══════════════════════════════════════════════════════════════════════

import { isTaxEinvoicingActive, buildEtimsBlock } from '../utils/taxEinvoicing';
import axios from 'axios';
import { InvoiceModel } from '../models/invoice.model';
import { PaymentModel } from '../models/payment.model';
import { pdfService } from './pdf.service';
import { ReceiptService } from './receipt.service';
import { formatCurrency, normalizeCurrencyCode } from '../utils/currencies';
import { formatMpesaAccountReference, formatMpesaTransactionDesc } from '../utils/mpesa';
import {
  getEffectiveC2bShortcode,
  isTenantC2bConfigured,
  queryTenantStkStatusIfPending,
  reconcileC2bTransactionByCode,
  reconcileInvoicePayment,
} from './mpesaC2b.service';
import logger from '../utils/logger';
import { simulatedPaymentsAllowed } from '../utils/paymentSimulation';
import { resolveStkGatewayForInvoice, getPortalChannels } from './tenantGateway.service';
import PlatformCollectionModel, { CollectedPayment } from '../models/platformCollection.model';

const portalLogger = logger.child('PaymentPortalService');

export class PaymentPortalService {
  static async getPortalPageData(token: string) {
    const invoice = await InvoiceModel.findByPublicTokenWithDetails(token);
    if (!invoice || (invoice.requires_doc_payment && invoice.doc_payment_status !== 'PAID')) {
      return null;
    }

    const [items, latestPayment, completedPayments] = await Promise.all([
      InvoiceModel.findItemsByInvoiceId(invoice.id),
      PaymentModel.findLatestCompletedByInvoice(invoice.id),
      PaymentModel.findCompletedByInvoice(invoice.id),
    ]);

    const c2bEnabled = isTenantC2bConfigured(invoice);
    const c2bShortcode = getEffectiveC2bShortcode(invoice);

    // Strip all gateway secrets & webhook tokens before passing invoice to the public portal view
    const {
      daraja_consumer_key: _dck,
      daraja_consumer_secret: _dcs,
      daraja_passkey: _dpk,
      daraja_c2b_consumer_key: _cck,
      daraja_c2b_consumer_secret: _ccs,
      daraja_c2b_webhook_token: _cwt,
      card_secret_key: _csk,
      whatsapp_access_token_enc: _wat,
      whatsapp_app_secret_enc: _was,
      whatsapp_verify_token_enc: _wvt,
      whatsapp_webhook_token: _wwt,
      custom_smtp_pass_enc: _csp,
      ...publicInvoice
    } = invoice;

    // Which online channels exist depends on the tenant's choice per channel (own account,
    // the platform's account when allowed, or off). Only the yes/no reaches the page.
    const portalChannels = await getPortalChannels(invoice);
    publicInvoice.card_enabled = portalChannels.card;

    return {
      portalChannels,
      invoice: publicInvoice,
      items,
      latestPayment,
      completedPayments,
      c2bEnabled,
      c2bShortcode,
    };
  }

  static async initiateMpesaStk(token: string, body: Record<string, any>): Promise<{
    statusCode: number;
    payload: Record<string, any>;
  }> {
    const invoice = await InvoiceModel.findByPublicTokenWithDetails(token);
    if (!invoice) {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found' } };
    }

    if (invoice.status === 'PAID') {
      return { statusCode: 200, payload: { success: false, message: 'Invoice is already settled in full.' } };
    }

    let phoneNumber = String(body.phoneNumber || invoice.client_phone || '').trim().replace(/[^0-9]/g, '');
    if (phoneNumber.startsWith('0')) {
      phoneNumber = '254' + phoneNumber.substring(1);
    } else if (phoneNumber.startsWith('+254')) {
      phoneNumber = phoneNumber.substring(1);
    } else if (!phoneNumber.startsWith('254') && phoneNumber.length === 9) {
      phoneNumber = '254' + phoneNumber;
    }

    if (phoneNumber.length !== 12) {
      return {
        statusCode: 400,
        payload: {
          success: false,
          message: 'Please provide a valid Safaricom phone number (e.g. 0712345678 or 254712345678).',
        },
      };
    }

    const payableAmount = Math.max(
      1,
      Math.round(parseFloat(String(body.amount || invoice.balance_due || invoice.total_amount)))
    );

    // Whose account sends the prompt: the tenant's own Daraja app, or the platform's when the
    // tenant chose it and a platform admin allowed it. Platform credentials stay server-side.
    const gw = await resolveStkGatewayForInvoice(invoice);
    if (!gw && !simulatedPaymentsAllowed()) {
      return {
        statusCode: 400,
        payload: { success: false, message: 'M-Pesa payments are not available for this invoice. Please use another payment option.' },
      };
    }

    const shortcode = gw?.shortcode || invoice.daraja_shortcode || '174379';
    const passkey = gw?.passkey || invoice.daraja_passkey || 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919';
    const consumerKey = gw?.consumerKey;
    const consumerSecret = gw?.consumerSecret;
    const env = gw?.env || invoice.daraja_environment || 'sandbox';
    const shortcodeType = gw?.shortcodeType || invoice.daraja_shortcode_type;

    let ledger: CollectedPayment | null = null;
    if (gw?.source === 'PLATFORM') {
      ledger = await PlatformCollectionModel.createPending({
        tenantId: invoice.tenant_id,
        tenantName: invoice.tenant_name,
        tenantSlug: invoice.tenant_slug || null,
        channel: 'MPESA_STK',
        gateway: 'DARAJA',
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoice_number,
        amount: payableAmount,
        currency: 'KES',
        payerPhone: phoneNumber,
      });
    }

    let checkoutRequestId = `WS_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    let dispatched = false;

    if (consumerKey && consumerSecret && passkey) {
      try {
        const authUrl =
          env === 'live'
            ? 'https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials'
            : 'https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials';

        const authHeader = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');
        const tokenRes = await axios.get(authUrl, {
          headers: { Authorization: `Basic ${authHeader}` },
          timeout: 8000,
        });

        const accessToken = tokenRes.data.access_token;
        const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
        const password = Buffer.from(`${shortcode}${passkey}${timestamp}`).toString('base64');

        const stkUrl =
          env === 'live'
            ? 'https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest'
            : 'https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest';

        const callbackUrl = `${(process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')}/api/payments/stk/callback`;

        const stkRes = await axios.post(
          stkUrl,
          {
            BusinessShortCode: shortcode,
            Password: password,
            Timestamp: timestamp,
            TransactionType: shortcodeType === 'TILL' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
            Amount: payableAmount,
            PartyA: phoneNumber,
            PartyB: shortcode,
            PhoneNumber: phoneNumber,
            CallBackURL: callbackUrl,
            // Platform-collected prompts carry the collection code (PCxxxxxxxx) so the payment can
            // never be matched to another tenant's invoice that shares the same invoice number.
            AccountReference: ledger ? ledger.short_code : formatMpesaAccountReference(invoice.invoice_number),
            TransactionDesc: formatMpesaTransactionDesc(invoice.invoice_number),
          },
          {
            headers: { Authorization: `Bearer ${accessToken}` },
            timeout: 10000,
          }
        );

        if (stkRes.data && (stkRes.data.ResponseCode === '0' || stkRes.data.CheckoutRequestID)) {
          checkoutRequestId = stkRes.data.CheckoutRequestID;
          dispatched = true;
        }
      } catch (apiErr: any) {
        portalLogger.warn('Direct Daraja STK dispatch error, falling back to simulated prompt', {
          error: apiErr?.response?.data || apiErr?.message,
        });
      }
    }

    if (ledger) {
      if (dispatched) await PlatformCollectionModel.attachGatewayReference(ledger.id, checkoutRequestId);
      else await PlatformCollectionModel.markFailed(ledger.id, 'M-Pesa prompt could not be sent');
    }

    if (!dispatched && !simulatedPaymentsAllowed()) {
      return {
        statusCode: 502,
        payload: {
          success: false,
          message: 'We could not send the M-Pesa prompt right now. Please try again shortly or use another payment option.',
        },
      };
    }

    await PaymentModel.createPendingPortalStkPayment({
      tenantId: invoice.tenant_id,
      invoiceId: invoice.id,
      amount: payableAmount,
      phoneNumber,
      checkoutRequestId,
      referenceNumber: `STK-${invoice.invoice_number}`,
      notes: `Online STK push initiated by client for ${invoice.invoice_number}`,
    });

    return {
      statusCode: 200,
      payload: {
        success: true,
        checkoutRequestId,
        phoneNumber,
        amount: payableAmount,
        message: `An M-Pesa prompt of ${formatCurrency(payableAmount, invoice.currency || invoice.tenant_default_currency)} has been sent to ${phoneNumber}. Please enter your M-Pesa PIN on your phone to complete payment.`,
      },
    };
  }

  static async verifyC2bCode(token: string, codeRaw: string): Promise<{
    statusCode: number;
    payload: Record<string, any>;
  }> {
    const invoice = await InvoiceModel.findByPublicTokenWithDetails(token);
    if (!invoice || (invoice.requires_doc_payment && invoice.doc_payment_status !== 'PAID')) {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found.' } };
    }

    if (!isTenantC2bConfigured(invoice)) {
      return {
        statusCode: 403,
        payload: {
          success: false,
          message:
            'Manual M-Pesa Paybill / Till reconciliation is not enabled for this merchant. Please pay via M-Pesa STK Push.',
        },
      };
    }

    if (invoice.status === 'PAID') {
      return {
        statusCode: 200,
        payload: { success: true, message: 'Invoice is already paid in full.', invoiceStatus: 'PAID' },
      };
    }

    const result = await reconcileC2bTransactionByCode({
      tenantId: invoice.tenant_id,
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoice_number,
      shortcode: getEffectiveC2bShortcode(invoice),
      transCode: codeRaw,
    });

    return { statusCode: result.statusCode, payload: result };
  }

  static async checkPaymentStatus(token: string): Promise<{
    statusCode: number;
    payload: Record<string, any>;
  }> {
    let invoice = await InvoiceModel.findByPublicTokenWithDetails(token);
    if (!invoice) {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found' } };
    }

    let payment = await PaymentModel.findLatestByInvoice(invoice.id);

    if (
      invoice.status !== 'PAID' &&
      payment &&
      payment.status === 'PENDING' &&
      payment.payment_method === 'MPESA_STK'
    ) {
      const reconciled = await queryTenantStkStatusIfPending(invoice, payment);
      if (reconciled) {
        invoice = await InvoiceModel.findByPublicTokenWithDetails(token);
        payment = (await PaymentModel.findLatestByInvoice(invoice.id)) || payment;
      }
    }

    return {
      statusCode: 200,
      payload: {
        success: true,
        invoiceStatus: invoice.status,
        isPaid: invoice.status === 'PAID',
        balanceDue: parseFloat(String(invoice.balance_due || 0)),
        amountPaid: parseFloat(String(invoice.amount_paid || 0)),
        paymentStatus: payment?.status || 'NONE',
        receiptNumber: payment?.receipt_number || null,
      },
    };
  }

  static async confirmPayment(token: string, body: Record<string, any>): Promise<{
    statusCode: number;
    payload: Record<string, any>;
  }> {
    const { paymentMethod, transactionRef, amount, phoneNumber } = body;
    const invoice = await InvoiceModel.findByPublicTokenWithDetails(token);
    if (!invoice) {
      return { statusCode: 404, payload: { success: false, message: 'Invoice not found' } };
    }

    if (invoice.status === 'PAID') {
      return {
        statusCode: 200,
        payload: {
          success: true,
          message: 'Invoice is already paid in full.',
          invoiceNumber: invoice.invoice_number,
        },
      };
    }

    const method = String(paymentMethod || 'MPESA_STK').toUpperCase();
    const isLive = invoice.daraja_environment === 'live';

    if (method === 'MPESA_C2B') {
      if (!isTenantC2bConfigured(invoice)) {
        return {
          statusCode: 403,
          payload: {
            success: false,
            message: 'Manual M-Pesa Paybill / Till is not enabled for this merchant.',
          },
        };
      }
      const verifyRes = await reconcileC2bTransactionByCode({
        tenantId: invoice.tenant_id,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoice_number,
        shortcode: getEffectiveC2bShortcode(invoice),
        transCode: String(transactionRef || ''),
      });
      return { statusCode: verifyRes.statusCode, payload: verifyRes };
    }

    if (method === 'MPESA_STK' && isLive) {
      const pendingPay = await PaymentModel.findLatestByInvoice(invoice.id, 'MPESA_STK');
      if (pendingPay && pendingPay.status === 'PENDING') {
        const reconciled = await queryTenantStkStatusIfPending(invoice, pendingPay);
        if (reconciled) {
          const updatedInv = await InvoiceModel.findByPublicTokenWithDetails(token);
          return {
            statusCode: 200,
            payload: {
              success: true,
              message: 'M-Pesa STK Push payment confirmed.',
              invoiceNumber: invoice.invoice_number,
              invoiceStatus: updatedInv?.status || 'PAID',
            },
          };
        }
      }
      return {
        statusCode: 202,
        payload: {
          success: false,
          message:
            'Awaiting Safaricom M-Pesa confirmation. Once you enter your PIN, this page updates automatically.',
        },
      };
    }

    // Anything past this point settles the invoice on the client's word alone (no gateway check).
    // That is only acceptable in local development; in production card payments must come
    // through the verified Paystack flow and M-Pesa through Daraja callbacks / status queries.
    if (!simulatedPaymentsAllowed()) {
      return {
        statusCode: 400,
        payload: {
          success: false,
          message:
            method === 'CARD'
              ? 'Please complete card payment through the secure card checkout.'
              : 'Awaiting M-Pesa confirmation. Once you enter your PIN, this page updates automatically.',
        },
      };
    }

    const settledAmount = parseFloat(String(amount || invoice.balance_due || invoice.total_amount));
    const ref = String(transactionRef || `MPESA_${Date.now()}`).trim();
    const normalizedMethod = method === 'CARD' ? 'CARD' : 'MPESA_STK';

    const settled = await reconcileInvoicePayment({
      tenantId: invoice.tenant_id,
      invoiceId: invoice.id,
      amount: settledAmount,
      paymentMethod: normalizedMethod,
      mpesaReceipt: ref,
      phoneNumber: phoneNumber || invoice.client_phone || null,
      notes: `Online payment received via ${normalizedMethod === 'CARD' ? 'Card' : 'M-Pesa STK Push (Sandbox)'}`,
    });

    return {
      statusCode: 200,
      payload: {
        success: true,
        message: 'Payment verified and settled successfully.',
        receiptNumber: settled.receiptNumber,
        invoiceNumber: invoice.invoice_number,
        amount: settledAmount,
      },
    };
  }

  static async buildPublicInvoicePdf(token: string): Promise<{ pdfBuffer: Buffer; filename: string } | null> {
    if (!token || token.length > 128) return null;

    const invoice = await InvoiceModel.findByPublicTokenWithDetails(token);
    if (!invoice || (invoice.requires_doc_payment && invoice.doc_payment_status !== 'PAID')) {
      return null;
    }

    const items = await InvoiceModel.findItemsByInvoiceId(invoice.id);

    let displayFields: any = {};
    if (invoice.tenant_display_fields) {
      try {
        displayFields =
          typeof invoice.tenant_display_fields === 'string'
            ? JSON.parse(invoice.tenant_display_fields)
            : invoice.tenant_display_fields;
      } catch {}
    }

    const selectedTemplate = invoice.template || invoice.tenant_invoice_template || 'modern';
    const customColor = invoice.custom_color || invoice.tenant_primary_color || '#e8650a';

    const pdfBuffer = await pdfService.generateDocumentPdfBuffer({
      type: 'invoice',
      documentNumber: invoice.invoice_number,
      title: invoice.title,
      status: invoice.status,
      issueDate: invoice.issue_date,
      dueDateOrValidUntil: invoice.due_date,
      dueDateLabel: 'Due Date',
      notes: invoice.notes,
      terms: invoice.terms,
      template: selectedTemplate,
      customColor,
      displayFields,
      includeVat: invoice.include_vat !== false && parseFloat(String(invoice.tax_amount || 0)) > 0,
      taxType: invoice.tax_type,
      pricingMode: invoice.pricing_mode,
      subtotal: invoice.subtotal,
      taxAmount: invoice.tax_amount,
      discountAmount: invoice.discount_amount,
      totalAmount: invoice.total_amount,
      amountPaid: invoice.amount_paid,
      balanceDue: invoice.balance_due,
      currency: normalizeCurrencyCode(invoice.currency || invoice.tenant_default_currency),
      etims: await buildEtimsBlock(invoice),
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
        darajaShortcode: invoice.daraja_shortcode,
        darajaShortcodeType: invoice.daraja_shortcode_type,
      },
      client: {
        name: invoice.client_name || 'Client',
        email: invoice.client_email,
        phone: invoice.client_phone,
        address: invoice.client_address,
        city: invoice.client_city,
        kraPin: invoice.client_kra_pin,
      },
      project: invoice.project_name ? { name: invoice.project_name, code: invoice.project_code } : null,
      items: items.map((it: any) => ({
        description: it.description,
        quantity: it.quantity,
        unitPrice: it.unit_price,
        lineTax: it.line_tax,
        lineTotal: it.line_total,
      })),
    });

    const safeInvoiceNum = String(invoice.invoice_number || 'invoice').replace(/[^A-Za-z0-9._-]/g, '');
    return { pdfBuffer, filename: `Invoice-${safeInvoiceNum || 'document'}.pdf` };
  }

  static async buildReceiptPayload(
    token: string,
    paymentId?: string
  ): Promise<{
    status: 'OK' | 'NOT_FOUND' | 'NO_PAYMENT';
    payload?: any;
  }> {
    const invoice = await InvoiceModel.findByPublicTokenWithDetails(token);
    if (!invoice || (invoice.requires_doc_payment && invoice.doc_payment_status !== 'PAID')) {
      return { status: 'NOT_FOUND' };
    }

    // Specific payment receipt requested
    if (paymentId) {
      const built = await ReceiptService.buildPaymentReceiptPayload({
        invoiceId: invoice.id,
        paymentId,
        tenantId: invoice.tenant_id,
      });
      if (built.status !== 'OK') return { status: 'NO_PAYMENT' };
      return { status: 'OK', payload: built.payload };
    }

    // If invoice is fully paid, generate the Full / Completed Payment Receipt
    const balanceDue = parseFloat(String(invoice.balance_due ?? 0)) || 0;
    if (invoice.status === 'PAID' || balanceDue <= 0.01) {
      const builtFull = await ReceiptService.buildFullInvoiceReceiptPayload({
        invoiceId: invoice.id,
        tenantId: invoice.tenant_id,
      });
      if (builtFull.status === 'OK') {
        return { status: 'OK', payload: builtFull.payload };
      }
    }

    // Fallback for partially paid invoices: return latest completed payment receipt
    const latestPayment = await PaymentModel.findLatestCompletedByInvoice(invoice.id);
    if (!latestPayment) return { status: 'NO_PAYMENT' };

    const builtLatest = await ReceiptService.buildPaymentReceiptPayload({
      invoiceId: invoice.id,
      paymentId: latestPayment.id,
      tenantId: invoice.tenant_id,
    });
    if (builtLatest.status !== 'OK') return { status: 'NO_PAYMENT' };
    return { status: 'OK', payload: builtLatest.payload };
  }
}

export default PaymentPortalService;
