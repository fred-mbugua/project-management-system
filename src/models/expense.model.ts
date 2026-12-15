// ══════════════════════════════════════════════════════════════════════
// Expense Model - Raw PostgreSQL Queries
// expenses: dated money entries (what accounting sums).
// expense_plans: ongoing rate-based costs that accrue into expenses.
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query, withTransaction } from '../config/database';
import {
  BillingBasis,
  Expense,
  ExpenseCategory,
  ExpensePlan,
  ExpensePlanStatus,
  ExpenseType,
} from './types';

type Runner = (text: string, params?: any[]) => Promise<any>;
const runnerFor = (client?: PoolClient): Runner => (client ? client.query.bind(client) : query);

/** pg returns DATE columns as a JS Date at local midnight; turn it back into 'YYYY-MM-DD'. */
export function toIsoDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

const num = (v: any): number | null => (v === null || v === undefined ? null : parseFloat(v));

export interface ExpenseInput {
  projectId?: string | null;
  category: ExpenseCategory;
  expenseType: ExpenseType;
  billingBasis: BillingBasis;
  description: string;
  amount: number;
  vatAmount: number;
  unitRate?: number | null;
  quantity?: number | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  /** Date the cost was incurred ('YYYY-MM-DD'). */
  expenseDate: string;
  paymentStatus: 'PAID' | 'UNPAID';
  paidDate?: string | null;
  billable: boolean;
  includeInQuotation: boolean;
  markupPercent: number;
  taxDeductible?: boolean;
  vendor?: string | null;
  referenceNo?: string | null;
  notes?: string | null;
}

export interface CreateExpenseInput extends Partial<ExpenseInput> {
  id?: string;
  tenantId: string;
  description: string;
  amount: number;
  receiptUrl?: string | null;
  planId?: string | null;
  assetId?: string | null;
  createdById?: string | null;
  /** Legacy callers pass a Date; new callers pass expenseDate as 'YYYY-MM-DD'. */
  expenseDateValue?: Date;
}

export interface ExpensePlanInput {
  projectId?: string | null;
  category: ExpenseCategory;
  expenseType: ExpenseType;
  billingBasis: BillingBasis;
  description: string;
  unitRate: number;
  units: number;
  vatRate: number;
  startDate: string;
  endDate?: string | null;
  vendor?: string | null;
  billable: boolean;
  includeInQuotation: boolean;
  markupPercent: number;
  notes?: string | null;
  assetId?: string | null;
}

export class ExpenseModel {
  static mapRow(row: any): Expense {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      projectId: row.project_id,
      category: row.category,
      description: row.description,
      amount: parseFloat(row.amount),
      vatAmount: parseFloat(row.vat_amount),
      taxDeductible: row.tax_deductible,
      billable: row.billable,
      receiptUrl: row.receipt_url,
      expenseDate: new Date(row.expense_date),
      vendor: row.vendor,
      referenceNo: row.reference_no,
      notes: row.notes,
      expenseType: row.expense_type || ExpenseType.OTHER,
      billingBasis: row.billing_basis || BillingBasis.ONE_OFF,
      unitRate: num(row.unit_rate),
      quantity: num(row.quantity),
      periodStart: toIsoDate(row.period_start),
      periodEnd: toIsoDate(row.period_end),
      paymentStatus: row.payment_status || 'PAID',
      paidDate: toIsoDate(row.paid_date),
      includeInQuotation: Boolean(row.include_in_quotation),
      markupPercent: parseFloat(row.markup_percent || 0),
      planId: row.plan_id || null,
      assetId: row.asset_id || null,
      createdById: row.created_by_id || null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  static async findById(id: string, client?: PoolClient): Promise<Expense | null> {
    const res = await runnerFor(client)(`SELECT * FROM expenses WHERE id = $1 LIMIT 1`, [id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByIdForTenant(id: string, tenantId: string, client?: PoolClient): Promise<Expense | null> {
    const res = await runnerFor(client)(`SELECT * FROM expenses WHERE id = $1 AND tenant_id = $2 LIMIT 1`, [id, tenantId]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByTenant(tenantId: string, client?: PoolClient): Promise<Expense[]> {
    const res = await runnerFor(client)(`SELECT * FROM expenses WHERE tenant_id = $1 ORDER BY expense_date DESC`, [tenantId]);
    return res.rows.map((r: any) => this.mapRow(r));
  }

  static async create(data: CreateExpenseInput, client?: PoolClient): Promise<Expense> {
    const sql = `
      INSERT INTO expenses (
        id, tenant_id, project_id, category, description,
        amount, vat_amount, tax_deductible, billable,
        receipt_url, expense_date, vendor, reference_no, notes,
        expense_type, billing_basis, unit_rate, quantity, period_start, period_end,
        payment_status, paid_date, include_in_quotation, markup_percent, plan_id, created_by_id,
        asset_id, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8, $9, $10,
        COALESCE($11::timestamptz, $12::date::timestamptz, NOW()),
        $13, $14, $15, $16, $17, $18, $19, $20::date, $21::date,
        $22, $23::date, $24, $25, $26, $27,
        $28, NOW()
      )
      RETURNING *
    `;
    const values = [
      data.id || null,
      data.tenantId,
      data.projectId || null,
      data.category || ExpenseCategory.MISCELLANEOUS,
      data.description,
      data.amount,
      data.vatAmount || 0,
      data.taxDeductible ?? false,
      data.billable ?? false,
      data.receiptUrl || null,
      data.expenseDateValue || null,
      data.expenseDate || null,
      data.vendor || null,
      data.referenceNo || null,
      data.notes || null,
      data.expenseType || ExpenseType.OTHER,
      data.billingBasis || BillingBasis.ONE_OFF,
      data.unitRate ?? null,
      data.quantity ?? null,
      data.periodStart || null,
      data.periodEnd || null,
      data.paymentStatus || 'PAID',
      data.paidDate || null,
      data.includeInQuotation ?? false,
      data.markupPercent || 0,
      data.planId || null,
      data.createdById || null,
      data.assetId || null,
    ];
    const res = await runnerFor(client)(sql, values);
    return this.mapRow(res.rows[0]);
  }

  static async createMany(expenses: CreateExpenseInput[], client?: PoolClient): Promise<Expense[]> {
    const results: Expense[] = [];
    for (const exp of expenses) {
      results.push(await this.create(exp, client));
    }
    return results;
  }

  static async update(id: string, tenantId: string, data: ExpenseInput, client?: PoolClient): Promise<Expense | null> {
    const res = await runnerFor(client)(
      `UPDATE expenses SET
         project_id = $3, category = $4, expense_type = $5, billing_basis = $6, description = $7,
         amount = $8, vat_amount = $9, unit_rate = $10, quantity = $11,
         period_start = $12::date, period_end = $13::date, expense_date = $14::date::timestamptz,
         payment_status = $15, paid_date = $16::date, billable = $17, include_in_quotation = $18,
         markup_percent = $19, vendor = $20, reference_no = $21, notes = $22, updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2
       RETURNING *`,
      [
        id, tenantId, data.projectId || null, data.category, data.expenseType, data.billingBasis, data.description,
        data.amount, data.vatAmount, data.unitRate ?? null, data.quantity ?? null,
        data.periodStart || null, data.periodEnd || null, data.expenseDate,
        data.paymentStatus, data.paidDate || null, data.billable, data.includeInQuotation,
        data.markupPercent, data.vendor || null, data.referenceNo || null, data.notes || null,
      ]
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async markPaid(id: string, tenantId: string, paidDate: string, client?: PoolClient): Promise<boolean> {
    const res = await runnerFor(client)(
      `UPDATE expenses SET payment_status = 'PAID', paid_date = $3::date, updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2`,
      [id, tenantId, paidDate]
    );
    return (res.rowCount || 0) > 0;
  }

  static async delete(id: string, tenantId: string, client?: PoolClient): Promise<boolean> {
    const res = await runnerFor(client)(`DELETE FROM expenses WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
    return (res.rowCount || 0) > 0;
  }

  static async findPaginated(
    params: {
      tenantId: string | null;
      scopedUserId: string | null;
      search?: string;
      startDate?: string;
      endDate?: string;
      category?: string;
      expenseType?: string;
      paymentStatus?: string;
      projectId?: string;
      limit: number;
      offset: number;
    },
    client?: PoolClient
  ): Promise<{ rows: any[]; total: number }> {
    const runner = runnerFor(client);
    const conditions: string[] = [];
    const values: any[] = [];
    let paramIdx = 1;

    if (params.tenantId) {
      conditions.push(`e.tenant_id = $${paramIdx++}`);
      values.push(params.tenantId);
    }
    if (params.scopedUserId) {
      conditions.push(`(
        e.project_id IS NOT NULL AND (
          EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = e.project_id AND pm.user_id = $${paramIdx})
          OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = e.project_id AND t.assigned_to_id = $${paramIdx})
        )
      )`);
      values.push(params.scopedUserId);
      paramIdx++;
    }
    if (params.search) {
      conditions.push(`(
        e.description ILIKE $${paramIdx} OR
        e.vendor ILIKE $${paramIdx} OR
        e.reference_no ILIKE $${paramIdx} OR
        p.name ILIKE $${paramIdx} OR
        p.code ILIKE $${paramIdx}
      )`);
      values.push(`%${params.search}%`);
      paramIdx++;
    }
    if (params.startDate) {
      conditions.push(`e.expense_date >= $${paramIdx++}::date`);
      values.push(params.startDate);
    }
    if (params.endDate) {
      // Inclusive of the whole end day
      conditions.push(`e.expense_date < ($${paramIdx++}::date + 1)`);
      values.push(params.endDate);
    }
    if (params.category) {
      conditions.push(`e.category = $${paramIdx++}`);
      values.push(params.category);
    }
    if (params.expenseType) {
      conditions.push(`e.expense_type = $${paramIdx++}`);
      values.push(params.expenseType);
    }
    if (params.paymentStatus) {
      conditions.push(`e.payment_status = $${paramIdx++}`);
      values.push(params.paymentStatus);
    }
    if (params.projectId) {
      conditions.push(`e.project_id = $${paramIdx++}`);
      values.push(params.projectId);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRes = await runner(
      `SELECT COUNT(*)::int as total
       FROM expenses e
       LEFT JOIN projects p ON e.project_id = p.id
       ${whereClause}`,
      values
    );
    const total = countRes.rows[0]?.total || 0;

    const dataRes = await runner(
      `SELECT e.*, p.name as project_name, p.code as project_code
       FROM expenses e
       LEFT JOIN projects p ON e.project_id = p.id
       ${whereClause}
       ORDER BY e.expense_date DESC, e.created_at DESC
       LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      [...values, params.limit, params.offset]
    );

    return { rows: dataRes.rows.map((r: any) => ({ ...r, ...this.mapRow(r), project_name: r.project_name, project_code: r.project_code })), total };
  }

  static async getStats(tenantId: string | null, client?: PoolClient): Promise<any> {
    const runner = runnerFor(client);
    const select = `SELECT
        COALESCE(SUM(amount), 0)::numeric as total_amount,
        COALESCE(SUM(vat_amount), 0)::numeric as total_vat,
        COUNT(*)::int as total_count,
        COALESCE(SUM(amount) FILTER (WHERE payment_status = 'UNPAID'), 0)::numeric as unpaid_amount,
        COUNT(*) FILTER (WHERE payment_status = 'UNPAID')::int as unpaid_count
       FROM expenses`;
    const res = tenantId ? await runner(`${select} WHERE tenant_id = $1`, [tenantId]) : await runner(select);
    return res.rows[0];
  }

  static async findSelectableProjects(
    tenantId: string | null,
    scopedUserId: string | null,
    client?: PoolClient
  ): Promise<any[]> {
    const runner = runnerFor(client);
    if (tenantId && scopedUserId) {
      const res = await runner(
        `SELECT id, name, code FROM projects WHERE tenant_id = $1 AND status != 'CANCELLED' AND (id IN (SELECT project_id FROM project_members WHERE user_id = $2) OR id IN (SELECT project_id FROM tasks WHERE assigned_to_id = $2)) ORDER BY name ASC`,
        [tenantId, scopedUserId]
      );
      return res.rows;
    }
    if (tenantId) {
      const res = await runner(
        `SELECT id, name, code FROM projects WHERE tenant_id = $1 AND status != 'CANCELLED' ORDER BY name ASC`,
        [tenantId]
      );
      return res.rows;
    }
    const res = await runner(`SELECT id, name, code FROM projects WHERE status != 'CANCELLED' ORDER BY name ASC`);
    return res.rows;
  }

  static async findByAsset(assetId: string, tenantId: string, client?: PoolClient): Promise<Expense[]> {
    const res = await runnerFor(client)(
      `SELECT * FROM expenses WHERE asset_id = $1 AND tenant_id = $2 ORDER BY expense_date DESC LIMIT 200`,
      [assetId, tenantId]
    );
    return res.rows.map((r: any) => this.mapRow(r));
  }

  /** Whether a project belongs to the tenant (guards forged projectId values). */
  static async projectBelongsToTenant(projectId: string, tenantId: string, client?: PoolClient): Promise<boolean> {
    const res = await runnerFor(client)(`SELECT 1 FROM projects WHERE id = $1 AND tenant_id = $2 LIMIT 1`, [projectId, tenantId]);
    return (res.rowCount || 0) > 0;
  }

  /** Whether an expense was already used to price a quotation. */
  static async isQuoted(expenseId: string, client?: PoolClient): Promise<boolean> {
    const res = await runnerFor(client)(`SELECT 1 FROM quotation_cost_sources WHERE expense_id = $1 LIMIT 1`, [expenseId]);
    return (res.rowCount || 0) > 0;
  }

  /**
   * Costs on a project flagged "include in quotation" and not yet linked to any
   * quotation: one-off/hourly expenses that are not plan accruals, plus plans.
   */
  static async findQuotableForProject(projectId: string, tenantId: string, client?: PoolClient): Promise<{ expenses: Expense[]; plans: ExpensePlan[] }> {
    const runner = runnerFor(client);
    const [expRes, planRes] = await Promise.all([
      runner(
        `SELECT e.* FROM expenses e
         WHERE e.project_id = $1 AND e.tenant_id = $2 AND e.include_in_quotation = TRUE AND e.plan_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM quotation_cost_sources q WHERE q.expense_id = e.id)
         ORDER BY e.expense_date ASC`,
        [projectId, tenantId]
      ),
      runner(
        `SELECT ep.* FROM expense_plans ep
         WHERE ep.project_id = $1 AND ep.tenant_id = $2 AND ep.include_in_quotation = TRUE AND ep.status <> 'CANCELLED'
           AND NOT EXISTS (SELECT 1 FROM quotation_cost_sources q WHERE q.plan_id = ep.id)
         ORDER BY ep.start_date ASC`,
        [projectId, tenantId]
      ),
    ]);
    return {
      expenses: expRes.rows.map((r: any) => this.mapRow(r)),
      plans: planRes.rows.map((r: any) => ExpensePlanModel.mapRow(r)),
    };
  }

  /** Record which expenses/plans priced a quotation. Ignores ids outside the tenant/project. */
  static async linkQuotationSources(
    params: { quotationId: string; tenantId: string; projectId: string; expenseIds: string[]; planIds: string[] },
    client?: PoolClient
  ): Promise<void> {
    const runner = runnerFor(client);
    if (params.expenseIds.length) {
      await runner(
        `INSERT INTO quotation_cost_sources (quotation_id, expense_id)
         SELECT $1, e.id FROM expenses e
         WHERE e.id = ANY($2::varchar[]) AND e.tenant_id = $3 AND e.project_id = $4
         ON CONFLICT DO NOTHING`,
        [params.quotationId, params.expenseIds, params.tenantId, params.projectId]
      );
    }
    if (params.planIds.length) {
      await runner(
        `INSERT INTO quotation_cost_sources (quotation_id, plan_id)
         SELECT $1, ep.id FROM expense_plans ep
         WHERE ep.id = ANY($2::varchar[]) AND ep.tenant_id = $3 AND ep.project_id = $4
         ON CONFLICT DO NOTHING`,
        [params.quotationId, params.planIds, params.tenantId, params.projectId]
      );
    }
  }
}

export class ExpensePlanModel {
  static mapRow(row: any): ExpensePlan {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      projectId: row.project_id,
      category: row.category,
      expenseType: row.expense_type,
      billingBasis: row.billing_basis,
      description: row.description,
      unitRate: parseFloat(row.unit_rate),
      units: parseFloat(row.units),
      vatRate: parseFloat(row.vat_rate),
      startDate: toIsoDate(row.start_date) as string,
      endDate: toIsoDate(row.end_date),
      accruedThrough: toIsoDate(row.accrued_through),
      vendor: row.vendor,
      billable: row.billable,
      includeInQuotation: row.include_in_quotation,
      markupPercent: parseFloat(row.markup_percent || 0),
      status: row.status as ExpensePlanStatus,
      assetId: row.asset_id || null,
      notes: row.notes,
      createdById: row.created_by_id,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  static async findByIdForTenant(id: string, tenantId: string, client?: PoolClient): Promise<ExpensePlan | null> {
    const res = await runnerFor(client)(`SELECT * FROM expense_plans WHERE id = $1 AND tenant_id = $2 LIMIT 1`, [id, tenantId]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async create(tenantId: string, createdById: string | null, data: ExpensePlanInput, client?: PoolClient): Promise<ExpensePlan> {
    const res = await runnerFor(client)(
      `INSERT INTO expense_plans (
         tenant_id, project_id, category, expense_type, billing_basis, description,
         unit_rate, units, vat_rate, start_date, end_date, vendor, billable,
         include_in_quotation, markup_percent, notes, created_by_id, asset_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11::date, $12, $13, $14, $15, $16, $17, $18)
       RETURNING *`,
      [
        tenantId, data.projectId || null, data.category, data.expenseType, data.billingBasis, data.description,
        data.unitRate, data.units, data.vatRate, data.startDate, data.endDate || null, data.vendor || null,
        data.billable, data.includeInQuotation, data.markupPercent, data.notes || null, createdById,
        data.assetId || null,
      ]
    );
    return this.mapRow(res.rows[0]);
  }

  /**
   * Update a plan. Rate and start date are frozen once entries exist, so posted
   * history never disagrees with its plan; the end date can still move forward.
   */
  static async update(
    id: string,
    tenantId: string,
    data: ExpensePlanInput,
    status: ExpensePlanStatus,
    client?: PoolClient
  ): Promise<ExpensePlan | null> {
    const res = await runnerFor(client)(
      `UPDATE expense_plans SET
         project_id = $3, category = $4, expense_type = $5, description = $6,
         end_date = $7::date, vendor = $8, billable = $9, include_in_quotation = $10,
         markup_percent = $11, notes = $12,
         billing_basis = CASE WHEN accrued_through IS NULL THEN $13::billing_basis ELSE billing_basis END,
         unit_rate = CASE WHEN accrued_through IS NULL THEN $14 ELSE unit_rate END,
         units = CASE WHEN accrued_through IS NULL THEN $15 ELSE units END,
         vat_rate = CASE WHEN accrued_through IS NULL THEN $16 ELSE vat_rate END,
         start_date = CASE WHEN accrued_through IS NULL THEN $17::date ELSE start_date END,
         status = $18,
         updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2
       RETURNING *`,
      [
        id, tenantId, data.projectId || null, data.category, data.expenseType, data.description,
        data.endDate || null, data.vendor || null, data.billable, data.includeInQuotation,
        data.markupPercent, data.notes || null, data.billingBasis, data.unitRate, data.units, data.vatRate, data.startDate,
        status,
      ]
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async setStatus(id: string, tenantId: string, status: ExpensePlanStatus, endDate?: string | null, client?: PoolClient): Promise<ExpensePlan | null> {
    const res = await runnerFor(client)(
      `UPDATE expense_plans SET status = $3, end_date = COALESCE($4::date, end_date), updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2 RETURNING *`,
      [id, tenantId, status, endDate || null]
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async delete(id: string, tenantId: string, client?: PoolClient): Promise<boolean> {
    const res = await runnerFor(client)(`DELETE FROM expense_plans WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
    return (res.rowCount || 0) > 0;
  }

  static async countEntries(id: string, client?: PoolClient): Promise<number> {
    const res = await runnerFor(client)(`SELECT COUNT(*)::int AS n FROM expenses WHERE plan_id = $1`, [id]);
    return res.rows[0]?.n || 0;
  }

  static async listForTenant(tenantId: string, scopedUserId: string | null, client?: PoolClient): Promise<any[]> {
    const values: any[] = [tenantId];
    let scope = '';
    if (scopedUserId) {
      values.push(scopedUserId);
      scope = `AND ep.project_id IS NOT NULL AND (
        EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = ep.project_id AND pm.user_id = $2)
        OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = ep.project_id AND t.assigned_to_id = $2))`;
    }
    const res = await runnerFor(client)(
      `SELECT ep.*, p.name AS project_name, p.code AS project_code,
              (SELECT COALESCE(SUM(amount), 0) FROM expenses e WHERE e.plan_id = ep.id)::numeric AS accrued_total,
              (SELECT COUNT(*) FROM expenses e WHERE e.plan_id = ep.id)::int AS entry_count
       FROM expense_plans ep
       LEFT JOIN projects p ON p.id = ep.project_id
       WHERE ep.tenant_id = $1 AND ep.status <> 'CANCELLED' ${scope}
       ORDER BY (ep.status = 'ACTIVE') DESC, ep.start_date DESC`,
      values
    );
    return res.rows.map((r: any) => ({
      ...this.mapRow(r),
      projectName: r.project_name,
      projectCode: r.project_code,
      accruedTotal: parseFloat(r.accrued_total || 0),
      entryCount: r.entry_count || 0,
    }));
  }

  /** Active plans that may have periods to accrue (cheap prefilter; period math decides). */
  static async findAccrualCandidates(asOf: string, client?: PoolClient): Promise<ExpensePlan[]> {
    const res = await runnerFor(client)(
      `SELECT * FROM expense_plans
       WHERE status = 'ACTIVE' AND start_date <= $1::date
         AND (accrued_through IS NULL OR accrued_through < COALESCE(end_date, $1::date))
       ORDER BY tenant_id, id`,
      [asOf]
    );
    return res.rows.map((r: any) => this.mapRow(r));
  }

  /**
   * Run fn inside a transaction holding the plan's row lock. Returns fallback when
   * the plan is not active or another worker holds the lock.
   */
  static async withAccrualLock<T>(
    id: string,
    fallback: T,
    fn: (plan: ExpensePlan, client: PoolClient) => Promise<T>
  ): Promise<T> {
    return withTransaction(async (client) => {
      const plan = await this.lockForAccrual(id, client);
      return plan ? fn(plan, client) : fallback;
    });
  }

  /** Lock one plan row for accrual (SKIP LOCKED: a parallel worker simply moves on). */
  static async lockForAccrual(id: string, client: PoolClient): Promise<ExpensePlan | null> {
    const res = await client.query(`SELECT * FROM expense_plans WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE SKIP LOCKED`, [id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async setAccruedThrough(id: string, accruedThrough: string, ended: boolean, client: PoolClient): Promise<void> {
    await client.query(
      `UPDATE expense_plans SET accrued_through = $2::date,
         status = CASE WHEN $3 THEN 'ENDED' ELSE status END, updated_at = NOW()
       WHERE id = $1`,
      [id, accruedThrough, ended]
    );
  }
}
