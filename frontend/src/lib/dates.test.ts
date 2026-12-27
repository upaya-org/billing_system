import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, monthlyPeriodEnds } from './dates';

describe('monthlyPeriodEnds', () => {
  it('calendar year gives 12 month ends', () => {
    const ends = monthlyPeriodEnds('2026-01-01', '2026-12-31');
    expect(ends).toHaveLength(12);
    expect(ends[1]).toBe('2026-02-28');
    expect(ends.at(-1)).toBe('2026-12-31');
  });
  it('mid-month start runs 16th to 15th', () => {
    const ends = monthlyPeriodEnds('2026-07-16', '2027-07-15');
    expect(ends).toHaveLength(12);
    expect(ends[0]).toBe('2026-08-15');
    expect(ends.at(-1)).toBe('2027-07-15');
  });
  it('clamps the 31st in short months', () => {
    expect(monthlyPeriodEnds('2026-01-31', '2026-04-29')).toEqual(['2026-02-27', '2026-03-30', '2026-04-29']);
  });
  it('odd end date becomes a short final period', () => {
    expect(monthlyPeriodEnds('2026-01-01', '2026-02-10')).toEqual(['2026-01-31', '2026-02-10']);
  });
});

describe('formatDate', () => {
  it('shows "17 Dec 2026", and a dash when empty', () => {
    expect(formatDate('2026-12-17')).toBe('17 Dec 2026');
    expect(formatDate('2026-09-07')).toBe('7 Sep 2026');
    expect(formatDate(null)).toBe('–');
    expect(formatDateTime(undefined)).toBe('–');
    expect(formatDateTime(new Date(2026, 11, 17, 14, 5).toISOString())).toBe('17 Dec 2026 14:05');
  });
});
