import {
  addMonthsAnchored,
  duePeriods,
  isIsoDate,
  plannedQuantity,
  priceEntry,
  quoteUnitPrice,
} from '../src/utils/expensePeriods';

describe('duePeriods: PER_DAY / PER_WEEK split by calendar month', () => {
  it('accrues only completed months for an open-ended daily hire', () => {
    const periods = duePeriods({ basis: 'PER_DAY', startDate: '2026-03-15', endDate: null, accruedThrough: null, asOf: '2026-05-10' });
    expect(periods).toEqual([
      { start: '2026-03-15', end: '2026-03-31', quantity: 17 },
      { start: '2026-04-01', end: '2026-04-30', quantity: 30 },
    ]);
  });

  it('posts the final partial month when the plan ends', () => {
    const periods = duePeriods({ basis: 'PER_DAY', startDate: '2026-03-03', endDate: '2026-03-17', accruedThrough: null, asOf: '2026-03-17' });
    expect(periods).toEqual([{ start: '2026-03-03', end: '2026-03-17', quantity: 15 }]);
  });

  it('does not post a period whose end date is still in the future', () => {
    expect(duePeriods({ basis: 'PER_DAY', startDate: '2026-03-03', endDate: '2026-03-17', accruedThrough: null, asOf: '2026-03-16' })).toEqual([]);
  });

  it('resumes after accruedThrough without double-counting', () => {
    const periods = duePeriods({ basis: 'PER_WEEK', startDate: '2026-03-15', endDate: null, accruedThrough: '2026-03-31', asOf: '2026-05-01' });
    expect(periods).toEqual([{ start: '2026-04-01', end: '2026-04-30', quantity: 4.29 }]);
  });
});

describe('duePeriods: PER_MONTH / PER_YEAR anchored on start date', () => {
  it('anchors monthly periods on the start day', () => {
    const periods = duePeriods({ basis: 'PER_MONTH', startDate: '2026-01-15', endDate: null, accruedThrough: null, asOf: '2026-03-20' });
    expect(periods).toEqual([
      { start: '2026-01-15', end: '2026-02-14', quantity: 1 },
      { start: '2026-02-15', end: '2026-03-14', quantity: 1 },
    ]);
  });

  it('pro-rates a final partial month', () => {
    const periods = duePeriods({ basis: 'PER_MONTH', startDate: '2026-04-01', endDate: '2026-05-15', accruedThrough: '2026-04-30', asOf: '2026-06-01' });
    expect(periods).toEqual([{ start: '2026-05-01', end: '2026-05-15', quantity: 0.48 }]);
  });

  it('clamps month-end anchors', () => {
    expect(addMonthsAnchored('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsAnchored('2026-01-31', 2)).toBe('2026-03-31');
  });

  it('accrues a yearly plan once the year is complete', () => {
    expect(duePeriods({ basis: 'PER_YEAR', startDate: '2025-06-01', endDate: null, accruedThrough: null, asOf: '2026-06-01' })).toEqual([
      { start: '2025-06-01', end: '2026-05-31', quantity: 1 },
    ]);
  });
});

describe('pricing helpers', () => {
  it('plans quantities for quotations', () => {
    expect(plannedQuantity('PER_DAY', '2026-03-03', '2026-03-17')).toBe(15);
    expect(plannedQuantity('PER_MONTH', '2026-01-01', '2026-03-31')).toBe(3);
    expect(plannedQuantity('PER_MONTH', '2026-01-01', null)).toBe(1);
  });

  it('extracts VAT from gross amounts and prices quote lines net of VAT plus markup', () => {
    expect(priceEntry(3000, 1, 15, 16)).toEqual({ amount: 45000, vatAmount: 6206.9 });
    expect(priceEntry(3000, 2, 1, 0)).toEqual({ amount: 6000, vatAmount: 0 });
    expect(quoteUnitPrice(1160, 160, 10)).toBe(1100);
  });

  it('validates ISO dates strictly', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('15/03/2026')).toBe(false);
  });
});
