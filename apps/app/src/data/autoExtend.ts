/**
 * #2814 — automatic extension of an active loan, as the loan page shows it.
 *
 * An extension (`AutoLifecycleFacet.extendLoanInPlace`) rolls the loan
 * forward in place: it settles the interest accrued so far (plus any late
 * fee), then restarts the loan at a new rate and term. It runs only when the
 * protocol's auto-extend switch is on, inside the loan's extension window,
 * and when BOTH current position holders have limits in force whose
 * intersection admits the new terms. The charge is drawn from the current
 * borrower-position holder's vault: their extension reserve for the loan
 * first, then their other free balance of the loan's asset.
 *
 * Every figure here is the contract's own: the switch, both sides' limits
 * (their getters already drop limits an earlier holder set), the window,
 * and what an extension would charge now and at the end of the window
 * (`getExtendFunding`). This module adds no rule of its own beyond reading
 * those together, at one block, and saying what they mean.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { decodeErrorResult, parseEventLogs, zeroAddress, type Address, type Hex, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { borrowingTarget, borrowingUnchanged } from '@vaipakam/lib/borrowingTarget';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';
import { fetchActivity } from './indexer';
import { isRevert } from './liveLoanRow';
import { freshData } from '../lib/freshData';
import { loanEndTimeOf, readLoanLive } from '../contracts/loanLive';

const REFRESH_MS = 60_000;

/** One side's auto-extend limits, as its getter returns them: `enabled` is
 *  already false when the limits were set by an earlier holder. */
export interface ExtendCaps {
  enabled: boolean;
  minRateBps: number;
  maxRateBps: number;
  /** Unix seconds: the latest end an extension may give the loan. */
  maxNewExpiry: number;
  /** Who set these limits (zero when never set). */
  setter: Address;
  /** #3649 — borrower side only: the largest added initiation fee an
   *  extension may charge, in the loan's asset (0 on the lender side). */
  maxExtensionFee: bigint;
}

export interface AutoExtendState {
  /** The protocol is paused: nothing runs, no limit can be set. */
  paused: boolean;
  /** The protocol's auto-extend switch. Off blocks every extension. */
  switchOn: boolean;
  /** Every delegated keeper is paused protocol-wide. */
  keepersPaused: boolean;
  borrower: ExtendCaps;
  lender: ExtendCaps;
  /** A raise of the borrower's limits waiting out a protected account's
   *  delay, read from the loan's borrowing; `null` when none waits (or the
   *  loan counts in no borrowing). `borrower` above stays the limits in
   *  force until `at`; a lock or a replacement of the account cancels the
   *  raise, and turning the limits off or lowering them drops it at once. */
  borrowerPending: PendingExtendCaps | null;
  /** The extension window; null when the loan is not active. */
  window: { opensAt: number; closesAt: number } | null;
  /** The loan's asset under a per-asset pause, which refuses every extension
   *  while it stands and moves neither end of the window; null when neither
   *  asset is paused (or the loan is not active). */
  pausedAsset: Address | null;
  /** What the protocol answers for an extension sent now by the connected
   *  wallet (`own`) and by anyone else (`others`): the platform switch and
   *  the borrower account's lock stop only the second when the first is the
   *  borrower-position holder. */
  own: ExtensionPlan;
  others: ExtensionPlan;
  /** The loan's current end (its effective maturity, a pause included) at
   *  the read block; null when the loan is not active. An extension's new
   *  end must fall after it. */
  currentEnd: number | null;
  /** The timestamp of the block these were read at. */
  now: number;
}

/** An extension sent now, by the protocol's own rule (`previewExtension`):
 *  the rate and whole-day term it would set, or the error it would refuse
 *  with. `unread` is neither: the answer could not be read. */
export type ExtensionPlan =
  | { kind: 'accepted'; rateBps: number; days: number }
  | { kind: 'refused'; error: string }
  | { kind: 'unread' };

/** A sender who is no party to any loan: what an automated run is told. */
const ANYONE_ELSE: Address = '0x0000000000000000000000000000000000000001';

/** The plan from `previewExtension`'s answer. Pure. */
export function extensionPlan([rateBps, days, refusal]: readonly [number, bigint, Hex]): ExtensionPlan {
  if (refusal === '0x') return { kind: 'accepted', rateBps: Number(rateBps), days: Number(days) };
  try {
    return { kind: 'refused', error: decodeErrorResult({ abi: DIAMOND_ABI_VIEM, data: refusal }).errorName };
  } catch {
    return { kind: 'refused', error: '' };
  }
}

/** A queued raise of a borrowing's extension limits (`getBorrowing`'s
 *  `extendCapsPending` / `extendCapsPendingAt`). */
export interface PendingExtendCaps {
  caps: ExtendCaps;
  /** Unix seconds: when the raise takes effect. */
  at: number;
}

/** What a wallet has ready for the loan's next extension, and what that
 *  extension would charge (`getExtendFunding`), all in `asset`. */
export interface ExtendFunding {
  asset: Address;
  /** #3808 — what this loan's next extension may draw now from the wallet's
   *  reserve for the loan's borrowing (`extensionReserveRoom`): the reserve
   *  above what the standing instructions set aside for due payments, and
   *  only for the borrowing's earliest-due loan inside its window; 0 for any
   *  other loan, a loan in no borrowing, or a wallet that is not its owner.
   *  Not the reserve's balance: read that with {@link readBorrowingReserve}. */
  reserved: bigint;
  /** The wallet's other free vault balance of the asset. */
  otherFree: bigint;
  /** What an extension now would charge: interest so far, any late fee and
   *  the opening fee for the days it would add. */
  chargeNow: bigint;
  /** What it would charge at the end of the window: the most an extension
   *  of the current term can charge. */
  chargeAtGraceEnd: bigint;
}

/**
 * What both sides' limits leave open, or why they leave nothing.
 *
 * Only a NEGATIVE here is a verdict. `overlap` says the limits admit some
 * terms, never that an extension will succeed: the executor applies further
 * rules when it runs (the new grace end may not fall before today's, among
 * others) that this module does not restate, so the page words it as limits,
 * not as a promise. `noOverlap` and `endTooEarly` are proven from the limits
 * and the loan's current end alone.
 */
export type ConsentBand =
  | { kind: 'overlap'; minRateBps: number; maxRateBps: number; latestEnd: number }
  /** Both sides have limits in force, and they admit no rate. */
  | { kind: 'noOverlap'; minRateBps: number; maxRateBps: number; latestEnd: number }
  /** The rates overlap, but no new end both accept can ever be after the
   *  loan's current end: limits still "in force" by their getters can have
   *  run out, after an earlier extension or simply with time. Only this
   *  permanent case is a verdict; a term that does not fit at the read's
   *  instant but may later in the day is `overlap`, which promises nothing. */
  | { kind: 'endTooEarly'; latestEnd: number; currentEnd: number }
  | { kind: 'missing'; borrower: boolean; lender: boolean };

const DAY = 86_400;

/** The executor's rule: lender's minimum ≤ rate ≤ the lower of both
 *  maximums, and a new end — the send time plus a whole number of days, at
 *  least one — after the loan's current end and no later than the earlier of
 *  both latest ends. `now` and `currentEnd` are the read block's; with no
 *  current end (the loan is not active) the end test is not made.
 *
 *  The end test reports only what no later send can change. Time only moves
 *  forward, so once the earlier latest end is at or before the current end,
 *  or less than a day after `now`, no new end can ever satisfy both bounds.
 *  Short of that, whether a whole-day term fits depends on the second the
 *  extension is sent, which this read cannot know, so it is not a verdict. */
export function consentBand(
  borrower: ExtendCaps,
  lender: ExtendCaps,
  at: { now: number; currentEnd: number | null } = { now: 0, currentEnd: null },
): ConsentBand {
  if (!borrower.enabled || !lender.enabled) {
    return { kind: 'missing', borrower: !borrower.enabled, lender: !lender.enabled };
  }
  const minRateBps = lender.minRateBps;
  const maxRateBps = Math.min(lender.maxRateBps, borrower.maxRateBps);
  const latestEnd = Math.min(lender.maxNewExpiry, borrower.maxNewExpiry);
  if (minRateBps > maxRateBps) return { kind: 'noOverlap', minRateBps, maxRateBps, latestEnd };
  if (at.currentEnd !== null) {
    if (latestEnd <= at.currentEnd || latestEnd - at.now < DAY) {
      return { kind: 'endTooEarly', latestEnd, currentEnd: at.currentEnd };
    }
  }
  return { kind: 'overlap', minRateBps, maxRateBps, latestEnd };
}

/** Whether limits a wallet sees for its own side were set by someone else
 *  (an earlier holder), so they are not in force for it. */
export function setByEarlierHolder(caps: ExtendCaps, viewer: string | undefined): boolean {
  const zero = /^0x0{40}$/i.test(caps.setter);
  return !zero && !!viewer && caps.setter.toLowerCase() !== viewer.toLowerCase();
}

/** Where `now` sits against the window. */
export function windowPhase(
  now: number,
  w: { opensAt: number; closesAt: number },
): 'before' | 'open' | 'closed' {
  if (now < w.opensAt) return 'before';
  if (now > w.closesAt) return 'closed';
  return 'open';
}

/** What the reserve panel can truthfully say about cover, given where the
 *  loan is against its extension window.
 *
 *  - `open`: an extension can run now, so both "now" and "by the end of the
 *    window" are stated.
 *  - `before`, or a phase not yet read: no extension can run yet, so only the
 *    end of the window is stated. The end-of-window charge is the most an
 *    extension of the current term can charge, so covering it covers the
 *    whole window.
 *  - `closed`, or no window: no extension can run, so nothing is said.
 */
export type CoverVerdict =
  | { kind: 'coversWindow' }
  | { kind: 'coversNowOnly'; shortAtEnd: bigint }
  | { kind: 'shortNow'; shortAtEnd: bigint }
  | { kind: 'shortAtEnd'; shortAtEnd: bigint }
  | { kind: 'none' };

export function fundingCover(
  f: ExtendFunding,
  phase: 'before' | 'open' | 'closed' | 'noWindow' | undefined,
): CoverVerdict {
  if (phase === 'closed' || phase === 'noWindow') return { kind: 'none' };
  const available = f.reserved + f.otherFree;
  if (available >= f.chargeAtGraceEnd) return { kind: 'coversWindow' };
  const shortAtEnd = f.chargeAtGraceEnd - available;
  if (phase !== 'open') return { kind: 'shortAtEnd', shortAtEnd };
  return available >= f.chargeNow ? { kind: 'coversNowOnly', shortAtEnd } : { kind: 'shortNow', shortAtEnd };
}

/** The setter's arguments for a side. `reviewed` is the borrowing the review
 *  showed for the borrower's limits (0 = the loan counts in none); the
 *  lender's limits are the loan's own. The borrower bounds the rate from
 *  above, the lender from below; the bound a side does not use is left
 *  open (0 below, the protocol's maximum above), which is what the
 *  executor's intersection expects. */
export function capsArgs(
  side: 'borrower' | 'lender',
  loanId: number,
  reviewed: bigint,
  next: { enabled: boolean; rateBps: number; latestEnd: number; maxExtensionFee?: bigint },
  maxInterestBps: number,
): readonly [bigint, boolean, number, number, bigint] | readonly [bigint, bigint, boolean, number, number, bigint, bigint] {
  // #3649 — the borrower's setter also takes the largest added initiation
  // fee an extension may charge; the lender's does not.
  // #3808 — the borrower's limits are the borrowing's: the setter names the
  // borrowing reviewed, or a loan that counts in none, by the one rule every
  // reserve and instruction step uses (`borrowingTarget`).
  const target = borrowingTarget(reviewed, BigInt(loanId));
  if (!next.enabled) return side === 'borrower' ? [...target, false, 0, 0, 0n, 0n] : [BigInt(loanId), false, 0, 0, 0n];
  return side === 'borrower'
    ? [...target, true, 0, next.rateBps, BigInt(next.latestEnd), next.maxExtensionFee ?? 0n]
    : [BigInt(loanId), true, next.rateBps, maxInterestBps, BigInt(next.latestEnd)];
}

type Ctx = { client: PublicClient; diamond: Address };

function caps(raw: unknown): ExtendCaps {
  const c = raw as {
    enabled: boolean;
    minRateBps: number | bigint;
    maxRateBps: number | bigint;
    maxNewExpiry: number | bigint;
    setter: Address;
    maxExtensionFee?: bigint;
  };
  return {
    enabled: Boolean(c.enabled),
    minRateBps: Number(c.minRateBps),
    maxRateBps: Number(c.maxRateBps),
    maxNewExpiry: Number(c.maxNewExpiry),
    setter: c.setter,
    maxExtensionFee: c.maxExtensionFee ?? 0n,
  };
}

/** The loan's auto-extend posture as `wallet` meets it, read at one block. */
export async function readAutoExtendState(ctx: Ctx, loanId: number, wallet?: Address): Promise<AutoExtendState> {
  const { client, diamond } = ctx;
  const block = await client.getBlock({ blockTag: 'latest' });
  const read = (functionName: string, args: readonly unknown[] = []) =>
    client.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName,
      args: args as unknown[],
      blockNumber: block.number,
    });
  const id = BigInt(loanId);
  // The view reports a refusal in its answer; a failed call is no answer.
  const plan = (caller: Address): Promise<ExtensionPlan> =>
    (read('previewExtension', [id, caller]) as Promise<readonly [number, bigint, Hex]>).then(extensionPlan, () => ({
      kind: 'unread',
    }));
  const others = plan(ANYONE_ELSE);
  const [paused, switchOn, keepersPaused, borrower, lender, window, live, borrowerPending, own] = await Promise.all([
    read('paused') as Promise<boolean>,
    read('getAutoExtendEnabled') as Promise<boolean>,
    read('keepersPaused') as Promise<boolean>,
    read('getAutoExtendBorrowerCaps', [id]),
    read('getAutoExtendLenderCaps', [id]),
    // The window exists only for an active loan; the view refuses the rest.
    (read('getAutoExtendWindow', [id]) as Promise<readonly [bigint, bigint, Address]>).then(
      ([o, c, pausedAsset]) => ({ opensAt: Number(o), closesAt: Number(c), pausedAsset }),
      (err: unknown) => {
        if (isRevert(err)) return null;
        throw err;
      },
    ),
    readLoanLive(client, diamond, id, block.number),
    // A raise waiting on the loan's borrowing. A waiting raise whose time
    // has come already counts in the borrower's limits above (the getter
    // reads the limits in force), so only one still ahead is reported.
    (read('borrowingOf', [id]) as Promise<bigint>).then(async (b): Promise<PendingExtendCaps | null> => {
      if (b === 0n) return null;
      const v = (await read('getBorrowing', [b])) as {
        extendCapsPending: unknown;
        extendCapsPendingAt: bigint | number;
      };
      const at = Number(v.extendCapsPendingAt);
      if (at === 0 || at <= Number(block.timestamp)) return null;
      return { caps: caps(v.extendCapsPending), at };
    }),
    wallet ? plan(wallet) : others,
  ]);
  return {
    paused,
    switchOn,
    keepersPaused,
    borrower: caps(borrower),
    lender: caps(lender),
    borrowerPending,
    window: window && { opensAt: window.opensAt, closesAt: window.closesAt },
    pausedAsset: window && window.pausedAsset !== zeroAddress ? window.pausedAsset : null,
    own,
    others: await others,
    currentEnd: window ? Number(loanEndTimeOf(live)) : null,
    now: Number(block.timestamp),
  };
}

/** When a saved raise of the borrower's limits takes effect, read from the
 *  save's receipt: on a protected account a raise waits the delay
 *  (`AutoExtendBorrowerCapsChangeQueued`) instead of applying. `null` when
 *  the save applied at once. */
export function queuedRaiseAt(logs: readonly Log[]): number | null {
  const [queued] = parseEventLogs({
    abi: DIAMOND_ABI_VIEM,
    eventName: 'AutoExtendBorrowerCapsChangeQueued',
    logs: logs as Log[],
  }) as unknown as { args: { effectiveAt: bigint | number } }[];
  return queued ? Number(queued.args.effectiveAt) : null;
}

/** `holder`'s funding for the loan's next extension. */
export async function readExtendFunding(
  ctx: Ctx,
  loanId: number,
  holder: Address,
  blockNumber?: bigint,
): Promise<ExtendFunding> {
  const [asset, reserved, otherFree, chargeNow, chargeAtGraceEnd] = (await ctx.client.readContract({
    address: ctx.diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getExtendFunding',
    args: [BigInt(loanId), holder],
    ...(blockNumber !== undefined ? { blockNumber } : {}),
  })) as readonly [Address, bigint, bigint, bigint, bigint];
  return { asset, reserved, otherFree, chargeNow, chargeAtGraceEnd };
}

/** #3649 — what an extension made now to end at `newEnd` would add to the
 *  loan's initiation fee, after the borrower holder's discount
 *  (`FeeLevelsFacet.quoteExtensionFee`). */
export async function readExtensionFeeQuote(ctx: Ctx, loanId: number, newEnd: number): Promise<bigint> {
  const out = (await ctx.client.readContract({
    address: ctx.diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'quoteExtensionFee',
    args: [BigInt(loanId), BigInt(newEnd)],
  })) as readonly [bigint, bigint, bigint, bigint];
  return out[1];
}

/** The added fee for a latest end the borrower is choosing; idle without one. */
export function useExtensionFeeQuote(loanId: number, newEnd: number | null) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: ['extensionFee', readChain.chainId, loanId, newEnd],
    enabled: newEnd !== null && Boolean(client),
    queryFn: () =>
      readExtensionFeeQuote(
        { client: client as PublicClient, diamond: readChain.diamondAddress as Address },
        loanId,
        newEnd as number,
      ),
  });
  return { ...q, data: freshData(q) };
}

/** The loan's auto-extend posture. Polled while mounted: governance flips
 *  the switch and the other side sets its limits with no action here. */
export function useAutoExtendState(loanId: number, enabled: boolean) {
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  // A failed refresh is an unknown, not the last answer (`freshData`): a
  // cached "both sides consent" could outlive a side turning it off.
  const q = useQuery({
    queryKey: ['autoExtend', readChain.chainId, loanId, address?.toLowerCase()],
    enabled: enabled && Boolean(client),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: () =>
      readAutoExtendState({ client: client as PublicClient, diamond: readChain.diamondAddress as Address }, loanId, address),
  });
  return { ...q, data: freshData(q) };
}

/** The connected wallet's funding for the loan's next extension. */
export function useExtendFunding(loanId: number) {
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  // Same rule: a cached reserve or cover verdict behind a failed refresh
  // may already have been drawn or spent.
  const q = useQuery({
    queryKey: ['extendReserve', readChain.chainId, loanId, address?.toLowerCase()],
    enabled: Boolean(address) && Boolean(client),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: () =>
      readExtendFunding(
        { client: client as PublicClient, diamond: readChain.diamondAddress as Address },
        loanId,
        address as Address,
      ),
  });
  return { ...q, data: freshData(q) };
}

/**
 * #3934 (K3) — who may send this loan's extension now. The extension needs
 * no keeper permission: once both sides' limits are on and admit a rate and
 * an end date, ANYONE may send it while the protocol's automatic-extension
 * switch is on, and the borrower-position holder (or its manager) may send it
 * even while the switch is off. So the verdict reads only the two consents
 * and the switch:
 * - `anyone`: both limits admit an extension and the switch is on;
 * - `holderOnly`: both limits admit one but the switch is off (the holder
 *   may still extend directly on the contract);
 * - `needsBoth`: the limits do not admit one yet (a side is off, the rates
 *   do not overlap, or no end date both accept is after the current one).
 * An automated send also skips a borrower account that is locked or replaced
 * (`AutoLifecycleFacet._plan`), so with the switch on the verdict reads the
 * borrower account's protection too:
 * - `accountHeld`: that account is locked or replaced, so only its manager
 *   may send the extension;
 * - `accountUnknown`: its protection could not be read, so "anyone" is not
 *   claimed.
 * Whether the window is open, and the funding, are stated elsewhere on the
 * card; this promises nothing about either.
 */
export function extendEligibility(
  band: ConsentBand,
  switchOn: boolean,
  account: 'open' | 'held' | 'unknown',
): 'anyone' | 'holderOnly' | 'accountHeld' | 'accountUnknown' | 'needsBoth' {
  if (band.kind !== 'overlap') return 'needsBoth';
  if (!switchOn) return 'holderOnly';
  if (account === 'held') return 'accountHeld';
  return account === 'unknown' ? 'accountUnknown' : 'anyone';
}

// ─── Withdrawal outcomes ───────────────────────────────────────────────

const OUTCOME_ROOT = 'extendReserveOutcome';

/** #3808 — a reserve is one owner's for one borrowing and one kind, so an
 *  outcome is keyed by both (`${borrowingId}:${kind}`). */
export function reserveKey(borrowingId: bigint | number | string, kind: number): string {
  return `${String(borrowingId)}:${kind}`;
}

/**
 * What each of this wallet's reserve withdrawals did, by reserve
 * ({@link reserveKey}), for this session. Kept in the query cache under its
 * own root, never fetched and never invalidated by the reserve rails, so the
 * outcome (including a protected account's queued or held payout) outlives
 * the surface that sent it: a whole withdrawal clears the reserve, and every
 * reserve surface unmounts when it reads zero.
 */
export function useReserveOutcomes(): Readonly<Record<string, string>> {
  const { readChain, address } = useActiveChain();
  const q = useQuery({
    queryKey: [OUTCOME_ROOT, readChain.chainId, address?.toLowerCase()],
    queryFn: () => ({}) as Record<string, string>,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  return q.data ?? {};
}

/** Records a withdrawal's outcome where {@link useReserveOutcomes} reads it.
 *  `null` clears it: a later deposit makes an earlier withdrawal's outcome
 *  stale, and only the latest reserve action is shown. */
export function useRecordReserveOutcome(): (key: string, text: string | null) => void {
  const { readChain, address } = useActiveChain();
  const queryClient = useQueryClient();
  return (key, text) =>
    queryClient.setQueryData<Record<string, string>>(
      [OUTCOME_ROOT, readChain.chainId, address?.toLowerCase()],
      (prev) => {
        const next = { ...(prev ?? {}) };
        if (text === null) delete next[key];
        else next[key] = text;
        return next;
      },
    );
}

// ─── The borrowing reserve (#3808) ───────────────────────────────────────

/** `StandingInstructionFacet`'s reserve kinds: the payment reserve (the
 *  lending asset), which an auto-extension draws, and the collateral
 *  reserve, which an extension never draws. */
export const PAYMENT_RESERVE = 0;
export const COLLATERAL_RESERVE = 1;
export type ReserveKind = typeof PAYMENT_RESERVE | typeof COLLATERAL_RESERVE;

/** One owner's reserve for one borrowing (a group of that owner's loans
 *  that share reserves and standing instructions), read at one block. */
export interface BorrowingReserve {
  borrowingId: bigint;
  /** The borrowing's owner. Only the owner funds it, and only the owner's
   *  reserve pays its loans. */
  owner: Address;
  payment: { asset: Address; amount: bigint };
  collateral: { asset: Address; amount: bigint };
  /** The loans that count in the borrowing now. */
  loans: bigint[];
}

/** The borrowing `loanId` counts in now; `0n` = none. */
export async function readLoanBorrowing(ctx: Ctx, loanId: number, blockNumber?: bigint): Promise<bigint> {
  return (await ctx.client.readContract({
    address: ctx.diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'borrowingOf',
    args: [BigInt(loanId)],
    blockNumber,
  })) as bigint;
}

/** Refuse a step on a loan that no longer counts in the borrowing its review
 *  showed (`0n` = in none), before anything is signed. */
export async function assertBorrowingReviewed(ctx: Ctx, loanId: number, reviewed: bigint): Promise<void> {
  if (!(await borrowingUnchanged(ctx.client, ctx.diamond, BigInt(loanId), reviewed))) {
    throw new Error(copy.autoExtend.reserve.borrowingChanged);
  }
}

/** `holder`'s reserve for `borrowingId` and the loans counting in it, at
 *  one block. Throws when a read fails. */
export async function readBorrowingReserve(
  ctx: Ctx,
  borrowingId: bigint,
  holder: Address,
  blockNumber?: bigint,
): Promise<BorrowingReserve> {
  const block = blockNumber ?? (await ctx.client.getBlockNumber());
  const [view, loans] = await Promise.all([
    ctx.client.readContract({
      address: ctx.diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getBorrowingReserve',
      args: [borrowingId, holder],
      blockNumber: block,
    }) as Promise<{
      owner: Address;
      paymentAsset: Address;
      paymentReserve: bigint;
      collateralAsset: Address;
      collateralReserve: bigint;
    }>,
    ctx.client.readContract({
      address: ctx.diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getBorrowingLoans',
      args: [borrowingId],
      blockNumber: block,
    }) as Promise<readonly bigint[]>,
  ]);
  return {
    borrowingId,
    owner: view.owner,
    payment: { asset: view.paymentAsset, amount: view.paymentReserve },
    collateral: { asset: view.collateralAsset, amount: view.collateralReserve },
    loans: [...loans],
  };
}

/**
 * #3808 — which loans the borrower's extension limits reach when they are
 * set from `loanId`'s page. The setter writes the limits of the loan's
 * BORROWING (or of one it opens for the loan), so saving or turning them off
 * changes every loan counting in it. `loan`: the loan alone (it counts in no
 * borrowing yet, so one is opened for it, or it is the borrowing's only
 * loan); `borrowing`: every loan listed, this one included. Both name the
 * borrowing the scope was read from (0 = none), which a step then acts on.
 */
export type ExtendScope =
  | { kind: 'loan'; borrowingId: bigint }
  | { kind: 'borrowing'; borrowingId: bigint; loans: bigint[] };

/** The scope from the loan's borrowing and the loans counting in it. */
export function extendScopeOf(borrowingId: bigint, loans: readonly bigint[]): ExtendScope {
  if (borrowingId === 0n || loans.length <= 1) return { kind: 'loan', borrowingId };
  return { kind: 'borrowing', borrowingId, loans: [...loans] };
}

/** `loanId`'s {@link ExtendScope}, read at one block. A failed read is an
 *  unknown (`data` undefined), never a guess at "this loan". */
export function useExtendScope(loanId: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: ['autoExtend', readChain.chainId, 'scope', loanId],
    enabled: enabled && Boolean(client),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: async (): Promise<ExtendScope> => {
      const ctx: Ctx = { client: client as PublicClient, diamond: readChain.diamondAddress as Address };
      const block = await ctx.client.getBlockNumber();
      const b = await readLoanBorrowing(ctx, loanId, block);
      if (b === 0n) return { kind: 'loan', borrowingId: 0n };
      const loans = (await ctx.client.readContract({
        address: ctx.diamond,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getBorrowingLoans',
        args: [b],
        blockNumber: block,
      })) as readonly bigint[];
      return extendScopeOf(b, loans);
    },
  });
  return { ...q, data: freshData(q) };
}

/** The connected wallet's reserve for the borrowing `loanId` counts in;
 *  `null` when the loan counts in none. */
export function useLoanBorrowingReserve(loanId: number) {
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: ['extendReserve', readChain.chainId, 'borrowing', loanId, address?.toLowerCase()],
    enabled: Boolean(address) && Boolean(client),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: async (): Promise<BorrowingReserve | null> => {
      const ctx: Ctx = { client: client as PublicClient, diamond: readChain.diamondAddress as Address };
      const block = await ctx.client.getBlockNumber();
      const b = await readLoanBorrowing(ctx, loanId, block);
      if (b === 0n) return null;
      return readBorrowingReserve(ctx, b, address as Address, block);
    },
  });
  return { ...q, data: freshData(q) };
}

// ─── Unused reserves, for the Claims page ────────────────────────────────

/** Every reserve starts with a funding, so the funding rows name every
 *  borrowing a wallet may hold a reserve on. */
export const RESERVE_DISCOVERY_KINDS = ['BorrowingReserveFunded'] as const;
const PAGE = 200;
const MAX_PAGES = 5;

/** What, if anything, can still draw a reserve. */
export type ReserveUse =
  /** Loans still count in the borrowing and the wallet owns it: their
   *  standing instructions and extensions draw this reserve. */
  | 'kept'
  /** No loan counts in the borrowing any more: nothing will draw it. */
  | 'ended'
  /** The wallet is not the borrowing's owner, and only the owner's reserve
   *  pays its loans. */
  | 'notHolder';

export interface ReserveRow {
  borrowingId: bigint;
  kind: ReserveKind;
  asset: Address;
  reserved: bigint;
  use: ReserveUse;
  /** The loans that count in the borrowing now. */
  loans: bigint[];
}

export interface UnusedReserves {
  rows: ReserveRow[];
  /** Borrowings found but not read, named rather than dropped. */
  unread: bigint[];
  /** The funding records ran past the pages read, so older borrowings were
   *  not checked. */
  truncated: boolean;
}

/** The borrowing named by an indexer row's arguments, or `null`. */
function borrowingIdOf(args: Record<string, unknown> | string): bigint | null {
  let a: unknown = args;
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a);
    } catch {
      return null;
    }
  }
  const raw = (a as { borrowingId?: unknown } | null)?.borrowingId;
  if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'bigint') return null;
  try {
    const id = BigInt(raw);
    return id > 0n ? id : null;
  } catch {
    return null;
  }
}

/** The borrowings a wallet funded a reserve on, newest first. `null` when
 *  the indexer could not answer. */
export async function reserveBorrowingIds(
  chainId: number,
  holder: string,
): Promise<{ borrowingIds: bigint[]; truncated: boolean } | null> {
  const seen = new Map<string, bigint>();
  let before: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await fetchActivity(chainId, { actor: holder, kinds: RESERVE_DISCOVERY_KINDS, limit: PAGE, before });
    if (!res) return null;
    for (const e of res.events) {
      const id = borrowingIdOf(e.args);
      if (id !== null) seen.set(id.toString(), id);
    }
    if (!res.nextBefore) return { borrowingIds: [...seen.values()], truncated: false };
    before = res.nextBefore;
  }
  return { borrowingIds: [...seen.values()], truncated: true };
}

/** A borrowing's reserves for `holder` (payment, then collateral), read at
 *  one block; only the kinds with something reserved. Throws when a read
 *  fails. */
export async function readReserveRows(ctx: Ctx, borrowingId: bigint, holder: Address): Promise<ReserveRow[]> {
  const r = await readBorrowingReserve(ctx, borrowingId, holder);
  const use: ReserveUse =
    r.owner.toLowerCase() !== holder.toLowerCase() ? 'notHolder' : r.loans.length > 0 ? 'kept' : 'ended';
  const rows: ReserveRow[] = [];
  if (r.payment.amount > 0n) {
    rows.push({ borrowingId, kind: PAYMENT_RESERVE, asset: r.payment.asset, reserved: r.payment.amount, use, loans: r.loans });
  }
  if (r.collateral.amount > 0n) {
    rows.push({
      borrowingId,
      kind: COLLATERAL_RESERVE,
      asset: r.collateral.asset,
      reserved: r.collateral.amount,
      use,
      loans: r.loans,
    });
  }
  return rows;
}

/** Every borrowing reserve the connected wallet holds. `null` = the indexer
 *  could not list them. */
export function useMyExtendReserves() {
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const diamond = readChain.diamondAddress as Address;
  const q = useQuery({
    queryKey: ['extendReserve', readChain.chainId, 'mine', address?.toLowerCase()],
    enabled: Boolean(address) && Boolean(client),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: async (): Promise<UnusedReserves | null> => {
      if (!address || !client) return null;
      const found = await reserveBorrowingIds(readChain.chainId, address);
      if (!found) return null;
      const ctx: Ctx = { client: client as PublicClient, diamond };
      const rows: ReserveRow[] = [];
      const unread: bigint[] = [];
      await Promise.all(
        found.borrowingIds.map(async (id) => {
          try {
            rows.push(...(await readReserveRows(ctx, id, address as Address)));
          } catch {
            unread.push(id);
          }
        }),
      );
      const desc = (a: bigint, b: bigint) => (a === b ? 0 : a > b ? -1 : 1);
      rows.sort((a, b) => desc(a.borrowingId, b.borrowingId) || a.kind - b.kind);
      unread.sort(desc);
      return { rows, unread, truncated: found.truncated };
    },
  });
  return { ...q, data: freshData(q) };
}

/** Withdraw the whole of `account`'s unused reserve of `kind` for the
 *  borrowing, read live just before signing (a standing instruction or an
 *  extension may have drawn it since the card's read). Tier-1: the wallet is
 *  re-screened first. Returns the receipt's logs, for where the payment
 *  went, or `null` when nothing is left. */
export async function withdrawWholeReserve(opts: {
  client: PublicClient;
  diamond: Address;
  account: Address;
  borrowingId: bigint;
  kind: ReserveKind;
  write: (fn: string, args: readonly unknown[]) => Promise<{ receipt: { logs: readonly unknown[] } }>;
  screen: () => Promise<void>;
}): Promise<readonly unknown[] | null> {
  await opts.screen();
  const live = await readBorrowingReserve({ client: opts.client, diamond: opts.diamond }, opts.borrowingId, opts.account);
  const amount = opts.kind === PAYMENT_RESERVE ? live.payment.amount : live.collateral.amount;
  if (amount === 0n) return null;
  const { receipt } = await opts.write('withdrawBorrowingReserve', [opts.account, opts.borrowingId, opts.kind, amount]);
  return receipt.logs;
}

/**
 * What a reserve withdrawal released, read from the protocol's own
 * `BorrowingReserveWithdrawn` record in the receipt: the reserve is released
 * as free balance in the holder's own vault, never paid to a wallet. `null`
 * when the receipt carries no such record for this borrowing, kind and
 * account, so the caller says it could not tell rather than state a figure.
 */
export function reserveReleased(
  logs: readonly Log[],
  diamond: Address,
  borrowingId: bigint,
  kind: ReserveKind,
  account: Address,
): bigint | null {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: DIAMOND_ABI_VIEM, logs: [...own], eventName: 'BorrowingReserveWithdrawn', strict: false }) as unknown as {
    args: { borrowingId?: bigint; holder?: string; kind?: number; amount?: bigint };
  }[];
  const hits = events
    .map((e) => e.args)
    .filter(
      (a) =>
        a.borrowingId === borrowingId &&
        Number(a.kind) === Number(kind) &&
        String(a.holder).toLowerCase() === account.toLowerCase() &&
        typeof a.amount === 'bigint',
    );
  if (hits.length === 0) return null;
  return hits.reduce((t, a) => t + (a.amount as bigint), 0n);
}
