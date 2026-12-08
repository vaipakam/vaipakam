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
  readingDue,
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
      lastReadingAt: 7n, counted: 5n, needed: 24n,
    });
    expect(v).toMatchObject({ held: 2, readsAs: 1, failingHours: 3, lowered: true, holdUntil: 99, counted: 5, needed: 24 });
  });
});

describe('readingDue', () => {
  it('waits for the drawn minute, then reads once in the hour', () => {
    const v = view();
    expect(readingDue(v, T0 + 9 * 60, 10)).toBe(false);
    expect(readingDue(v, T0 + 10 * 60, 10)).toBe(true);
    // A reading this hour, by anyone: nothing more this hour.
    expect(readingDue(view({ lastReadingAt: T0 + 5 }), T0 + 20 * 60, 10)).toBe(false);
    // Last hour's reading does not count for this one.
    expect(readingDue(view({ lastReadingAt: T0 - 5 }), T0 + 20 * 60, 10)).toBe(true);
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
