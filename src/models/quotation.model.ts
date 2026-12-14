// ══════════════════════════════════════════════════════════════════════
// Quotation Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';
import { withMediaUrls } from '../utils/mediaUrl';
import { Quotation, QuotationItem, QuotationStatus, TaxPricingMode, TaxType } from './types';

export interface CreateQuotationItemInput {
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

export interface CreateQuotationInput {
  id?: string;
  tenantId: string;
  clientId?: string | null;
  projectId?: string | null;
  quotationNumber: string;
  title?: string | null;
  status?: QuotationStatus;
  issueDate?: Date;
  validUntil: Date;
  subtotal?: number;
  taxAmount?: number;
  discountAmount?: number;
  totalAmount?: number;
  currency?: string;
  notes?: string | null;
  terms?: string | null;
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
  items?: CreateQuotationItemInput[];
}

export class QuotationModel {
  private static mapRow(row: any): Quotation {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      clientId: row.client_id,
      projectId: row.project_id,
      quotationNumber: row.quotation_number,
      title: row.title,
      status: row.status,
      issueDate: new Date(row.issue_date),
      validUntil: new Date(row.valid_until),
      subtotal: parseFloat(row.subtotal),
      taxAmount: parseFloat(row.tax_amount),
      discountAmount: parseFloat(row.discount_amount),
      totalAmount: parseFloat(row.total_amount),
      currency: row.currency ? String(row.currency).trim().toUpperCase() : 'KES',
      notes: row.notes,
      terms: row.terms,
      convertedInvoiceId: row.converted_invoice_id,
      recipientName: row.recipient_name || null,
      recipientEmail: row.recipient_email || null,
      recipientPhone: row.recipient_phone || null,
      recipientAddress: row.recipient_address || null,
      recipientCity: row.recipient_city || null,
      recipientKraPin: row.recipient_kra_pin || null,
      includeVat: row.include_vat !== false,
      taxType: (row.tax_type || (row.include_vat === false ? TaxType.EXEMPT : TaxType.VAT_16)) as TaxType,
      pricingMode: (row.pricing_mode === TaxPricingMode.INCLUSIVE ? TaxPricingMode.INCLUSIVE : TaxPricingMode.EXCLUSIVE) as TaxPricingMode,
      requiresDocPayment: Boolean(row.requires_doc_payment),
      docPaymentStatus: row.doc_payment_status || 'NOT_REQUIRED',
      docPaymentAmount: row.doc_payment_amount != null ? parseFloat(row.doc_payment_amount) : null,
      docPaymentRef: row.doc_payment_ref || null,
      docPaidAt: row.doc_paid_at ? new Date(row.doc_paid_at) : null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  private static mapItemRow(row: any): QuotationItem {
    return {
      id: row.id,
      quotationId: row.quotation_id,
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

  static async findById(id: string, client?: PoolClient): Promise<Quotation | null> {
    const sql = `SELECT * FROM quotations WHERE id = $1 LIMIT 1`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByTenant(tenantId: string, client?: PoolClient): Promise<Quotation[]> {
    const sql = `SELECT * FROM quotations WHERE tenant_id = $1 ORDER BY created_at DESC`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [tenantId]);
    return res.rows.map(this.mapRow);
  }

  static async create(data: CreateQuotationInput, client?: PoolClient): Promise<Quotation> {
    const sql = `
      INSERT INTO quotations (
        id, tenant_id, client_id, project_id, quotation_number,
        title, status, issue_date, valid_until, subtotal,
        tax_amount, discount_amount, total_amount, notes, terms,
        include_vat, tax_type, pricing_mode, recipient_name, recipient_email, recipient_phone,
        recipient_address, recipient_city, recipient_kra_pin,
        requires_doc_payment, doc_payment_status, doc_payment_amount, currency, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
        $16, $17::tax_type, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, NOW()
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
      data.quotationNumber,
      data.title || null,
      data.status || QuotationStatus.DRAFT,
      data.issueDate || new Date(),
      data.validUntil,
      data.subtotal || 0,
      data.taxAmount || 0,
      data.discountAmount || 0,
      data.totalAmount || 0,
      data.notes || null,
      data.terms || null,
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
    const quotation = this.mapRow(res.rows[0]);

    if (data.items && data.items.length > 0) {
      for (const item of data.items) {
        await this.addItem(quotation.id, item, client);
      }
    }

    return quotation;
  }

  static async addItem(
    quotationId: string,
    item: CreateQuotationItemInput,
    client?: PoolClient
  ): Promise<QuotationItem> {
    const sql = `
      INSERT INTO quotation_items (
        id, quotation_id, description, quantity, unit_price,
        discount_percent, tax_type, tax_rate, line_total, line_tax, sort_order
      ) VALUES (
        gen_random_uuid()::text,
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
      )
      RETURNING *
    `;
    const values = [
      quotationId,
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
      conditions.push(`q.tenant_id = $${paramIdx++}`);
      values.push(params.tenantId);
    }
    if (params.scopedUserId) {
      conditions.push(`(
        q.project_id IS NOT NULL AND (
          EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = q.project_id AND pm.user_id = $${paramIdx})
          OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = q.project_id AND t.assigned_to_id = $${paramIdx})
        )
      )`);
      values.push(params.scopedUserId);
      paramIdx++;
    }
    if (params.search) {
      conditions.push(`(
        q.quotation_number ILIKE $${paramIdx} OR 
        COALESCE(c.name, q.recipient_name) ILIKE $${paramIdx} OR 
        q.title ILIKE $${paramIdx} OR
        p.name ILIKE $${paramIdx} OR
        q.notes ILIKE $${paramIdx}
      )`);
      values.push(`%${params.search}%`);
      paramIdx++;
    }
    if (params.startDate) {
      conditions.push(`q.created_at >= $${paramIdx++}::timestamptz`);
      values.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      conditions.push(`q.created_at <= $${paramIdx++}::timestamptz`);
      values.push(`${params.endDate}T23:59:59Z`);
    }
    if (params.status) {
      conditions.push(`q.status = $${paramIdx++}`);
      values.push(params.status);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await runner(
      `SELECT COUNT(*)::int as total
       FROM quotations q
       LEFT JOIN clients c ON q.client_id = c.id
       LEFT JOIN projects p ON q.project_id = p.id
       ${whereClause}`,
      values
    );
    const total = countRes.rows[0]?.total || 0;

    const dataRes = await runner(
      `SELECT 
        q.*,
        COALESCE(c.name, q.recipient_name, 'Walk-in Client') as client_name,
        p.name as project_name,
        p.code as project_code
       FROM quotations q
       LEFT JOIN clients c ON q.client_id = c.id
       LEFT JOIN projects p ON q.project_id = p.id
       ${whereClause}
       ORDER BY q.created_at DESC
       LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      [...values, params.limit, params.offset]
    );

    return { rows: dataRes.rows, total };
  }

  static async findDetailById(
    quoteId: string,
    tenantId: string | null,
    includePdfBranding: boolean = false,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const extraTenantCols = includePdfBranding
      ? `, t.secondary_color as tenant_secondary_color,
           t.accent_color as tenant_accent_color,
           t.bank_details as tenant_bank_details, t.payment_options as tenant_payment_options,
           t.invoice_template as tenant_invoice_template,
           t.display_fields as tenant_display_fields,
           t.daraja_shortcode as tenant_daraja_shortcode,
           t.daraja_shortcode_type as tenant_daraja_shortcode_type`
      : '';
    let sql = `
      SELECT 
        q.*,
        COALESCE(c.name, q.recipient_name, 'Valued Client') as client_name,
        COALESCE(c.email, q.recipient_email) as client_email,
        COALESCE(c.phone, q.recipient_phone) as client_phone,
        COALESCE(c.address, q.recipient_address) as client_address,
        COALESCE(c.city, q.recipient_city) as client_city,
        COALESCE(c.kra_pin, q.recipient_kra_pin) as client_kra_pin,
        p.name as project_name,
        p.code as project_code,
        t.name as tenant_name,
        t.email as tenant_email,
        t.phone as tenant_phone,
        t.address as tenant_address,
        t.city as tenant_city,
        t.country as tenant_country,
        t.kra_pin as tenant_kra_pin,
        t.logo_url as tenant_logo_url,
        t.primary_color as tenant_primary_color,
        t.default_currency as tenant_default_currency
        ${extraTenantCols}
      FROM quotations q
      LEFT JOIN clients c ON q.client_id = c.id
      LEFT JOIN projects p ON q.project_id = p.id
      LEFT JOIN tenants t ON q.tenant_id = t.id
      WHERE q.id = $1
    `;
    const params: any[] = [quoteId];
    if (tenantId) {
      sql += ` AND q.tenant_id = $2`;
      params.push(tenantId);
    }
    sql += ` LIMIT 1`;
    const res = await runner(sql, params);
    return withMediaUrls(res.rows[0] || null, ['tenant_logo_url']);
  }

  static async findRawByIdAndTenant(
    quoteId: string,
    tenantId: string | null,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    let sql = `SELECT * FROM quotations WHERE id = $1`;
    const params: any[] = [quoteId];
    if (tenantId) {
      sql += ` AND tenant_id = $2`;
      params.push(tenantId);
    }
    sql += ` LIMIT 1`;
    const res = await runner(sql, params);
    return res.rows[0] || null;
  }

  static async findItemsByQuotationId(quoteId: string, client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM quotation_items WHERE quotation_id = $1 ORDER BY sort_order ASC, id ASC`,
      [quoteId]
    );
    return res.rows;
  }

  static async markConverted(quoteId: string, invoiceId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE quotations 
       SET status = 'CONVERTED', converted_invoice_id = $1, updated_at = NOW() 
       WHERE id = $2`,
      [invoiceId, quoteId]
    );
  }

  static async updateWithItems(
    quoteId: string,
    data: {
      clientId: string | null;
      projectId: string | null;
      title: string;
      validUntil: Date;
      subtotal: number;
      taxAmount: number;
      totalAmount: number;
      terms: string | null;
      notes: string | null;
      includeVat: boolean;
      taxType?: TaxType;
      pricingMode?: TaxPricingMode;
      currency?: string;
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
      `UPDATE quotations
       SET client_id = $1, project_id = $2, title = $3, valid_until = $4,
           subtotal = $5, tax_amount = $6, total_amount = $7,
           terms = $8, notes = $9, include_vat = $10,
           tax_type = $11::tax_type, pricing_mode = $12,
           recipient_name = $13, recipient_email = $14, recipient_phone = $15,
           recipient_address = $16, recipient_city = $17, recipient_kra_pin = $18,
           currency = COALESCE($19, currency),
           updated_at = NOW()
       WHERE id = $20`,
      [
        data.clientId,
        data.projectId,
        data.title,
        data.validUntil,
        data.subtotal,
        data.taxAmount,
        data.totalAmount,
        data.terms,
        data.notes,
        data.includeVat,
        effectiveTaxType,
        effectivePricingMode,
        data.recipientName,
        data.recipientEmail,
        data.recipientPhone,
        data.recipientAddress,
        data.recipientCity,
        data.recipientKraPin,
        data.currency ? data.currency.trim().toUpperCase() : null,
        quoteId,
      ]
    );

    await runner(`DELETE FROM quotation_items WHERE quotation_id = $1`, [quoteId]);
    for (const it of items) {
      await runner(
        `INSERT INTO quotation_items (
          id, quotation_id, description, quantity, unit_price,
          discount_percent, tax_type, tax_rate, line_total, line_tax, sort_order
        ) VALUES (
          gen_random_uuid()::text, $1, $2, $3, $4, 0, $5, $6, $7, $8, $9
        )`,
        [
          quoteId,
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
      `UPDATE quotation_items SET tax_type = $1, tax_rate = $2, line_tax = $3, line_total = $4 WHERE id = $5`,
      [taxType, taxRate, lineTax, lineTotal, itemId]
    );
  }

  static async updateTotalsAndTax(
    quoteId: string,
    tenantId: string | null,
    data: {
      subtotal: number;
      taxAmount: number;
      totalAmount: number;
      includeVat: boolean;
      taxType: TaxType;
      pricingMode: TaxPricingMode;
    },
    client?: PoolClient
  ): Promise<void> {
    let sql = `
      UPDATE quotations
      SET subtotal = $1, tax_amount = $2, total_amount = $3,
          include_vat = $4, tax_type = $5::tax_type, pricing_mode = $6, updated_at = NOW()
      WHERE id = $7
    `;
    const params: any[] = [
      data.subtotal,
      data.taxAmount,
      data.totalAmount,
      data.includeVat,
      data.taxType,
      data.pricingMode,
      quoteId,
    ];
    if (tenantId) {
      sql += ` AND tenant_id = $8`;
      params.push(tenantId);
    }
    const runner = client ? client.query.bind(client) : query;
    await runner(sql, params);
  }

  static async deleteWithItems(quoteId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(`DELETE FROM quotation_items WHERE quotation_id = $1`, [quoteId]);
    await runner(`DELETE FROM quotations WHERE id = $1`, [quoteId]);
  }
}
