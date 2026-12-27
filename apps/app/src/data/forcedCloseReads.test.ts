/**
 * The aggregate's plan and mapper, tested without a chain.
 *
 * The property that matters is the one the old per-query design existed
 * for: a failed slot is `undefined` for ITS field and nothing else. The
 * expected shape of that failure is an LTV revert on illiquid collateral,
 * which must leave defaultability standing.
 */
import { describe, expect, it } from 'vitest';
import { rawCloseOutAnswer, rawCloseOutRefusal } from '../test/closeOutAnswers';
import { LIQUIDITY_LIQUID } from '../contracts/preflights';
import {
  CLOSE_OUT_REFUSED,
  CLOSE_OUT_UNASKED,
  PRICE_GUARD_CLOSE_OUT_ABI,
  forcedCloseFacts,
  forcedCloseReadPlan,
  pairPriceOf,
  type ForcedCloseReadEntry,
  ZERO_COLLATERAL_SELECTOR,
  type MulticallSlot,
} from './forcedCloseReads';

const DIAMOND = '0x000000000000000000000000000000000000d1a0' as const;
const MC3 = '0xca11bde05977b3631167028862be2a173976ca11' as const;
const ASSET = '0x00000000000000000000000000000000000a55e7' as const;
const PRINCIPAL = '0x0000000000000000000000000000000000001e4d' as const;
const GUARD = '0x000000000000000000000000000000000000beef' as const;

const planWith = (
  asset: `0x${string}` | undefined,
  principal: `0x${string}` | undefined | 'none' = PRINCIPAL,
  priceGuard: `0x${string}` | 'none' = GUARD,
) =>
  forcedCloseReadPlan({
    diamond: DIAMOND,
    multicall3: MC3,
    loanId: 7n,
    collateralAsset: asset,
    principalAsset: principal === 'none' ? undefined : principal,
    priceGuard: priceGuard === 'none' ? undefined : priceGuard,
  });

const ok = (result: unknown): MulticallSlot => ({ status: 'success', result });
const fail: MulticallSlot = { status: 'failure', error: new Error('reverted') };

/** An Active ERC-20 loan with ERC-20 collateral and both-party consent,
 *  as `getLoanDetails` decodes it (enums as numbers). */
const LOAN = {
  status: 0,
  assetType: 0,
  collateralAssetType: 0,
  collateralAsset: ASSET,
  collateralAmount: 5n,
  principalAsset: PRINCIPAL,
  collateralLiquidity: LIQUIDITY_LIQUID,
  principalLiquidity: LIQUIDITY_LIQUID,
  riskAndTermsConsentFromBoth: true,
};

/** `getAssetPriceStatus`: [status, price, decimals]; 0 = Priced. */
const PRICED = [0, 2_000_00000000n, 8];

/** Every slot answering, in plan order. */
function allGood(plan: readonly ForcedCloseReadEntry[]): MulticallSlot[] {
  return plan.map((e) => {
    switch (e.key) {
      case 'block':
        return ok(46_725_021n);
      case 'loan':
        return ok(LOAN);
      case 'collateral':
        return ok([0, []]);
      case 'defaultable':
        return ok(true);
      case 'sequencer':
        return ok(true);
      case 'paused':
        return ok(false);
      case 'kyc':
        return ok([true, '0x']);
      case 'priceCollateral':
      case 'pricePrincipal':
        return ok(PRICED);
      case 'decimalsCollateral':
      case 'decimalsPrincipal':
        return ok(18);
      case 'priceGuard':
        return ok(GUARD);
      case 'closeOutCollateral':
      case 'closeOutPrincipal':
        return ok([2_000_00000000n, 8]);
      case 'lastSale':
        return ok({ phase: 0 });
      case 'ltv':
        return ok([rawCloseOutAnswer('calculateLTV', 5_000n)]);
      case 'risk':
        return ok([11_000n, 0n]);
    }
  });
}

describe('forcedCloseReadPlan', () => {
  it('asks the block of Multicall3 itself, first', () => {
    const plan = planWith(ASSET);
    expect(plan[0].key).toBe('block');
    expect(plan[0].contract.address).toBe(MC3);
    expect(plan[0].contract.functionName).toBe('getBlockNumber');
  });

  it('asks the pair only when both assets are known', () => {
    const pairKeys = ['priceCollateral', 'pricePrincipal', 'decimalsCollateral', 'decimalsPrincipal'];
    const keys = planWith(ASSET).map((e) => e.key);
    for (const k of pairKeys) expect(keys).toContain(k);
    for (const plan of [planWith(undefined), planWith(ASSET, 'none')]) {
      for (const k of pairKeys) expect(plan.map((e) => e.key)).not.toContain(k);
    }
  });

  it('addresses every diamond read at the diamond, with the loan where one is needed', () => {
    for (const e of planWith(ASSET)) {
      if (
        e.key === 'block' ||
        e.key === 'decimalsCollateral' ||
        e.key === 'decimalsPrincipal' ||
        e.key === 'closeOutCollateral' ||
        e.key === 'closeOutPrincipal'
      ) {
        continue;
      }
      expect(e.contract.address).toBe(DIAMOND);
    }
    const byKey = Object.fromEntries(planWith(ASSET).map((e) => [e.key, e.contract]));
    expect(byKey.loan.args).toEqual([7n]);
    expect(byKey.defaultable.args).toEqual([7n]);
    expect(byKey.kyc.args).toEqual([7n]);
    // As the default itself would read it.
    expect(byKey.ltv.functionName).toBe('previewAsCloseOut');
    expect(byKey.ltv.args).toEqual([[{ id: 7n, kind: 1 }]]);
    expect(byKey.priceCollateral.args).toEqual([ASSET]);
    expect(byKey.pricePrincipal.args).toEqual([PRINCIPAL]);
    // `decimals()` is asked of each token itself.
    expect(byKey.decimalsCollateral.address).toBe(ASSET);
    expect(byKey.decimalsPrincipal.address).toBe(PRINCIPAL);
  });

  // #4474 — the route no longer reads live depth, so neither does the
  // card: it asks the price-status reads `tryOracleRate` makes.
  it('asks the price status the route rule reads, and no depth read', () => {
    const plan = planWith(ASSET);
    const byKey = Object.fromEntries(plan.map((e) => [e.key, e.contract]));
    expect(byKey.priceCollateral.functionName).toBe('getAssetPriceStatus');
    expect(byKey.pricePrincipal.functionName).toBe('getAssetPriceStatus');
    expect(plan.map((e) => e.contract.functionName)).not.toContain('checkLiquidityOnActiveNetwork');
  });

  // #4009 — a distrusted leg's close-out answer, asked of the guard,
  // beside the Diamond's own pointer to it.
  it('asks the guard for both close-out answers only when the guard is known', () => {
    const byKey = Object.fromEntries(planWith(ASSET).map((e) => [e.key, e.contract]));
    expect(byKey.priceGuard.functionName).toBe('getPriceGuard');
    expect(byKey.closeOutCollateral).toMatchObject({
      address: GUARD,
      functionName: 'getAssetPriceCloseOut',
      args: [ASSET],
    });
    expect(byKey.closeOutPrincipal).toMatchObject({ address: GUARD, args: [PRINCIPAL] });
    const keys = planWith(ASSET, PRINCIPAL, 'none').map((e) => e.key);
    expect(keys).toContain('priceGuard');
    expect(keys).not.toContain('closeOutCollateral');
    expect(keys).not.toContain('closeOutPrincipal');
  });

  it('calls the guard with the fragment the compiled guard ABI carries', async () => {
    const { PriceGuardABI } = await import('@vaipakam/contracts/abis');
    const compiled = (PriceGuardABI as readonly { type: string; name?: string }[]).find(
      (f) => f.type === 'function' && f.name === 'getAssetPriceCloseOut',
    );
    expect(PRICE_GUARD_CLOSE_OUT_ABI[0]).toEqual(compiled);
  });
});

describe('forcedCloseFacts — the close-out answer of a distrusted leg (#4009)', () => {
  const DIVERGENT = [2, 0n, 0];
  const slotsWith = (plan: readonly ForcedCloseReadEntry[], over: Record<string, MulticallSlot>) =>
    allGood(plan).map((slot, i) => over[plan[i].key] ?? slot);

  it('prices a distrusted leg the guard prices as a close-out', () => {
    const plan = planWith(ASSET);
    const facts = forcedCloseFacts(plan, slotsWith(plan, { priceCollateral: ok(DIVERGENT) }));
    expect(facts.pairPrice).toBe('priced');
  });

  it('reads a reverted close-out slot as the guard refusing', () => {
    const plan = planWith(ASSET);
    const facts = forcedCloseFacts(
      plan,
      slotsWith(plan, { priceCollateral: ok(DIVERGENT), closeOutCollateral: fail }),
    );
    expect(facts.pairPrice).toBe('distrusted');
  });

  it('leaves the pair unread when the guard was not asked, or the pointer disagrees', () => {
    const unasked = planWith(ASSET, PRINCIPAL, 'none');
    expect(forcedCloseFacts(unasked, slotsWith(unasked, { priceCollateral: ok(DIVERGENT) })).pairPrice).toBeUndefined();
    const plan = planWith(ASSET);
    const moved = slotsWith(plan, {
      priceCollateral: ok(DIVERGENT),
      closeOutCollateral: fail,
      priceGuard: ok('0x000000000000000000000000000000000000cafe'),
    });
    expect(forcedCloseFacts(plan, moved).pairPrice).toBeUndefined();
    const unreadPointer = slotsWith(plan, { priceCollateral: ok(DIVERGENT), priceGuard: fail });
    expect(forcedCloseFacts(plan, unreadPointer).pairPrice).toBeUndefined();
  });

  it('needs no close-out answer when both legs are priced', () => {
    const plan = planWith(ASSET);
    const facts = forcedCloseFacts(
      plan,
      slotsWith(plan, { closeOutCollateral: fail, closeOutPrincipal: fail }),
    );
    expect(facts.pairPrice).toBe('priced');
  });
});

describe('forcedCloseFacts', () => {
  it('maps a fully answered aggregate, block included', () => {
    const plan = planWith(ASSET);
    expect(forcedCloseFacts(plan, allGood(plan))).toEqual({
      block: 46_725_021n,
      active: true,
      consentFromBoth: true,
      assetType: 'erc20',
      collateralIsBasket: false,
      collateralIsNft: false,
      defaultable: true,
      sequencerHealthy: true,
      paused: false,
      lenderKycAdmitted: true,
      collateralLeft: true,
      liquidAtOpening: true,
      pairPrice: 'priced',
      lastSalePhase: 'none',
      ltvCollapsed: false,
    });
  });

  it('keeps defaultability when the LTV read reverts — the case the batching rule was written for', () => {
    const plan = planWith(ASSET);
    const slots = allGood(plan).map((s, i) => (plan[i].key === 'ltv' ? fail : s));
    const facts = forcedCloseFacts(plan, slots);
    expect(facts.ltvCollapsed).toBeUndefined();
    expect(facts.defaultable).toBe(true);
    expect(facts.block).toBe(46_725_021n);
  });

  it('reads a refused loan-to-value as unread, never as no collapse', () => {
    const plan = planWith(ASSET);
    const refused = ok([rawCloseOutRefusal('calculateLTV', '0xdeadbeef')]);
    const slots = allGood(plan).map((s, i) => (plan[i].key === 'ltv' ? refused : s));
    expect(forcedCloseFacts(plan, slots).ltvCollapsed).toBeUndefined();
  });

  // #2083 — the contract's own verdict on its lender-KYC gate.
  it('reads the KYC admission verdict, and an unread or odd one as unread', () => {
    const plan = planWith(ASSET);
    const at = (slot: MulticallSlot) =>
      forcedCloseFacts(plan, allGood(plan).map((s, i) => (plan[i].key === 'kyc' ? slot : s)));
    expect(at(ok([false, '0x5bfa8f2b'])).lenderKycAdmitted).toBe(false);
    expect(at(fail).lenderKycAdmitted).toBeUndefined();
    expect(at(ok('true')).lenderKycAdmitted).toBeUndefined();
    expect(at(fail).defaultable).toBe(true);
  });

  it('needs BOTH halves of the LTV comparison', () => {
    const plan = planWith(ASSET);
    const slots = allGood(plan).map((s, i) => (plan[i].key === 'risk' ? fail : s));
    expect(forcedCloseFacts(plan, slots).ltvCollapsed).toBeUndefined();
  });

  it('reports a collapse against the resolved threshold', () => {
    const plan = planWith(ASSET);
    const slots = allGood(plan).map((s, i) => (plan[i].key === 'ltv' ? ok([rawCloseOutAnswer('calculateLTV', 11_001n)]) : s));
    expect(forcedCloseFacts(plan, slots).ltvCollapsed).toBe(true);
  });

  // #4474 — the opening liquidity is the loan's own stored record, both
  // legs, never a live read.
  it('reads liquid at opening off both stored legs', () => {
    const plan = planWith(ASSET);
    const withLoan = (loan: object) =>
      forcedCloseFacts(plan, allGood(plan).map((s, i) => (plan[i].key === 'loan' ? ok(loan) : s)));
    expect(withLoan({ ...LOAN, collateralLiquidity: 1 }).liquidAtOpening).toBe(false);
    expect(withLoan({ ...LOAN, principalLiquidity: 1n }).liquidAtOpening).toBe(false);
    expect(withLoan({ ...LOAN, collateralLiquidity: undefined }).liquidAtOpening).toBeUndefined();
  });

  it('leaves the pair unread when a price slot fails, and the rest standing', () => {
    const plan = planWith(ASSET);
    for (const key of ['priceCollateral', 'pricePrincipal', 'decimalsCollateral', 'decimalsPrincipal']) {
      const slots = allGood(plan).map((s, i) => (plan[i].key === key ? fail : s));
      const facts = forcedCloseFacts(plan, slots);
      expect(facts.pairPrice, key).toBeUndefined();
      expect(facts.defaultable).toBe(true);
      expect(facts.block).toBe(46_725_021n);
    }
  });

  it('leaves the pair unread for a plan without both assets', () => {
    expect(forcedCloseFacts(planWith(undefined), allGood(planWith(undefined))).pairPrice).toBeUndefined();
  });

  // #2148 round 4 P2 — the inverse of what this case first asserted. A
  // resolved state must carry the block it was resolved at, so facts the
  // app cannot date are not stated: a failed block call unreads them all.
  it('unreads every fact when the block call failed — a decision it cannot date is not stated', () => {
    const plan = planWith(ASSET);
    const slots = allGood(plan).map((s, i) => (plan[i].key === 'block' ? fail : s));
    const facts = forcedCloseFacts(plan, slots);
    expect(facts.block).toBeUndefined();
    for (const [key, value] of Object.entries(facts)) {
      expect(value, key).toBeUndefined();
    }
  });

  it('treats a block of the wrong shape the same as a failed one', () => {
    const plan = planWith(ASSET);
    const slots = allGood(plan).map((s, i) => (plan[i].key === 'block' ? ok('46725021') : s));
    expect(forcedCloseFacts(plan, slots).defaultable).toBeUndefined();
  });

  // #2148 round 1 P1 — the loan's OWN status, consent and shape come from
  // the same execution as the polled facts, so the published block dates
  // the whole decision rather than part of it.
  it('reads status, consent and shape off the loan struct in the same aggregate', () => {
    const plan = planWith(ASSET);
    const withLoan = (loan: object) =>
      forcedCloseFacts(plan, allGood(plan).map((s, i) => (plan[i].key === 'loan' ? ok(loan) : s)));
    expect(withLoan({ ...LOAN, status: 1 }).active).toBe(false);
    expect(withLoan({ ...LOAN, riskAndTermsConsentFromBoth: false }).consentFromBoth).toBe(false);
    expect(withLoan({ ...LOAN, assetType: 1 }).assetType).toBe('rental');
    expect(withLoan({ ...LOAN, collateralAssetType: 2 }).collateralIsNft).toBe(true);
    // Enums may decode as bigint on some paths; the mapper reads either.
    expect(withLoan({ ...LOAN, status: 0n, assetType: 0n, collateralAssetType: 1n })).toMatchObject({
      active: true,
      assetType: 'erc20',
      collateralIsNft: true,
    });
  });

  it('leaves status, consent and shape unread when the loan slot failed, and the rest standing', () => {
    const plan = planWith(ASSET);
    const facts = forcedCloseFacts(plan, allGood(plan).map((s, i) => (plan[i].key === 'loan' ? fail : s)));
    expect(facts.active).toBeUndefined();
    expect(facts.consentFromBoth).toBeUndefined();
    expect(facts.assetType).toBeUndefined();
    expect(facts.collateralIsNft).toBeUndefined();
    expect(facts.defaultable).toBe(true);
    expect(facts.block).toBe(46_725_021n);
  });

  // #2148 round 2 P2 — the price slots answer about the assets the
  // CALLER named; the aggregate's own loan struct says which assets the
  // loan actually holds. They must agree or the answer is not about this
  // loan.
  it('reads the pair only when the asked assets are the loan struct\'s own', () => {
    const plan = planWith(ASSET);
    const withLoan = (loan: object) =>
      forcedCloseFacts(plan, allGood(plan).map((s, i) => (plan[i].key === 'loan' ? ok(loan) : s)));
    // Same address, different case — still the same asset.
    expect(withLoan({ ...LOAN, collateralAsset: ASSET.toUpperCase().replace('0X', '0x') }).pairPrice).toBe('priced');
    // A different token on either leg: the slots answered about something else.
    const other = '0x00000000000000000000000000000000000beef0';
    expect(withLoan({ ...LOAN, principalAsset: other }).pairPrice).toBeUndefined();
    const facts = withLoan({ ...LOAN, collateralAsset: other });
    expect(facts.pairPrice).toBeUndefined();
    // The rest of the decision is untouched by the mismatch.
    expect(facts.defaultable).toBe(true);
    expect(facts.block).toBe(46_725_021n);
    // No struct address to compare against: not an answer either.
    expect(withLoan({ ...LOAN, collateralAsset: undefined }).pairPrice).toBeUndefined();
  });

  it('does not read a struct of an unexpected shape as evidence', () => {
    const plan = planWith(ASSET);
    const facts = forcedCloseFacts(plan, allGood(plan).map((s, i) => (plan[i].key === 'loan' ? ok(['not', 'a', 'struct']) : s)));
    expect(facts.active).toBeUndefined();
    expect(facts.consentFromBoth).toBeUndefined();
  });

  it('reads what collateral is left off the loan, and an odd answer as unread', () => {
    const plan = planWith(ASSET);
    const withAmount = (collateralAmount: unknown) =>
      forcedCloseFacts(plan, allGood(plan).map((s, i) => (plan[i].key === 'loan' ? ok({ ...LOAN, collateralAmount }) : s)));
    expect(withAmount(1n).collateralLeft).toBe(true);
    expect(withAmount(0n).collateralLeft).toBe(false);
    expect(withAmount(undefined).collateralLeft).toBeUndefined();
  });

  it('reads collateral priced at nothing as handed over in kind', () => {
    const plan = planWith(ASSET);
    const worthless = ok([rawCloseOutRefusal('calculateLTV', ZERO_COLLATERAL_SELECTOR)]);
    const slots = allGood(plan).map((s, i) => (plan[i].key === 'ltv' ? worthless : s));
    expect(forcedCloseFacts(plan, slots).ltvCollapsed).toBe(true);
  });

  it('refuses a slot count that does not match the plan rather than mis-assigning fields', () => {
    const plan = planWith(ASSET);
    expect(() => forcedCloseFacts(plan, allGood(plan).slice(1))).toThrow(/slot/);
  });
});

describe('pairPriceOf', () => {
  const priced = [0, 1n, 8];
  const unavailable = [1, 0n, 0];
  const divergent = [2, 0n, 0];
  const at = (collateral: unknown, principal: unknown, cd: unknown = 18, pd: unknown = 6) =>
    pairPriceOf({ collateral, principal, collateralDecimals: cd, principalDecimals: pd });

  it('reads both legs priced as priced', () => {
    expect(at(priced, priced)).toBe('priced');
  });

  it('names the asset without a price, or with a zero one, collateral first', () => {
    expect(at(unavailable, priced)).toBe('no-collateral-price');
    expect(at(priced, unavailable)).toBe('no-principal-price');
    expect(at(unavailable, unavailable)).toBe('no-collateral-price');
    expect(at([0, 0n, 8], priced)).toBe('no-collateral-price');
    expect(at(priced, [0, 0n, 8])).toBe('no-principal-price');
  });

  it('names an asset with no source even when a token’s decimals did not read', () => {
    expect(
      pairPriceOf({ collateral: unavailable, principal: priced, collateralDecimals: undefined, principalDecimals: 6 }),
    ).toBe('no-collateral-price');
  });

  it('reads decimals above the cap as no usable price for that asset', () => {
    expect(at(priced, priced, 37)).toBe('no-collateral-price');
    expect(at(priced, priced, 18, 37)).toBe('no-principal-price');
    expect(at(priced, priced, 18, 36)).toBe('priced');
  });

  it('reads a distrusted leg the guard also refuses as a close-out as distrusted', () => {
    const refused = (collateral: unknown, principal: unknown) =>
      pairPriceOf({
        collateral,
        principal,
        collateralDecimals: 18,
        principalDecimals: 6,
        collateralCloseOut: CLOSE_OUT_REFUSED,
        principalCloseOut: CLOSE_OUT_REFUSED,
      });
    expect(refused(divergent, priced)).toBe('distrusted');
    expect(refused(priced, divergent)).toBe('distrusted');
  });

  // #4009: inside triggerDefault a distrusted read is asked again as a
  // close-out's, which uses the primary price once an announced silence's
  // wait has passed. The card must not claim a refusal the default would
  // not make.
  it('reads a distrusted leg the guard prices as a close-out as priced', () => {
    const withCloseOut = (cco: unknown, pco: unknown, c = divergent, p = priced) =>
      pairPriceOf({
        collateral: c,
        principal: p,
        collateralDecimals: 18,
        principalDecimals: 6,
        collateralCloseOut: cco,
        principalCloseOut: pco,
      });
    expect(withCloseOut([5n, 8], CLOSE_OUT_REFUSED)).toBe('priced');
    expect(withCloseOut(CLOSE_OUT_REFUSED, [5n, 8], priced, divergent)).toBe('priced');
    // A close-out price of zero is no usable price.
    expect(withCloseOut([0n, 8], CLOSE_OUT_REFUSED)).toBe('no-collateral-price');
    // One leg rescued, the other still refused: distrusted.
    expect(withCloseOut([5n, 8], CLOSE_OUT_REFUSED, divergent, divergent)).toBe('distrusted');
  });

  it('leaves a distrusted leg unread when the close-out answer was not asked', () => {
    expect(at(divergent, priced)).toBeUndefined();
    expect(
      pairPriceOf({
        collateral: divergent,
        principal: priced,
        collateralDecimals: 18,
        principalDecimals: 6,
        collateralCloseOut: CLOSE_OUT_UNASKED,
      }),
    ).toBeUndefined();
    // A priced leg never needs one.
    expect(at(priced, priced)).toBe('priced');
  });

  it('lets an asset with no source outrank a distrusted other one, as closeOutRate does', () => {
    expect(at(divergent, unavailable)).toBe('no-principal-price');
  });

  it('reads anything of an unexpected shape as unread', () => {
    expect(at(undefined, priced)).toBeUndefined();
    expect(at([3, 1n, 8], priced)).toBeUndefined();
    expect(
      pairPriceOf({ collateral: priced, principal: priced, collateralDecimals: undefined, principalDecimals: 6 }),
    ).toBeUndefined();
    expect(at(priced, ['0', 1n, 8])).toBeUndefined();
  });
});

describe('the collateral shape in the aggregate (#4537)', () => {
  const at = (answer: MulticallSlot, collateralAsset: string = ASSET, assetType = 0) => {
    const plan = planWith(ASSET);
    const slots = allGood(plan).map((slot, i) =>
      plan[i].key === 'collateral' ? answer : plan[i].key === 'loan' ? ok({ ...LOAN, collateralAsset, assetType }) : slot,
    );
    return forcedCloseFacts(plan, slots).collateralIsBasket;
  };

  it('is the view’s own answer', () => {
    expect(at(ok([1, []]), `0x${'0'.repeat(40)}`)).toBe(true);
    expect(at(ok([0, []]))).toBe(false);
  });

  it('is no basket when the view fails but a single asset is named, and unknown when none is', () => {
    expect(at(fail)).toBe(false);
    expect(at(fail, `0x${'0'.repeat(40)}`)).toBeUndefined();
  });

  it('is never a basket on a rental, which has no collateral and needs no answer from the view', () => {
    expect(at(fail, `0x${'0'.repeat(40)}`, 1)).toBe(false);
    expect(at(fail, `0x${'0'.repeat(40)}`, 2)).toBe(false);
  });
});
