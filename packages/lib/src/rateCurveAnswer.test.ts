import { describe, expect, it } from 'vitest';
import {
  RateCurveAnswerError,
  parseRateCurveAnswer,
  parseRateCurveHistoryAnswer,
  parseRateCurveRule,
} from './rateCurveAnswer';

// The index's own tests run its REAL output through these parsers
// (apps/indexer/test/rateCurve.test.ts); these cases pin the refusals.

const ASSET = '0x' + '11'.repeat(20);

function rule(over: Record<string, unknown> = {}) {
  return {
    lookbackMinDays: 90,
    weight: 'interest-paid',
    provisional: true,
    excludes: ['open-loans'],
    interestSources: ['LoanRepaid'],
    interestNotYetCounted: ['swap-to-repay'],
    withheldReasons: ['not-enough-loans'],
    points: [{ days: 30, termRange: [15, 60], lookbackDays: 90 }],
    ...over,
  };
}

function own(over: Record<string, unknown> = {}) {
  return {
    days: 30,
    termRange: [15, 60],
    lookbackDays: 90,
    state: 'shown',
    reason: null,
    p25Bps: 500,
    medianBps: 600,
    p75Bps: 700,
    loans: 6,
    lenders: 6,
    borrowers: 6,
    leftOut: { oneAddress: 0, openingPartiesUnknown: 0 },
    ...over,
  };
}

function answer(over: Record<string, unknown> = {}, ownOver: Record<string, unknown> = {}) {
  return {
    chainId: 84532,
    asset: ASSET,
    notice: 'observed-averages-not-advice-forecast-or-offer',
    computed: true,
    day: 20_000,
    asOf: 1_728_000_000,
    reference: {
      source: 'outside-rate-reference',
      terms: [{ days: 30, state: 'not-published', valueBps: null, a24Bps: null, a90Bps: null, weightBps: null }],
    },
    ownLoans: { source: 'platform-repaid-loans', rule: rule(), terms: [own(ownOver)] },
    ...over,
  };
}

function refusal(f: () => unknown): string {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(RateCurveAnswerError);
    return (e as RateCurveAnswerError).what;
  }
  throw new Error('not refused');
}

describe('the rate curve answer', () => {
  it('reads the rule as named lists and scalar settings in order', () => {
    const r = parseRateCurveRule(rule());
    expect(r.settings).toEqual([
      { key: 'lookbackMinDays', value: 90 },
      { key: 'weight', value: 'interest-paid' },
    ]);
    expect(r.interestNotYetCounted).toEqual(['swap-to-repay']);
    expect(r.withheldReasons).toEqual(['not-enough-loans']);
  });

  it('refuses a missing named list and a nested setting it does not know', () => {
    const { withheldReasons: _w, ...noReasons } = rule();
    expect(refusal(() => parseRateCurveRule(noReasons))).toBe('rule withheld reasons');
    expect(refusal(() => parseRateCurveRule(rule({ interestNotCounted: ['x'] })))).toBe('rule setting interestNotCounted');
  });

  it('parses a whole answer and checks the scope asked for', () => {
    expect(parseRateCurveAnswer(answer(), { chainId: 84532, asset: ASSET.toUpperCase().replace('0X', '0x') }).asset).toBe(ASSET);
    expect(refusal(() => parseRateCurveAnswer(answer(), { chainId: 1, asset: ASSET }))).toMatch(/another network/);
  });

  it('never lets a point carry a figure or a reason it should not', () => {
    expect(refusal(() => parseRateCurveAnswer(answer({}, { medianBps: null })))).toMatch(/without its figures/);
    expect(refusal(() => parseRateCurveAnswer(answer({}, { p25Bps: 800 })))).toMatch(/out of order/);
    expect(
      refusal(() =>
        parseRateCurveAnswer(answer({}, { state: 'withheld', reason: 'not-enough-loans', p25Bps: null, medianBps: 600, p75Bps: null })),
      ),
    ).toMatch(/carries a figure/);
    // A withheld point names one of the rule's reasons, and only it does.
    expect(
      refusal(() =>
        parseRateCurveAnswer(answer({}, { state: 'withheld', reason: 'other', p25Bps: null, medianBps: null, p75Bps: null })),
      ),
    ).toBe('own-loans term 0 reason');
    expect(refusal(() => parseRateCurveAnswer(answer({}, { reason: 'not-enough-loans' })))).toBe('own-loans term 0 reason');
    // A computed point states what its count left out.
    expect(refusal(() => parseRateCurveAnswer(answer({}, { leftOut: null })))).toBe('own-loans term 0 left out');
  });

  it("reads the reading's added fields, as null from an index that predates them", () => {
    const old = parseRateCurveAnswer(answer());
    expect(old.reference.terms[0]).toMatchObject({ longBps: null, longWindowDays: null, unusual: null, readAt: null, block: null });
    const read = {
      days: 30,
      state: 'available',
      valueBps: 500,
      a24Bps: 510,
      a90Bps: null,
      weightBps: 7500,
      longBps: 480,
      longWindowDays: 60,
      unusual: 'calm',
      readAt: 1_728_000_000,
      block: 99,
    };
    const p = parseRateCurveAnswer(answer({ reference: { source: 'outside-rate-reference', terms: [read] } }));
    expect(p.reference.terms[0]).toEqual(read);
    expect(
      refusal(() => parseRateCurveAnswer(answer({ reference: { source: 'outside-rate-reference', terms: [{ ...read, unusual: 'odd' }] } }))),
    ).toBe('reference term 0 unusual');
  });

  it('reads the history newest first and checks its term', () => {
    const body = {
      chainId: 84532,
      asset: ASSET,
      days: 30,
      termRange: [15, 60],
      lookbackDays: 90,
      notice: 'observed-averages-not-advice-forecast-or-offer',
      rule: rule(),
      rows: [1, 3, 2].map((day) => ({
        day,
        reference: { state: 'not-published', valueBps: null, a24Bps: null, a90Bps: null, weightBps: null },
        ownLoans: own(),
      })),
    };
    expect(parseRateCurveHistoryAnswer(body, { chainId: 84532, asset: ASSET, days: 30 }).rows.map((r) => r.day)).toEqual([3, 2, 1]);
    expect(refusal(() => parseRateCurveHistoryAnswer(body, { chainId: 84532, asset: ASSET, days: 7 }))).toMatch(/another term/);
  });
});
