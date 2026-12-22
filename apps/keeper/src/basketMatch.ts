/**
 * #4537 part D — the matcher's basket match step.
 *
 * A basket offer names two or three collateral assets in place of one: a
 * lender's basket offer lists the assets it accepts, each with its own cap,
 * and a borrower's basket offer pledges an amount of each. Its single
 * `collateralAsset` reads as zero; `BasketFacet.getOfferCollateral` says
 * which kind an offer is and lists its legs. The single match refuses a
 * basket offer, so the ordinary walk must not spend previews on one, and two
 * basket offers meet only through `BasketMatchFacet.matchBasketOffers`.
 *
 * The step, per pair:
 *   1. a free check here ({@link basketFit}): the borrower's offer is filled
 *      whole (all or nothing), so its amount must sit in the lender's range
 *      and remaining room, and every asset it pledges must be one the lender
 *      named. The contract is the judge; this only keeps pairs it would
 *      refuse from using the budget;
 *   2. `previewBasketMatch(L, B, keeper, keeper)`, the match checks and the
 *      keeper's fill capacity;
 *   3. a simulation of `matchBasketOffers` from the keeper's account, because
 *      the preview does not run loan creation's own checks (the stored-offer
 *      refusals, the cadence, the price-move guards, each holder's risk
 *      access per leg and the basket opening rule), so an `Ok` preview can
 *      still revert. A simulated refusal is logged by name and costs no gas;
 *   4. the send, and a wait for its receipt.
 *
 * The step moves no funds of its own: the loan opens through the ordinary
 * accept of the borrower's offer, from the lender's and borrower's own
 * vaults, and the keeper is paid the matcher's slice of the opening fee the
 * protocol sets. It ships DISARMED behind `BASKET_MATCH_ENABLED`, on top of
 * `KEEPER_ENABLED` and the matcher's own arming.
 */
import type { Abi, Address, Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { settledRead } from './batchRead';
import type { FairUnit } from './fairPairs';
import { fairPairs } from './fairPairs';
import type { KeeperContext } from './keeper';
import type { MatchPreview, OfferLite } from './matcher';
import { ownReceipt } from './ownReceipt';
import { leadStageCutoffMs, readCutoffMs, STAGE_RESERVE_MS } from './runWindow';
import { reportSendError } from './submissionQueue';
import { revertErrorName } from '@vaipakam/lib/contractRevert';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { isEntryGateRefusal } from './matchCodes';
import { MATCH_ERR_TERMS_NOT_ACCEPTED, TERMS_REFUSAL, TermsNotCurrent, type TermsSide } from './termsRefusal';

/** The three basket reads and the send, from the combined Diamond ABI so a
 *  later move of a host cannot leave a call unencodable, with every error the
 *  Diamond declares: a simulated refusal comes from loan creation, several
 *  facets away, and is named in the log only if its error decodes. */
export const BASKET_MATCH_ABI: Abi = (DIAMOND_ABI_VIEM as Abi).filter(
  (x) =>
    x.type === 'error' ||
    (x.type === 'function' &&
      (x.name === 'getOfferCollateral' ||
        x.name === 'previewBasketMatch' ||
        x.name === 'matchBasketOffers' ||
        x.name === 'getBasketLowestTier' ||
        x.name === 'getEffectiveLiquidityTier')),
);

/** `LibVaipakam.CollateralKind.Basket`. */
const COLLATERAL_KIND_BASKET = 1;
/** `LibVaipakam.AssetType.ERC20`: a basket match lends an ERC-20 only. */
const ASSET_TYPE_ERC20 = 0;
/** `LibVaipakam.FillMode.Aon`. */
const FILL_MODE_AON = 1;
/** `LibOfferMatch.MatchError.Ok`. */
const MATCH_ERR_OK = 0;
/** `LibOfferMatch.MatchError.CapacityExhausted`: the keeper's fill capacity
 *  is spent, the same answer for every pair this run. */
const MATCH_ERR_CAPACITY_EXHAUSTED = 18;
/** The zero address, lower-cased: a basket offer's single collateral. */
const ZERO = '0x0000000000000000000000000000000000000000';

/** Per-run caps on the step. A basket book is small next to the single
 *  book, and each candidate costs a preview and, when it clears, a
 *  simulation, so the step stays well inside the matcher's own budget. */
export const BASKET_MAX_PREVIEWS_PER_RUN = 100;
export const BASKET_MAX_SUBMITS_PER_RUN = 5;

/** The longest one match's receipt wait may run. */
const BASKET_RECEIPT_TIMEOUT_MS = 30_000;

/** Each basket offer's leg assets, lower-cased, keyed by offer id. */
export type BasketLegs = ReadonlyMap<bigint, ReadonlySet<string>>;

/** Whether `o` may be a basket offer: its single collateral reads as zero.
 *  Only such offers are asked for their kind. */
export function mayBeBasket(o: OfferLite): boolean {
  return o.collateralAsset.toLowerCase() === ZERO;
}

/**
 * The basket offers among `offers`, with their leg assets, and the offers that
 * may be baskets but whose read failed or was still in flight at `deadlineMs`.
 * An unread offer belongs to no walk this run (as an ordinary pair it could
 * only be refused, one preview at a time); it is read again next run.
 */
export async function readBasketLegs(
  ctx: Pick<KeeperContext, 'client' | 'diamond' | 'chainId'>,
  offers: readonly OfferLite[],
  deadlineMs: number,
): Promise<{ legs: Map<bigint, Set<string>>; unread: Set<bigint> }> {
  const out = new Map<bigint, Set<string>>();
  const unread = new Set<bigint>();
  const candidates = offers.filter(mayBeBasket);
  if (candidates.length === 0) return { legs: out, unread };
  let results: Awaited<ReturnType<typeof settledRead>>;
  try {
    results = await settledRead(
      ctx.client,
      candidates.map((o) => ({
        address: ctx.diamond,
        abi: BASKET_MATCH_ABI,
        functionName: 'getOfferCollateral' as const,
        args: [o.id] as const,
      })),
      `matcher chain=${ctx.chainId} basketLegs`,
      deadlineMs,
    );
  } catch (err) {
    console.log(`[matcher] chain=${ctx.chainId} basket leg read failed: ${summarizeFailure(err, 200)}`);
    return { legs: out, unread: new Set(candidates.map((o) => o.id)) };
  }
  results.forEach((r, i) => {
    if (r.status !== 'success') {
      unread.add(candidates[i].id);
      return;
    }
    const [kind, legs] = r.result as readonly [number | bigint, readonly { asset: Address }[]];
    if (Number(kind) !== COLLATERAL_KIND_BASKET) return;
    out.set(candidates[i].id, new Set(legs.map((l) => l.asset.toLowerCase())));
  });
  return { legs: out, unread };
}

/** The share of the time left that one basket read may use. Each basket read
 *  runs ahead of steps that have nothing to do with baskets (the ordinary
 *  match walk, the Auto-lend fills, the roll pass). */
export const BASKET_READ_SHARE = 1 / 4;

/**
 * When a basket read started at `nowMs` must stop: a share of the time left
 * before the earlier of the run's read cutoff and the chain's own budget
 * (`runWindow.ts`, a stage run ahead of others). A slow or hung basket read so
 * costs the other steps a part of their time, never all of it. Every basket
 * read of the matcher takes its deadline from here. Pure.
 */
export function basketReadCutoffMs(nowMs: number, notAfterMs: number, passEndMs: number): number {
  return leadStageCutoffMs(nowMs, Math.min(readCutoffMs(notAfterMs), passEndMs), BASKET_READ_SHARE);
}

/**
 * When the read of which offers are baskets must stop. It takes the share the
 * other basket reads take, but never less than the time the listing left for
 * it (`STAGE_RESERVE_MS`): without an answer a possible basket is walked by
 * nobody. `bookReadCutoffMs` is where every read of the book stops. Pure.
 */
export function basketKindCutoffMs(nowMs: number, bookReadCutoffMs: number): number {
  return Math.min(
    bookReadCutoffMs,
    Math.max(leadStageCutoffMs(nowMs, bookReadCutoffMs, BASKET_READ_SHARE), nowMs + STAGE_RESERVE_MS),
  );
}

/**
 * #4829 — the borrower basket offers a fill could admit now by its assets'
 * tiers: the one filter both basket steps (the match and the slot fill) take
 * their borrowers through.
 *
 * At every basket fill the contract refuses (`BasketLegTierBelowLowest`) a
 * pledged asset whose effective liquidity tier
 * (`OracleFacet.getEffectiveLiquidityTier`) is below the lowest tier allowed
 * in a basket (`BasketFacet.getBasketLowestTier`, 1 to 3). Neither basket
 * preview reports it, so without this such an offer spends a preview and a
 * simulation each run. The contract stays the judge: this only keeps the
 * budget for offers it could admit. The rule is on what the borrower pledges;
 * a lender naming a thinner asset too stays in the walk.
 *
 * One read under `deadlineMs`: the setting plus each distinct pledged
 * asset's tier. An asset whose tier read fails or is still in flight counts as
 * below (the contract reads a failed tier as 0, below every setting), so its
 * offers are passed over this run and read again next run. Returns null when
 * the setting itself could not be read: the caller then runs neither step this
 * run rather than guess the bound.
 */
export async function borrowersWithAdmittedLegs(
  ctx: Pick<KeeperContext, 'client' | 'diamond' | 'chainId'>,
  borrowers: readonly OfferLite[],
  legs: BasketLegs,
  deadlineMs: number,
): Promise<OfferLite[] | null> {
  if (borrowers.length === 0) return [];
  const assets = [...new Set(borrowers.flatMap((b) => [...(legs.get(b.id) ?? [])]))];
  let results: Awaited<ReturnType<typeof settledRead>>;
  try {
    results = await settledRead(
      ctx.client,
      [
        { address: ctx.diamond, abi: BASKET_MATCH_ABI, functionName: 'getBasketLowestTier' as const, args: [] as const },
        ...assets.map((a) => ({
          address: ctx.diamond,
          abi: BASKET_MATCH_ABI,
          functionName: 'getEffectiveLiquidityTier' as const,
          args: [a as Address] as const,
        })),
      ],
      `matcher chain=${ctx.chainId} basketTiers`,
      deadlineMs,
    );
  } catch (err) {
    console.log(`[matcher] chain=${ctx.chainId} basket tier read failed: ${summarizeFailure(err, 200)}`);
    return null;
  }
  const [lowestRead, ...tiers] = results;
  if (!lowestRead || lowestRead.status !== 'success') return null;
  const lowest = Number(lowestRead.result as number | bigint);
  const admitted = new Set(
    assets.filter((_, i) => {
      const r = tiers[i];
      return r !== undefined && r.status === 'success' && Number(r.result as number | bigint) >= lowest;
    }),
  );
  return borrowers.filter((b) => [...(legs.get(b.id) ?? [])].every((a) => admitted.has(a)));
}

/**
 * The free check before a basket preview, the contract's own order where it
 * can be read from the offer: both lend an ERC-20 asset, the borrower's offer
 * is unfilled, its whole amount sits in the lender's range and remaining room
 * (and is the lender's exact amount on an all-or-nothing lender offer), and
 * every asset the borrower pledges is one the lender named. The term rule is
 * the matcher's `termsFit`, checked by the caller.
 */
export function basketFit(L: OfferLite, B: OfferLite, legs: BasketLegs): boolean {
  if (L.assetType !== ASSET_TYPE_ERC20 || B.assetType !== ASSET_TYPE_ERC20) return false;
  if (L.lendingAsset.toLowerCase() !== B.lendingAsset.toLowerCase()) return false;
  if (B.amountFilled !== 0n) return false;
  const room = L.amountMax - L.amountFilled;
  if (B.amount < L.amount || B.amount > room) return false;
  if (L.fillMode === FILL_MODE_AON && (B.amount !== L.amount || L.amountFilled !== 0n)) return false;
  const named = legs.get(L.id);
  const pledged = legs.get(B.id);
  if (!named || !pledged || pledged.size === 0) return false;
  for (const asset of pledged) if (!named.has(asset)) return false;
  return true;
}

/** What one simulated or sent match came to. */
export type BasketSendOutcome =
  | { kind: 'matched' }
  /** Refused in simulation: nothing was sent and the pair's state is known. */
  | { kind: 'refused'; reason: string }
  /** The run's deadline passed before broadcast: nothing was sent, and the
   *  walk stops for this run. */
  | { kind: 'deferred' }
  /** Sent, then reverted or not confirmed in time: the two offers' state is
   *  uncertain until the next run. */
  | { kind: 'uncertain' };

/** The step's reads and send, supplied by the caller (tests pass fakes). */
export interface BasketMatchIo {
  preview(L: OfferLite, B: OfferLite, deadlineMs: number): Promise<MatchPreview | null>;
  submit(L: OfferLite, B: OfferLite, p: MatchPreview, deadlineMs: number): Promise<BasketSendOutcome>;
  /** Which side the Terms rule refuses (`openingBlocker`), asked after a
   *  `TermsNotAccepted` refusal; null when it could not be read. */
  termsSide(L: OfferLite, B: OfferLite, deadlineMs: number): Promise<TermsSide>;
}

export interface BasketWalkArgs {
  /** The fair walk's units over the basket book (the matcher's
   *  `offerMatchUnits` over the basket offers' buckets). */
  units: Iterable<FairUnit<OfferLite, OfferLite>>;
  legs: BasketLegs;
  /** The matcher's term rule. */
  termsFit(L: OfferLite, B: OfferLite): boolean;
  /** Borrowers another step of this run left in flight. */
  uncertainBorrowers: ReadonlySet<string>;
  /** The run's wallets not current on the Terms, shared with the ordinary
   *  walk: their pairs are passed over, and a refusal here is added to it so
   *  the run's one summary line names the wallet and version. */
  notCurrent: TermsNotCurrent;
  passEndMs: number;
  /** What is left of the matcher's shared per-run limits after the ordinary
   *  walk; the step takes the lower of these and its own caps. */
  previewsLeft: number;
  submitsLeft: number;
  io: BasketMatchIo;
  log(line: string): void;
  now?: () => number;
}

export interface BasketWalkResult {
  previews: number;
  /** Matches confirmed. */
  submits: number;
  /** Sends made, confirmed or not. */
  attempts: number;
  /** Simulations that refused a pair the preview cleared. */
  refused: number;
  capacitySpent: boolean;
  /** Borrowers this step left in flight. */
  uncertainBorrowers: Set<string>;
}

/**
 * Walk the basket book once: fair round-robin over (lender creator, borrower
 * creator) units, free check, preview, then the send. A matched borrower's
 * offer is filled whole and leaves the walk; a lender leaves it when the
 * preview says nothing would remain or after an uncertain send, and the
 * borrower of an uncertain send is not tried again this run.
 */
export async function runBasketMatchWalk(args: BasketWalkArgs): Promise<BasketWalkResult> {
  const now = args.now ?? Date.now;
  const stop = () => now() >= args.passEndMs;
  const doneLenders = new Set<OfferLite>();
  const doneBorrowers = new Set<string>();
  const uncertain = new Set<string>();
  const maxPreviews = Math.max(0, Math.min(BASKET_MAX_PREVIEWS_PER_RUN, args.previewsLeft));
  const maxSends = Math.max(0, Math.min(BASKET_MAX_SUBMITS_PER_RUN, args.submitsLeft));
  /** A Terms refusal: learn which side it is and pass over that wallet's
   *  other pairs for the rest of the run (#3734), as the ordinary walk does. */
  const noteTerms = async (L: OfferLite, B: OfferLite) => {
    const t = await args.io.termsSide(L, B, args.passEndMs);
    if (t === null) return;
    args.notCurrent.note(t.side === 'a' ? L.creator : B.creator, t.block);
    if (t.side === 'a') doneLenders.add(L);
  };
  const res: BasketWalkResult = { previews: 0, submits: 0, attempts: 0, refused: 0, capacitySpent: false, uncertainBorrowers: uncertain };
  const skip = (L: OfferLite, B: OfferLite) => {
    const b = B.id.toString();
    return (
      doneBorrowers.has(b) ||
      uncertain.has(b) ||
      args.uncertainBorrowers.has(b) ||
      args.notCurrent.has(L.creator) ||
      args.notCurrent.has(B.creator) ||
      !args.termsFit(L, B) ||
      !basketFit(L, B, args.legs)
    );
  };
  for (const [L, B] of fairPairs(args.units, {
    deadA: (l) => doneLenders.has(l),
    skip,
    stop,
    maxLive: Math.max(1, maxPreviews),
  })) {
    if (res.previews >= maxPreviews || res.attempts >= maxSends || stop()) break;
    res.previews += 1;
    const p = await args.io.preview(L, B, args.passEndMs);
    if (p && p.errorCode === MATCH_ERR_CAPACITY_EXHAUSTED) {
      args.log("basket match: this keeper's fill capacity is spent; waiting for it to refill");
      res.capacitySpent = true;
      break;
    }
    if (p && isEntryGateRefusal(p.errorCode)) {
      args.log(`basket match: stopped for this run, entry gate refused (code ${p.errorCode})`);
      break;
    }
    if (p && p.errorCode === MATCH_ERR_TERMS_NOT_ACCEPTED) {
      await noteTerms(L, B);
      continue;
    }
    if (!p || p.errorCode !== MATCH_ERR_OK) continue;
    if (stop()) break;
    const out = await args.io.submit(L, B, p, args.passEndMs);
    if (out.kind === 'refused') {
      res.refused += 1;
      if (out.reason === TERMS_REFUSAL) {
        await noteTerms(L, B);
        continue;
      }
      args.log(`basket match lender=${L.id} borrower=${B.id} refused in simulation: ${out.reason}`);
      continue;
    }
    if (out.kind === 'deferred') break;
    res.attempts += 1;
    if (out.kind === 'matched') {
      res.submits += 1;
      doneBorrowers.add(B.id.toString());
      B.amountFilled = B.amount;
      L.amountFilled += p.matchAmount;
      if (p.lenderRemainingPostMatch === 0n) doneLenders.add(L);
      continue;
    }
    doneLenders.add(L);
    uncertain.add(B.id.toString());
  }
  return res;
}

/** `previewBasketMatch(L, B, keeper, keeper)`; null when it could not be read. */
export async function previewBasketMatch(
  ctx: Pick<KeeperContext, 'client' | 'diamond' | 'wallet'>,
  lenderId: bigint,
  borrowerId: bigint,
): Promise<MatchPreview | null> {
  const self = ctx.wallet.account?.address;
  if (!self) return null;
  try {
    const raw = (await ctx.client.readContract({
      address: ctx.diamond,
      abi: BASKET_MATCH_ABI,
      functionName: 'previewBasketMatch',
      args: [lenderId, borrowerId, self, self],
    })) as Record<string, unknown>;
    return {
      errorCode: Number(raw['errorCode']),
      matchAmount: BigInt(raw['matchAmount'] as bigint | number),
      matchRateBps: BigInt(raw['matchRateBps'] as bigint | number),
      reqCollateral: BigInt(raw['reqCollateral'] as bigint | number),
      lenderRemainingPostMatch: BigInt(raw['lenderRemainingPostMatch'] as bigint | number),
    };
  } catch {
    return null;
  }
}

const TIMED_OUT = Symbol('timed out');

/** `p`, or {@link TIMED_OUT} once `deadlineMs` passes. */
async function settleBefore<T>(p: Promise<T>, deadlineMs: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), Math.max(0, deadlineMs - Date.now()));
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Simulate, then send `matchBasketOffers(L, B)` and wait for its receipt. */
export async function submitBasketMatch(
  ctx: KeeperContext,
  lenderId: bigint,
  borrowerId: bigint,
  preview: MatchPreview,
  deadlineMs: number,
): Promise<BasketSendOutcome> {
  const account = ctx.wallet.account;
  if (!account) return { kind: 'refused', reason: 'no keeper account' };
  const label = `[matcher] chain=${ctx.chainId} matchBasketOffers lender=${lenderId} borrower=${borrowerId}`;
  // The simulation is a read: it is waited for no longer than the walk's
  // deadline, and the send goes out only while that deadline still stands
  // (the wallet's queue enforces the run's deadline, not the chain's).
  const simulated = await settleBefore(
    ctx.client
      .simulateContract({
        address: ctx.diamond,
        abi: BASKET_MATCH_ABI,
        functionName: 'matchBasketOffers',
        args: [lenderId, borrowerId],
        account,
      })
      .then(
        () => null,
        (err: unknown) => revertErrorName(err) ?? summarizeFailure(err, 160),
      ),
    deadlineMs,
  );
  if (simulated === TIMED_OUT || Date.now() >= deadlineMs) {
    console.log(`${label} deferred to the next run: the walk's deadline passed before broadcast, so nothing was sent`);
    return { kind: 'deferred' };
  }
  if (simulated !== null) return { kind: 'refused', reason: simulated };
  let hash: Hex;
  try {
    hash = await ctx.wallet.writeContract({
      address: ctx.diamond,
      abi: BASKET_MATCH_ABI,
      functionName: 'matchBasketOffers',
      args: [lenderId, borrowerId],
      account,
      chain: ctx.wallet.chain,
    });
  } catch (err) {
    if (reportSendError(label, err, `broadcast failed: ${summarizeFailure(err)}`, console.log)) {
      return { kind: 'deferred' };
    }
    // A broadcast that failed may still have reached the pool.
    return { kind: 'uncertain' };
  }
  try {
    const receipt = await ownReceipt(ctx.client, {
      hash,
      timeout: Math.max(1, Math.min(BASKET_RECEIPT_TIMEOUT_MS, deadlineMs - Date.now())),
    });
    if (receipt.status !== 'success') {
      console.log(`${label} reverted on-chain tx=${hash}`);
      return { kind: 'uncertain' };
    }
  } catch (err) {
    console.log(`${label} receipt wait failed tx=${hash}: ${summarizeFailure(err, 200)}`);
    return { kind: 'uncertain' };
  }
  console.log(
    `[matcher] chain=${ctx.chainId} basket matched lender=${lenderId} borrower=${borrowerId} tx=${hash} amount=${preview.matchAmount.toString()} rateBps=${Number(preview.matchRateBps)} lenderRemaining=${preview.lenderRemainingPostMatch.toString()}`,
  );
  return { kind: 'matched' };
}
