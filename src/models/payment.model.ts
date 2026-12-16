// ══════════════════════════════════════════════════════════════════════
// Payment Model - Raw PostgreSQL Queries
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query } from '../config/database';
import { resolveMediaUrl, withMediaUrls } from '../utils/mediaUrl';
import { Payment, PaymentMethod, PaymentStatus } from './types';

export interface CreatePaymentInput {
  id?: string;
  tenantId: string;
  invoiceId: string;
  amount: number;
  paymentMethod?: PaymentMethod;
  status?: PaymentStatus;
  paymentDate?: Date;
  receiptNumber?: string | null;
  mpesaReceiptNumber?: string | null;
  mpesaPhoneNumber?: string | null;
  mpesaTransactionDate?: string | null;
  mpesaCheckoutRequestId?: string | null;
  mpesaMerchantRequestId?: string | null;
  referenceNumber?: string | null;
  proofUrl?: string | null;
  proofFilename?: string | null;
  recordedByUserId?: string | null;
  notes?: string | null;
  rawCallbackData?: any;
}

export class PaymentModel {
  private static mapRow(row: any): Payment {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      invoiceId: row.invoice_id,
      amount: parseFloat(row.amount),
      paymentMethod: row.payment_method,
      status: row.status,
      paymentDate: new Date(row.payment_date),
      receiptNumber: row.receipt_number,
      mpesaReceiptNumber: row.mpesa_receipt_number,
      mpesaPhoneNumber: row.mpesa_phone_number,
      mpesaTransactionDate: row.mpesa_transaction_date,
      mpesaCheckoutRequestId: row.mpesa_checkout_request_id,
      mpesaMerchantRequestId: row.mpesa_merchant_request_id,
      referenceNumber: row.reference_number,
      proofUrl: resolveMediaUrl(row.proof_url),
      proofFilename: row.proof_filename,
      recordedByUserId: row.recorded_by_user_id,
      notes: row.notes,
      rawCallbackData: row.raw_callback_data,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  static async findById(id: string, client?: PoolClient): Promise<Payment | null> {
    const sql = `SELECT * FROM payments WHERE id = $1 LIMIT 1`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [id]);
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  static async findByInvoice(invoiceId: string, client?: PoolClient): Promise<Payment[]> {
    const sql = `SELECT * FROM payments WHERE invoice_id = $1 ORDER BY payment_date DESC`;
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, [invoiceId]);
    return res.rows.map(this.mapRow);
  }

  static async create(data: CreatePaymentInput, client?: PoolClient): Promise<Payment> {
    const sql = `
      INSERT INTO payments (
        id, tenant_id, invoice_id, amount, payment_method,
        status, payment_date, receipt_number, mpesa_receipt_number, mpesa_phone_number,
        mpesa_transaction_date, mpesa_checkout_request_id, mpesa_merchant_request_id,
        reference_number, proof_url, proof_filename, recorded_by_user_id,
        notes, raw_callback_data, updated_at
      ) VALUES (
        COALESCE($1, gen_random_uuid()::text),
        $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, NOW()
      )
      RETURNING *
    `;
    const values = [
      data.id || null,
      data.tenantId,
      data.invoiceId,
      data.amount,
      data.paymentMethod || PaymentMethod.MPESA_STK,
      data.status || PaymentStatus.PENDING,
      data.paymentDate || new Date(),
      data.receiptNumber || null,
      data.mpesaReceiptNumber || null,
      data.mpesaPhoneNumber || null,
      data.mpesaTransactionDate || null,
      data.mpesaCheckoutRequestId || null,
      data.mpesaMerchantRequestId || null,
      data.referenceNumber || null,
      data.proofUrl || null,
      data.proofFilename || null,
      data.recordedByUserId || null,
      data.notes || null,
      data.rawCallbackData ? JSON.stringify(data.rawCallbackData) : null,
    ];
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(sql, values);
    return this.mapRow(res.rows[0]);
  }

  static async findLatestCompletedByInvoice(invoiceId: string, client?: PoolClient): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM payments WHERE invoice_id = $1 AND status = 'COMPLETED' ORDER BY created_at DESC LIMIT 1`,
      [invoiceId]
    );
    return res.rows[0] || null;
  }

  static async findLatestByInvoice(
    invoiceId: string,
    paymentMethod?: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    if (paymentMethod) {
      const res = await runner(
        `SELECT * FROM payments WHERE invoice_id = $1 AND payment_method = $2 ORDER BY created_at DESC LIMIT 1`,
        [invoiceId, paymentMethod]
      );
      return res.rows[0] || null;
    }
    const res = await runner(
      `SELECT * FROM payments WHERE invoice_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [invoiceId]
    );
    return res.rows[0] || null;
  }

  /**
   * Pending card payment started from a public invoice link. The gateway's transaction
   * reference goes in mpesa_checkout_request_id, the column reconcileInvoicePaymentTx uses
   * to find and complete a pending online payment, whatever the channel.
   */
  static async createPendingPortalCardPayment(data: {
    tenantId: string;
    invoiceId: string;
    amount: number;
    reference: string;
    notes: string;
  }): Promise<void> {
    await query(
      `INSERT INTO payments (
        id, tenant_id, invoice_id, amount, payment_method, status,
        payment_date, mpesa_checkout_request_id, reference_number, notes, created_at, updated_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, 'CARD', 'PENDING',
        NOW(), $4, $4, $5, NOW(), NOW()
      )`,
      [data.tenantId, data.invoiceId, data.amount, data.reference, data.notes]
    );
  }

  static async createPendingPortalStkPayment(
    data: {
      tenantId: string;
      invoiceId: string;
      amount: number;
      phoneNumber: string;
      checkoutRequestId: string;
      referenceNumber: string;
      notes: string;
    },
    client?: PoolClient
  ): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `INSERT INTO payments (
        id, tenant_id, invoice_id, amount, payment_method, status,
        payment_date, mpesa_phone_number, mpesa_checkout_request_id, reference_number, notes, created_at, updated_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, 'MPESA_STK', 'PENDING',
        NOW(), $4, $5, $6, $7, NOW(), NOW()
      )`,
      [
        data.tenantId,
        data.invoiceId,
        data.amount,
        data.phoneNumber,
        data.checkoutRequestId,
        data.referenceNumber,
        data.notes,
      ]
    );
  }

  static async findRawByInvoice(invoiceId: string, client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM payments WHERE invoice_id = $1 ORDER BY payment_date DESC`,
      [invoiceId]
    );
    return withMediaUrls(res.rows, ['proof_url']);
  }

  static async sumCompletedByInvoice(invoiceId: string, client?: PoolClient): Promise<number> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT COALESCE(SUM(amount), 0) as paid_sum FROM payments WHERE invoice_id = $1 AND status = 'COMPLETED'`,
      [invoiceId]
    );
    return parseFloat(res.rows[0]?.paid_sum || 0);
  }

  static async findByIdAndInvoice(
    paymentId: string,
    invoiceId: string,
    tenantId?: string | null,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const params: any[] = [paymentId, invoiceId];
    let sql = `SELECT * FROM payments WHERE id = $1 AND invoice_id = $2`;
    if (tenantId) {
      params.push(tenantId);
      sql += ` AND tenant_id = $3`;
    }
    sql += ` LIMIT 1`;
    const res = await runner(sql, params);
    return withMediaUrls(res.rows[0] || null, ['proof_url']);
  }

  static async findCompletedByInvoice(invoiceId: string, client?: PoolClient): Promise<any[]> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM payments
       WHERE invoice_id = $1 AND status = 'COMPLETED'
       ORDER BY payment_date ASC, created_at ASC`,
      [invoiceId]
    );
    return withMediaUrls(res.rows, ['proof_url']);
  }

  static async countWithReceiptsByTenant(tenantId: string, client?: PoolClient): Promise<number> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT COUNT(*)::int AS total FROM payments WHERE tenant_id = $1 AND receipt_number IS NOT NULL`,
      [tenantId]
    );
    return res.rows[0]?.total || 0;
  }

  static async ensureReceiptNumber(
    paymentId: string,
    fallbackReceiptNumber: string,
    client?: PoolClient
  ): Promise<string> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `UPDATE payments
       SET receipt_number = COALESCE(receipt_number, $1),
           updated_at = NOW()
       WHERE id = $2
       RETURNING receipt_number`,
      [fallbackReceiptNumber, paymentId]
    );
    return res.rows[0]?.receipt_number || fallbackReceiptNumber;
  }

  static async createManualCompletedPayment(
    data: {
      tenantId: string;
      invoiceId: string;
      amount: number;
      paymentMethod: string;
      paymentDate: Date;
      receiptNumber: string;
      referenceNumber: string | null;
      proofUrl: string | null;
      proofFilename: string | null;
      recordedByUserId: string | null;
      notes: string | null;
    },
    client?: PoolClient
  ): Promise<any> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `INSERT INTO payments (
        id, tenant_id, invoice_id, amount, payment_method, status,
        payment_date, receipt_number, reference_number, proof_url,
        proof_filename, recorded_by_user_id, notes, updated_at
      ) VALUES (
        gen_random_uuid()::text, $1, $2, $3, $4, 'COMPLETED',
        $5, $6, $7, $8, $9, $10, $11, NOW()
      )
      RETURNING *`,
      [
        data.tenantId,
        data.invoiceId,
        data.amount,
        data.paymentMethod,
        data.paymentDate,
        data.receiptNumber,
        data.referenceNumber,
        data.proofUrl,
        data.proofFilename,
        data.recordedByUserId,
        data.notes,
      ]
    );
    return res.rows[0];
  }
}
