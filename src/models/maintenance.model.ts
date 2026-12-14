// ══════════════════════════════════════════════════════════════════════
// Maintenance Schedule Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';
import { withMediaUrls } from '../utils/mediaUrl';
import { MaintenanceFrequency, MaintenanceStatus, TaxPricingMode, TaxType } from './types';

export interface MaintenanceContractDetail {
  id: string;
  tenantId: string;
  projectId?: string | null;
  clientId: string;
  title: string;
  description?: string | null;
  frequency: MaintenanceFrequency;
  intervalMonths: number;
  status: MaintenanceStatus;
  chargeAmount: number;
  taxType: TaxType;
  taxRate: number;
  pricingMode: TaxPricingMode;
  startDate: Date;
  nextDueDate: Date;
  endDate?: Date | null;
  lastCompletedDate?: Date | null;
  lastInvoiceId?: string | null;
  autoInvoice: boolean;
  autoSendEmail: boolean;
  autoSendWhatsapp: boolean;
  notifyDaysBefore: number;
  notes?: string | null;
  createdAt: Date;
  updatedAt: Date;
  clientName?: string | null;
  projectName?: string | null;
  projectCode?: string | null;
  lastInvoiceNumber?: string | null;
  invoiceCount?: number;
}

export interface UpdateMaintenanceScheduleInput {
  clientId: string;
  projectId?: string | null;
  title: string;
  frequency: MaintenanceFrequency;
  intervalMonths: number;
  status: MaintenanceStatus;
  chargeAmount: number;
  taxType: TaxType;
  taxRate: number;
  pricingMode?: TaxPricingMode;
  startDate: Date;
  nextDueDate: Date;
  endDate?: Date | null;
  autoInvoice: boolean;
  autoSendEmail: boolean;
  autoSendWhatsapp?: boolean;
  notifyDaysBefore: number;
  notes?: string | null;
}

export class MaintenanceModel {
  private static mapRow(row: any): MaintenanceContractDetail {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      projectId: row.project_id || null,
      clientId: row.client_id,
      title: row.title,
      description: row.description || null,
      frequency: row.frequency as MaintenanceFrequency,
      intervalMonths: row.interval_months != null ? parseInt(String(row.interval_months), 10) : 1,
      status: row.status as MaintenanceStatus,
      chargeAmount: parseFloat(String(row.charge_amount || 0)),
      taxType: (row.tax_type || TaxType.VAT_16) as TaxType,
      taxRate: row.tax_rate != null ? parseFloat(String(row.tax_rate)) : 16,
      pricingMode: (row.pricing_mode === TaxPricingMode.INCLUSIVE ? TaxPricingMode.INCLUSIVE : TaxPricingMode.EXCLUSIVE) as TaxPricingMode,
      startDate: new Date(row.startdate || row.start_date),
      nextDueDate: new Date(row.next_due_date),
      endDate: row.end_date ? new Date(row.end_date) : null,
      lastCompletedDate: row.last_completed_date ? new Date(row.last_completed_date) : null,
      lastInvoiceId: row.last_invoice_id || null,
      autoInvoice: row.auto_invoice !== false,
      autoSendEmail: row.auto_send_email !== false,
      autoSendWhatsapp: row.auto_send_whatsapp !== false,
      notifyDaysBefore: row.notify_days_before != null ? parseInt(String(row.notify_days_before), 10) : 3,
      notes: row.notes || null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
      clientName: row.client_name || null,
      projectName: row.project_name || null,
      projectCode: row.project_code || null,
      lastInvoiceNumber: row.last_invoice_number || null,
      invoiceCount: row.invoice_count != null ? parseInt(String(row.invoice_count), 10) : 0,
    };
  }

  static async findByIdAndTenant(
    id: string,
    tenantId: string | null,
    client?: PoolClient
  ): Promise<MaintenanceContractDetail | null> {
    const params: any[] = [id];
    const tenantFilter = tenantId ? (params.push(tenantId), ` AND m.tenant_id = $2`) : '';
    const sql = `
      SELECT
        m.*,
        c.name as client_name,
        p.name as project_name,
        p.code as project_code,
        inv.invoice_number as last_invoice_number,
        (SELECT COUNT(*)::int FROM invoices i WHERE i.recurring_schedule_id = m.id) as invoice_count
      FROM maintenance_schedules m
      LEFT JOIN clients c ON m.client_id = c.id
      LEFT JOIN projects p ON m.project_id = p.id
      LEFT JOIN invoices inv ON m.last_invoice_id = inv.id
      WHERE m.id = $1${tenantFilter}
      LIMIT 1
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async update(
    id: string,
    tenantId: string | null,
    data: UpdateMaintenanceScheduleInput,
    client?: PoolClient
  ): Promise<MaintenanceContractDetail | null> {
    const values: any[] = [
      data.clientId,
      data.projectId || null,
      data.title.trim(),
      data.frequency,
      data.intervalMonths,
      data.status,
      data.chargeAmount,
      data.taxType,
      data.taxRate,
      data.startDate,
      data.nextDueDate,
      data.endDate || null,
      data.autoInvoice,
      data.autoSendEmail,
      data.notifyDaysBefore,
      data.notes ?? null,
      id,
    ];
    const tenantFilter = tenantId ? (values.push(tenantId), ` AND tenant_id = $18`) : '';
    const pricingModeIdx = values.length + 1;
    values.push(data.pricingMode || TaxPricingMode.EXCLUSIVE);
    const autoWaIdx = values.length + 1;
    values.push(data.autoSendWhatsapp !== false);
    const sql = `
      UPDATE maintenance_schedules SET
        client_id = $1,
        project_id = $2,
        title = $3,
        frequency = $4::maintenance_frequency,
        interval_months = $5,
        status = $6::maintenance_status,
        charge_amount = $7,
        tax_type = $8::tax_type,
        tax_rate = $9,
        startdate = $10,
        next_due_date = $11,
        end_date = $12,
        auto_invoice = $13,
        auto_send_email = $14,
        notify_days_before = $15,
        notes = $16,
        pricing_mode = $${pricingModeIdx},
        auto_send_whatsapp = $${autoWaIdx},
        updated_at = NOW()
      WHERE id = $17${tenantFilter}
      RETURNING *
    `;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findDueAutoInvoiceSchedules(
    specificTenantId?: string,
    client?: PoolClient
  ): Promise<any[]> {
    let sql = `
      SELECT 
        m.*,
        t.name as tenant_name, t.email as tenant_email, t.phone as tenant_phone,
        t.address as tenant_address, t.city as tenant_city, t.kra_pin as tenant_kra_pin,
        t.logo_url as tenant_logo_url, t.primary_color as tenant_primary_color,
        t.invoice_prefix as tenant_invoice_prefix, t.invoice_template as tenant_invoice_template,
        t.default_currency as tenant_default_currency,
        t.display_fields as tenant_display_fields, t.bank_details as tenant_bank_details, t.payment_options as tenant_payment_options,
        t.daraja_shortcode as tenant_daraja_shortcode, t.daraja_shortcode_type as tenant_daraja_shortcode_type,
        c.name as client_name, c.email as client_email, c.phone as client_phone,
        c.address as client_address, c.city as client_city, c.kra_pin as client_kra_pin,
        p.name as project_name, p.code as project_code
      FROM maintenance_schedules m
      JOIN tenants t ON m.tenant_id = t.id
      JOIN clients c ON m.client_id = c.id
      LEFT JOIN projects p ON m.project_id = p.id
      WHERE m.status = 'ACTIVE' 
        AND m.auto_invoice = TRUE 
        AND m.next_due_date <= NOW()
        AND (m.end_date IS NULL OR m.next_due_date <= m.end_date)
    `;
    const params: any[] = [];
    if (specificTenantId) {
      sql += ` AND m.tenant_id = $1`;
      params.push(specificTenantId);
    }
    sql += ` ORDER BY m.next_due_date ASC`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return withMediaUrls(res.rows, ['tenant_logo_url']);
  }

  static async findScheduleWithBillingDetails(
    scheduleId: string,
    tenantId?: string,
    client?: PoolClient
  ): Promise<any | null> {
    let sql = `
      SELECT 
        m.*,
        t.name as tenant_name, t.email as tenant_email, t.phone as tenant_phone,
        t.address as tenant_address, t.city as tenant_city, t.kra_pin as tenant_kra_pin,
        t.logo_url as tenant_logo_url, t.primary_color as tenant_primary_color,
        t.invoice_prefix as tenant_invoice_prefix, t.invoice_template as tenant_invoice_template,
        t.default_currency as tenant_default_currency,
        t.display_fields as tenant_display_fields, t.bank_details as tenant_bank_details, t.payment_options as tenant_payment_options,
        t.daraja_shortcode as tenant_daraja_shortcode, t.daraja_shortcode_type as tenant_daraja_shortcode_type,
        c.name as client_name, c.email as client_email, c.phone as client_phone,
        c.address as client_address, c.city as client_city, c.kra_pin as client_kra_pin,
        p.name as project_name, p.code as project_code
      FROM maintenance_schedules m
      JOIN tenants t ON m.tenant_id = t.id
      JOIN clients c ON m.client_id = c.id
      LEFT JOIN projects p ON m.project_id = p.id
      WHERE m.id = $1
    `;
    const params: any[] = [scheduleId];
    if (tenantId) {
      sql += ` AND m.tenant_id = $2`;
      params.push(tenantId);
    }
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, params);
    return withMediaUrls(res.rows[0] || null, ['tenant_logo_url']);
  }

  static async recordGeneratedInvoice(
    scheduleId: string,
    invoiceId: string,
    nextDueDate?: Date,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    if (nextDueDate) {
      await runner(
        `UPDATE maintenance_schedules 
         SET last_completed_date = NOW(),
             last_invoice_id = $1,
             next_due_date = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [invoiceId, nextDueDate, scheduleId]
      );
    } else {
      await runner(
        `UPDATE maintenance_schedules 
         SET last_completed_date = NOW(),
             last_invoice_id = $1,
             updated_at = NOW()
         WHERE id = $2`,
        [invoiceId, scheduleId]
      );
    }
  }

  static async findPaginatedWithInvoices(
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
      conditions.push(`m.tenant_id = $${paramIdx++}`);
      values.push(params.tenantId);
    }
    if (params.scopedUserId) {
      conditions.push(`(
        m.project_id IS NOT NULL AND (
          EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = m.project_id AND pm.user_id = $${paramIdx})
          OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = m.project_id AND t.assigned_to_id = $${paramIdx})
        )
      )`);
      values.push(params.scopedUserId);
      paramIdx++;
    }
    if (params.search) {
      conditions.push(`(
        m.title ILIKE $${paramIdx} OR
        m.notes ILIKE $${paramIdx} OR
        c.name ILIKE $${paramIdx} OR
        p.name ILIKE $${paramIdx}
      )`);
      values.push(`%${params.search}%`);
      paramIdx++;
    }
    if (params.startDate) {
      conditions.push(`m.created_at >= $${paramIdx++}::timestamptz`);
      values.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      conditions.push(`m.created_at <= $${paramIdx++}::timestamptz`);
      values.push(`${params.endDate}T23:59:59Z`);
    }
    if (params.status) {
      conditions.push(`m.status = $${paramIdx++}`);
      values.push(params.status);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await runner(
      `SELECT COUNT(*)::int as total
       FROM maintenance_schedules m
       JOIN clients c ON m.client_id = c.id
       LEFT JOIN projects p ON m.project_id = p.id
       ${whereClause}`,
      values
    );
    const total = countRes.rows[0]?.total || 0;

    const dataRes = await runner(
      `SELECT 
        m.*,
        c.name as client_name,
        c.phone as client_phone,
        c.email as client_email,
        p.name as project_name,
        p.code as project_code,
        inv.invoice_number as last_invoice_number,
        inv.public_token as last_invoice_token,
        inv.status as last_invoice_status,
        (
          SELECT COUNT(*)::int 
          FROM invoices i 
          WHERE i.recurring_schedule_id = m.id
        ) as invoice_count,
        (
          SELECT COALESCE(json_agg(json_build_object(
            'id', i.id,
            'invoice_number', i.invoice_number,
            'title', i.title,
            'due_date', i.due_date,
            'issue_date', i.issue_date,
            'total_amount', i.total_amount,
            'amount_paid', i.amount_paid,
            'balance_due', i.balance_due,
            'status', i.status,
            'public_token', i.public_token,
            'notes', i.notes,
            'terms', i.terms,
            'template', i.template,
            'custom_color', i.custom_color
          ) ORDER BY i.due_date ASC, i.created_at ASC), '[]'::json)
          FROM invoices i
          WHERE i.recurring_schedule_id = m.id
        ) as schedule_invoices
       FROM maintenance_schedules m
       JOIN clients c ON m.client_id = c.id
       LEFT JOIN projects p ON m.project_id = p.id
       LEFT JOIN invoices inv ON m.last_invoice_id = inv.id
       ${whereClause}
       ORDER BY m.created_at DESC
       LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      [...values, params.limit, params.offset]
    );

    return { rows: dataRes.rows, total };
  }

  static async getStats(tenantId: string | null, client?: PoolClient): Promise<any> {
    const runner = client ? client.query.bind(client) : query;
    const normalizedMrrExpr = `
      COALESCE(SUM(
        CASE frequency
          WHEN 'WEEKLY' THEN charge_amount * (52.0 / 12.0)
          WHEN 'BIWEEKLY' THEN charge_amount * (26.0 / 12.0)
          WHEN 'MONTHLY' THEN charge_amount
          WHEN 'QUARTERLY' THEN charge_amount / 3.0
          WHEN 'BIANNUAL' THEN charge_amount / 6.0
          WHEN 'ANNUAL' THEN charge_amount / 12.0
          WHEN 'CUSTOM' THEN charge_amount / GREATEST(COALESCE(interval_months, 1), 1)
          ELSE charge_amount
        END
      ) FILTER (WHERE status = 'ACTIVE'), 0)::numeric
    `;
    const res = tenantId
      ? await runner(
          `SELECT 
            COUNT(*) FILTER (WHERE status = 'ACTIVE')::int as active_count,
            ${normalizedMrrExpr} as total_mrr,
            COUNT(*)::int as total_schedules
           FROM maintenance_schedules
           WHERE tenant_id = $1`,
          [tenantId]
        )
      : await runner(
          `SELECT 
            COUNT(*) FILTER (WHERE status = 'ACTIVE')::int as active_count,
            ${normalizedMrrExpr} as total_mrr,
            COUNT(*)::int as total_schedules
           FROM maintenance_schedules`
        );
    return res.rows[0] || { active_count: 0, total_mrr: 0, total_schedules: 0 };
  }

  static async createSchedule(
    data: {
      tenantId: string;
      clientId: string;
      projectId: string | null;
      title: string;
      frequency: MaintenanceFrequency;
      intervalMonths: number;
      chargeAmount: number;
      taxType: TaxType;
      taxRate: number;
      pricingMode?: TaxPricingMode;
      startDate: Date;
      nextDueDate: Date;
      endDate: Date | null;
      autoSendEmail: boolean;
      autoSendWhatsapp?: boolean;
      notes: string | null;
    },
    client?: PoolClient
  ): Promise<string> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `INSERT INTO maintenance_schedules (
        id, tenant_id, client_id, project_id, title, frequency, interval_months,
        status, charge_amount, tax_type, tax_rate, pricing_mode, startdate, next_due_date, end_date,
        auto_send_email, auto_send_whatsapp, auto_invoice, notes, updated_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4, $5::maintenance_frequency, $6,
        'ACTIVE', $7, $8::tax_type, $9, $10, $11, $12, $13,
        $14, $15, TRUE, $16, NOW()
      )
      RETURNING id`,
      [
        data.tenantId,
        data.clientId,
        data.projectId,
        data.title,
        data.frequency,
        data.intervalMonths,
        data.chargeAmount,
        data.taxType,
        data.taxRate,
        data.pricingMode || TaxPricingMode.EXCLUSIVE,
        data.startDate,
        data.nextDueDate,
        data.endDate,
        data.autoSendEmail,
        data.autoSendWhatsapp !== false,
        data.notes,
      ]
    );
    return res.rows[0].id;
  }

  static async findInvoicesByScheduleId(
    scheduleId: string,
    tenantId: string | null,
    client?: PoolClient
  ): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    let sql = `
      SELECT 
        i.id, i.invoice_number, i.title, i.status, i.due_date, i.issue_date,
        i.total_amount, i.amount_paid, i.balance_due, i.public_token,
        i.notes, i.terms, i.template, i.custom_color,
        c.name as client_name, c.email as client_email
      FROM invoices i
      JOIN clients c ON i.client_id = c.id
      WHERE i.recurring_schedule_id = $1
    `;
    const params: any[] = [scheduleId];
    if (tenantId) {
      sql += ` AND i.tenant_id = $2`;
      params.push(tenantId);
    }
    sql += ` ORDER BY i.due_date ASC, i.created_at ASC`;
    const res = await runner(sql, params);
    return res.rows;
  }

  static async updateStatus(
    id: string,
    tenantId: string,
    status: MaintenanceStatus,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE maintenance_schedules 
       SET status = $1::maintenance_status,
           updated_at = NOW()
       WHERE id = $2 AND tenant_id = $3`,
      [status, id, tenantId]
    );
  }

  static async deleteByIdAndTenant(
    id: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `DELETE FROM maintenance_schedules WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId]
    );
  }
}
