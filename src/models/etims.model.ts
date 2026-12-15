// ══════════════════════════════════════════════════════════════════════
// eTIMS Model - Raw PostgreSQL Queries
// KRA eTIMS device activation state on tenants, and per-invoice
// transmission state (claiming, numbering, results, retry queue).
// ══════════════════════════════════════════════════════════════════════

import { query, withTransaction } from '../config/database';

export class EtimsModel {
  static async findTenant(tenantId: string): Promise<any | null> {
    const res = await query(`SELECT * FROM tenants WHERE id = $1`, [tenantId]);
    return res.rows[0] || null;
  }

  static async markActivationPending(
    tenantId: string,
    data: { environment: string; branchId: string; deviceSerial: string; itemClassCode: string }
  ): Promise<void> {
    await query(
      `UPDATE tenants SET tax_einvoicing_status = 'PENDING', etims_environment = $2, etims_branch_id = $3,
         etims_device_serial = $4, etims_item_class_code = $5, etims_last_error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [tenantId, data.environment, data.branchId, data.deviceSerial, data.itemClassCode]
    );
  }

  static async markActivated(
    tenantId: string,
    data: { encryptedCmcKey: string | null; sdcId: string | null; mrcNo: string | null }
  ): Promise<void> {
    await query(
      `UPDATE tenants SET tax_einvoicing_status = 'ACTIVE', tax_einvoicing_activated_at = NOW(),
         etims_cmc_key = $2, etims_sdc_id = $3, etims_mrc_no = $4, etims_registered_items = '{}'::jsonb,
         etims_last_error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [tenantId, data.encryptedCmcKey, data.sdcId, data.mrcNo]
    );
  }

  static async markDisconnected(tenantId: string): Promise<void> {
    await query(
      `UPDATE tenants SET tax_einvoicing_status = 'NOT_CONFIGURED', tax_einvoicing_activated_at = NULL,
         etims_cmc_key = NULL, etims_sdc_id = NULL, etims_mrc_no = NULL, etims_last_error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [tenantId]
    );
  }

  static async markActivationFailed(tenantId: string, message: string): Promise<void> {
    await query(
      `UPDATE tenants SET tax_einvoicing_status = 'FAILED', etims_cmc_key = NULL, etims_last_error = $2, updated_at = NOW() WHERE id = $1`,
      [tenantId, message]
    );
  }

  static async saveRegisteredItems(tenantId: string, registered: Record<string, string>): Promise<void> {
    await query(`UPDATE tenants SET etims_registered_items = $2::jsonb WHERE id = $1`, [tenantId, JSON.stringify(registered)]);
  }

  /** Claims an invoice for sending; false if another worker has it or it is already done. */
  static async claimInvoice(invoiceId: string): Promise<boolean> {
    const res = await query(
      `UPDATE invoices SET etims_status = 'SENDING', etims_last_attempt_at = NOW(), etims_attempts = etims_attempts + 1
       WHERE id = $1 AND (etims_status IS NULL OR etims_status IN ('PENDING', 'FAILED'))
       RETURNING id`,
      [invoiceId]
    );
    return (res.rowCount || 0) > 0;
  }

  static async markInvoiceFailed(invoiceId: string, status: 'FAILED' | 'SKIPPED', message: string): Promise<void> {
    await query(`UPDATE invoices SET etims_status = $2, etims_error = $3 WHERE id = $1`, [invoiceId, status, message]);
  }

  /** Allocates the next sequential KRA invoice number once per invoice; retries reuse it. */
  static async allocateInvoiceNo(invoiceId: string, tenantId: string): Promise<number> {
    return withTransaction(async (client) => {
      const existing = await client.query(`SELECT etims_invoice_no FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
      if (existing.rows[0]?.etims_invoice_no) return Number(existing.rows[0].etims_invoice_no);
      const seq = await client.query(
        `UPDATE tenants SET etims_next_invoice_no = etims_next_invoice_no + 1 WHERE id = $1 RETURNING etims_next_invoice_no - 1 AS no`,
        [tenantId]
      );
      const no = Number(seq.rows[0].no);
      await client.query(`UPDATE invoices SET etims_invoice_no = $2 WHERE id = $1`, [invoiceId, no]);
      return no;
    });
  }

  static async findInvoiceWithClient(invoiceId: string): Promise<any | null> {
    const res = await query(
      `SELECT i.*, c.name AS client_name FROM invoices i LEFT JOIN clients c ON c.id = i.client_id WHERE i.id = $1`,
      [invoiceId]
    );
    return res.rows[0] || null;
  }

  static async findInvoiceItems(invoiceId: string): Promise<any[]> {
    const res = await query(`SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY sort_order ASC, id ASC`, [invoiceId]);
    return res.rows;
  }

  static async markInvoiceSent(
    invoiceId: string,
    data: {
      receiptNo: number;
      internalData: string | null;
      signature: string;
      verifyUrl: string;
      sdcDateTime: string | null;
    }
  ): Promise<void> {
    await query(
      `UPDATE invoices SET etims_status = 'SENT', etims_error = NULL, etims_submitted_at = NOW(),
         etims_receipt_no = $2, etims_internal_data = $3, etims_verification_hash = $4, etims_qr_payload = $5,
         etims_sdc_datetime = $6
       WHERE id = $1`,
      [invoiceId, data.receiptNo, data.internalData, data.signature, data.verifyUrl, data.sdcDateTime]
    );
  }

  /** Release invoices stuck mid-send (the process restarted during a request). */
  static async releaseStuckInvoices(): Promise<void> {
    await query(`UPDATE invoices SET etims_status = 'FAILED', etims_error = COALESCE(etims_error, 'Interrupted while sending; will retry.')
                 WHERE etims_status = 'SENDING' AND etims_last_attempt_at < NOW() - INTERVAL '10 minutes'`);
  }

  /** Invoices issued since activation that KRA has not accepted yet and are due for a (re)try. */
  static async findQueuedInvoiceIds(maxAttempts: number, limit: number): Promise<string[]> {
    const res = await query(
      `SELECT i.id FROM invoices i
         JOIN tenants t ON t.id = i.tenant_id
        WHERE t.tax_einvoicing_status = 'ACTIVE'
          AND i.created_at >= t.tax_einvoicing_activated_at
          AND i.status NOT IN ('DRAFT', 'CANCELLED', 'VOID')
          AND (i.etims_status IS NULL OR i.etims_status = 'PENDING'
               OR (i.etims_status = 'FAILED' AND i.etims_attempts < $1
                   AND (i.etims_last_attempt_at IS NULL OR i.etims_last_attempt_at < NOW() - (INTERVAL '5 minutes' * i.etims_attempts))))
        ORDER BY i.created_at ASC
        LIMIT $2`,
      [maxAttempts, limit]
    );
    return res.rows.map((r: any) => r.id);
  }
}
