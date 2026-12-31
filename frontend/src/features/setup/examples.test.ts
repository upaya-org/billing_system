import { describe, expect, it } from 'vitest';
import { exampleFor } from './examples';

describe('exampleFor', () => {
  it('follows the country chosen in step 1', () => {
    expect(exampleFor('LK', 'branches.code')).toBe('e.g. CMB');
    expect(exampleFor('NP', 'branches.code')).toBe('e.g. KTM');
    expect(exampleFor('NP', 'company.email')).toBe('e.g. accounts@example.com');
  });
  it('has nothing for a country without one, or an unknown marker', () => {
    expect(exampleFor('LK', 'numbering.companyCode')).toBeUndefined();
    expect(exampleFor('LK', 'nope')).toBeUndefined();
    expect(exampleFor(null, 'branches.code')).toBeUndefined();
  });
});
