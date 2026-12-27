import { describe, expect, it } from 'vitest';

import {
  FORCED_CLOSE_FACTS,
  decideForcedClose,
  forcedCloseFacts,
  CALCULATE_LTV_SELECTOR,
  forcedCloseReadPlan,
  statesReachable,
  unreadViews,
} from './forcedCloseRule.mjs';
import { decideForcedClose as appDecideForcedClose } from '../../src/data/forcedClose.ts';
import {
  forcedCloseFacts as appForcedCloseFacts,
  forcedCloseReadPlan as appForcedCloseReadPlan,
} from '../../src/data/forcedCloseReads.ts';
import { DIAMOND_ABI_VIEM } from '../../src/contracts/diamond.ts';

/**
 * The drive's mirror of the forced-close decision against the app's own
 * code (#2133). Exhaustive over the rule's inputs, so a gate the page
 * gains and the drive lacks cannot pass.
 */
const DOMAIN = {
  assetType: ['erc20', 'rental', undefined],
  pairPrice: ['priced', 'no-collateral-price', 'no-principal-price', 'distrusted', undefined],
  lastSalePhase: ['none', 'waiting', 'open', 'on-sale', 'in-kind', undefined],
};
const domainOf = (k) => DOMAIN[k] ?? [true, false, undefined];

function* everyInput(i = 0, acc = {}) {
  if (i === FORCED_CLOSE_FACTS.length) {
    yield acc;
    return;
  }
  for (const v of domainOf(FORCED_CLOSE_FACTS[i])) yield* everyInput(i + 1, { ...acc, [FORCED_CLOSE_FACTS[i]]: v });
}

describe('the drive mirrors decideForcedClose (#2133)', () => {
  it('agrees with the app on every combination of read, unread and value', () => {
    let n = 0;
    for (const input of everyInput()) {
      n += 1;
      if (decideForcedClose(input) !== appDecideForcedClose(input)) {
        expect(decideForcedClose(input), JSON.stringify(input)).toBe(appDecideForcedClose(input));
      }
    }
    // Every value of every fact: the whole space, not a sample.
    expect(n).toBe(FORCED_CLOSE_FACTS.reduce((acc, k) => acc * domainOf(k).length, 1));
  }, 60_000);
});

const DIAMOND = '0x' + '11'.repeat(20);
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
const ASSET = '0x' + '22'.repeat(20);
const PRINCIPAL = '0x' + '44'.repeat(20);
// Each plan variant: both assets known (the pair is asked), or either one
// missing (the pair is not asked, as on the page).
const GUARD = '0x' + '66'.repeat(20);
const ASSETS = [
  ['known, guard known', ASSET, PRINCIPAL, GUARD],
  ['known, guard unknown', ASSET, PRINCIPAL, undefined],
  ['collateral only', ASSET, undefined, GUARD],
  ['unknown', undefined, undefined, undefined],
];

const ltvAnswer = (bps) => [{ ok: true, view_: CALCULATE_LTV_SELECTOR, data: `0x${bps.toString(16).padStart(64, '0')}` }];

describe('the drive mirrors the read plan and its mapping (#2133)', () => {
  for (const [label, collateralAsset, principalAsset, priceGuard] of ASSETS) {
    it(`issues the page's reads in the page's order (assets ${label})`, () => {
      const shape = (plan) =>
        plan.map((e) => ({
          key: e.key,
          address: e.contract.address,
          functionName: e.contract.functionName,
          args: e.contract.args ?? [],
          // The page asks `previewAsCloseOut` through the shared library's own
          // slice of the Diamond ABI, the same function.
          abiIsDiamond: e.contract.abi === DIAMOND_ABI_VIEM || e.contract.functionName === 'previewAsCloseOut',
        }));
      const app = appForcedCloseReadPlan({
        diamond: DIAMOND,
        multicall3: MULTICALL3,
        loanId: 7n,
        collateralAsset,
        principalAsset,
        priceGuard,
      });
      const mine = forcedCloseReadPlan({
        diamond: DIAMOND,
        diamondAbi: DIAMOND_ABI_VIEM,
        multicall3: MULTICALL3,
        loanId: 7n,
        collateralAsset,
        principalAsset,
        priceGuard,
      });
      expect(shape(mine)).toEqual(shape(app));
      // The token reads call the same `decimals()` the page's erc20Abi does.
      for (const e of mine.filter((x) => x.key.startsWith('decimals'))) {
        const appEntry = app.find((x) => x.key === e.key);
        expect(e.contract.abi[0]).toEqual(appEntry.contract.abi.find((f) => f.name === 'decimals'));
      }
      for (const e of mine.filter((x) => x.key.startsWith('closeOut'))) {
        expect(e.contract.abi).toEqual(app.find((x) => x.key === e.key).contract.abi);
      }
      // The Multicall3 entry's fragment is the same one, by value.
      expect(mine[0].contract.abi).toEqual(app[0].contract.abi);
    });
  }

  // Slot values chosen to hit every branch of the mapper: success and
  // failure per slot, the asked asset matching or not, and each enum value.
  const loanVariants = [
    undefined,
    null,
    { status: 0, assetType: 0, collateralAssetType: 0, collateralAsset: ASSET, principalAsset: PRINCIPAL, collateralAmount: 5n, collateralLiquidity: 0, principalLiquidity: 0, riskAndTermsConsentFromBoth: true },
    { status: 1n, assetType: 1n, collateralAssetType: 2n, collateralAsset: ASSET.toUpperCase().replace('0X', '0x'), principalAsset: PRINCIPAL, collateralAmount: 0n, collateralLiquidity: 1n, principalLiquidity: 0n, riskAndTermsConsentFromBoth: false },
    { status: 0, assetType: 2, collateralAssetType: 1, collateralAsset: '0x' + '33'.repeat(20), principalAsset: PRINCIPAL, collateralLiquidity: 0, principalLiquidity: 1, riskAndTermsConsentFromBoth: 'yes' },
    { status: 0, assetType: 0, collateralAssetType: 0, collateralAsset: ASSET, principalAsset: '0x' + '55'.repeat(20), collateralLiquidity: 'x', riskAndTermsConsentFromBoth: true },
    { status: 0, assetType: 0, collateralAssetType: 0, collateralAsset: '0x' + '00'.repeat(20), principalAsset: PRINCIPAL, collateralLiquidity: 0, principalLiquidity: 0, riskAndTermsConsentFromBoth: true },
    // A rental holds no collateral asset at all.
    { status: 0, assetType: 1, collateralAssetType: 0, collateralAsset: '0x' + '00'.repeat(20), principalAsset: PRINCIPAL, collateralLiquidity: 0, principalLiquidity: 0, riskAndTermsConsentFromBoth: true },
    { status: 'x' },
  ];
  const results = {
    block: [123n, 0n, 'x'],
    collateral: [[0, []], [1, []], [1n, []], 'nope'],
    defaultable: [true, false, 0n],
    sequencer: [true, false],
    paused: [true, false],
    kyc: [[true, '0x'], [false, '0x5bfa8f2b'], 'nope'],
    priceCollateral: [[0, 2n * 10n ** 11n, 8], [1, 0n, 0], [2, 5n, 8], [0, 0n, 8], [9, 1n, 8], 'nope'],
    pricePrincipal: [[0n, 10n ** 8n, 8], [1n, 0n, 0], [2n, 7n, 8], [0, 1n]],
    decimalsCollateral: [18, 6, 37, 'x'],
    decimalsPrincipal: [18n, 8, 40, null],
    priceGuard: [GUARD, '0x' + '77'.repeat(20), '0x' + '00'.repeat(20), 7n],
    closeOutCollateral: [[5n, 8], [0n, 8], 'x'],
    closeOutPrincipal: [[9n, 18], ['1', 8]],
    ltv: [ltvAnswer(12_000n), ltvAnswer(9_000n), [], 'x', [{ ok: false, view_: CALCULATE_LTV_SELECTOR, data: '0x1fb202b3' }], [{ ok: false, view_: CALCULATE_LTV_SELECTOR, data: '0xebb1e0ba' }]],
    lastSale: [{ phase: 0 }, { phase: 3n }, { phase: 4 }, { phase: 9 }, 'nope'],
    risk: [[11_000n], ['x'], 'nope'],
  };
  const pick = (arr, seed) => arr[seed % arr.length];

  for (const [label, collateralAsset, principalAsset, priceGuard] of ASSETS) {
    it(`maps every slot the way the page does (assets ${label})`, () => {
      const appPlan = appForcedCloseReadPlan({
        diamond: DIAMOND,
        multicall3: MULTICALL3,
        loanId: 7n,
        collateralAsset,
        principalAsset,
        priceGuard,
      });
      const plan = forcedCloseReadPlan({
        diamond: DIAMOND,
        diamondAbi: DIAMOND_ABI_VIEM,
        multicall3: MULTICALL3,
        loanId: 7n,
        collateralAsset,
        principalAsset,
        priceGuard,
      });
      for (let seed = 0; seed < 600; seed++) {
        const slots = plan.map((e, i) => {
          if ((seed >> (i % 9)) % 7 === 0) return { status: 'failure', error: new Error('reverted') };
          const result =
            e.key === 'loan' ? pick(loanVariants, seed + i) : pick(results[e.key], Math.floor(seed / (i + 1)));
          return { status: 'success', result };
        });
        expect(forcedCloseFacts(plan, slots), `seed ${seed}`).toEqual(appForcedCloseFacts(appPlan, slots));
      }
    });
  }

  it('refuses a slot count that does not match the plan, as the page does', () => {
    const plan = forcedCloseReadPlan({ diamond: DIAMOND, diamondAbi: [], multicall3: MULTICALL3, loanId: 1n, collateralAsset: undefined, principalAsset: undefined });
    expect(() => forcedCloseFacts(plan, [])).toThrow(/slot\(s\) for a plan of/);
  });
});

const ALL_READ = {
  active: true,
  consentFromBoth: true,
  assetType: 'erc20',
  collateralIsNft: false,
  collateralIsBasket: false,
  defaultable: true,
  sequencerHealthy: true,
  paused: false,
  lenderKycAdmitted: true,
  collateralLeft: true,
  liquidAtOpening: true,
  pairPrice: 'priced',
  lastSalePhase: 'none',
  ltvCollapsed: false,
};

describe('statesReachable', () => {
  it('is the single resolved state when every fact was read', () => {
    expect([...statesReachable(ALL_READ)]).toEqual(['ready-needs-route']);
    expect([...statesReachable({ ...ALL_READ, paused: true })]).toEqual(['blocked-paused']);
    expect([...statesReachable({ ...ALL_READ, defaultable: false })]).toEqual(['not-yet']);
    expect([...statesReachable({ ...ALL_READ, lenderKycAdmitted: false })]).toEqual(['blocked-kyc']);
    expect([...statesReachable({ ...ALL_READ, sequencerHealthy: false })]).toEqual(['blocked-sequencer']);
    expect([...statesReachable({ ...ALL_READ, liquidAtOpening: false, consentFromBoth: false })]).toEqual([
      'blocked-no-consent',
    ]);
    expect([...statesReachable({ ...ALL_READ, pairPrice: 'no-collateral-price' })]).toEqual(['blocked-price-missing']);
    expect([...statesReachable({ ...ALL_READ, pairPrice: 'no-principal-price' })]).toEqual(['blocked-price-missing']);
    expect([...statesReachable({ ...ALL_READ, pairPrice: 'distrusted' })]).toEqual(['blocked-price-distrusted']);
    const unpriced = { ...ALL_READ, pairPrice: 'no-collateral-price' };
    expect([...statesReachable({ ...unpriced, lastSalePhase: 'on-sale' })]).toEqual(['blocked-last-sale']);
    expect([...statesReachable({ ...unpriced, lastSalePhase: 'in-kind' })]).toEqual(['ready-in-kind']);
    expect([...statesReachable({ ...unpriced, lastSalePhase: undefined })].sort()).toEqual([
      'blocked-last-sale',
      'blocked-price-missing',
      'ready-in-kind',
    ]);
    expect([...statesReachable({ ...ALL_READ, assetType: 'rental' })]).toEqual(['ready-rental']);
    // A basket's own entry: past grace it is that, before grace it is not yet,
    // and no single-collateral answer moves it.
    const basket = { active: true, paused: false, defaultable: true, collateralIsBasket: true };
    expect([...statesReachable(basket)]).toEqual(['basket-elsewhere']);
    expect([...statesReachable({ ...basket, defaultable: false })]).toEqual(['not-yet']);
  });

  it('ignores an unread fact the rule never reaches', () => {
    // A paused protocol decides before every other gate.
    expect([...statesReachable({ paused: true, active: true })]).toEqual(['blocked-paused']);
    // A refused deadline decides before the sequencer and everything after it.
    expect(
      [...statesReachable({ active: true, paused: false, lenderKycAdmitted: true, defaultable: false, collateralIsBasket: false })],
    ).toEqual(['not-yet']);
    // The KYC gate decides before the repayment window (#2083).
    expect([...statesReachable({ active: true, paused: false, lenderKycAdmitted: false, collateralIsBasket: false })]).toEqual([
      'blocked-kyc',
    ]);
  });

  it('widens over an unread fact the rule does reach', () => {
    // The grace window read as over, the pause flag unread: the card may
    // honestly say paused or anything downstream of a defaultable loan.
    const s = statesReachable({ ...ALL_READ, paused: undefined, defaultable: false });
    expect([...s].sort()).toEqual(['blocked-paused', 'not-yet']);
  });

  it('never reaches unknown, which is the page answering an unread fact', () => {
    expect(statesReachable({}).has('unknown')).toBe(false);
    expect(statesReachable(undefined).has('unknown')).toBe(false);
  });

  it('names the views behind the facts it could not read', () => {
    expect(unreadViews(ALL_READ)).toEqual([]);
    expect(unreadViews({ ...ALL_READ, paused: undefined, ltvCollapsed: undefined })).toEqual([
      'paused',
      'previewAsCloseOut(Ltv) / getRiskConfig',
    ]);
    expect(unreadViews({ ...ALL_READ, pairPrice: undefined })).toEqual([
      'getAssetPriceStatus / decimals / getAssetPriceCloseOut',
    ]);
  });

  it('widens an unread pair price over all of its values', () => {
    expect([...statesReachable({ ...ALL_READ, pairPrice: undefined })].sort()).toEqual([
      'blocked-price-distrusted',
      'blocked-price-missing',
      'ready-needs-route',
    ]);
  });
});
