import { describe, expect, it } from 'vitest';
import { assertCompoundTerms, D1_MAX_COMPOUND_TERMS, widestCompoundSelect } from './d1Limits';

const union = (n: number) => Array.from({ length: n }, (_, i) => `SELECT ${i}`).join(' UNION ALL ');

describe('widestCompoundSelect', () => {
  it('counts the terms of one compound SELECT, whichever operator joins them', () => {
    expect(widestCompoundSelect('SELECT 1')).toBe(1);
    expect(widestCompoundSelect(union(5))).toBe(5);
    expect(widestCompoundSelect('select 1 union select 2 except select 3 intersect select 4')).toBe(4);
  });

  it('counts each bracketed SELECT and each statement on its own', () => {
    expect(widestCompoundSelect(`SELECT * FROM (${union(4)}) UNION ALL SELECT * FROM (${union(3)})`)).toBe(4);
    expect(widestCompoundSelect(`${union(3)}; ${union(3)}`)).toBe(3);
    expect(widestCompoundSelect(`SELECT 1 WHERE 1 IN (${union(2)}) UNION SELECT 2 UNION SELECT 3`)).toBe(3);
  });

  it('ignores comments, text and quoted names', () => {
    expect(widestCompoundSelect(`SELECT 'a UNION b', "union" /* UNION ( */ -- UNION it's\n FROM t`)).toBe(1);
  });
});

describe('assertCompoundTerms', () => {
  it('allows the limit and refuses one more', () => {
    expect(() => assertCompoundTerms(union(D1_MAX_COMPOUND_TERMS))).not.toThrow();
    expect(() => assertCompoundTerms(union(D1_MAX_COMPOUND_TERMS + 1))).toThrow('too many terms in compound SELECT');
  });
});
