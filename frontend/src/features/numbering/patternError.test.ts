import { describe, expect, it } from 'vitest';
import { patternError, restartError } from './NumberSeriesPage';

describe('patternError', () => {
  it('accepts the Sri Lanka patterns', () => {
    expect(patternError('{YY}{MMM}_{BRANCH}_{SEQ}')).toBeUndefined();
    expect(patternError('{YY}{MMM}_{CODE}_{SEQ}')).toBeUndefined();
  });
  it('refuses spaces, a missing {SEQ} and unknown tokens', () => {
    expect(patternError('{YY} {SEQ}')).toBe('No spaces');
    expect(patternError('{YY}{MMM}_{CODE}')).toBe('The pattern must contain {SEQ}');
    expect(patternError('{YY}{MONTH}_{SEQ}')).toBe('Unknown token in the pattern');
  });
});

describe('restartError', () => {
  it('accepts patterns that print what the restart changes', () => {
    expect(restartError('{YY}{MMM}_{CODE}_{SEQ}', 'CalendarMonth')).toBeUndefined();
    expect(restartError('UCC-SI/{SEQ}/{FY}', 'FiscalYear')).toBeUndefined();
    expect(restartError('JV_{YY}{MMM}_{BRANCH}_{SEQ}', 'Monthly')).toBeUndefined();
    expect(restartError('INV-{SEQ}', 'Never')).toBeUndefined();
  });
  it('refuses patterns that would repeat numbers after a restart', () => {
    expect(restartError('INV-{MMM}-{SEQ}', 'CalendarMonth')).toMatch(/calendar-month/);
    expect(restartError('INV-{YY}-{SEQ}', 'FiscalYear')).toMatch(/\{FY\}/);
    expect(restartError('INV-{SEQ}', 'Yearly')).toMatch(/yearly/);
  });
});
