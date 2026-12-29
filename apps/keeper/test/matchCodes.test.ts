/**
 * The numbers the match and slot-fill passes read from the previews, pinned
 * against the contract's own enums: a member added, removed or moved there
 * fails here, not in a run.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MATCH_ERR_MATCHER_DISABLED,
  MATCH_ERR_NETWORK_CLOSING,
  MATCH_ERR_PAUSED,
  MATCH_ERR_SANCTIONED,
  isEntryGateRefusal,
} from '../src/matchCodes';
import {
  INTENT_ERR_DUE_BY_TOO_CLOSE,
  INTENT_ERR_LENDER_SIDE_REFUSED,
  MATCH_ERR_TERMS_TOO_FRESH,
  intentRefusalScope,
} from '../src/matcher';
import { MATCH_ERR_TERMS_NOT_ACCEPTED } from '../src/termsRefusal';

const SOURCE = readFileSync(
  new URL('../../../contracts/src/libraries/LibOfferMatch.sol', import.meta.url),
  'utf8',
);

/** An enum's members, in order, with comments dropped. */
function members(name: string): string[] {
  const body = new RegExp(`enum ${name} \\{([\\s\\S]*?)\\n    \\}`).exec(SOURCE)?.[1];
  if (body === undefined) throw new Error(`enum ${name} not found`);
  return body
    .replace(/\/\/.*$/gm, '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

describe('LibOfferMatch.MatchError', () => {
  const m = members('MatchError');
  it('has the members the passes read where they read them', () => {
    expect(m[MATCH_ERR_PAUSED]).toBe('Paused');
    expect(m[MATCH_ERR_SANCTIONED]).toBe('Sanctioned');
    expect(m[MATCH_ERR_MATCHER_DISABLED]).toBe('MatcherDisabled');
    expect(m[MATCH_ERR_NETWORK_CLOSING]).toBe('NetworkClosing');
    expect(m[MATCH_ERR_TERMS_TOO_FRESH]).toBe('TermsTooFresh');
    expect(m[MATCH_ERR_TERMS_NOT_ACCEPTED]).toBe('TermsNotAccepted');
    expect([m[0], m[4], m[6], m[11], m[18]]).toEqual([
      'Ok', 'AmountNoOverlap', 'CollateralBelowRequired', 'SelfTrade', 'CapacityExhausted',
    ]);
  });
  it('ends the run only on the answers that hold for every pair', () => {
    expect(m.filter((_, i) => isEntryGateRefusal(i))).toEqual(['Paused', 'Sanctioned', 'MatcherDisabled', 'NetworkClosing']);
  });
});

describe('LibOfferMatch.IntentError', () => {
  const m = members('IntentError');
  it('has the members the slot-fill pass reads where it reads them', () => {
    expect(m[INTENT_ERR_DUE_BY_TOO_CLOSE]).toBe('DueByTooClose');
    expect(m[INTENT_ERR_LENDER_SIDE_REFUSED]).toBe('LenderSideRefused');
    expect([m[9], m[14]]).toEqual(['BelowMinFill', 'CollateralUnresolvable']);
  });
  it('gives each member its reach', () => {
    const reach = (scope: string) => m.filter((_, i) => i !== 0 && intentRefusalScope(i) === scope);
    expect(reach('pass')).toEqual(['Paused', 'MatcherDisabled', 'IntentDisabled']);
    expect(reach('capacity')).toEqual(['CapacityExhausted']);
    expect(reach('intent')).toEqual([
      'Sanctioned', 'AggregatorPaused', 'Inactive', 'RetiredVpfiLending', 'KeeperUnauthorized', 'LenderCannotOpen',
    ]);
  });
});
