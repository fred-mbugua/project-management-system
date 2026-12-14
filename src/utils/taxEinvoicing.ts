// ═════════════════════════════════════════════════
// Tax-authority e-invoicing gate
// A verification block (KRA signature + QR) is only shown for invoices
// the tax authority has accepted, from tenants whose connection is ACTIVE.
// ═════════════════════════════════════════════════

import QRCode from 'qrcode';

export const TAX_EINVOICING_ACTIVE = 'ACTIVE';

/** True when the tenant (or a row carrying tenant_tax_einvoicing_status) is activated. */
export function isTaxEinvoicingActive(source: unknown): boolean {
  if (!source || typeof source !== 'object') return false;
  const s = source as Record<string, unknown>;
  const status = s.taxEinvoicingStatus ?? s.tax_einvoicing_status ?? s.tenant_tax_einvoicing_status;
  return String(status || '').toUpperCase() === TAX_EINVOICING_ACTIVE;
}

/** SQL for invoice queries joined to tenants as `t`. Safe before the eTIMS migration has run. */
export const TENANT_EINVOICING_STATUS_SQL =
  `(to_jsonb(t) ->> 'tax_einvoicing_status') AS tenant_tax_einvoicing_status, ` +
  `(to_jsonb(t) ->> 'etims_sdc_id') AS tenant_etims_sdc_id`;

export interface EtimsVerificationBlock {
  signature: string;
  receiptNo: string | null;
  controlUnit: string | null;
  internalData: string | null;
  signedAt: string | null;
  verifyUrl: string | null;
  qrDataUrl: string | null;
}

/** yyyyMMddHHmmss → "14 Dec 2026, 09:35" */
function formatSdcDateTime(raw: unknown): string | null {
  const s = String(raw || '');
  if (!/^\d{14}$/.test(s)) return s || null;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${s.slice(6, 8)} ${months[Number(s.slice(4, 6)) - 1] || s.slice(4, 6)} ${s.slice(0, 4)}, ${s.slice(8, 10)}:${s.slice(10, 12)}`;
}

/** Display data for an accepted invoice, or null when nothing may be shown. */
export async function buildEtimsBlock(invoice: any): Promise<EtimsVerificationBlock | null> {
  if (!invoice || !isTaxEinvoicingActive(invoice)) return null;
  if (invoice.etims_status !== 'SENT' || !invoice.etims_verification_hash) return null;

  const verifyUrl = invoice.etims_qr_payload ? String(invoice.etims_qr_payload) : null;
  let qrDataUrl: string | null = null;
  if (verifyUrl) {
    try {
      qrDataUrl = await QRCode.toDataURL(verifyUrl, { margin: 0, width: 180, errorCorrectionLevel: 'M' });
    } catch {
      qrDataUrl = null;
    }
  }
  return {
    signature: String(invoice.etims_verification_hash),
    receiptNo: invoice.etims_receipt_no != null ? String(invoice.etims_receipt_no) : null,
    controlUnit: invoice.tenant_etims_sdc_id ? String(invoice.tenant_etims_sdc_id) : null,
    internalData: invoice.etims_internal_data ? String(invoice.etims_internal_data) : null,
    signedAt: formatSdcDateTime(invoice.etims_sdc_datetime),
    verifyUrl,
    qrDataUrl,
  };
}
