// ══════════════════════════════════════════════════════════════════════
// Billing Schedule & Recurring Interval Calculator
// Pure UTC calendar-date arithmetic with anchor-day preservation.
// Eliminates JS Date.setMonth() rollover bugs (e.g. Jan 31 -> Mar 3),
// DST/timezone off-by-one shifts, and MONTHLY interval leakage.
// ══════════════════════════════════════════════════════════════════════

import { MaintenanceFrequency } from '../models/types';

export interface CalendarDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

export interface BillingCycleInfo {
  cycleIndex: number;
  periodStart: Date;
  periodEnd: Date;
  dueDate: Date;
  isElapsed: boolean;
  isDueToday: boolean;
  statusText: string;
}

export interface BillingCyclesResult {
  elapsedCycles: BillingCycleInfo[];
  upcomingCycles: BillingCycleInfo[];
  nextDueDate: Date;
  postLastCycleDueDate: Date | null;
}

export const FREQUENCY_DEFAULT_MONTHS: Record<string, number> = {
  [MaintenanceFrequency.MONTHLY]: 1,
  [MaintenanceFrequency.QUARTERLY]: 3,
  [MaintenanceFrequency.BIANNUAL]: 6,
  [MaintenanceFrequency.ANNUAL]: 12,
  [MaintenanceFrequency.WEEKLY]: 1,
  [MaintenanceFrequency.BIWEEKLY]: 1,
};

const MAX_SAFETY_CYCLES = 500;
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Number of days in a given Gregorian year & 1-indexed month (1..12).
 */
export function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

/**
 * Create a UTC-midnight Date from calendar parts (year, 1-indexed month, day).
 */
export function makeUtcDate(year: number, month1To12: number, day: number): Date {
  return new Date(Date.UTC(year, month1To12 - 1, day, 0, 0, 0, 0));
}

/**
 * Strictly parse a YYYY-MM-DD string or Date object into a UTC-midnight calendar Date.
 * Rejects invalid calendar dates like '2026-02-30' instead of rolling them over.
 */
export function parseCalendarDate(raw: unknown): Date | null {
  if (raw === undefined || raw === null) return null;

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    return makeUtcDate(raw.getUTCFullYear(), raw.getUTCMonth() + 1, raw.getUTCDate());
  }

  const trimmed = String(raw).trim();
  if (!trimmed) return null;

  const isoMatch = ISO_DATE_ONLY_RE.exec(trimmed);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10);
    const day = parseInt(isoMatch[3], 10);

    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const maxDay = daysInMonth(year, month);
    if (day > maxDay) return null;

    return makeUtcDate(year, month, day);
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return makeUtcDate(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate());
}

/**
 * Extract UTC calendar date parts from a Date.
 */
export function getUtcDateParts(date: Date): CalendarDateParts {
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

/**
 * Format a UTC calendar Date as 'YYYY-MM-DD'.
 */
export function formatUtcYyyyMmDd(date: Date): string {
  const { year, month, day } = getUtcDateParts(date);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Format a UTC calendar Date for human display (e.g., 'Jan 31, 2026') without timezone drift.
 */
export function formatUtcDisplayDate(date: Date, locale: string = 'en-KE'): string {
  return date.toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Add whole calendar days to a UTC-midnight Date.
 */
export function addUtcDays(date: Date, days: number): Date {
  const { year, month, day } = getUtcDateParts(date);
  return new Date(Date.UTC(year, month - 1, day + days, 0, 0, 0, 0));
}

/**
 * Add whole calendar months to a UTC-midnight Date while clamping to month end
 * and optionally preserving the original anchor day-of-month (e.g., 31st).
 */
export function addUtcMonthsClamped(date: Date, monthsToAdd: number, anchorDay?: number): Date {
  const { year, month, day } = getUtcDateParts(date);
  const effectiveAnchorDay = anchorDay && anchorDay >= 1 && anchorDay <= 31 ? anchorDay : day;

  const totalMonths = year * 12 + (month - 1) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthZeroBased = ((totalMonths % 12) + 12) % 12;
  const targetMonth = targetMonthZeroBased + 1;
  const targetDay = Math.min(effectiveAnchorDay, daysInMonth(targetYear, targetMonth));

  return makeUtcDate(targetYear, targetMonth, targetDay);
}

/**
 * Resolve the exact interval step for a given frequency.
 * Only CUSTOM honors intervalMonths; fixed cadences always use their canonical step.
 */
export function resolveCadenceStep(
  frequency: string,
  intervalMonths: number = 1
): { unit: 'days' | 'months'; count: number } {
  const normalized = String(frequency || MaintenanceFrequency.MONTHLY).trim().toUpperCase();

  switch (normalized) {
    case MaintenanceFrequency.WEEKLY:
      return { unit: 'days', count: 7 };
    case MaintenanceFrequency.BIWEEKLY:
      return { unit: 'days', count: 14 };
    case MaintenanceFrequency.MONTHLY:
      return { unit: 'months', count: 1 };
    case MaintenanceFrequency.QUARTERLY:
      return { unit: 'months', count: 3 };
    case MaintenanceFrequency.BIANNUAL:
      return { unit: 'months', count: 6 };
    case MaintenanceFrequency.ANNUAL:
      return { unit: 'months', count: 12 };
    case MaintenanceFrequency.CUSTOM: {
      const parsed = Math.trunc(Number(intervalMonths));
      const safeMonths = Number.isFinite(parsed) && parsed >= 1 ? Math.min(parsed, 120) : 1;
      return { unit: 'months', count: safeMonths };
    }
    default:
      return { unit: 'months', count: 1 };
  }
}

/**
 * Compute the date of cycle index k (0-indexed: k=0 is startDate, k=1 is 1 interval after startDate, ...)
 * anchored directly to startDate so month-end clamping never permanently drifts.
 */
export function getCycleDateAtOffset(
  startDate: Date,
  frequency: string,
  intervalMonths: number,
  stepOffset: number
): Date {
  const anchor = parseCalendarDate(startDate) || makeUtcDate(startDate.getUTCFullYear(), startDate.getUTCMonth() + 1, startDate.getUTCDate());
  if (stepOffset === 0) return anchor;

  const step = resolveCadenceStep(frequency, intervalMonths);
  if (step.unit === 'days') {
    return addUtcDays(anchor, step.count * stepOffset);
  }
  return addUtcMonthsClamped(anchor, step.count * stepOffset, anchor.getUTCDate());
}

/**
 * Calculate the next due date one interval after currentDate.
 * Optional anchorDay preserves original billing day-of-month (e.g. Jan 31 -> Feb 28 -> Mar 31).
 */
export function calculateNextDueDate(
  currentDate: Date,
  frequency: string,
  intervalMonths: number = 1,
  anchorDay?: number
): Date {
  const base = parseCalendarDate(currentDate) || makeUtcDate(currentDate.getUTCFullYear(), currentDate.getUTCMonth() + 1, currentDate.getUTCDate());
  const step = resolveCadenceStep(frequency, intervalMonths);

  if (step.unit === 'days') {
    return addUtcDays(base, step.count);
  }
  return addUtcMonthsClamped(base, step.count, anchorDay ?? base.getUTCDate());
}

/**
 * Calculate all sequential billing cycles from startDate using anchor-day UTC calendar math.
 */
export function calculateBillingCycles(
  startDate: Date,
  frequency: string,
  intervalMonths: number = 1,
  endDate?: Date | null,
  referenceDate: Date = new Date(),
  maxFutureCycles: number = 6
): BillingCyclesResult {
  const elapsedCycles: BillingCycleInfo[] = [];
  const upcomingCycles: BillingCycleInfo[] = [];

  const anchorStart = parseCalendarDate(startDate);
  if (!anchorStart) {
    const fallback = makeUtcDate(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth() + 1, referenceDate.getUTCDate());
    return { elapsedCycles, upcomingCycles, nextDueDate: fallback, postLastCycleDueDate: null };
  }

  const normalizedEnd = endDate ? parseCalendarDate(endDate) : null;
  const endTime = normalizedEnd ? normalizedEnd.getTime() : null;

  const refDate = parseCalendarDate(referenceDate) || makeUtcDate(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth() + 1, referenceDate.getUTCDate());
  const refTime = refDate.getTime();

  let stepOffset = 0;
  let lastNextCycleStart: Date | null = null;

  while (stepOffset < MAX_SAFETY_CYCLES) {
    const cycleStart = getCycleDateAtOffset(anchorStart, frequency, intervalMonths, stepOffset);
    if (endTime !== null && cycleStart.getTime() > endTime) {
      break;
    }

    const nextCycleStart = getCycleDateAtOffset(anchorStart, frequency, intervalMonths, stepOffset + 1);
    lastNextCycleStart = nextCycleStart;

    let periodEnd = addUtcDays(nextCycleStart, -1);
    if (endTime !== null && periodEnd.getTime() > endTime) {
      periodEnd = new Date(endTime);
    }
    if (periodEnd.getTime() < cycleStart.getTime()) {
      periodEnd = new Date(cycleStart.getTime());
    }

    const cycleTime = cycleStart.getTime();
    const isElapsed = cycleTime <= refTime;
    const isDueToday = cycleTime === refTime;

    const statusText = isDueToday
      ? 'Due Today'
      : isElapsed
        ? 'Accrued (Past Due)'
        : upcomingCycles.length === 0
          ? 'Next Due'
          : 'Upcoming';

    const cycleInfo: BillingCycleInfo = {
      cycleIndex: stepOffset + 1,
      periodStart: cycleStart,
      periodEnd,
      dueDate: new Date(cycleStart.getTime()),
      isElapsed,
      isDueToday,
      statusText,
    };

    if (isElapsed) {
      elapsedCycles.push(cycleInfo);
    } else {
      upcomingCycles.push(cycleInfo);
      if (endTime === null && upcomingCycles.length >= maxFutureCycles) {
        break;
      }
    }

    stepOffset++;
  }

  const nextDueDate =
    upcomingCycles.length > 0
      ? upcomingCycles[0].dueDate
      : elapsedCycles.length > 0
        ? elapsedCycles[elapsedCycles.length - 1].dueDate
        : anchorStart;

  return {
    elapsedCycles,
    upcomingCycles,
    nextDueDate,
    postLastCycleDueDate: lastNextCycleStart,
  };
}

/**
 * Human-readable cadence label for UI badges and email/invoice notes.
 */
export function formatCadenceLabel(frequency: string, intervalMonths: number = 1): string {
  const normalized = String(frequency || MaintenanceFrequency.MONTHLY).trim().toUpperCase();
  switch (normalized) {
    case MaintenanceFrequency.WEEKLY:
      return 'Weekly (every 7 days)';
    case MaintenanceFrequency.BIWEEKLY:
      return 'Bi-weekly (every 14 days)';
    case MaintenanceFrequency.MONTHLY:
      return 'Monthly';
    case MaintenanceFrequency.QUARTERLY:
      return 'Quarterly (every 3 months)';
    case MaintenanceFrequency.BIANNUAL:
      return 'Biannually (every 6 months)';
    case MaintenanceFrequency.ANNUAL:
      return 'Annually (every 12 months)';
    case MaintenanceFrequency.CUSTOM: {
      const step = resolveCadenceStep(MaintenanceFrequency.CUSTOM, intervalMonths);
      return step.count === 1 ? 'Every 1 Month' : `Every ${step.count} Months`;
    }
    default:
      return 'Monthly';
  }
}
