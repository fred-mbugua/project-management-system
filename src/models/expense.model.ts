// ══════════════════════════════════════════════════════════════════════
// Expense Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';
import { Expense, ExpenseCategory } from './types';

export interface CreateExpenseInput {
  id?: string;
  tenantId: string;
  projectId?: string | null;
  category?: ExpenseCategory;
  description: string;
  amount: number;
  vatAmount?: number;
  taxDeductible?: boolean;
  billable?: boolean;
  receiptUrl?: string | null;
  expenseDate?: Date;
  vendor?: string | null;
  referenceNo?: string | null;
  notes?: string | null;
}

export class ExpenseModel {
  private static mapRow(row: any): Expense {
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
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  static async findById(id: string, client?: PoolClient): Promise<Expense | null> {
    const sql = `SELECT * FROM expenses WHERE id = $1 LIMIT 1`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByTenant(tenantId: string, client?: PoolClient): Promise<Expense[]> {
    const sql = `SELECT * FROM expenses WHERE tenant_id = $1 ORDER BY expense_date DESC`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [tenantId]);
    return res.rows.map(this.mapRow);
  }

  static async create(data: CreateExpenseInput, client?: PoolClient): Promise<Expense> {
    const sql = `
      INSERT INTO expenses (
        id, tenant_id, project_id, category, description,
        amount, vat_amount, tax_deductible, billable,
        receipt_url, expense_date, vendor, reference_no, notes, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW()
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
      data.expenseDate || new Date(),
      data.vendor || null,
      data.referenceNo || null,
      data.notes || null,
    ];
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapRow(res.rows[0]);
  }

  static async createMany(expenses: CreateExpenseInput[], client?: PoolClient): Promise<Expense[]> {
    const results: Expense[] = [];
    for (const exp of expenses) {
      results.push(await this.create(exp, client));
    }
    return results;
  }

  static async findPaginated(
    params: {
      tenantId: string | null;
      scopedUserId: string | null;
      search?: string;
      startDate?: string;
      endDate?: string;
      category?: string;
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
      conditions.push(`e.expense_date <= $${paramIdx++}::date`);
      values.push(params.endDate);
    }
    if (params.category) {
      conditions.push(`e.category = $${paramIdx++}`);
      values.push(params.category);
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

    return { rows: dataRes.rows, total };
  }

  static async getStats(tenantId: string | null, client?: PoolClient): Promise<any> {
    const runner = client ? client.query.bind(client) : query;
    const res = tenantId
      ? await runner(
          `SELECT 
            COALESCE(SUM(amount), 0)::numeric as total_amount,
            COALESCE(SUM(vat_amount), 0)::numeric as total_vat,
            COUNT(*)::int as total_count
           FROM expenses 
           WHERE tenant_id = $1`,
          [tenantId]
        )
      : await runner(
          `SELECT 
            COALESCE(SUM(amount), 0)::numeric as total_amount,
            COALESCE(SUM(vat_amount), 0)::numeric as total_vat,
            COUNT(*)::int as total_count
           FROM expenses`
        );
    return res.rows[0];
  }

  static async findSelectableProjects(
    tenantId: string | null,
    scopedUserId: string | null,
    client?: PoolClient
  ): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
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
    const res = await runner(
      `SELECT id, name, code FROM projects WHERE status != 'CANCELLED' ORDER BY name ASC`
    );
    return res.rows;
  }
}
