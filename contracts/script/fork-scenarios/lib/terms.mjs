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
