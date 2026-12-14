/**
 * ══════════════════════════════════════════════════════════════════════
 * PM & ERP SaaS - Shared Retainer Billing Schedule Calculator
 * Pure UTC calendar-date arithmetic with anchor-day preservation.
 * Mirrors src/utils/billingSchedule.ts so UI previews and server-side
 * invoice generation always compute identical interval dates.
 * ══════════════════════════════════════════════════════════════════════
 */

(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.BillingSchedule = api;
  } else if (root && !root.BillingSchedule) {
    root.BillingSchedule = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_SAFETY_CYCLES = 500;
  var ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  var FREQUENCY_DEFAULT_MONTHS = {
    MONTHLY: 1,
    QUARTERLY: 3,
    BIANNUAL: 6,
    ANNUAL: 12,
    WEEKLY: 1,
    BIWEEKLY: 1,
  };

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function daysInMonth(year, month1To12) {
    return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
  }

  function makeUtcDate(year, month1To12, day) {
    return new Date(Date.UTC(year, month1To12 - 1, day, 0, 0, 0, 0));
  }

  function getTodayLocalYyyyMmDd(nowDate) {
    var d = nowDate instanceof Date && !Number.isNaN(nowDate.getTime()) ? nowDate : new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function parseCalendarDate(raw) {
    if (raw === undefined || raw === null) return null;

    if (raw instanceof Date) {
      if (Number.isNaN(raw.getTime())) return null;
      return makeUtcDate(raw.getUTCFullYear(), raw.getUTCMonth() + 1, raw.getUTCDate());
    }

    var trimmed = String(raw).trim();
    if (!trimmed) return null;

    var match = ISO_DATE_ONLY_RE.exec(trimmed);
    if (match) {
      var year = parseInt(match[1], 10);
      var month = parseInt(match[2], 10);
      var day = parseInt(match[3], 10);
      if (month < 1 || month > 12 || day < 1 || day > 31) return null;
      if (day > daysInMonth(year, month)) return null;
      return makeUtcDate(year, month, day);
    }

    var parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return makeUtcDate(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate());
  }

  function formatUtcYyyyMmDd(dateObj) {
    if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return '';
    return (
      String(dateObj.getUTCFullYear()).padStart(4, '0') +
      '-' +
      pad2(dateObj.getUTCMonth() + 1) +
      '-' +
      pad2(dateObj.getUTCDate())
    );
  }

  function formatUtcDisplayDate(dateObj, locale) {
    if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return '';
    return dateObj.toLocaleDateString(locale || 'en-KE', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }

  function addUtcDays(dateObj, days) {
    return new Date(
      Date.UTC(
        dateObj.getUTCFullYear(),
        dateObj.getUTCMonth(),
        dateObj.getUTCDate() + days,
        0,
        0,
        0,
        0
      )
    );
  }

  function addUtcMonthsClamped(dateObj, monthsToAdd, anchorDay) {
    var year = dateObj.getUTCFullYear();
    var monthIndex = dateObj.getUTCMonth();
    var day = dateObj.getUTCDate();
    var effectiveAnchor = anchorDay && anchorDay >= 1 && anchorDay <= 31 ? anchorDay : day;

    var totalMonths = year * 12 + monthIndex + monthsToAdd;
    var targetYear = Math.floor(totalMonths / 12);
    var targetMonthZeroBased = ((totalMonths % 12) + 12) % 12;
    var targetMonth = targetMonthZeroBased + 1;
    var targetDay = Math.min(effectiveAnchor, daysInMonth(targetYear, targetMonth));

    return makeUtcDate(targetYear, targetMonth, targetDay);
  }

  function resolveCadenceStep(frequency, intervalMonths) {
    var normalized = String(frequency || 'MONTHLY').trim().toUpperCase();
    switch (normalized) {
      case 'WEEKLY':
        return { unit: 'days', count: 7 };
      case 'BIWEEKLY':
        return { unit: 'days', count: 14 };
      case 'MONTHLY':
        return { unit: 'months', count: 1 };
      case 'QUARTERLY':
        return { unit: 'months', count: 3 };
      case 'BIANNUAL':
        return { unit: 'months', count: 6 };
      case 'ANNUAL':
        return { unit: 'months', count: 12 };
      case 'CUSTOM': {
        var parsed = parseInt(String(intervalMonths || ''), 10);
        var safeMonths = Number.isFinite(parsed) && parsed >= 1 ? Math.min(parsed, 120) : 1;
        return { unit: 'months', count: safeMonths };
      }
      default:
        return { unit: 'months', count: 1 };
    }
  }

  function getCycleDateAtOffset(anchorDate, frequency, intervalMonths, stepOffset) {
    var anchor = parseCalendarDate(anchorDate);
    if (!anchor) return null;
    if (stepOffset === 0) return anchor;

    var step = resolveCadenceStep(frequency, intervalMonths);
    if (step.unit === 'days') {
      return addUtcDays(anchor, step.count * stepOffset);
    }
    return addUtcMonthsClamped(anchor, step.count * stepOffset, anchor.getUTCDate());
  }

  function calculateNextDueDate(currentDate, frequency, intervalMonths, anchorDay) {
    var base = parseCalendarDate(currentDate);
    if (!base) return null;

    var step = resolveCadenceStep(frequency, intervalMonths);
    if (step.unit === 'days') {
      return addUtcDays(base, step.count);
    }
    return addUtcMonthsClamped(base, step.count, anchorDay || base.getUTCDate());
  }

  function formatCadenceLabel(frequency, intervalMonths) {
    var normalized = String(frequency || 'MONTHLY').trim().toUpperCase();
    switch (normalized) {
      case 'WEEKLY':
        return 'Weekly (every 7 days)';
      case 'BIWEEKLY':
        return 'Bi-weekly (every 14 days)';
      case 'MONTHLY':
        return 'Monthly';
      case 'QUARTERLY':
        return 'Quarterly (every 3 months)';
      case 'BIANNUAL':
        return 'Biannually (every 6 months)';
      case 'ANNUAL':
        return 'Annually (every 12 months)';
      case 'CUSTOM': {
        var step = resolveCadenceStep('CUSTOM', intervalMonths);
        return step.count === 1 ? 'Every 1 Month' : 'Every ' + step.count + ' Months';
      }
      default:
        return 'Monthly';
    }
  }

  function calculateBillingCycles(
    startDateVal,
    frequencyVal,
    intervalMonthsVal,
    endDateVal,
    referenceDateVal,
    maxFutureCycles
  ) {
    var limitFuture = typeof maxFutureCycles === 'number' && maxFutureCycles > 0 ? maxFutureCycles : 6;
    var empty = {
      elapsed: [],
      upcoming: [],
      nextDueDate: null,
      nextDueDateIso: '',
      startDateDisplay: '',
      cadenceLabel: formatCadenceLabel(frequencyVal, intervalMonthsVal),
      error: null,
    };

    if (!startDateVal || !String(startDateVal).trim()) return empty;

    var anchorStart = parseCalendarDate(startDateVal);
    if (!anchorStart) {
      return Object.assign({}, empty, { error: 'Enter a valid billing start date.' });
    }

    var end = null;
    if (endDateVal && String(endDateVal).trim() !== '') {
      end = parseCalendarDate(endDateVal);
      if (!end) {
        return Object.assign({}, empty, { error: 'Enter a valid contract end date.' });
      }
      if (end.getTime() < anchorStart.getTime()) {
        return Object.assign({}, empty, {
          error: 'Contract end date cannot be earlier than the billing start date.',
        });
      }
    }

    var refDate = referenceDateVal
      ? parseCalendarDate(referenceDateVal)
      : parseCalendarDate(getTodayLocalYyyyMmDd(new Date()));
    var refTime = refDate ? refDate.getTime() : parseCalendarDate(getTodayLocalYyyyMmDd(new Date())).getTime();
    var endTime = end ? end.getTime() : null;

    var elapsed = [];
    var upcoming = [];
    var stepOffset = 0;

    while (stepOffset < MAX_SAFETY_CYCLES) {
      var cycleStart = getCycleDateAtOffset(anchorStart, frequencyVal, intervalMonthsVal, stepOffset);
      if (endTime !== null && cycleStart.getTime() > endTime) break;

      var nextStart = getCycleDateAtOffset(anchorStart, frequencyVal, intervalMonthsVal, stepOffset + 1);
      var periodEnd = addUtcDays(nextStart, -1);
      if (endTime !== null && periodEnd.getTime() > endTime) {
        periodEnd = new Date(endTime);
      }
      if (periodEnd.getTime() < cycleStart.getTime()) {
        periodEnd = new Date(cycleStart.getTime());
      }

      var cycleTime = cycleStart.getTime();
      var isElapsed = cycleTime <= refTime;
      var isDueToday = cycleTime === refTime;
      var dueDateStr = formatUtcDisplayDate(cycleStart);
      var periodEndStr = formatUtcDisplayDate(periodEnd);

      var item = {
        index: stepOffset + 1,
        dueDate: cycleStart,
        dueDateIso: formatUtcYyyyMmDd(cycleStart),
        dueDateStr: dueDateStr,
        periodStart: cycleStart,
        periodEnd: periodEnd,
        periodEndIso: formatUtcYyyyMmDd(periodEnd),
        periodStr: dueDateStr + ' - ' + periodEndStr,
        isElapsed: isElapsed,
        isDueToday: isDueToday,
      };

      if (isElapsed) {
        elapsed.push(item);
      } else {
        upcoming.push(item);
        if (endTime === null && upcoming.length >= limitFuture) break;
      }

      stepOffset++;
    }

    var nextDue =
      upcoming.length > 0
        ? upcoming[0].dueDate
        : elapsed.length > 0
          ? elapsed[elapsed.length - 1].dueDate
          : anchorStart;

    return {
      elapsed: elapsed,
      upcoming: upcoming,
      nextDueDate: nextDue,
      nextDueDateIso: formatUtcYyyyMmDd(nextDue),
      startDateDisplay: formatUtcDisplayDate(anchorStart),
      cadenceLabel: formatCadenceLabel(frequencyVal, intervalMonthsVal),
      error: null,
    };
  }

  return {
    FREQUENCY_DEFAULT_MONTHS: FREQUENCY_DEFAULT_MONTHS,
    daysInMonth: daysInMonth,
    getTodayLocalYyyyMmDd: getTodayLocalYyyyMmDd,
    parseCalendarDate: parseCalendarDate,
    formatUtcYyyyMmDd: formatUtcYyyyMmDd,
    formatUtcDisplayDate: formatUtcDisplayDate,
    addUtcDays: addUtcDays,
    addUtcMonthsClamped: addUtcMonthsClamped,
    resolveCadenceStep: resolveCadenceStep,
    getCycleDateAtOffset: getCycleDateAtOffset,
    calculateNextDueDate: calculateNextDueDate,
    formatCadenceLabel: formatCadenceLabel,
    calculateBillingCycles: calculateBillingCycles,
  };
});
