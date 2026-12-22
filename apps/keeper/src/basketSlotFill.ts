/**
 * #4537 part D (A3d-2) — the matcher's basket slot fill step.
 *
 * A lender's basket Auto-lend slot names two or three collateral assets, each
 * with the lender's own cap, in place of one collateral asset. It sits in the
 * same slot lists as a pair slot under collateral `address(0)`, so the
 * matcher's slot listing (`getOwnerAssetSlots`) already returns it; the pair
 * fill (`matchIntent`) refuses it by name, and the only fill of one is
 * `BasketSlotMatchFacet.matchBasketSlot(lender, lendingAsset, slot,
 * borrowerOfferId)`, which fills a borrower's basket offer whole.
 *
 * The step, per (basket slot, borrower basket offer):
 *   1. a free check here: the pair slot's own client-side rule (the caller's
 *      `fits`, the same one the pair walk uses), the borrower's offer
 *      unfilled, its whole amount inside what the slot can lend now (its
 *      smallest fill, exposure room, what it could fill, and the owner's
 *      lending balance as this run has drawn it), and every asset the
 *      borrower pledges one the slot accepts (`getBasketSlot`, read once per
 *      slot). The contract is the judge; this only keeps pairs it would
 *      refuse from using the budget;
 *   2. `previewBasketSlot(lender, lendingAsset, slot, borrower, keeper,
 *      keeper)`: the entry gates, the match checks and the keeper's capacity;
 *   3. the operational keeper pause, read again just before the send, because
 *      `matchBasketSlot` consults it only for a slot that asks for the keeper
 *      consent (the pair walk does the same for `matchIntent`);
 *   4. a simulation of `matchBasketSlot` from the keeper's account, because
 *      the preview does not run the slot's admission (age, keeper consent,
 *      smallest fill, exposure, term, lend-until, lifecycle, the calm check
 *      per leg) nor loan creation's own checks. A simulated refusal is logged
 *      by name and costs no gas;
 *   5. the send, and a wait for its receipt.
 *
 * The step moves no funds of its own: the loan opens from the slot owner's
 * lending balance and the borrower's own vault through the one basket fill,
 * and the keeper is paid the matcher's slice of the opening fee the protocol
 * sets. A fill only a priority credit would cover is not tried: the step does
 * not start once the keeper's fill capacity is spent, and stops when a
 * preview says so. It ships DISARMED behind `BASKET_SLOT_FILL_ENABLED`, on top
 * of `KEEPER_ENABLED` and the matcher's own arming.
 */
import type { Abi, Address, Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { settledRead } from './batchRead';
import type { FairUnit } from './fairPairs';
import { fairPairs } from './fairPairs';
import type { KeeperContext } from './keeper';
import type { LenderIntentSummary, MatchPreview, OfferLite } from './matcher';
import { ownReceipt } from './ownReceipt';
import { reportSendError } from './submissionQueue';
import { revertErrorName } from '@vaipakam/lib/contractRevert';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { MATCH_ERR_TERMS_NOT_ACCEPTED, TERMS_REFUSAL, TermsNotCurrent, type TermsSide } from './termsRefusal';
import type { BasketLegs } from './basketMatch';

/** The slot read, the preview and the send, from the combined Diamond ABI,
 *  with every error the Diamond declares so a simulated refusal from several
 *  facets away is named in the log. */
export const BASKET_SLOT_ABI: Abi = (DIAMOND_ABI_VIEM as Abi).filter(
  (x) =>
    x.type === 'error' ||
    (x.type === 'function' &&
      (x.name === 'getBasketSlot' || x.name === 'previewBasketSlot' || x.name === 'matchBasketSlot')),
);

/** The zero address, lower-cased: a basket slot's collateral key. */
const ZERO = '0x0000000000000000000000000000000000000000';

/** `LibOfferMatch.MatchError` codes the step acts on. */
const MATCH_ERR_OK = 0;
/** The keeper's fill capacity is spent: the same answer for every pair. */
const MATCH_ERR_CAPACITY_EXHAUSTED = 18;
/** The entry gates (`Paused`, `Sanctioned` for the keeper, `MatcherDisabled`):
 *  the same answer for every pair this run. */
const MATCH_ERR_PAUSED = 19;
const MATCH_ERR_SANCTIONED = 20;
const MATCH_ERR_MATCHER_DISABLED = 21;

/** Simulated refusals that hold for every borrower of the slot this run: the
 *  slot is passed over for the rest of the run after one of them. Any other
 *  refusal is taken as the pair's own. */
export const SLOT_LEVEL_REFUSALS: ReadonlySet<string> = new Set([
  'KeeperAccessRequired',
  'LenderIntentInactive',
  'AggregatorAdaptersPaused',
]);

/** Simulated refusals that name the account they are about (their first
 *  argument). Loan creation raises them for either party or the borrower
 *  offer's token holder (Codex #4637 r1), so they hold for the whole slot
 *  only when that account is the slot's owner; for any other account they
 *  hold for the borrower, which is passed over for the run. */
export const ACCOUNT_REFUSALS: ReadonlySet<string> = new Set([
  'AccountRetired',
  'ProtectedVaultLocked',
  'IntentTermsTooFresh',
]);

/** Per-run caps on the step, as for the basket match step. */
export const BASKET_SLOT_MAX_PREVIEWS_PER_RUN = 100;
export const BASKET_SLOT_MAX_SUBMITS_PER_RUN = 5;

/** The longest one fill's receipt wait may run. */
const BASKET_SLOT_RECEIPT_TIMEOUT_MS = 30_000;

/** Whether `i` is a basket slot: its collateral key is zero. */
export function isBasketSlot(i: LenderIntentSummary): boolean {
  return i.collateralAsset.toLowerCase() === ZERO;
}

/** The key one slot is known by in this step. */
export function basketSlotKey(i: Pick<LenderIntentSummary, 'owner' | 'lendingAsset' | 'slot'>): string {
  return `${i.owner.toLowerCase()}|${i.lendingAsset.toLowerCase()}|${i.slot}`;
}

/**
 * Each basket slot's accepted assets, lower-cased, keyed by
 * {@link basketSlotKey}. One read for the lot under `deadlineMs`: a slot whose
 * read fails or is still in flight then is left out (and so not walked this
 * run), and is read again next run.
 */
export async function readBasketSlotLegs(
  ctx: Pick<KeeperContext, 'client' | 'diamond' | 'chainId'>,
  slots: readonly LenderIntentSummary[],
  deadlineMs: number,
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (slots.length === 0) return out;
  let results: Awaited<ReturnType<typeof settledRead>>;
  try {
    results = await settledRead(
      ctx.client,
      slots.map((i) => ({
        address: ctx.diamond,
        abi: BASKET_SLOT_ABI,
        functionName: 'getBasketSlot' as const,
        args: [i.owner, i.lendingAsset, i.slot] as const,
      })),
      `matcher chain=${ctx.chainId} basketSlotLegs`,
      deadlineMs,
    );
  } catch (err) {
    console.log(`[matcher] chain=${ctx.chainId} basket slot read failed: ${summarizeFailure(err, 200)}`);
    return out;
  }
  results.forEach((r, k) => {
    if (r.status !== 'success') return;
    const [, legs] = r.result as readonly [unknown, readonly { asset: Address }[], bigint];
    if (legs.length === 0) return;
    out.set(basketSlotKey(slots[k]), new Set(legs.map((l) => l.asset.toLowerCase())));
  });
  return out;
}

/**
 * The amount a basket slot would fill `B` with, or null when the free check
 * refuses the pair: the borrower's basket is filled whole, once, so the
 * amount is its `amount`, and it must be at least the slot's smallest fill
 * and at most what the caller's `size` (the pair walk's sizing, with the
 * owner's lending balance as this run has drawn it) allows. Every asset the
 * borrower pledges must be one the slot accepts.
 */
export function basketSlotFill(
  slot: LenderIntentSummary,
  B: OfferLite,
  slotLegs: ReadonlyMap<string, ReadonlySet<string>>,
  offerLegs: BasketLegs,
  size: (i: LenderIntentSummary, o: OfferLite) => bigint | null,
): bigint | null {
  if (B.amountFilled !== 0n || B.amount === 0n || B.amount < slot.minFillAmount) return null;
  const named = slotLegs.get(basketSlotKey(slot));
  const pledged = offerLegs.get(B.id);
  if (!named || !pledged || pledged.size === 0) return null;
  for (const asset of pledged) if (!named.has(asset)) return null;
  const room = size(slot, B);
  return room !== null && room >= B.amount ? B.amount : null;
}

/** What one simulated or sent fill came to. */
export type BasketSlotSendOutcome =
  | { kind: 'filled' }
  /** Refused in simulation: nothing was sent. */
  | {
      kind: 'refused';
      reason: string;
      /** The account an {@link ACCOUNT_REFUSALS} error names, when it
       *  decoded. */
      account?: Address;
    }
  /** The run's deadline passed before broadcast: nothing was sent, and the
   *  walk stops for this run. */
  | { kind: 'deferred' }
  /** Sent, then reverted or not confirmed in time. */
  | { kind: 'uncertain' };

/** The step's reads and send, supplied by the caller (tests pass fakes). */
export interface BasketSlotIo {
  preview(slot: LenderIntentSummary, B: OfferLite, deadlineMs: number): Promise<MatchPreview | null>;
  /** The operational keeper pause; true when it could not be read. */
  keepersPaused(): Promise<boolean>;
  submit(slot: LenderIntentSummary, B: OfferLite, amount: bigint, deadlineMs: number): Promise<BasketSlotSendOutcome>;
  /** Which side the Terms rule refuses (`openingBlocker`); null when it
   *  could not be read. Side `a` is the slot's owner. */
  termsSide(slot: LenderIntentSummary, B: OfferLite, deadlineMs: number): Promise<TermsSide>;
}

export interface BasketSlotWalkArgs {
  /** The fair walk's units: the matcher's `intentFillUnits` over the basket
   *  slots and the borrower basket offers. */
  units: Iterable<FairUnit<LenderIntentSummary, OfferLite>>;
  /** Each slot's accepted assets ({@link readBasketSlotLegs}). */
  slotLegs: ReadonlyMap<string, ReadonlySet<string>>;
  /** Each borrower basket offer's pledged assets. */
  offerLegs: BasketLegs;
  /** The pair walk's client-side rule for a slot and a borrower. */
  fits(i: LenderIntentSummary, o: OfferLite): boolean;
  /** The pair walk's sizing, reading the shared owner balances. */
  size(i: LenderIntentSummary, o: OfferLite): bigint | null;
  /** Draw `amount` from the slot owner's lending balance as this run tracks
   *  it, before a send (a mined fill spent it; an uncertain one may have). */
  draw(i: LenderIntentSummary, amount: bigint): void;
  /** Borrowers another step of this run left in flight. */
  uncertainBorrowers: ReadonlySet<string>;
  /** The run's wallets not current on the Terms, shared with the other
   *  walks. */
  notCurrent: TermsNotCurrent;
  passEndMs: number;
  /** What is left of the matcher's shared per-run limits. */
  previewsLeft: number;
  submitsLeft: number;
  io: BasketSlotIo;
  log(line: string): void;
  now?: () => number;
}

export interface BasketSlotWalkResult {
  previews: number;
  /** Fills confirmed. */
  submits: number;
  /** Sends made, confirmed or not. */
  attempts: number;
  /** Simulations that refused a pair the preview cleared. */
  refused: number;
  capacitySpent: boolean;
  /** The pass-level stop the walk met, if any. */
  stoppedBy: 'paused' | 'gate' | null;
  /** Borrowers this step left in flight. */
  uncertainBorrowers: Set<string>;
}

/**
 * Walk the basket slots against the borrower basket offers once: fair
 * round-robin over (slot ladder, borrower creator) units, free check,
 * preview, pause check, then the simulated send. A slot leaves the walk after
 * any send (its exposure, balance or in-flight state moved) or a refusal that
 * holds for all its borrowers; a filled borrower leaves it, and the borrower
 * of an uncertain send is not tried again this run.
 */
export async function runBasketSlotWalk(args: BasketSlotWalkArgs): Promise<BasketSlotWalkResult> {
  const now = args.now ?? Date.now;
  const stop = () => now() >= args.passEndMs;
  const deadSlots = new Set<LenderIntentSummary>();
  const doneBorrowers = new Set<string>();
  const uncertain = new Set<string>();
  const maxPreviews = Math.max(0, Math.min(BASKET_SLOT_MAX_PREVIEWS_PER_RUN, args.previewsLeft));
  const maxSends = Math.max(0, Math.min(BASKET_SLOT_MAX_SUBMITS_PER_RUN, args.submitsLeft));
  const res: BasketSlotWalkResult = {
    previews: 0,
    submits: 0,
    attempts: 0,
    refused: 0,
    capacitySpent: false,
    stoppedBy: null,
    uncertainBorrowers: uncertain,
  };
  const amountFor = (i: LenderIntentSummary, B: OfferLite) =>
    basketSlotFill(i, B, args.slotLegs, args.offerLegs, args.size);
  const noteTerms = async (i: LenderIntentSummary, B: OfferLite) => {
    const t = await args.io.termsSide(i, B, args.passEndMs);
    if (t === null) return;
    args.notCurrent.note(t.side === 'a' ? i.owner : B.creator, t.block);
    if (t.side === 'a') deadSlots.add(i);
  };
  const skip = (i: LenderIntentSummary, B: OfferLite) => {
    const b = B.id.toString();
    return (
      doneBorrowers.has(b) ||
      uncertain.has(b) ||
      args.uncertainBorrowers.has(b) ||
      args.notCurrent.has(i.owner) ||
      args.notCurrent.has(B.creator) ||
      !args.fits(i, B) ||
      amountFor(i, B) === null
    );
  };
  for (const [slot, B] of fairPairs(args.units, {
    deadA: (i) => deadSlots.has(i),
    skip,
    stop,
    maxLive: Math.max(1, maxPreviews),
  })) {
    if (res.previews >= maxPreviews || res.attempts >= maxSends || stop()) break;
    const amount = amountFor(slot, B);
    if (amount === null) continue;
    res.previews += 1;
    const p = await args.io.preview(slot, B, args.passEndMs);
    if (p && p.errorCode === MATCH_ERR_CAPACITY_EXHAUSTED) {
      args.log("basket slot fill: this keeper's fill capacity is spent; waiting for it to refill");
      res.capacitySpent = true;
      break;
    }
    if (
      p &&
      (p.errorCode === MATCH_ERR_PAUSED ||
        p.errorCode === MATCH_ERR_SANCTIONED ||
        p.errorCode === MATCH_ERR_MATCHER_DISABLED)
    ) {
      args.log(`basket slot fill: stopped for this run, entry gate refused (code ${p.errorCode})`);
      res.stoppedBy = 'gate';
      break;
    }
    if (p && p.errorCode === MATCH_ERR_TERMS_NOT_ACCEPTED) {
      await noteTerms(slot, B);
      continue;
    }
    if (!p || p.errorCode !== MATCH_ERR_OK) continue;
    if (stop()) break;
    if (await args.io.keepersPaused()) {
      args.log('basket slot fill: stopped for this run, keepersPaused is set (or its read failed)');
      res.stoppedBy = 'paused';
      break;
    }
    const out = await args.io.submit(slot, B, amount, args.passEndMs);
    if (out.kind === 'refused') {
      res.refused += 1;
      if (out.reason === TERMS_REFUSAL) {
        await noteTerms(slot, B);
        continue;
      }
      if (SLOT_LEVEL_REFUSALS.has(out.reason)) deadSlots.add(slot);
      else if (ACCOUNT_REFUSALS.has(out.reason) && out.account !== undefined) {
        if (out.account.toLowerCase() === slot.owner.toLowerCase()) deadSlots.add(slot);
        else doneBorrowers.add(B.id.toString());
      }
      args.log(
        `basket slot fill lender=${slot.owner} slot=${slot.slot} borrower=${B.id} refused in simulation: ${out.reason}`,
      );
      continue;
    }
    if (out.kind === 'deferred') break;
    res.attempts += 1;
    args.draw(slot, amount);
    deadSlots.add(slot);
    if (out.kind === 'filled') {
      res.submits += 1;
      doneBorrowers.add(B.id.toString());
      B.amountFilled = B.amount;
      continue;
    }
    uncertain.add(B.id.toString());
  }
  return res;
}

/** The account an {@link ACCOUNT_REFUSALS} revert names (its first
 *  argument), or undefined when the failure is another error or did not
 *  decode. */
export function refusalAccount(err: unknown): Address | undefined {
  const name = revertErrorName(err);
  if (name === null || !ACCOUNT_REFUSALS.has(name)) return undefined;
  const walk = (err as { walk?: (fn: (x: unknown) => boolean) => unknown }).walk;
  if (typeof walk !== 'function') return undefined;
  const revert = walk.call(
    err,
    (x: unknown) =>
      typeof x === 'object' && x !== null && (x as { name?: unknown }).name === 'ContractFunctionRevertedError',
  ) as { data?: { args?: readonly unknown[] } } | null;
  const first = revert?.data?.args?.[0];
  return typeof first === 'string' && /^0x[0-9a-fA-F]{40}$/.test(first) ? (first as Address) : undefined;
}

/** `previewBasketSlot(lender, lendingAsset, slot, borrower, keeper, keeper)`;
 *  null when it could not be read. */
export async function previewBasketSlot(
  ctx: Pick<KeeperContext, 'client' | 'diamond' | 'wallet'>,
  slot: LenderIntentSummary,
  borrowerId: bigint,
): Promise<MatchPreview | null> {
  const self = ctx.wallet.account?.address;
  if (!self) return null;
  try {
    const raw = (await ctx.client.readContract({
      address: ctx.diamond,
      abi: BASKET_SLOT_ABI,
      functionName: 'previewBasketSlot',
      args: [slot.owner, slot.lendingAsset, slot.slot, borrowerId, self, self],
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

/** Simulate, then send `matchBasketSlot(lender, lendingAsset, slot, B)` and
 *  wait for its receipt. */
export async function submitBasketSlotFill(
  ctx: KeeperContext,
  slot: LenderIntentSummary,
  borrowerId: bigint,
  amount: bigint,
  deadlineMs: number,
): Promise<BasketSlotSendOutcome> {
  const account = ctx.wallet.account;
  if (!account) return { kind: 'refused', reason: 'no keeper account' };
  const args = [slot.owner, slot.lendingAsset, slot.slot, borrowerId] as const;
  const label = `[matcher] chain=${ctx.chainId} matchBasketSlot lender=${slot.owner} slot=${slot.slot} borrower=${borrowerId}`;
  // The simulation is a read: waited for no longer than the walk's deadline,
  // and the send goes out only while that deadline still stands.
  const simulated = await settleBefore(
    ctx.client
      .simulateContract({ address: ctx.diamond, abi: BASKET_SLOT_ABI, functionName: 'matchBasketSlot', args, account })
      .then(
        () => null,
        (err: unknown) => ({
          reason: revertErrorName(err) ?? summarizeFailure(err, 160),
          account: refusalAccount(err),
        }),
      ),
    deadlineMs,
  );
  if (simulated === TIMED_OUT || Date.now() >= deadlineMs) {
    console.log(`${label} deferred to the next run: the walk's deadline passed before broadcast, so nothing was sent`);
    return { kind: 'deferred' };
  }
  if (simulated !== null) {
    return simulated.account === undefined
      ? { kind: 'refused', reason: simulated.reason }
      : { kind: 'refused', reason: simulated.reason, account: simulated.account };
  }
  let hash: Hex;
  try {
    hash = await ctx.wallet.writeContract({
      address: ctx.diamond,
      abi: BASKET_SLOT_ABI,
      functionName: 'matchBasketSlot',
      args,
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
      timeout: Math.max(1, Math.min(BASKET_SLOT_RECEIPT_TIMEOUT_MS, deadlineMs - Date.now())),
    });
    if (receipt.status !== 'success') {
      console.log(`${label} reverted on-chain tx=${hash}`);
      return { kind: 'uncertain' };
    }
  } catch (err) {
    console.log(`${label} receipt wait failed tx=${hash}: ${summarizeFailure(err, 200)}`);
    return { kind: 'uncertain' };
  }
  console.log(`[matcher] chain=${ctx.chainId} basket slot filled lender=${slot.owner} slot=${slot.slot} borrower=${borrowerId} tx=${hash} amount=${amount.toString()}`);
  return { kind: 'filled' };
}
