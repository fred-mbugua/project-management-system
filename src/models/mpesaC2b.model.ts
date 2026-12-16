// ══════════════════════════════════════════════════════════════════════
// M-Pesa C2B & STK Reconciliation Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { PoolClient } from 'pg';
import { query, withTransaction } from '../config/database';
import { withMediaUrls } from '../utils/mediaUrl';

export interface ReconcileInvoicePaymentTxInput {
  tenantId: string;
  invoiceId: string;
  settledAmount: number;
  paymentMethod: 'MPESA_STK' | 'MPESA_C2B' | 'CARD';
  cleanReceipt: string;
  phoneNumber?: string | null;
  checkoutRequestId?: string | null;
  notes?: string;
}

export interface ReconcileInvoicePaymentTxResult {
  settled: boolean;
  alreadySettled?: boolean;
  paymentId: string;
  receiptNumber: string;
  invoiceStatus: string;
  balanceDue: number;
  amountPaid: number;
}

export class MpesaC2bModel {
  static async findOpenInvoiceByExactRef(
    tenantId: string,
    cleanRef: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM invoices
       WHERE tenant_id = $1
         AND UPPER(TRIM(invoice_number)) = $2
         AND status NOT IN ('PAID', 'CANCELLED', 'VOID')
       LIMIT 1`,
      [tenantId, cleanRef]
    );
    return res.rows[0] || null;
  }

  static async findOpenInvoiceByNormalizedRef(
    tenantId: string,
    normalizedRef: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM invoices
       WHERE tenant_id = $1
         AND REGEXP_REPLACE(UPPER(invoice_number), '[^A-Z0-9]', '', 'g') = $2
         AND status NOT IN ('PAID', 'CANCELLED', 'VOID')
       LIMIT 1`,
      [tenantId, normalizedRef]
    );
    return res.rows[0] || null;
  }

  static async findOpenInvoicesByAmountAndPhoneTail(
    tenantId: string,
    transAmount: number,
    phoneTail: string,
    client?: PoolClient
  ): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT i.*
       FROM invoices i
       LEFT JOIN clients c ON i.client_id = c.id
       WHERE i.tenant_id = $1
         AND i.status NOT IN ('PAID', 'CANCELLED', 'VOID')
         AND ABS(COALESCE(i.balance_due, i.total_amount) - $2) <= 1.00
         AND RIGHT(REGEXP_REPLACE(COALESCE(c.phone, i.recipient_phone, ''), '[^0-9]', '', 'g'), 9) = $3
       ORDER BY i.created_at DESC
       LIMIT 2`,
      [tenantId, transAmount, phoneTail]
    );
    return res.rows;
  }

  static async reconcileInvoicePaymentTx(
    params: ReconcileInvoicePaymentTxInput
  ): Promise<ReconcileInvoicePaymentTxResult> {
    return withTransaction(async (client) => {
      const dupRes = await client.query(
        `SELECT id, invoice_id, receipt_number, amount
         FROM payments
         WHERE tenant_id = $1
           AND UPPER(TRIM(mpesa_receipt_number)) = $2
           AND status = 'COMPLETED'
         LIMIT 1`,
        [params.tenantId, params.cleanReceipt]
      );
      if (dupRes.rows[0]) {
        const invRes = await client.query(
          `SELECT status, balance_due, amount_paid FROM invoices WHERE id = $1 LIMIT 1`,
          [params.invoiceId]
        );
        return {
          settled: true,
          alreadySettled: true,
          paymentId: dupRes.rows[0].id,
          receiptNumber: dupRes.rows[0].receipt_number || `REC-${dupRes.rows[0].id.slice(0, 8)}`,
          invoiceStatus: invRes.rows[0]?.status || 'PAID',
          balanceDue: parseFloat(String(invRes.rows[0]?.balance_due || 0)),
          amountPaid: parseFloat(String(invRes.rows[0]?.amount_paid || 0)),
        };
      }

      const invLock = await client.query(
        `SELECT * FROM invoices WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [params.invoiceId, params.tenantId]
      );
      const inv = invLock.rows[0];
      if (!inv) {
        throw new Error('Invoice not found for tenant');
      }

      const year = new Date().getFullYear();
      const countRes = await client.query(
        `SELECT COUNT(*)::int AS c FROM payments WHERE tenant_id = $1 AND receipt_number IS NOT NULL`,
        [params.tenantId]
      );
      const nextNum = (countRes.rows[0]?.c || 0) + 1;
      // receipt_number is unique across ALL tenants, while the sequence is per tenant, so two
      // tenants reach REC-<year>-0001 alike. Add a suffix (as ReceiptService does) and check it is
      // free first: a unique violation would abort this transaction and lose the settlement.
      let receiptNumber = '';
      for (let attempt = 0; attempt < 8 && !receiptNumber; attempt++) {
        const suffix = attempt < 5
          ? String(Math.floor(10 + Math.random() * 90))
          : crypto.randomBytes(3).toString('hex').toUpperCase();
        const candidate = `REC-${year}-${String(nextNum).padStart(4, '0')}-${suffix}`;
        const taken = await client.query(`SELECT 1 FROM payments WHERE receipt_number = $1 LIMIT 1`, [candidate]);
        if (!taken.rows.length) receiptNumber = candidate;
      }
      if (!receiptNumber) {
        receiptNumber = `REC-${year}-${String(nextNum).padStart(4, '0')}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      }

      let paymentRow: any = null;

      if (params.checkoutRequestId) {
        const updRes = await client.query(
          `UPDATE payments
           SET status = 'COMPLETED',
               amount = $1,
               mpesa_receipt_number = $2,
               reference_number = $2,
               mpesa_phone_number = COALESCE($3, mpesa_phone_number),
               receipt_number = COALESCE(receipt_number, $4),
               payment_date = NOW(),
               notes = COALESCE($5, notes),
               updated_at = NOW()
           WHERE tenant_id = $6 AND mpesa_checkout_request_id = $7
           RETURNING *`,
          [
            params.settledAmount,
            params.cleanReceipt,
            params.phoneNumber || null,
            receiptNumber,
            params.notes || null,
            params.tenantId,
            params.checkoutRequestId,
          ]
        );
        paymentRow = updRes.rows[0] || null;
      }

      if (!paymentRow) {
        const insRes = await client.query(
          `INSERT INTO payments (
            id, tenant_id, invoice_id, amount, payment_method, status,
            payment_date, mpesa_receipt_number, mpesa_phone_number, mpesa_checkout_request_id,
            reference_number, receipt_number, notes, created_at, updated_at
          ) VALUES (
            gen_random_uuid()::text, $1, $2, $3, $4, 'COMPLETED',
            NOW(), $5, $6, $7,
            $5, $8, $9, NOW(), NOW()
          )
          RETURNING *`,
          [
            params.tenantId,
            params.invoiceId,
            params.settledAmount,
            params.paymentMethod,
            params.cleanReceipt,
            params.phoneNumber || null,
            params.checkoutRequestId || null,
            receiptNumber,
            params.notes || `M-Pesa ${params.paymentMethod === 'MPESA_C2B' ? 'C2B Paybill/Till' : 'STK Push'} payment reconciled (${params.cleanReceipt})`,
          ]
        );
        paymentRow = insRes.rows[0];
      }

      const totalAmount = parseFloat(String(inv.total_amount || 0));
      const prevPaid = parseFloat(String(inv.amount_paid || 0));
      const newAmountPaid = Math.round((prevPaid + params.settledAmount) * 100) / 100;
      const newBalanceDue = Math.max(0, Math.round((totalAmount - newAmountPaid) * 100) / 100);
      const newStatus = newBalanceDue <= 0.01 ? 'PAID' : 'PARTIALLY_PAID';

      await client.query(
        `UPDATE invoices
         SET status = $1,
             amount_paid = $2,
             balance_due = $3,
             updated_at = NOW()
         WHERE id = $4`,
        [newStatus, newAmountPaid, newBalanceDue <= 0.01 ? 0 : newBalanceDue, params.invoiceId]
      );

      return {
        settled: true,
        alreadySettled: false,
        paymentId: paymentRow.id,
        receiptNumber: paymentRow.receipt_number || receiptNumber,
        invoiceStatus: newStatus,
        balanceDue: newBalanceDue <= 0.01 ? 0 : newBalanceDue,
        amountPaid: newAmountPaid,
      };
    });
  }

  static async findInvoiceDetailsForReceipt(invoiceId: string, client?: PoolClient): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT
        i.*,
        t.name as tenant_name, t.email as tenant_email, t.phone as tenant_phone,
        t.address as tenant_address, t.city as tenant_city, t.country as tenant_country, t.kra_pin as tenant_kra_pin,
        t.logo_url as tenant_logo_url, t.primary_color as tenant_primary_color,
        t.secondary_color as tenant_secondary_color, t.accent_color as tenant_accent_color,
        t.invoice_template as tenant_invoice_template,
        t.bank_details as tenant_bank_details, t.payment_options as tenant_payment_options, t.daraja_shortcode, t.daraja_shortcode_type,
        t.receipt_fields, t.default_currency as tenant_default_currency,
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
       WHERE i.id = $1
       LIMIT 1`,
      [invoiceId]
    );
    return withMediaUrls(res.rows[0] || null, ['tenant_logo_url']);
  }

  static async findInvoiceItemsForReceipt(invoiceId: string, client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY sort_order ASC, id ASC`,
      [invoiceId]
    );
    return res.rows;
  }

  static async findTransactionByTenantAndCode(
    tenantId: string,
    cleanCode: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM mpesa_c2b_transactions
       WHERE tenant_id = $1 AND UPPER(TRIM(trans_id)) = $2
       LIMIT 1`,
      [tenantId, cleanCode]
    );
    return res.rows[0] || null;
  }

  static async findPaymentReceiptNumber(paymentId: string, client?: PoolClient): Promise<string | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT receipt_number FROM payments WHERE id = $1 LIMIT 1`,
      [paymentId]
    );
    return res.rows[0]?.receipt_number || null;
  }

  static async markTransactionReconciled(
    txId: string,
    invoiceId: string,
    paymentId: string,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE mpesa_c2b_transactions
       SET invoice_id = $1,
           payment_id = $2,
           status = 'RECONCILED',
           reconciled_at = NOW()
       WHERE id = $3`,
      [invoiceId, paymentId, txId]
    );
  }

  static async insertTransactionIfNotExists(
    data: {
      tenantId: string;
      transId: string;
      transType: string;
      transTime: string | null;
      transAmount: number;
      businessShortCode: string | null;
      billRefNumber: string | null;
      invoiceNumberRaw: string | null;
      msisdn: string | null;
      payerName: string | null;
      rawPayload: any;
    },
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `INSERT INTO mpesa_c2b_transactions (
        id, tenant_id, trans_id, trans_type, trans_time, trans_amount,
        business_short_code, bill_ref_number, invoice_number_raw, msisdn,
        payer_name, status, raw_payload, created_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4, $5,
        $6, $7, $8, $9,
        $10, 'UNMATCHED', $11::jsonb, NOW()
      )
      ON CONFLICT (tenant_id, trans_id) DO NOTHING
      RETURNING *`,
      [
        data.tenantId,
        data.transId,
        data.transType,
        data.transTime,
        data.transAmount,
        data.businessShortCode,
        data.billRefNumber,
        data.invoiceNumberRaw,
        data.msisdn,
        data.payerName,
        JSON.stringify(data.rawPayload),
      ]
    );
    return res.rows[0] || null;
  }

  static async findLatestPaymentByCheckoutId(
    checkoutRequestId: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM payments WHERE mpesa_checkout_request_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [checkoutRequestId]
    );
    return res.rows[0] || null;
  }

  static async markPendingPaymentFailed(
    paymentId: string,
    notes: string,
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE payments
       SET status = 'FAILED',
           notes = $1,
           updated_at = NOW()
       WHERE id = $2 AND status = 'PENDING'`,
      [notes, paymentId]
    );
  }
}

export default MpesaC2bModel;
