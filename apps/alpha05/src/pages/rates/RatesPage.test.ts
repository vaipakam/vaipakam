/** #3751 — the Observed rates page states each half apart, labels points by
 *  their range, says "not enough loans yet" for a withheld point, and states
 *  the rule from the index's own answer. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import '../../test/i18n';
import type { SupportedChain } from '../../chain/chains';
import { HelpProvider } from '../../shared/help/HelpContext';
import { parseRateCurve, parseRateHistory, type RateCurve, type RateHistory } from '../../shared/rates/curve';
import { curveAnswer, historyAnswer } from '../../shared/rates/curveFixture';
import type { TermCurve } from '../../shared/offers/termAverage';
import { RatesView, type HistoryPick, type ReadState } from './RatesPage';

type Hex = `0x${string}`;
const ASSET = '0x00000000000000000000000000000000000000E1' as Hex;
const chain: SupportedChain = {
  chainId: 31337,
  name: 'Anvil',
  rpcEndpoints: [],
  blockExplorer: 'https://explorer.example',
  testnet: true,
  nativeGasSymbol: 'ETH',
  diamondAddress: '0x00000000000000000000000000000000000000D1',
  deployBlock: 7,
};
const NOW = 1_900_000_000;
const ready = (c: RateCurve): ReadState<RateCurve> => ({ status: 'ready', data: c, reason: null });
const curve = (over: (a: ReturnType<typeof curveAnswer>) => void = () => {}) => {
  const a = curveAnswer(31337, ASSET, NOW - 120);
  over(a);
  return parseRateCurve(a, { chainId: 31337, asset: ASSET });
};

const avg = (termBps: bigint) =>
  ({ kind: 'average', termBps, dayBps: 510n, longBps: 470n, longWindowDays: 30, weightBps: 2500 }) as const;
const points: TermCurve = {
  kind: 'points',
  points: [
    { days: 7, view: avg(480n) },
    { days: 30, view: { kind: 'unavailable' } },
    { days: 90, view: avg(495n) },
  ],
};
const refReady = (t: TermCurve): ReadState<TermCurve> => ({ status: 'ready', data: t, reason: null });

const html = (c: ReadState<RateCurve>, history: HistoryPick | null = null, reference: ReadState<TermCurve> = refReady(points)) =>
  renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(
        HelpProvider,
        null,
        createElement(RatesView, {
          chain,
          asset: ASSET,
          suggested: [ASSET],
          meta: { [ASSET.toLowerCase()]: { symbol: 'WETH', decimals: 18 } } as never,
          curve: c,
          reference,
          history,
          nowSec: NOW,
          onPickChain: () => {},
          onPickAsset: () => {},
          onPickTerm: () => {},
          onPickRange: () => {},
          onRetry: () => {},
        }),
      ),
    ),
  );

describe('RatesView', () => {
  it('says reading, a failed read, a busy index and a build with no index, each with no figure', () => {
    expect(html({ status: 'reading', data: null, reason: null })).toContain('Reading the observed rates for WETH on Anvil.');
    expect(html({ status: 'failed', data: null, reason: 'The indexer answered 503 for /rates/curve.' })).toContain('could not be read, so none is shown (The indexer answered 503');
    expect(html({ status: 'failed', data: null, reason: 'The indexer answered 429 for /rates/curve.', busy: true })).toContain('too many requests right now');
    expect(html({ status: 'off', data: null, reason: null })).toContain('This build has no index to read observed rates from');
  });

  it('shows both halves apart, the time computed and the notice', () => {
    const out = html(ready(curve()));
    expect(out).toContain('Computed by the index at');
    expect(out).toContain('2 min ago');
    expect(out).toContain('They are not advice, a forecast or an offer');
    expect(out).toContain('Outside rate source');
    expect(out).toContain('Read from the chain now, not from the index.');
    expect(out).toContain('Our own loans');
  });

  it('labels each point by its range and shows the band for a shown one', () => {
    const out = html(ready(curve()));
    expect(out).toContain('Up to 14 days');
    expect(out).toContain('15–60 days');
    expect(out).toContain('Over 270 days');
    expect(out).toContain('5.2%');
    expect(out).toContain('4.8% to 5.75%');
    expect(out).toContain('From 14 loans, 6 lenders and 9 borrowers.');
  });

  it('states the loans left out of each point by cause, zeros too, and no count the index does not give', () => {
    const out = html(ready(curve()));
    expect(out).toContain('Left out: 1 opened by one address on both sides, 2 with opening parties unknown.');
    expect(out).toContain('Left out: 0 opened by one address on both sides, 0 with opening parties unknown.');
    expect(out).not.toContain('not confirmed yet');
    expect(out).toContain('those closed by repayment');
  });

  it('says "not enough loans yet" for a withheld point and why another is withheld', () => {
    const out = html(ready(curve()));
    expect(out).toContain('Not enough loans yet');
    expect(out).toContain('could not read this point’s whole look-back');
  });

  it('says a point is withheld because too few separate wallets lent or borrowed, not by the bare reason code', () => {
    const out = html(
      ready(
        curve((a) => {
          const t = a.ownLoans.terms.find((x) => x.days === 7)!;
          Object.assign(t, { reason: 'wallet-cap-not-met', loans: 6, lenders: 1, borrowers: 2 });
        }),
      ),
    );
    expect(out).toContain('too few separate lenders or borrowers');
    expect(out).not.toContain('wallet-cap-not-met)');
  });

  it('states the rule from the index answer, not a copy kept in the app', () => {
    const out = html(ready(curve()));
    expect(out).toContain('How this is computed');
    expect(out).toContain('Largest share one wallet may carry, per side');
    expect(out).toContain('20%');
    expect(out).toContain('Minimum distinct lenders');
    expect(out).toContain('loans whose rate followed a link');
    expect(out).toContain('refinance payoffs');
    expect(out).toContain('loans opened by one address as both lender and borrower');
    expect(out).toContain('A point is withheld when:');
    expect(out).toContain('loans still open');
    expect(out).toContain('Over 270 days: loans started in the last 730 days');
    expect(out).toContain('The index marks this rule provisional');
    // A setting the app has no name for is listed under the index's own key.
    const odd = html(ready(curve((a) => ((a.ownLoans.rule as Record<string, unknown>).trimEnds = 'both'))));
    expect(odd).toContain('trimEnds');
  });

  it('says an asset the index has not computed has no figure', () => {
    const out = html(ready(curve((a) => Object.assign(a, { computed: false, day: null, asOf: null }))));
    expect(out).toContain('The index has not computed rates for WETH yet');
  });

  it('lists only the filled history days, a withheld day in words', () => {
    const today = Math.floor(NOW / 86_400);
    const h: RateHistory = parseRateHistory(historyAnswer(31337, ASSET, 30, today), { chainId: 31337, asset: ASSET, days: 30 });
    const out = html(ready(curve()), { days: 30, range: '90d', read: { status: 'ready', data: h, reason: null } });
    expect(out).toContain('a missing day is not a zero');
    expect(out.match(/<tr>/g)?.length).toBe(4); // header + three filled days
    expect(out).toContain('5.12%');
    expect(out).toContain('not published');
  });

  it('draws the outside source’s term averages read from the chain, a term without a figure as a gap with its reason', () => {
    const out = html(ready(curve()));
    expect(out).toContain('data-state="points"');
    expect(out).toContain('data-testid="rates-reference-curve"');
    expect(out.match(/data-testid="rates-curve-point"/g)?.length).toBe(2);
    // Each figure sits between gaps, so it is a dot with no line through it.
    expect(out).not.toContain('data-testid="rates-curve-run"');
    expect(out).toContain('4.8%');
    expect(out).toContain('4.95%');
    expect(out).toContain('30-day average');
    expect(out).toContain('24-hour average');
    expect(out).toContain('Not available for this term now.');
  });

  it('says held, stale, unusual and no series in words, with no figure and no curve', () => {
    const t: TermCurve = {
      kind: 'points',
      points: [
        { days: 7, view: { kind: 'held' } },
        { days: 30, view: { kind: 'stale' } },
        { days: 90, view: { kind: 'unusual' } },
        { days: 180, view: { kind: 'no-series' } },
      ],
    };
    const out = html(ready(curve()), null, refReady(t));
    expect(out).toContain('Held: the reference is not taking new readings now');
    expect(out).toContain('Stale: the latest reading is too old');
    expect(out).toContain('Unusual: the 24-hour average is far from the longer average');
    expect(out).toContain('The reference has no rate series for this asset');
    expect(out).toContain('No term has a figure now, so no curve is drawn.');
    expect(out).not.toContain('rates-curve-point');
  });

  it('says a network with no reference, a reading and a failed chain read, each with no figure', () => {
    expect(html(ready(curve()), null, refReady({ kind: 'no-reference' }))).toContain('This network names no rate reference');
    expect(html(ready(curve()), null, { status: 'reading', data: null, reason: null })).toContain('Reading the outside source’s averages from the chain.');
    const failed = html(ready(curve()), null, { status: 'failed', data: null, reason: 'execution reverted' });
    expect(failed).toContain('could not be read from the chain, so none is shown (execution reverted)');
    expect(failed).not.toContain('rates-curve-point');
  });

  it('still shows the outside source when the build has no index', () => {
    const out = html({ status: 'off', data: null, reason: null });
    expect(out).toContain('This build has no index to read observed rates from');
    expect(out).toContain('data-testid="rates-reference"');
    expect(out.match(/data-testid="rates-curve-point"/g)?.length).toBe(2);
  });

  it('states when the averages were read, and a failed re-read as the last figures, not now', () => {
    const at = (NOW - 90) * 1000;
    const fresh = html(ready(curve()), null, { status: 'ready', data: points, reason: null, readAt: at });
    expect(fresh).toContain('Read from the chain at');
    expect(fresh).toContain('1 min ago');
    expect(fresh).not.toContain('The latest re-read failed');
    const stale = html(ready(curve()), null, { status: 'ready', data: points, reason: 'HTTP request failed', readAt: at });
    expect(stale).toContain('The latest re-read failed (HTTP request failed)');
    expect(stale).toContain('not now');
  });
});
