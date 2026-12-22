/**
 * `decideForcedClose` — and above all the two orderings that are easy
 * to write the wrong way round and impossible to notice by looking.
 *
 * The suite is deliberately heavy on the NEGATIVE cases. A readiness
 * resolver is trivial to write so that it passes every test while being
 * wrong in production, because the happy path (`everything read, loan
 * overdue, collateral illiquid`) is the one case that survives almost
 * any ordering. So each ordering rule below is tested by the input that
 * DISTINGUISHES it — the one where the wrong order returns a plausible
 * answer rather than an obviously broken one.
 */
import { describe, expect, it } from 'vitest';
import {
  canSubmitFromApp,
  canSubmitWithoutRoute,
  confirmRouteNeed,
  decideForcedClose,
  forcedCloseWithoutMatch,
  resolveForcedCloseActive,
  shouldRenderForcedClose,
  type ForcedCloseInput,
} from './forcedClose';

/** An overdue loan with liquid, non-collapsed ERC-20 collateral and
 *  every read answered — the base the cases below perturb one field at
 *  a time. */
const base: ForcedCloseInput = {
  active: true,
  defaultable: true,
  sequencerHealthy: true,
  paused: false,
  lenderKycAdmitted: true,
  consentFromBoth: true,
  internalMatchCandidate: false,
  assetType: 'erc20',
  collateralIsNft: false,
  collateralIsBasket: false,
  liquidAtOpening: true,
  pairPrice: 'priced',
  ltvCollapsed: false,
};

describe('decideForcedClose — a basket loan', () => {
  // The single-collateral reads refuse a basket, so they are all unread.
  const basket: ForcedCloseInput = {
    ...base,
    collateralIsBasket: true,
    lenderKycAdmitted: undefined,
    internalMatchCandidate: undefined,
    liquidAtOpening: undefined,
    pairPrice: undefined,
    ltvCollapsed: undefined,
  };

  it('says the close-out is not sent from here once overdue, and never offers one', () => {
    expect(decideForcedClose(basket)).toBe('basket-elsewhere');
    expect(canSubmitFromApp(decideForcedClose(basket), 'available')).toBe(false);
    expect(shouldRenderForcedClose('basket-elsewhere')).toBe(true);
  });

  it('keeps the states that are true of every loan', () => {
    expect(decideForcedClose({ ...basket, paused: true })).toBe('blocked-paused');
    expect(decideForcedClose({ ...basket, defaultable: false })).toBe('not-yet');
    expect(decideForcedClose({ ...basket, active: false })).toBe('not-applicable');
  });

  it('is unknown while the collateral shape is unread', () => {
    expect(decideForcedClose({ ...base, collateralIsBasket: undefined })).toBe('unknown');
  });
});

describe('decideForcedClose — execution path', () => {
  it('routes liquid, non-collapsed ERC-20 collateral to the swap path', () => {
    expect(decideForcedClose(base)).toBe('ready-needs-route');
  });

  it('routes illiquid collateral to the in-kind path', () => {
    expect(decideForcedClose({ ...base, liquidAtOpening: false })).toBe('ready-in-kind');
  });

  it('routes a >110% LTV collapse to the in-kind path', () => {
    expect(decideForcedClose({ ...base, ltvCollapsed: true })).toBe('ready-in-kind');
  });

  it('routes an NFT rental to its OWN state, without a liquidity read', () => {
    // A rental never swaps, so the resolver must not stall on
    // `liquidAtOpening` — passing `undefined` here is the point of
    // the case, not an oversight.
    expect(
      decideForcedClose({
        ...base,
        assetType: 'rental',
        collateralIsNft: undefined,
        liquidAtOpening: undefined,
        ltvCollapsed: undefined,
        // A rental never enters the consent-gated illiquid branch, so
        // an unread consent flag must not stall it either.
        consentFromBoth: undefined,
      }),
    ).toBe('ready-rental');
  });

  it('routes NFT collateral on an ERC-20 loan to the in-kind path', () => {
    // Round 28 P1. This is the shape that stalled forever: not a
    // rental, so `assetType` stays `erc20`, but the liquidity read is
    // an ERC-20 question that is never issued for an NFT — so the pair
    // reads are `undefined` PERMANENTLY, not briefly.
    // Passing it undefined here is what makes the case meaningful.
    expect(
      decideForcedClose({
        ...base,
        collateralIsNft: true,
        liquidAtOpening: undefined,
        ltvCollapsed: undefined,
      }),
    ).toBe('ready-in-kind');
  });
});

describe('decideForcedClose — the route rule after #4474', () => {
  // `LibDefaultRoute.erc20Route`: what the loan was AT OPENING decides
  // first, and no live depth read takes part any more.
  it('sells a loan liquid at opening whatever the market depth is now', () => {
    // The distinguishing case for #4474: the old live-liquidity read
    // would have answered in kind (or refused) here. The input has no
    // depth field at all — the route does not ask.
    expect(decideForcedClose({ ...base, consentFromBoth: false })).toBe('ready-needs-route');
  });

  it('sends a loan illiquid at opening in kind only with consent', () => {
    expect(decideForcedClose({ ...base, liquidAtOpening: false })).toBe('ready-in-kind');
    expect(
      decideForcedClose({ ...base, liquidAtOpening: false, consentFromBoth: false }),
    ).toBe('blocked-no-consent');
  });

  it('never asks the price of a loan illiquid at opening', () => {
    // The route returns on the opening liquidity before the price probe,
    // so a missing or distrusted price changes nothing here.
    for (const pairPrice of ['unpriced', 'distrusted', undefined] as const) {
      expect(decideForcedClose({ ...base, liquidAtOpening: false, pairPrice })).toBe(
        'ready-in-kind',
      );
    }
  });

  it('enters the fallback without a sale when the pair has no price', () => {
    expect(decideForcedClose({ ...base, pairPrice: 'unpriced' })).toBe(
      'ready-unpriced-fallback',
    );
  });

  it('refuses for everyone while a price is distrusted', () => {
    expect(decideForcedClose({ ...base, pairPrice: 'distrusted' })).toBe(
      'blocked-price-distrusted',
    );
  });

  it('judges the price before the collapse', () => {
    // A collapse is read through both prices, so without them the route
    // never reaches it.
    expect(
      decideForcedClose({ ...base, pairPrice: 'unpriced', ltvCollapsed: true }),
    ).toBe('ready-unpriced-fallback');
    expect(
      decideForcedClose({ ...base, pairPrice: 'distrusted', ltvCollapsed: undefined }),
    ).toBe('blocked-price-distrusted');
  });

  it('keeps the internal match ahead of the price', () => {
    for (const pairPrice of ['unpriced', 'distrusted'] as const) {
      expect(
        decideForcedClose({ ...base, pairPrice, internalMatchCandidate: true }),
      ).toBe('ready-internal-match');
    }
  });

  it('submits the unpriced fallback without a route', () => {
    expect(canSubmitWithoutRoute('ready-unpriced-fallback')).toBe(true);
    expect(canSubmitFromApp('ready-unpriced-fallback', 'none')).toBe(true);
    expect(confirmRouteNeed('ready-unpriced-fallback', 'ready-unpriced-fallback')).toBe('none');
    expect(canSubmitFromApp('blocked-price-distrusted', 'available')).toBe(false);
  });

  it('names the fallback a lost match falls through to', () => {
    expect(
      forcedCloseWithoutMatch({ ...base, internalMatchCandidate: true, pairPrice: 'unpriced' }),
    ).toBe('ready-unpriced-fallback');
    expect(
      confirmRouteNeed('ready-internal-match', 'ready-unpriced-fallback'),
    ).toBe('none');
  });
});

describe('decideForcedClose — gates the contract applies before routing', () => {
  it('reports a paused protocol ahead of every other answer', () => {
    // `whenNotPaused` is the first modifier on `triggerDefault`, so no
    // downstream read can make the call succeed. Every other field
    // here says "ready", which is what makes this distinguishing.
    expect(decideForcedClose({ ...base, paused: true, liquidAtOpening: false })).toBe(
      'blocked-paused',
    );
  });

  it('does not guess at an unread pause flag', () => {
    expect(decideForcedClose({ ...base, paused: undefined })).toBe('unknown');
  });

  it('reports a lender below the KYC tier after the pause and before the window (#2083)', () => {
    // `triggerDefault` checks the lender's tier right after
    // `whenNotPaused` and before the repayment window, so a refused lender
    // is refused even before the loan is due, and a pause still wins.
    expect(decideForcedClose({ ...base, lenderKycAdmitted: false })).toBe('blocked-kyc');
    expect(
      decideForcedClose({ ...base, lenderKycAdmitted: false, defaultable: false }),
    ).toBe('blocked-kyc');
    expect(decideForcedClose({ ...base, lenderKycAdmitted: false, paused: true })).toBe(
      'blocked-paused',
    );
  });

  it('does not guess at an unread KYC verdict', () => {
    expect(decideForcedClose({ ...base, lenderKycAdmitted: undefined })).toBe('unknown');
  });

  it('blocks the illiquid in-kind route when consent was never recorded', () => {
    // The contract's illiquid branch is guarded on
    // `riskAndTermsConsentFromBoth` and falls through to
    // `revert LiquidationFailed()` without it.
    expect(
      decideForcedClose({ ...base, liquidAtOpening: false, consentFromBoth: false }),
    ).toBe('blocked-no-consent');
  });

  it('does NOT apply the consent gate to an LTV collapse', () => {
    // The distinguishing case: same missing consent, different arm of
    // the contract's condition. The collapse route stands on the
    // collapse alone, so withholding it here would refuse a close-out
    // that would in fact succeed.
    expect(
      decideForcedClose({ ...base, ltvCollapsed: true, consentFromBoth: false }),
    ).toBe('ready-in-kind');
  });

  it('does not guess at an unread consent flag on the in-kind route', () => {
    expect(
      decideForcedClose({
        ...base,
        liquidAtOpening: false,
        consentFromBoth: undefined,
      }),
    ).toBe('unknown');
  });

  it('never blocks a swap-route loan on consent it does not need', () => {
    expect(decideForcedClose({ ...base, consentFromBoth: false })).toBe(
      'ready-needs-route',
    );
  });
});

describe('decideForcedClose — the internal-match dispatch', () => {
  it('offers a liquid, non-collapsed loan with a match candidate', () => {
    // Round 31 P2. `triggerDefault` runs
    // `attemptInternalMatchAutoDispatch` BEFORE the DEX branch and
    // returns on success, so the empty try-list never reaches
    // `NoEnabledSwapRoute` — the app CAN close this. `base` is exactly
    // the shape that otherwise resolves `ready-needs-route`, which is
    // what makes this case distinguishing.
    expect(decideForcedClose({ ...base, internalMatchCandidate: true })).toBe(
      'ready-internal-match',
    );
  });

  it('reports unknown for an unread probe, on EVERY collateral shape', () => {
    // THIS CASE USED TO ASSERT `ready-needs-route` AND ONLY EXERCISED
    // THE BASE SHAPE (round 35 P2) — which is liquid and non-collapsed,
    // the single arm where falling through happens to be harmless
    // because nothing is submittable there. The submittable arms were
    // never covered, and on those the fallthrough returned
    // `ready-in-kind`: a button, over copy promising the borrower's
    // collateral, on a loan the contract might settle in the lent asset
    // instead.
    //
    // The shapes are enumerated for that reason. A single base-case
    // assertion is what let the defect through the first time.
    for (const shape of [
      {} as const,
      { liquidAtOpening: false } as const,
      { ltvCollapsed: true } as const,
      { collateralIsNft: true, liquidAtOpening: undefined } as const,
      { assetType: 'rental' } as const,
    ]) {
      expect(
        decideForcedClose({
          ...base,
          ...shape,
          internalMatchCandidate: undefined,
        }),
      ).toBe('unknown');
    }
  });

  it('does not let a match candidate override an earlier gate', () => {
    // The dispatch happens inside `triggerDefault`, well after the
    // modifiers and the sequencer check — so a candidate must not
    // resurrect a call the chain refuses before it ever routes.
    for (const gate of [
      { paused: true } as const,
      { sequencerHealthy: false } as const,
      { defaultable: false } as const,
    ]) {
      expect(
        decideForcedClose({ ...base, ...gate, internalMatchCandidate: true }),
      ).not.toBe('ready-internal-match');
    }
  });

  it('puts the match AHEAD of every collateral classification', () => {
    // THIS CASE ASSERTED THE OPPOSITE AND WAS WRONG (round 34 P2).
    //
    // I reasoned that an illiquid loan "reaches the in-kind branch and
    // the match probe is irrelevant to it". The contract says
    // otherwise: `attemptInternalMatchAutoDispatch` is called at
    // DefaultedFacet.sol:287 and returns on success — before the
    // liquidity read at 312, the ERC-20 branch at 319 and the collapse
    // calculation at 339 — and `hasInternalMatchCandidate` does not
    // exclude an illiquid or collapsed subject. So a matchable loan
    // settles as a match whatever its collateral looks like, and the
    // in-kind copy would have promised the wrong asset.
    //
    // Kept as one case over both shapes because the defect was the
    // ORDER, not either branch.
    for (const shape of [
      { liquidAtOpening: false } as const,
      { ltvCollapsed: true } as const,
      { collateralIsNft: true, liquidAtOpening: undefined } as const,
    ]) {
      expect(
        decideForcedClose({ ...base, ...shape, internalMatchCandidate: true }),
      ).toBe('ready-internal-match');
    }
  });

  it('leaves each collateral route intact when there is no candidate', () => {
    // The other half: reordering must not swallow the routes it now
    // sits in front of.
    expect(decideForcedClose({ ...base, liquidAtOpening: false })).toBe(
      'ready-in-kind',
    );
    expect(decideForcedClose({ ...base, ltvCollapsed: true })).toBe(
      'ready-in-kind',
    );
    expect(decideForcedClose({ ...base, assetType: 'rental' })).toBe(
      'ready-rental',
    );
  });
});

describe('decideForcedClose — the sequencer ordering trap', () => {
  it('reports blocked-sequencer for LIQUID collateral, not ready-in-kind', () => {
    // THE calibration case for this module.
    //
    // `OracleFacet._checkLiquidity` opens with `if (!_sequencerHealthy())
    // return Illiquid`, so while the sequencer is down every asset reads
    // illiquid — including this one, whose collateral is genuinely
    // liquid. A resolver that consulted liquidity before sequencer
    // health would have answered `ready-in-kind`. Since #4474 the
    // route reads the pair's price instead, and the price reads stop
    // answering as priced during an outage too: a resolver that judged
    // the price first would answer `ready-unpriced-fallback`, a one-click
    // button that `triggerDefault` refuses at its own `SequencerUnhealthy`
    // check, over a fallback that will never happen — this loan sells
    // once the sequencer recovers.
    //
    // Note the input mirrors that reality rather than the loan's true
    // nature: `unpriced` is what the chain WOULD return during an
    // outage. If this assertion is ever relaxed, the ordering has been
    // inverted.
    expect(
      decideForcedClose({
        ...base,
        sequencerHealthy: false,
        pairPrice: 'unpriced',
      }),
    ).toBe('blocked-sequencer');
  });

  it('blocks on an unhealthy sequencer even when the loan is overdue', () => {
    expect(decideForcedClose({ ...base, sequencerHealthy: false })).toBe('blocked-sequencer');
  });

  it('reports unknown, not ready, while sequencer health is unread', () => {
    expect(decideForcedClose({ ...base, sequencerHealthy: undefined })).toBe('unknown');
  });
});

describe('decideForcedClose — unread reads never become verdicts', () => {
  it('reports unknown rather than not-yet while defaultability is unread', () => {
    // The opposite errors this type exists to keep apart: `not-yet`
    // tells a lender the position is not closable, which for an unread
    // loan may be false and may have been false for weeks.
    expect(decideForcedClose({ ...base, defaultable: undefined })).toBe('unknown');
  });

  it('reports not-yet when the CHAIN says the loan is still in grace', () => {
    expect(decideForcedClose({ ...base, defaultable: false })).toBe('not-yet');
  });

  it('reports unknown while the asset type is unread', () => {
    expect(decideForcedClose({ ...base, assetType: undefined })).toBe('unknown');
  });

  it('reports unknown while the opening liquidity is unread', () => {
    expect(decideForcedClose({ ...base, liquidAtOpening: undefined })).toBe('unknown');
  });

  it('reports unknown while the pair price is unread', () => {
    expect(decideForcedClose({ ...base, pairPrice: undefined })).toBe('unknown');
  });

  it('names an unread loan-to-value once everything else has answered', () => {
    expect(decideForcedClose({ ...base, ltvCollapsed: undefined })).toBe('value-unread');
    // Another unread fact still outranks it: that one is not this figure.
    expect(decideForcedClose({ ...base, pairPrice: undefined, ltvCollapsed: undefined })).toBe('unknown');
  });

  it('does not let an unread LTV downgrade an illiquid loan', () => {
    // `calculateLTV` reverts `IlliquidLoanNoRiskMath` on illiquid
    // collateral, so that read legitimately never answers for these
    // loans. Stalling on it would make every illiquid position — the
    // ones where a one-click close genuinely works — permanently
    // unknown.
    expect(
      decideForcedClose({ ...base, liquidAtOpening: false, ltvCollapsed: undefined }),
    ).toBe('ready-in-kind');
  });
});

describe('decideForcedClose — terminal loans', () => {
  it('is not-applicable once the loan leaves Active', () => {
    expect(decideForcedClose({ ...base, active: false })).toBe('not-applicable');
  });

  it('stays not-applicable even when every other read says ready', () => {
    // Ordering check: status is judged before anything else, so a
    // repaid loan cannot surface a close-out button on the strength of
    // stale liquidity data.
    expect(
      decideForcedClose({ ...base, active: false, liquidAtOpening: false }),
    ).toBe('not-applicable');
  });
});

describe('canSubmitFromApp', () => {
  it('permits only the in-kind path', () => {
    expect(canSubmitFromApp('ready-in-kind')).toBe(true);
  });

  it('offers the swap path only when a venue can be asked for a price', () => {
    // An empty try-list reverts `NoEnabledSwapRoute` (#1005 S9), so the
    // button exists only where the app can build a route (#2463). An
    // unread venue list is not a yes.
    expect(canSubmitFromApp('ready-needs-route')).toBe(false);
    expect(canSubmitFromApp('ready-needs-route', 'unknown')).toBe(false);
    expect(canSubmitFromApp('ready-needs-route', 'none')).toBe(false);
    expect(canSubmitFromApp('ready-needs-route', 'available')).toBe(true);
    expect(canSubmitWithoutRoute('ready-needs-route')).toBe(false);
  });

  it('accepts the internal-match route too', () => {
    // Not an in-kind close — the lender is repaid in the lent asset —
    // but it shares the property that decides this predicate: the
    // empty try-list succeeds.
    expect(canSubmitFromApp('ready-internal-match')).toBe(true);
  });

  it('accepts the rental route', () => {
    expect(canSubmitFromApp('ready-rental')).toBe(true);
  });

  it('refuses every non-ready state', () => {
    for (const s of [
      'not-yet',
      'blocked-sequencer',
      'blocked-paused',
      'blocked-kyc',
      'blocked-no-consent',
      'value-unread',
      'unknown',
      'not-applicable',
    ] as const) {
      expect(canSubmitFromApp(s, 'available')).toBe(false);
    }
  });
});

describe('confirmRouteNeed — the try-list a confirm sends (#2463, #2078)', () => {
  it('requires a route where the close-out is a sale', () => {
    expect(confirmRouteNeed('ready-needs-route', 'ready-needs-route')).toBe('required');
  });

  it('attaches a route behind a match whose loss would be a sale', () => {
    // The fallback is DERIVED from the inputs, not restated: the same
    // liquid, non-collapsed loan with its candidate removed is a sale.
    const withMatch = { ...base, internalMatchCandidate: true };
    expect(decideForcedClose(withMatch)).toBe('ready-internal-match');
    expect(
      confirmRouteNeed(decideForcedClose(withMatch), forcedCloseWithoutMatch(withMatch)),
    ).toBe('behind-match');
  });

  it('sends the empty list behind a match whose loss never reaches the swap branch', () => {
    // Illiquid collateral with consent, an NFT and a collapsed LTV all
    // fall through to the in-kind branch, which reads no adapter list.
    for (const perturb of [
      { liquidAtOpening: false },
      { collateralIsNft: true },
      { ltvCollapsed: true },
    ]) {
      const withMatch = { ...base, ...perturb, internalMatchCandidate: true };
      expect(decideForcedClose(withMatch)).toBe('ready-internal-match');
      expect(
        confirmRouteNeed(decideForcedClose(withMatch), forcedCloseWithoutMatch(withMatch)),
      ).toBe('none');
    }
    // A loss that would be refused anyway gains nothing from a route.
    expect(confirmRouteNeed('ready-internal-match', 'blocked-no-consent')).toBe('none');
    expect(confirmRouteNeed('ready-internal-match', 'unknown')).toBe('none');
    expect(confirmRouteNeed('ready-internal-match', 'value-unread')).toBe('none');
  });

  it('sends the empty list on every other state', () => {
    for (const s of ['ready-in-kind', 'ready-rental', 'not-yet', 'unknown'] as const) {
      expect(confirmRouteNeed(s, 'ready-needs-route')).toBe('none');
    }
  });
});

describe('shouldRenderForcedClose', () => {
  it('shows the card for states that cannot be acted on yet', () => {
    // Hiding the card until it happens to be actionable is how this
    // whole capability stayed invisible: a lender cannot ask for a
    // route they have never been shown.
    for (const s of [
      'ready-in-kind',
      'ready-needs-route',
      'ready-internal-match',
      'ready-rental',
      'not-yet',
      'blocked-sequencer',
      'blocked-paused',
      'blocked-no-consent',
      'value-unread',
      'unknown',
    ] as const) {
      expect(shouldRenderForcedClose(s)).toBe(true);
    }
  });

  it('hides it only for a loan that is no longer Active', () => {
    expect(shouldRenderForcedClose('not-applicable')).toBe(false);
  });
});

/**
 * `forcedCloseWithoutMatch` — round 39 P2.
 *
 * The card's race sentence used to promise that losing the
 * internal-match race merely costs a network fee. It does not: where the
 * fallthrough reaches the in-kind branch the close-out SUCCEEDS and
 * hands over the borrower's collateral instead of the lent asset. These
 * cases pin which fallback each collateral shape resolves to, so a
 * regression restores a false promise about somebody's money rather than
 * only changing a label.
 */
describe('forcedCloseWithoutMatch', () => {
  const withMatch = {
    ...base,
    active: true,
    defaultable: true,
    internalMatchCandidate: true,
  } as const;

  it('is not itself an internal match, whatever the input said', () => {
    expect(forcedCloseWithoutMatch(withMatch)).not.toBe('ready-internal-match');
  });

  // THE REGRESSION. Each of these three completes in kind, so "the
  // attempt will fail and costs only the network fee" is false for all
  // of them.
  it('falls through to in-kind for NFT collateral with consent', () => {
    expect(
      forcedCloseWithoutMatch({
        ...withMatch,
        collateralIsNft: true,
        consentFromBoth: true,
      }),
    ).toBe('ready-in-kind');
  });

  it('falls through to in-kind for illiquid collateral with consent', () => {
    expect(
      forcedCloseWithoutMatch({
        ...withMatch,
        collateralIsNft: false,
        liquidAtOpening: false,
        consentFromBoth: true,
      }),
    ).toBe('ready-in-kind');
  });

  it('falls through to in-kind on an LTV collapse, consent or not', () => {
    for (const consentFromBoth of [true, false, undefined]) {
      expect(
        forcedCloseWithoutMatch({
          ...withMatch,
          collateralIsNft: false,
          liquidAtOpening: true,
          pairPrice: 'priced',
          ltvCollapsed: true,
          consentFromBoth,
        }),
      ).toBe('ready-in-kind');
    }
  });

  // The one arm where the old promise was true.
  it('falls through to needs-route for liquid, non-collapsed collateral', () => {
    expect(
      forcedCloseWithoutMatch({
        ...withMatch,
        collateralIsNft: false,
        liquidAtOpening: true,
        pairPrice: 'priced',
        ltvCollapsed: false,
      }),
    ).toBe('ready-needs-route');
  });

  it('falls through to blocked-no-consent for illiquid collateral without it', () => {
    expect(
      forcedCloseWithoutMatch({
        ...withMatch,
        collateralIsNft: true,
        consentFromBoth: false,
      }),
    ).toBe('blocked-no-consent');
  });

  it('falls through to the rental route for a rental', () => {
    expect(forcedCloseWithoutMatch({ ...withMatch, assetType: 'rental' })).toBe(
      'ready-rental',
    );
  });

  // An unread probe must not resolve to a confident outcome here either
  // — the card renders an explicitly-uncertain sentence for `unknown`.
  it('stays unknown when the deciding probe was never read', () => {
    expect(
      forcedCloseWithoutMatch({
        ...withMatch,
        collateralIsNft: false,
        liquidAtOpening: true,
        pairPrice: 'priced',
        ltvCollapsed: undefined,
      }),
    ).toBe('value-unread');
  });
});

/**
 * Round 42 P2 — the repayment window outranks sequencer health.
 *
 * `triggerDefault` rejects a pre-grace loan at `NotDefaultedYet`
 * (DefaultedFacet.sol:249) BEFORE it reaches its sequencer check
 * (:260). The resolver had those two inverted, so a loan three days into
 * a ninety-day term was reported as merely paused until the sequencer
 * recovered — "available, temporarily unavailable" about a position the
 * borrower has most of the term left to save.
 */
describe('decideForcedClose — repayment window before sequencer', () => {
  const preGrace = { ...base, defaultable: false } as const;

  it('says not-yet even while the sequencer is down', () => {
    expect(decideForcedClose({ ...preGrace, sequencerHealthy: false })).toBe(
      'not-yet',
    );
  });

  it('says not-yet even while sequencer health is unread', () => {
    expect(
      decideForcedClose({ ...preGrace, sequencerHealthy: undefined }),
    ).toBe('not-yet');
  });

  // Pause still outranks everything: it is `triggerDefault`'s first
  // modifier, so the call cannot even enter the body.
  it('still reports the pause ahead of the window', () => {
    expect(
      decideForcedClose({ ...preGrace, paused: true, sequencerHealthy: false }),
    ).toBe('blocked-paused');
  });

  // And the sequencer must still outrank every COLLATERAL question, or a
  // liquid position misroutes into the in-kind arm during an outage.
  it('keeps the sequencer ahead of collateral classification', () => {
    expect(
      decideForcedClose({
        ...base,
        defaultable: true,
        sequencerHealthy: false,
        liquidAtOpening: false,
      }),
    ).toBe('blocked-sequencer');
  });

  // An unread window must not be answered by a sequencer verdict either.
  it('stays unknown when the window itself was never read', () => {
    expect(
      decideForcedClose({
        ...base,
        defaultable: undefined,
        sequencerHealthy: false,
      }),
    ).toBe('unknown');
  });
});

/**
 * ROUND 65 P2 — an unread loan status is `unknown`, not `not-applicable`.
 *
 * `not-applicable` is the one readiness that removes the card entirely
 * (`shouldRenderForcedClose` returns false for it). Mapping an unread
 * status there made a slow or failing status read indistinguishable from
 * a protocol without the feature — and not for a moment either: a
 * persistent RPC failure hid it for as long as the failure lasted, and
 * even an ordinary first load flickered it.
 */
describe('decideForcedClose — an unread active status', () => {
  const base = {
    paused: false,
    lenderKycAdmitted: true,
    defaultable: true,
    sequencerHealthy: true,
    internalMatchCandidate: false,
    assetType: 'erc20' as const,
    collateralIsNft: false,
    collateralIsBasket: false,
    liquidAtOpening: true,
    pairPrice: 'priced' as const,
    ltvCollapsed: false,
    consentFromBoth: true,
  };

  it('is unknown while the status read has not answered', () => {
    expect(decideForcedClose({ ...base, active: undefined })).toBe('unknown');
  });

  // The distinction that matters: `unknown` still RENDERS, so the lender
  // sees the capability and what it is waiting on. `not-applicable` does
  // not.
  it('renders while unknown and does not while not-applicable', () => {
    expect(shouldRenderForcedClose('unknown')).toBe(true);
    expect(shouldRenderForcedClose('not-applicable')).toBe(false);
  });

  // A terminal loan is still firmly not-applicable — this must not have
  // widened into "never hide the card".
  it('is not-applicable for a loan the chain says is closed', () => {
    expect(decideForcedClose({ ...base, active: false })).toBe(
      'not-applicable',
    );
  });
});

describe('resolveForcedCloseActive — which loans the card applies to (UX3-001)', () => {
  const open = {
    isLenderHolder: true,
    chainStatusSettled: undefined,
    indexedStatusTerminal: false,
    aggregateActive: undefined,
  } as const;

  it('hides the card for a viewer who does not hold the lender position', () => {
    expect(resolveForcedCloseActive({ ...open, isLenderHolder: false, aggregateActive: true })).toBe(false);
  });

  it('hides it when the chain status is known and settled', () => {
    expect(resolveForcedCloseActive({ ...open, chainStatusSettled: true, aggregateActive: true })).toBe(false);
  });

  // The live defect: a repaid loan whose chain status reads never ran (they
  // are enabled for active loans only) and whose aggregate is disabled for
  // the same reason. Before the fix this returned `undefined`, which
  // `decideForcedClose` maps to `unknown`, and the card painted "still
  // checking" indefinitely.
  it('hides it for a loan the row already records as terminal, even with every chain read unread', () => {
    const active = resolveForcedCloseActive({ ...open, indexedStatusTerminal: true });
    expect(active).toBe(false);
    expect(decideForcedClose({ ...base, active })).toBe('not-applicable');
  });

  it('keeps an unread status UNKNOWN on a loan that is not terminal (round 65 P2 stays intact)', () => {
    const active = resolveForcedCloseActive(open);
    expect(active).toBeUndefined();
    expect(decideForcedClose({ ...base, active })).toBe('unknown');
  });

  it('defers to the aggregate once the chain says the loan is still active', () => {
    expect(resolveForcedCloseActive({ ...open, chainStatusSettled: false, aggregateActive: true })).toBe(true);
    expect(resolveForcedCloseActive({ ...open, chainStatusSettled: false, aggregateActive: false })).toBe(false);
  });
});
