// ══════════════════════════════════════════════════════════════════════
// Document Unlock & Standalone Recipient/Project Model - Raw PostgreSQL
// ══════════════════════════════════════════════════════════════════════

import { PoolClient } from 'pg';
import { query, withTransaction } from '../config/database';

export type DocUnlockType = 'INVOICE' | 'QUOTATION';

function resolveDocTable(docType: DocUnlockType): { table: 'invoices' | 'quotations'; numberCol: 'invoice_number' | 'quotation_number' } {
  if (docType === 'INVOICE') {
    return { table: 'invoices', numberCol: 'invoice_number' };
  }
  return { table: 'quotations', numberCol: 'quotation_number' };
}

export class DocUnlockModel {
  static async findDocNumbersWithPrefix(
    tenantId: string,
    docType: DocUnlockType,
    basePattern: string,
    client?: PoolClient
  ): Promise<string[]> {
    const { table, numberCol } = resolveDocTable(docType);
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT ${numberCol} AS num FROM ${table} WHERE tenant_id = $1 AND ${numberCol} LIKE $2`,
      [tenantId, `${basePattern}%`]
    );
    return res.rows.map((r: any) => String(r.num || ''));
  }

  static async countDocsByTenant(
    tenantId: string,
    docType: DocUnlockType,
    client?: PoolClient
  ): Promise<number> {
    const { table } = resolveDocTable(docType);
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT COUNT(*)::int AS cnt FROM ${table} WHERE tenant_id = $1`,
      [tenantId]
    );
    return res.rows[0]?.cnt || 0;
  }

  static async findClientRecipient(
    clientId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id, name, email, phone, address, city, kra_pin FROM clients WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [clientId, tenantId]
    );
    return res.rows[0] || null;
  }

  static async createInlineClient(
    tenantId: string,
    data: {
      name: string;
      email: string | null;
      phone: string | null;
      address: string | null;
      city: string | null;
      kraPin: string | null;
    },
    client?: PoolClient
  ): Promise<string | null> {
    const runner = client ? client.query.bind(client) : query;
    const inserted = await runner(
      `INSERT INTO clients (
         id, tenant_id, name, email, phone, address, city, country, kra_pin, is_active, created_at, updated_at
       ) VALUES (
         gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, 'Kenya', $7, TRUE, NOW(), NOW()
       ) RETURNING id`,
      [tenantId, data.name, data.email, data.phone, data.address, data.city, data.kraPin]
    );
    return inserted.rows[0]?.id || null;
  }

  static async findProjectIdForTenant(
    projectId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<string | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id FROM projects WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [projectId, tenantId]
    );
    return res.rows[0]?.id || null;
  }

  static async countProjectsByTenant(tenantId: string, client?: PoolClient): Promise<number> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT COUNT(*)::int AS cnt FROM projects WHERE tenant_id = $1`,
      [tenantId]
    );
    return res.rows[0]?.cnt || 0;
  }

  static async createQuickProject(
    tenantId: string,
    clientId: string | null,
    name: string,
    code: string,
    client?: PoolClient
  ): Promise<string | null> {
    const runner = client ? client.query.bind(client) : query;
    const inserted = await runner(
      `INSERT INTO projects (
         id, tenant_id, client_id, name, code, status, created_at, updated_at
       ) VALUES (
         gen_random_uuid()::text, $1, $2, $3, $4, 'IN_PROGRESS', NOW(), NOW()
       ) RETURNING id`,
      [tenantId, clientId, name, code]
    );
    return inserted.rows[0]?.id || null;
  }

  static async findDocPaymentMeta(
    docType: DocUnlockType,
    docId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<{ id: string; doc_payment_status: string; requires_doc_payment: boolean } | null> {
    const { table } = resolveDocTable(docType);
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT id, doc_payment_status, requires_doc_payment FROM ${table} WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [docId, tenantId]
    );
    return res.rows[0] || null;
  }

  static async recordPendingUnlockPaymentTx(params: {
    tenantId: string;
    userId: string | null;
    docType: DocUnlockType;
    docId: string;
    docNumber: string;
    amount: number;
    phoneNumber: string;
    checkoutRequestId: string;
    /** Platform SMS charges included in `amount` (pay-per-document tenants). */
    smsChargesAmount?: number;
  }): Promise<void> {
    const { table } = resolveDocTable(params.docType);
    const hasSms = (params.smsChargesAmount || 0) > 0;
    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO document_unlock_payments (
           id, tenant_id, user_id, doc_type, doc_id, doc_number,
           amount, phone_number, checkout_request_id, payment_method, status, created_at, updated_at${hasSms ? ', sms_charges_amount' : ''}
         ) VALUES (
           gen_random_uuid()::text, $1, $2, $3, $4, $5,
           $6, $7, $8, 'MPESA_STK', 'PENDING', NOW(), NOW()${hasSms ? ', $9' : ''}
         )`,
        [
          params.tenantId,
          params.userId,
          params.docType,
          params.docId,
          params.docNumber,
          params.amount,
          params.phoneNumber,
          params.checkoutRequestId,
          ...(hasSms ? [params.smsChargesAmount] : []),
        ]
      );

      await client.query(
        `UPDATE ${table}
         SET requires_doc_payment = TRUE,
             doc_payment_status = CASE WHEN doc_payment_status = 'PAID' THEN 'PAID' ELSE 'PENDING' END,
             doc_payment_amount = $1,
             doc_payment_checkout_id = $2,
             doc_payment_phone = $3,
             updated_at = NOW()
         WHERE id = $4 AND tenant_id = $5`,
        [params.amount, params.checkoutRequestId, params.phoneNumber, params.docId, params.tenantId]
      );
    });
  }

  static async markDocumentUnlockedTx(params: {
    docType: DocUnlockType;
    docId: string;
    tenantId?: string;
    cleanRef: string;
    phoneNumber?: string | null;
    checkoutRequestId?: string | null;
    amount?: number | null;
  }): Promise<boolean> {
    const { table } = resolveDocTable(params.docType);
    return withTransaction(async (client) => {
      const updateSql = params.tenantId
        ? `UPDATE ${table}
           SET doc_payment_status = 'PAID',
               doc_payment_ref = $1,
               doc_payment_phone = COALESCE($2, doc_payment_phone),
               doc_payment_amount = COALESCE($3, doc_payment_amount),
               doc_paid_at = NOW(),
               updated_at = NOW()
           WHERE id = $4 AND tenant_id = $5
           RETURNING id`
        : `UPDATE ${table}
           SET doc_payment_status = 'PAID',
               doc_payment_ref = $1,
               doc_payment_phone = COALESCE($2, doc_payment_phone),
               doc_payment_amount = COALESCE($3, doc_payment_amount),
               doc_paid_at = NOW(),
               updated_at = NOW()
           WHERE id = $4
           RETURNING id`;

      const updateVals = params.tenantId
        ? [params.cleanRef, params.phoneNumber || null, params.amount ?? null, params.docId, params.tenantId]
        : [params.cleanRef, params.phoneNumber || null, params.amount ?? null, params.docId];

      const res = await client.query(updateSql, updateVals);
      if (res.rows.length === 0) return false;

      if (params.checkoutRequestId) {
        await client.query(
          `UPDATE document_unlock_payments
           SET status = 'COMPLETED', mpesa_receipt_number = $1, paid_at = NOW(), updated_at = NOW()
           WHERE checkout_request_id = $2`,
          [params.cleanRef, params.checkoutRequestId]
        );
      } else {
        await client.query(
          `UPDATE document_unlock_payments
           SET status = 'COMPLETED', mpesa_receipt_number = $1, paid_at = NOW(), updated_at = NOW()
           WHERE doc_type = $2 AND doc_id = $3 AND status = 'PENDING'`,
          [params.cleanRef, params.docType, params.docId]
        );
      }
      return true;
    });
  }

  static async findDocUnlockStatusRow(
    docType: DocUnlockType,
    docId: string,
    tenantId: string,
    client?: PoolClient
  ): Promise<any | null> {
    const { table } = resolveDocTable(docType);
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT doc_payment_status, doc_payment_ref, doc_payment_checkout_id, doc_payment_amount, doc_payment_phone
       FROM ${table} WHERE id = $1 AND tenant_id = $2 LIMIT 1`,
      [docId, tenantId]
    );
    return res.rows[0] || null;
  }

  static async findPendingByCheckoutRequestId(
    checkoutRequestId: string,
    client?: PoolClient
  ): Promise<any | null> {
    const runner = client ? client.query.bind(client) : query;
    const res = await runner(
      `SELECT * FROM document_unlock_payments WHERE checkout_request_id = $1 LIMIT 1`,
      [checkoutRequestId]
    );
    return res.rows[0] || null;
  }

  static async markUnlockPaymentFailed(checkoutRequestId: string, client?: PoolClient): Promise<void> {
    const runner = client ? client.query.bind(client) : query;
    await runner(
      `UPDATE document_unlock_payments SET status = 'FAILED', updated_at = NOW() WHERE checkout_request_id = $1`,
      [checkoutRequestId]
    );
  }
}

export default DocUnlockModel;
