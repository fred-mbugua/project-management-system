// ══════════════════════════════════════════════════════════════════════
// Safaricom M-Pesa Daraja STK Push Formatting Helpers
// Daraja enforces strict limits:
//   - AccountReference: max 12 alphanumeric characters
//   - TransactionDesc:  max 13 characters
// Standard invoice numbers like "INV-2026-0009" are 13 chars with hyphens;
// naive `.substring(0, 12)` drops the trailing digit ("INV-2026-000").
// ══════════════════════════════════════════════════════════════════════

const MAX_ACCOUNT_REFERENCE_LEN = 12;
const MAX_TRANSACTION_DESC_LEN = 13;

/**
 * Formats an invoice number into a valid Daraja STK Push AccountReference
 * (<= 12 characters) without dropping trailing invoice sequence digits.
 *
 * Examples:
 *  - "INV-2026-0009"       -> "INV20260009"   (11 chars, complete)
 *  - "INV-2026-00009"      -> "INV202600009"  (12 chars, complete)
 *  - "INV-0009"            -> "INV-0009"      (8 chars, unchanged)
 *  - "SUB-INV-2026-482913" -> "SUB26482913"   (11 chars, keeps suffix digits)
 */
export function formatMpesaAccountReference(invoiceNumber: string): string {
  const raw = String(invoiceNumber || '').trim().toUpperCase();
  if (!raw) {
    return 'INVOICE';
  }

  // Already fits within 12 chars with safe characters
  if (raw.length <= MAX_ACCOUNT_REFERENCE_LEN && /^[A-Z0-9-]+$/.test(raw)) {
    return raw;
  }

  // Strip hyphens and any non-alphanumeric characters
  let compact = raw.replace(/[^A-Z0-9]/g, '');
  if (!compact) {
    return 'INVOICE';
  }
  if (compact.length <= MAX_ACCOUNT_REFERENCE_LEN) {
    return compact;
  }

  // Compact verbose subscription prefix if present (SUBINV -> SUB)
  compact = compact.replace(/^SUBINV/, 'SUB');
  if (compact.length <= MAX_ACCOUNT_REFERENCE_LEN) {
    return compact;
  }

  // Compact 4-digit year (20xx) to 2-digit year (xx) while preserving full suffix
  compact = compact.replace(/20(\d{2})/, '$1');
  if (compact.length <= MAX_ACCOUNT_REFERENCE_LEN) {
    return compact;
  }

  // Final fallback: keep leading prefix (up to 3 letters) + trailing unique digits
  const prefixMatch = compact.match(/^[A-Z]{1,3}/);
  const prefix = prefixMatch ? prefixMatch[0] : '';
  const tailLen = MAX_ACCOUNT_REFERENCE_LEN - prefix.length;
  return `${prefix}${compact.slice(-tailLen)}`;
}

/**
 * Formats an invoice number into a valid Daraja STK Push TransactionDesc
 * (<= 13 characters).
 */
export function formatMpesaTransactionDesc(invoiceNumber: string): string {
  const ref = formatMpesaAccountReference(invoiceNumber);
  const withPrefix = `Inv ${ref}`;
  if (withPrefix.length <= MAX_TRANSACTION_DESC_LEN) {
    return withPrefix;
  }
  return ref.slice(0, MAX_TRANSACTION_DESC_LEN);
}
