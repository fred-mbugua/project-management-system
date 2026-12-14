// ══════════════════════════════════════════════════════════════════════
// Tax Calculator Engine
// Supports: 16% VAT (Standard), Exempt (0%), Non-VAT (0%), Zero-Rated,
// WHT (3% & 5%), Custom — with Tax Exclusive & Tax Inclusive Pricing Modes
// Invoice Verification Hash Generation
// ══════════════════════════════════════════════════════════════════════

import crypto from 'crypto';
import { TaxPricingMode, TaxType } from '../models/types';

// ──────────────────────────────────────────────
// Tax Rate Mapping & Classification Metadata
// ──────────────────────────────────────────────

export const TAX_RATES: Record<TaxType, number> = {
  VAT_16: 16,
  ZERO_RATED: 0,
  EXEMPT: 0,
  NON_VAT: 0,
  WITHHOLDING_3: 3,
  WITHHOLDING_5: 5,
  CUSTOM: 0,
};

export const TAX_LABELS: Record<TaxType, string> = {
  VAT_16: '16% VAT',
  ZERO_RATED: 'Zero Rated (0%)',
  EXEMPT: 'Exempt (0%)',
  NON_VAT: 'Non-VAT (0%)',
  WITHHOLDING_3: 'WHT (3%)',
  WITHHOLDING_5: 'WHT (5%)',
  CUSTOM: 'Custom Tax',
};

export interface TaxClassificationOption {
  value: TaxType;
  label: string;
  shortLabel: string;
  rate: number;
  description: string;
}

export const TAX_CLASSIFICATION_OPTIONS: readonly TaxClassificationOption[] = [
  {
    value: TaxType.VAT_16,
    label: '16% VAT (Standard taxable rate)',
    shortLabel: '16% VAT',
    rate: 16,
    description: 'Standard Kenyan VAT taxable rate (16%).',
  },
  {
    value: TaxType.EXEMPT,
    label: 'Exempt (0% — tracked separately for reporting)',
    shortLabel: 'Exempt (0%)',
    rate: 0,
    description: '0% tax applied; tracked separately for tax reporting.',
  },
  {
    value: TaxType.NON_VAT,
    label: 'Non-VAT (0% — non-VAT registered / pass-through)',
    shortLabel: 'Non-VAT (0%)',
    rate: 0,
    description: '0% tax applied; used for non-VAT registered businesses or pass-through vendor costs.',
  },
] as const;

export const ALLOWED_DOCUMENT_TAX_TYPES = new Set<TaxType>([
  TaxType.VAT_16,
  TaxType.EXEMPT,
  TaxType.NON_VAT,
]);

/**
 * Strictly validate and normalize incoming tax classification values.
 * Supports legacy includeVat boolean and taxRate fallbacks for backwards compatibility.
 */
export function normalizeTaxClassification(
  rawTaxType: unknown,
  fallbackIncludeVat?: unknown,
  fallbackTaxRate?: unknown
): TaxType {
  if (typeof rawTaxType === 'string') {
    const upper = rawTaxType.trim().toUpperCase();
    if (upper === TaxType.VAT_16 || upper === 'VAT' || upper === '16') return TaxType.VAT_16;
    if (upper === TaxType.EXEMPT) return TaxType.EXEMPT;
    if (upper === TaxType.NON_VAT || upper === 'NONVAT' || upper === 'NON-VAT') return TaxType.NON_VAT;
    if (upper === TaxType.ZERO_RATED) return TaxType.EXEMPT;
  }

  if (fallbackIncludeVat !== undefined && fallbackIncludeVat !== null && String(fallbackIncludeVat).trim() !== '') {
    const isVat =
      fallbackIncludeVat === true ||
      fallbackIncludeVat === 'true' ||
      fallbackIncludeVat === 'on' ||
      fallbackIncludeVat === '1' ||
      fallbackIncludeVat === 1;
    return isVat ? TaxType.VAT_16 : TaxType.EXEMPT;
  }

  if (fallbackTaxRate !== undefined && fallbackTaxRate !== null && String(fallbackTaxRate).trim() !== '') {
    const numericRate = Number(fallbackTaxRate);
    if (Number.isFinite(numericRate)) {
      return numericRate > 0 ? TaxType.VAT_16 : TaxType.EXEMPT;
    }
  }

  return TaxType.VAT_16;
}

/**
 * Strictly validate and normalize pricing mode ('EXCLUSIVE' | 'INCLUSIVE').
 */
export function normalizePricingMode(rawMode: unknown): TaxPricingMode {
  if (typeof rawMode === 'string') {
    const upper = rawMode.trim().toUpperCase();
    if (upper === TaxPricingMode.INCLUSIVE || upper === 'TAX_INCLUSIVE') {
      return TaxPricingMode.INCLUSIVE;
    }
  }
  return TaxPricingMode.EXCLUSIVE;
}

/**
 * Return the effective percentage tax rate for a given TaxType.
 */
export function getTaxRateForType(taxType: TaxType, customRate?: number): number {
  if (taxType === TaxType.EXEMPT || taxType === TaxType.NON_VAT || taxType === TaxType.ZERO_RATED) {
    return 0;
  }
  if (taxType === TaxType.CUSTOM) {
    return customRate !== undefined && Number.isFinite(customRate) ? Math.max(0, Math.min(100, customRate)) : 0;
  }
  return TAX_RATES[taxType] ?? 0;
}

/**
 * Determine a tenant's default Tax Classification based on their VAT registration status.
 */
export function getTenantDefaultTaxType(tenant?: { vatRegistered?: boolean | null; defaultTaxType?: string | null } | null): TaxType {
  if (!tenant) return TaxType.VAT_16;
  if (tenant.vatRegistered === false) {
    return TaxType.NON_VAT;
  }
  if (tenant.defaultTaxType) {
    return normalizeTaxClassification(tenant.defaultTaxType);
  }
  return TaxType.VAT_16;
}

export interface DocumentTaxMeta {
  taxType: TaxType;
  pricingMode: TaxPricingMode;
  taxRate: number;
  isTaxableVat: boolean;
  isInclusive: boolean;
  shortLabel: string;
  classificationLabel: string;
  summaryLineLabel: string;
  pricingModeLabel: string;
  documentTitle: string;
}

/**
 * Resolve canonical tax display metadata for any invoice, quotation, or maintenance row.
 */
export function resolveDocumentTaxMeta(doc?: {
  tax_type?: string | null;
  taxType?: string | null;
  pricing_mode?: string | null;
  pricingMode?: string | null;
  include_vat?: boolean | null;
  includeVat?: boolean | null;
  tax_amount?: number | string | null;
  taxAmount?: number | string | null;
  tax_rate?: number | string | null;
  taxRate?: number | string | null;
} | null): DocumentTaxMeta {
  const rawType = doc?.tax_type ?? doc?.taxType;
  const rawMode = doc?.pricing_mode ?? doc?.pricingMode;
  const rawIncludeVat = doc?.include_vat ?? doc?.includeVat;
  const rawTaxAmount = doc?.tax_amount ?? doc?.taxAmount;
  const rawTaxRate = doc?.tax_rate ?? doc?.taxRate;

  let taxType: TaxType;
  if (rawType && typeof rawType === 'string' && rawType.trim() !== '') {
    const upper = rawType.trim().toUpperCase();
    if (upper === TaxType.NON_VAT) {
      taxType = TaxType.NON_VAT;
    } else if (upper === TaxType.EXEMPT) {
      taxType = TaxType.EXEMPT;
    } else if (upper === TaxType.ZERO_RATED) {
      taxType = TaxType.ZERO_RATED;
    } else if (upper === TaxType.VAT_16) {
      // Legacy fallback: if include_vat is explicitly false AND tax_amount is 0
      if (rawIncludeVat === false && (rawTaxAmount === undefined || parseFloat(String(rawTaxAmount || 0)) === 0)) {
        taxType = TaxType.EXEMPT;
      } else {
        taxType = TaxType.VAT_16;
      }
    } else {
      taxType = normalizeTaxClassification(rawType, rawIncludeVat, rawTaxRate);
    }
  } else {
    const hasTaxAmt = rawTaxAmount !== undefined && rawTaxAmount !== null && parseFloat(String(rawTaxAmount)) > 0;
    const inferredIncludeVat =
      rawIncludeVat === false ? false : (rawIncludeVat === true ? (rawTaxAmount === undefined || hasTaxAmt) : hasTaxAmt);
    taxType = normalizeTaxClassification(undefined, inferredIncludeVat, rawTaxRate);
  }

  const pricingMode = normalizePricingMode(rawMode);
  const taxRate = getTaxRateForType(taxType, rawTaxRate != null ? parseFloat(String(rawTaxRate)) : undefined);
  const isTaxableVat = taxType === TaxType.VAT_16 && taxRate > 0;
  const isInclusive = pricingMode === TaxPricingMode.INCLUSIVE;
  const pricingModeLabel = isInclusive ? 'Tax Inclusive' : 'Tax Exclusive';

  if (taxType === TaxType.NON_VAT) {
    return {
      taxType,
      pricingMode,
      taxRate: 0,
      isTaxableVat: false,
      isInclusive,
      shortLabel: 'Non-VAT',
      classificationLabel: 'Non-VAT (0%)',
      summaryLineLabel: 'Non-VAT (0%):',
      pricingModeLabel,
      documentTitle: 'Invoice',
    };
  }

  if (taxType === TaxType.EXEMPT || taxType === TaxType.ZERO_RATED) {
    const isZero = taxType === TaxType.ZERO_RATED;
    return {
      taxType,
      pricingMode,
      taxRate: 0,
      isTaxableVat: false,
      isInclusive,
      shortLabel: isZero ? 'Zero Rated (0%)' : 'Exempt (0%)',
      classificationLabel: isZero ? 'Zero Rated (0% VAT)' : 'Exempt (0% VAT)',
      summaryLineLabel: isZero ? 'VAT (0% Zero-Rated):' : 'VAT (0% Exempt):',
      pricingModeLabel,
      documentTitle: 'Tax Invoice',
    };
  }

  return {
    taxType: TaxType.VAT_16,
    pricingMode,
    taxRate: taxRate || 16,
    isTaxableVat: true,
    isInclusive,
    shortLabel: isInclusive ? '16% VAT (Incl.)' : '16% VAT',
    classificationLabel: isInclusive ? '16% VAT (Tax Inclusive)' : '16% VAT (Tax Exclusive)',
    summaryLineLabel: isInclusive ? 'VAT (16% Included):' : 'VAT (16% Standard):',
    pricingModeLabel,
    documentTitle: 'Tax Invoice',
  };
}

// ──────────────────────────────────────────────
// Line Item Interfaces
// ──────────────────────────────────────────────

export interface TaxLineItem {
  description: string;
  quantity: number;
  unitPrice: number;
  discountPercent?: number;
  taxType: TaxType;
  taxRate?: number; // Override for CUSTOM type
  pricingMode?: TaxPricingMode;
}

export interface CalculatedLineItem extends TaxLineItem {
  discountPercent: number;
  taxRate: number;
  pricingMode: TaxPricingMode;
  subtotal: number;       // Net amount before discount & before tax
  discountAmount: number; // Net discount amount
  taxableAmount: number;  // Net base price after discount (excluding tax)
  taxAmount: number;      // Calculated or extracted VAT amount
  lineTotal: number;      // Final payable line amount (taxableAmount + taxAmount)
}

export interface InvoiceTotals {
  subtotal: number;
  totalDiscount: number;
  totalTaxableAmount: number;
  totalTax: number;
  grandTotal: number;
  pricingMode: TaxPricingMode;
  calculatedItems: CalculatedLineItem[];
  taxBreakdown: TaxBreakdownEntry[];
}

export interface TaxBreakdownEntry {
  taxType: TaxType;
  label: string;
  rate: number;
  taxableAmount: number;
  taxAmount: number;
}

// ──────────────────────────────────────────────
// Core Tax Calculation Functions
// ──────────────────────────────────────────────

/**
 * Calculate tax for a single line item supporting both Tax Exclusive and Tax Inclusive pricing modes.
 * - Tax Exclusive: unitPrice is before tax -> base = qty * unitPrice, tax = base * rate/100, total = base + tax.
 * - Tax Inclusive: unitPrice includes tax -> total = qty * unitPrice, base = total / (1 + rate/100), tax = total - base.
 * - Exempt / Non-VAT (0%): base = qty * unitPrice, tax = 0, total = base.
 */
export function calculateLineItem(item: TaxLineItem): CalculatedLineItem {
  const pricingMode = normalizePricingMode(item.pricingMode);
  const discountPercent = Number.isFinite(item.discountPercent) ? Math.max(0, Math.min(100, Number(item.discountPercent))) : 0;
  const rate =
    item.taxType === TaxType.EXEMPT || item.taxType === TaxType.NON_VAT || item.taxType === TaxType.ZERO_RATED
      ? 0
      : (item.taxRate ?? TAX_RATES[item.taxType] ?? 0);

  const qty = Number.isFinite(item.quantity) ? item.quantity : 0;
  const price = Number.isFinite(item.unitPrice) ? item.unitPrice : 0;

  const grossBeforeDiscount = roundCurrency(qty * price);
  const grossDiscount = roundCurrency(grossBeforeDiscount * (discountPercent / 100));
  const enteredAmount = roundCurrency(grossBeforeDiscount - grossDiscount);

  let subtotal: number;
  let discountAmount: number;
  let taxableAmount: number;
  let taxAmount: number;
  let lineTotal: number;

  if (pricingMode === TaxPricingMode.INCLUSIVE && rate > 0) {
    // Unit price already includes tax: extract base price and tax component
    lineTotal = enteredAmount;
    taxableAmount = roundCurrency(enteredAmount / (1 + rate / 100));
    taxAmount = roundCurrency(lineTotal - taxableAmount);
    if (discountPercent > 0) {
      subtotal = roundCurrency(grossBeforeDiscount / (1 + rate / 100));
      discountAmount = roundCurrency(subtotal - taxableAmount);
    } else {
      subtotal = taxableAmount;
      discountAmount = 0;
    }
  } else {
    // Unit price is before tax (or 0% Exempt / Non-VAT)
    subtotal = grossBeforeDiscount;
    discountAmount = grossDiscount;
    taxableAmount = enteredAmount;
    taxAmount = rate > 0 ? roundCurrency(taxableAmount * (rate / 100)) : 0;
    lineTotal = roundCurrency(taxableAmount + taxAmount);
  }

  return {
    ...item,
    discountPercent,
    taxRate: rate,
    pricingMode,
    subtotal,
    discountAmount,
    taxableAmount,
    taxAmount,
    lineTotal,
  };
}

/**
 * Calculate invoice or quotation totals from an array of line items.
 * Provides full tax breakdown by category for tax reporting (16% VAT vs Exempt vs Non-VAT).
 */
export function calculateInvoiceTotals(
  items: TaxLineItem[],
  pricingMode?: TaxPricingMode
): InvoiceTotals {
  const effectiveMode = normalizePricingMode(pricingMode ?? items[0]?.pricingMode);
  const calculatedItems = items.map((item) =>
    calculateLineItem({
      ...item,
      pricingMode: item.pricingMode ?? effectiveMode,
    })
  );

  const subtotal = roundCurrency(
    calculatedItems.reduce((sum, item) => sum + item.subtotal, 0)
  );
  const totalDiscount = roundCurrency(
    calculatedItems.reduce((sum, item) => sum + item.discountAmount, 0)
  );
  const totalTaxableAmount = roundCurrency(
    calculatedItems.reduce((sum, item) => sum + item.taxableAmount, 0)
  );
  const totalTax = roundCurrency(
    calculatedItems.reduce((sum, item) => sum + item.taxAmount, 0)
  );
  const grandTotal = roundCurrency(
    calculatedItems.reduce((sum, item) => sum + item.lineTotal, 0)
  );

  // Build tax breakdown grouped by tax type
  const breakdownMap = new Map<TaxType, TaxBreakdownEntry>();
  for (const item of calculatedItems) {
    const existing = breakdownMap.get(item.taxType);
    if (existing) {
      existing.taxableAmount = roundCurrency(existing.taxableAmount + item.taxableAmount);
      existing.taxAmount = roundCurrency(existing.taxAmount + item.taxAmount);
    } else {
      breakdownMap.set(item.taxType, {
        taxType: item.taxType,
        label: TAX_LABELS[item.taxType] || String(item.taxType),
        rate: item.taxRate ?? TAX_RATES[item.taxType] ?? 0,
        taxableAmount: item.taxableAmount,
        taxAmount: item.taxAmount,
      });
    }
  }

  return {
    subtotal,
    totalDiscount,
    totalTaxableAmount,
    totalTax,
    grandTotal,
    pricingMode: effectiveMode,
    calculatedItems,
    taxBreakdown: Array.from(breakdownMap.values()),
  };
}

/**
 * Calculate subtotal, tax amount, and grand total for a single recurring charge (automated invoices).
 */
export function calculateSingleChargeTax(
  chargeAmount: number,
  taxType: TaxType,
  pricingMode: TaxPricingMode = TaxPricingMode.EXCLUSIVE,
  customRate?: number
): {
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  taxRate: number;
  taxType: TaxType;
  pricingMode: TaxPricingMode;
} {
  const effectiveRate = getTaxRateForType(taxType, customRate);
  const calc = calculateLineItem({
    description: 'Recurring Charge',
    quantity: 1,
    unitPrice: Number.isFinite(chargeAmount) ? chargeAmount : 0,
    discountPercent: 0,
    taxType,
    taxRate: effectiveRate,
    pricingMode,
  });

  return {
    subtotal: calc.taxableAmount,
    taxAmount: calc.taxAmount,
    totalAmount: calc.lineTotal,
    taxRate: calc.taxRate,
    taxType,
    pricingMode: calc.pricingMode,
  };
}

// ──────────────────────────────────────────────
// Cryptographic Invoice Verification
// ──────────────────────────────────────────────

export interface EtimsHashInput {
  invoiceNumber: string;
  issueDate: string;      // ISO date string
  tenantKraPin: string;
  clientKraPin: string;
  totalAmount: number;
  taxAmount: number;
}

/**
 * Generate SHA-256 hash for invoice verification.
 * This creates a tamper-evident cryptographic signature of the invoice.
 */
export function generateEtimsHash(input: EtimsHashInput): string {
  const payload = [
    input.invoiceNumber,
    input.issueDate,
    input.tenantKraPin,
    input.clientKraPin,
    input.totalAmount.toFixed(2),
    input.taxAmount.toFixed(2),
  ].join('|');

  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Generate QR code payload string for invoice verification.
 * Contains all necessary fields for tax authority scanning.
 */
export function generateEtimsQrPayload(input: EtimsHashInput): string {
  const hash = generateEtimsHash(input);
  return JSON.stringify({
    inv: input.invoiceNumber,
    dt: input.issueDate,
    seller: input.tenantKraPin,
    buyer: input.clientKraPin,
    total: input.totalAmount.toFixed(2),
    tax: input.taxAmount.toFixed(2),
    hash: hash.substring(0, 16), // Short hash for QR readability
  });
}

// ──────────────────────────────────────────────
// Currency Helpers
// ──────────────────────────────────────────────

/**
 * Round to 2 decimal places for currency calculations.
 */
export function roundCurrency(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Format amount as Kenyan Shilling string.
 */
export function formatKES(amount: number): string {
  return new Intl.NumberFormat('en-KE', {
    style: 'currency',
    currency: 'KES',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/**
 * Parse a string amount to a number, handling commas and currency symbols.
 */
export function parseAmount(value: string): number {
  const cleaned = value.replace(/[^0-9.-]/g, '');
  const parsed = parseFloat(cleaned);
  return isNaN(parsed) ? 0 : roundCurrency(parsed);
}
