/**
 * The aggregate's plan and mapper, tested without a chain.
 *
 * The property that matters is the one the old per-query design existed
 * for: a failed slot is `undefined` for ITS field and nothing else. The
 * expected shape of that failure is an LTV revert on illiquid collateral,
 * which must leave defaultability standing.
 */
import { describe, expect, it } from 'vitest';
import { LIQUIDITY_LIQUID } from '../contracts/preflights';
import {
  forcedCloseFacts,
  forcedCloseReadPlan,
  pairPriceOf,
  type ForcedCloseReadEntry,
  type MulticallSlot,
} from './forcedCloseReads';

const DIAMOND = '0x000000000000000000000000000000000000d1a0' as const;
const MC3 = '0xca11bde05977b3631167028862be2a173976ca11' as const;
const ASSET = '0x00000000000000000000000000000000000a55e7' as const;
const PRINCIPAL = '0x0000000000000000000000000000000000001e4d' as const;

const planWith = (
  asset: `0x${string}` | undefined,
  principal: `0x${string}` | undefined | 'none' = PRINCIPAL,
) =>
  forcedCloseReadPlan({
    diamond: DIAMOND,
    multicall3: MC3,
    loanId: 7n,
    collateralAsset: asset,
    principalAsset: principal === 'none' ? undefined : principal,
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
      case 'defaultable':
        return ok(true);
      case 'sequencer':
        return ok(true);
      case 'paused':
        return ok(false);
      case 'kyc':
        return ok([true, '0x']);
      case 'match':
        return ok([false, 0n]);
      case 'matchConfig':
        return ok([true, 0n, 0n]);
      case 'priceCollateral':
      case 'pricePrincipal':
        return ok(PRICED);
      case 'decimalsCollateral':
      case 'decimalsPrincipal':
        return ok(18);
      case 'ltv':
        return ok(5_000n);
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
      if (e.key === 'block' || e.key === 'decimalsCollateral' || e.key === 'decimalsPrincipal') {
        continue;
      }
      expect(e.contract.address).toBe(DIAMOND);
    }
    const byKey = Object.fromEntries(planWith(ASSET).map((e) => [e.key, e.contract]));
    expect(byKey.loan.args).toEqual([7n]);
    expect(byKey.defaultable.args).toEqual([7n]);
    expect(byKey.match.args).toEqual([7n]);
    expect(byKey.kyc.args).toEqual([7n]);
    expect(byKey.ltv.args).toEqual([7n]);
    expect(byKey.priceCollateral.args).toEqual([ASSET]);
    expect(byKey.pricePrincipal.args).toEqual([PRINCIPAL]);
    // `decimals()` is asked of each token itself.
    expect(byKey.decimalsCollateral.address).toBe(ASSET);
    expect(byKey.decimalsPrincipal.address).toBe(PRINCIPAL);
  });

  // #2082 — the switch behind the candidate answer, read in the same
  // execution so "off" and "no candidate" carry one block.
  it('asks the internal-match switch in the same aggregate', () => {
    const byKey = Object.fromEntries(planWith(ASSET).map((e) => [e.key, e.contract]));
    expect(byKey.matchConfig.functionName).toBe('getInternalMatchConfigBundle');
    expect(byKey.matchConfig.args).toBeUndefined();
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
});

describe('forcedCloseFacts', () => {
  it('maps a fully answered aggregate, block included', () => {
    const plan = planWith(ASSET);
    expect(forcedCloseFacts(plan, allGood(plan))).toEqual({
      block: 46_725_021n,
      active: true,
      consentFromBoth: true,
      assetType: 'erc20',
      collateralIsNft: false,
      defaultable: true,
      sequencerHealthy: true,
      paused: false,
      lenderKycAdmitted: true,
      internalMatchCandidate: false,
      internalMatchEnabled: true,
      liquidAtOpening: true,
      pairPrice: 'priced',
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
    const slots = allGood(plan).map((s, i) => (plan[i].key === 'ltv' ? ok(11_001n) : s));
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

  it('reads the match candidate off the tuple', () => {
    const plan = planWith(ASSET);
    const slots = allGood(plan).map((s, i) => (plan[i].key === 'match' ? ok([true, 42n]) : s));
    expect(forcedCloseFacts(plan, slots).internalMatchCandidate).toBe(true);
  });

  // #2082 — a `false` candidate cannot say whether the book is empty or
  // matching is switched off; the switch is its own fact, and only a
  // well-formed answer counts as one.
  it('reads the internal-match switch off its own tuple, independently of the candidate', () => {
    const plan = planWith(ASSET);
    const withConfig = (slot: MulticallSlot) =>
      forcedCloseFacts(plan, allGood(plan).map((s, i) => (plan[i].key === 'matchConfig' ? slot : s)));
    const off = withConfig(ok([false, 500n, 25n]));
    expect(off.internalMatchEnabled).toBe(false);
    expect(off.internalMatchCandidate).toBe(false);
    expect(withConfig(ok([true, 0n, 0n])).internalMatchEnabled).toBe(true);
    // A Diamond without the getter, or an answer of the wrong shape, is
    // unread — never "off" — and touches nothing else.
    const unread = withConfig(fail);
    expect(unread.internalMatchEnabled).toBeUndefined();
    expect(unread.defaultable).toBe(true);
    expect(unread.block).toBe(46_725_021n);
    expect(withConfig(ok([0n, 0n, 0n])).internalMatchEnabled).toBeUndefined();
    expect(withConfig(ok(false)).internalMatchEnabled).toBeUndefined();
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

  it('reads a leg without a price, or a zero price, as unpriced', () => {
    expect(at(unavailable, priced)).toBe('unpriced');
    expect(at(priced, unavailable)).toBe('unpriced');
    expect(at([0, 0n, 8], priced)).toBe('unpriced');
  });

  it('reads decimals above the cap as unpriced', () => {
    expect(at(priced, priced, 37)).toBe('unpriced');
    expect(at(priced, priced, 18, 36)).toBe('priced');
  });

  it('reads a distrusted leg as distrusted', () => {
    expect(at(divergent, priced)).toBe('distrusted');
    expect(at(priced, divergent)).toBe('distrusted');
  });

  it('lets a missing price outrank a distrusted other leg, as tryOracleRate does', () => {
    expect(at(divergent, unavailable)).toBe('unpriced');
    expect(at(divergent, priced, 40)).toBe('unpriced');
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
