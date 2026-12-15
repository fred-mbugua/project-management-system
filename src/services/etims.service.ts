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

import { EtimsModel } from '../models/etims.model';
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

function loadTenant(tenantId: string) {
  return EtimsModel.findTenant(tenantId);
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

    await EtimsModel.markActivationPending(tenantId, { environment, branchId, deviceSerial, itemClassCode });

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

    await EtimsModel.markActivated(tenantId, {
      encryptedCmcKey: encryptSecret(info.cmcKey),
      sdcId: info.sdcId || null,
      mrcNo: info.mrcNo || null,
    });

    etimsLogger.info('eTIMS activated', { tenantId, environment, branchId, sdcId: info.sdcId });
    return {
      success: true,
      status: 'ACTIVE',
      message: `Connected to KRA eTIMS (${environment})${info.sdcId ? `, control unit ${info.sdcId}` : ''}. New invoices will be sent to KRA.`,
    };
  }

  static async disconnect(tenantId: string): Promise<EtimsOutcome> {
    await EtimsModel.markDisconnected(tenantId);
    return { success: true, status: 'NOT_CONFIGURED', message: 'eTIMS disconnected. New invoices will not be sent to KRA.' };
  }

  private static async markFailed(tenantId: string, message: string): Promise<void> {
    await EtimsModel.markActivationFailed(tenantId, message.slice(0, 1000));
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
    await EtimsModel.saveRegisteredItems(tenant.id, registered);
    return { ok: true, itemCode };
  }

  // ── Invoice transmission ────────────────────────────────────────────

  /** Claims an invoice for sending; returns false if another worker has it or it is already done. */
  private static async claim(invoiceId: string): Promise<boolean> {
    return EtimsModel.claimInvoice(invoiceId);
  }

  private static async fail(invoiceId: string, message: string, finalStatus: 'FAILED' | 'SKIPPED' = 'FAILED'): Promise<EtimsOutcome> {
    await EtimsModel.markInvoiceFailed(invoiceId, finalStatus, message.slice(0, 1000));
    return { success: false, status: finalStatus, message };
  }

  /** Allocates the next sequential KRA invoice number once per invoice; retries reuse it. */
  private static async allocateInvoiceNo(invoiceId: string, tenantId: string): Promise<number> {
    return EtimsModel.allocateInvoiceNo(invoiceId, tenantId);
  }

  static async submitInvoice(invoiceId: string): Promise<EtimsOutcome> {
    const invoice = await EtimsModel.findInvoiceWithClient(invoiceId);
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
    const items = await EtimsModel.findInvoiceItems(invoiceId);
    if (!items.length) return this.fail(invoiceId, 'Invoice has no line items.', 'SKIPPED');

    const pricingMode = normalizePricingMode(invoice.pricing_mode);
    const buckets: Record<EtimsTaxCode, { taxable: number; tax: number }> = {
      A: { taxable: 0, tax: 0 }, B: { taxable: 0, tax: 0 }, C: { taxable: 0, tax: 0 }, D: { taxable: 0, tax: 0 }, E: { taxable: 0, tax: 0 },
    };
    const itemList: Record<string, unknown>[] = [];

    for (const [index, row] of items.entries()) {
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
    await EtimsModel.markInvoiceSent(invoiceId, {
      receiptNo,
      internalData: res.data.intrlData || null,
      signature: res.data.rcptSign,
      verifyUrl,
      sdcDateTime: res.data.sdcDateTime || null,
    });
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
    await EtimsModel.releaseStuckInvoices();
    const dueIds = await EtimsModel.findQueuedInvoiceIds(MAX_ATTEMPTS, limit);

    let sent = 0;
    for (const id of dueIds) {
      const outcome = await this.submitInvoice(id);
      if (outcome.success) sent += 1;
    }
    return sent;
  }

  // Scheduling lives in the background worker (src/workers/scheduler.ts): every 5 minutes.
}

export default EtimsService;
