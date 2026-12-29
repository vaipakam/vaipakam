/**
 * The offer and the acceptance a scenario signs, as plain values: no chain, no
 * key, so `packages/contracts/scripts/fork-scenario-terms.test.mjs` can hold
 * them to the checked-in ABIs in CI.
 *
 * The field LISTS come from the compiled ABI. The VALUES are stated here, so a
 * field the contracts gain has a type and no value until someone chooses one.
 * `requireEveryField` names it, before anything is signed or sent.
 */
const ZERO = '0x0000000000000000000000000000000000000000';
const BYTES32_ZERO = `0x${'0'.repeat(64)}`;
const UNIT = 10n ** 18n;

/** The `{ name, type }` fields of tuple argument `pick(input)` of `functionName`. */
export function tupleFields(abi, functionName, pick, source) {
  const fn = abi.find((e) => e.type === 'function' && e.name === functionName);
  const fields = fn?.inputs?.find((i) => i.type === 'tuple' && pick(i))?.components;
  if (!fields?.length) {
    throw new Error(`fork-scenarios: could not read ${functionName}'s terms tuple from ${source}; re-export the ABIs `
      + '(contracts/script/exportFrontendAbis.sh) before running scenarios');
  }
  return fields.map(({ name, type }) => ({ name, type }));
}

export const offerFields = (abi) => tupleFields(abi, 'createOffer', (i) => /CreateOfferParams$/.test(i.internalType ?? ''), 'OfferCreateFacet.json');
export const acceptFields = (abi) => tupleFields(abi, 'acceptOffer', (i) => /AcceptTerms$/.test(i.internalType ?? ''), 'OfferAcceptFacet.json');

/** `value` when it states every one of `fields`; otherwise refused, naming each one missing. */
export function requireEveryField(what, fields, value) {
  const missing = fields.filter(({ name }) => value[name] === undefined || value[name] === null).map(({ name, type }) => `${name} (${type})`);
  if (missing.length) throw new Error(`fork-scenarios: the ${what} states no value for ${missing.join(', ')}; give each one in lib/terms.mjs`);
  return value;
}

/** An ordinary liquid lender offer at chain time `now`, with `overrides`. */
export function offerValues({ now, mocks }, overrides = {}) {
  const amount = overrides.amount ?? 1_000n * UNIT;
  const collateralAmount = overrides.collateralAmount ?? (125n * UNIT) / 100n;
  return {
    offerType: 0,
    lendingAsset: mocks.liquidToken2,
    amount,
    interestRateBps: 500n,
    collateralAsset: mocks.liquidToken,
    collateralAmount,
    durationDays: 7n,
    assetType: 0,
    tokenId: 0n,
    quantity: 0n,
    creatorRiskAndTermsConsent: true,
    prepayAsset: mocks.liquidToken2,
    collateralAssetType: 0,
    collateralTokenId: 0n,
    collateralQuantity: 0n,
    allowsPartialRepay: false,
    amountMax: amount,
    interestRateBpsMax: overrides.interestRateBps ?? 500n,
    collateralAmountMax: collateralAmount,
    periodicInterestCadence: 0,
    expiresAt: BigInt(now + 7 * 86_400),
    fillMode: 0,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    refinanceTargetLoanId: 0n,
    useFullTermInterest: true,
    lifecycleFlex: 0,
    integrator: ZERO,
    linkKind: 0,
    linkMarginBps: 0,
    rateFarFromAverageAcknowledged: false,
    minLiquidationLtvBps: 0,
    maxLiqDiscountBps: 10_000,
    // No due-by date: an ordinary offer's term is its durationDays.
    dueBy: 0n,
    ...overrides,
  };
}

/** The acceptance of `offer` (built here, or read back with `getOffer`), with `overrides`. */
export function acceptValues({ now, nonce, offerKey, acceptor, creator, settingsVersion }, offer, overrides = {}) {
  return {
    acceptor,
    offerCreator: creator,
    offerKey,
    offerType: offer.offerType,
    lendingAsset: offer.lendingAsset,
    collateralAsset: offer.collateralAsset,
    amount: offer.amount,
    collateralAmount: offer.collateralAmount,
    interestRateBps: offer.interestRateBps,
    durationDays: offer.durationDays,
    tokenId: offer.tokenId,
    collateralTokenId: offer.collateralTokenId,
    quantity: offer.quantity,
    collateralQuantity: offer.collateralQuantity,
    assetType: offer.assetType,
    collateralAssetType: offer.collateralAssetType,
    prepayAsset: offer.prepayAsset,
    useFullTermInterest: offer.useFullTermInterest,
    allowsPartialRepay: offer.allowsPartialRepay,
    allowsPrepayListing: offer.allowsPrepayListing,
    allowsParallelSale: offer.allowsParallelSale,
    refinanceTargetLoanId: offer.refinanceTargetLoanId,
    linkedLoanId: 0n,
    parallelSaleOrderHash: BYTES32_ZERO,
    periodicInterestCadence: offer.periodicInterestCadence,
    riskAndTermsConsent: true,
    acknowledgedIlliquidLendingAsset: ZERO,
    acknowledgedIlliquidCollateralAsset: ZERO,
    nonce,
    deadline: BigInt(now + 3600),
    riskTermsHash: BYTES32_ZERO,
    acceptorFull: false,
    acceptorMaxCStar: 0n,
    acceptorAllowFullDowngrade: false,
    // The acceptor's own choices, never copied from the offer (the creator's
    // are the creator's): no integrator, no unusual-rate confirmation, and any
    // liquidation line and discount the loan opens with.
    integrator: ZERO,
    rateFarFromAverageAcknowledged: false,
    minLiquidationLtvBps: 0,
    maxLiqDiscountBps: 10_000,
    // Must equal the offer's.
    dueBy: offer.dueBy,
    // The acceptor's own vault settings as they stand when it signs.
    settingsVersion,
    ...overrides,
  };
}

const LENDER = 0;
const ERC20_ASSET = 0;
const ERC721_ASSET = 1;

/**
 * What posting offer `p` sets aside: the commitment header's asset, token id
 * and amount. The same rule as `script/lib/OfferPostCommit.sol` `stake` and
 * `LibOfferCreate.creatorStake`, in the same order: a carry-over refinance
 * request sets aside nothing new WHATEVER its collateral is, and an NFT's then
 * keeps its token id with zero units.
 */
export function stakeOf(p, { carryOver, rentalBufferBps }) {
  const big = (v) => BigInt(v ?? 0);
  const units = (kind, quantity) => (Number(kind) === ERC721_ASSET ? 1n : big(quantity));
  const erc20Loan = Number(p.assetType) === ERC20_ASSET;
  if (Number(p.offerType) === LENDER) {
    if (erc20Loan) return [p.lendingAsset, 0n, big(p.amountMax) === 0n ? big(p.amount) : big(p.amountMax)];
    return [p.lendingAsset, big(p.tokenId), units(p.assetType, p.quantity)];
  }
  if (!erc20Loan) {
    const prepay = big(p.amount) * big(p.durationDays);
    return [p.prepayAsset, 0n, prepay + (prepay * BigInt(rentalBufferBps)) / 10_000n];
  }
  const nft = Number(p.collateralAssetType) !== ERC20_ASSET;
  if (carryOver) return [p.collateralAsset, nft ? big(p.collateralTokenId) : 0n, 0n];
  if (nft) return [p.collateralAsset, big(p.collateralTokenId), units(p.collateralAssetType, p.collateralQuantity)];
  return [p.collateralAsset, 0n, big(p.collateralAmountMax) === 0n ? big(p.collateralAmount) : big(p.collateralAmountMax)];
}

/**
 * The call that sends a step adding money to `owner`'s vault, whose settings
 * stand at `version`: the step itself while there is no version, else a
 * `multicall` that names the version first. `result` turns the call's return
 * data into the step's own. `codec` is viem (`encodeFunctionData`,
 * `decodeFunctionResult`), handed in so this file imports nothing.
 */
export function namedStep({ codec, version, owner, vaultFactoryAbi, multicallAbi, facetAbi, functionName, args }) {
  if (BigInt(version) === 0n) return { abi: facetAbi, functionName, args, result: (data) => data };
  const calls = [
    { callData: codec.encodeFunctionData({ abi: vaultFactoryAbi, functionName: 'nameSettingsVersion', args: [owner, BigInt(version)] }), allowFailure: false },
    { callData: codec.encodeFunctionData({ abi: facetAbi, functionName, args }), allowFailure: false },
  ];
  return {
    abi: multicallAbi, functionName: 'multicall', args: [calls],
    result: (data) => codec.decodeFunctionResult({ abi: multicallAbi, functionName: 'multicall', data })[1].returnData,
  };
}

// ---------------------------------------------------------------------------
// What a loan opened from an offer must record. A field of `getLoanDetails`
// is stated in exactly one of these places, and the CI test holds their sum to
// the compiled `Loan` tuple: a field the contracts gain, lose or rename fails
// there, not on the first fork run.
// ---------------------------------------------------------------------------

/** Every field `getLoanDetails` returns, from the compiled ABI. */
export function loanFields(abi) {
  const fields = abi.find((e) => e.type === 'function' && e.name === 'getLoanDetails')?.outputs?.[0]?.components;
  if (!fields?.length) throw new Error('fork-scenarios: could not read getLoanDetails\'s Loan tuple from LoanFacet.json');
  return fields.map((c) => c.name);
}

/**
 * The only fields a created position may leave unstated: the identifiers the
 * chain mints (the loan id and the two token ids), which nothing fixes in
 * advance.
 */
export const CHAIN_ASSIGNED_AT_CREATION = ['id', 'lenderTokenId', 'borrowerTokenId'];

/** The fields each scenario states itself: the parties, the state, and what
 *  depends on the loan it compares with. */
export const STATED_BY_SCENARIO = [
  'status', 'lender', 'borrower', 'principalLiquidity', 'collateralLiquidity', 'prepayAmount', 'bufferAmount',
  'liquidationLtvBpsAtInit', 'initLtvCapBpsAtInit',
];

/**
 * The terms a position created from `offer` must carry, read off the stored
 * offer, so a created position is compared against what was actually offered,
 * not against a transcription of it.
 */
export function termsFromOffer(offer) {
  return {
    principal: offer.amount, principalAsset: offer.lendingAsset, interestRateBps: offer.interestRateBps,
    durationDays: offer.durationDays, collateralAsset: offer.collateralAsset, collateralAmount: offer.collateralAmount,
    assetType: offer.assetType, collateralAssetType: offer.collateralAssetType, tokenId: offer.tokenId,
    quantity: offer.quantity, collateralTokenId: offer.collateralTokenId, collateralQuantity: offer.collateralQuantity,
    prepayAsset: offer.prepayAsset, useFullTermInterest: offer.useFullTermInterest,
    allowsPartialRepay: offer.allowsPartialRepay, allowsPrepayListing: offer.allowsPrepayListing,
    periodicInterestCadence: offer.periodicInterestCadence,
  };
}

/**
 * The clock and counters of a loan filled at `at` by `acceptor` for
 * `durationDays`: every running counter is zero, and the retired remaining-day
 * slot (#3169) is never written.
 */
export function creationClock({ at, offerId, durationDays, acceptor, rental = false }) {
  return {
    offerId, startTime: at, interestAccrualStart: at, retiredInterestRemainingDays: 0n,
    // `lastDeductTime` is an NFT rental's daily-deduction clock; an ERC-20
    // loan has no daily deduction, so it stays unset.
    lastPeriodicInterestSettledAt: at, lastDeductTime: rental ? at : 0n,
    interestSettled: 0n,
    // #3649: the term the opening fee paid for, counted from the start. An
    // NFT rental pays no opening fee, so it records none.
    lifTermOrigin: rental ? 0n : at, lifPaidDays: rental ? 0 : Number(durationDays),
    // No scenario links an offer's rate to a reference.
    rateFromLink: false,
    lenderDiscountAccAtInit: 0n, borrowerDiscountAccAtInit: 0n,
    matcher: acceptor, lenderNotifBilled: false, borrowerNotifBilled: false, riskAndTermsConsentFromBoth: true,
  };
}

/**
 * The figures a loan on one liquid collateral records from the settings in
 * force when it opens, `live` being those settings as their getters report
 * them (`LibLoanFees.recordAtOpening`, `LibCollateralStamp`, the grace
 * schedule's number):
 *
 *  - the caller's reward is the base less the slippage, at most the most, and
 *    at most the collateral asset's own limit where it has one (0 = none);
 *  - the match fee is stored plus one, so that 0 can mean "never recorded";
 *  - the discounted liquidation's tier is the LOWER of the collateral's
 *    close-out tier and the lent asset's tier, and none at all for a loan
 *    whose own tier is none.
 */
export function openingStamps(live) {
  const discountTier = live.tier === 0 ? 0 : Math.min(live.collateralCloseOutTier, live.lendingTier);
  return {
    treasuryFeeBps: live.treasuryFeeBps, loanInitiationFeeBpsAtInit: live.openingFeeBps,
    minHealthFactorAtInit: live.healthFloor,
    fallbackLenderBonusBpsAtInit: live.fallbackLenderBonusBps, fallbackTreasuryBpsAtInit: live.fallbackTreasuryBps,
    liquidationHandlingFeeBps: live.handlingFeeBps,
    rewardBaseBps: live.rewardBaseBps, rewardMostBps: live.rewardMostBps, rewardAssetCapBps: live.rewardAssetCapBps,
    matchFeeBpsPlusOne: BigInt(live.matchFeeBps) + 1n,
    graceSchedule: live.graceSchedule,
    liqDiscountTierAtInit: discountTier,
    liqDiscountBpsAtInit: discountTier === 0 ? 0 : live.tierDiscountsBps[discountTier - 1],
  };
}
