/**
 * Rate Desk spec helpers — shared by 17-rate-desk (book / ticket /
 * amend / cancel, #1129) and 18-rate-desk-chart (chart + History,
 * #1130). Extracted verbatim from spec 17 when spec 18 landed so the
 * two specs can never drift on the market/seeding conventions.
 *
 * Market convention (see spec 17's header note): every desk test
 * trades WETH (lending) against a faucet collateral mock, at a TENOR
 * bucket verified empty on the chain first. The on-chain matcher
 * requires exact durationDays equality, so a fresh tenor IS a fresh
 * market: offers earlier specs left can never leak rows into
 * the ladder under test. Each spec FILE that rests GTC offers owns
 * its own collateral pair — WETH/tLIQ for 17/18, WETH/mUSDC for 19 —
 * see the bucket-budget note at {@link freshTenor}.
 */
import { expect } from '@playwright/test';
import {
  encodeAbiParameters,
  keccak256,
  parseEther,
  parseUnits,
  type Account,
  type Address,
  type Hex,
} from 'viem';
import type { Page } from '@playwright/test';
import { txValidUntil } from '@vaipakam/lib/txDeadline';
import {
  PROOF_SIG,
  offerPostCommitment,
  offerStake,
  predictVaultAddress,
  randomCommitmentNonce,
  signatureProofTypedData,
  vaultProof,
  type CreateOfferParamsLike,
  type VaultProof,
} from '@vaipakam/lib/offerPostCommitment';
import { gasLimitFromEstimate } from '@vaipakam/lib/gasLimit';
import { loadContractAbi } from './artifacts';
import { chooseMenuValue, newestOfferIdFor, newestLoanIdFor } from './flows';
import {
  CHAIN_ID,
  DIAMOND,
  DIAMOND_ABI_VIEM,
  ERC20_MIN_ABI,
  MOCKS,
  WETH,
  forkChain,
  pub,
  walletFor,
  confirm,
} from './chain';
import { accountFor, type Role } from './wallets';
import { increaseTime } from './anvil';
import { waitOutTermsAge } from './termsAge';
import { fetchSignedBook } from './signed';
import { ensureWeth } from './seed';

export const TLIQ = MOCKS!.liquidToken as `0x${string}`;
/** Second liquid faucet mock (deployments key `liquidToken2`): mUSDC —
 *  18 decimals, $1 USD feed, WETH pool ⇒ classifies Liquid like tLIQ.
 *  Spec 19's collateral leg (see the bucket-budget note at
 *  {@link freshTenor}); read decimals/symbol live in the spec, never
 *  assume. */
export const MUSDC = MOCKS!.liquidToken2 as `0x${string}`;
export const ZERO = '0x0000000000000000000000000000000000000000';

/** Bucket preference for the fresh-tenor pick. 365 is left out to stay
 *  clear of the protocol's offer-duration cap whatever its live value;
 *  30 goes last because it's the app-wide default every other spec
 *  posts into. */
export const BUCKET_PREFERENCE = [60, 90, 14, 180, 7, 30] as const;

/** #2751 — `getActiveOffersByAssetPairRanked` is paged; this `limit` asks
 *  for the rest of the bucket in one page (the view compares before it
 *  adds, so it does not overflow). Test buckets are a handful of rows. */
const RANKED_PAGE_ALL = 2n ** 256n - 1n;

/** Tenor buckets with live offers for the pair on the fork right now
 *  (default WETH/tLIQ). The ranked view is active-only; treating its
 *  lazily-expired GTT rows as live is a safe over-approximation — it
 *  can only skip a bucket, never return a false-empty one. */
export async function liveOfferTenors(
  lend: `0x${string}` = WETH,
  coll: `0x${string}` = TLIQ,
): Promise<Set<number>> {
  const [rankings] = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getActiveOffersByAssetPairRanked',
    // #2751 — paged; a fork pair bucket is small, so one page holds it.
    args: [lend, coll, 0n, RANKED_PAGE_ALL],
  })) as readonly [readonly { durationDays: bigint }[], bigint];
  return new Set(rankings.map((r) => Number(r.durationDays)));
}

/** A tenor bucket for the pair with NO resting offers right now (default
 *  WETH/tLIQ): none live on the fork AND none in the stub's signed book.
 *  A signed order never touches the chain, so a bucket that holds only a
 *  resting signed order (spec 37 leaves them) reads empty on-chain while
 *  its ladder is not; both books count (#2934). Each test recomputes, so a
 *  previous test's (or retry's) seeds exclude their bucket automatically.
 *
 *  CROSS-SPEC BUCKET BUDGET: a pair has only the six
 *  {@link BUCKET_PREFERENCE} buckets, shared by EVERY spec that seeds
 *  resting GTC offers into it — plus every retry burns another bucket.
 *  A spec file that rests GTC offers must therefore own its OWN pair:
 *  WETH/tLIQ belongs to specs 17/18; spec 19 trades WETH/mUSDC
 *  ({@link MUSDC}, deployments `liquidToken2`), which specs 37 and 46
 *  share for one signed order per test. When a new spec needs
 *  resting desk offers, give it the next untouched pair instead of
 *  squeezing into an owned one — exhaustion throws here, but only at
 *  runtime, in whichever spec runs last. */
export async function freshTenor(
  lend: `0x${string}` = WETH,
  coll: `0x${string}` = TLIQ,
): Promise<number> {
  const live = await liveOfferTenors(lend, coll);
  for (const d of BUCKET_PREFERENCE) {
    if (live.has(d)) continue;
    if ((await fetchSignedBook(lend, coll, d)).length > 0) continue;
    return d;
  }
  throw new Error(
    `every duration bucket for pair ${lend}/${coll} already has resting offers (on the fork or in the signed book) — no fresh market to test in (see freshTenor's bucket-budget note: one pair per resting-GTC spec file)`,
  );
}

/** Behavioural terms a seeded offer may carry instead of the desk
 *  defaults (partial repay on; prepay listing, full-term interest and a
 *  periodic cadence off). A term left out keeps its default. A cadence is
 *  the `PeriodicInterestCadence` index (0 None, 1 Monthly, …), and the
 *  chain admits a non-None one only while periodic interest is enabled
 *  and the principal clears the finer-cadence threshold. */
export interface DeskOfferTerms {
  allowsPartialRepay?: boolean;
  allowsPrepayListing?: boolean;
  periodicInterestCadence?: number;
  useFullTermInterest?: boolean;
}

/**
 * The vault proof a direct-write seed posts with (#3379 B3 part 2c): the
 * creator's vault (created first when it has none, as the app does), then
 * the OfferPost / TakeoverPost commitment over exactly `params` and what it
 * sets aside, signed with the role's key in that vault's domain. Built by
 * the app's own `@vaipakam/lib/offerPostCommitment`, so a seed cannot post
 * an offer the app would sign differently.
 */
export async function signSeedOfferProof(
  account: Account,
  params: CreateOfferParamsLike,
  validUntil: bigint,
  takeoverLoanId?: bigint,
): Promise<VaultProof> {
  const wallet = walletFor(account);
  const read = () =>
    pub.readContract({
      address: DIAMOND,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getUserVaultAddress',
      args: [account.address],
    }) as Promise<Address>;
  // A wallet without a vault signs against the address the post creates it
  // at (CREATE2 by the Diamond, salted by the owner), as the app does: no
  // separate vault-creation transaction.
  let vault = await read();
  if (/^0x0{40}$/i.test(vault)) {
    const beacon = (await pub.readContract({
      address: DIAMOND,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getVaultBeacon',
    })) as Address;
    const initCodeHash = (await pub.readContract({
      address: beacon,
      abi: loadContractAbi('VaultBeacon'),
      functionName: 'PROXY_INIT_CODE_HASH',
    })) as Hex;
    vault = predictVaultAddress(DIAMOND, account.address, initCodeHash);
  }
  const commitment = offerPostCommitment(
    params,
    offerStake(params),
    { nonce: randomCommitmentNonce(), deadline: validUntil },
    takeoverLoanId,
  );
  const sig = await wallet.signTypedData({
    ...signatureProofTypedData(commitment, forkChain.id, vault),
    account,
  } as Parameters<typeof wallet.signTypedData>[0]);
  return vaultProof(commitment, PROOF_SIG, sig);
}

/** Direct-write seeding (the lib/seed.ts pattern): approve + createOffer
 *  from the role wallet, mirroring offerSchema's canonical
 *  role-asymmetric payload mapping — lender ships floor rate + open
 *  ceiling with amount = the 10% min-partial default; borrower ships a
 *  rate ceiling + zero floor, single-value amount. GTC + Partial, like
 *  the guided flows. */
export async function seedDeskOffer(opts: {
  role: Role;
  side: 'lend' | 'borrow';
  rateBps: number;
  amountWeth: string;
  /** Collateral amount in WHOLE units of the collateral token (name is
   *  historical — parsed with `collateralDecimals`, tLIQ by default). */
  collateralTliq: string;
  days: number;
  /** Collateral token override (default tLIQ). Pair it with the token's
   *  REAL `collateralDecimals` — read live via `decimals()`, never
   *  assumed — so `collateralTliq` parses to the right base units. */
  collateralAsset?: `0x${string}`;
  collateralDecimals?: number;
  /** Lender side only: the offer's lower bound, which is what an accept
   *  binds as the principal. Default: 10% of `amountWeth`. */
  minAmountWeth?: string;
  /** Borrow side only: the request's upper bound, making it a RANGE
   *  `[amountWeth, amountMaxWeth]` that matches can fill in several slices
   *  (each slice is its own loan carrying this offer's id). Default: a
   *  single-value request (`amountMax = amountWeth`). */
  amountMaxWeth?: string;
  /** Borrow side only: the request's collateral CEILING, in the same whole
   *  units as `collateralTliq`, which then becomes the floor. A ranged
   *  collateral leg is what lets several slices each lock their own share
   *  (`LibOfferMatch` clamps each slice up to the floor and caps the sum at
   *  the ceiling). Default: single-value collateral. */
  collateralMaxTliq?: string;
  terms?: DeskOfferTerms;
  /** Borrow side only (#3844): post the request for this ONE Active loan
   *  through `createTakeoverOffer`, the only kind of offer that loan's
   *  obligation handover consumes. */
  takeoverLoanId?: bigint;
}): Promise<bigint> {
  if (opts.takeoverLoanId !== undefined && opts.side !== 'borrow') {
    throw new Error('seedDeskOffer: takeoverLoanId is for a borrow request');
  }
  const account = accountFor(opts.role);
  const wallet = walletFor(account);
  const collateralAsset = opts.collateralAsset ?? TLIQ;
  const amount = parseEther(opts.amountWeth);
  const collateral = parseUnits(opts.collateralTliq, opts.collateralDecimals ?? 18);
  const isLend = opts.side === 'lend';
  const collateralMax =
    !isLend && opts.collateralMaxTliq !== undefined
      ? parseUnits(opts.collateralMaxTliq, opts.collateralDecimals ?? 18)
      : collateral;
  // Escrowed leg per side: lender pre-vaults amountMax of the lending
  // asset; borrower pre-vaults collateralAmountMax of the collateral.
  const [token, locked] = isLend
    ? [WETH, amount]
    : ([collateralAsset, collateralMax] as const);
  // The escrowed leg is pulled from the wallet, which the suite drains
  // (see {@link ensureWeth}); collateral tLIQ is seeded far beyond any spec.
  if (token === WETH) await ensureWeth(opts.role, locked);
  const approveHash = await wallet.writeContract({
    address: token,
    abi: ERC20_MIN_ABI,
    functionName: 'approve',
    args: [DIAMOND, locked],
    account,
    chain: forkChain,
  });
  await confirm(approveHash, 'approve (createOffer allowance)');
  const params = {
    offerType: isLend ? 0 : 1,
    lendingAsset: WETH,
    amount: isLend
      ? opts.minAmountWeth !== undefined
        ? parseEther(opts.minAmountWeth)
        : amount / 10n > 0n
          ? amount / 10n
          : 1n
      : amount,
    interestRateBps: isLend ? BigInt(opts.rateBps) : 0n,
    collateralAsset,
    collateralAmount: collateral,
    durationDays: BigInt(opts.days),
    assetType: 0,
    tokenId: 0n,
    quantity: 1n,
    creatorRiskAndTermsConsent: true,
    prepayAsset: ZERO,
    collateralAssetType: 0,
    collateralTokenId: 0n,
    collateralQuantity: 0n,
    allowsPartialRepay: opts.terms?.allowsPartialRepay ?? true,
    amountMax:
      !isLend && opts.amountMaxWeth !== undefined ? parseEther(opts.amountMaxWeth) : amount,
    interestRateBpsMax: isLend ? 10_000n : BigInt(opts.rateBps),
    collateralAmountMax: collateralMax,
    periodicInterestCadence: opts.terms?.periodicInterestCadence ?? 0,
    expiresAt: 0n, // GTC
    fillMode: 0, // Partial
    allowsPrepayListing: opts.terms?.allowsPrepayListing ?? false,
    allowsParallelSale: false,
    refinanceTargetLoanId: 0n,
    useFullTermInterest: opts.terms?.useFullTermInterest ?? false,
    lifecycleFlex: 0, // #3621
    integrator: ZERO, // #3682 — none named
    linkKind: 0, // #3635 A — no market link
    linkMarginBps: 0,
    rateFarFromAverageAcknowledged: false, // #3713
    minLiquidationLtvBps: 0, // #4475 — no bound on the opening stamp
    maxLiqDiscountBps: 10_000,
  };
  // The transaction deadline (#3412): the chain's latest block time plus
  // the shared window, never the host clock (the e2e chain's clock is warped).
  const { timestamp: chainNow } = await pub.getBlock({ blockTag: 'latest' });
  const validUntil = txValidUntil(chainNow);
  // The creator's commitment to exactly this offer (#3379 B3 part 2c),
  // signed in its own vault's domain, as the app signs it.
  const proof = await signSeedOfferProof(account, params, validUntil, opts.takeoverLoanId);
  const hash =
    opts.takeoverLoanId !== undefined
      ? await wallet.writeContract({
          address: DIAMOND,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'createTakeoverOffer',
          args: [opts.takeoverLoanId, params, validUntil, proof],
          account,
          chain: forkChain,
        })
      : await wallet.writeContract({
          address: DIAMOND,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'createOffer',
          args: [params, validUntil, proof],
          account,
          chain: forkChain,
        });
  await confirm(hash, opts.takeoverLoanId !== undefined ? 'createTakeoverOffer' : 'createOffer');
  return newestOfferIdFor(account.address);
}

/** The protocol's offer-cancel cooldown, in seconds: a partially-fillable
 *  offer nobody has filled cannot be cancelled until this long after it was
 *  created. */
const OFFER_CANCEL_COOLDOWN_S = 300n;

/** Cancel an offer {@link seedDeskOffer} posted, from the same role, and
 *  confirm the effect: a cancelled offer's record is deleted, so its
 *  creator reads as zero.
 *
 *  Callable at any point after seeding. If the chain has not yet passed the
 *  cancel cooldown it advances time by exactly the shortfall — never
 *  otherwise, so a caller that already moved time pays nothing. */
export async function cancelDeskOffer(role: Role, offerId: bigint): Promise<void> {
  const { createdAt } = (await getOffer(offerId)) as { createdAt: bigint | number };
  const { timestamp: now } = await pub.getBlock({ blockTag: 'latest' });
  const legalAt = BigInt(createdAt) + OFFER_CANCEL_COOLDOWN_S;
  // `>=`: the cancel lands in the NEXT block, whose timestamp is at least
  // now + 1, and the protocol refuses only while strictly before legalAt.
  if (legalAt > now + 1n) await increaseTime(Number(legalAt - now));
  const account = accountFor(role);
  const hash = await walletFor(account).writeContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'cancelOffer',
    args: [offerId],
    account,
    chain: forkChain,
  });
  await confirm(hash, `cancelOffer(#${offerId})`);
  const { creator } = (await getOffer(offerId)) as { creator: string };
  if (!/^0x0{40}$/i.test(creator)) {
    throw new Error(`cancelOffer(#${offerId}) succeeded but the offer still has creator ${creator}`);
  }
}

/** Seed a resting desk offer for the duration of `body` ONLY: it is
 *  cancelled when `body` finishes, however it finishes (#2351 r3).
 *
 *  A spec that borrows a desk bucket must hand it back — the pair has six,
 *  and a leaked offer is one fewer for specs 17/18 and their retries (see
 *  {@link freshTenor}'s budget note). Owning the lifetime here, rather than
 *  in a `finally` each spec places by hand, means no step between the seed
 *  and the cleanup can escape it: the protected region starts the moment
 *  the offer exists.
 *
 *  If `body` fails, that failure is what the test reports; a cleanup
 *  failure on top of it is logged rather than allowed to replace it. */
export async function withDeskOffer<T>(
  opts: Parameters<typeof seedDeskOffer>[0],
  body: (offerId: bigint) => Promise<T>,
): Promise<T> {
  const offerId = await seedDeskOffer(opts);
  let bodyFailed = false;
  try {
    return await body(offerId);
  } catch (e) {
    bodyFailed = true;
    throw e;
  } finally {
    try {
      await cancelDeskOffer(opts.role, offerId);
    } catch (cleanupErr) {
      if (!bodyFailed) throw cleanupErr;
      console.error(`[e2e] desk offer #${offerId} could not be cancelled after the test failed:`, cleanupErr);
    }
  }
}

export async function getOffer(offerId: bigint): Promise<Record<string, unknown>> {
  return (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getOffer',
    args: [offerId],
  })) as Record<string, unknown>;
}

/** Load the WETH/`coll` market (default tLIQ) via the header's
 *  CUSTOM-pair branch — deterministic even before anything is seeded
 *  (the markets summary only lists pairs with live offers). The
 *  dropdown selection path is exercised separately by spec 17's
 *  ticket test. `base` targets an alternate dev server (the GoPlus-screened
 *  one in `lib/goplus.ts`); empty means the suite's own. */
export async function openMarketViaCustomPair(
  page: Page,
  days: number,
  coll: `0x${string}` = TLIQ,
  base = '',
): Promise<void> {
  await page.goto(`${base}/desk`, { waitUntil: 'domcontentloaded' });
  await chooseMenuValue(page, 'desk-pair', '__custom__');
  await page.locator('#desk-custom-lend').fill(WETH);
  await page.locator('#desk-custom-coll').fill(coll);
  await page.getByRole('button', { name: 'Load market' }).click();
  await selectTenor(page, days);
}

/** Tenor chips are scoped to the header's "Term" group — the ticket's
 *  expiry chips reuse the '7d' label. */
export async function selectTenor(page: Page, days: number): Promise<void> {
  await page
    .getByRole('group', { name: 'Loan length' })
    .getByRole('button', { name: `${days}d`, exact: true })
    .click();
}

// ---------------------------------------------------------------------------
// Direct-write loan lifecycle (Rate Desk phase 2, #1130) — the chart /
// History specs need FILLS (initiated loans), and driving the guided
// accept UI per fill would spend the whole test budget on flows specs
// 03/04 already cover. These write the same transactions the app does.
// ---------------------------------------------------------------------------

/** EIP-712 AcceptTerms type — a verbatim copy of the app's
 *  ACCEPT_TERMS_TYPES (src/contracts/useAcceptTerms.ts); field ORDER +
 *  types must match `LibAcceptTerms.ACCEPT_TERMS_TYPEHASH` exactly or
 *  the recovered signature won't match on-chain. Keep in sync. */
const ACCEPT_TERMS_TYPES = {
  AcceptTerms: [
    { name: 'acceptor', type: 'address' },
    { name: 'offerCreator', type: 'address' },
    { name: 'offerKey', type: 'bytes32' },
    { name: 'offerType', type: 'uint8' },
    { name: 'lendingAsset', type: 'address' },
    { name: 'collateralAsset', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'collateralAmount', type: 'uint256' },
    { name: 'interestRateBps', type: 'uint256' },
    { name: 'durationDays', type: 'uint256' },
    { name: 'tokenId', type: 'uint256' },
    { name: 'collateralTokenId', type: 'uint256' },
    { name: 'quantity', type: 'uint256' },
    { name: 'collateralQuantity', type: 'uint256' },
    { name: 'assetType', type: 'uint8' },
    { name: 'collateralAssetType', type: 'uint8' },
    { name: 'prepayAsset', type: 'address' },
    { name: 'useFullTermInterest', type: 'bool' },
    { name: 'allowsPartialRepay', type: 'bool' },
    { name: 'allowsPrepayListing', type: 'bool' },
    { name: 'allowsParallelSale', type: 'bool' },
    { name: 'refinanceTargetLoanId', type: 'uint256' },
    { name: 'linkedLoanId', type: 'uint256' },
    { name: 'parallelSaleOrderHash', type: 'bytes32' },
    { name: 'periodicInterestCadence', type: 'uint8' },
    { name: 'riskAndTermsConsent', type: 'bool' },
    { name: 'acknowledgedIlliquidLendingAsset', type: 'address' },
    { name: 'acknowledgedIlliquidCollateralAsset', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'riskTermsHash', type: 'bytes32' },
    // #1347 — acceptor's Full VPFI tariff opt-in (append, matches typehash).
    { name: 'acceptorFull', type: 'bool' },
    { name: 'acceptorMaxCStar', type: 'uint256' },
    { name: 'acceptorAllowFullDowngrade', type: 'bool' },
    // #3682 — the integrator a borrower acceptor names, last in the typehash.
    { name: 'integrator', type: 'address' },
    { name: 'rateFarFromAverageAcknowledged', type: 'bool' },
    // #4475 — a borrower acceptor's bound on the opening stamp, last in the typehash.
    { name: 'minLiquidationLtvBps', type: 'uint16' },
    { name: 'maxLiqDiscountBps', type: 'uint16' },
  ],
} as const;

const ZERO_HASH =
  '0x0000000000000000000000000000000000000000000000000000000000000000' as Hex;

function randomNonce(): bigint {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let nonce = 0n;
  for (const b of bytes) nonce = (nonce << 8n) | BigInt(b);
  return nonce;
}

/** #3443 offer-age wait — lives in `termsAge.ts` (see its header for
 *  why); re-exported so the desk specs keep importing it from here. */
export { waitOutTermsAge } from './termsAge';

/** Direct-write accept of an ERC-20/ERC-20 offer of EITHER side (both
 *  shapes seedDeskOffer creates): escrow the acceptor's leg, sign the
 *  canonical AcceptTerms bound to the LIVE getOffer fields, send
 *  acceptOffer. Returns the initiated loan id.
 *
 *  Which endpoint of the creator's range binds, and which leg the
 *  acceptor escrows, both flip with the offer's side — per
 *  `OfferAcceptFacet._bindTermsToOffer`:
 *
 *      roleAmount = isLender ? o.amountMax : o.amount
 *      roleRate   = isLender ? o.interestRateBps : o.interestRateBpsMax
 *
 *  Accepting a LENDER offer makes the caller the borrower (it locks
 *  collateral); accepting a BORROW request makes the caller the lender
 *  (it funds the principal). Getting either endpoint wrong reverts
 *  `OfferTermsMismatch(6)` / `(8)` rather than failing legibly, which
 *  is why they are derived here rather than passed in. */
export async function acceptOfferDirect(
  role: Role,
  offerId: bigint,
): Promise<bigint> {
  const account = accountFor(role);
  const wallet = walletFor(account);
  const o = await getOffer(offerId);
  const creatorIsLender = Number(o.offerType) === 0;

  // The acceptor escrows the leg the creator did NOT: collateral when
  // taking a lender offer, principal when funding a borrow request.
  // Approve the range's UPPER endpoint on either leg (the collateral
  // side already did): the bound principal is `o.amount`, but a
  // helper that approves exactly the bound figure has no headroom if
  // an offer's endpoints ever disagree, and an over-approval by a
  // disposable fork wallet costs nothing.
  const fundMax =
    (o.amountMax as bigint) > (o.amount as bigint)
      ? (o.amountMax as bigint)
      : (o.amount as bigint);
  const [escrowToken, escrowAmount] = creatorIsLender
    ? ([o.collateralAsset as `0x${string}`, o.collateralAmountMax as bigint] as const)
    : ([o.lendingAsset as `0x${string}`, fundMax] as const);
  const approveHash = await wallet.writeContract({
    address: escrowToken,
    abi: ERC20_MIN_ABI,
    functionName: 'approve',
    args: [DIAMOND, escrowAmount],
    account,
    chain: forkChain,
  });
  await confirm(approveHash, 'approve (acceptOffer allowance)');

  await waitOutTermsAge(offerId);
  // The chain clock judges the signature deadline — never Date.now()
  // (evm_increaseTime moves the fork far from wall time).
  const chainNow = (await pub.getBlock({ blockTag: 'latest' })).timestamp;
  const linkedLoanId = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getOfferLinkedLoanId',
    args: [offerId],
  })) as bigint;
  // #730 risk-terms anchor — read live like the app; only a Diamond
  // without the getter at all falls back to the zero hash.
  let riskTermsHash: Hex = ZERO_HASH;
  try {
    riskTermsHash = (await pub.readContract({
      address: DIAMOND,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getCurrentRiskTermsHash',
    })) as Hex;
  } catch {
    /* selector absent on this deploy — zero hash is the correct ack */
  }

  const terms = {
    acceptor: account.address,
    offerCreator: o.creator as `0x${string}`,
    // Direct-accept offerKey is keccak256(abi.encode(offerId)).
    offerKey: keccak256(encodeAbiParameters([{ type: 'uint256' }], [offerId])),
    offerType: Number(o.offerType),
    lendingAsset: o.lendingAsset as `0x${string}`,
    collateralAsset: o.collateralAsset as `0x${string}`,
    // Side-dependent endpoints (OfferAcceptFacet._bindTermsToOffer) —
    // see this function's doc comment.
    amount: (creatorIsLender ? o.amountMax : o.amount) as bigint,
    collateralAmount: o.collateralAmount as bigint,
    interestRateBps: (creatorIsLender
      ? o.interestRateBps
      : o.interestRateBpsMax) as bigint,
    durationDays: o.durationDays as bigint,
    tokenId: o.tokenId as bigint,
    collateralTokenId: o.collateralTokenId as bigint,
    quantity: o.quantity as bigint,
    collateralQuantity: o.collateralQuantity as bigint,
    assetType: Number(o.assetType),
    collateralAssetType: Number(o.collateralAssetType),
    prepayAsset: o.prepayAsset as `0x${string}`,
    useFullTermInterest: Boolean(o.useFullTermInterest),
    allowsPartialRepay: Boolean(o.allowsPartialRepay),
    allowsPrepayListing: Boolean(o.allowsPrepayListing),
    allowsParallelSale: Boolean(o.allowsParallelSale),
    refinanceTargetLoanId: o.refinanceTargetLoanId as bigint,
    linkedLoanId,
    parallelSaleOrderHash: o.parallelSaleOrderHash as Hex,
    periodicInterestCadence: Number(o.periodicInterestCadence),
    riskAndTermsConsent: true,
    acknowledgedIlliquidLendingAsset: o.lendingAsset as `0x${string}`,
    acknowledgedIlliquidCollateralAsset: o.collateralAsset as `0x${string}`,
    nonce: randomNonce(),
    deadline: chainNow + 1800n,
    riskTermsHash,
    // #1347 — non-Full accept (Full-tariff opt-in ships in PR-8 #1355).
    acceptorFull: false,
    acceptorMaxCStar: 0n,
    acceptorAllowFullDowngrade: false,
    integrator: ZERO as `0x${string}`, // #3682 — none named
    rateFarFromAverageAcknowledged: false, // #3713
    minLiquidationLtvBps: 0, // #4475 — no bound on the opening stamp
    maxLiqDiscountBps: 10_000,
  };
  const signature = await account.signTypedData({
    domain: {
      name: 'Vaipakam AcceptOffer',
      version: '1',
      chainId: CHAIN_ID,
      verifyingContract: DIAMOND as `0x${string}`,
    },
    types: ACCEPT_TERMS_TYPES,
    primaryType: 'AcceptTerms',
    message: terms,
  });
  // The estimate plus the shared margin (`@vaipakam/lib/gasLimit`), the
  // rule the app's writes follow. The estimate is taken against the latest
  // block and the fill lands in the next one, so a time-dependent branch can
  // cost more than was measured; an unpadded limit then runs out exactly at
  // the estimate.
  const estimate = await pub.estimateContractGas({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'acceptOffer',
    args: [offerId, terms, signature],
    account,
  });
  const hash = await wallet.writeContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'acceptOffer',
    args: [offerId, terms, signature],
    account,
    chain: forkChain,
    gas: gasLimitFromEstimate(estimate),
  });
  await confirm(hash, 'acceptOffer');
  // The acceptor's side is the mirror of the creator's.
  return newestLoanIdFor(account.address, creatorIsLender ? 'borrower' : 'lender');
}

/** Direct-write full repayment: approve the contract's own settlement
 *  figure (×2 pad — interest accrues per-second and repayLoan pulls
 *  the recomputed amount; only the owed amount is transferred, the pad
 *  is never spent), then repayLoan, then assert the terminal status
 *  on-chain so a silent revert can't pass as a repay. */
export async function repayLoanInFull(role: Role, loanId: bigint): Promise<void> {
  const account = accountFor(role);
  const wallet = walletFor(account);
  const loan = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getLoanDetails',
    args: [loanId],
  })) as { principalAsset: `0x${string}` };
  const owed = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'calculateRepaymentAmount',
    args: [loanId],
  })) as bigint;
  const approveHash = await wallet.writeContract({
    address: loan.principalAsset,
    abi: ERC20_MIN_ABI,
    functionName: 'approve',
    args: [DIAMOND, owed * 2n],
    account,
    chain: forkChain,
  });
  await confirm(approveHash, 'approve (repayLoan allowance)');
  const hash = await wallet.writeContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'repayLoan',
    args: [loanId],
    account,
    chain: forkChain,
  });
  await confirm(hash, 'repayLoan');
  const after = (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getLoanDetails',
    args: [loanId],
  })) as { status: number };
  expect(Number(after.status)).toBe(1); // LoanStatus.Repaid
}
