// ══════════════════════════════════════════════════════════════════════
// Expense & Expense Plan Form Parsing (pure validation, no I/O)
// ══════════════════════════════════════════════════════════════════════

import { BillingBasis, ExpenseCategory, ExpenseType } from '../models/types';
import type { ExpenseInput, ExpensePlanInput } from '../models/expense.model';
import { isIsoDate, PLAN_BILLING_BASES, PlanBillingBasis } from './expensePeriods';

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const MAX_AMOUNT = 1_000_000_000_000; // fits NUMERIC(14,2)
const round2 = (n: number): number => Math.round(n * 100) / 100;

function str(body: Record<string, any>, key: string, max = 255): string {
  const raw = body[key];
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function optionalNumber(body: Record<string, any>, key: string): number | null | 'invalid' {
  const s = str(body, key, 32);
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > MAX_AMOUNT) return 'invalid';
  return n;
}

function bool(body: Record<string, any>, key: string): boolean {
  const v = str(body, key, 8).toLowerCase();
  return v === 'on' || v === 'true' || v === '1';
}

function oneOf<T extends string>(value: string, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

const CATEGORIES = Object.values(ExpenseCategory);
const TYPES = Object.values(ExpenseType);
const BASES = Object.values(BillingBasis);

export const EXPENSE_TYPE_LABELS: Record<ExpenseType, string> = {
  PURCHASE: 'Purchase',
  SERVICE: 'Service',
  RENTAL_HIRE: 'Rental / hire',
  ASSET_USAGE: 'Asset usage',
  OTHER: 'Other',
};

export const BILLING_BASIS_LABELS: Record<BillingBasis, string> = {
  ONE_OFF: 'One-off',
  PER_HOUR: 'Per hour',
  PER_DAY: 'Per day',
  PER_WEEK: 'Per week',
  PER_MONTH: 'Per month',
  PER_YEAR: 'Per year',
};

export const BILLING_UNIT_LABELS: Record<BillingBasis, string> = {
  ONE_OFF: 'item',
  PER_HOUR: 'hours',
  PER_DAY: 'days',
  PER_WEEK: 'weeks',
  PER_MONTH: 'months',
  PER_YEAR: 'years',
};

function commonFields(body: Record<string, any>) {
  return {
    description: str(body, 'description', 500),
    category: oneOf(str(body, 'category', 40), CATEGORIES, ExpenseCategory.MISCELLANEOUS),
    expenseType: oneOf(str(body, 'expenseType', 40), TYPES, ExpenseType.PURCHASE),
    billingBasis: oneOf(str(body, 'billingBasis', 40), BASES, BillingBasis.ONE_OFF),
    projectId: str(body, 'projectId', 64) || null,
    vendor: str(body, 'vendor') || null,
    notes: str(body, 'notes', 2000) || null,
    billable: bool(body, 'billable'),
    includeInQuotation: bool(body, 'includeInQuotation'),
  };
}

function parseMarkup(body: Record<string, any>): number | 'invalid' {
  const m = optionalNumber(body, 'markupPercent');
  if (m === 'invalid' || (m !== null && m > 1000)) return 'invalid';
  return m ?? 0;
}

/**
 * A single dated expense entry. One-off entries take a gross amount; rate-based
 * entries (e.g. 6 hours x 1,500) take rate and quantity and compute the amount.
 */
export function parseExpenseForm(body: Record<string, any>, today: string): ParseResult<ExpenseInput> {
  const c = commonFields(body);
  if (!c.description) return { ok: false, error: 'Description is required.' };

  const expenseDate = str(body, 'expenseDate', 10) || today;
  if (!isIsoDate(expenseDate)) return { ok: false, error: 'Enter a valid expense date.' };

  let amount: number;
  let unitRate: number | null = null;
  let quantity: number | null = null;

  if (c.billingBasis === BillingBasis.ONE_OFF) {
    const a = optionalNumber(body, 'amount');
    if (a === 'invalid' || a === null || a <= 0) return { ok: false, error: 'Enter a gross amount greater than zero.' };
    amount = round2(a);
  } else {
    const r = optionalNumber(body, 'unitRate');
    const q = optionalNumber(body, 'quantity');
    if (r === 'invalid' || r === null || r <= 0) return { ok: false, error: 'Enter a rate greater than zero.' };
    if (q === 'invalid' || q === null || q <= 0) return { ok: false, error: 'Enter a quantity greater than zero.' };
    unitRate = round2(r);
    quantity = round2(q);
    amount = round2(unitRate * quantity);
    if (amount > MAX_AMOUNT) return { ok: false, error: 'The amount is too large.' };
  }

  const vat = optionalNumber(body, 'vatAmount');
  if (vat === 'invalid') return { ok: false, error: 'Enter a valid VAT amount.' };
  const vatAmount = round2(vat ?? 0);
  if (vatAmount > amount) return { ok: false, error: 'VAT cannot be more than the gross amount.' };

  const periodStart = str(body, 'periodStart', 10) || null;
  const periodEnd = str(body, 'periodEnd', 10) || null;
  if (periodStart && !isIsoDate(periodStart)) return { ok: false, error: 'Enter a valid period start date.' };
  if (periodEnd && !isIsoDate(periodEnd)) return { ok: false, error: 'Enter a valid period end date.' };
  if (periodStart && periodEnd && periodEnd < periodStart) return { ok: false, error: 'The period end date cannot be before its start date.' };

  const paymentStatus = str(body, 'paymentStatus', 10) === 'UNPAID' ? 'UNPAID' : 'PAID';
  let paidDate: string | null = null;
  if (paymentStatus === 'PAID') {
    paidDate = str(body, 'paidDate', 10) || expenseDate;
    if (!isIsoDate(paidDate)) return { ok: false, error: 'Enter a valid paid date.' };
  }

  const markupPercent = parseMarkup(body);
  if (markupPercent === 'invalid') return { ok: false, error: 'Markup must be between 0 and 1000%.' };

  return {
    ok: true,
    value: {
      ...c,
      amount,
      vatAmount,
      unitRate,
      quantity,
      periodStart,
      periodEnd,
      expenseDate,
      paymentStatus,
      paidDate,
      markupPercent,
      taxDeductible: vatAmount > 0,
      referenceNo: str(body, 'referenceNo', 100) || null,
    },
  };
}

/** An ongoing rate-based cost that accrues dated entries automatically. */
export function parsePlanForm(body: Record<string, any>): ParseResult<ExpensePlanInput> {
  const c = commonFields(body);
  if (!c.description) return { ok: false, error: 'Description is required.' };
  if (!(PLAN_BILLING_BASES as string[]).includes(c.billingBasis)) {
    return { ok: false, error: 'Ongoing costs must be charged per day, week, month or year.' };
  }

  const r = optionalNumber(body, 'unitRate');
  if (r === 'invalid' || r === null || r <= 0) return { ok: false, error: 'Enter a rate greater than zero.' };
  const u = optionalNumber(body, 'units');
  if (u === 'invalid' || (u !== null && u <= 0)) return { ok: false, error: 'Units must be greater than zero.' };
  const v = optionalNumber(body, 'vatRate');
  if (v === 'invalid' || (v !== null && v > 100)) return { ok: false, error: 'VAT rate must be between 0 and 100%.' };

  const startDate = str(body, 'startDate', 10);
  const endDate = str(body, 'endDate', 10) || null;
  if (!isIsoDate(startDate)) return { ok: false, error: 'Enter a valid start date.' };
  if (endDate && !isIsoDate(endDate)) return { ok: false, error: 'Enter a valid end date.' };
  if (endDate && endDate < startDate) return { ok: false, error: 'The end date cannot be before the start date.' };

  const markupPercent = parseMarkup(body);
  if (markupPercent === 'invalid') return { ok: false, error: 'Markup must be between 0 and 1000%.' };

  return {
    ok: true,
    value: {
      ...c,
      billingBasis: c.billingBasis as PlanBillingBasis as BillingBasis,
      unitRate: round2(r),
      units: round2(u ?? 1),
      vatRate: round2(v ?? 0),
      startDate,
      endDate,
      markupPercent,
    },
  };
}
