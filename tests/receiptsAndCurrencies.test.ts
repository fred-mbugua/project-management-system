import fs from 'fs';
import path from 'path';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ejs = require('ejs') as { renderFile: (filePath: string, data: Record<string, any>) => Promise<string> };

jest.mock('uuid', () => ({
  v4: () => '12345678-1234-4123-8123-123456789012',
}));

jest.mock('puppeteer-core', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('../src/config/database', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  withTransaction: jest.fn(),
  testConnection: jest.fn(),
  pool: { on: jest.fn() },
  default: {},
}));

jest.mock('../src/services/email.service', () => ({
  __esModule: true,
  default: {
    sendTenantEmail: jest.fn().mockResolvedValue({ sent: true, mode: 'PLATFORM' }),
    generateReceiptEmailHtml: jest.fn().mockReturnValue('<html>Receipt Email</html>'),
  },
  emailService: {
    sendTenantEmail: jest.fn().mockResolvedValue({ sent: true, mode: 'PLATFORM' }),
    generateReceiptEmailHtml: jest.fn().mockReturnValue('<html>Receipt Email</html>'),
  },
}));

jest.mock('../src/services/whatsapp.service', () => ({
  __esModule: true,
  default: {
    sendPaymentReceipt: jest.fn().mockResolvedValue({ sent: true, mode: 'PLATFORM' }),
  },
  whatsappService: {
    sendPaymentReceipt: jest.fn().mockResolvedValue({ sent: true, mode: 'PLATFORM' }),
  },
}));

import { query, withTransaction } from '../src/config/database';
import {
  WORLD_CURRENCIES,
  POPULAR_CURRENCIES,
  OTHER_WORLD_CURRENCIES,
  isValidCurrencyCode,
  normalizeCurrencyCode,
  normalizeNullableCurrencyCode,
  formatCurrency,
  getCurrencyOption,
} from '../src/utils/currencies';
import { pdfService, ReceiptPdfData } from '../src/services/pdf.service';
import { ReceiptService, normalizeReceiptFields, normalizeReceiptChannel } from '../src/services/receipt.service';
import { InvoiceService } from '../src/services/invoice.service';
import { QuotationService } from '../src/services/quotation.service';
import { SettingsService } from '../src/services/settings.service';
import { InvoiceModel } from '../src/models/invoice.model';
import { PaymentModel } from '../src/models/payment.model';
import { TenantModel } from '../src/models/tenant.model';
import { emailService } from '../src/services/email.service';
import { whatsappService } from '../src/services/whatsapp.service';
import { formatKES } from '../src/utils/taxCalculator';
import { resolveDocumentPaymentOptions, buildMpesaPaymentLine } from '../src/utils/paymentOptions';

// View helpers app.ts puts on res.locals for every template
const viewHelpers = {
  resolveDocumentPaymentOptions,
  buildMpesaPaymentLine,
  humanize: (v: unknown) => {
    const text = String(v ?? '').replace(/_/g, ' ').trim().toLowerCase();
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
  },
};

const mockedQuery = query as jest.MockedFunction<typeof query>;
const mockedWithTransaction = withTransaction as jest.MockedFunction<typeof withTransaction>;

describe('World Currencies Catalog & Strict Allow-List Validation', () => {
  test('exposes full global ISO 4217 currency list partitioned cleanly into popular + other', () => {
    expect(WORLD_CURRENCIES.length).toBeGreaterThanOrEqual(140);
    expect(POPULAR_CURRENCIES.length).toBeGreaterThanOrEqual(10);
    expect(POPULAR_CURRENCIES.length + OTHER_WORLD_CURRENCIES.length).toBe(WORLD_CURRENCIES.length);

    const codes = new Set(WORLD_CURRENCIES.map((c) => c.code));
    expect(codes.size).toBe(WORLD_CURRENCIES.length);

    for (const requiredCode of ['KES', 'USD', 'EUR', 'GBP', 'UGX', 'TZS', 'NGN', 'ZAR', 'JPY', 'INR', 'AED', 'CAD', 'AUD', 'CHF', 'CNY', 'GHS', 'RWF']) {
      expect(codes.has(requiredCode)).toBe(true);
    }

    const usd = getCurrencyOption('USD');
    expect(usd).toBeDefined();
    expect(usd?.keywords.toLowerCase()).toContain('united states');

    const kes = getCurrencyOption('kes');
    expect(kes).toBeDefined();
    expect(kes?.keywords.toLowerCase()).toContain('kenya');
  });

  test('validates and normalizes currency codes strictly against allow-list', () => {
    expect(isValidCurrencyCode('USD')).toBe(true);
    expect(isValidCurrencyCode('eur')).toBe(true);
    expect(isValidCurrencyCode('KES')).toBe(true);

    // Reject injection/XSS/unknown codes
    expect(isValidCurrencyCode('')).toBe(false);
    expect(isValidCurrencyCode('XXX_BAD')).toBe(false);
    expect(isValidCurrencyCode('<script>')).toBe(false);
    expect(isValidCurrencyCode("USD'; DROP TABLE invoices;--")).toBe(false);
    expect(isValidCurrencyCode(null)).toBe(false);

    expect(normalizeCurrencyCode('usd')).toBe('USD');
    expect(normalizeCurrencyCode('<img onerror=1>')).toBe('KES');
    expect(normalizeCurrencyCode(null, 'EUR')).toBe('EUR');

    expect(normalizeNullableCurrencyCode('')).toBeNull();
    expect(normalizeNullableCurrencyCode('   ')).toBeNull();
    expect(normalizeNullableCurrencyCode('INVALID')).toBeNull();
    expect(normalizeNullableCurrencyCode('gbp')).toBe('GBP');
  });

  test('formats multi-currency amounts safely for HTML, Email, WhatsApp, and PDFKit', () => {
    expect(formatCurrency(1250.5, 'USD')).toBe('USD 1,250.50');
    expect(formatCurrency(0, 'EUR')).toBe('EUR 0.00');
    expect(formatCurrency('95000', 'KES')).toBe('KES 95,000.00');
    expect(formatCurrency(500, 'BAD_CODE')).toBe('KES 500.00');
  });
});

describe('Themed Multi-Currency Receipts (Per-Payment & Full Settlement) + Custom Fields', () => {
  const baseReceiptPayload: ReceiptPdfData = {
    receiptNumber: 'REC-2026-0007',
    receiptType: 'PAYMENT',
    invoiceNumber: 'INV-2026-0042',
    invoiceTitle: 'Enterprise Cloud Deployment',
    currency: 'USD',
    template: 'corporate',
    customColor: '#059669',
    paymentDate: '2026-06-15T10:30:00Z',
    paymentMethod: 'Bank Transfer / Wire',
    paymentReference: 'WIRE-987654',
    paymentNotes: 'First milestone installment',
    amountPaid: 1500,
    totalPaidToDate: 1500,
    totalInvoiceAmount: 3000,
    balanceDue: 1500,
    tenant: {
      name: 'Acme Global Tech Ltd',
      email: 'billing@acmeglobal.test',
      phone: '+1 415 555 0199',
      address: '500 Market St, Suite 400',
      city: 'San Francisco',
      country: 'USA',
      kraPin: 'P051999888Z',
      logoUrl: null,
      primaryColor: '#059669',
      bankDetails: 'Silicon Bank — Acct 99887766',
      darajaShortcode: '174379',
      darajaShortcodeType: 'PAYBILL',
    },
    client: {
      name: 'Globex Corp',
      email: 'ap@globex.test',
      phone: '+44 20 7946 0958',
      address: '10 Bishopsgate',
      city: 'London',
      kraPin: 'P051000111K',
    },
    project: { name: 'Cloud Migration', code: 'PRJ-2026-009' },
    items: [
      { description: 'Infrastructure Setup', quantity: 1, unitPrice: 2000, lineTotal: 2000 },
      { description: 'Security Hardening', quantity: 1, unitPrice: 1000, lineTotal: 1000 },
    ],
    receiptFields: normalizeReceiptFields({
      showClientKraPin: true,
    }),
  };

  test('renders per-payment receipt carrying full tenant details, currency, and custom fields', async () => {
    const html = await pdfService.generateReceiptHtml(baseReceiptPayload);

    expect(html).toContain('Official Payment Receipt');
    expect(html).toContain('REC-2026-0007');
    expect(html).toContain('INV-2026-0042');
    // Tenant info
    expect(html).toContain('Acme Global Tech Ltd');
    expect(html).toContain('billing@acmeglobal.test');
    expect(html).toContain('+1 415 555 0199');
    expect(html).toContain('500 Market St, Suite 400');
    expect(html).toContain('P051999888Z');
    expect(html).toContain('Silicon Bank — Acct 99887766');
    // Client & project info
    expect(html).toContain('Globex Corp');
    expect(html).toContain('ap@globex.test');
    expect(html).toContain('+44 20 7946 0958');
    expect(html).toContain('P051000111K');
    expect(html).toContain('Cloud Migration');
    // Multi-currency USD amounts
    expect(html).toContain('USD 1,500.00');
    expect(html).toContain('USD 3,000.00');
    expect(html).toContain('WIRE-987654');
    expect(html).toContain('First milestone installment');
    expect(html).toContain('Infrastructure Setup');
    expect(html).toContain('template-corporate');
    expect(html).toContain('#059669');
  });

  test('respects every customizable receiptFields toggle by omitting unchecked sections', async () => {
    const minimalPayload: ReceiptPdfData = {
      ...baseReceiptPayload,
      receiptFields: normalizeReceiptFields({
        showTenantLogo: false,
        showTenantAddress: false,
        showTenantEmail: false,
        showTenantPhone: false,
        showTenantKraPin: false,
        showClientEmail: false,
        showClientPhone: false,
        showClientAddress: false,
        showClientKraPin: false,
        showPaymentMethod: false,
        showMpesaRef: false,
        showBankDetails: false,
        showProject: false,
        showItemsBreakdown: false,
        showPaymentHistory: false,
        showBalanceSummary: false,
        showNotes: false,
        showWatermark: false,
        receiptFooterNote: 'Custom Short Footer',
      }),
    };

    const html = await pdfService.generateReceiptHtml(minimalPayload);

    // Tenant business name is always preserved
    expect(html).toContain('Acme Global Tech Ltd');
    expect(html).toContain('Custom Short Footer');
    // Disabled fields omitted
    expect(html).not.toContain('500 Market St, Suite 400');
    expect(html).not.toContain('billing@acmeglobal.test');
    expect(html).not.toContain('+1 415 555 0199');
    expect(html).not.toContain('P051999888Z');
    expect(html).not.toContain('ap@globex.test');
    expect(html).not.toContain('+44 20 7946 0958');
    expect(html).not.toContain('10 Bishopsgate');
    expect(html).not.toContain('P051000111K');
    expect(html).not.toContain('WIRE-987654');
    expect(html).not.toContain('Silicon Bank — Acct 99887766');
    expect(html).not.toContain('Cloud Migration');
    expect(html).not.toContain('Infrastructure Setup');
    expect(html).not.toContain('First milestone installment');
    expect(html).not.toContain('Invoice Total');
    expect(html).not.toContain('<div class="receipt-watermark">');
  });

  test('renders consolidated Full Completed-Payment Receipt with multi-installment breakdown', async () => {
    const fullPayload: ReceiptPdfData = {
      ...baseReceiptPayload,
      receiptNumber: 'REC-FULL-INV-2026-0042',
      receiptType: 'FULL_SETTLEMENT',
      amountPaid: 3000,
      totalPaidToDate: 3000,
      balanceDue: 0,
      paymentsHistory: [
        {
          receiptNumber: 'REC-2026-0007',
          paymentDate: '2026-06-15T10:30:00Z',
          paymentMethod: 'Bank Transfer / Wire',
          paymentReference: 'WIRE-987654',
          amount: 1500,
        },
        {
          receiptNumber: 'REC-2026-0011',
          paymentDate: '2026-06-28T14:00:00Z',
          paymentMethod: 'Card Payment',
          paymentReference: 'CARD-554433',
          amount: 1500,
        },
      ],
    };

    const html = await pdfService.generateReceiptHtml(fullPayload);
    expect(html).toContain('Official Full Payment Receipt');
    expect(html).toContain('PAID IN FULL');
    expect(html).toContain('Completed Payments Breakdown');
    expect(html).toContain('REC-2026-0007');
    expect(html).toContain('REC-2026-0011');
    expect(html).toContain('CARD-554433');
    expect(html).toContain('USD 3,000.00');
    expect(html).toContain('USD 0.00');
  });

  test('escapes XSS payloads and sanitizes untrusted template/color overrides across all 8 themes', async () => {
    const xssPayload: ReceiptPdfData = {
      ...baseReceiptPayload,
      template: 'bold" onclick="alert(1)',
      customColor: 'javascript:alert(1)',
      tenant: {
        ...baseReceiptPayload.tenant,
        name: '<script>alert("tenant")</script> SafeCo',
      },
      paymentNotes: '<img src=x onerror=alert(1)>',
    };

    const html = await pdfService.generateReceiptHtml(xssPayload);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x onerror');
    expect(html).toContain('&lt;script&gt;alert(&quot;tenant&quot;)&lt;/script&gt; SafeCo');
    expect(html).toContain('template-modern'); // fell back from invalid template
    expect(html).toContain('#4F46E5'); // fell back from invalid color

    const templates = ['modern', 'corporate', 'classic', 'creative', 'executive', 'compact', 'minimal', 'bold'];
    for (const tpl of templates) {
      const themedHtml = await pdfService.generateReceiptHtml({ ...baseReceiptPayload, template: tpl });
      expect(themedHtml).toContain(`template-${tpl}`);
    }

    // Generate actual PDFKit binary buffer (puppeteer-core mocked out) and validate PDF signature
    const pdfBuffer = await pdfService.generateReceiptPdf(baseReceiptPayload);
    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.length).toBeGreaterThan(800);
    expect(pdfBuffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });
});

describe('ReceiptService Payload Builders & Automatic Dispatch Matrix', () => {
  const sampleInvoiceRow = {
    id: 'inv-1',
    tenant_id: 'ten-1',
    invoice_number: 'INV-2026-0100',
    title: 'Annual Retainer',
    status: 'PAID',
    currency: 'EUR',
    template: 'executive',
    custom_color: '#2563EB',
    total_amount: '2000.00',
    amount_paid: '2000.00',
    balance_due: '0.00',
    full_receipt_number: null,
    public_token: 'pub-tok-123',
    tenant_name: 'EuroTech SAS',
    tenant_email: 'accounts@eurotech.test',
    tenant_phone: '+33 1 42 68 53 00',
    tenant_address: '12 Rue de Rivoli',
    tenant_city: 'Paris',
    tenant_country: 'France',
    tenant_kra_pin: 'FR99123456',
    tenant_invoice_template: 'modern',
    tenant_primary_color: '#4F46E5',
    tenant_receipt_fields: {
      matchInvoiceTheme: true,
      receiptPrefix: 'RCPT',
      showTenantKraPin: true,
      showPaymentHistory: true,
    },
    tenant_auto_send_payment_receipt: true,
    tenant_auto_send_final_receipt: true,
    tenant_auto_receipt_channel: 'EMAIL',
    client_name: 'Atelier Design',
    client_email: 'finance@atelier.test',
    client_phone: '+33 6 12 34 56 78',
    client_address: '5 Avenue Montaigne',
    client_city: 'Paris',
    project_name: 'Portal Launch',
    project_code: 'PRJ-01',
  };

  afterEach(() => {
    jest.restoreAllMocks();
    (emailService.sendTenantEmail as jest.Mock).mockClear();
    (whatsappService.sendPaymentReceipt as jest.Mock).mockClear();
  });

  test('buildPaymentReceiptPayload matches selected invoice theme & rejects non-completed payments', async () => {
    jest.spyOn(InvoiceModel, 'findDetailById').mockResolvedValue(sampleInvoiceRow);
    jest.spyOn(PaymentModel, 'findByIdAndInvoice').mockResolvedValueOnce({
      id: 'pay-pending',
      status: 'PENDING',
      amount: '500.00',
    });

    const pendingResult = await ReceiptService.buildPaymentReceiptPayload({
      invoiceId: 'inv-1',
      paymentId: 'pay-pending',
      tenantId: 'ten-1',
    });
    expect(pendingResult.status).toBe('PAYMENT_NOT_COMPLETED');

    jest.spyOn(PaymentModel, 'findByIdAndInvoice').mockResolvedValueOnce({
      id: 'pay-1',
      status: 'COMPLETED',
      amount: '1000.00',
      payment_method: 'BANK_TRANSFER',
      receipt_number: 'RCPT-2026-0001',
      reference_number: 'SEPA-7788',
      payment_date: new Date('2026-05-01T10:00:00Z'),
    });
    jest.spyOn(InvoiceModel, 'findItemsByInvoiceId').mockResolvedValue([
      { description: 'Retainer', quantity: 1, unit_price: '2000.00', line_total: '2000.00' },
    ]);
    jest.spyOn(PaymentModel, 'findCompletedByInvoice').mockResolvedValue([
      { id: 'pay-1', amount: '1000.00', receipt_number: 'RCPT-2026-0001' },
    ]);

    const okResult = await ReceiptService.buildPaymentReceiptPayload({
      invoiceId: 'inv-1',
      paymentId: 'pay-1',
      tenantId: 'ten-1',
    });

    expect(okResult.status).toBe('OK');
    if (okResult.status === 'OK') {
      expect(okResult.payload.currency).toBe('EUR');
      expect(okResult.payload.template).toBe('executive');
      expect(okResult.payload.customColor).toBe('#2563EB');
      expect(okResult.payload.receiptType).toBe('PAYMENT');
      expect(okResult.payload.amountPaid).toBe(1000);
      expect(okResult.payload.balanceDue).toBe(1000);
    }
  });

  test('buildFullInvoiceReceiptPayload rejects partially paid invoices and succeeds for marked-PAID invoices', async () => {
    jest.spyOn(InvoiceModel, 'findDetailById').mockResolvedValueOnce({
      ...sampleInvoiceRow,
      status: 'PARTIALLY_PAID',
      balance_due: '500.00',
    });

    const unpaidRes = await ReceiptService.buildFullInvoiceReceiptPayload({
      invoiceId: 'inv-1',
      tenantId: 'ten-1',
    });
    expect(unpaidRes.status).toBe('NOT_FULLY_PAID');

    // Marked PAID with no payment rows still produces valid full settlement receipt
    jest.spyOn(InvoiceModel, 'findDetailById').mockResolvedValueOnce(sampleInvoiceRow);
    jest.spyOn(InvoiceModel, 'findItemsByInvoiceId').mockResolvedValue([]);
    jest.spyOn(PaymentModel, 'findCompletedByInvoice').mockResolvedValue([]);
    jest.spyOn(InvoiceModel, 'ensureFullReceiptNumber').mockResolvedValue('RCPT-FULL-INV-2026-0100');

    const fullRes = await ReceiptService.buildFullInvoiceReceiptPayload({
      invoiceId: 'inv-1',
      tenantId: 'ten-1',
    });
    expect(fullRes.status).toBe('OK');
    if (fullRes.status === 'OK') {
      expect(fullRes.payload.receiptType).toBe('FULL_SETTLEMENT');
      expect(fullRes.payload.receiptNumber).toBe('RCPT-FULL-INV-2026-0100');
      expect(fullRes.payload.amountPaid).toBe(2000);
      expect(fullRes.payload.balanceDue).toBe(0);
      expect(fullRes.payload.currency).toBe('EUR');
    }
  });

  test('auto-dispatch avoids duplicate receipts on 1-payment full settlement and sends both on multi-installment completion', async () => {
    jest.spyOn(TenantModel, 'findById').mockResolvedValue({
      id: 'ten-1',
      name: 'EuroTech SAS',
      email: 'accounts@eurotech.test',
      autoSendPaymentReceipt: true,
      autoSendFinalReceipt: true,
      autoReceiptChannel: 'BOTH',
      whatsappEnabled: true,
      emailProviderMode: 'PLATFORM',
    } as any);
    jest.spyOn(InvoiceModel, 'findDetailById').mockResolvedValue(sampleInvoiceRow);
    jest.spyOn(InvoiceModel, 'findItemsByInvoiceId').mockResolvedValue([]);
    jest.spyOn(InvoiceModel, 'ensureFullReceiptNumber').mockResolvedValue('RCPT-FULL-INV-2026-0100');
    jest.spyOn(pdfService, 'generateReceiptPdf').mockResolvedValue(Buffer.from('%PDF-1.4 test'));

    // Case 1: Single payment settles 100% -> dispatches ONLY 1 consolidated final receipt (Email + WhatsApp)
    jest.spyOn(PaymentModel, 'findCompletedByInvoice').mockResolvedValue([
      {
        id: 'pay-only',
        status: 'COMPLETED',
        amount: '2000.00',
        receipt_number: 'RCPT-2026-0001',
        payment_method: 'BANK_TRANSFER',
        payment_date: new Date(),
      },
    ]);

    const singleFull = await ReceiptService.processAutomaticReceiptDispatch({
      invoiceId: 'inv-1',
      tenantId: 'ten-1',
      trigger: 'PAYMENT_RECEIVED',
      paymentId: 'pay-only',
      invoiceIsNowPaid: true,
    });

    expect(singleFull.dispatched).toBe(true);
    expect(singleFull.outcomes).toHaveLength(1);
    expect(emailService.sendTenantEmail).toHaveBeenCalledTimes(1);
    expect(whatsappService.sendPaymentReceipt).toHaveBeenCalledTimes(1);

    (emailService.sendTenantEmail as jest.Mock).mockClear();
    (whatsappService.sendPaymentReceipt as jest.Mock).mockClear();

    // Case 2: Second installment settles invoice -> dispatches per-payment receipt AND final receipt
    jest.spyOn(PaymentModel, 'findCompletedByInvoice').mockResolvedValue([
      { id: 'pay-1', status: 'COMPLETED', amount: '1000.00', receipt_number: 'RCPT-1', payment_method: 'CASH', payment_date: new Date() },
      { id: 'pay-2', status: 'COMPLETED', amount: '1000.00', receipt_number: 'RCPT-2', payment_method: 'CARD', payment_date: new Date() },
    ]);
    jest.spyOn(PaymentModel, 'findByIdAndInvoice').mockResolvedValue({
      id: 'pay-2',
      status: 'COMPLETED',
      amount: '1000.00',
      receipt_number: 'RCPT-2',
      payment_method: 'CARD',
      payment_date: new Date(),
    });

    const multiFull = await ReceiptService.processAutomaticReceiptDispatch({
      invoiceId: 'inv-1',
      tenantId: 'ten-1',
      trigger: 'PAYMENT_RECEIVED',
      paymentId: 'pay-2',
      invoiceIsNowPaid: true,
    });

    expect(multiFull.dispatched).toBe(true);
    expect(multiFull.outcomes).toHaveLength(2);
    expect(emailService.sendTenantEmail).toHaveBeenCalledTimes(2);
    expect(whatsappService.sendPaymentReceipt).toHaveBeenCalledTimes(2);

    // Case 3: MARKED_PAID with autoSendFinalReceipt disabled -> dispatches nothing
    jest.spyOn(TenantModel, 'findById').mockResolvedValueOnce({
      id: 'ten-1',
      autoSendPaymentReceipt: true,
      autoSendFinalReceipt: false,
      autoReceiptChannel: 'EMAIL',
    } as any);

    const suppressed = await ReceiptService.handleAutomaticReceiptDispatch({
      invoiceId: 'inv-1',
      tenantId: 'ten-1',
      trigger: 'MARKED_PAID',
      invoiceIsNowPaid: true,
    });
    expect(suppressed.dispatched).toBe(false);
    expect(suppressed.queued).toBe(false);
    expect(suppressed.outcomes).toHaveLength(0);
  });

  test('normalizeReceiptChannel strictly maps unknown inputs to fallback', () => {
    expect(normalizeReceiptChannel('EMAIL')).toBe('EMAIL');
    expect(normalizeReceiptChannel('whatsapp')).toBe('WHATSAPP');
    expect(normalizeReceiptChannel('both')).toBe('BOTH');
    expect(normalizeReceiptChannel('SMS_INJECT', 'EMAIL')).toBe('EMAIL');
  });
});

describe('Tenant Default Currency in Settings, Invoice & Quotation Creation', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedWithTransaction.mockReset();
  });

  test('SettingsService saves defaultCurrency, expanded receiptFields, and automatic receipt settings', async () => {
    jest.spyOn(TenantModel, 'findById').mockResolvedValue({
      id: 'ten-1',
      name: 'Acme',
      logoUrl: '',
      darajaC2bRegisteredAt: null,
    } as any);
    const updateSpy = jest.spyOn(TenantModel, 'update').mockResolvedValue({} as any);

    const res = await SettingsService.updateSettings({
      tenantId: 'ten-1',
      isSuperAdmin: false,
      canManageCredentials: true,
      body: {
        name: 'Acme Global',
        has_currency_setting: '1',
        defaultCurrency: 'USD',
        has_receipt_fields: '1',
        rec_showTenantLogo: '1',
        rec_showTenantAddress: '1',
        rec_showTenantEmail: '1',
        rec_showTenantPhone: '1',
        rec_showTenantKraPin: '1',
        rec_showClientEmail: '1',
        rec_showClientPhone: '1',
        rec_showClientAddress: '1',
        rec_showPaymentMethod: '1',
        rec_showMpesaRef: '1',
        rec_showBankDetails: '1',
        rec_showProject: '1',
        rec_showItemsBreakdown: '1',
        rec_showPaymentHistory: '1',
        rec_showBalanceSummary: '1',
        rec_showNotes: '1',
        rec_showWatermark: '1',
        rec_matchInvoiceTheme: '1',
        rec_receiptPrefix: 'INVREC',
        rec_receiptFooterNote: 'Thanks!',
        autoSendPaymentReceipt: '1',
        autoSendFinalReceipt: '1',
        autoReceiptChannel: 'BOTH',
        has_notification_settings: '1',
        whatsappEnabled: '1',
      },
    });

    expect(res.success).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith(
      'ten-1',
      expect.objectContaining({
        defaultCurrency: 'USD',
        autoSendPaymentReceipt: true,
        autoSendFinalReceipt: true,
        autoReceiptChannel: 'BOTH',
        whatsappPaymentReceipts: true,
        receiptFields: expect.objectContaining({
          matchInvoiceTheme: true,
          receiptPrefix: 'INVREC',
          showClientKraPin: false,
          showItemsBreakdown: true,
        }),
      })
    );
    updateSpy.mockRestore();
  });

  test('InvoiceService auto-fetches tenant default currency and saves new default when saveAsDefaultCurrency=1', async () => {
    mockedQuery
      .mockResolvedValueOnce({ rows: [{ id: 'inv-usd-1', invoice_number: 'INV-2026-0009', currency: 'GBP' }] } as any)
      .mockResolvedValueOnce({
        rows: [{ id: 'item-1', invoice_id: 'inv-usd-1', description: 'Advisory', quantity: '1', unit_price: '500', tax_rate: '16', line_tax: '80', line_total: '580' }],
      } as any);
    const setDefaultSpy = jest.spyOn(TenantModel, 'setDefaultCurrency').mockResolvedValue(undefined);

    // 1) Auto-fetch tenantDefaultCurrency ('GBP') when currency not explicitly provided
    const autoFetched = await InvoiceService.createInvoice({
      user: { id: 'u1', role: 'TENANT_ADMIN' },
      tenantId: 'ten-1',
      tenantDefaultCurrency: 'GBP',
      requiresDocPayment: false,
      body: {
        invoiceNumber: 'INV-2026-0009',
        recipientMode: 'quick',
        recipientName: 'UK Client',
        dueDate: '2026-12-31',
        itemDescriptions: ['Advisory'],
        itemQuantities: ['1'],
        itemUnitPrices: ['500'],
      },
    });

    expect(autoFetched.status).toBe('OK');
    if (autoFetched.status === 'OK') {
      expect(autoFetched.currency).toBe('GBP');
    }
    expect(setDefaultSpy).not.toHaveBeenCalled();

    // 2) Tenant without default sets USD + saveAsDefaultCurrency='1' on invoice creation
    mockedQuery
      .mockResolvedValueOnce({ rows: [{ id: 'inv-usd-2', invoice_number: 'INV-2026-0010', currency: 'USD' }] } as any)
      .mockResolvedValueOnce({
        rows: [{ id: 'item-2', invoice_id: 'inv-usd-2', description: 'Design Sprint', quantity: '1', unit_price: '1200', tax_rate: '16', line_tax: '192', line_total: '1392' }],
      } as any);

    const savedDefault = await InvoiceService.createInvoice({
      user: { id: 'u1', role: 'TENANT_ADMIN' },
      tenantId: 'ten-1',
      tenantDefaultCurrency: null,
      requiresDocPayment: false,
      body: {
        invoiceNumber: 'INV-2026-0010',
        recipientMode: 'quick',
        recipientName: 'US Client',
        dueDate: '2026-12-31',
        currency: 'USD',
        saveAsDefaultCurrency: '1',
        itemDescriptions: ['Design Sprint'],
        itemQuantities: ['1'],
        itemUnitPrices: ['1200'],
      },
    });

    expect(savedDefault.status).toBe('OK');
    if (savedDefault.status === 'OK') {
      expect(savedDefault.currency).toBe('USD');
    }
    expect(setDefaultSpy).toHaveBeenCalledWith('ten-1', 'USD');
    setDefaultSpy.mockRestore();
  });

  test('QuotationService persists currency and optionally updates tenant default currency', async () => {
    mockedQuery
      .mockResolvedValueOnce({ rows: [{ id: 'quo-eur-1', quotation_number: 'QUO-2026-0001', currency: 'EUR' }] } as any)
      .mockResolvedValueOnce({
        rows: [{ id: 'qitem-1', quotation_id: 'quo-eur-1', description: 'Architecture', quantity: '2', unit_price: '800', tax_rate: '16', line_tax: '256', line_total: '1856' }],
      } as any);
    const setDefaultSpy = jest.spyOn(TenantModel, 'setDefaultCurrency').mockResolvedValue(undefined);

    const outcome = await QuotationService.createQuotation({
      user: { id: 'u1', role: 'TENANT_ADMIN' },
      tenantId: 'ten-1',
      tenantDefaultCurrency: null,
      requiresDocPayment: false,
      body: {
        quotationNumber: 'QUO-2026-0001',
        recipientMode: 'quick',
        recipientName: 'Berlin Studio',
        title: 'Platform Build',
        validUntil: '2026-12-31',
        currency: 'EUR',
        saveAsDefaultCurrency: '1',
        itemDescriptions: ['Architecture'],
        itemQuantities: ['2'],
        itemUnitPrices: ['800'],
      },
    });

    expect(outcome.status).toBe('OK');
    if (outcome.status === 'OK') {
      expect(outcome.currency).toBe('EUR');
    }
    expect(setDefaultSpy).toHaveBeenCalledWith('ten-1', 'EUR');
    setDefaultSpy.mockRestore();
  });
});

describe('EJS Views Rendering, Searchable Currency Dropdown & Security Hygiene', () => {
  const viewsRoot = path.resolve(__dirname, '..', 'src', 'views');

  test('invoices/new.ejs auto-selects workspace default currency when set, and prompts with pre-checked save when unset', async () => {
    const htmlWithDefault = await ejs.renderFile(path.join(viewsRoot, 'pages/invoices/new.ejs'), {
      clients: [],
      projects: [],
      invoiceNumber: 'INV-2026-001',
      tenantDefaultCurrency: 'USD',
      popularCurrencies: POPULAR_CURRENCIES,
      otherWorldCurrencies: OTHER_WORLD_CURRENCIES,
      formatCurrency,
      formatKES,
    });
    expect(htmlWithDefault).toContain('Auto-loaded from workspace default (USD)');
    expect(htmlWithDefault).toContain('value="USD"');
    expect(htmlWithDefault).toContain('All World Currencies');
    expect(htmlWithDefault).toContain('Japanese Yen');

    const htmlUnset = await ejs.renderFile(path.join(viewsRoot, 'pages/invoices/new.ejs'), {
      clients: [],
      projects: [],
      invoiceNumber: 'INV-2026-002',
      tenantDefaultCurrency: null,
      popularCurrencies: POPULAR_CURRENCIES,
      otherWorldCurrencies: OTHER_WORLD_CURRENCIES,
      formatCurrency,
      formatKES,
    });
    expect(htmlUnset).toContain('No workspace default currency is set yet');
    expect(htmlUnset).toContain('name="saveAsDefaultCurrency"');
    expect(htmlUnset).toContain('checked');
  });

  test('invoices/show.ejs renders per-payment receipt links and Final Receipt controls for settled invoices', async () => {
    const html = await ejs.renderFile(path.join(viewsRoot, 'pages/invoices/show.ejs'), {
      invoice: {
        id: 'inv-1',
        invoice_number: 'INV-2026-0042',
        status: 'PAID',
        currency: 'USD',
        subtotal: '1000',
        tax_amount: '0',
        discount_amount: '0',
        total_amount: '1000',
        amount_paid: '1000',
        balance_due: '0',
        issue_date: new Date(),
        due_date: new Date(),
        tenant_name: 'Acme',
        client_name: 'Globex',
        public_token: 'tok-123',
        full_receipt_number: 'REC-FULL-INV-2026-0042',
      },
      items: [{ description: 'Consulting', quantity: 1, unit_price: '1000', line_tax: '0', line_total: '1000' }],
      payments: [
        { id: 'pay-1', status: 'COMPLETED', amount: '400', receipt_number: 'REC-1', payment_method: 'CASH', payment_date: new Date() },
        { id: 'pay-2', status: 'COMPLETED', amount: '600', receipt_number: 'REC-2', payment_method: 'CARD', payment_date: new Date() },
      ],
      appUrl: 'https://example.test',
      formatCurrency,
      formatKES,
      ...viewHelpers,
    });

    expect(html).toContain('/invoices/inv-1/receipt');
    expect(html).toContain('Final receipt (PDF)');
    expect(html).toContain('/invoices/inv-1/payments/pay-1/receipt');
    expect(html).toContain('/invoices/inv-1/payments/pay-2/receipt');
    expect(html).toContain('USD 1,000.00');
    expect(html).toContain('modalSendReceipt');
  });

  test('portal/pay.ejs renders individual payment receipt links for both partial and settled invoices', async () => {
    const html = await ejs.renderFile(path.join(viewsRoot, 'pages/portal/pay.ejs'), {
      title: 'Pay Invoice',
      invoice: {
        id: 'inv-1',
        public_token: 'tok-abc',
        invoice_number: 'INV-2026-0050',
        status: 'PARTIALLY_PAID',
        currency: 'EUR',
        subtotal: '1000',
        tax_amount: '0',
        total_amount: '1000',
        amount_paid: '400',
        balance_due: '600',
        issue_date: new Date(),
        due_date: new Date(),
        tenant_name: 'EuroCo',
        client_name: 'Client X',
      },
      items: [{ description: 'Design', quantity: 1, line_total: '1000' }],
      latestPayment: null,
      completedPayments: [
        { id: 'pay-p1', receipt_number: 'REC-001', amount: '400', payment_date: new Date() },
      ],
      formatCurrency,
      formatKES,
      ...viewHelpers,
    });

    expect(html).toContain('EUR 600.00');
    expect(html).toContain('/pay/tok-abc/payments/pay-p1/receipt');
    expect(html).toContain('Payment Receipts (1)');
  });

  test('all new and modified EJS views and client JS files obey strict zero-inline-CSS/JS and DOM safety rules', () => {
    const checkedViews = [
      'src/views/partials/currency-select.ejs',
      'src/views/pages/settings/index.ejs',
      'src/views/pages/invoices/new.ejs',
      'src/views/pages/invoices/edit.ejs',
      'src/views/pages/invoices/show.ejs',
      'src/views/pages/invoices/index.ejs',
      'src/views/pages/quotations/new.ejs',
      'src/views/pages/quotations/edit.ejs',
      'src/views/pages/quotations/show.ejs',
      'src/views/pages/quotations/index.ejs',
      'src/views/pages/portal/pay.ejs',
    ];

    for (const rel of checkedViews) {
      const content = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
      expect(content).not.toMatch(/<style\b/i);
      expect(content).not.toMatch(/\sstyle\s*=/i);
      expect(content).not.toMatch(/\son[a-z]+\s*=/i);
      expect(content).not.toMatch(/javascript:/i);
      // No inline <script> without src=
      const inlineScripts = content.match(/<script(?![^>]*\bsrc\s*=)[^>]*>/gi) || [];
      expect(inlineScripts).toEqual([]);
    }

    const checkedScripts = [
      'public/js/ui-components.js',
      'public/js/app.js',
      'public/js/invoices-show.js',
      'public/js/settings.js',
    ];

    for (const rel of checkedScripts) {
      const content = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
      expect(content).not.toMatch(/\.innerHTML\s*=/);
      expect(content).not.toMatch(/\.outerHTML\s*=/);
      expect(content).not.toMatch(/insertAdjacentHTML\s*\(/);
      expect(content).not.toMatch(/\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/);
    }
  });
});
