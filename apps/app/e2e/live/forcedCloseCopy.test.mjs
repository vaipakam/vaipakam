/**
 * The observe drive's table of forced-close bodies, checked against the app
 * and then through the verdict with the real English copy.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import enBundle from '../../src/i18n/locales/en.json' with { type: 'json' };
import { canSubmitFromApp } from '../../src/data/forcedClose.ts';
import { forcedCloseVerdict } from './forcedCloseCard.mjs';
import {
  CLOSE_OUT_BODIES,
  RECEIPT_COPY_KEYS,
  RECEIPT_ROWS,
  SENDS_ROUTES,
  forcedCloseCopyFrom,
} from './forcedCloseCopy.mjs';

const copy = forcedCloseCopyFrom(enBundle, 'en-US');
const FC = enBundle.copy.forcedClose;
const card = fs.readFileSync(new URL('../../src/components/ForcedCloseCard.tsx', import.meta.url), 'utf8');

/** The card's source from one anchor to the next, both required once. */
const region = (from, to) => {
  const [, after, ...rest] = card.split(from);
  expect(after !== undefined && rest.length === 0, from).toBe(true);
  expect(after.includes(to), to).toBe(true);
  return after.split(to)[0];
};

/** The app's availability for a sale-route posture. */
const availability = (route) =>
  route === 'available' ? 'available' : route === undefined || route === null || route === 'unread' ? 'unknown' : 'none';

describe('the table agrees with the app', () => {
  it('has a control exactly where the app submits, by state, route and sender', () => {
    for (const b of CLOSE_OUT_BODIES) {
      if (b.barred) continue;
      expect(b.offers !== null, b.key).toBe(canSubmitFromApp(b.state, availability(b.route)));
      expect(b.receipt !== undefined, b.key).toBe(b.offers !== null);
    }
    expect(CLOSE_OUT_BODIES.filter((b) => b.barred).map((b) => b.offers)).toEqual([null]);
  });

  it('gives every state the card presents its own body and receipt', () => {
    const table = region('const PRESENTATION: Record<', 'const view = PRESENTATION[readiness]');
    const rows = [...table.matchAll(/^ {4}'?([a-z-]+)'?: \{\n([\s\S]*?)^ {4}\},/gm)];
    const states = new Set(rows.map(([, state]) => state).filter((s) => s !== 'not-applicable'));
    expect(states).toEqual(new Set(CLOSE_OUT_BODIES.map((b) => b.state).filter(Boolean)));
    for (const [, state, row] of rows) {
      const mine = CLOSE_OUT_BODIES.filter((b) => b.state === state);
      const single = row.match(/body: copy\.forcedClose\.(\w+)/);
      if (single && state !== 'not-applicable') expect(mine.map((b) => b.key)).toEqual([single[1]]);
      for (const b of mine.filter((x) => x.offers !== null)) {
        expect(row.match(/receipt: '(\w+)'/)[1], b.key).toBe(b.receipt);
      }
    }
    const routed = region('const needsRouteBody =', 'const PRESENTATION');
    expect(new Set([...routed.matchAll(/copy\.forcedClose\.(\w+)/g)].map((m) => m[1]))).toEqual(
      new Set(CLOSE_OUT_BODIES.filter((b) => b.state === 'ready-needs-route').map((b) => b.key)),
    );
  });

  it('refuses a bundle missing any value it reads', () => {
    const without = { copy: { ...enBundle.copy, forcedClose: { ...FC, saleReceipt: { ...FC.saleReceipt, fees: '' } } } };
    expect(() => forcedCloseCopyFrom(without, 'en-US')).toThrow(/forcedClose\.saleReceipt\.fees is missing/);
  });
});

// The page's facts at the block the card names, resolving to each state.
const FACTS = {
  active: true,
  consentFromBoth: true,
  assetType: 'erc20',
  collateralIsNft: false,
  defaultable: true,
  sequencerHealthy: true,
  paused: false,
  lenderKycAdmitted: true,
  internalMatchCandidate: false,
  liquidAtOpening: true,
  pairPrice: 'priced',
  ltvCollapsed: false,
};
const RESOLVES = {
  'ready-in-kind': { ltvCollapsed: true },
  'ready-internal-match': { internalMatchCandidate: true },
  'ready-rental': { assetType: 'rental' },
  'ready-unpriced-fallback': { pairPrice: 'unpriced' },
  'ready-needs-route': {},
};
const rowsOf = (family) => copy.receiptRowSets[family].map((value, i) => `${copy.receiptRowLabels[i]} ${value}`);
/** A card painting `body` with a working control and its open confirmation. */
const offering = (b, over = {}) => {
  // The empty list settles everything but a sale, which it cannot settle.
  const accepted = b.offers !== SENDS_ROUTES;
  const family = b.receipt ?? 'standard';
  return {
    lenderHoldsActive: true,
    mounted: true,
    attached: true,
    submitPresent: true,
    submitVisible: true,
    submitDisabled: false,
    visibleSubmits: 1,
    visibleCards: 1,
    saleLocked: false,
    settled: true,
    bodyPresent: true,
    bodyText: FC[b.key],
    text: FC[b.key],
    confirmExpected: true,
    confirmText: rowsOf(family).join('\n'),
    confirmRowsText: rowsOf(family),
    internalMatch: b.state === 'ready-internal-match',
    internalMatchBefore: b.state === 'ready-internal-match',
    defaultable: accepted,
    defaultableBefore: accepted,
    declaredState: b.state,
    declaredBlock: '100',
    declaredChain: { ...FACTS, ...RESOLVES[b.state] },
    ...over,
  };
};
const offered = CLOSE_OUT_BODIES.filter((b) => b.offers !== null);

describe('every receipt the card can show, through the verdict', () => {
  it('covers all four families', () => {
    expect(new Set(offered.map((b) => b.receipt))).toEqual(new Set(Object.keys(RECEIPT_COPY_KEYS)));
    expect(RECEIPT_ROWS).toHaveLength(6);
  });

  it.each(offered)('passes $key with its own receipt', (b) => {
    const v = forcedCloseVerdict(offering(b), copy);
    expect(v.why).toBe('card present and submittable');
    expect(v.verdict).toBe('pass');
  });

  it.each(offered)('FAILS $key with any other receipt, or with one line of another', (b) => {
    for (const family of Object.keys(RECEIPT_COPY_KEYS).filter((f) => f !== b.receipt)) {
      const swapped = forcedCloseVerdict(offering(b, { confirmRowsText: rowsOf(family) }), copy);
      expect(swapped.verdict, family).toBe('fail');
      expect(swapped.why).toMatch(/its confirmation shows the \w+ receipt/);
      const mixed = rowsOf(b.receipt);
      mixed[0] += ` ${copy.receiptRowSets[family][0]}`;
      const both = forcedCloseVerdict(offering(b, { confirmRowsText: mixed }), copy);
      expect(both.verdict, family).toBe('fail');
      expect(both.why).toMatch(/BOTH settlement routes/);
    }
  });

  it.each(offered)('FAILS $key with no control', (b) => {
    const v = forcedCloseVerdict(
      offering(b, { submitVisible: false, submitDisabled: true, visibleSubmits: 0, confirmExpected: false, confirmText: null, confirmRowsText: undefined }),
      copy,
    );
    expect(v.verdict).toBe('fail');
    expect(v.why).toMatch(/READY route yet offers no usable action/);
  });
});

describe('a control where the card has none to offer', () => {
  it.each(CLOSE_OUT_BODIES.filter((b) => b.offers === null))('FAILS $key beside an enabled control', (b) => {
    const v = forcedCloseVerdict(offering(b, { declaredState: undefined, declaredBlock: undefined }), copy);
    expect(v.verdict).toBe('fail');
    expect(v.why).toMatch(/NON-ACTIONABLE state yet offers an enabled action/);
  });

  it('passes an unavailable sale route that offers nothing', () => {
    for (const b of CLOSE_OUT_BODIES.filter((x) => x.state === 'ready-needs-route' && x.offers === null)) {
      const v = forcedCloseVerdict(
        offering(b, { submitVisible: false, submitDisabled: true, visibleSubmits: 0, confirmExpected: false, confirmText: null, confirmRowsText: undefined, defaultable: false, defaultableBefore: false }),
        copy,
      );
      expect(v.verdict, b.key).toBe('pass');
    }
  });
});

describe('what stands behind an offered sale', () => {
  const sale = offered.find((b) => b.offers === SENDS_ROUTES);

  it('is not judged by a simulation that sends no route', () => {
    for (const answer of [true, false, undefined]) {
      expect(forcedCloseVerdict(offering(sale, { defaultable: answer, defaultableBefore: answer }), copy).verdict).toBe('pass');
    }
  });

  it('BLOCKS where the chain facts at its block were not established', () => {
    const v = forcedCloseVerdict(offering(sale, { declaredChain: undefined, declaredChainWhy: 'the block could not be read' }), copy);
    expect(v.verdict).toBe('blocked');
    expect(v.why).toMatch(/offers a sale, and the chain facts.*the block could not be read/);
  });

  it('holds an earlier render that offered it to its own block, after the card withheld it', () => {
    const unavailable = CLOSE_OUT_BODIES.find((b) => b.key === 'readyNeedsRouteUnreadable');
    const after = (facts) =>
      forcedCloseVerdict(
        offering(unavailable, {
          submitVisible: false,
          submitDisabled: true,
          visibleSubmits: 0,
          confirmExpected: false,
          confirmText: null,
          confirmRowsText: undefined,
          defaultable: false,
          defaultableBefore: false,
          seenRenders: [
            { text: FC[sale.key], bodyText: FC[sale.key], submitVisible: true, submitDisabled: false, declaredState: sale.state, declaredBlock: '99' },
          ],
          ...facts,
        }),
        copy,
      );
    const unread = after({ renderChainWhy: { 99: 'block 99 could not be read' } });
    expect(unread.verdict).toBe('blocked');
    expect(unread.why).toMatch(/block 99 could not be read/);
    expect(after({ renderChainAt: { 99: FACTS } }).verdict).toBe('pass');
  });

  it('FAILS where the chain at that block does not call for a sale', () => {
    const v = forcedCloseVerdict(offering(sale, { declaredChain: { ...FACTS, defaultable: false } }), copy);
    expect(v.verdict).toBe('fail');
    expect(v.why).toMatch(/resolves to "not-yet"/);
  });
});
