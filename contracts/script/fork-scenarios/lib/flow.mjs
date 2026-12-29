/**
 * Offer / accept / accounting helpers shared by every scenario.
 *
 * Two things here are load-bearing and easy to get wrong by hand:
 *
 *  - The ACCEPTOR signs every field of the EIP-712 `AcceptTerms` struct.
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
import { decodeFunctionResult, encodeFunctionData, keccak256, encodeAbiParameters, getContractAddress, maxUint256, pad, toFunctionSelector } from 'viem';
import {
  DIAMOND,
  ERC20,
  MOCKS,
  POSITION_NFT,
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
import {
  CHAIN_ASSIGNED_AT_CREATION, acceptFields, acceptValues, creationClock, loanFields, namedStep, offerFields, offerValues, openingStamps,
  requireEveryField, stakeOf, termsFromOffer,
} from './terms.mjs';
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
  loanClock: abi('LoanClockFacet'),
  metrics: abi('MetricsFacet'),
  positionWorth: abi('PositionWorthFacet'),
  risk: abi('RiskFacet'),
  repay: abi('RepayFacet'),
  vaultFactory: abi('VaultFactoryFacet'),
  multicall: abi('MulticallFacet'),
  concentration: abi('CollateralConcentrationFacet'),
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
  // #3902 — the listed sale's settlement, reached only from the accept.
  earlyWithdrawalSettle: abi('EarlyWithdrawalSettleFacet'),
  sellerClaim: abi('SellerClaimFacet'),
  earlyWithdrawalDirect: abi('EarlyWithdrawalDirectFacet'),
  profile: abi('ProfileFacet'),
  admin: abi('AdminFacet'),
  oracle: abi('OracleFacet'),
  // The Diamond's half of a position token: its status and route. Who holds
  // it, its transfer and its enumeration are `positionNft`'s, read at
  // `POSITION_NFT` ({readPositionNft}).
  nft: abi('VaipakamNFTFacet'),
  positionNft: abi('PositionNFT'),
  loupe: abi('DiamondLoupeFacet'),
  forcedSale: abi('ForcedSalePreviewFacet'),
  // The one rule for when a borrower side may act on its loan (`holderStepBlocker`).
  vaultOutflow: abi('VaultOutflowFacet'),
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

/** A read of the position token's own contract (#3205). */
export const readPositionNft = (functionName, args = []) =>
  pub.readContract({ address: POSITION_NFT, abi: ABIS.positionNft, functionName, args });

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

/** The offer a scenario posts (`lib/terms.mjs` states the values), every field of the ABI's tuple stated. */
export async function offerParams(overrides = {}) {
  return requireEveryField('offer', OFFER_FIELDS, offerValues({ now: await chainNow(), mocks: MOCKS }, overrides));
}

/**
 * The protocol's own ADMISSION-LIMIT refusals — governance-set bounds on
 * what a new loan may look like (risk limits, the term cap, an asset's
 * exposure limit). Every loan a
 * scenario creates has a fixed shape, and a valid governance setting can make
 * the deployment refuse it on one of these limits. That is the scenario's
 * ENVELOPE, not a broken flow, so it is reported as DID NOT RUN naming the
 * refusal — enforced in the shared `createOffer` / `acceptOffer`, so no loan a
 * scenario creates can be outside it silently. Any OTHER refusal still
 * aborts (createOffer) or comes back as a refusal the scenario asserts on.
 */
const ADMISSION_LIMITS = new Set(['HealthFactorTooLow', 'LTVExceeded', 'InitLtvAboveTier', 'CollateralBelowRequired', 'MinCollateralBelowFloor', 'OfferDurationExceedsCap', 'ExposureLimitReached']);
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

const OFFER_FIELDS = offerFields(ABIS.offerCreate);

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

/** What posting `p` sets aside, with the two facts that need the chain read here. */
async function offerStake(creator, p) {
  return stakeOf(p, { carryOver: await isCarryOver(creator, p), rentalBufferBps: await rentalBufferBps() });
}

/**
 * The full `createOffer` argument list for `creator` posting `p`: the offer,
 * its `validUntil`, and the creator's signed `OfferPost` commitment in its
 * vault's EIP-712 domain. Send or simulate it through `sendOwnStep` /
 * `simulateOwnStep`, which name the creator's settings.
 *
 * `takeoverLoanId` names the loan a takeover offer agrees to take over
 * (`createTakeoverOffer`): the commitment is then a `TakeoverPost`, which
 * carries that id after its header, and the id leads the argument list.
 */
export async function createOfferArgs(creator, p, takeoverLoanId) {
  const takeover = takeoverLoanId !== undefined;
  const vault = await predictedVaultAddress(creator);
  const [setAsideAsset, setAsideTokenId, setAsideAmount] = await offerStake(creator, p);
  const nonce = BigInt(`0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}`);
  const deadline = BigInt(await chainNow()) + BigInt(COMMITMENT_DEADLINE_SECONDS);
  const sig = await walletFor(creator).signTypedData({
    domain: { name: 'Vaipakam Vault', version: '1', chainId: forkChain.id, verifyingContract: vault },
    types: takeover
      ? { TakeoverPost: [...OFFER_POST_HEADER, { name: 'loanId', type: 'uint256' }, ...OFFER_FIELDS] }
      : { OfferPost: [...OFFER_POST_HEADER, ...OFFER_FIELDS] },
    primaryType: takeover ? 'TakeoverPost' : 'OfferPost',
    message: { nonce, deadline, setAsideAsset, setAsideTokenId, setAsideAmount, ...(takeover ? { loanId: takeoverLoanId } : {}), ...p },
  });
  const args = [p, await txValidUntil(), { proof: PROOF_SIG, nonce, deadline, sig }];
  return takeover ? [takeoverLoanId, ...args] : args;
}

/**
 * VLT-752: a step that puts more of `owner`'s money to work names the present
 * version of the owner's vault settings in the same transaction, once there is
 * one (`script/lib/NamedSettings.sol` states the same rule). Below version 1
 * the step goes direct; after that it is the second call of a `multicall`
 * whose first is `nameSettingsVersion`. A refusal comes back as the step's
 * own: the multicall re-raises it unchanged.
 */
async function ownStep(owner, facetAbi, functionName, args) {
  const version = await read(ABIS.vaultFactory, 'settingsVersion', [owner.address]);
  return namedStep({ codec: { decodeFunctionResult, encodeFunctionData }, version, owner: owner.address, vaultFactoryAbi: ABIS.vaultFactory, multicallAbi: ABIS.multicall, facetAbi, functionName, args });
}

/** Dry-run such a step as `owner` sends it; `result` is the step's own return data. */
export async function simulateOwnStep(owner, facetAbi, functionName, args) {
  const step = await ownStep(owner, facetAbi, functionName, args);
  const sim = await simulate(DIAMOND, step.abi, step.functionName, step.args, owner.address);
  return sim.ok ? { ...sim, result: step.result(sim.result) } : sim;
}

/** Send such a step from `owner`. */
export async function sendOwnStep(owner, facetAbi, functionName, args) {
  const { abi: stepAbi, functionName: entry, args: stepArgs } = await ownStep(owner, facetAbi, functionName, args);
  return tx(owner, { address: DIAMOND, abi: stepAbi, functionName: entry, args: stepArgs }, functionName);
}

/** Dry-run `creator` posting `p`, exactly as `createOffer` would send it. */
export async function simulateCreateOffer(creator, p) {
  return simulateOwnStep(creator, ABIS.offerCreate, 'createOffer', await createOfferArgs(creator, p));
}

/** Post an offer; with `takeoverLoanId`, a borrower's offer to take over that loan. */
export async function createOffer(creator, overrides = {}, takeoverLoanId) {
  const functionName = takeoverLoanId === undefined ? 'createOffer' : 'createTakeoverOffer';
  const offer = await offerParams(overrides);
  const args = await createOfferArgs(creator, offer, takeoverLoanId);
  const sim = await simulateOwnStep(creator, ABIS.offerCreate, functionName, args);
  if (!sim.ok) { requireAdmissible('offer', sim.name); throw new Error(`${functionName} would revert: ${sim.name}`); }
  const receipt = await sendOwnStep(creator, ABIS.offerCreate, functionName, args);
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
const ACCEPT_TERMS_FIELDS = acceptFields(ABIS.offerAccept);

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
  const terms = acceptValues({
    now: await chainNow(),
    // The nonce is a per-acceptor one-shot ledger (`AcceptNonceUsed`), not a
    // counter — any never-before-used value is valid.
    nonce: BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000)),
    offerKey: keccak256(encodeAbiParameters([{ type: 'uint256' }], [offerId])),
    acceptor: acceptor.address,
    creator: creator.address,
    settingsVersion: await read(ABIS.vaultFactory, 'settingsVersion', [acceptor.address]),
  }, offer, overrides);
  return requireEveryField('acceptance', ACCEPT_TERMS_FIELDS, terms);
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
  // The buyer of a listed loan signs the loan's own due date. A sale vehicle
  // is a borrower offer; the other linked vehicle, an offset, is a lender's.
  const dueBy = linkedLoanId !== 0n && Number(stored.offerType) !== LENDER
    ? (await read(ABIS.loanClock, 'getLoanDeadlines', [linkedLoanId]))[2]
    : stored.dueBy;
  return acceptOffer(offerId, stored, acceptor, { address: stored.creator }, { linkedLoanId, dueBy, ...overrides });
}

/**
 * Move the fork to `at`, if it is not there yet. The latest BLOCK must have
 * reached it, not the next one: a dry run reads the latest block's time, so a
 * second short is a refusal.
 */
async function advanceTo(at) {
  const now = BigInt(await chainNow());
  if (at <= now) return;
  await rpc('evm_increaseTime', [Number(at - now)]);
  await rpc('evm_mine');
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
  await advanceTo(BigInt(termsSetAt) + BigInt(minAge));
}

/**
 * A borrower side that is new to its holder cannot start a holder's step (a
 * sale of its collateral, a repayment from its vault) until the holder's
 * wait has passed (`BorrowerSideNewlyHeld`). A live borrower simply comes
 * back later; a scenario that opens a loan and sells at once advances the
 * fork to the moment the chain itself names, never otherwise.
 */
export async function waitOutHolderStep(loanId, borrower) {
  const [, opensAt] = await read(ABIS.vaultOutflow, 'holderStepBlocker', [loanId, borrower.address]);
  await advanceTo(opensAt);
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
const NFT_SEND = [{ type: 'function', name: 'safeTransferFrom', inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'bytes' }], outputs: [], stateMutability: 'nonpayable' }];

/**
 * `owner` sends ERC-721 `tokenId` to its own vault, which is the only way an
 * NFT gets there (VLT-081): no step of the platform takes one from a wallet.
 * The send states the version of the owner's vault settings (VLT-752) and
 * names no commitment.
 */
export async function sendNftToVault(owner, nft, tokenId) {
  const vault = await vaultAddressFor(owner);
  const version = await read(ABIS.vaultFactory, 'settingsVersion', [owner.address]);
  const shown = encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [pad('0x'), version]);
  return tx(owner, { address: nft, abi: NFT_SEND, functionName: 'safeTransferFrom', args: [owner.address, vault, tokenId, shown] }, 'send nft to vault');
}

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
 * The reward the caller of a collateral sale earns, in bps of the proceeds:
 * the loan's own base less the slippage realized against the oracle value of
 * what was sold, at most the loan's own most and, where the loan recorded one,
 * its collateral's own limit (0 = none). All three are the figures the loan
 * recorded when it opened (`LibLoanFees.rewardBps`).
 */
export async function dynamicIncentiveBps(loan, collateralAsset, principalAsset, soldCollateral, proceeds) {
  const [colPrice, colDec] = await read(ABIS.oracle, 'getAssetPrice', [collateralAsset]);
  const [prinPrice, prinDec] = await read(ABIS.oracle, 'getAssetPrice', [principalAsset]);
  // Both faucet tokens carry 18 decimals; the feeds carry their own.
  const expected = (soldCollateral * colPrice * 10n ** BigInt(prinDec)) / (prinPrice * 10n ** BigInt(colDec));
  let bps = BigInt(loan.rewardBaseBps);
  if (proceeds < expected) {
    const realized = ((expected - proceeds) * 10_000n) / expected;
    bps = realized >= bps ? 0n : bps - realized;
  }
  const most = BigInt(loan.rewardMostBps);
  if (bps > most) bps = most;
  const assetCap = BigInt(loan.rewardAssetCapBps);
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
  const [firstPeriodBps, firstPeriodDays, yearlyBps, yearlyLimitBps] = await read(ABIS.feeLevels, 'getLoanInitiationFee');
  const matcherBps = await read(ABIS.config, 'getLifMatcherFeeBps');
  return {
    treasuryFeeBps,
    firstPeriodBps: BigInt(firstPeriodBps),
    firstPeriodDays: BigInt(firstPeriodDays),
    yearlyBps: BigInt(yearlyBps),
    yearlyLimitBps: BigInt(yearlyLimitBps),
    matcherBps: BigInt(matcherBps),
  };
}

const LIF_YEAR_DAYS = 365n;

/** #4226 / #4536 — the opening fee's rate for `termDays` as `num / den` bps
 *  (LibInitiationFee.rateFraction): the first-period rate by the day up to
 *  the first period, then plus the yearly rate by the day past it, and never
 *  more than the yearly limit by the day. */
function lifRateFraction(termDays, fees) {
  const t = BigInt(termDays);
  const [num, den] = t <= fees.firstPeriodDays
    ? [fees.firstPeriodBps * t, fees.firstPeriodDays]
    : [fees.firstPeriodBps * LIF_YEAR_DAYS + fees.yearlyBps * (t - fees.firstPeriodDays), LIF_YEAR_DAYS];
  const limitNum = fees.yearlyLimitBps * t;
  return num * LIF_YEAR_DAYS > limitNum * den ? [limitNum, LIF_YEAR_DAYS] : [num, den];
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
const LOAN_FIELDS = loanFields(ABIS.loan);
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
 * - `…NftRetired`: whether the token is a finished receipt: its side has
 *   claimed, or a sale or handover replaced it.
 *
 * A token that does not exist (never minted) carries none of them, so
 * all of them read `null` with its holder.
 */
const NFT_SIDE_FIELDS = (side) => [`${side}NftOwner`, `${side}NftStatus`, `${side}NftLock`, `${side}NftRetired`, `${side}NftBinding`];
export const POSITION_FIELDS = [...LOAN_FIELDS, ...NFT_SIDE_FIELDS('lender'), ...NFT_SIDE_FIELDS('borrower'), ...LIEN_FIELDS];

/**
 * The position statuses a position NFT records, by the specification's names:
 * a loan's NFTs read "Loan Initiated" from the fill, "Loan Defaulted" or
 * "Loan Liquidated" after a forced close, and "Loan Closed" once their side is
 * claimed, or once a sale or a handover replaced it. Either way the token
 * stays with its holder. Indices are the `LoanPositionStatus` enum's.
 */
export const NFT_STATUS = {
  None: 0, OfferCreated: 1, LoanInitiated: 2, LoanRepaid: 3, LoanDefaulted: 4,
  LoanLiquidated: 5, LoanClosed: 6, LoanFallbackPending: 7,
};

/**
 * One side after its claim: its NFT is KEPT, with its holder, and reads
 * "Loan Closed" and retired — a finished position is marked, never burned.
 */
export const claimedNft = (side) => ({ [`${side}NftStatus`]: NFT_STATUS.LoanClosed, [`${side}NftRetired`]: true });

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
 * The creation-time fields of a loan opened by accepting `offerId` in the
 * transaction `receipt`, called by `acceptor`: the clock starts at the fill
 * block (`creationClock`), the accept's caller is the matcher, and both
 * position NFTs read "Loan Initiated", unlocked, each naming this loan and its
 * own side.
 */
export async function creationFields(receipt, offerId, durationDays, acceptor, { rental = false } = {}) {
  const at = BigInt((await pub.getBlock({ blockNumber: receipt.blockNumber })).timestamp);
  return {
    ...creationClock({ at, offerId, durationDays, acceptor, rental }),
    lenderNftStatus: NFT_STATUS.LoanInitiated, borrowerNftStatus: NFT_STATUS.LoanInitiated,
    lenderNftLock: NFT_LOCK.None, borrowerNftLock: NFT_LOCK.None,
    lenderNftRetired: false, borrowerNftRetired: false,
    lenderNftBinding: 'ok', borrowerNftBinding: 'ok',
  };
}

/** A value that matches anything — only for ids a step mints fresh. */
export const ANY = Symbol('any');

const lower = (v) => (typeof v === 'string' ? v.toLowerCase() : v);

/**
 * The holder of a position NFT, or `null` when the token does not exist
 * (never minted) or its position is closed. ONLY those two reverts —
 * `ERC721NonexistentToken` and `PositionClosed` — read as `null`; a transport
 * error or any other failure is rethrown, so a flaky read can never be
 * reported as a missing receipt.
 */
async function nftOwner(tokenId) {
  try { return lower(await readPositionNft('ownerOf', [tokenId])); }
  catch (e) {
    if (/^(ERC721NonexistentToken|PositionClosed)\(/.test(String(nameRevert(e) ?? ''))) return null;
    throw e;
  }
}
export const positionNftOwner = nftOwner;

/**
 * One side's position NFT as the chain records it: its holder, status, lock
 * and binding (see `NFT_SIDE_FIELDS`), or all of them `null` when the token
 * does not exist. The binding reads the token's own record (`getNFTPositionSummary`,
 * the same one `tokenURI` renders) and walks the holder's enumerated tokens, so
 * both directions of the token↔position link are checked.
 */
async function nftSide(side, tokenId, loanId) {
  const owner = await nftOwner(tokenId);
  const out = { [`${side}NftOwner`]: owner };
  if (owner === null) {
    return { ...out, [`${side}NftStatus`]: null, [`${side}NftLock`]: null, [`${side}NftRetired`]: null, [`${side}NftBinding`]: null };
  }
  const summary = await read(ABIS.positionWorth, 'getNFTPositionSummary', [tokenId]);
  const held = await readPositionNft('balanceOf', [owner]);
  let indexed = false;
  for (let i = 0n; i < held && !indexed; i++) {
    indexed = (await readPositionNft('tokenOfOwnerByIndex', [owner, i])) === tokenId;
  }
  const binding = String(summary.loanId) !== String(loanId) ? `names loan ${summary.loanId}`
    : summary.isLender !== (side === 'lender') ? `carries the ${summary.isLender ? 'lender' : 'borrower'} role`
      : !indexed ? `missing from its holder's ${held} enumerated tokens`
        : 'ok';
  return {
    ...out,
    [`${side}NftStatus`]: Number(await read(ABIS.nft, 'nftStatusOf', [tokenId])),
    [`${side}NftLock`]: Number(await read(ABIS.nft, 'positionRoute', [tokenId])),
    [`${side}NftRetired`]: await read(ABIS.nft, 'isPositionRetired', [tokenId]),
    [`${side}NftBinding`]: binding,
  };
}

/**
 * A sale or handover mints the incoming side a NEW token. The one it replaces
 * is not burned: it stays with its former holder as a retired receipt that
 * reads "Loan Closed", is on no route and is no side of the loan any more.
 */
export async function expectReplacedToken(id, name, oldTokenId, newTokenId, formerHolder) {
  const owner = await nftOwner(oldTokenId);
  const status = owner === null ? null : Number(await read(ABIS.nft, 'nftStatusOf', [oldTokenId]));
  const route = owner === null ? null : Number(await read(ABIS.nft, 'positionRoute', [oldTokenId]));
  const retired = owner === null ? null : await read(ABIS.nft, 'isPositionRetired', [oldTokenId]);
  return check(id, name,
    newTokenId !== oldTokenId && owner === lower(formerHolder.address) && retired === true
      && status === NFT_STATUS.LoanClosed && route === NFT_LOCK.None,
    `token ${oldTokenId} -> ${newTokenId}; old: owner=${owner} retired=${retired} status=${status} route=${route}`);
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

export { termsFromOffer };

/** Open loan `loanId`'s own grace in seconds, from its recorded dates: the
 *  schedule of today answers for loans opened now, not for this one. */
export async function loanGraceSeconds(loanId) {
  const [, , maturity, graceEnd] = await read(ABIS.loanClock, 'getLoanDeadlines', [loanId]);
  return Number(graceEnd - maturity);
}

/** `LibFeeLevels.Fee` members, as `getFeeLevels` orders them. */
const FEE = { CallerReward: 3, MatchFee: 5 };

/**
 * The per-loan stamps a loan opened NOW from `offer` must carry: the live
 * governance configuration and the pair's tier figures, each read from its own
 * getter (`openingStamps` states what a loan records of them).
 */
export async function liveStamps(offer) {
  const { durationDays, collateralAsset, lendingAsset } = offer;
  const fees = await liveFees();
  const levels = await read(ABIS.feeLevels, 'getFeeLevels');
  const [fallbackLenderBonusBps, fallbackTreasuryBps] = await read(ABIS.config, 'getFallbackSplit');
  const [handlingFeeBps] = await read(ABIS.config, 'getLiquidationConfig');
  const [graceSchedule] = await read(ABIS.config, 'getOpeningGrace', [durationDays]);
  const figures = await read(ABIS.concentration, 'newLoanFigures', [collateralAsset, lendingAsset]);
  const [rewardBaseBps, rewardMostBps] = levels[FEE.CallerReward].inForce;
  return openingStamps({
    treasuryFeeBps: fees.treasuryFeeBps, openingFeeBps: lifStampBps(durationDays, fees),
    fallbackLenderBonusBps, fallbackTreasuryBps, handlingFeeBps, rewardBaseBps, rewardMostBps,
    rewardAssetCapBps: (await read(ABIS.feeLevels, 'getAssetRewardCap', [collateralAsset])).inForce[0],
    matchFeeBps: levels[FEE.MatchFee].inForce[0], graceSchedule,
    healthFloor: figures.healthFloor, tier: figures.tier, lendingTier: figures.lendingTier,
    collateralCloseOutTier: Number(await read(ABIS.oracle, 'getEffectiveCloseOutLiquidityTier', [collateralAsset])),
    tierDiscountsBps: await read(ABIS.config, 'getTierLiqDiscountBps'),
  });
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
  const after = await positionOf(loanId);
  const wrong = POSITION_FIELDS.filter((k) => want[k] !== ANY && String(after[k]) !== String(want[k]))
    .map((k) => `${k}: got ${after[k]} want ${want[k]}`);
  const stated = Object.entries(changes).map(([k, v]) => `${k}=${v === ANY ? '*' : v}`).join(' ');
  return check(id, name, wrong.length === 0,
    wrong.length ? `MISMATCH ${wrong.join('; ')}` : `loanId=${loanId} ${before === null ? 'new position:' : 'changed:'} ${stated || '(nothing)'}; every other field unchanged`);
}

/**
 * One claim, asserted the one way every claim must be. What a loan owes a
 * side is already in that side's own VAULT when it claims, and only the
 * owner's own withdrawal ever pays a wallet, so the claim itself moves NO
 * token: the ledger is exactly empty. What it does is free the money: `owed`
 * maps each token to the claimant's share, and the vault's free (unreserved)
 * balance must rise by exactly that, and by nothing for any other token.
 *
 * The whole position is asserted too: the claimed side's NFT kept and marked
 * "Loan Closed", plus what `changes` states — the lien released, the loan
 * settled. Returns the position after, for the next claim to compare to.
 */
export async function claimAndExpect({ id, who, account, fn, loanId, tokens, holders, owed, before, changes = {} }) {
  const side = { claimAsLender: 'lender', claimAsBorrower: 'borrower' }[fn];
  const { tx } = await import('./chain.mjs');
  const pre = await snapshot(tokens, holders);
  const vault = await vaultAddressFor(account);
  const free = async () => Object.fromEntries(await Promise.all(Object.entries(tokens)
    .map(async ([name, token]) => [name, await read(ABIS.metrics, 'getFreeBalance', [account.address, token, 0n, await balanceOf(token, vault)])])));
  const freeBefore = await free();
  const receipt = await tx(account, { address: DIAMOND, abi: ABIS.claim, functionName: fn, args: [loanId] }, fn);
  const post = await snapshot(tokens, holders);
  expectLedger(id, `the ${who}'s claim moves no token: their share is already in their own vault`, pre, post, {}, `gas=${receipt.gasUsed}`);
  const freeAfter = await free();
  const strange = Object.keys(owed).filter((k) => !(k in tokens));
  if (strange.length) throw new TypeError(`claimAndExpect(${id}): unwatched token(s) ${strange.join(', ')}`);
  const freed = Object.keys(tokens).map((k) => [k, freeAfter[k] - freeBefore[k], owed[k] ?? 0n]);
  check(`${id}.free`, `the ${who}'s claim frees exactly their share: that much of their vault, and no more, stops being reserved`,
    freed.every(([, got, want]) => got === want), freed.map(([k, got, want]) => `${k}: freed ${got} want ${want}`).join('; '));
  await expectPosition(`${id}.pos`, `after the ${who}'s claim the position changes exactly as stated`, loanId, before, { ...claimedNft(side), ...changes });
  return positionOf(loanId);
}
