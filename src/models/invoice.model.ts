// ══════════════════════════════════════════════════════════════════════
// Invoice Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { TENANT_EINVOICING_STATUS_SQL } from '../utils/taxEinvoicing';
import { decryptTenantCredentialColumns } from './tenant.model';
import { PoolClient } from 'pg';
import { query } from '../config/database';
import { withMediaUrls } from '../utils/mediaUrl';
import { Invoice, InvoiceItem, InvoiceStatus, TaxPricingMode, TaxType } from './types';

export interface CreateInvoiceItemInput {
  description: string;
  quantity: number;
  unitPrice: number;
  discountPercent?: number;
  taxType?: TaxType;
  taxRate?: number;
  lineTotal: number;
  lineTax?: number;
  sortOrder?: number;
}

export interface CreateInvoiceInput {
  id?: string;
  tenantId: string;
  clientId?: string | null;
  projectId?: string | null;
  quotationId?: string | null;
  invoiceNumber: string;
  title?: string | null;
  status?: InvoiceStatus;
  issueDate?: Date;
  dueDate: Date;
  subtotal?: number;
  taxAmount?: number;
  discountAmount?: number;
  totalAmount?: number;
  amountPaid?: number;
  balanceDue?: number;
  currency?: string;
  notes?: string | null;
  terms?: string | null;
  template?: string;
  etimsVerificationHash?: string | null;
  etimsQrPayload?: string | null;
  tenantKraPin?: string | null;
  clientKraPin?: string | null;
  includeVat?: boolean;
  taxType?: TaxType;
  pricingMode?: TaxPricingMode;
  recipientName?: string | null;
  recipientEmail?: string | null;
  recipientPhone?: string | null;
  recipientAddress?: string | null;
  recipientCity?: string | null;
  recipientKraPin?: string | null;
  requiresDocPayment?: boolean;
  docPaymentStatus?: 'NOT_REQUIRED' | 'PENDING' | 'PAID';
  docPaymentAmount?: number | null;
  items?: CreateInvoiceItemInput[];
}

export class InvoiceModel {
  private static mapRow(row: any): Invoice {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      clientId: row.client_id,
      projectId: row.project_id,
      quotationId: row.quotation_id,
      invoiceNumber: row.invoice_number,
      title: row.title,
      status: row.status,
      issueDate: new Date(row.issue_date),
      dueDate: new Date(row.due_date),
      subtotal: parseFloat(row.subtotal),
      taxAmount: parseFloat(row.tax_amount),
      discountAmount: parseFloat(row.discount_amount),
      totalAmount: parseFloat(row.total_amount),
      amountPaid: parseFloat(row.amount_paid),
      balanceDue: parseFloat(row.balance_due),
      currency: row.currency ? String(row.currency).trim().toUpperCase() : 'KES',
      fullReceiptNumber: row.full_receipt_number || null,
      notes: row.notes,
      terms: row.terms,
      template: row.template,
      etimsVerificationHash: row.etims_verification_hash,
      etimsQrPayload: row.etims_qr_payload,
      tenantKraPin: row.tenant_kra_pin,
      clientKraPin: row.client_kra_pin,
      includeVat: row.include_vat !== false,
      taxType: (row.tax_type || (row.include_vat === false ? TaxType.EXEMPT : TaxType.VAT_16)) as TaxType,
      pricingMode: (row.pricing_mode === TaxPricingMode.INCLUSIVE ? TaxPricingMode.INCLUSIVE : TaxPricingMode.EXCLUSIVE) as TaxPricingMode,
      recipientName: row.recipient_name || null,
      recipientEmail: row.recipient_email || null,
      recipientPhone: row.recipient_phone || null,
      recipientAddress: row.recipient_address || null,
      recipientCity: row.recipient_city || null,
      recipientKraPin: row.recipient_kra_pin || null,
      requiresDocPayment: Boolean(row.requires_doc_payment),
      docPaymentStatus: row.doc_payment_status || 'NOT_REQUIRED',
      docPaymentAmount: row.doc_payment_amount != null ? parseFloat(row.doc_payment_amount) : null,
      docPaymentRef: row.doc_payment_ref || null,
      docPaidAt: row.doc_paid_at ? new Date(row.doc_paid_at) : null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  private static mapItemRow(row: any): InvoiceItem {
    return {
      id: row.id,
      invoiceId: row.invoice_id,
      description: row.description,
      quantity: parseFloat(row.quantity),
      unitPrice: parseFloat(row.unit_price),
      discountPercent: parseFloat(row.discount_percent),
      taxType: row.tax_type,
      taxRate: parseFloat(row.tax_rate),
      lineTotal: parseFloat(row.line_total),
      lineTax: parseFloat(row.line_tax),
      sortOrder: row.sort_order,
    };
  }

  static async findById(id: string, client?: PoolClient): Promise<Invoice | null> {
    const sql = `SELECT * FROM invoices WHERE id = $1 LIMIT 1`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByTenant(tenantId: string, client?: PoolClient): Promise<Invoice[]> {
    const sql = `SELECT * FROM invoices WHERE tenant_id = $1 ORDER BY created_at DESC`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [tenantId]);
    return res.rows.map(this.mapRow);
  }

  static async create(data: CreateInvoiceInput, client?: PoolClient): Promise<Invoice> {
    const sql = `
      INSERT INTO invoices (
        id, tenant_id, client_id, project_id, quotation_id,
        invoice_number, title, status, issue_date, due_date,
        subtotal, tax_amount, discount_amount, total_amount,
        amount_paid, balance_due, notes, terms, template,
        etims_verification_hash, etims_qr_payload, tenant_kra_pin, client_kra_pin, include_vat,
        tax_type, pricing_mode,
        recipient_name, recipient_email, recipient_phone, recipient_address, recipient_city, recipient_kra_pin,
        requires_doc_payment, doc_payment_status, doc_payment_amount, currency, public_token, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24,
        $25::tax_type, $26,
        $27, $28, $29, $30, $31, $32, $33, $34, $35, $36, gen_random_uuid()::text, NOW()
      )
      RETURNING *
    `;
    const effectiveTaxType = data.taxType || (data.includeVat === false ? TaxType.EXEMPT : TaxType.VAT_16);
    const effectivePricingMode = data.pricingMode || TaxPricingMode.EXCLUSIVE;
    const effectiveIncludeVat = effectiveTaxType === TaxType.VAT_16;
    const values = [
      data.id || null,
      data.tenantId,
      data.clientId || null,
      data.projectId || null,
      data.quotationId || null,
      data.invoiceNumber,
      data.title || null,
      data.status || InvoiceStatus.DRAFT,
      data.issueDate || new Date(),
      data.dueDate,
      data.subtotal || 0,
      data.taxAmount || 0,
      data.discountAmount || 0,
      data.totalAmount || 0,
      data.amountPaid || 0,
      data.balanceDue != null ? data.balanceDue : data.totalAmount || 0,
      data.notes || null,
      data.terms || null,
      data.template || 'modern',
      data.etimsVerificationHash || null,
      data.etimsQrPayload || null,
      data.tenantKraPin || null,
      data.clientKraPin || null,
      effectiveIncludeVat,
      effectiveTaxType,
      effectivePricingMode,
      data.recipientName || null,
      data.recipientEmail || null,
      data.recipientPhone || null,
      data.recipientAddress || null,
      data.recipientCity || null,
      data.recipientKraPin || null,
      Boolean(data.requiresDocPayment),
      data.docPaymentStatus || (data.requiresDocPayment ? 'PENDING' : 'NOT_REQUIRED'),
      data.docPaymentAmount ?? null,
      (data.currency || 'KES').trim().toUpperCase(),
    ];
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    const invoice = this.mapRow(res.rows[0]);

    if (data.items && data.items.length > 0) {
      for (const item of data.items) {
        await this.addItem(invoice.id, item, client);
      }
    }

    return invoice;
  }

  static async addItem(
    invoiceId: string,
    item: CreateInvoiceItemInput,
    client?: PoolClient
  ): Promise<InvoiceItem> {
    const sql = `
      INSERT INTO invoice_items (
        id, invoice_id, description, quantity, unit_price,
        discount_percent, tax_type, tax_rate, line_total, line_tax, sort_order
      ) VALUES (
        gen_random_uuid()::text,
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
      )
      RETURNING *
    `;
    const values = [
      invoiceId,
      item.description,
      item.quantity,
      item.unitPrice,
      item.discountPercent || 0,
      item.taxType || TaxType.VAT_16,
      item.taxRate ?? 16,
      item.lineTotal,
      item.lineTax || 0,
      item.sortOrder || 0,
    ];
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapItemRow(res.rows[0]);
  }

  static async countByTenant(tenantId: string, client?: PoolClient): Promise<number> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT COUNT(*)::int as count FROM invoices WHERE tenant_id = $1`,
      [tenantId]
    );
    return res.rows[0]?.count || 0;
  }

  static async createRecurringInvoiceRow(
    data: {
      tenantId: string;
      clientId: string;
      projectId: string | null;
      recurringScheduleId: string;
      invoiceNumber: string;
      title: string;
      issueDate?: Date;
      dueDate: Date;
      subtotal: number;
      taxAmount: number;
      totalAmount: number;
      notes: string;
      terms: string;
      template: string;
      tenantKraPin: string;
      clientKraPin: string | null;
      taxType?: TaxType;
      pricingMode?: TaxPricingMode;
      includeVat?: boolean;
      currency?: string;
    },
    client?: PoolClient
  ): Promise<any> {
    const runner = client ? client.query.bind(client) : query;
    const effectiveTaxType = data.taxType || (data.taxAmount > 0 ? TaxType.VAT_16 : TaxType.EXEMPT);
    const effectivePricingMode = data.pricingMode || TaxPricingMode.EXCLUSIVE;
    const effectiveIncludeVat = data.includeVat !== undefined ? data.includeVat : effectiveTaxType === TaxType.VAT_16;
    const effectiveCurrency = (data.currency || 'KES').trim().toUpperCase();
    const sql = `
      INSERT INTO invoices (
        id, tenant_id, client_id, project_id, recurring_schedule_id,
        invoice_number, title, status, issue_date, due_date,
        subtotal, tax_amount, discount_amount, total_amount, amount_paid, balance_due,
        notes, terms, template, tenant_kra_pin, client_kra_pin,
        include_vat, tax_type, pricing_mode, currency, public_token, created_at, updated_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4,
        $5, $6, 'SENT', COALESCE($7, NOW()), $8,
        $9, $10, 0, $11, 0, $11,
        $12, $13, $14, $15, $16,
        $17, $18::tax_type, $19, $20, gen_random_uuid()::text, NOW(), NOW()
      )
      RETURNING *
    `;
    const res = await runner(sql, [
      data.tenantId,
      data.clientId,
      data.projectId,
      data.recurringScheduleId,
      data.invoiceNumber,
      data.title,
      data.issueDate || null,
      data.dueDate,
      data.subtotal,
      data.taxAmount,
      data.totalAmount,
      data.notes,
      data.terms,
      data.template,
      data.tenantKraPin,
      data.clientKraPin,
      effectiveIncludeVat,
      effectiveTaxType,
      effectivePricingMode,
      effectiveCurrency,
    ]);
    return res.rows[0];
  }

  static async findByPublicTokenWithDetails(token: string, client?: PoolClient): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT 
        i.*,
        t.name as tenant_name, t.slug as tenant_slug, t.email as tenant_email, t.phone as tenant_phone,
        t.address as tenant_address, t.city as tenant_city, t.country as tenant_country, t.kra_pin as tenant_kra_pin,
        t.logo_url as tenant_logo_url, t.primary_color as tenant_primary_color,
        t.secondary_color as tenant_secondary_color, t.accent_color as tenant_accent_color,
        t.bank_details as tenant_bank_details, t.payment_options as tenant_payment_options, t.display_fields as tenant_display_fields,
        t.default_currency as tenant_default_currency,
        ${TENANT_EINVOICING_STATUS_SQL},
        t.daraja_consumer_key, t.daraja_consumer_secret, t.daraja_passkey,
        t.daraja_shortcode, t.daraja_shortcode_type, t.daraja_environment,
        t.daraja_c2b_enabled, t.daraja_c2b_shortcode, t.daraja_c2b_consumer_key,
        t.daraja_c2b_consumer_secret, t.daraja_c2b_response_type,
        t.daraja_c2b_webhook_token, t.daraja_c2b_registered_at,
        t.card_gateway_provider, t.card_public_key, t.card_secret_key, t.card_enabled,
        t.receipt_fields, t.invoice_template as tenant_invoice_template,
        t.auto_send_payment_receipt, t.auto_send_final_receipt, t.auto_receipt_channel,
        t.whatsapp_enabled, t.whatsapp_payment_receipts,
        COALESCE(c.name, i.recipient_name, 'Client') as client_name,
        COALESCE(c.email, i.recipient_email) as client_email,
        COALESCE(c.phone, i.recipient_phone) as client_phone,
        COALESCE(c.address, i.recipient_address) as client_address,
        COALESCE(c.city, i.recipient_city) as client_city,
        COALESCE(c.kra_pin, i.recipient_kra_pin, i.client_kra_pin) as client_kra_pin,
        p.name as project_name, p.code as project_code
       FROM invoices i
       JOIN tenants t ON i.tenant_id = t.id
       LEFT JOIN clients c ON i.client_id = c.id
       LEFT JOIN projects p ON i.project_id = p.id
       WHERE i.public_token = $1 OR i.id = $1
       LIMIT 1`,
      [token]
    );
    return withMediaUrls(decryptTenantCredentialColumns(res.rows[0] || null) || null, ['tenant_logo_url']);
  }

  static async findItemsByInvoiceId(invoiceId: string, client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY sort_order ASC, id ASC`,
      [invoiceId]
    );
    return res.rows;
  }

  static async findLinkedToQuotation(
    quotationId: string,
    convertedInvoiceId?: string | null,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM invoices WHERE quotation_id = $1 OR id = $2 LIMIT 1`,
      [quotationId, convertedInvoiceId || '']
    );
    return res.rows[0] || null;
  }

  static async createFromQuotation(
    quotation: any,
    invoiceNumber: string,
    options: {
      includeVat: boolean;
      taxType?: TaxType;
      pricingMode?: TaxPricingMode;
      requiresDocPayment: boolean;
      docPaymentAmount: number | null;
    },
    items: any[],
    client?: PoolClient
  ): Promise<string> {
    const runner = client ? client.query.bind(client) : query;
    const effectiveTaxType = options.taxType || quotation.tax_type || (options.includeVat ? TaxType.VAT_16 : TaxType.EXEMPT);
    const effectivePricingMode = options.pricingMode || quotation.pricing_mode || TaxPricingMode.EXCLUSIVE;
    const invRes = await runner(
      `INSERT INTO invoices (
        id, tenant_id, client_id, project_id, quotation_id,
        invoice_number, title, status, issue_date, due_date,
        subtotal, tax_amount, discount_amount, total_amount,
        amount_paid, balance_due, notes, terms, include_vat, tax_type, pricing_mode,
        recipient_name, recipient_email, recipient_phone,
        recipient_address, recipient_city, recipient_kra_pin,
        requires_doc_payment, doc_payment_status, doc_payment_amount, currency, public_token, updated_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4,
        $5, $6, 'SENT', NOW(), NOW() + INTERVAL '30 days',
        $7, $8, $9, $10,
        0, $10, $11, $12, $13, $14::tax_type, $15,
        $16, $17, $18, $19, $20, $21,
        $22, $23, $24, $25, gen_random_uuid()::text, NOW()
      ) RETURNING id`,
      [
        quotation.tenant_id,
        quotation.client_id || null,
        quotation.project_id || null,
        quotation.id,
        invoiceNumber,
        quotation.title || 'Professional Services',
        quotation.subtotal,
        quotation.tax_amount,
        quotation.discount_amount || 0,
        quotation.total_amount,
        quotation.notes,
        quotation.terms,
        options.includeVat,
        effectiveTaxType,
        effectivePricingMode,
        quotation.recipient_name || null,
        quotation.recipient_email || null,
        quotation.recipient_phone || null,
        quotation.recipient_address || null,
        quotation.recipient_city || null,
        quotation.recipient_kra_pin || null,
        options.requiresDocPayment,
        options.requiresDocPayment ? 'PENDING' : 'NOT_REQUIRED',
        options.docPaymentAmount,
        (quotation.currency || 'KES').trim().toUpperCase(),
      ]
    );
    const newInvoiceId = invRes.rows[0].id;

    for (const item of items) {
      const itemTaxType = item.tax_type || effectiveTaxType;
      const itemTaxRate = item.tax_rate != null ? parseFloat(String(item.tax_rate)) : (itemTaxType === TaxType.VAT_16 ? 16 : 0);
      await runner(
        `INSERT INTO invoice_items (
          id, invoice_id, description, quantity, unit_price,
          discount_percent, tax_type, tax_rate, line_total, line_tax, sort_order
        ) VALUES (
          gen_random_uuid()::text, $1, $2, $3, $4,
          $5, $6, $7, $8, $9, $10
        )`,
        [
          newInvoiceId,
          item.description,
          item.quantity,
          item.unit_price,
          item.discount_percent || 0,
          itemTaxType,
          itemTaxRate,
          item.line_total,
          item.line_tax || 0,
          item.sort_order || 0,
        ]
      );
    }

    return newInvoiceId;
  }

  static async syncFromQuotation(
    invoiceId: string,
    data: {
      clientId: string | null;
      projectId: string | null;
      title: string;
      subtotal: number;
      taxAmount: number;
      totalAmount: number;
      balanceDue: number;
      status: string;
      includeVat: boolean;
      taxType?: TaxType;
      pricingMode?: TaxPricingMode;
      terms: string | null;
      notes: string | null;
      recipientName: string | null;
      recipientEmail: string | null;
      recipientPhone: string | null;
      recipientAddress: string | null;
      recipientCity: string | null;
      recipientKraPin: string | null;
      currency?: string;
    },
    items: Array<{
      description: string;
      quantity: number;
      unitPrice: number;
      taxType: string;
      taxRate: number;
      lineTotal: number;
      lineTax: number;
      sortOrder: number;
    }>,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    const effectiveTaxType = data.taxType || (data.includeVat ? TaxType.VAT_16 : TaxType.EXEMPT);
    const effectivePricingMode = data.pricingMode || TaxPricingMode.EXCLUSIVE;
    await runner(
      `UPDATE invoices
       SET client_id = $1, project_id = $2, title = $3,
           subtotal = $4, tax_amount = $5, total_amount = $6,
           balance_due = $7, status = $8, include_vat = $9,
           tax_type = $10::tax_type, pricing_mode = $11,
           terms = $12, notes = $13,
           recipient_name = $14, recipient_email = $15, recipient_phone = $16,
           recipient_address = $17, recipient_city = $18, recipient_kra_pin = $19,
           currency = COALESCE($20, currency),
           updated_at = NOW()
       WHERE id = $21`,
      [
        data.clientId,
        data.projectId,
        data.title,
        data.subtotal,
        data.taxAmount,
        data.totalAmount,
        data.balanceDue,
        data.status,
        data.includeVat,
        effectiveTaxType,
        effectivePricingMode,
        data.terms,
        data.notes,
        data.recipientName,
        data.recipientEmail,
        data.recipientPhone,
        data.recipientAddress,
        data.recipientCity,
        data.recipientKraPin,
        data.currency ? data.currency.trim().toUpperCase() : null,
        invoiceId,
      ]
    );

    await runner(`DELETE FROM invoice_items WHERE invoice_id = $1`, [invoiceId]);
    for (const it of items) {
      await runner(
        `INSERT INTO invoice_items (
          id, invoice_id, description, quantity, unit_price,
          discount_percent, tax_type, tax_rate, line_total, line_tax, sort_order
        ) VALUES (
          gen_random_uuid()::text, $1, $2, $3, $4, 0, $5, $6, $7, $8, $9
        )`,
        [
          invoiceId,
          it.description,
          it.quantity,
          it.unitPrice,
          it.taxType,
          it.taxRate,
          it.lineTotal,
          it.lineTax,
          it.sortOrder,
        ]
      );
    }
  }

  static async findPaginated(
    params: {
      tenantId: string | null;
      scopedUserId: string | null;
      search?: string;
      startDate?: string;
      endDate?: string;
      status?: string;
      limit: number;
      offset: number;
    },
    client?: PoolClient
  ): Promise<{ rows: any[]; total: number }> {
    const runner = client ? client.query.bind(client) : query;
    const conditions: string[] = [];
    const values: any[] = [];
    let paramIdx = 1;

    if (params.tenantId) {
      conditions.push(`i.tenant_id = $${paramIdx++}`);
      values.push(params.tenantId);
    }
    if (params.scopedUserId) {
      conditions.push(`(
        i.project_id IS NOT NULL AND (
          EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = i.project_id AND pm.user_id = $${paramIdx})
          OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = i.project_id AND t.assigned_to_id = $${paramIdx})
        )
      )`);
      values.push(params.scopedUserId);
      paramIdx++;
    }
    if (params.search) {
      conditions.push(`(
        i.invoice_number ILIKE $${paramIdx} OR 
        COALESCE(c.name, i.recipient_name) ILIKE $${paramIdx} OR 
        i.title ILIKE $${paramIdx} OR
        p.name ILIKE $${paramIdx} OR
        i.notes ILIKE $${paramIdx}
      )`);
      values.push(`%${params.search}%`);
      paramIdx++;
    }
    if (params.startDate) {
      conditions.push(`i.created_at >= $${paramIdx++}::timestamptz`);
      values.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      conditions.push(`i.created_at <= $${paramIdx++}::timestamptz`);
      values.push(`${params.endDate}T23:59:59Z`);
    }
    if (params.status) {
      conditions.push(`i.status = $${paramIdx++}`);
      values.push(params.status);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await runner(
      `SELECT COUNT(*)::int as total
       FROM invoices i
       LEFT JOIN clients c ON i.client_id = c.id
       LEFT JOIN projects p ON i.project_id = p.id
       ${whereClause}`,
      values
    );
    const total = countRes.rows[0]?.total || 0;

    const dataRes = await runner(
      `SELECT 
        i.*,
        COALESCE(c.name, i.recipient_name, 'Walk-in Client') as client_name,
        p.name as project_name,
        p.code as project_code
       FROM invoices i
       LEFT JOIN clients c ON i.client_id = c.id
       LEFT JOIN projects p ON i.project_id = p.id
       ${whereClause}
       ORDER BY i.created_at DESC
       LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      [...values, params.limit, params.offset]
    );

    return { rows: dataRes.rows, total };
  }

  static async findDetailById(
    invoiceId: string,
    tenantId: string | null,
    includePdfBranding: boolean = false,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const extraTenantCols = includePdfBranding
      ? `, t.secondary_color as tenant_secondary_color, t.accent_color as tenant_accent_color,
           t.bank_details as tenant_bank_details, t.payment_options as tenant_payment_options, t.invoice_template as tenant_invoice_template,
           t.display_fields as tenant_display_fields, t.receipt_fields as tenant_receipt_fields,
           t.daraja_shortcode as tenant_daraja_shortcode, t.daraja_shortcode_type as tenant_daraja_shortcode_type,
           t.default_currency as tenant_default_currency,
        ${TENANT_EINVOICING_STATUS_SQL},
           t.auto_send_payment_receipt as tenant_auto_send_payment_receipt,
           t.auto_send_final_receipt as tenant_auto_send_final_receipt,
           t.auto_receipt_channel as tenant_auto_receipt_channel,
           t.whatsapp_enabled as tenant_whatsapp_enabled`
      : '';
    let sql = `
      SELECT i.*, 
             COALESCE(c.name, i.recipient_name, 'Valued Client') as client_name,
             COALESCE(c.email, i.recipient_email) as client_email,
             COALESCE(c.phone, i.recipient_phone) as client_phone,
             COALESCE(c.address, i.recipient_address) as client_address,
             COALESCE(c.city, i.recipient_city) as client_city,
             COALESCE(c.kra_pin, i.recipient_kra_pin, i.client_kra_pin) as client_kra_pin,
             p.name as project_name, p.code as project_code,
             t.name as tenant_name, t.email as tenant_email, t.phone as tenant_phone,
             t.address as tenant_address, t.city as tenant_city, t.country as tenant_country, t.kra_pin as tenant_kra_pin,
             t.logo_url as tenant_logo_url, t.primary_color as tenant_primary_color
             ${extraTenantCols}
      FROM invoices i
      LEFT JOIN clients c ON i.client_id = c.id
      LEFT JOIN projects p ON i.project_id = p.id
      LEFT JOIN tenants t ON i.tenant_id = t.id
      WHERE i.id = $1
    `;
    const params: any[] = [invoiceId];
    if (tenantId) {
      sql += ` AND i.tenant_id = $2`;
      params.push(tenantId);
    }
    sql += ` LIMIT 1`;
    const res = await runner(sql, params);
    return withMediaUrls(res.rows[0] || null, ['tenant_logo_url']);
  }

  static async findRawByIdAndTenant(
    invoiceId: string,
    tenantId: string | null,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    let sql = `SELECT * FROM invoices WHERE id = $1`;
    const params: any[] = [invoiceId];
    if (tenantId) {
      sql += ` AND tenant_id = $2`;
      params.push(tenantId);
    }
    sql += ` LIMIT 1`;
    const res = await runner(sql, params);
    return res.rows[0] || null;
  }

  static async customizeInvoice(
    invoiceId: string,
    tenantId: string | null,
    data: {
      template?: string;
      customColor?: string;
      title?: string;
      dueDate?: Date;
      notes?: string;
      terms?: string;
    },
    client?: PoolClient
  ): Promise<void> {
    const updates: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (data.template) {
      updates.push(`template = $${idx++}`);
      values.push(data.template);
    }
    if (data.customColor) {
      updates.push(`custom_color = $${idx++}`);
      values.push(data.customColor);
    }
    if (data.title) {
      updates.push(`title = $${idx++}`);
      values.push(data.title);
    }
    if (data.dueDate) {
      updates.push(`due_date = $${idx++}`);
      values.push(data.dueDate);
    }
    if (data.notes !== undefined) {
      updates.push(`notes = $${idx++}`);
      values.push(data.notes);
    }
    if (data.terms !== undefined) {
      updates.push(`terms = $${idx++}`);
      values.push(data.terms);
    }

    if (updates.length === 0) return;

    updates.push(`updated_at = NOW()`);
    let sql = `UPDATE invoices SET ${updates.join(', ')} WHERE id = $${idx++}`;
    values.push(invoiceId);
    if (tenantId) {
      sql += ` AND tenant_id = $${idx++}`;
      values.push(tenantId);
    }
    const runner = client ? client.query.bind(client) : query;
    await runner(sql, values);
  }

  static async updateItemTax(
    itemId: string,
    taxType: TaxType,
    taxRate: number,
    lineTax: number,
    lineTotal: number,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE invoice_items SET tax_type = $1, tax_rate = $2, line_tax = $3, line_total = $4 WHERE id = $5`,
      [taxType, taxRate, lineTax, lineTotal, itemId]
    );
  }

  static async updateTotalsAndVat(
    invoiceId: string,
    tenantId: string | null,
    data: {
      subtotal: number;
      taxAmount: number;
      totalAmount: number;
      balanceDue: number;
      includeVat: boolean;
      taxType?: TaxType;
      pricingMode?: TaxPricingMode;
    },
    client?: PoolClient
  ): Promise<void> {
    const effectiveTaxType = data.taxType || (data.includeVat ? TaxType.VAT_16 : TaxType.EXEMPT);
    const effectivePricingMode = data.pricingMode || TaxPricingMode.EXCLUSIVE;
    let sql = `
      UPDATE invoices 
      SET subtotal = $1, tax_amount = $2, total_amount = $3, balance_due = $4,
          include_vat = $5, tax_type = $6::tax_type, pricing_mode = $7, updated_at = NOW() 
      WHERE id = $8
    `;
    const params: any[] = [
      data.subtotal,
      data.taxAmount,
      data.totalAmount,
      data.balanceDue,
      data.includeVat,
      effectiveTaxType,
      effectivePricingMode,
      invoiceId,
    ];
    if (tenantId) {
      sql += ` AND tenant_id = $9`;
      params.push(tenantId);
    }
    const runner = client ? client.query.bind(client) : query;
    await runner(sql, params);
  }

  static async updateStatusAndBalances(
    invoiceId: string,
    tenantId: string | null,
    data: { status: string; amountPaid?: number; balanceDue?: number },
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    if (data.amountPaid !== undefined && data.balanceDue !== undefined) {
      let sql = `UPDATE invoices SET status = $1, amount_paid = $2, balance_due = $3, updated_at = NOW() WHERE id = $4`;
      const params: any[] = [data.status, data.amountPaid, data.balanceDue, invoiceId];
      if (tenantId) {
        sql += ` AND tenant_id = $5`;
        params.push(tenantId);
      }
      await runner(sql, params);
      return;
    }

    let sql = `UPDATE invoices SET status = $1, updated_at = NOW() WHERE id = $2`;
    const params: any[] = [data.status, invoiceId];
    if (tenantId) {
      sql += ` AND tenant_id = $3`;
      params.push(tenantId);
    }
    await runner(sql, params);
  }

  static async ensureFullReceiptNumber(
    invoiceId: string,
    fallbackFullReceiptNumber: string,
    client?: PoolClient
  ): Promise<string> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `UPDATE invoices
       SET full_receipt_number = COALESCE(full_receipt_number, $1),
           updated_at = NOW()
       WHERE id = $2
       RETURNING full_receipt_number`,
      [fallbackFullReceiptNumber, invoiceId]
    );
    return res.rows[0]?.full_receipt_number || fallbackFullReceiptNumber;
  }

  static async updateStandaloneWithItems(
    invoiceId: string,
    data: {
      clientId: string | null;
      projectId: string | null;
      title: string;
      dueDate: Date;
      subtotal: number;
      taxAmount: number;
      totalAmount: number;
      balanceDue: number;
      status: string;
      includeVat: boolean;
      taxType?: TaxType;
      pricingMode?: TaxPricingMode;
      currency?: string;
      terms: string | null;
      notes: string | null;
      recipientName: string | null;
      recipientEmail: string | null;
      recipientPhone: string | null;
      recipientAddress: string | null;
      recipientCity: string | null;
      recipientKraPin: string | null;
    },
    items: Array<{
      description: string;
      quantity: number;
      unitPrice: number;
      taxType: string;
      taxRate: number;
      lineTotal: number;
      lineTax: number;
      sortOrder: number;
    }>,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    const effectiveTaxType = data.taxType || (data.includeVat ? TaxType.VAT_16 : TaxType.EXEMPT);
    const effectivePricingMode = data.pricingMode || TaxPricingMode.EXCLUSIVE;
    await runner(
      `UPDATE invoices
       SET client_id = $1, project_id = $2, title = $3, due_date = $4,
           subtotal = $5, tax_amount = $6, total_amount = $7, balance_due = $8,
           status = $9, include_vat = $10, tax_type = $11::tax_type, pricing_mode = $12,
           terms = $13, notes = $14,
           recipient_name = $15, recipient_email = $16, recipient_phone = $17,
           recipient_address = $18, recipient_city = $19, recipient_kra_pin = $20,
           client_kra_pin = COALESCE($20, client_kra_pin),
           currency = COALESCE($21, currency),
           updated_at = NOW()
       WHERE id = $22`,
      [
        data.clientId,
        data.projectId,
        data.title,
        data.dueDate,
        data.subtotal,
        data.taxAmount,
        data.totalAmount,
        data.balanceDue,
        data.status,
        data.includeVat,
        effectiveTaxType,
        effectivePricingMode,
        data.terms,
        data.notes,
        data.recipientName,
        data.recipientEmail,
        data.recipientPhone,
        data.recipientAddress,
        data.recipientCity,
        data.recipientKraPin,
        data.currency ? data.currency.trim().toUpperCase() : null,
        invoiceId,
      ]
    );

    await runner(`DELETE FROM invoice_items WHERE invoice_id = $1`, [invoiceId]);
    for (const it of items) {
      await runner(
        `INSERT INTO invoice_items (
          id, invoice_id, description, quantity, unit_price,
          discount_percent, tax_type, tax_rate, line_total, line_tax, sort_order
        ) VALUES (
          gen_random_uuid()::text, $1, $2, $3, $4, 0, $5, $6, $7, $8, $9
        )`,
        [
          invoiceId,
          it.description,
          it.quantity,
          it.unitPrice,
          it.taxType,
          it.taxRate,
          it.lineTotal,
          it.lineTax,
          it.sortOrder,
        ]
      );
    }
  }

  static async deleteWithDependencies(
    invoiceId: string,
    quotationId?: string | null,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    if (quotationId) {
      await runner(
        `UPDATE quotations
         SET converted_invoice_id = NULL, status = 'APPROVED', updated_at = NOW()
         WHERE id = $1`,
        [quotationId]
      );
    }
    await runner(`DELETE FROM payments WHERE invoice_id = $1`, [invoiceId]);
    await runner(`DELETE FROM invoice_items WHERE invoice_id = $1`, [invoiceId]);
    await runner(`DELETE FROM invoices WHERE id = $1`, [invoiceId]);
  }
}
