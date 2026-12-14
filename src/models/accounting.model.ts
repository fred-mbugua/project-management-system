// ══════════════════════════════════════════════════════════════════════
// Accounting & Tax Reports Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';

export interface AccountingFilterParams {
  tenantId: string | null;
  search?: string;
  startDate?: string;
  endDate?: string;
  limit: number;
  offset: number;
}

export class AccountingModel {
  static async getOverviewData(
    params: AccountingFilterParams,
    client?: PoolClient
  ): Promise<{
    totalPayments: number;
    invoicesSummary: any;
    paymentsSummary: any;
    expensesSummary: any;
    methodBreakdown: any[];
    recentPayments: any[];
  }> {
    const runner = client ? client.query.bind(client) : query;

    // Paginated payments ledger filter
    const payConditions: string[] = [];
    const payValues: any[] = [];
    let payIdx = 1;

    if (params.tenantId) {
      payConditions.push(`p.tenant_id = $${payIdx++}`);
      payValues.push(params.tenantId);
    }
    if (params.search) {
      payConditions.push(`(
        p.mpesa_receipt_number ILIKE $${payIdx} OR
        p.bank_reference ILIKE $${payIdx} OR
        i.invoice_number ILIKE $${payIdx} OR
        c.name ILIKE $${payIdx}
      )`);
      payValues.push(`%${params.search}%`);
      payIdx++;
    }
    if (params.startDate) {
      payConditions.push(`p.payment_date >= $${payIdx++}::timestamptz`);
      payValues.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      payConditions.push(`p.payment_date <= $${payIdx++}::timestamptz`);
      payValues.push(`${params.endDate}T23:59:59Z`);
    }
    const payWhereClause = payConditions.length > 0 ? `WHERE ${payConditions.join(' AND ')}` : '';

    const countRes = await runner(
      `SELECT COUNT(*)::int as total
       FROM payments p
       JOIN invoices i ON p.invoice_id = i.id
       LEFT JOIN clients c ON i.client_id = c.id
       ${payWhereClause}`,
      payValues
    );
    const totalPayments = countRes.rows[0]?.total || 0;

    const dataSql = `
      SELECT p.*, i.invoice_number, c.name as client_name
      FROM payments p
      JOIN invoices i ON p.invoice_id = i.id
      LEFT JOIN clients c ON i.client_id = c.id
      ${payWhereClause}
      ORDER BY p.payment_date DESC, p.created_at DESC
      LIMIT $${payIdx++} OFFSET $${payIdx++}
    `;
    const dataValues = [...payValues, params.limit, params.offset];

    // Invoices period filter
    const invConditions: string[] = ["status != 'CANCELLED'"];
    const invValues: any[] = [];
    let invIdx = 1;
    if (params.tenantId) {
      invConditions.push(`tenant_id = $${invIdx++}`);
      invValues.push(params.tenantId);
    }
    if (params.startDate) {
      invConditions.push(`created_at >= $${invIdx++}::timestamptz`);
      invValues.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      invConditions.push(`created_at <= $${invIdx++}::timestamptz`);
      invValues.push(`${params.endDate}T23:59:59Z`);
    }
    const invWhere = `WHERE ${invConditions.join(' AND ')}`;

    // Completed payments period filter
    const paySumConditions: string[] = ["status = 'COMPLETED'"];
    const paySumValues: any[] = [];
    let paySumIdx = 1;
    if (params.tenantId) {
      paySumConditions.push(`tenant_id = $${paySumIdx++}`);
      paySumValues.push(params.tenantId);
    }
    if (params.startDate) {
      paySumConditions.push(`payment_date >= $${paySumIdx++}::timestamptz`);
      paySumValues.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      paySumConditions.push(`payment_date <= $${paySumIdx++}::timestamptz`);
      paySumValues.push(`${params.endDate}T23:59:59Z`);
    }
    const paySumWhere = `WHERE ${paySumConditions.join(' AND ')}`;

    // Expenses period filter
    const expConditions: string[] = [];
    const expValues: any[] = [];
    let expIdx = 1;
    if (params.tenantId) {
      expConditions.push(`tenant_id = $${expIdx++}`);
      expValues.push(params.tenantId);
    }
    if (params.startDate) {
      expConditions.push(`created_at >= $${expIdx++}::timestamptz`);
      expValues.push(`${params.startDate}T00:00:00Z`);
    }
    if (params.endDate) {
      expConditions.push(`created_at <= $${expIdx++}::timestamptz`);
      expValues.push(`${params.endDate}T23:59:59Z`);
    }
    const expWhere = expConditions.length > 0 ? `WHERE ${expConditions.join(' AND ')}` : '';

    const [invoicesRes, paymentsRes, expensesRes, breakdownRes, recentRes] = await Promise.all([
      runner(
        `SELECT 
          COALESCE(SUM(total_amount), 0)::numeric as total_invoiced,
          COALESCE(SUM(tax_amount), 0)::numeric as total_output_vat,
          COALESCE(SUM(balance_due), 0)::numeric as total_receivables,
          COUNT(*)::int as invoice_count,
          COALESCE(SUM(subtotal) FILTER (WHERE tax_type = 'VAT_16'), 0)::numeric as vat_taxable_sales,
          COUNT(*) FILTER (WHERE tax_type = 'VAT_16')::int as vat_invoice_count,
          COALESCE(SUM(total_amount) FILTER (WHERE tax_type = 'EXEMPT'), 0)::numeric as exempt_sales,
          COUNT(*) FILTER (WHERE tax_type = 'EXEMPT')::int as exempt_invoice_count,
          COALESCE(SUM(total_amount) FILTER (WHERE tax_type = 'NON_VAT'), 0)::numeric as non_vat_sales,
          COUNT(*) FILTER (WHERE tax_type = 'NON_VAT')::int as non_vat_invoice_count
         FROM invoices
         ${invWhere}`,
        invValues
      ),
      runner(
        `SELECT 
          COALESCE(SUM(amount), 0)::numeric as total_collected,
          COUNT(*)::int as payment_count
         FROM payments
         ${paySumWhere}`,
        paySumValues
      ),
      runner(
        `SELECT 
          COALESCE(SUM(amount), 0)::numeric as total_expenses,
          COALESCE(SUM(vat_amount), 0)::numeric as total_input_vat,
          COUNT(*)::int as expense_count
         FROM expenses
         ${expWhere}`,
        expValues
      ),
      runner(
        `SELECT 
          payment_method,
          COUNT(*)::int as count,
          COALESCE(SUM(amount), 0)::numeric as total
         FROM payments
         ${paySumWhere}
         GROUP BY payment_method
         ORDER BY total DESC`,
        paySumValues
      ),
      runner(dataSql, dataValues),
    ]);

    return {
      totalPayments,
      invoicesSummary: invoicesRes.rows[0],
      paymentsSummary: paymentsRes.rows[0],
      expensesSummary: expensesRes.rows[0],
      methodBreakdown: breakdownRes.rows,
      recentPayments: recentRes.rows,
    };
  }
}

export default AccountingModel;
