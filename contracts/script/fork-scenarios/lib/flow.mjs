/**
 * Offer / accept / accounting helpers shared by every scenario.
 *
 * Two things here are load-bearing and easy to get wrong by hand:
 *
 *  - The EIP-712 `AcceptTerms` struct is 34 fields and the ACCEPTOR signs it.
 *    Its field list is DERIVED from the compiled ABI rather than transcribed
 *    (see `ACCEPT_TERMS_FIELDS`), so it cannot drift. Its `offerKey` is
 *    `keccak256(abi.encode(uint256 offerId))` on a direct accept — a zero key
 *    is accepted by the encoder and then refused on-chain as
 *    `OfferTermsMismatch(1)`, which reads like a terms bug rather than a
 *    missing key.
 *  - Expiries and deadlines are taken from the CHAIN's block timestamp, not
 *    from wall-clock time. Scenarios warp the fork weeks forward to reach the
 *    default path, after which a wall-clock expiry is already in the past and
 *    every later offer dies on `OfferExpiryInPast`.
 */
import { keccak256, encodeAbiParameters, getContractAddress, maxUint256, pad, toFunctionSelector } from 'viem';
import {
  DIAMOND,
  ERC20,
  MOCKS,
  abi,
  chainNow,
  f18,
  forkChain,
  parseUnits,
  pub,
  rpc,
  tx,
  walletFor,
} from './chain.mjs';
import { simulate } from './errors.mjs';
import { nameRevert } from './selectors.mjs';
import { check, expectLedger, requireEnvelope } from './report.mjs';
// #2796 — the one quoting rule (the middle of the plan's accepted range), the
// same plain-Node copy the app's live drives use; its own test pins it to
// `forcedSaleQuoteAmount` in `@vaipakam/lib/routeBuilder`.
import { quoteFromPlan } from '../../../../apps/app/e2e/live/forcedSaleQuote.mjs';

export const ZERO = '0x0000000000000000000000000000000000000000';
export const BYTES32_ZERO = `0x${'0'.repeat(64)}`;

export const ABIS = {
  offerCreate: abi('OfferCreateFacet'),
  offerAccept: abi('OfferAcceptFacet'),
  loan: abi('LoanFacet'),
  metrics: abi('MetricsFacet'),
  positionWorth: abi('PositionWorthFacet'),
  risk: abi('RiskFacet'),
  repay: abi('RepayFacet'),
  vaultFactory: abi('VaultFactoryFacet'),
  claim: abi('ClaimFacet'),
  defaulted: abi('DefaultedFacet'),
  preclose: abi('PrecloseFacet'),
  // #3410 — the offset route lives on its own facet.
  precloseOffset: abi('PrecloseOffsetFacet'),
  partialWithdrawal: abi('PartialWithdrawalFacet'),
  refinance: abi('RefinanceFacet'),
  autoLifecycle: abi('AutoLifecycleFacet'),
  // #3410 — the consent and caps setters and readers.
  autoLifecycleSettings: abi('AutoLifecycleSettingsFacet'),
  config: abi('ConfigFacet'),
  // #4226 — the opening fee's per-day rule and its slices.
  feeLevels: abi('FeeLevelsFacet'),
  offerCancel: abi('OfferCancelFacet'),
  numeraireConfig: abi('NumeraireConfigFacet'),
  repayPeriodic: abi('RepayPeriodicFacet'),
  swapToRepay: abi('SwapToRepayFacet'),
  // #2416 — the partial route lives on its own facet; its function is not in
  // SwapToRepayFacet's ABI, so viem refuses to encode it from that one.
  swapToRepayPartial: abi('SwapToRepayPartialFacet'),
  earlyWithdrawal: abi('EarlyWithdrawalFacet'),
  earlyWithdrawalDirect: abi('EarlyWithdrawalDirectFacet'),
  profile: abi('ProfileFacet'),
  admin: abi('AdminFacet'),
  oracle: abi('OracleFacet'),
  nft: abi('VaipakamNFTFacet'),
  loupe: abi('DiamondLoupeFacet'),
  forcedSale: abi('ForcedSalePreviewFacet'),
  // #1558 — the refinance payoff permit and its view.
  refinancePayoff: abi('RefinancePayoffFacet'),
};

/** `ForcedSaleFacet.ForcedSaleKind`: which forced sale a plan is for. */
export const FORCED_SALE_KIND = { Periodic: 0, HealthFactor: 1, HealthFactorSplit: 2, TimeBasedDefault: 3 };

/**
 * #2796 — every forced sale sells only what settling the loan needs, at an
 * amount the caller names. The contract publishes the plan
 * (`previewForcedSale`: the least covering amount `sell`, the largest it
 * accepts `maxSell`, and whether even all the collateral covers the debt);
 * a sale quoted outside that range is refused before anything moves. This
 * returns the plan and the amount the scenario quotes from it (0 when the
 * plan sells nothing: no sale due, or a default that takes a route with no
 * sale).
 */
export async function forcedSaleQuote(loanId, kind) {
  const plan = await read(ABIS.forcedSale, 'previewForcedSale', [loanId, kind]);
  return { plan, sellAmount: quoteFromPlan(plan) };
}

export const read = (facetAbi, functionName, args = []) =>
  pub.readContract({ address: DIAMOND, abi: facetAbi, functionName, args });

export const balanceOf = (token, holder) =>
  pub.readContract({ address: token, abi: ERC20, functionName: 'balanceOf', args: [holder] });

export const mint = (account, token, whole) =>
  tx(account, { address: token, abi: ERC20, functionName: 'mint', args: [account.address, parseUnits(whole, 18)] }, 'mint');

export const approveDiamond = (account, token) =>
  tx(account, { address: token, abi: ERC20, functionName: 'approve', args: [DIAMOND, 2n ** 255n] }, 'approve');

export const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';

/**
 * #1558 — attach the refinance payoff permit to a posted refinance request.
 *
 * The payoff is pulled with an exact-amount, single-use Permit2 signature,
 * never a standing Diamond allowance. The borrower approves Permit2 for the
 * token (inert without a signature), reads the wallet's share of the payoff
 * at the request's last fillable moment (#3042: the new lender's net
 * principal pays the rest), signs a witness permit bound to (loanId, offerId) with
 * the Diamond as spender, and records it on the Diamond.
 *
 * Returns `null` on a Diamond that does not route the permit yet (a fork of
 * a chain deployed before #1558), where the old allowance path still pays.
 */
export async function attachPayoffPermitIfRouted(borrower, loanId, offerId, expiresAt) {
  const selector = toFunctionSelector('setRefinancePayoffPermit(uint256,uint256,uint256,uint256,bytes)');
  const host = await read(ABIS.loupe, 'facetAddress', [selector]);
  if (host === ZERO) return null;
  const deadline = BigInt(expiresAt) - 1n;
  // #3042 — the new lender's net principal pays the old lender directly, so
  // the permit covers only the wallet's share of the payoff.
  const [asset, , , , walletShareBy] = await read(ABIS.refinancePayoff, 'getRefinancePayoff', [loanId, offerId, deadline]);
  await tx(borrower, { address: asset, abi: ERC20, functionName: 'approve', args: [PERMIT2, walletShareBy] }, 'approve Permit2');
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const nonce = BigInt(`0x${Buffer.from(bytes).toString('hex')}`);
  const signature = await walletFor(borrower).signTypedData({
    domain: { name: 'Permit2', chainId: forkChain.id, verifyingContract: PERMIT2 },
    types: {
      PermitWitnessTransferFrom: [
        { name: 'permitted', type: 'TokenPermissions' },
        { name: 'spender', type: 'address' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
        { name: 'witness', type: 'RefinancePayoff' },
      ],
      TokenPermissions: [
        { name: 'token', type: 'address' },
        { name: 'amount', type: 'uint256' },
      ],
      RefinancePayoff: [
        { name: 'loanId', type: 'uint256' },
        { name: 'offerId', type: 'uint256' },
      ],
    },
    primaryType: 'PermitWitnessTransferFrom',
    message: {
      permitted: { token: asset, amount: walletShareBy },
      spender: DIAMOND,
      nonce,
      deadline,
      witness: { loanId, offerId },
    },
  });
  const receipt = await tx(borrower, {
    address: DIAMOND, abi: ABIS.refinancePayoff, functionName: 'setRefinancePayoffPermit',
    args: [offerId, walletShareBy, nonce, deadline, signature],
  }, 'setRefinancePayoffPermit');
  return { asset, maxAmount: walletShareBy, nonce, deadline, gas: receipt.gasUsed };
}

/** A liquid/liquid lender offer with every range bound pinned to the point value. */
/**
 * #3412 — how long a price-exposed transaction stays valid. This harness is
 * plain Node and cannot import the TypeScript source, so it mirrors the one
 * rule in `packages/lib/src/txDeadline.ts` (`TX_DEADLINE_SECONDS`); keep the
 * two equal.
 */
export const TX_DEADLINE_SECONDS = 30 * 60;

/**
 * The `validUntil` every price-exposed entry takes (`createOffer`, the offer
 * mutators, `setLenderIntent`, swap-to-repay, the sale entries, the offset and
 * the handover): the chain's latest block time plus the window — never the
 * host clock, since the fork's clock is moved by the scenarios. Read it right
 * before the write or dry run it goes into.
 */
export async function txValidUntil() {
  return BigInt(await chainNow()) + BigInt(TX_DEADLINE_SECONDS);
}

/**
 * #3412 — the seller's reviewed bounds a sale entry takes
 * (`reviewedMinSellerNet`, `reviewedMaxHeld`) when the scenario has no review
 * to bind: no floor on the net, no ceiling on the held balance, so the
 * protocol performs no drift check. Spread before the deadline:
 * `[...args, ...NO_DRIFT_SALE_BOUNDS, await txValidUntil()]`.
 */
export const NO_DRIFT_SALE_BOUNDS = Object.freeze([0n, maxUint256]);

export async function offerParams(overrides = {}) {
  const now = await chainNow();
  const amount = overrides.amount ?? parseUnits('1000', 18);
  const collateralAmount = overrides.collateralAmount ?? parseUnits('1.25', 18);
  return {
    offerType: 0,
    lendingAsset: MOCKS.liquidToken2,
    amount,
    interestRateBps: 500n,
    collateralAsset: MOCKS.liquidToken,
    collateralAmount,
    durationDays: 7n,
    assetType: 0,
    tokenId: 0n,
    quantity: 0n,
    creatorRiskAndTermsConsent: true,
    prepayAsset: MOCKS.liquidToken2,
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
    linkMarginBps: 0n,
    rateFarFromAverageAcknowledged: false,
    minLiquidationLtvBps: 0,
    maxLiqDiscountBps: 10_000,
    ...overrides,
  };
}

/**
 * The protocol's own ADMISSION-LIMIT refusals — governance-set bounds on
 * what a new loan may look like (risk limits, the term cap). Every loan a
 * scenario creates has a fixed shape, and a valid governance setting can make
 * the deployment refuse it on one of these limits. That is the scenario's
 * ENVELOPE, not a broken flow, so it is reported as DID NOT RUN naming the
 * refusal — enforced in the shared `createOffer` / `acceptOffer`, so no loan a
 * scenario creates can be outside it silently. Any OTHER refusal still
 * aborts (createOffer) or comes back as a refusal the scenario asserts on.
 */
const ADMISSION_LIMITS = new Set(['HealthFactorTooLow', 'LTVExceeded', 'InitLtvAboveTier', 'CollateralBelowRequired', 'MinCollateralBelowFloor', 'OfferDurationExceedsCap']);
const requireAdmissible = (what, reason) => requireEnvelope('admission limits', !ADMISSION_LIMITS.has(refusalName(reason)),
  `the deployment refuses the scenario's ${what} on its own admission limit: ${reason}`);
const refusalName = (reason) => String(reason ?? '').split('(')[0];

/**
 * #3379 B3 part 2c — the creator's `OfferPost` commitment, built the way an
 * app builds it: from the offer's own fields and the set-aside rule
 * `LibOfferCreate.creatorStake` states, never by asking the Diamond for a
 * hash. It mirrors `contracts/script/lib/OfferPostCommit.sol`; a drift from
 * the Diamond's rule makes the vault refuse every post through it, so the copy
 * checks itself. The EIP-712 type is the header then the offer's fields in
 * `CreateOfferParams` order, read from the compiled ABI.
 */
const OFFER_POST_HEADER = [
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
  { name: 'setAsideAsset', type: 'address' },
  { name: 'setAsideTokenId', type: 'uint256' },
  { name: 'setAsideAmount', type: 'uint256' },
];
const PROOF_SIG = 1;
const COMMITMENT_DEADLINE_SECONDS = 86_400;
const LENDER = 0;
const ERC20_ASSET = 0;
const ERC721_ASSET = 1;
const FALLBACK_RENTAL_BUFFER_BPS = 500n;

function offerParamsFields() {
  const fn = ABIS.offerCreate.find((e) => e.type === 'function' && e.name === 'createOffer');
  const comps = fn?.inputs?.[0]?.components;
  if (!comps?.length) throw new Error('fork-scenarios: could not read createOffer\'s params tuple from OfferCreateFacet.json');
  return comps.map(({ name, type }) => ({ name, type }));
}

/**
 * The address `account`'s vault has or will have: the Diamond creates it with
 * CREATE2, salt = the owner, so it is known before it exists. Read, never
 * created here, so a dry run for a wallet the Diamond refuses stays a dry run.
 */
export async function predictedVaultAddress(account) {
  const known = await read(ABIS.vaultFactory, 'getUserVaultAddress', [account.address]);
  if (known !== ZERO) return known;
  const beacon = await read(ABIS.vaultFactory, 'getVaultBeacon');
  const bytecodeHash = await pub.readContract({
    address: beacon,
    abi: [{ type: 'function', name: 'PROXY_INIT_CODE_HASH', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] }],
    functionName: 'PROXY_INIT_CODE_HASH',
  });
  return getContractAddress({ opcode: 'CREATE2', from: DIAMOND, salt: pad(account.address), bytecodeHash });
}

async function rentalBufferBps() {
  try {
    const [, bps] = await read(ABIS.config, 'getRiskConfig');
    return BigInt(bps);
  } catch {
    return FALLBACK_RENTAL_BUFFER_BPS;
  }
}

/** `LibAutoRefinanceCheck.isCarryOver`, read from the public views. */
async function isCarryOver(creator, p) {
  if (!p.refinanceTargetLoanId) return false;
  const loan = await read(ABIS.loan, 'getLoanDetails', [p.refinanceTargetLoanId]);
  if (creator.address.toLowerCase() !== loan.borrower.toLowerCase()) return false;
  const big = (v) => BigInt(v ?? 0);
  if (big(p.collateralAmountMax) !== 0n && big(p.collateralAmountMax) !== big(p.collateralAmount)) return false;
  if (big(p.collateralAmount) !== loan.collateralAmount
    || BigInt(p.collateralTokenId) !== loan.collateralTokenId
    || BigInt(p.collateralQuantity) !== loan.collateralQuantity) return false;
  const lien = await read(ABIS.metrics, 'getLoanCollateralLien', [p.refinanceTargetLoanId]);
  return lien.user !== ZERO && !lien.released;
}

/** What posting `p` sets aside: the header's asset, token id and amount. */
async function offerStake(creator, p) {
  const big = (v) => BigInt(v ?? 0);
  const erc20Loan = Number(p.assetType) === ERC20_ASSET;
  if (Number(p.offerType) === LENDER) {
    if (erc20Loan) return [p.lendingAsset, 0n, big(p.amountMax) === 0n ? big(p.amount) : big(p.amountMax)];
    return [p.lendingAsset, big(p.tokenId), Number(p.assetType) === ERC721_ASSET ? 1n : big(p.quantity)];
  }
  if (!erc20Loan) {
    const prepay = big(p.amount) * big(p.durationDays);
    return [p.prepayAsset, 0n, prepay + (prepay * (await rentalBufferBps())) / 10_000n];
  }
  if (Number(p.collateralAssetType) !== ERC20_ASSET) {
    return [p.collateralAsset, big(p.collateralTokenId),
      Number(p.collateralAssetType) === ERC721_ASSET ? 1n : big(p.collateralQuantity)];
  }
  if (await isCarryOver(creator, p)) return [p.collateralAsset, 0n, 0n];
  return [p.collateralAsset, 0n, big(p.collateralAmountMax) === 0n ? big(p.collateralAmount) : big(p.collateralAmountMax)];
}

/**
 * The full `createOffer` argument list for `creator` posting `p`: the offer,
 * its `validUntil`, and the creator's signed `OfferPost` commitment in its
 * vault's EIP-712 domain. Use for every write and dry run of `createOffer`.
 */
export async function createOfferArgs(creator, p) {
  const vault = await predictedVaultAddress(creator);
  const [setAsideAsset, setAsideTokenId, setAsideAmount] = await offerStake(creator, p);
  const nonce = BigInt(`0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}`);
  const deadline = BigInt(await chainNow()) + BigInt(COMMITMENT_DEADLINE_SECONDS);
  const sig = await walletFor(creator).signTypedData({
    domain: { name: 'Vaipakam Vault', version: '1', chainId: forkChain.id, verifyingContract: vault },
    types: { OfferPost: [...OFFER_POST_HEADER, ...offerParamsFields()] },
    primaryType: 'OfferPost',
    message: { nonce, deadline, setAsideAsset, setAsideTokenId, setAsideAmount, ...p },
  });
  return [p, await txValidUntil(), { proof: PROOF_SIG, nonce, deadline, sig }];
}

export async function createOffer(creator, overrides = {}) {
  const offer = await offerParams(overrides);
  const args = await createOfferArgs(creator, offer);
  const sim = await simulate(DIAMOND, ABIS.offerCreate, 'createOffer', args, creator.address);
  if (!sim.ok) { requireAdmissible('offer', sim.name); throw new Error(`createOffer would revert: ${sim.name}`); }
  const receipt = await tx(creator, { address: DIAMOND, abi: ABIS.offerCreate, functionName: 'createOffer', args }, 'createOffer');
  return { offerId: BigInt(sim.result), offer, gas: receipt.gasUsed };
}

/**
 * The EIP-712 `AcceptTerms` field list, DERIVED from the compiled ABI rather
 * than transcribed here.
 *
 * EIP-712 encodes a struct's members in DECLARATION order, and the ABI's
 * tuple components are emitted in that same order by the compiler — so the
 * `terms` parameter of `acceptOffer` already carries the exact names, types
 * and order the signature needs. Reading them from there means a contract-
 * side struct change reaches this harness through the ABI re-export, instead
 * of silently producing a refused signature against a stale hand-written
 * copy.
 *
 * #3379 B3 part 2c-2: the acceptor's VAULT checks the signature, as an
 * `Accept` commitment in its own domain: the vault header (the nonce, the
 * deadline and what the accept sets aside), then every `AcceptTerms` field
 * but `acceptor`, `nonce` and `deadline`, in struct order
 * (`LibVaultCommitmentTypes.ACCEPT_TYPE`; `LibAcceptTermsTest` pins the type
 * string to the encoding). The domain name is not in the ABI and stays
 * literal below.
 */
const ACCEPT_TERMS_FIELDS = (() => {
  const fn = ABIS.offerAccept.find((e) => e.type === 'function' && e.name === 'acceptOffer');
  const terms = fn?.inputs?.find((i) => i.type === 'tuple' && /AcceptTerms$/.test(i.internalType ?? ''));
  if (!terms?.components?.length) {
    throw new Error(
      "fork-scenarios: could not read acceptOffer's AcceptTerms tuple from OfferAcceptFacet.json — " +
        're-export the ABIs (contracts/script/exportFrontendAbis.sh) before running scenarios',
    );
  }
  return terms.components.map(({ name, type }) => ({ name, type }));
})();

const ACCEPT_TYPES = {
  Accept: [
    ...OFFER_POST_HEADER,
    ...ACCEPT_TERMS_FIELDS.filter(({ name }) => !['acceptor', 'nonce', 'deadline'].includes(name)),
  ],
};

/** What accepting on `terms` sets aside in the acceptor's vault
 *  (`LibAcceptTerms.stake`): a borrower's collateral on an ERC-20 loan. */
function acceptStake(terms) {
  const big = (v) => BigInt(v ?? 0);
  if (Number(terms.offerType) !== LENDER || Number(terms.assetType) !== ERC20_ASSET) return [ZERO, 0n, 0n];
  const t = Number(terms.collateralAssetType);
  if (t === ERC20_ASSET) return [terms.collateralAsset, 0n, big(terms.collateralAmount)];
  if (t === ERC721_ASSET) return [terms.collateralAsset, big(terms.collateralTokenId), 1n];
  return [terms.collateralAsset, big(terms.collateralTokenId), big(terms.collateralQuantity)];
}

/** The acceptor's signature of its `Accept` commitment to `terms`. */
export async function signAccept(acceptor, terms) {
  const [setAsideAsset, setAsideTokenId, setAsideAmount] = acceptStake(terms);
  return walletFor(acceptor).signTypedData({
    domain: {
      name: 'Vaipakam Vault', version: '1', chainId: forkChain.id,
      verifyingContract: await predictedVaultAddress(acceptor),
    },
    types: ACCEPT_TYPES,
    primaryType: 'Accept',
    message: { ...terms, setAsideAsset, setAsideTokenId, setAsideAmount },
  });
}

export async function acceptTerms(offerId, offer, acceptor, creator, overrides = {}) {
  const now = await chainNow();
  return {
    acceptor: acceptor.address,
    offerCreator: creator.address,
    offerKey: keccak256(encodeAbiParameters([{ type: 'uint256' }], [offerId])),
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
    // The nonce is a per-acceptor one-shot ledger (`AcceptNonceUsed`), not a
    // counter — any never-before-used value is valid.
    nonce: BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000)),
    deadline: BigInt(now + 3600),
    riskTermsHash: BYTES32_ZERO,
    acceptorFull: false,
    acceptorMaxCStar: 0n,
    acceptorAllowFullDowngrade: false,
    ...overrides,
  };
}

/**
 * Read an offer back from the chain and accept it.
 *
 * Use this for any offer this process did not construct — an offset vehicle,
 * a sale listing, anything a facet created on a user's behalf. Rebuilding
 * those terms by hand means guessing at fields the facet chose (the offset
 * vehicle's `offerType` is the one that caught this), and the accept then
 * fails `OfferTermsMismatch(n)` against a value that was always knowable.
 */
export async function acceptStoredOffer(offerId, acceptor, overrides = {}) {
  const stored = await read(ABIS.offerCancel, 'getOffer', [offerId]);
  // A vehicle offer (offset, loan sale) is LINKED to the loan it settles, and
  // the signed terms must carry that link — otherwise the accept refuses
  // `OfferTermsMismatch(24)` against a value the chain already knows.
  const linkedLoanId = await read(ABIS.offerCancel, 'getOfferLinkedLoanId', [offerId]).catch(() => 0n);
  return acceptOffer(offerId, stored, acceptor, { address: stored.creator }, { linkedLoanId, ...overrides });
}

/**
 * #3443 — an offer can be filled only once its terms have stood the
 * Diamond's minimum age (`getMinTermsAgeSec`). A live taker simply arrives
 * later; a scenario that posts and accepts back to back advances the fork by
 * exactly the shortfall first, never otherwise.
 */
export async function waitOutTermsAge(offerId) {
  const minAge = await read(ABIS.config, 'getMinTermsAgeSec', []).catch(() => null);
  if (minAge === null) return; // a Diamond without the rule
  const { termsSetAt } = await read(ABIS.offerCancel, 'getOffer', [offerId]);
  if (!termsSetAt) return; // terms that carry no age
  const readyAt = BigInt(termsSetAt) + BigInt(minAge);
  const now = BigInt(await chainNow());
  if (readyAt > now + 1n) {
    await rpc('evm_increaseTime', [Number(readyAt - now)]);
    await rpc('evm_mine');
  }
}

export async function acceptOffer(offerId, offer, acceptor, creator, overrides = {}) {
  await waitOutTermsAge(offerId);
  const terms = await acceptTerms(offerId, offer, acceptor, creator, overrides);
  const signature = await signAccept(acceptor, terms);
  const sim = await simulate(DIAMOND, ABIS.offerAccept, 'acceptOffer', [offerId, terms, signature], acceptor.address);
  if (!sim.ok) { requireAdmissible('loan', sim.name); return { ok: false, reason: sim.name }; }
  const receipt = await tx(
    acceptor,
    { address: DIAMOND, abi: ABIS.offerAccept, functionName: 'acceptOffer', args: [offerId, terms, signature] },
    'acceptOffer',
  );
  return { ok: true, gas: receipt.gasUsed, receipt };
}

/**
 * Seed both roles, create a lender offer and accept it.
 * Returns `{ loanId, offerId, offer }`.
 */
/**
 * Open an ordinary liquid/liquid loan.
 *
 * By default the borrower is also funded AND approved in the lending asset,
 * so a later scenario can repay. `borrowerCanRepayFromWallet: false` leaves
 * the Diamond with NO allowance over the borrower's lending asset once the
 * loan is open — for a scenario that claims repayment happens from
 * collateral alone, where a wallet the protocol could quietly debit would
 * let a broken implementation pass.
 */
export async function openLoan({ lender, borrower, borrowerCanRepayFromWallet = true, ...overrides } = {}) {
  const { liquidToken: collateral, liquidToken2: lending } = MOCKS;
  await mint(lender, lending, '100000');
  await approveDiamond(lender, lending);
  await mint(borrower, collateral, '100000');
  await approveDiamond(borrower, collateral);
  if (borrowerCanRepayFromWallet) {
    await mint(borrower, lending, '100000');
    await approveDiamond(borrower, lending);
  }
  const { offerId, offer } = await createOffer(lender, overrides);
  const accepted = await acceptOffer(offerId, offer, borrower, lender);
  if (!accepted.ok) throw new Error(`accept failed: ${accepted.reason}`);
  if (!borrowerCanRepayFromWallet) {
    await tx(borrower, { address: lending, abi: ERC20, functionName: 'approve', args: [DIAMOND, 0n] }, 'revoke lending allowance');
    const left = await pub.readContract({ address: lending, abi: [{ type: 'function', name: 'allowance', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }], stateMutability: 'view' }], functionName: 'allowance', args: [borrower.address, DIAMOND] });
    if (left !== 0n) throw new Error(`openLoan: the Diamond still holds a ${left} lending allowance from the borrower`);
  }
  const active = await read(ABIS.metrics, 'getUserActiveLoans', [borrower.address]);
  return { loanId: active[active.length - 1], offerId, offer, gas: accepted.gas };
}

/**
 * The account's vault address, CREATING it if it does not exist yet.
 *
 * `getUserVaultAddress` answers `address(0)` for a user who has no vault —
 * quietly, with no revert. Snapshotting that address then reports a balance
 * of zero for every token, which looks exactly like a real reading, and the
 * first thing to notice is an accounting assertion failing several steps
 * later against a party that was never being watched. This helper is the one
 * place that shape is handled: ensure, re-read, and refuse a zero.
 */
export async function vaultAddressFor(account) {
  let address = await read(ABIS.vaultFactory, 'getUserVaultAddress', [account.address]);
  if (address === ZERO) {
    await tx(account, { address: DIAMOND, abi: ABIS.vaultFactory, functionName: 'getOrCreateUserVault', args: [account.address] }, 'getOrCreateUserVault');
    address = await read(ABIS.vaultFactory, 'getUserVaultAddress', [account.address]);
  }
  if (address === ZERO) throw new Error(`no vault for ${account.address} even after getOrCreateUserVault`);
  return address;
}

/**
 * Snapshot every (token, holder) balance so a scenario can account a flow to
 * the wei. A zero-address holder is REFUSED rather than reported as an empty
 * balance — see `vaultAddressFor`; this is the second, independent guard on
 * the same failure, because the symptom is a number rather than an error.
 */
export async function snapshot(tokens, holders) {
  const out = {};
  for (const [tokenName, token] of Object.entries(tokens)) {
    for (const [holderName, holder] of Object.entries(holders)) {
      if (holder === undefined || holder === null) continue;
      if (holder === ZERO) throw new Error(`snapshot: holder "${holderName}" is the zero address — an unresolved vault reads as an empty balance, not as an error`);
      out[`${tokenName}.${holderName}`] = await balanceOf(token, holder);
    }
  }
  return out;
}

/** Non-zero deltas between two snapshots, formatted at 18 decimals. */
export function delta(before, after) {
  const out = {};
  for (const key of Object.keys(after)) {
    const d = after[key] - (before[key] ?? 0n);
    if (d !== 0n) out[key] = f18(d);
  }
  return out;
}

/** `LibVaipakam.LoanStatus`, so rows compare against the exact state. */
export const STATUS = { Active: 0, Repaid: 1, Defaulted: 2, Settled: 3 };

/**
 * The spec's dynamic keeper incentive for a collateral sale: the configured
 * max-liquidation-slippage budget minus the slippage realized against the
 * oracle value of what was sold, capped by the global incentive cap and the
 * collateral's per-asset cap (0 = none). Returns bps.
 */
export async function dynamicIncentiveBps(collateralAsset, principalAsset, soldCollateral, proceeds) {
  const [, maxSlippageBps, maxIncentiveBps] = await read(ABIS.config, 'getLiquidationConfig');
  const risk = await read(ABIS.config, 'getAssetRiskParams', [collateralAsset]);
  const [colPrice, colDec] = await read(ABIS.oracle, 'getAssetPrice', [collateralAsset]);
  const [prinPrice, prinDec] = await read(ABIS.oracle, 'getAssetPrice', [principalAsset]);
  // Both faucet tokens carry 18 decimals; the feeds carry their own.
  const expected = (soldCollateral * colPrice * 10n ** BigInt(prinDec)) / (prinPrice * 10n ** BigInt(colDec));
  let realized = 0n;
  if (proceeds < expected && expected !== 0n) {
    realized = ((expected - proceeds) * 10_000n) / expected;
    if (realized > maxSlippageBps) realized = maxSlippageBps;
  }
  let bps = maxSlippageBps - realized;
  if (bps > maxIncentiveBps) bps = maxIncentiveBps;
  const assetCap = BigInt(risk.liqBonusBps ?? 0);
  if (assetCap !== 0n && bps > assetCap) bps = assetCap;
  return bps;
}

// ---------------------------------------------------------------------------
// Configurable numbers come from the chain, never from this file.
//
// Every fee, share and floor below is governance-tunable, and a loan STAMPS
// the values in force when it opened. A scenario that hard-codes today's
// value certifies one deployment's configuration as if it were a protocol
// invariant — and reports a correct loan as a failure the day governance
// retunes. Expectations therefore read the live getter (for what a NEW loan
// will stamp) or the loan's own stamp (for how an OPEN loan settles).
// ---------------------------------------------------------------------------

/** The live fee configuration a loan opened now would stamp. */
export async function liveFees() {
  const [treasuryFeeBps] = await read(ABIS.config, 'getFeesConfig');
  const [firstPeriodBps, firstPeriodDays, yearlyBps] = await read(ABIS.feeLevels, 'getLoanInitiationFee');
  const matcherBps = await read(ABIS.config, 'getLifMatcherFeeBps');
  return {
    treasuryFeeBps,
    firstPeriodBps: BigInt(firstPeriodBps),
    firstPeriodDays: BigInt(firstPeriodDays),
    yearlyBps: BigInt(yearlyBps),
    matcherBps: BigInt(matcherBps),
  };
}

const LIF_YEAR_DAYS = 365n;

/** #4226 — the opening fee's rate for `termDays` as `num / den` bps
 *  (LibInitiationFee.rateFraction): the first-period rate by the day up to
 *  the first period, then plus the yearly rate by the day past it. */
function lifRateFraction(termDays, fees) {
  const t = BigInt(termDays);
  if (t <= fees.firstPeriodDays) return [fees.firstPeriodBps * t, fees.firstPeriodDays];
  return [fees.firstPeriodBps * LIF_YEAR_DAYS + fees.yearlyBps * (t - fees.firstPeriodDays), LIF_YEAR_DAYS];
}

/** The rate a loan of `termDays` stamps, whole bps rounded down. */
export function lifStampBps(termDays, fees) {
  const [num, den] = lifRateFraction(termDays, fees);
  return num / den;
}

/**
 * The opening fee on `amount` for `termDays`, and its matcher / remainder
 * split. `thirdPartyMatcher` is false for a direct accept and for a match a
 * party to the loan sent: no slice is paid to a party (#4226), so the
 * remainder (treasury and reserve, both paid to the treasury address) is
 * the whole fee. No integrator or inviter takes part in these scenarios.
 */
export function lifSplit(amount, termDays, fees, thirdPartyMatcher = false) {
  const [num, den] = lifRateFraction(termDays, fees);
  const lif = (amount * num) / (den * 10_000n);
  const toMatcher = thirdPartyMatcher ? (lif * fees.matcherBps) / 10_000n : 0n;
  return { lif, toMatcher, toTreasury: lif - toMatcher };
}

const YEAR_SECONDS_BPS = 365n * 86_400n * 10_000n;

/** Interest accrued by the SECOND (the forced-close and HF debt measure). */
export const perSecondInterest = (principal, rateBps, seconds) =>
  (principal * BigInt(rateBps) * BigInt(seconds)) / YEAR_SECONDS_BPS;

/** Spec late fee: 1% of principal on the first day past due, +0.5% per whole day, capped at 5%. */
export function lateFee(principal, endTime, at) {
  if (at <= endTime) return 0n;
  let bps = 100n + ((at - endTime) / 86_400n) * 50n;
  if (bps > 500n) bps = 500n;
  return (principal * bps) / 10_000n;
}

/**
 * The spec's forced-close proceeds waterfall ("Proceeds Distribution", the
 * sell-to-need rule of #2796): the keeper incentive first, on the debt the
 * sale settles (on the proceeds when they fall short of it); then the
 * lender, up to the debt (principal + interest + late fee), less the
 * treasury's fee on the recovered interest and late fee; then the handling
 * charge on the debt, SUBORDINATED — taken only from what is left after the
 * lender's full recovery; the borrower keeps the rest of the proceeds. The
 * collateral the sale did not take stays the borrower's. On an underwater
 * close the handling charge is zero and the lender bears the loss.
 */
export function forcedCloseWaterfall({ proceeds, incentiveBps, handlingBps, treasuryFeeBps, principal, interest, fee }) {
  const debt = principal + interest + fee;
  const base = proceeds < debt ? proceeds : debt;
  const bonus = (base * BigInt(incentiveBps)) / 10_000n;
  let rest = proceeds - bonus;
  const allocated = rest < debt ? rest : debt;
  rest -= allocated;
  const handlingDue = (debt * BigInt(handlingBps)) / 10_000n;
  const handling = rest < handlingDue ? rest : handlingDue;
  let interestFee = 0n;
  if (allocated > principal) {
    let recovered = allocated - principal;
    if (recovered > interest + fee) recovered = interest + fee;
    interestFee = (recovered * BigInt(treasuryFeeBps)) / 10_000n;
  }
  return { bonus, allocated, lender: allocated - interestFee, treasury: handling + interestFee, borrower: rest - handling };
}

// ---------------------------------------------------------------------------
// A position's whole observable state, asserted in one place.
//
// A row that checks ONE field of a position after a step — "the loan names
// the new lender", "the lien is unreleased" — certifies that field while any
// other could be wrong: the NFT the authority resolves through, the recorded
// collateral, the lien's holder or amount, the other side's receipt. Adding
// the missing field to that one row leaves the next row with the same gap.
// So every step asserts the WHOLE position through `expectPosition`: each
// tracked field either changes to the value the step states, or stays exactly
// what it was. Nothing is silently out of scope.
// ---------------------------------------------------------------------------

/**
 * Every field `expectPosition` tracks: EVERY field `getLoanDetails` returns —
 * derived from the compiled ABI, so a field the contract adds is tracked
 * without an edit here and none is hand-picked out — plus each position NFT's
 * holder and every field of the collateral lien.
 */
const LOAN_FIELDS = (() => {
  const fn = ABIS.loan.find((e) => e.type === 'function' && e.name === 'getLoanDetails');
  const comps = fn?.outputs?.[0]?.components;
  if (!comps?.length) throw new Error('fork-scenarios: could not read getLoanDetails\'s Loan tuple from LoanFacet.json');
  return comps.map((c) => c.name);
})();
const LIEN_FIELDS = ['lienUser', 'lienAsset', 'lienTokenId', 'lienAmount', 'lienAssetType', 'lienReleased'];

/**
 * What each position NFT carries beyond its holder (#2332 items 1 and 2):
 *
 * - `…NftStatus`: the position status the token records (`NFT_STATUS`);
 * - `…NftLock`: the transfer lock a live sale or offset link puts on it
 *   (`NFT_LOCK`);
 * - `…NftBinding`: `'ok'` when the token names THIS loan, the side it stands
 *   for, and its holder's enumerated token list contains it — otherwise the
 *   first of those that is wrong. A sale, handover or refinance that minted a
 *   correctly owned token pointing at another loan or the other role, or that
 *   left the holder→positions index stale, changes this field.
 *
 * A token that does not exist (burned, never minted) carries none of them, so
 * all three read `null` with its holder; a step that burns a token states only
 * `…NftOwner: null` and the rest follow (`expectPosition`).
 */
const NFT_SIDE_FIELDS = (side) => [`${side}NftOwner`, `${side}NftStatus`, `${side}NftLock`, `${side}NftBinding`];
export const POSITION_FIELDS = [...LOAN_FIELDS, ...NFT_SIDE_FIELDS('lender'), ...NFT_SIDE_FIELDS('borrower'), ...LIEN_FIELDS];

/**
 * The position statuses a position NFT records, by the specification's names:
 * a loan's NFTs read "Loan Initiated" from the fill, "Loan Defaulted" or
 * "Loan Liquidated" after a forced close, and are "Loan Closed" and burned as
 * their side is claimed. Indices are the `LoanPositionStatus` enum's.
 */
export const NFT_STATUS = {
  None: 0, OfferCreated: 1, LoanInitiated: 2, LoanRepaid: 3, LoanDefaulted: 4,
  LoanLiquidated: 5, LoanClosed: 6, LoanFallbackPending: 7,
};

/** Both position NFTs recording `status` — the shape every terminal step states. */
export const bothNfts = (status) => ({ lenderNftStatus: status, borrowerNftStatus: status });

/**
 * Why a position NFT is transfer-locked. The specification locks the lender
 * NFT while a lender sale offer is live and the borrower NFT while a preclose
 * offset link or a prepay collateral listing is live; each lock releases on
 * cancel or settlement. Indices are `LibERC721.LockReason`'s.
 */
export const NFT_LOCK = { None: 0, PrecloseOffset: 1, EarlyWithdrawalSale: 2, PrepayCollateralListing: 3, SwapToRepayIntent: 4 };

/**
 * The only fields a created position may leave unstated: the identifiers the
 * chain mints (the loan id and the two token ids), which nothing fixes in
 * advance. Every other field — terms, parties, NFTs, lien, fee stamps, and the
 * creation clock and counters (`creationFields`) — must be stated.
 */
export const CHAIN_ASSIGNED_AT_CREATION = ['id', 'lenderTokenId', 'borrowerTokenId'];

/**
 * The creation-time fields of a loan opened by accepting `offerId` in the
 * transaction `receipt`, called by `acceptor`: the clock starts at the fill
 * block, the retired remaining-day slot (#3169) is never written and reads
 * zero for the life of the loan, every running counter is zero (a rental's
 * deduction clock too, on an ERC-20 loan), the accept's
 * caller is the matcher, and both parties' consent is recorded.
 */
export async function creationFields(receipt, offerId, durationDays, acceptor, { rental = false } = {}) {
  const at = BigInt((await pub.getBlock({ blockNumber: receipt.blockNumber })).timestamp);
  return {
    offerId, startTime: at, interestAccrualStart: at, retiredInterestRemainingDays: 0n,
    // `lastDeductTime` is an NFT rental's daily-deduction clock; an ERC-20
    // loan has no daily deduction, so it stays unset.
    lastPeriodicInterestSettledAt: at, lastDeductTime: rental ? at : 0n,
    interestSettled: 0n,
    lenderDiscountAccAtInit: 0n, borrowerDiscountAccAtInit: 0n,
    matcher: acceptor, lenderNotifBilled: false, borrowerNotifBilled: false, riskAndTermsConsentFromBoth: true,
    // Both position NFTs: "Loan Initiated" from the fill, unlocked, and each
    // naming this loan and its own side.
    lenderNftStatus: NFT_STATUS.LoanInitiated, borrowerNftStatus: NFT_STATUS.LoanInitiated,
    lenderNftLock: NFT_LOCK.None, borrowerNftLock: NFT_LOCK.None,
    lenderNftBinding: 'ok', borrowerNftBinding: 'ok',
  };
}

/** A value that matches anything — only for ids a step mints fresh. */
export const ANY = Symbol('any');

const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : v);

/**
 * The holder of a position NFT, or `null` when the token does not exist
 * (burned, or never minted). ONLY that revert — `ERC721NonexistentToken` —
 * reads as `null`; a transport error or any other failure is rethrown, so a
 * flaky read can never be reported as a burned receipt.
 */
async function nftOwner(tokenId) {
  try { return lower(await pub.readContract({ address: DIAMOND, abi: ABIS.nft, functionName: 'ownerOf', args: [tokenId] })); }
  catch (e) {
    if (String(nameRevert(e) ?? '').startsWith('ERC721NonexistentToken(')) return null;
    throw e;
  }
}
export const positionNftOwner = nftOwner;

/**
 * One side's position NFT as the chain records it: its holder, status, lock
 * and binding (see `NFT_SIDE_FIELDS`), or all four `null` when the token does
 * not exist. The binding reads the token's own record (`getNFTPositionSummary`,
 * the same one `tokenURI` renders) and walks the holder's enumerated tokens, so
 * both directions of the token↔position link are checked.
 */
async function nftSide(side, tokenId, loanId) {
  const owner = await nftOwner(tokenId);
  const out = { [`${side}NftOwner`]: owner };
  if (owner === null) {
    return { ...out, [`${side}NftStatus`]: null, [`${side}NftLock`]: null, [`${side}NftBinding`]: null };
  }
  const summary = await read(ABIS.positionWorth, 'getNFTPositionSummary', [tokenId]);
  const held = await read(ABIS.nft, 'balanceOf', [owner]);
  let indexed = false;
  for (let i = 0n; i < held && !indexed; i++) {
    indexed = (await read(ABIS.nft, 'tokenOfOwnerByIndex', [owner, i])) === tokenId;
  }
  const binding = String(summary.loanId) !== String(loanId) ? `names loan ${summary.loanId}`
    : summary.isLender !== (side === 'lender') ? `carries the ${summary.isLender ? 'lender' : 'borrower'} role`
      : !indexed ? `missing from its holder's ${held} enumerated tokens`
        : 'ok';
  return {
    ...out,
    [`${side}NftStatus`]: Number(await read(ABIS.nft, 'nftStatusOf', [tokenId])),
    [`${side}NftLock`]: Number(await read(ABIS.nft, 'positionRoute', [tokenId])),
    [`${side}NftBinding`]: binding,
  };
}

/** The position as the chain reports it now. */
export async function positionOf(loanId) {
  const l = await read(ABIS.loan, 'getLoanDetails', [loanId]);
  const lien = await read(ABIS.metrics, 'getLoanCollateralLien', [loanId]);
  const out = {};
  for (const k of LOAN_FIELDS) out[k] = typeof l[k] === 'number' ? l[k] : lower(l[k]);
  Object.assign(out, await nftSide('lender', l.lenderTokenId, loanId), await nftSide('borrower', l.borrowerTokenId, loanId), {
    lienUser: lower(lien.user), lienAsset: lower(lien.asset), lienTokenId: lien.tokenId,
    lienAmount: lien.amount, lienAssetType: Number(lien.assetType), lienReleased: lien.released,
  });
  return out;
}

/**
 * The terms a position created from `offer` must carry, read off the stored
 * offer — so a created position is compared against what was actually
 * offered, not against a transcription of it.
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
 * The per-loan stamps a position created NOW must carry: the live governance
 * configuration, read from its getters, plus the asset-derived risk stamps as
 * the chain reports them for the collateral.
 */
export async function liveStamps(termDays) {
  const fees = await liveFees();
  const [lenderBonusBps, treasuryBps] = await read(ABIS.config, 'getFallbackSplit');
  return {
    treasuryFeeBpsAtInit: fees.treasuryFeeBps, loanInitiationFeeBpsAtInit: lifStampBps(termDays, fees),
    minHealthFactorAtInit: await read(ABIS.risk, 'getMinHealthFactor'),
    fallbackLenderBonusBpsAtInit: lenderBonusBps, fallbackTreasuryBpsAtInit: treasuryBps,
  };
}

/**
 * Assert the WHOLE position after a step. `before` is `positionOf()` from
 * before the step and `changes` the fields the step is meant to change; every
 * other tracked field must be exactly as it was. For a position the step
 * CREATES, pass `before = null` and state every field.
 */
export async function expectPosition(id, name, loanId, before, changes) {
  const unknown = Object.keys(changes).filter((k) => !POSITION_FIELDS.includes(k));
  if (unknown.length) throw new TypeError(`expectPosition(${id}): unknown field(s) ${unknown.join(', ')}`);
  if (before === null) {
    const missing = POSITION_FIELDS.filter((k) => !(k in changes) && !CHAIN_ASSIGNED_AT_CREATION.includes(k));
    if (missing.length) throw new TypeError(`expectPosition(${id}): a new position must state every non-chain-assigned field; missing ${missing.join(', ')}`);
  }
  const want = before ? { ...before } : Object.fromEntries(CHAIN_ASSIGNED_AT_CREATION.map((k) => [k, ANY]));
  for (const [k, v] of Object.entries(changes)) want[k] = lower(v);
  // A burned token carries no status, lock or binding: stating its holder as
  // `null` states the rest, unless the step names them itself.
  for (const side of ['lender', 'borrower']) {
    if (changes[`${side}NftOwner`] !== null) continue;
    for (const k of NFT_SIDE_FIELDS(side).slice(1)) if (!(k in changes)) want[k] = null;
  }
  const after = await positionOf(loanId);
  const wrong = POSITION_FIELDS.filter((k) => want[k] !== ANY && String(after[k]) !== String(want[k]))
    .map((k) => `${k}: got ${after[k]} want ${want[k]}`);
  const stated = Object.entries(changes).map(([k, v]) => `${k}=${v === ANY ? '*' : v}`).join(' ');
  return check(id, name, wrong.length === 0,
    wrong.length ? `MISMATCH ${wrong.join('; ')}` : `loanId=${loanId} ${before === null ? 'new position:' : 'changed:'} ${stated || '(nothing)'}; every other field unchanged`);
}

/**
 * One claim, asserted the one way every claim must be: an exact ledger (the
 * claimant's credited share leaves their vault for their wallet, nothing
 * else moves) AND the whole position afterwards (their NFT burned, plus
 * whatever the claim is meant to change — the lien released, the loan
 * settled). Returns the position after, for the next claim to compare to.
 */
export async function claimAndExpect({ id, who, account, fn, loanId, tokens, holders, moves, before, changes }) {
  const { tx } = await import('./chain.mjs');
  const pre = await snapshot(tokens, holders);
  const receipt = await tx(account, { address: DIAMOND, abi: ABIS.claim, functionName: fn, args: [loanId] }, fn);
  const post = await snapshot(tokens, holders);
  expectLedger(id, `the ${who}'s claim moves exactly their credited share, vault → wallet, and nothing else`, pre, post, moves, `gas=${receipt.gasUsed}`);
  await expectPosition(`${id}.pos`, `after the ${who}'s claim the position changes exactly as stated`, loanId, before, changes);
  return positionOf(loanId);
}
