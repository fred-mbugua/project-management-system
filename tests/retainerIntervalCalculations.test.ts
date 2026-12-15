import path from 'path';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ejs = require('ejs') as { renderFile: (filePath: string, data: Record<string, any>) => Promise<string> };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ClientBillingSchedule = require('../public/js/billing-schedule.js');

jest.mock('uuid', () => ({
  v4: () => '12345678-1234-4123-8123-123456789012',
}));

jest.mock('puppeteer-core', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('../src/config/database', () => ({
  query: jest.fn(),
  getClient: jest.fn(),
  withTransaction: jest.fn(),
  testConnection: jest.fn(),
  pool: { on: jest.fn() },
  default: {},
}));

import { query } from '../src/config/database';
import {
  calculateBillingCycles,
  calculateNextDueDate,
  formatCadenceLabel,
  formatUtcYyyyMmDd,
  parseCalendarDate,
} from '../src/utils/billingSchedule';
import { recurringBillingService } from '../src/services/recurringBilling.service';
import { MaintenanceService } from '../src/services/maintenance.service';
import { MaintenanceModel } from '../src/models/maintenance.model';
import { MaintenanceFrequency, UserRole } from '../src/models/types';

const mockedQuery = query as jest.MockedFunction<typeof query>;

describe('Retainer Billing Schedule - Backend Interval Calculations', () => {
  test('parseCalendarDate strictly parses valid YYYY-MM-DD in UTC and rejects rolled-over invalid dates', () => {
    const valid = parseCalendarDate('2026-01-31');
    expect(valid).not.toBeNull();
    expect(valid!.toISOString()).toBe('2026-01-31T00:00:00.000Z');

    const leapValid = parseCalendarDate('2024-02-29');
    expect(leapValid).not.toBeNull();
    expect(leapValid!.toISOString()).toBe('2024-02-29T00:00:00.000Z');

    // Non-leap Feb 29, Feb 30, Apr 31 must be rejected rather than silently rolling over
    expect(parseCalendarDate('2025-02-29')).toBeNull();
    expect(parseCalendarDate('2026-02-30')).toBeNull();
    expect(parseCalendarDate('2026-04-31')).toBeNull();
    expect(parseCalendarDate('2026-13-01')).toBeNull();
    expect(parseCalendarDate('')).toBeNull();
  });

  test('MONTHLY always advances by exactly 1 month even when stale intervalMonths > 1 is passed', () => {
    const start = parseCalendarDate('2026-01-15')!;
    const ref = parseCalendarDate('2026-01-15')!;

    // Previously MONTHLY fell through to intervalMonths=2 on page load!
    const result = calculateBillingCycles(start, MaintenanceFrequency.MONTHLY, 2, null, ref, 4);
    const allDueDates = [...result.elapsedCycles, ...result.upcomingCycles].map((c) =>
      formatUtcYyyyMmDd(c.dueDate)
    );

    expect(allDueDates).toEqual([
      '2026-01-15',
      '2026-02-15',
      '2026-03-15',
      '2026-04-15',
      '2026-05-15',
    ]);
    expect(formatUtcYyyyMmDd(result.nextDueDate)).toBe('2026-02-15');
    expect(formatUtcYyyyMmDd(calculateNextDueDate(start, MaintenanceFrequency.MONTHLY, 5))).toBe('2026-02-15');
  });

  test('WEEKLY and BIWEEKLY calculate exact 7-day and 14-day intervals across month, year, and DST boundaries', () => {
    const start = parseCalendarDate('2026-03-22')!; // Spans European spring DST (Mar 29)
    const ref = parseCalendarDate('2026-03-21')!;

    const weekly = calculateBillingCycles(start, MaintenanceFrequency.WEEKLY, 1, null, ref, 4);
    expect(weekly.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))).toEqual([
      '2026-03-22',
      '2026-03-29',
      '2026-04-05',
      '2026-04-12',
    ]);
    expect(weekly.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.periodEnd))).toEqual([
      '2026-03-28',
      '2026-04-04',
      '2026-04-11',
      '2026-04-18',
    ]);

    const biweekly = calculateBillingCycles(start, MaintenanceFrequency.BIWEEKLY, 1, null, ref, 4);
    expect(biweekly.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))).toEqual([
      '2026-03-22',
      '2026-04-05',
      '2026-04-19',
      '2026-05-03',
    ]);
    expect(biweekly.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.periodEnd))).toEqual([
      '2026-04-04',
      '2026-04-18',
      '2026-05-02',
      '2026-05-16',
    ]);
  });

  test('Month-end start dates clamp without overflowing and preserve anchor day on subsequent months', () => {
    // Jan 31 Monthly (non-leap year 2026) -> Feb 28, Mar 31, Apr 30, May 31, Jun 30
    const jan31 = parseCalendarDate('2026-01-31')!;
    const monthly = calculateBillingCycles(jan31, MaintenanceFrequency.MONTHLY, 1, null, parseCalendarDate('2026-01-01')!, 6);
    expect(monthly.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
      '2026-06-30',
    ]);
    expect(monthly.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.periodEnd))).toEqual([
      '2026-02-27',
      '2026-03-30',
      '2026-04-29',
      '2026-05-30',
      '2026-06-29',
      '2026-07-30',
    ]);

    // Jan 31 Monthly (leap year 2024) -> Feb 29, Mar 31
    const leapMonthly = calculateBillingCycles(
      parseCalendarDate('2024-01-31')!,
      MaintenanceFrequency.MONTHLY,
      1,
      null,
      parseCalendarDate('2024-01-01')!,
      3
    );
    expect(leapMonthly.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))).toEqual([
      '2024-01-31',
      '2024-02-29',
      '2024-03-31',
    ]);

    // Single-step calculateNextDueDate with anchorDay=31 recovers Mar 31 from Feb 28
    expect(
      formatUtcYyyyMmDd(calculateNextDueDate(parseCalendarDate('2026-02-28')!, MaintenanceFrequency.MONTHLY, 1, 31))
    ).toBe('2026-03-31');
  });

  test('QUARTERLY, BIANNUAL, ANNUAL, and CUSTOM intervals calculate accurately across DST and leap years', () => {
    const refBefore = parseCalendarDate('2025-12-01')!;

    // Quarterly across spring DST (Jan 1 -> Apr 1 must NOT shift to Mar 31T23:00:00Z)
    const quarterly = calculateBillingCycles(
      parseCalendarDate('2026-01-01')!,
      MaintenanceFrequency.QUARTERLY,
      1,
      parseCalendarDate('2026-12-31')!,
      refBefore
    );
    expect(quarterly.upcomingCycles.map((c) => c.dueDate.toISOString())).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-04-01T00:00:00.000Z',
      '2026-07-01T00:00:00.000Z',
      '2026-10-01T00:00:00.000Z',
    ]);
    expect(quarterly.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.periodEnd))).toEqual([
      '2026-03-31',
      '2026-06-30',
      '2026-09-30',
      '2026-12-31',
    ]);

    // Quarterly month-end Aug 31 -> Nov 30, Feb 28, May 31
    const qMonthEnd = calculateBillingCycles(
      parseCalendarDate('2026-08-31')!,
      MaintenanceFrequency.QUARTERLY,
      3,
      null,
      refBefore,
      4
    );
    expect(qMonthEnd.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))).toEqual([
      '2026-08-31',
      '2026-11-30',
      '2027-02-28',
      '2027-05-31',
    ]);

    // Biannual month-end Aug 31 -> Feb 28, Aug 31
    const biannual = calculateBillingCycles(
      parseCalendarDate('2026-08-31')!,
      MaintenanceFrequency.BIANNUAL,
      6,
      null,
      refBefore,
      3
    );
    expect(biannual.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))).toEqual([
      '2026-08-31',
      '2027-02-28',
      '2027-08-31',
    ]);

    // Annual starting leap day Feb 29, 2024 -> 2025-02-28, 2026-02-28, 2027-02-28, 2028-02-29
    const annualLeap = calculateBillingCycles(
      parseCalendarDate('2024-02-29')!,
      MaintenanceFrequency.ANNUAL,
      12,
      null,
      parseCalendarDate('2024-01-01')!,
      5
    );
    expect(annualLeap.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))).toEqual([
      '2024-02-29',
      '2025-02-28',
      '2026-02-28',
      '2027-02-28',
      '2028-02-29',
    ]);

    // Custom 5-month interval starting Jan 31, 2026 -> Jun 30, Nov 30, Apr 30, Sep 30, Feb 29 (2028 leap!)
    const custom5 = calculateBillingCycles(
      parseCalendarDate('2026-01-31')!,
      MaintenanceFrequency.CUSTOM,
      5,
      null,
      refBefore,
      6
    );
    expect(custom5.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))).toEqual([
      '2026-01-31',
      '2026-06-30',
      '2026-11-30',
      '2027-04-30',
      '2027-09-30',
      '2028-02-29',
    ]);
  });

  test('End date caps final cycle periodEnd and includes exact endDate across autumn DST', () => {
    // Mid-cycle end date caps periodEnd
    const midEnd = calculateBillingCycles(
      parseCalendarDate('2026-01-01')!,
      MaintenanceFrequency.MONTHLY,
      1,
      parseCalendarDate('2026-03-15')!,
      parseCalendarDate('2025-12-01')!
    );
    expect(midEnd.upcomingCycles).toHaveLength(3);
    expect(formatUtcYyyyMmDd(midEnd.upcomingCycles[2].dueDate)).toBe('2026-03-01');
    expect(formatUtcYyyyMmDd(midEnd.upcomingCycles[2].periodEnd)).toBe('2026-03-15');

    // Exact cycle boundary on Nov 1 across autumn DST (Oct 25 in CET/CEST)
    const autumnDst = calculateBillingCycles(
      parseCalendarDate('2026-10-01')!,
      MaintenanceFrequency.MONTHLY,
      1,
      parseCalendarDate('2026-11-01')!,
      parseCalendarDate('2026-09-01')!
    );
    expect(autumnDst.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))).toEqual([
      '2026-10-01',
      '2026-11-01',
    ]);
    expect(formatUtcYyyyMmDd(autumnDst.upcomingCycles[1].periodEnd)).toBe('2026-11-01');
  });

  test('Due Today vs Accrued (Past Due) vs Next Due status classification is accurate', () => {
    const res = calculateBillingCycles(
      parseCalendarDate('2026-10-07')!,
      MaintenanceFrequency.MONTHLY,
      1,
      null,
      parseCalendarDate('2026-12-07')!,
      2
    );

    expect(res.elapsedCycles).toHaveLength(3);
    expect(res.elapsedCycles[0].statusText).toBe('Accrued (Past Due)');
    expect(res.elapsedCycles[0].isDueToday).toBe(false);
    expect(res.elapsedCycles[1].statusText).toBe('Accrued (Past Due)');
    expect(res.elapsedCycles[2].statusText).toBe('Due Today');
    expect(res.elapsedCycles[2].isDueToday).toBe(true);

    expect(res.upcomingCycles).toHaveLength(2);
    expect(formatUtcYyyyMmDd(res.upcomingCycles[0].dueDate)).toBe('2027-01-07');
    expect(res.upcomingCycles[0].statusText).toBe('Next Due');
    expect(res.upcomingCycles[1].statusText).toBe('Upcoming');
    expect(formatUtcYyyyMmDd(res.nextDueDate)).toBe('2027-01-07');
  });

  test('formatCadenceLabel produces clear labels for all 7 frequencies', () => {
    expect(formatCadenceLabel('WEEKLY')).toBe('Weekly (every 7 days)');
    expect(formatCadenceLabel('BIWEEKLY')).toBe('Bi-weekly (every 14 days)');
    expect(formatCadenceLabel('MONTHLY')).toBe('Monthly');
    expect(formatCadenceLabel('QUARTERLY')).toBe('Quarterly (every 3 months)');
    expect(formatCadenceLabel('BIANNUAL')).toBe('Biannually (every 6 months)');
    expect(formatCadenceLabel('ANNUAL')).toBe('Annually (every 12 months)');
    expect(formatCadenceLabel('CUSTOM', 1)).toBe('Every 1 Month');
    expect(formatCadenceLabel('CUSTOM', 4)).toBe('Every 4 Months');
  });
});

describe('Frontend BillingSchedule Parity with Backend', () => {
  const testMatrix: Array<{
    label: string;
    start: string;
    freq: MaintenanceFrequency;
    interval: number;
    end: string | null;
    ref: string;
  }> = [
    { label: 'Monthly default with stale interval=2', start: '2026-12-07', freq: MaintenanceFrequency.MONTHLY, interval: 2, end: null, ref: '2026-12-07' },
    { label: 'Monthly month-end Jan 31', start: '2026-01-31', freq: MaintenanceFrequency.MONTHLY, interval: 1, end: '2026-07-31', ref: '2026-04-15' },
    { label: 'Weekly across DST', start: '2026-03-15', freq: MaintenanceFrequency.WEEKLY, interval: 1, end: '2026-05-01', ref: '2026-04-01' },
    { label: 'Bi-Weekly past start', start: '2026-10-01', freq: MaintenanceFrequency.BIWEEKLY, interval: 1, end: null, ref: '2026-12-07' },
    { label: 'Quarterly month-end Aug 31', start: '2026-08-31', freq: MaintenanceFrequency.QUARTERLY, interval: 3, end: null, ref: '2026-12-07' },
    { label: 'Biannual full year', start: '2026-01-01', freq: MaintenanceFrequency.BIANNUAL, interval: 6, end: '2027-12-31', ref: '2026-12-07' },
    { label: 'Annual leap day Feb 29', start: '2024-02-29', freq: MaintenanceFrequency.ANNUAL, interval: 12, end: null, ref: '2026-12-07' },
    { label: 'Custom 4 months future start', start: '2027-01-31', freq: MaintenanceFrequency.CUSTOM, interval: 4, end: null, ref: '2026-12-07' },
    { label: 'Custom 2 months ended in past', start: '2026-01-15', freq: MaintenanceFrequency.CUSTOM, interval: 2, end: '2026-06-30', ref: '2026-12-07' },
  ];

  test.each(testMatrix)('Frontend and backend match identically for: $label', ({ start, freq, interval, end, ref }) => {
    const serverRes = recurringBillingService.calculateBillingCycles(
      parseCalendarDate(start)!,
      freq,
      interval,
      end ? parseCalendarDate(end) : null,
      parseCalendarDate(ref)!
    );

    const clientRes = ClientBillingSchedule.calculateBillingCycles(start, freq, interval, end || '', ref);

    expect(clientRes.error).toBeNull();
    expect(clientRes.nextDueDateIso).toBe(formatUtcYyyyMmDd(serverRes.nextDueDate));
    expect(clientRes.elapsed.map((c: any) => c.dueDateIso)).toEqual(
      serverRes.elapsedCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))
    );
    expect(clientRes.elapsed.map((c: any) => c.periodEndIso)).toEqual(
      serverRes.elapsedCycles.map((c) => formatUtcYyyyMmDd(c.periodEnd))
    );
    expect(clientRes.upcoming.map((c: any) => c.dueDateIso)).toEqual(
      serverRes.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.dueDate))
    );
    expect(clientRes.upcoming.map((c: any) => c.periodEndIso)).toEqual(
      serverRes.upcomingCycles.map((c) => formatUtcYyyyMmDd(c.periodEnd))
    );
  });

  test('Frontend returns clear error when endDate < startDate and formats local today accurately', () => {
    const errRes = ClientBillingSchedule.calculateBillingCycles('2026-12-10', 'MONTHLY', 1, '2026-12-01', '2026-12-07');
    expect(errRes.error).toContain('Contract end date cannot be earlier than the billing start date');
    expect(errRes.elapsed).toHaveLength(0);
    expect(errRes.upcoming).toHaveLength(0);

    // Local midnight date must NOT shift backwards like toISOString() does in positive UTC offsets
    const earlyMorningLocal = new Date(2026, 11, 7, 0, 15, 0);
    expect(ClientBillingSchedule.getTodayLocalYyyyMmDd(earlyMorningLocal)).toBe('2026-12-07');
  });
});

describe('MaintenanceService & MaintenanceModel Interval Enforcement', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    jest.clearAllMocks();
  });

  test('MaintenanceService.createSchedule stores canonical intervalMonths=1 for MONTHLY and accurate future nextDueDate', async () => {
    mockedQuery
      // ClientModel.existsForTenant
      .mockResolvedValueOnce({ rows: [{ id: 'client-1' }], rowCount: 1 } as any)
      // MaintenanceModel.createSchedule
      .mockResolvedValueOnce({ rows: [{ id: 'sched-new' }], rowCount: 1 } as any);

    const outcome = await MaintenanceService.createSchedule({
      user: { id: 'u1', role: UserRole.TENANT_OWNER, projectScope: 'ALL' },
      tenantId: 'tenant-1',
      body: {
        title: 'Monthly Cloud Retainer',
        clientId: 'client-1',
        frequency: 'MONTHLY',
        intervalMonths: '2', // Stale client input must be ignored for MONTHLY
        chargeAmount: '25000',
        taxRate: '16',
        startDate: '2099-01-31',
        nextDueDate: '2099-01-31',
        autoSendEmail: 'true',
      },
    });

    expect(outcome.success).toBe(true);
    const insertCall = mockedQuery.mock.calls[1];
    expect(insertCall[0]).toContain('INSERT INTO maintenance_schedules');
    // $5 is frequency, $6 is interval_months
    expect(insertCall[1]?.[4]).toBe('MONTHLY');
    expect(insertCall[1]?.[5]).toBe(1);
    // $10 is startdate, $11 is next_due_date (both UTC midnight 2099-01-31)
    expect((insertCall[1]?.[10] as Date).toISOString()).toBe('2099-01-31T00:00:00.000Z');
    expect((insertCall[1]?.[11] as Date).toISOString()).toBe('2099-01-31T00:00:00.000Z');
  });

  test('MaintenanceService.createSchedule rejects invalid calendar date like 2026-02-30', async () => {
    mockedQuery.mockResolvedValueOnce({ rows: [{ id: 'client-1' }], rowCount: 1 } as any);

    const outcome = await MaintenanceService.createSchedule({
      user: { id: 'u1', role: UserRole.TENANT_OWNER, projectScope: 'ALL' },
      tenantId: 'tenant-1',
      body: {
        title: 'Invalid Date Retainer',
        clientId: 'client-1',
        frequency: 'MONTHLY',
        chargeAmount: '10000',
        startDate: '2026-02-30',
      },
    });

    expect(outcome.success).toBe(false);
    expect(outcome.error).toContain('valid billing start date');
  });

  test('MaintenanceModel.findDueAutoInvoiceSchedules enforces end_date and getStats normalizes MRR by frequency', async () => {
    mockedQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as any)
      .mockResolvedValueOnce({ rows: [{ active_count: 2, total_mrr: '15000.00', total_schedules: 2 }], rowCount: 1 } as any);

    await MaintenanceModel.findDueAutoInvoiceSchedules('tenant-1');
    expect(mockedQuery.mock.calls[0][0]).toContain('(m.end_date IS NULL OR m.next_due_date <= m.end_date)');

    await MaintenanceModel.getStats('tenant-1');
    const mrrSql = mockedQuery.mock.calls[1][0];
    expect(mrrSql).toContain("WHEN 'QUARTERLY' THEN charge_amount / 3.0");
    expect(mrrSql).toContain("WHEN 'ANNUAL' THEN charge_amount / 12.0");
    expect(mrrSql).toContain("WHEN 'CUSTOM' THEN charge_amount / GREATEST(COALESCE(interval_months, 1), 1)");
  });

  test('Maintenance EJS templates include shared billing-schedule.js and initialize intervalMonths to 1', async () => {
    const viewsRoot = path.resolve(process.cwd(), 'src', 'views');
    const helpers = {
      hasModuleAccess: () => true,
      formatKES: (v: number) => `KES ${v.toFixed(2)}`,
    };

    const indexHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/maintenance/index.ejs'), {
      ...helpers,
      stats: { activeCount: 0, totalMRR: 0, totalSchedules: 0 },
      clients: [{ id: 'c1', name: 'Acme' }],
      projects: [],
      schedules: [],
      filters: {},
      pagination: null,
    });

    expect(indexHtml).toContain('/js/billing-schedule.js');
    expect(indexHtml).toContain('id="intervalMonths" name="intervalMonths" class="form-input" value="1"');
    expect(indexHtml).not.toContain('result.nextDueDate.toISOString()');

    const editHtml = await ejs.renderFile(path.join(viewsRoot, 'pages/maintenance/edit.ejs'), {
      ...helpers,
      schedule: {
        id: 's1',
        title: 'SLA',
        clientId: 'c1',
        clientName: 'Acme',
        projectId: null,
        frequency: 'MONTHLY',
        intervalMonths: 1,
        status: 'ACTIVE',
        chargeAmount: 5000,
        taxRate: 16,
        notifyDaysBefore: 7,
        startDate: new Date('2026-11-01T00:00:00.000Z'),
        nextDueDate: new Date('2026-12-01T00:00:00.000Z'),
        endDate: null,
        notes: '',
        autoInvoice: true,
        autoSendEmail: true,
        invoiceCount: 0,
        lastInvoiceNumber: null,
      },
      clients: [{ id: 'c1', name: 'Acme', is_active: true }],
      projects: [],
    });

    expect(editHtml).toContain('/js/billing-schedule.js');
    expect(editHtml).toContain('/js/maintenance-edit.js?v=2.1');
  });
});
