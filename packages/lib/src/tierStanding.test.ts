import { describe, expect, it } from 'vitest';
import { parseEther } from 'viem';
import { explanationOf, tierState, type TierExplanation } from './tierStanding';

const explained = (over: Partial<TierExplanation> = {}): TierExplanation => ({
  canonical: true,
  counted: parseEther('2000'),
  countedTier: 2,
  holdingSince: 1_000,
  minHoldingEnds: 1_000 + 3 * 86_400,
  average: parseEther('2000'),
  averageTier: 2,
  lookbackTier: 2,
  effective: { tier: 2, bps: 1500n },
  heldBy: 'none',
  ...over,
});

describe('the tier the card states', () => {
  const base = { consent: true, home: true, effective: { tier: 2, bps: 1500n }, explain: explained() };
  it('states the protocol’s effective tier', () => {
    expect(tierState(base)).toEqual({ kind: 'applies', tier: 2, bps: 1500n, explained: true });
  });
  it('names the holding rule the protocol says holds the tier down', () => {
    const young = explained({ countedTier: 4, effective: { tier: 0, bps: 0n }, heldBy: 'too-young' });
    expect(tierState({ ...base, effective: { tier: 0, bps: 0n }, explain: young })).toEqual({
      kind: 'held-down',
      tier: 0,
      bps: 0n,
      counted: 4,
      held: { by: 'too-young', since: 1_000, ends: 1_000 + 3 * 86_400 },
    });
    const avg = explained({ countedTier: 4, averageTier: 2, lookbackTier: 3, heldBy: 'average' });
    expect(tierState({ ...base, explain: avg })).toMatchObject({ kind: 'held-down', counted: 4, held: { by: 'average', averageTier: 2 } });
    const dip = explained({ countedTier: 4, averageTier: 3, lookbackTier: 2, heldBy: 'lookback-dip' });
    expect(tierState({ ...base, explain: dip })).toMatchObject({ kind: 'held-down', held: { by: 'lookback-dip', lookbackTier: 2 } });
    const none = explained({ countedTier: 4, holdingSince: 0, effective: { tier: 0, bps: 0n }, heldBy: 'no-holding' });
    expect(tierState({ ...base, effective: { tier: 0, bps: 0n }, explain: none })).toMatchObject({ held: { by: 'no-holding' } });
  });
  it('names no rule for a reason this app does not know', () => {
    expect(tierState({ ...base, explain: explained({ countedTier: 4, heldBy: null }) })).toMatchObject({ kind: 'held-down', held: { by: 'unnamed' } });
  });
  it('uses no explanation that resolves another tier than the fee path applies', () => {
    expect(tierState({ ...base, explain: explained({ countedTier: 4, effective: { tier: 1, bps: 1000n }, heldBy: 'average' }) })).toEqual({
      kind: 'applies',
      tier: 2,
      bps: 1500n,
      explained: false,
    });
  });
  it('without the explanation, states the tier and that why could not be read', () => {
    expect(tierState({ ...base, explain: null })).toEqual({ kind: 'applies', tier: 2, bps: 1500n, explained: false });
  });
  it('says no tier applies while the consent is off, with the tier that would apply with it on, or that it is unread', () => {
    expect(tierState({ ...base, consent: false, effective: { tier: 0, bps: 0n } })).toEqual({ kind: 'consent-off', would: { tier: 2, bps: 1500n } });
    expect(tierState({ ...base, consent: false, explain: explained({ effective: { tier: 0, bps: 0n } }) })).toEqual({
      kind: 'consent-off',
      would: { tier: 0, bps: 0n },
    });
    // Unread is kept apart from a known tier 0, so the card can say so.
    expect(tierState({ ...base, consent: false, explain: null })).toEqual({ kind: 'consent-off', would: null });
  });
  it('away from the home network, states the copy sent from there', () => {
    expect(tierState({ ...base, home: false, explain: explained({ canonical: false, heldBy: 'mirror' }) })).toEqual({ kind: 'copy', tier: 2, bps: 1500n });
  });
  it('states nothing when a part did not answer', () => {
    expect(tierState({ ...base, home: null })).toEqual({ kind: 'unread' });
    expect(tierState({ ...base, effective: null })).toEqual({ kind: 'unread' });
  });
});

describe('the protocol’s explanation', () => {
  it('maps every rule the protocol names, in its order', () => {
    const raw = {
      canonical: true,
      countedBalance: 5n,
      balanceTier: 1,
      stakeStartSec: 7,
      minHoldingEndsSec: 9,
      twa: 4n,
      rawTier: 0,
      lookbackTier: 0,
      effTier: 0,
      effBps: 0,
    };
    const names = [0, 1, 2, 3, 4, 5, 6].map((heldBy) => explanationOf({ ...raw, heldBy }).heldBy);
    expect(names).toEqual(['none', 'no-holding', 'too-young', 'average', 'lookback-dip', 'mirror', null]);
    expect(explanationOf({ ...raw, heldBy: 2 })).toMatchObject({
      counted: 5n,
      countedTier: 1,
      holdingSince: 7,
      minHoldingEnds: 9,
      average: 4n,
      averageTier: 0,
    });
  });
});
