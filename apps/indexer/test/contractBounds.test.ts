/**
 * Drift check for `src/contractBounds.ts` (Codex #4884 r6): every fixed
 * bound the indexer's intake mirrors is read back from the Solidity source
 * here, so a contract change to a ceiling, an "either" mark or an enum
 * fails this test instead of leaving the book out of step with the chain.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DUE_BY_MIN_TERM_DAYS,
  ENUM_MAX,
  intakeTermDays,
  LIFECYCLE_FLEX_MASK,
  LIFECYCLE_FLEX_PARTIAL_REPAY,
  LIFECYCLE_FLEX_PREPAY_LISTING,
  LIFECYCLE_FLEX_SHORTER_TERM,
  MAX_INTEREST_BPS,
  MAX_OFFER_DURATION_DAYS_CEIL,
} from '../src/contractBounds';

const SRC = join(__dirname, '../../../contracts/src');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');
const LIB_VAIPAKAM = read('libraries/LibVaipakam.sol');
const LIB_DUE_BY = read('libraries/LibDueBy.sol');
const RATE_REFERENCE = read('interfaces/IRateReference.sol');

/** The value of `NAME` from a `<type> [internal] constant NAME = <n>;` line. */
function constant(src: string, name: string): number {
  const m = src.match(new RegExp(`\\bconstant\\s+${name}\\s*=\\s*([0-9_]+)\\s*;`));
  if (!m) throw new Error(`constant ${name} not found`);
  return Number(m[1].replace(/_/g, ''));
}

/** The highest member index of `enum NAME { ... }`. */
function enumMax(src: string, name: string): number {
  const m = src.match(new RegExp(`\\benum\\s+${name}\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`enum ${name} not found`);
  const members = m[1]
    .replace(/\/\/[^\n]*/g, '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return members.length - 1;
}

describe('contract bounds match the contracts', () => {
  it('the term ceiling and the due-by least term', () => {
    expect(MAX_OFFER_DURATION_DAYS_CEIL).toBe(constant(LIB_VAIPAKAM, 'MAX_OFFER_DURATION_DAYS_CEIL'));
    expect(DUE_BY_MIN_TERM_DAYS).toBe(constant(LIB_DUE_BY, 'MIN_TERM_DAYS'));
  });

  it('the "either" marks and their mask', () => {
    expect(LIFECYCLE_FLEX_PARTIAL_REPAY).toBe(constant(LIB_VAIPAKAM, 'LIFECYCLE_FLEX_PARTIAL_REPAY'));
    expect(LIFECYCLE_FLEX_PREPAY_LISTING).toBe(constant(LIB_VAIPAKAM, 'LIFECYCLE_FLEX_PREPAY_LISTING'));
    expect(LIFECYCLE_FLEX_SHORTER_TERM).toBe(constant(LIB_VAIPAKAM, 'LIFECYCLE_FLEX_SHORTER_TERM'));
    expect(LIFECYCLE_FLEX_MASK).toBe(constant(LIB_VAIPAKAM, 'LIFECYCLE_FLEX_MASK'));
  });

  it('the rate ceiling', () => {
    expect(MAX_INTEREST_BPS).toBe(constant(LIB_VAIPAKAM, 'MAX_INTEREST_BPS'));
  });

  it('every enum an order carries', () => {
    expect(ENUM_MAX.OfferType).toBe(enumMax(LIB_VAIPAKAM, 'OfferType'));
    expect(ENUM_MAX.AssetType).toBe(enumMax(LIB_VAIPAKAM, 'AssetType'));
    expect(ENUM_MAX.FillMode).toBe(enumMax(LIB_VAIPAKAM, 'FillMode'));
    expect(ENUM_MAX.PeriodicInterestCadence).toBe(enumMax(LIB_VAIPAKAM, 'PeriodicInterestCadence'));
    expect(ENUM_MAX.LinkKind).toBe(enumMax(RATE_REFERENCE, 'LinkKind'));
  });
});

describe('intakeTermDays (LibDueBy.createTerm)', () => {
  const now = 1_800_000_000;
  it('keeps a named term', () => {
    expect(intakeTermDays(30, 0n, now)).toBe(30);
  });
  it('takes the whole days left to a due-by date, rounded down', () => {
    expect(intakeTermDays(0, BigInt(now + 5 * 86_400 + 3_600), now)).toBe(5);
  });
  it('is zero for a date not after now', () => {
    expect(intakeTermDays(0, BigInt(now), now)).toBe(0);
  });
});
