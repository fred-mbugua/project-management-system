// ══════════════════════════════════════════════════════════════════════
// eTIMS Service: tenant activation and invoice transmission
//
// Lifecycle
//   1. Tenant enters KRA PIN (Tax ID), branch ID, device serial and the
//      item classification code in Settings → Tax, then validates.
//   2. activate() initialises the OSCU device with KRA. On success the
//      communication key is stored encrypted and the tenant becomes ACTIVE.
//   3. Invoices issued after activation are transmitted to KRA (right away
//      and by a 5-minute sweeper). Only an accepted invoice receives the
//      KRA receipt signature, verification URL and QR.
// ══════════════════════════════════════════════════════════════════════

import cron from 'node-cron';
import { PoolClient } from 'pg';
import { query, withTransaction } from '../config/database';
import { encryptSecret, decryptSecret } from '../utils/crypto';
import { calculateLineItem, normalizePricingMode } from '../utils/taxCalculator';
import { TaxType } from '../models/types';
import logger from '../utils/logger';
import {
  EtimsClient,
  EtimsCredentials,
  EtimsEnvironment,
  EtimsTaxCode,
  ETIMS_CODES,
  ETIMS_TAX_RATES,
  etimsDate,
  etimsDateTime,
  etimsVerificationUrl,
} from './etims/etimsClient';

const etimsLogger = logger.child('EtimsService');

const KRA_PIN_PATTERN = /^[AP]\d{9}[A-Z]$/i;
/** Placeholder the invoice form stores when a client has no PIN; never a real taxpayer. */
const PLACEHOLDER_PINS = new Set(['P000000000X', 'A000000000X']);
const isRealPin = (pin: unknown) => KRA_PIN_PATTERN.test(String(pin || '')) && !PLACEHOLDER_PINS.has(String(pin).toUpperCase());
const MAX_ATTEMPTS = 6;

export interface EtimsActivationInput {
  environment?: string;
  branchId?: string;
  deviceSerial?: string;
  itemClassCode?: string;
}

export interface EtimsOutcome {
  success: boolean;
  message: string;
  status?: string;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normalizeEnvironment(value: unknown): EtimsEnvironment {
  return String(value || '').toLowerCase() === 'production' ? 'production' : 'sandbox';
}

/** Map the app's tax types to KRA tax categories. Returns null when eTIMS has no matching category. */
export function etimsTaxCode(taxType: string, rate: number): EtimsTaxCode | null {
  switch (taxType) {
    case TaxType.VAT_16: return 'B';
    case TaxType.EXEMPT: return 'A';
    case TaxType.ZERO_RATED: return 'C';
    case TaxType.NON_VAT: return 'D';
    default:
      if (rate === 16) return 'B';
      if (rate === 8) return 'E';
      if (rate === 0) return 'D';
      return null;
  }
}

async function loadTenant(tenantId: string, client?: PoolClient) {
  const runner = client ? client.query.bind(client) : query;
  const res = await runner(`SELECT * FROM tenants WHERE id = $1`, [tenantId]);
  return res.rows[0] || null;
}

function credentialsFor(tenant: any): EtimsCredentials {
  return {
    environment: normalizeEnvironment(tenant.etims_environment),
    tin: String(tenant.kra_pin || '').trim().toUpperCase(),
    branchId: String(tenant.etims_branch_id || '00').trim(),
    cmcKey: decryptSecret(tenant.etims_cmc_key),
  };
}

function itemCodeFor(seq: number): string {
  return `${ETIMS_CODES.originCountry}${ETIMS_CODES.itemTypeService}${ETIMS_CODES.packagingUnit}${ETIMS_CODES.quantityUnit}${String(seq).padStart(7, '0')}`;
}

export class EtimsService {
  private static cronStarted = false;

  // ── Activation ──────────────────────────────────────────────────────

  static async activate(tenantId: string, input: EtimsActivationInput): Promise<EtimsOutcome> {
    const tenant = await loadTenant(tenantId);
    if (!tenant) return { success: false, message: 'Workspace not found.' };

    const tin = String(tenant.kra_pin || '').trim().toUpperCase();
    const environment = normalizeEnvironment(input.environment);
    const branchId = String(input.branchId || '00').trim();
    const deviceSerial = String(input.deviceSerial || '').trim();
    const itemClassCode = String(input.itemClassCode || '').trim();

    if (!isRealPin(tin)) {
      return { success: false, message: 'Save a valid KRA PIN as your Tax ID first (format A123456789Z).' };
    }
    if (!/^\d{2}$/.test(branchId)) return { success: false, message: 'Branch ID is two digits, e.g. 00 for the head office.' };
    if (!deviceSerial) return { success: false, message: 'Enter the device serial number KRA issued for your OSCU.' };
    if (!/^\d{8,10}$/.test(itemClassCode)) {
      return { success: false, message: 'Enter the item classification code from KRA’s list (8–10 digits).' };
    }

    await query(
      `UPDATE tenants SET tax_einvoicing_status = 'PENDING', etims_environment = $2, etims_branch_id = $3,
         etims_device_serial = $4, etims_item_class_code = $5, etims_last_error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [tenantId, environment, branchId, deviceSerial, itemClassCode]
    );

    const creds: EtimsCredentials = { environment, tin, branchId };
    const init = await EtimsClient.initialize(creds, deviceSerial);
    const info = init.data?.info || {};

    if (!init.ok || !info.cmcKey) {
      const message = init.ok
        ? 'KRA accepted the request but returned no communication key.'
        : `KRA rejected the device: ${init.resultMsg} (code ${init.resultCd}).`;
      await this.markFailed(tenantId, message);
      return { success: false, message, status: 'FAILED' };
    }

    await query(
      `UPDATE tenants SET tax_einvoicing_status = 'ACTIVE', tax_einvoicing_activated_at = NOW(),
         etims_cmc_key = $2, etims_sdc_id = $3, etims_mrc_no = $4, etims_registered_items = '{}'::jsonb,
         etims_last_error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [tenantId, encryptSecret(info.cmcKey), info.sdcId || null, info.mrcNo || null]
    );

    etimsLogger.info('eTIMS activated', { tenantId, environment, branchId, sdcId: info.sdcId });
    return {
      success: true,
      status: 'ACTIVE',
      message: `Connected to KRA eTIMS (${environment})${info.sdcId ? `, control unit ${info.sdcId}` : ''}. New invoices will be sent to KRA.`,
    };
  }

  static async disconnect(tenantId: string): Promise<EtimsOutcome> {
    await query(
      `UPDATE tenants SET tax_einvoicing_status = 'NOT_CONFIGURED', tax_einvoicing_activated_at = NULL,
         etims_cmc_key = NULL, etims_sdc_id = NULL, etims_mrc_no = NULL, etims_last_error = NULL, updated_at = NOW()
       WHERE id = $1`,
      [tenantId]
    );
    return { success: true, status: 'NOT_CONFIGURED', message: 'eTIMS disconnected. New invoices will not be sent to KRA.' };
  }

  private static async markFailed(tenantId: string, message: string): Promise<void> {
    await query(
      `UPDATE tenants SET tax_einvoicing_status = 'FAILED', etims_cmc_key = NULL, etims_last_error = $2, updated_at = NOW() WHERE id = $1`,
      [tenantId, message.slice(0, 1000)]
    );
  }

  // ── Item registration ───────────────────────────────────────────────

  /** One generic service item per tax category, registered with KRA on first use. */
  private static async ensureItem(tenant: any, creds: EtimsCredentials, taxCode: EtimsTaxCode): Promise<{ ok: boolean; itemCode?: string; message?: string }> {
    const registered = (tenant.etims_registered_items && typeof tenant.etims_registered_items === 'object')
      ? tenant.etims_registered_items as Record<string, string>
      : {};
    if (registered[taxCode]) return { ok: true, itemCode: registered[taxCode] };

    const seq = Object.keys(registered).length + 1;
    const itemCode = itemCodeFor(seq);
    const res = await EtimsClient.saveItem(creds, {
      itemCd: itemCode,
      itemClsCd: tenant.etims_item_class_code,
      itemTyCd: ETIMS_CODES.itemTypeService,
      itemNm: `Professional services (${taxCode})`,
      itemStdNm: null,
      orgnNatCd: ETIMS_CODES.originCountry,
      pkgUnitCd: ETIMS_CODES.packagingUnit,
      qtyUnitCd: ETIMS_CODES.quantityUnit,
      taxTyCd: taxCode,
      btchNo: null,
      bcd: null,
      dftPrc: 0,
      addInfo: null,
      sftyQty: null,
      isrcAplcbYn: 'N',
      useYn: 'Y',
      regrId: 'system',
      regrNm: 'system',
      modrId: 'system',
      modrNm: 'system',
    });
    if (!res.ok) return { ok: false, message: `KRA rejected the item registration: ${res.resultMsg} (code ${res.resultCd}).` };

    registered[taxCode] = itemCode;
    tenant.etims_registered_items = registered;
    await query(`UPDATE tenants SET etims_registered_items = $2::jsonb WHERE id = $1`, [tenant.id, JSON.stringify(registered)]);
    return { ok: true, itemCode };
  }

  // ── Invoice transmission ────────────────────────────────────────────

  /** Claims an invoice for sending; returns false if another worker has it or it is already done. */
  private static async claim(invoiceId: string): Promise<boolean> {
    const res = await query(
      `UPDATE invoices SET etims_status = 'SENDING', etims_last_attempt_at = NOW(), etims_attempts = etims_attempts + 1
       WHERE id = $1 AND (etims_status IS NULL OR etims_status IN ('PENDING', 'FAILED'))
       RETURNING id`,
      [invoiceId]
    );
    return (res.rowCount || 0) > 0;
  }

  private static async fail(invoiceId: string, message: string, finalStatus: 'FAILED' | 'SKIPPED' = 'FAILED'): Promise<EtimsOutcome> {
    await query(`UPDATE invoices SET etims_status = $2, etims_error = $3 WHERE id = $1`, [invoiceId, finalStatus, message.slice(0, 1000)]);
    return { success: false, status: finalStatus, message };
  }

  /** Allocates the next sequential KRA invoice number once per invoice; retries reuse it. */
  private static async allocateInvoiceNo(invoiceId: string, tenantId: string): Promise<number> {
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

  static async submitInvoice(invoiceId: string): Promise<EtimsOutcome> {
    const invRes = await query(
      `SELECT i.*, c.name AS client_name FROM invoices i LEFT JOIN clients c ON c.id = i.client_id WHERE i.id = $1`,
      [invoiceId]
    );
    const invoice = invRes.rows[0];
    if (!invoice) return { success: false, message: 'Invoice not found.' };
    if (invoice.etims_status === 'SENT') return { success: true, status: 'SENT', message: 'Already accepted by KRA.' };

    const tenant = await loadTenant(invoice.tenant_id);
    if (!tenant || tenant.tax_einvoicing_status !== 'ACTIVE') {
      return { success: false, message: 'eTIMS is not active for this workspace.' };
    }
    if (!(await this.claim(invoiceId))) {
      return { success: false, message: 'This invoice is already being sent to KRA.' };
    }

    const currency = String(invoice.currency || 'KES').toUpperCase();
    if (currency !== 'KES') {
      return this.fail(invoiceId, `eTIMS accepts KES invoices only; this invoice is in ${currency}.`, 'SKIPPED');
    }

    const creds = credentialsFor(tenant);
    const itemsRes = await query(`SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY sort_order ASC, id ASC`, [invoiceId]);
    if (!itemsRes.rows.length) return this.fail(invoiceId, 'Invoice has no line items.', 'SKIPPED');

    const pricingMode = normalizePricingMode(invoice.pricing_mode);
    const buckets: Record<EtimsTaxCode, { taxable: number; tax: number }> = {
      A: { taxable: 0, tax: 0 }, B: { taxable: 0, tax: 0 }, C: { taxable: 0, tax: 0 }, D: { taxable: 0, tax: 0 }, E: { taxable: 0, tax: 0 },
    };
    const itemList: Record<string, unknown>[] = [];

    for (const [index, row] of itemsRes.rows.entries()) {
      const line = calculateLineItem({
        description: row.description,
        quantity: Number(row.quantity),
        unitPrice: Number(row.unit_price),
        discountPercent: Number(row.discount_percent || 0),
        taxType: row.tax_type as TaxType,
        taxRate: Number(row.tax_rate),
        pricingMode,
      });
      const code = etimsTaxCode(row.tax_type, Number(line.taxRate));
      if (!code) {
        return this.fail(invoiceId, `Line ${index + 1} uses a tax type eTIMS has no category for (${row.tax_type}).`, 'SKIPPED');
      }
      const item = await this.ensureItem(tenant, creds, code);
      if (!item.ok) return this.fail(invoiceId, item.message || 'Item registration failed.');

      const qty = Number(row.quantity);
      const price = Number(row.unit_price);
      const supplyAmount = round2(qty * price);
      const taxable = round2(line.taxableAmount);
      const tax = round2(line.taxAmount);
      const total = round2(taxable + tax);
      buckets[code].taxable = round2(buckets[code].taxable + taxable);
      buckets[code].tax = round2(buckets[code].tax + tax);

      itemList.push({
        itemSeq: index + 1,
        itemCd: item.itemCode,
        itemClsCd: tenant.etims_item_class_code,
        itemNm: String(row.description || 'Service').slice(0, 200),
        bcd: null,
        pkgUnitCd: ETIMS_CODES.packagingUnit,
        pkg: 1,
        qtyUnitCd: ETIMS_CODES.quantityUnit,
        qty,
        prc: price,
        splyAmt: supplyAmount,
        dcRt: Number(row.discount_percent || 0),
        dcAmt: round2(supplyAmount * (Number(row.discount_percent || 0) / 100)),
        isrccCd: null, isrccNm: null, isrcRt: null, isrcAmt: null,
        taxTyCd: code,
        taxblAmt: taxable,
        taxAmt: tax,
        totAmt: total,
      });
    }

    const totTaxblAmt = round2(Object.values(buckets).reduce((s, b) => s + b.taxable, 0));
    const totTaxAmt = round2(Object.values(buckets).reduce((s, b) => s + b.tax, 0));
    const invcNo = await this.allocateInvoiceNo(invoiceId, tenant.id);
    const now = new Date();
    const custTin = isRealPin(invoice.client_kra_pin) ? String(invoice.client_kra_pin).toUpperCase() : null;

    const sale = {
      invcNo,
      orgInvcNo: 0,
      trdInvcNo: String(invoice.invoice_number).slice(0, 50),
      custTin,
      custNm: invoice.client_name ? String(invoice.client_name).slice(0, 60) : null,
      salesTyCd: ETIMS_CODES.salesType,
      rcptTyCd: ETIMS_CODES.receiptTypeSale,
      pmtTyCd: ETIMS_CODES.paymentType,
      salesSttsCd: ETIMS_CODES.salesStatusApproved,
      cfmDt: etimsDateTime(now),
      salesDt: etimsDate(invoice.issue_date ? new Date(invoice.issue_date) : now),
      stockRlsDt: null,
      cnclReqDt: null, cnclDt: null, rfdDt: null, rfdRsnCd: null,
      totItemCnt: itemList.length,
      taxblAmtA: buckets.A.taxable, taxblAmtB: buckets.B.taxable, taxblAmtC: buckets.C.taxable, taxblAmtD: buckets.D.taxable, taxblAmtE: buckets.E.taxable,
      taxRtA: ETIMS_TAX_RATES.A, taxRtB: ETIMS_TAX_RATES.B, taxRtC: ETIMS_TAX_RATES.C, taxRtD: ETIMS_TAX_RATES.D, taxRtE: ETIMS_TAX_RATES.E,
      taxAmtA: buckets.A.tax, taxAmtB: buckets.B.tax, taxAmtC: buckets.C.tax, taxAmtD: buckets.D.tax, taxAmtE: buckets.E.tax,
      totTaxblAmt,
      totTaxAmt,
      totAmt: round2(totTaxblAmt + totTaxAmt),
      prchrAcptcYn: 'N',
      remark: null,
      regrId: 'system', regrNm: 'system', modrId: 'system', modrNm: 'system',
      receipt: {
        custTin,
        custMblNo: null,
        rptNo: null,
        trdeNm: tenant.name ? String(tenant.name).slice(0, 60) : null,
        adrs: tenant.address ? String(tenant.address).slice(0, 200) : null,
        topMsg: null,
        btmMsg: null,
        prchrAcptcYn: 'N',
      },
      itemList,
    };

    const res = await EtimsClient.saveSale(creds, sale);
    if (!res.ok || !res.data?.rcptSign) {
      const message = res.ok
        ? 'KRA accepted the request but returned no receipt signature.'
        : `KRA rejected the invoice: ${res.resultMsg} (code ${res.resultCd}).`;
      etimsLogger.warn('eTIMS sale rejected', { invoiceId, resultCd: res.resultCd, transient: res.transient });
      return this.fail(invoiceId, message);
    }

    const receiptNo = Number(res.data.totRcptNo ?? res.data.curRcptNo ?? invcNo);
    const verifyUrl = etimsVerificationUrl(creds.environment, creds.tin, creds.branchId, res.data.rcptSign);
    await query(
      `UPDATE invoices SET etims_status = 'SENT', etims_error = NULL, etims_submitted_at = NOW(),
         etims_receipt_no = $2, etims_internal_data = $3, etims_verification_hash = $4, etims_qr_payload = $5,
         etims_sdc_datetime = $6
       WHERE id = $1`,
      [invoiceId, receiptNo, res.data.intrlData || null, res.data.rcptSign, verifyUrl, res.data.sdcDateTime || null]
    );
    etimsLogger.info('Invoice accepted by KRA eTIMS', { invoiceId, invcNo, receiptNo });
    return { success: true, status: 'SENT', message: `Accepted by KRA (receipt ${receiptNo}).` };
  }

  /** Fire-and-forget submission right after an invoice is created. */
  static submitInBackground(invoiceId: string): void {
    setImmediate(() => {
      this.submitInvoice(invoiceId).catch((err) => etimsLogger.error('Background eTIMS submission crashed', { invoiceId, error: err?.message }));
    });
  }

  /** Sends invoices issued since activation that KRA has not accepted yet. */
  static async runQueue(limit = 25): Promise<number> {
    // Release invoices stuck mid-send (process restarted during a request)
    await query(`UPDATE invoices SET etims_status = 'FAILED', etims_error = COALESCE(etims_error, 'Interrupted while sending; will retry.')
                 WHERE etims_status = 'SENDING' AND etims_last_attempt_at < NOW() - INTERVAL '10 minutes'`);

    const due = await query(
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
      [MAX_ATTEMPTS, limit]
    );

    let sent = 0;
    for (const row of due.rows) {
      const outcome = await this.submitInvoice(row.id);
      if (outcome.success) sent += 1;
    }
    return sent;
  }

  static startScheduler(): void {
    if (this.cronStarted) return;
    cron.schedule('*/5 * * * *', async () => {
      try {
        const sent = await this.runQueue();
        if (sent > 0) etimsLogger.info('eTIMS queue run', { sent });
      } catch (err: any) {
        // Before the migration runs the eTIMS columns are absent; stay quiet until then.
        if (!/column .* does not exist/i.test(String(err?.message))) {
          etimsLogger.error('eTIMS queue run failed', { error: err?.message });
        }
      }
    });
    this.cronStarted = true;
  }
}

export default EtimsService;
