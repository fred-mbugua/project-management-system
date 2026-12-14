// ══════════════════════════════════════════════════════════════════════
// Platform M-Pesa C2B & Subscription STK Model (Raw PostgreSQL)
// Encapsulates all SQL queries for platform C2B reconciliation and
// subscription invoice Daraja STK callbacks / status queries.
// ══════════════════════════════════════════════════════════════════════

import { query } from '../config/database';

export interface PlatformC2bInsertInput {
  transId: string;
  transType: string;
  transTime: string | null;
  transAmount: number;
  businessShortCode: string | null;
  billRefNumber: string | null;
  msisdn: string | null;
  payerName: string | null;
  rawPayloadJson: string;
}

export class PlatformMpesaC2bModel {
  static async findUnpaidSubInvoiceByBillRef(cleanRef: string, normRef: string): Promise<any | null> {
    const res = await query(
      `SELECT
        si.*,
        sp.name as plan_name,
        COALESCE(sp.interval_months, 1)::int as interval_months,
        t.name as tenant_name,
        t.email as tenant_email
       FROM subscription_invoices si
       JOIN tenants t ON si.tenant_id = t.id
       LEFT JOIN subscription_plans sp ON si.plan_id = sp.id
       WHERE si.status = 'UNPAID'
         AND (
           UPPER(TRIM(si.invoice_number)) = $1
           OR REGEXP_REPLACE(UPPER(si.invoice_number), '[^A-Z0-9]', '', 'g') = $2
           OR REPLACE(REGEXP_REPLACE(UPPER(si.invoice_number), '[^A-Z0-9]', '', 'g'), 'SUBINV', 'SUB') = $2
         )
       ORDER BY si.created_at DESC
       LIMIT 1`,
      [cleanRef, normRef]
    );
    return res.rows[0] || null;
  }

  static async findLockedInvoiceByBillRef(cleanRef: string, normRef: string): Promise<any | null> {
    const res = await query(
      `SELECT id, tenant_id, invoice_number AS doc_number, doc_payment_amount
       FROM invoices
       WHERE requires_doc_payment = TRUE
         AND doc_payment_status <> 'PAID'
         AND (
           UPPER(TRIM(invoice_number)) = $1
           OR REGEXP_REPLACE(UPPER(invoice_number), '[^A-Z0-9]', '', 'g') = $2
         )
       ORDER BY created_at DESC
       LIMIT 1`,
      [cleanRef, normRef]
    );
    return res.rows[0] || null;
  }

  static async findLockedQuotationByBillRef(cleanRef: string, normRef: string): Promise<any | null> {
    const res = await query(
      `SELECT id, tenant_id, quotation_number AS doc_number, doc_payment_amount
       FROM quotations
       WHERE requires_doc_payment = TRUE
         AND doc_payment_status <> 'PAID'
         AND (
           UPPER(TRIM(quotation_number)) = $1
           OR REGEXP_REPLACE(UPPER(quotation_number), '[^A-Z0-9]', '', 'g') = $2
         )
       ORDER BY created_at DESC
       LIMIT 1`,
      [cleanRef, normRef]
    );
    return res.rows[0] || null;
  }

  static async insertC2bTransaction(input: PlatformC2bInsertInput): Promise<any | null> {
    const res = await query(
      `INSERT INTO platform_mpesa_c2b_transactions (
        id, trans_id, trans_type, trans_time, trans_amount,
        business_short_code, bill_ref_number, msisdn, payer_name,
        status, raw_payload, created_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4,
        $5, $6, $7, $8,
        'UNMATCHED', $9::jsonb, NOW()
      )
      ON CONFLICT (trans_id) DO NOTHING
      RETURNING *`,
      [
        input.transId,
        input.transType,
        input.transTime,
        input.transAmount,
        input.businessShortCode,
        input.billRefNumber,
        input.msisdn,
        input.payerName,
        input.rawPayloadJson,
      ]
    );
    return res.rows[0] || null;
  }

  static async findC2bTransactionByCode(cleanCode: string): Promise<any | null> {
    const res = await query(
      `SELECT * FROM platform_mpesa_c2b_transactions WHERE UPPER(TRIM(trans_id)) = $1 LIMIT 1`,
      [cleanCode]
    );
    return res.rows[0] || null;
  }

  static async markC2bTransactionReconciled(params: {
    txId: string;
    targetType: 'SUBSCRIPTION_INVOICE' | 'DOC_UNLOCK_INVOICE' | 'DOC_UNLOCK_QUOTATION';
    targetId: string;
    tenantId: string;
  }): Promise<void> {
    await query(
      `UPDATE platform_mpesa_c2b_transactions
       SET target_type = $1,
           target_id = $2,
           tenant_id = $3,
           status = 'RECONCILED',
           reconciled_at = NOW()
       WHERE id = $4`,
      [params.targetType, params.targetId, params.tenantId, params.txId]
    );
  }

  static async findSubInvoiceByCheckoutRequestId(checkoutId: string): Promise<any | null> {
    const res = await query(
      `SELECT
        si.*,
        sp.name as plan_name,
        COALESCE(sp.interval_months, 1)::int as interval_months,
        t.name as tenant_name,
        t.email as tenant_email
       FROM subscription_invoices si
       JOIN tenants t ON si.tenant_id = t.id
       LEFT JOIN subscription_plans sp ON si.plan_id = sp.id
       WHERE si.mpesa_checkout_request_id = $1
       LIMIT 1`,
      [checkoutId]
    );
    return res.rows[0] || null;
  }

  static async findSubInvoiceByIdAndTenant(invoiceId: string, tenantId: string): Promise<any | null> {
    const res = await query(
      `SELECT
        si.*,
        sp.name as plan_name,
        COALESCE(sp.interval_months, 1)::int as interval_months,
        t.name as tenant_name,
        t.email as tenant_email
       FROM subscription_invoices si
       JOIN tenants t ON si.tenant_id = t.id
       LEFT JOIN subscription_plans sp ON si.plan_id = sp.id
       WHERE si.id = $1 AND si.tenant_id = $2
       LIMIT 1`,
      [invoiceId, tenantId]
    );
    return res.rows[0] || null;
  }
}

export default PlatformMpesaC2bModel;
