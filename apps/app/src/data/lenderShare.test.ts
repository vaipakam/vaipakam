/**
 * #4145 part 2b — the app's read of the wallet's own share of money lent:
 * every answer is checked by the shared parser against the request before it
 * renders, and every refusal is stated by name.
 */
import { describe, expect, it } from 'vitest';
import { checkLenderShare, lenderSharePath, type LenderShareQuery } from './lenderShare';
import { periodSeconds } from '../lib/statement';

const ME = '0x' + 'a1'.repeat(20);
const USDC = '0x' + 'ee'.repeat(20);
const q: LenderShareQuery = { chainId: 84532, address: ME.toUpperCase().replace('0X', '0x'), period: { from: '2026-03-01', to: '2026-03-02' } };
const FROM = Date.parse('2026-03-01T00:00:00Z') / 1000;

const body = (over: Record<string, unknown> = {}) => ({
  chainId: 84532,
  wallet: ME,
  from: FROM,
  to: FROM + 2 * 86_400,
  notice: 'past-facts-not-a-forecast',
  rule: 'daily-0000-utc-lent-over-lent-plus-waiting',
  daysInPeriod: 2,
  daysLeftOut: [],
  assets: [{ lendingAsset: USDC, daysCounted: 2, lentSum: '3', waitingSum: '1', shareBps: 7500, daysLeftOut: [] }],
  ...over,
});

describe('lender own share: the app read', () => {
  it('asks for the period as the reader picked it, for the lowercased wallet', () => {
    expect(lenderSharePath(q)).toBe(`/statements/${ME}/lender-share?chainId=84532&from=2026-03-01&to=2026-03-02`);
  });

  it('reads the period as the indexer does: the end day counts in full', () => {
    expect(periodSeconds(q.period)).toEqual({ from: FROM, to: FROM + 2 * 86_400 });
    expect(periodSeconds({ from: '2026-03-02', to: '2026-03-01' })).toBeNull();
  });

  it('passes a checked answer', () => {
    const r = checkLenderShare(200, body(), q);
    expect(r.kind).toBe('answer');
  });

  it('refuses a share its own sums do not give, and an answer for another period', () => {
    const bad = body({ assets: [{ lendingAsset: USDC, daysCounted: 2, lentSum: '3', waitingSum: '1', shareBps: 8000, daysLeftOut: [] }] });
    expect(checkLenderShare(200, bad, q)).toEqual({ kind: 'malformed', part: 'assets[0].shareBps' });
    expect(checkLenderShare(200, body({ to: FROM + 3 * 86_400, daysInPeriod: 3 }), q)).toEqual({ kind: 'malformed', part: 'to' });
  });

  it('states the named refusals, and anything else as unavailable', () => {
    expect(checkLenderShare(503, { error: 'index-incomplete' }, q)).toEqual({ kind: 'refused', refusal: 'index-incomplete' });
    expect(checkLenderShare(400, { error: 'history-too-busy' }, q)).toEqual({ kind: 'refused', refusal: 'history-too-busy' });
    expect(checkLenderShare(500, { error: 'lender-share-failed' }, q)).toEqual({ kind: 'unavailable' });
    expect(checkLenderShare(200, null, q)).toEqual({ kind: 'malformed', part: 'body' });
  });
});
