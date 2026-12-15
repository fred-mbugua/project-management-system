// ══════════════════════════════════════════════════════════════════════
// Expense Plan Accrual Periods (pure date math, no I/O)
//
// A plan (e.g. "generator hire, 3,000 per day from 3 March") turns into dated
// expense entries, one per completed period, dated at the period's end:
//   PER_DAY / PER_WEEK   split by calendar month; quantity = days (or days / 7)
//   PER_MONTH / PER_YEAR periods anchored on the start date (15 Mar - 14 Apr);
//                        a final partial period is pro-rated by days
// A period is accrued once it is over (its last day is before asOf), or when
// it is the plan's final period and the plan's end date has been reached.
// All dates are 'YYYY-MM-DD' strings handled in UTC to avoid DST drift.
// ══════════════════════════════════════════════════════════════════════

export type PlanBillingBasis = 'PER_DAY' | 'PER_WEEK' | 'PER_MONTH' | 'PER_YEAR';

export const PLAN_BILLING_BASES: PlanBillingBasis[] = ['PER_DAY', 'PER_WEEK', 'PER_MONTH', 'PER_YEAR'];

export interface AccrualPeriod {
  start: string;
  end: string;
  /** Units of the billing basis this period covers (days, weeks, months or years). */
  quantity: number;
}

const DAY_MS = 86_400_000;
/** Safety cap so a bad start date cannot generate thousands of rows in one run. */
export const MAX_PERIODS_PER_RUN = 400;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const d = parseIso(value);
  return !Number.isNaN(d.getTime()) && formatIso(d) === value;
}

export function parseIso(value: string): Date {
  return new Date(`${value}T00:00:00Z`);
}

export function formatIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  return formatIso(new Date(parseIso(iso).getTime() + days * DAY_MS));
}

/** Inclusive day count between two ISO dates. */
export function daysInclusive(start: string, end: string): number {
  return Math.round((parseIso(end).getTime() - parseIso(start).getTime()) / DAY_MS) + 1;
}

function minIso(a: string, b: string): string {
  return a <= b ? a : b;
}

function lastDayOfMonth(iso: string): string {
  const d = parseIso(iso);
  return formatIso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
}

/** Start date + n months, clamping the day (31 Jan + 1 month = 28/29 Feb). */
export function addMonthsAnchored(anchor: string, months: number): string {
  const a = parseIso(anchor);
  const y = a.getUTCFullYear();
  const m = a.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return formatIso(new Date(Date.UTC(y, m, Math.min(a.getUTCDate(), lastDay))));
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Whether a period ending on periodEnd may be accrued as of asOf. */
function isAccruable(periodEnd: string, planEnd: string | null, asOf: string): boolean {
  if (periodEnd < asOf) return true;
  return planEnd !== null && periodEnd === planEnd && planEnd <= asOf;
}

/**
 * Periods of a plan that are due for accrual and not yet accrued.
 * @param accruedThrough last date already turned into entries (null = none)
 * @param asOf today's date
 */
export function duePeriods(params: {
  basis: PlanBillingBasis;
  startDate: string;
  endDate: string | null;
  accruedThrough: string | null;
  asOf: string;
}): AccrualPeriod[] {
  const { basis, startDate, endDate, accruedThrough, asOf } = params;
  const from = accruedThrough ? addDays(accruedThrough, 1) : startDate;
  if (from < startDate || (endDate && from > endDate)) return [];

  const out: AccrualPeriod[] = [];

  if (basis === 'PER_DAY' || basis === 'PER_WEEK') {
    let cursor = from;
    while (out.length < MAX_PERIODS_PER_RUN) {
      if (endDate && cursor > endDate) break;
      const chunkEnd = endDate ? minIso(lastDayOfMonth(cursor), endDate) : lastDayOfMonth(cursor);
      if (!isAccruable(chunkEnd, endDate, asOf)) break;
      const days = daysInclusive(cursor, chunkEnd);
      out.push({ start: cursor, end: chunkEnd, quantity: basis === 'PER_DAY' ? days : round2(days / 7) });
      cursor = addDays(chunkEnd, 1);
    }
    return out;
  }

  const step = basis === 'PER_MONTH' ? 1 : 12;
  for (let k = 0; out.length < MAX_PERIODS_PER_RUN; k++) {
    const periodStart = addMonthsAnchored(startDate, k * step);
    if (endDate && periodStart > endDate) break;
    const fullEnd = addDays(addMonthsAnchored(startDate, (k + 1) * step), -1);
    if (fullEnd < from) continue; // already accrued
    const periodEnd = endDate ? minIso(fullEnd, endDate) : fullEnd;
    if (!isAccruable(periodEnd, endDate, asOf)) break;
    const quantity =
      periodEnd === fullEnd ? 1 : round2(daysInclusive(periodStart, periodEnd) / daysInclusive(periodStart, fullEnd));
    out.push({ start: periodStart, end: periodEnd, quantity });
  }
  return out;
}

/**
 * Estimated quantity for the whole plan, used to price a quotation line
 * (e.g. 14 days, or 2.5 months). Open-ended plans quote one period.
 */
export function plannedQuantity(basis: PlanBillingBasis, startDate: string, endDate: string | null): number {
  if (!endDate) return 1;
  const days = daysInclusive(startDate, endDate);
  if (basis === 'PER_DAY') return days;
  if (basis === 'PER_WEEK') return round2(days / 7);
  return duePeriods({ basis, startDate, endDate, accruedThrough: null, asOf: endDate }).reduce(
    (sum, p) => round2(sum + p.quantity),
    0
  );
}

/** Gross amount and the VAT inside it, for a quantity at a gross unit rate. */
export function priceEntry(unitRate: number, units: number, quantity: number, vatRate: number): {
  amount: number;
  vatAmount: number;
} {
  const amount = round2(unitRate * units * quantity);
  const vatAmount = vatRate > 0 ? round2((amount * vatRate) / (100 + vatRate)) : 0;
  return { amount, vatAmount };
}

/** Net-of-VAT cost plus markup, per unit: what a quotation line should charge. */
export function quoteUnitPrice(grossUnitCost: number, vatPortion: number, markupPercent: number): number {
  const net = grossUnitCost - vatPortion;
  return round2(net * (1 + (markupPercent || 0) / 100));
}
