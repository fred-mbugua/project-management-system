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

jest.mock('../src/services/actionLog.service', () => ({
  __esModule: true,
  default: { record: jest.fn().mockResolvedValue(undefined) },
  ActionLogService: { record: jest.fn().mockResolvedValue(undefined) },
}));

import { query, withTransaction } from '../src/config/database';
import { TaxPricingMode, TaxType, UserRole, MaintenanceFrequency, MaintenanceStatus } from '../src/models/types';
import {
  calculateInvoiceTotals,
  calculateLineItem,
  calculateSingleChargeTax,
  getTaxRateForType,
  getTenantDefaultTaxType,
  normalizePricingMode,
  normalizeTaxClassification,
  resolveDocumentTaxMeta,
} from '../src/utils/taxCalculator';
import { InvoiceService } from '../src/services/invoice.service';
import { QuotationService } from '../src/services/quotation.service';
import { MaintenanceService } from '../src/services/maintenance.service';
import { pdfService } from '../src/services/pdf.service';
import { TenantModel } from '../src/models';
import { resolveDocumentPaymentOptions, buildMpesaPaymentLine } from '../src/utils/paymentOptions';

const mockedQuery = query as jest.MockedFunction<typeof query>;
const mockedWithTransaction = withTransaction as jest.MockedFunction<typeof withTransaction>;

describe('Tax Calculator Engine - Classifications & Pricing Modes', () => {
  test('16% VAT + Tax Exclusive: KES 10,000 + 16% VAT = KES 11,600', () => {
    const line = calculateLineItem({
      description: 'Consulting',
      quantity: 1,
      unitPrice: 10000,
      taxType: TaxType.VAT_16,
      pricingMode: TaxPricingMode.EXCLUSIVE,
    });

    expect(line.taxableAmount).toBe(10000);
    expect(line.taxAmount).toBe(1600);
    expect(line.lineTotal).toBe(11600);
    expect(line.taxRate).toBe(16);

    const totals = calculateInvoiceTotals(
      [{ description: 'Consulting', quantity: 1, unitPrice: 10000, taxType: TaxType.VAT_16 }],
      TaxPricingMode.EXCLUSIVE
    );
    expect(totals.subtotal).toBe(10000);
    expect(totals.totalTax).toBe(1600);
    expect(totals.grandTotal).toBe(11600);
  });

  test('16% VAT + Tax Inclusive: KES 11,600 extracts KES 10,000 base + KES 1,600 VAT', () => {
    const line = calculateLineItem({
      description: 'Consulting',
      quantity: 1,
      unitPrice: 11600,
      taxType: TaxType.VAT_16,
      pricingMode: TaxPricingMode.INCLUSIVE,
    });

    expect(line.taxableAmount).toBe(10000);
    expect(line.taxAmount).toBe(1600);
    expect(line.lineTotal).toBe(11600);
    expect(line.taxRate).toBe(16);

    const totals = calculateInvoiceTotals(
      [{ description: 'Consulting', quantity: 1, unitPrice: 11600, taxType: TaxType.VAT_16 }],
      TaxPricingMode.INCLUSIVE
    );
    expect(totals.subtotal).toBe(10000);
    expect(totals.totalTax).toBe(1600);
    expect(totals.grandTotal).toBe(11600);
  });

  test('16% VAT + Tax Inclusive preserves exact total with zero rounding drift on non-divisible amounts', () => {
    const line = calculateLineItem({
      description: 'Rounding Check',
      quantity: 1,
      unitPrice: 10000,
      taxType: TaxType.VAT_16,
      pricingMode: TaxPricingMode.INCLUSIVE,
    });

    expect(line.lineTotal).toBe(10000);
    expect(line.taxableAmount).toBe(8620.69);
    expect(line.taxAmount).toBe(1379.31);
    expect(Number((line.taxableAmount + line.taxAmount).toFixed(2))).toBe(10000);
  });

  test('Exempt (0%) applies zero tax in both Exclusive and Inclusive pricing modes', () => {
    const excl = calculateSingleChargeTax(10000, TaxType.EXEMPT, TaxPricingMode.EXCLUSIVE);
    const incl = calculateSingleChargeTax(10000, TaxType.EXEMPT, TaxPricingMode.INCLUSIVE);

    expect(excl).toEqual({
      subtotal: 10000,
      taxAmount: 0,
      totalAmount: 10000,
      taxType: TaxType.EXEMPT,
      taxRate: 0,
      pricingMode: TaxPricingMode.EXCLUSIVE,
    });
    expect(incl).toEqual({
      subtotal: 10000,
      taxAmount: 0,
      totalAmount: 10000,
      taxType: TaxType.EXEMPT,
      taxRate: 0,
      pricingMode: TaxPricingMode.INCLUSIVE,
    });
  });

  test('Non-VAT (0%) applies zero tax and tracks separately as NON_VAT', () => {
    const res = calculateSingleChargeTax(25000, TaxType.NON_VAT, TaxPricingMode.INCLUSIVE);
    expect(res.subtotal).toBe(25000);
    expect(res.taxAmount).toBe(0);
    expect(res.totalAmount).toBe(25000);
    expect(res.taxType).toBe(TaxType.NON_VAT);
    expect(res.taxRate).toBe(0);

    const meta = resolveDocumentTaxMeta({ tax_type: TaxType.NON_VAT, pricing_mode: TaxPricingMode.EXCLUSIVE });
    expect(meta.taxType).toBe(TaxType.NON_VAT);
    expect(meta.shortLabel).toBe('Non-VAT');
    expect(meta.summaryLineLabel).toBe('Non-VAT (0%):');
    expect(meta.isTaxableVat).toBe(false);
  });

  test('Security allow-list validation rejects invalid/injection taxType and pricingMode inputs', () => {
    expect(normalizeTaxClassification("VAT_16'; DROP TABLE invoices;--")).toBe(TaxType.VAT_16);
    expect(normalizeTaxClassification('non_vat')).toBe(TaxType.NON_VAT);
    expect(normalizeTaxClassification('EXEMPT')).toBe(TaxType.EXEMPT);
    expect(normalizeTaxClassification(undefined, false)).toBe(TaxType.EXEMPT);
    expect(normalizePricingMode('INCLUSIVE')).toBe(TaxPricingMode.INCLUSIVE);
    expect(normalizePricingMode('inclusive')).toBe(TaxPricingMode.INCLUSIVE);
    expect(normalizePricingMode('<script>alert(1)</script>')).toBe(TaxPricingMode.EXCLUSIVE);
    expect(getTaxRateForType(TaxType.VAT_16)).toBe(16);
    expect(getTaxRateForType(TaxType.EXEMPT)).toBe(0);
    expect(getTaxRateForType(TaxType.NON_VAT)).toBe(0);
  });

  test('getTenantDefaultTaxType defaults non-VAT registered tenants to NON_VAT', () => {
    expect(getTenantDefaultTaxType({ vatRegistered: false })).toBe(TaxType.NON_VAT);
    expect(getTenantDefaultTaxType({ vatRegistered: true })).toBe(TaxType.VAT_16);
    expect(getTenantDefaultTaxType({ vatRegistered: true, defaultTaxType: TaxType.EXEMPT })).toBe(TaxType.EXEMPT);
  });
});

describe('Invoice, Quotation & Maintenance Services - Tax Classification & Pricing Mode', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedWithTransaction.mockReset();
    jest.clearAllMocks();
  });

  test('InvoiceService.createInvoice calculates Tax Inclusive 16% VAT accurately', async () => {
    mockedQuery
      // InvoiceModel.create -> INSERT invoices
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'inv-1',
            tenant_id: 'tenant-1',
            invoice_number: 'INV-2026-0099',
            subtotal: '10000.00',
            tax_amount: '1600.00',
            total_amount: '11600.00',
            amount_paid: '0.00',
            balance_due: '11600.00',
            tax_type: TaxType.VAT_16,
            pricing_mode: TaxPricingMode.INCLUSIVE,
            include_vat: true,
            status: 'UNPAID',
            issue_date: '2026-12-01',
            due_date: '2026-12-31',
            created_at: '2026-12-01',
            updated_at: '2026-12-01',
          },
        ],
        rowCount: 1,
      } as any)
      // InvoiceModel.create -> INSERT invoice_items
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'item-1',
            invoice_id: 'inv-1',
            description: 'Consulting Retainer',
            quantity: '1',
            unit_price: '11600',
            discount_percent: '0',
            tax_type: TaxType.VAT_16,
            tax_rate: '16',
            line_subtotal: '10000',
            line_tax: '1600',
            line_total: '11600',
            sort_order: 0,
            created_at: '2026-12-01',
          },
        ],
        rowCount: 1,
      } as any);

    // Tenant is not connected to eTIMS, so no background transmission is queued
    jest.spyOn(TenantModel, 'findById').mockResolvedValueOnce(null);

    const result = await InvoiceService.createInvoice({
      tenantId: 'tenant-1',
      invoicePrefix: 'INV',
      user: { id: 'u1', role: UserRole.TENANT_OWNER },
      body: {
        invoiceNumber: 'INV-2026-0099',
        recipientName: 'Acme Kenya Ltd',
        title: 'Inclusive Retainer',
        dueDate: '2026-12-31',
        taxType: 'VAT_16',
        pricingMode: 'INCLUSIVE',
        itemDescriptions: ['Consulting Retainer'],
        itemQuantities: ['1'],
        itemUnitPrices: ['11600'],
      },
      requiresDocPayment: false,
    });

    expect(result.status).toBe('OK');
    const insertInvoiceCall = mockedQuery.mock.calls[0];
    expect(insertInvoiceCall[0]).toContain('tax_type');
    expect(insertInvoiceCall[0]).toContain('pricing_mode');
    expect(insertInvoiceCall[1]).toContain(10000);
    expect(insertInvoiceCall[1]).toContain(1600);
    expect(insertInvoiceCall[1]).toContain(11600);
    expect(insertInvoiceCall[1]).toContain(TaxType.VAT_16);
    expect(insertInvoiceCall[1]).toContain(TaxPricingMode.INCLUSIVE);
  });

  test('QuotationService.createQuotation persists NON_VAT classification with 0 tax', async () => {
    mockedQuery
      // QuotationModel.create -> INSERT quotations
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'q-1',
            tenant_id: 'tenant-1',
            quotation_number: 'QUO-2026-0001',
            subtotal: '5000.00',
            tax_amount: '0.00',
            total_amount: '5000.00',
            tax_type: TaxType.NON_VAT,
            pricing_mode: TaxPricingMode.EXCLUSIVE,
            include_vat: false,
            status: 'SENT',
            issue_date: '2026-12-01',
            valid_until: '2026-12-31',
            created_at: '2026-12-01',
            updated_at: '2026-12-01',
          },
        ],
        rowCount: 1,
      } as any)
      // QuotationModel.create -> INSERT quotation_items
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'q-item-1',
            quotation_id: 'q-1',
            description: 'Domain Registration Pass-Through',
            quantity: '1',
            unit_price: '5000',
            discount_percent: '0',
            tax_type: TaxType.NON_VAT,
            tax_rate: '0',
            line_total: '5000',
            sort_order: 0,
            created_at: '2026-12-01',
          },
        ],
        rowCount: 1,
      } as any);

    const result = await QuotationService.createQuotation({
      tenantId: 'tenant-1',
      quotePrefix: 'QUO',
      user: { id: 'u1', role: UserRole.TENANT_OWNER },
      body: {
        quotationNumber: 'QUO-2026-0001',
        recipientName: 'Pass-through Vendor Client',
        title: 'Domain & Third-Party Hosting Pass-Through',
        validUntil: '2026-12-31',
        taxType: 'NON_VAT',
        pricingMode: 'EXCLUSIVE',
        itemDescriptions: ['Domain Registration Pass-Through'],
        itemQuantities: ['1'],
        itemUnitPrices: ['5000'],
      },
      requiresDocPayment: false,
    });

    expect(result.status).toBe('OK');
    const insertQuoteCall = mockedQuery.mock.calls[0];
    expect(insertQuoteCall[0]).toContain('tax_type');
    expect(insertQuoteCall[0]).toContain('pricing_mode');
    expect(insertQuoteCall[1]).toContain(TaxType.NON_VAT);
    expect(insertQuoteCall[1]).toContain(5000);
    expect(insertQuoteCall[1]).toContain(0);
  });

  test('MaintenanceService.createSchedule stores explicit NON_VAT and INCLUSIVE pricingMode', async () => {
    mockedQuery
      .mockResolvedValueOnce({ rows: [{ id: 'client-1' }], rowCount: 1 } as any)
      .mockResolvedValueOnce({ rows: [{ id: 'sched-10' }], rowCount: 1 } as any);

    const outcome = await MaintenanceService.createSchedule({
      user: { id: 'u1', role: UserRole.TENANT_OWNER, projectScope: 'ALL' },
      tenantId: 'tenant-1',
      body: {
        title: 'Inclusive SLA Contract',
        clientId: 'client-1',
        frequency: MaintenanceFrequency.MONTHLY,
        chargeAmount: '11600',
        taxType: 'VAT_16',
        pricingMode: 'INCLUSIVE',
        startDate: '2099-02-01',
        nextDueDate: '2099-02-01',
      },
    });

    expect(outcome.success).toBe(true);
    const insertCall = mockedQuery.mock.calls[1];
    expect(insertCall[0]).toContain('pricing_mode');
    expect(insertCall[1]?.[7]).toBe(TaxType.VAT_16);
    expect(insertCall[1]?.[8]).toBe(16);
    expect(insertCall[1]?.[9]).toBe(TaxPricingMode.INCLUSIVE);
  });
});

describe('PDF Service & EJS Views - Tax Modes & Pricing Page Comparison', () => {
  const viewsRoot = path.resolve(process.cwd(), 'src', 'views');
  const baseHelpers = {
    formatKES: (v: number | string) =>
      `KES ${Number(v || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    hasModuleAccess: () => true,
    appName: 'Freestyle Code ERP',
    appUrl: 'https://projects.freestylecodetechnologies.com',
    resolveDocumentPaymentOptions,
    buildMpesaPaymentLine,
    humanize: (v: unknown) => {
      const text = String(v ?? '').replace(/_/g, ' ').trim().toLowerCase();
      return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
    },
  };

  test('pdfService.generateDocumentHtml renders Tax Inclusive VAT and Non-VAT accurately with XSS escaping', async () => {
    const inclHtml = await pdfService.generateDocumentHtml({
      type: 'invoice',
      documentNumber: 'INV-2026-100',
      issueDate: '2026-12-01',
      dueDateOrValidUntil: '2026-12-15',
      dueDateLabel: 'Due Date',
      status: 'UNPAID',
      subtotal: 10000,
      taxAmount: 1600,
      discountAmount: 0,
      totalAmount: 11600,
      amountPaid: 0,
      balanceDue: 11600,
      includeVat: true,
      taxType: TaxType.VAT_16,
      pricingMode: TaxPricingMode.INCLUSIVE,
      tenant: { name: 'Freestyle Code' },
      client: { name: 'Client <script>alert(1)</script>' },
      items: [
        {
          description: 'Software Support',
          quantity: 1,
          unitPrice: 11600,
          taxType: TaxType.VAT_16,
          taxRate: 16,
          lineTax: 1600,
          lineTotal: 11600,
        },
      ],
    });

    expect(inclHtml).toContain('Unit Price (Tax Incl.)');
    expect(inclHtml).toContain('VAT (16% Included)');
    expect(inclHtml).toContain('Tax Inclusive');
    expect(inclHtml).not.toContain('<script>alert(1)</script>');

    const nonVatHtml = await pdfService.generateDocumentHtml({
      type: 'quotation',
      documentNumber: 'QUO-2026-200',
      issueDate: '2026-12-01',
      dueDateOrValidUntil: '2026-12-31',
      dueDateLabel: 'Valid Until',
      status: 'SENT',
      subtotal: 8000,
      taxAmount: 0,
      discountAmount: 0,
      totalAmount: 8000,
      includeVat: false,
      taxType: TaxType.NON_VAT,
      pricingMode: TaxPricingMode.EXCLUSIVE,
      tenant: { name: 'Freestyle Code' },
      client: { name: 'Vendor Client' },
      items: [
        {
          description: 'Pass-through Hosting Cost',
          quantity: 1,
          unitPrice: 8000,
          taxType: TaxType.NON_VAT,
          taxRate: 0,
          lineTax: 0,
          lineTotal: 8000,
        },
      ],
    });

    expect(nonVatHtml).toContain('Non-VAT (0%)');
    expect(nonVatHtml).not.toContain('16% VAT');
  });

  test('Pricing page Plan comparison includes all payment options, Client Payment Portal, Recurring Maintenance & SLAs, and Audit Logs across all plans', async () => {
    const plans = [
      {
        id: 'p-1',
        name: 'Starter',
        tier: 'STARTER',
        monthlyPrice: 500,
        frequency: 'monthly',
        maxUsers: 1,
        maxProjects: 10,
        maxStorageMb: 500,
        features: {
          invoicing: true,
          mpesa: true,
          reports: true,
          maintenance: true,
          clientPortal: true,
          auditLogs: true,
        },
      },
      {
        id: 'p-2',
        name: 'Professional',
        tier: 'PROFESSIONAL',
        monthlyPrice: 1000,
        frequency: 'monthly',
        maxUsers: 3,
        maxProjects: 30,
        maxStorageMb: 1000,
        features: {
          invoicing: true,
          mpesa: true,
          reports: true,
          maintenance: true,
          clientPortal: true,
          auditLogs: true,
        },
      },
      {
        id: 'p-3',
        name: 'Enterprise',
        tier: 'ENTERPRISE',
        monthlyPrice: 1500,
        frequency: 'monthly',
        maxUsers: 10,
        maxProjects: 50,
        maxStorageMb: 2000,
        features: {
          invoicing: true,
          mpesa: true,
          reports: true,
          maintenance: true,
          clientPortal: true,
          auditLogs: true,
        },
      },
    ];

    const html = await ejs.renderFile(path.join(viewsRoot, 'pages/marketing/pricing.ejs'), {
      ...baseHelpers,
      plans,
      payPerDocConfig: { enabled: true, invoicePriceKes: 10, quotationPriceKes: 10 },
    });

    // All three plans differ by team seats, active projects, and file storage
    expect(html).toContain('Team members');
    expect(html).toContain('Active projects');
    expect(html).toContain('File storage');
    expect(html).toContain('1 user');
    expect(html).toContain('3 users');
    expect(html).toContain('10 users');

    // Every shared feature row must be included across ALL plans (count === plans.length)
    const countMatches = (needle: string) => html.split(needle).length - 1;
    expect(html).toContain('M-Pesa STK Push, Paybill/Till and card');
    expect(html).toContain('Payment links by WhatsApp, SMS and email');
    expect(html).toContain('Recurring maintenance and SLAs');
    expect(html).toContain('Expenses, VAT summary and audit log');
    expect(countMatches('cell-included')).toBeGreaterThanOrEqual(plans.length * 12);
    expect(html).not.toContain('<span class="text-muted">&mdash;</span>');
  });

  test('Invoice, Quotation, Maintenance, Portal & Accounting EJS templates render Tax Classification & Pricing Mode controls', async () => {
    const newInvHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/invoices/new.ejs'), {
      ...baseHelpers,
      invoiceNumber: 'INV-2026-0001',
      clients: [],
      projects: [],
      defaultTaxType: TaxType.VAT_16,
      defaultPricingMode: TaxPricingMode.EXCLUSIVE,
    });
    expect(newInvHtml).toContain('name="taxType"');
    expect(newInvHtml).toContain('value="VAT_16"');
    expect(newInvHtml).toContain('value="EXEMPT"');
    expect(newInvHtml).toContain('value="NON_VAT"');
    expect(newInvHtml).toContain('name="pricingMode"');
    expect(newInvHtml).toContain('value="EXCLUSIVE"');
    expect(newInvHtml).toContain('value="INCLUSIVE"');

    const newQuoteHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/quotations/new.ejs'), {
      ...baseHelpers,
      quotationNumber: 'QUO-2026-0001',
      clients: [],
      projects: [],
      defaultTaxType: TaxType.NON_VAT,
      defaultPricingMode: TaxPricingMode.INCLUSIVE,
    });
    expect(newQuoteHtml).toContain('name="taxType"');
    expect(newQuoteHtml).toContain('value="NON_VAT" selected');
    expect(newQuoteHtml).toContain('value="INCLUSIVE" checked');

    const showInvHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/invoices/show.ejs'), {
      ...baseHelpers,
      invoice: {
        id: 'inv-1',
        invoice_number: 'INV-2026-0001',
        status: 'UNPAID',
        issue_date: '2026-12-01',
        due_date: '2026-12-15',
        subtotal: 10000,
        tax_amount: 1600,
        discount_amount: 0,
        total_amount: 11600,
        amount_paid: 0,
        balance_due: 11600,
        tax_type: TaxType.VAT_16,
        pricing_mode: TaxPricingMode.INCLUSIVE,
        include_vat: true,
        client_name: 'Test Client',
      },
      items: [{ description: 'Item A', quantity: 1, unit_price: 11600, line_tax: 1600, line_total: 11600 }],
      payments: [],
      taxMeta: resolveDocumentTaxMeta({ tax_type: TaxType.VAT_16, pricing_mode: TaxPricingMode.INCLUSIVE }),
    });
    expect(showInvHtml).toContain('action="/invoices/inv-1/toggle-vat"');
    expect(showInvHtml).toContain('Unit price (tax incl.)');
    expect(showInvHtml).toContain('VAT (16% Included):');
    expect(showInvHtml).toContain('Tax Inclusive');

    const showQuoteHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/quotations/show.ejs'), {
      ...baseHelpers,
      quotation: {
        id: 'q-1',
        quotation_number: 'QUO-2026-0001',
        status: 'SENT',
        issue_date: '2026-12-01',
        valid_until: '2026-12-31',
        subtotal: 5000,
        tax_amount: 0,
        discount_amount: 0,
        total_amount: 5000,
        tax_type: TaxType.NON_VAT,
        pricing_mode: TaxPricingMode.EXCLUSIVE,
        include_vat: false,
        client_name: 'Vendor Client',
      },
      items: [{ description: 'Pass-through Cost', quantity: 1, unit_price: 5000, line_total: 5000 }],
      taxMeta: resolveDocumentTaxMeta({ tax_type: TaxType.NON_VAT, pricing_mode: TaxPricingMode.EXCLUSIVE }),
    });
    expect(showQuoteHtml).toContain('action="/quotations/q-1/update-tax"');
    expect(showQuoteHtml).toContain('Non-VAT (0%)');

    const portalHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/portal/pay.ejs'), {
      ...baseHelpers,
      title: 'Pay Invoice',
      invoice: {
        id: 'inv-1',
        public_token: 'tok-1',
        invoice_number: 'INV-2026-0001',
        status: 'UNPAID',
        issue_date: '2026-12-01',
        due_date: '2026-12-15',
        subtotal: 10000,
        tax_amount: 1600,
        total_amount: 11600,
        amount_paid: 0,
        balance_due: 11600,
        tax_type: TaxType.VAT_16,
        pricing_mode: TaxPricingMode.INCLUSIVE,
        tenant_name: 'Freestyle Code',
        client_name: 'Acme',
      },
      items: [{ description: 'Service', quantity: 1, line_total: 11600 }],
      latestPayment: null,
      taxMeta: resolveDocumentTaxMeta({ tax_type: TaxType.VAT_16, pricing_mode: TaxPricingMode.INCLUSIVE }),
      c2bEnabled: false,
      c2bShortcode: '',
    });
    expect(portalHtml).toContain('Subtotal (Base)');
    expect(portalHtml).toContain('VAT (16% Included)');
  });
});
