import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/errors';
import { isIsoDate, toIsoDate } from './dates';
import { cleanAmountInput, formatAmount, formatBalance, isValidAmount, sumAmounts } from './money';

describe('money', () => {
  it('validates amounts like the API, at the currency precision', () => {
    expect(isValidAmount('1250.50', 2)).toBe(true);
    expect(isValidAmount('1,250.5', 2)).toBe(true);
    expect(isValidAmount('0', 2)).toBe(true);
    expect(isValidAmount('1250.505', 2)).toBe(false);
    expect(isValidAmount('-5', 2)).toBe(false);
    expect(isValidAmount('01', 2)).toBe(false);
    expect(isValidAmount('1e3', 2)).toBe(false);
    expect(isValidAmount('', 2)).toBe(false);
  });

  it('adds exactly, with no float drift', () => {
    expect(sumAmounts(['0.10', '0.20']).toFixed()).toBe('0.3');
    expect(sumAmounts(['2500.50', null, '', 'abc']).toFixed()).toBe('2500.5');
  });

  it('formats without rounding', () => {
    expect(formatAmount('1234567.5')).toBe('1,234,567.50');
    expect(formatAmount('10.12345678')).toBe('10.12345678');
    expect(formatAmount('0')).toBe('0.00');
    expect(formatAmount('-300')).toBe('-300.00');
    expect(formatBalance('-300')).toBe('300.00 Cr');
    expect(formatBalance('1250')).toBe('1,250.00 Dr');
    expect(cleanAmountInput(' 1,000 ')).toBe('1000');
  });
});

describe('dates', () => {
  it('builds local AD dates and rejects impossible ones', () => {
    expect(toIsoDate(new Date(2026, 9, 7))).toBe('2026-10-07');
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2028-02-29')).toBe(true);
  });
});

describe('ApiError', () => {
  it('maps validation details to field errors', () => {
    const e = new ApiError({
      status: 400, code: 'VALIDATION_FAILED', message: 'bad',
      details: [{ path: 'lines.0.amount', message: 'amount must be a decimal string' }, { path: 'name', message: 'required' }],
    });
    expect(e.fieldErrors).toEqual({ 'lines.0.amount': 'amount must be a decimal string', name: 'required' });
    expect(new ApiError({ status: 409, code: 'STALE_ROW_VERSION', message: 'x' }).userMessage).toMatch(/changed this record/);
  });
});
