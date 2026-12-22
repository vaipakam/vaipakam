/**
 * What the keeper does about an asset's confidence tier now that the chain
 * proves it (#4083): when a reading is due, when a step is due, and what hold
 * the sale routes' evidence asks for. The tier itself is tested on chain
 * (DepthTieredLtv.t.sol); these are the keeper's decisions over its view.
 */
import { describe, expect, it } from 'vitest';
import {
  HOLD_NONE,
  HOLD_OUTSIDE_SOURCE,
  HOLD_RENEW_BEFORE_SEC,
  HOLD_SALE_ROUTE_SHORT,
  MAX_TIER,
  holdDecision,
  measuredStep,
  drawReadingMinutes,
  hourSaysNothing,
  NO_READING_SENDS,
  READING_GAP_SEC,
  READING_PENDING_SEC,
  readingStep,
  stepDue,
  toConfidenceView,
  type ConfidenceView,
} from '../src/tierEvidence';

const HOUR = 3600;
const T0 = 1_800_000_000 - (1_800_000_000 % HOUR); // the start of an hour

function view(over: Partial<ConfidenceView> = {}): ConfidenceView {
  return {
    held: 0,
    readsAs: 0,
    cap: 0,
    proven: 0,
    lapsed: false,
    failingHours: 0,
    lowered: false,
    loweredTo: 0,
    holdInForce: false,
    holdTier: 0,
    holdReason: HOLD_NONE,
    holdUntil: 0,
    lastReadingAt: 0,
    counted: 0,
    needed: 24,
    heldClearedUntil: 0,
    ...over,
  };
}

describe('measuredStep', () => {
  it('is 0 when the floor size does not clear, and the highest clearing size otherwise', () => {
    expect(measuredStep([200n, 50n, 50n, 50n], 100n)).toBe(0);
    expect(measuredStep([-1n, 50n, 50n, 50n], 100n)).toBe(0);
    expect(measuredStep([50n, 200n, 200n, 200n], 100n)).toBe(1);
    expect(measuredStep([50n, 50n, 50n, -1n], 100n)).toBe(2);
    expect(measuredStep([50n, 50n, 50n, 100n], 100n)).toBe(3);
  });
});

describe('toConfidenceView', () => {
  it('reads the struct the chain returns', () => {
    const v = toConfidenceView({
      held: 2, readsAs: 1, cap: 1, proven: 2, lapsed: false, failingHours: 3n, restoringHours: 0n,
      lowered: true, loweredTo: 1, holdInForce: true, holdTier: 0, holdReason: 1, holdUntil: 99n,
      lastReadingAt: 7n, counted: 5n, needed: 24n, heldClearedUntil: 1234n,
    });
    expect(v).toMatchObject({ held: 2, readsAs: 1, failingHours: 3, lowered: true, holdUntil: 99, counted: 5, needed: 24, heldClearedUntil: 1234 });
  });
});

describe('drawReadingMinutes', () => {
  it('draws the first in 0..37 and the second at least seven minutes later, never past 49', () => {
    for (const [a, b] of [[0, 0], [0, 0.999], [0.999, 0], [0.999, 0.999], [0.5, 0.5]]) {
      const seq = [a, b];
      const d = drawReadingMinutes(() => seq.shift() as number);
      expect(d.first).toBeGreaterThanOrEqual(0);
      expect(d.first).toBeLessThanOrEqual(37);
      expect(d.second - d.first).toBeGreaterThanOrEqual(7);
      expect(d.second).toBeLessThanOrEqual(49);
    }
  });
});

describe('readingStep', () => {
  const draw = { first: 10, second: 30 };
  it('waits for the first drawn minute, then reads first', () => {
    expect(readingStep(0, T0 + 9 * 60, draw, NO_READING_SENDS)).toBe(null);
    expect(readingStep(0, T0 + 10 * 60, draw, NO_READING_SENDS)).toBe('first');
    // Last hour's reading does not count for this one.
    expect(readingStep(T0 - 5, T0 + 20 * 60, draw, NO_READING_SENDS)).toBe('first');
  });

  it('waits while a sent reading has not landed, then counts it lost', () => {
    const sent = { lastSentSec: T0 + 10 * 60, secondSentSec: null };
    expect(readingStep(0, T0 + 12 * 60, draw, sent)).toBe(null);
    expect(readingStep(0, T0 + 10 * 60 + READING_PENDING_SEC, draw, sent)).toBe('first');
  });

  it('reads second at its drawn minute, the gap after the first landed', () => {
    const landedAt = T0 + 10 * 60 + 12;
    const sent = { lastSentSec: T0 + 10 * 60, secondSentSec: null };
    expect(readingStep(landedAt, T0 + 29 * 60, draw, sent)).toBe(null);
    expect(readingStep(landedAt, T0 + 30 * 60, draw, sent)).toBe('second');
    // A first that landed late moves the second past the gap.
    const late = T0 + 27 * 60;
    expect(readingStep(late, T0 + 30 * 60, draw, { ...sent, lastSentSec: T0 + 26 * 60 })).toBe(null);
    expect(readingStep(late, late + READING_GAP_SEC, draw, { ...sent, lastSentSec: T0 + 26 * 60 })).toBe('second');
  });

  it('stops once the second has landed, and sends it again if it was lost', () => {
    const second = T0 + 30 * 60;
    const sends = { lastSentSec: second, secondSentSec: second };
    expect(readingStep(second + 5, T0 + 50 * 60, draw, sends)).toBe(null);
    // Not landed: pending, then lost and sent again.
    expect(readingStep(T0 + 10 * 60, T0 + 33 * 60, draw, sends)).toBe(null);
    expect(readingStep(T0 + 10 * 60, second + READING_PENDING_SEC, draw, sends)).toBe('second');
  });

  it('after a restart a first already landed counts, and the second follows', () => {
    expect(readingStep(T0 + 10 * 60, T0 + 31 * 60, draw, NO_READING_SENDS)).toBe('second');
  });
});

describe('hourSaysNothing', () => {
  const h = (hasVerdict: boolean, verdict: number, failsDownTo: number) => ({ hasVerdict, verdict, failsDownTo });
  it('judges only a held step', () => {
    expect(hourSaysNothing(0, h(false, 0, 3))).toBe(false);
  });
  it('is true with no verdict, or a verdict that neither clears nor fails the held step', () => {
    expect(hourSaysNothing(2, h(false, 0, 3))).toBe(true);
    expect(hourSaysNothing(2, h(true, 0, 3))).toBe(true);
    expect(hourSaysNothing(2, h(true, 1, 2))).toBe(true);
  });
  it('is false when the hour cleared the held step or failed it', () => {
    expect(hourSaysNothing(2, h(true, 2, 3))).toBe(false);
    expect(hourSaysNothing(2, h(true, 3, 3))).toBe(false);
    expect(hourSaysNothing(2, h(true, 0, 1))).toBe(false);
  });
});

describe('stepDue', () => {
  it('is due only when the chain has counted the hours it needs', () => {
    expect(stepDue(view({ counted: 23 }))).toBe(false);
    expect(stepDue(view({ counted: 24 }))).toBe(true);
    expect(stepDue(view({ counted: 0, needed: 0 }))).toBe(false);
  });

  it('is not due while lapsed, failing, at the proven top, or capped by a lowering', () => {
    expect(stepDue(view({ counted: 24, lapsed: true }))).toBe(false);
    expect(stepDue(view({ counted: 24, failingHours: 1 }))).toBe(false);
    expect(stepDue(view({ held: MAX_TIER, proven: MAX_TIER, counted: 720, needed: 720 }))).toBe(false);
    expect(stepDue(view({ held: 1, counted: 24, lowered: true, loweredTo: 1 }))).toBe(false);
    // The top held but not yet proven: its proof is a step the chain calls.
    expect(stepDue(view({ held: MAX_TIER, proven: 2, counted: 720, needed: 720 }))).toBe(true);
  });
});

describe('holdDecision', () => {
  const NOW = T0 + 30 * 60;

  it('holds nothing and releases nothing when no route answered', () => {
    expect(holdDecision(view({ readsAs: 2, holdInForce: true }), null, false, NOW)).toBeNull();
  });

  it('holds at what the routes clear when that is below what the asset reads as', () => {
    expect(holdDecision(view({ readsAs: 2 }), 1, false, NOW)).toMatchObject({ tier: 1, reason: HOLD_SALE_ROUTE_SHORT });
    expect(holdDecision(view({ readsAs: 2 }), 0, false, NOW)).toMatchObject({ tier: 0, reason: HOLD_SALE_ROUTE_SHORT });
  });

  it('sends nothing when the routes clear what the asset reads as or more (a hold never raises)', () => {
    expect(holdDecision(view({ readsAs: 2 }), 2, false, NOW)).toBeNull();
    expect(holdDecision(view({ readsAs: 1 }), 3, false, NOW)).toBeNull();
  });

  it('holds the top back one step on an outside source, only at the top', () => {
    expect(holdDecision(view({ readsAs: 3 }), 3, true, NOW)).toMatchObject({ tier: 2, reason: HOLD_OUTSIDE_SOURCE });
    expect(holdDecision(view({ readsAs: 2 }), 3, true, NOW)).toBeNull();
  });

  it('renews a standing hold only shortly before it lapses', () => {
    const held = { readsAs: 2, holdInForce: true, holdTier: 1, holdReason: HOLD_SALE_ROUTE_SHORT };
    expect(holdDecision(view({ ...held, holdUntil: NOW + HOLD_RENEW_BEFORE_SEC + 1 }), 1, false, NOW)).toBeNull();
    expect(holdDecision(view({ ...held, holdUntil: NOW + HOLD_RENEW_BEFORE_SEC }), 1, false, NOW)).toMatchObject({
      tier: 1,
      why: 'renew',
    });
    // A different tier is sent at once.
    expect(holdDecision(view({ ...held, holdUntil: NOW + 10 * HOUR }), 0, false, NOW)).toMatchObject({ tier: 0 });
  });

  it('releases a hold the evidence no longer asks for', () => {
    expect(holdDecision(view({ readsAs: 2, holdInForce: true, holdTier: 1, holdReason: 1 }), 2, false, NOW)).toMatchObject({
      tier: 0,
      reason: HOLD_NONE,
    });
  });
});
