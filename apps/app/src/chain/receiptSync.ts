/**
 * Centralized own-receipt invalidation — the rail that carries the
 * "your own transaction reflects within a block" contract once the
 * per-block blanket stands down (RPC read-diet PR A, design §4.1.4).
 *
 * Three jobs, all ADDITIVE to the flows' existing surface-specific
 * invalidations (never a replacement):
 *
 *  1. FLOOR — after any confirmed write, invalidate the standard
 *     post-receipt set (own positions, claimables, vault, rewards/
 *     VPFI, approvals, activity, book) so no future flow can forget
 *     the roots every money movement touches. `claimInteractionRewards`
 *     and the VPFI vault actions are Diamond writes whose roots §4.1.2
 *     moves off the block-driven set, and ERC-20 approve/revoke goes
 *     through the token helpers — all of them land here.
 *
 *  2. CROSS-TAB BROADCAST — publish the invalidated roots on a
 *     BroadcastChannel (localStorage ping fallback) so every open tab
 *     of this origin applies the same invalidation the acting tab
 *     does. A submit from a second tab then still lands "within a
 *     block" in this one, with zero extra RPC (§4.1.4 rule 2).
 *
 *  3. SECOND RE-READ — a single invalidation right after
 *     `waitForTransactionReceipt` can refetch PRE-tx state from a
 *     public RPC that still serves the parent block. Schedule one
 *     delayed re-invalidation ~2× block time after the receipt so a
 *     lagging read reconciles without waiting out the 180s net. One
 *     shot, never a poll.
 */
import type { QueryClient } from '@tanstack/react-query';
import { bumpClaimVerdictEpoch } from '../data/claimVerdictCache';
import {
  applyAcceptancePinFrame,
  applyAcceptanceReadHint,
  parseAcceptancePinFrame,
  parseAcceptanceReadHintFrame,
  type AcceptancePinFrame,
  type AcceptanceReadHintFrame,
} from '../contracts/tosAcceptanceSync';
import { TOS_QUERY_ROOT } from '../contracts/tosGate';

/** Every root a confirmed own-write may have moved. Kept coarse on
 *  purpose: these refetch `refetchType: 'active'` only, so the cost is
 *  bounded to the queries actually mounted on the current page. */
export const RECEIPT_FLOOR_ROOTS: readonly string[] = [
  'myLoans',
  'myOffers',
  'activeOffers',
  // The open-offer count against the cap (#3242): an own post, cancel or
  // fill moves it, and a form at the cap re-enables posting on the re-read.
  'openOfferCount',
  'claimables',
  'vaultAssets',
  // The depository card's withdrawable figure and the protected account's
  // queue and settings: an own deposit, withdrawal, release or setting change
  // moves them, and the card re-enables its controls on the fresh read.
  'depository',
  'protectedAccount',
  'tokenBalance',
  'standingApprovals',
  'vpfi',
  'interactionRewards',
  // A past seller's interest claims (#1209): an own withdrawal empties the
  // balance, and an own repayment can pay a claim this wallet holds as a
  // past seller, in every tab.
  'sellerClaims',
  // A loan's automatic extension (#2814): an own limit change, deposit or
  // withdrawal moves them in every tab.
  'autoExtend',
  'extendReserve',
  // A shared top-up (#4534): an own set, change or clear moves it in every tab.
  'sharedTopUp',
  // The reserve's refill rule and what it did (#4534 step 3b).
  'reserveRefill',
  // The reward claim-horizon countdown (#1956 RL-3): a claim, a settlement or
  // an expiry changes which entry is soonest, and a card showing a deadline
  // for an entry just claimed is a stale claim (Codex #2489 r4). On the
  // floor, not in one caller: every money movement may retire an entry.
  'rewardExpiry',
  'activity',
  // Activity's participation-id leg (#1023): an own accept/initiate
  // seeds loan_participants, and the feed the receipt refreshes
  // filters against this set — refreshing one without the other lets
  // the new loan's actor-null companions slip the filter.
  'activityParticipantIds',
  'loan',
  'offer',
  'loanLive',
  'loanLiveStatus',
  'loanRisk',
  'positionOwners',
  // Borrower listing-hold probe (#1511): an own teardown (or any own
  // write that settles the loan) must flip the hold card promptly in
  // every tab.
  'saleListingHold',
  // Take-back-collateral ceiling (UX3-009, #2389 r1): an own repay,
  // top-up or withdrawal moves it, in every tab.
  'maxWithdrawable',
  // The lender exit chooser's sale verdict (#1841): an own listing,
  // cancel or sale changes it, in every tab.
  'saleExitVerdict',
  // A periodic-interest loan's current period (#2524, Codex #3030 r1): an
  // own repay moves what is owed and an own record starts the next period,
  // in every tab.
  'periodicInterest',
  // Risk-access page (#671/#728 port, Codex #1517 r1): tier / strict
  // writes need the delayed second read — a lagging public RPC can
  // serve the pre-write snapshot to the immediate refetch, and a user
  // re-clicking the apparently-unchanged tier would RESTART its
  // cooldown. Own-wallet state, cheap, active-only.
  'riskAccess',
  // Codex #1228 r1 — desk views: the flows' surface-specific desk
  // invalidations are LOCAL to the acting tab, so the cross-tab floor
  // must carry them or a second tab on Rate Desk misses an own fill
  // when the push rail is down. Cheap: indexer HTTP, active-only.
  'deskBook',
  'deskMarkets',
  'deskTape',
  'deskCandles',
  'deskHistory',
  'deskSignedBook',
  'deskAmendSource',
  // Codex #1228 r1 — the split ghost-strip no longer re-runs with each
  // activeOffers refetch (it keys on the cursor snapshot), so an
  // offer-ending own receipt must force the scan explicitly or the
  // just-ended row outlives the receipt refresh on the book.
  'bookGhostStrip',
  // Codex #1228 r2 — keeper permissions moved to signalAware, and the
  // settings/loan cards only invalidate the acting tab; the floor
  // carries them so a second Settings tab sees a confirmed toggle.
  'keeperConfig',
  'loanKeeperEnabled',
  // Codex #1228 r3 — the crossable band's post-write invalidation in
  // MatchBand is local to the acting tab; an own fill must refresh the
  // action gate in a second tab together with the book.
  'deskPreviewMatch',
  // Codex #1228 r3 — the pending cards read live chain state: the
  // refinance card's funding watch reads the allowance/balance, and a
  // sale listing cancelled in one tab must refresh the card a second
  // tab is showing.
  'loanSalePending',
  'refinancePending',
];

/** Roots whose writes PATCH the cache with the mined value instead of
 *  refetching (public RPCs serve pre-tx state for seconds — the
 *  LiveChainSync exclusion doctrine). The ACTING tab must not
 *  invalidate these right after its own receipt or the refetch races
 *  the patch and bounces the checkbox (Codex #1228 r2). Other tabs
 *  hold no patch, so the broadcast still carries them — a receiving
 *  tab's 5s second re-read reconciles any RPC lag. */
export const PATCHED_ROOTS: ReadonlySet<string> = new Set([
  'vpfi',
  'loanKeeperEnabled',
]);

/** ~2× Base/OP block time. The second re-read exists for public RPCs
 *  that serve the parent block for a few seconds after the receipt —
 *  by two block times the read layer has caught up everywhere we've
 *  measured (#RPC-diet live notes). Exported for flows that must hold
 *  their controls LOCKED through this window (risk-access tier writes,
 *  Codex #1517 r7 — re-enabling on the immediate refetch lets a click
 *  against the same lagging RPC re-submit and restart a cooldown). */
export const SECOND_READ_DELAY_MS = 5_000;

const CHANNEL_NAME = 'vaipakam-receipt-sync-v1';
const STORAGE_PING_KEY = 'vaipakam-receipt-sync-ping-v1';

interface ReceiptFrame {
  roots: string[];
}

let channel: BroadcastChannel | null = null;
function getChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) channel = new BroadcastChannel(CHANNEL_NAME);
  return channel;
}

function invalidateRoots(queryClient: QueryClient, roots: readonly string[]) {
  const set = new Set(roots);
  void queryClient.invalidateQueries({
    refetchType: 'active',
    predicate: (q) => typeof q.queryKey[0] === 'string' && set.has(q.queryKey[0]),
  });
}

/**
 * Invalidate `roots` here AND in every other tab of this origin, then
 * schedule the one-shot second re-read locally. Call AFTER the receipt
 * confirms success. Flows keep their own surface-specific
 * invalidations on top — the union is what the acting tab sees, and
 * the broadcast carries the same union when the caller routes its
 * extra roots through `extraRoots`.
 */
export function publishReceiptInvalidation(
  queryClient: QueryClient,
  extraRoots: readonly string[] = [],
): void {
  const roots = [...new Set([...RECEIPT_FLOOR_ROOTS, ...extraRoots])];
  // RPC read-diet PR C (§4.2.3): an own write may have claimed/burned/
  // moved a position NFT — every memoized claim verdict is suspect, so
  // clear the memo before the claimables refetch this floor triggers.
  bumpClaimVerdictEpoch();
  // Acting tab, IMMEDIATE pass: skip the patched roots — their flows
  // may have just written the mined value into the cache, and an
  // immediate refetch from a lagging RPC would overwrite it (Codex
  // #1228 r2). The DELAYED pass includes them (Codex #1228 r3): not
  // every write to these roots patches (VPFI vault deposit/withdraw
  // only invalidates), and by ~2 block times the read layer serves
  // post-tx state — so the re-read reconciles the unpatched flows
  // without racing a fresh patch.
  const immediateRoots = roots.filter((r) => !PATCHED_ROOTS.has(r));
  invalidateRoots(queryClient, immediateRoots);
  setTimeout(() => invalidateRoots(queryClient, roots), SECOND_READ_DELAY_MS);

  const frame: ReceiptFrame = { roots };
  const ch = getChannel();
  if (ch) {
    try {
      ch.postMessage(frame);
      return; // delivered — the storage ping would double-deliver
    } catch {
      /* channel closed — fall through to the storage ping */
    }
  }
  // Fallback ONLY when BroadcastChannel is unavailable/failed: tabs of
  // the same browser share BC support, so writing both would hand
  // every receiver two immediate invalidations + two delayed re-reads
  // per receipt (Codex #1228 r2).
  try {
    // Storage events fire only in OTHER tabs; the value must change
    // each time or repeat writes are swallowed.
    localStorage.setItem(
      STORAGE_PING_KEY,
      JSON.stringify({ ...frame, at: Date.now() }),
    );
  } catch {
    /* storage unavailable (private mode) — nothing else to try */
  }
}

/**
 * Publish a mined Terms acceptance to every other tab (#2001). Same
 * rail, same transport fallback as the invalidation frames, but a
 * different KIND of message: it carries the acceptance pin itself, not
 * roots to refetch — a receiving tab refetching against its own
 * lagging RPC would read `false` with no pin to correct it, which is
 * why this is not simply a root in `RECEIPT_FLOOR_ROOTS` (the issue
 * records that rejection). The acting tab has already applied its own
 * pin and cache write; this frame is for everyone else, and both
 * transports self-exclude the sender.
 */
export function publishAcceptancePin(
  frame: AcceptancePinFrame | AcceptanceReadHintFrame,
): void {
  // The pin frame FIRST, then a legacy roots frame naming the Terms
  // query root (#2004 round 25 P2). A tab still running the PREVIOUS
  // build ignores the pin frame by design (no `roots` array), and the
  // receipt floor deliberately omits this root — so during a rolling
  // deployment an old tab heard nothing and held its enabled Accept
  // prompt until its own poll. The roots frame is a plain
  // invalidation every build understands. The ORDER carries the
  // safety: the rail delivers in order, so a new-build tab applies
  // the pin before the invalidation's refetch can land — never the
  // bare-invalidation race the issue rejected — while an old tab
  // simply re-reads the chain, the best a build without pins can do.
  // `legacyTermsHint` marks the frame for NEW receivers to IGNORE
  // (round 32 P2): a current tab already handles the pin frame, which
  // schedules its own immediate and delayed reads — letting this
  // compatibility frame fall through the ordinary roots path stacked
  // a further immediate-plus-delayed pair on top, up to four Terms
  // fetches per acceptance per tab. Old receivers check only that
  // `roots` is an array and ignore unknown fields, so the marker is
  // invisible to exactly the builds the hint exists for.
  const legacyHint = { roots: [TOS_QUERY_ROOT], legacyTermsHint: true };
  const ch = getChannel();
  if (ch) {
    try {
      ch.postMessage(frame);
      ch.postMessage(legacyHint);
      return; // delivered — the storage ping would double-deliver
    } catch {
      /* channel closed — fall through to the storage ping */
    }
  }
  try {
    localStorage.setItem(STORAGE_PING_KEY, JSON.stringify(frame));
    // Removed IMMEDIATELY after dispatch (#2004 review round 1 P2):
    // unlike the roots frame, this one carries the wallet address, and
    // a lingering copy is per-wallet data in browser storage that the
    // Data Rights export would disclose while its note says the
    // address appears only where the user saved settings. Each storage
    // MUTATION delivers its own event with its own value snapshot, so
    // other tabs still receive the set (the removal's null `newValue`
    // is ignored by every receiver) — and clearing the key also means
    // the next write always differs, so repeat pings are never
    // swallowed by the value-must-change rule.
    localStorage.removeItem(STORAGE_PING_KEY);
    // The legacy hint takes the same mutation-per-message path; it
    // carries no wallet address, but clearing keeps the
    // value-must-change rule satisfied for whatever writes next.
    localStorage.setItem(
      STORAGE_PING_KEY,
      JSON.stringify({ ...legacyHint, at: Date.now() }),
    );
    localStorage.removeItem(STORAGE_PING_KEY);
  } catch {
    /* storage unavailable (private mode) — nothing else to try */
  }
}

/** The shared QueryClient, registered by the app-shell listener so
 *  plain async helpers with no hook context (the ERC-20 approval
 *  helpers) can publish through the same rail. */
let sharedClient: QueryClient | null = null;

/**
 * For non-hook write helpers (ERC-20 approve/revoke, Permit2 setup):
 * publish through the registered shared QueryClient. No-op before the
 * shell mounts — every real approval happens long after.
 */
export function publishReceiptInvalidationGlobal(
  extraRoots: readonly string[] = [],
): void {
  if (sharedClient) publishReceiptInvalidation(sharedClient, extraRoots);
}

/**
 * Receiver side — call once from the app shell with the shared
 * QueryClient. Applies invalidations published by OTHER tabs
 * (BroadcastChannel messages self-exclude the sender; storage events
 * only ever fire cross-tab). The second re-read runs here too: this
 * tab's RPC lag is independent of the acting tab's.
 */
export function listenForReceiptInvalidations(
  queryClient: QueryClient,
): () => void {
  sharedClient = queryClient;
  const apply = (data: unknown) => {
    // The rail carries two frame kinds. The acceptance pin is checked
    // first because it is the one with a discriminator; the legacy
    // invalidation frame is shaped only by its `roots` array, and a
    // pin frame has none — so an OLD tab receiving a pin frame falls
    // through its own array check and ignores it, which is what keeps
    // mixed-version tabs safe during a deploy.
    const pin = parseAcceptancePinFrame(data);
    if (pin) {
      applyAcceptancePinFrame(queryClient, pin);
      return;
    }
    // The non-adoptable read hint (round 35 P1): an acceptance whose
    // anchor crossed a clock discontinuity is announced without a
    // window — receivers only read.
    const hint = parseAcceptanceReadHintFrame(data);
    if (hint) {
      applyAcceptanceReadHint(queryClient, hint);
      return;
    }
    // The legacy Terms hint is for PREVIOUS builds only (round 32
    // P2): this build's pin handler above already scheduled the
    // authoritative reads, and applying the hint too stacked a second
    // immediate-plus-delayed pair — and could cancel/restart the
    // first fetch — for nothing.
    if ((data as { legacyTermsHint?: unknown } | null)?.legacyTermsHint) return;
    const frame = data as ReceiptFrame | null;
    if (!frame || !Array.isArray(frame.roots)) return;
    const roots = frame.roots.filter((r): r is string => typeof r === 'string');
    if (roots.length === 0) return;
    // Same PR C memo clear as the acting tab: the broadcast means an
    // own write confirmed somewhere on this origin.
    bumpClaimVerdictEpoch();
    invalidateRoots(queryClient, roots);
    setTimeout(() => invalidateRoots(queryClient, roots), SECOND_READ_DELAY_MS);
  };

  const ch = getChannel();
  const onMessage = (ev: MessageEvent) => apply(ev.data);
  ch?.addEventListener('message', onMessage);

  const onStorage = (ev: StorageEvent) => {
    if (ev.key !== STORAGE_PING_KEY || !ev.newValue) return;
    try {
      apply(JSON.parse(ev.newValue));
    } catch {
      /* malformed ping — ignore */
    }
  };
  window.addEventListener('storage', onStorage);

  // Round 27 P2: a tab that was BOOTING when an acceptance broadcast
  // went out had no listener yet — BroadcastChannel does not queue for
  // future subscribers, and the storage fallback is skipped when the
  // channel delivers (and clears its value immediately regardless). If
  // that tab's INITIAL Terms read then hit a lagging RPC, its cached
  // refusal stood until the 60-second poll. One delayed re-read at
  // listener start covers the gap: by the lag-window delay the read
  // layer serves the acceptance the missed frame was announcing.
  // Active-only, once per tab boot — a frame is an optimization, the
  // read is the truth.
  //
  // The second invalidation is chained ONLY when the first actually
  // coalesced with an in-flight fetch (round 28 P2, narrowed by round
  // 31 P2): with the INITIAL fetch still running and no cached data,
  // an invalidation joins that same request — TanStack returns the
  // in-flight promise — so a slow first read issued BEFORE the
  // acceptance would have satisfied the "re-read" with
  // pre-acceptance data; awaiting the joined invalidation and then
  // issuing a second gives a genuinely distinct read. But on the
  // NORMAL boot, where the initial fetch finished inside the delay,
  // an unconditional chain forced two full refetches — invalidation
  // does not consult staleTime — costing six RPC calls where one
  // recheck was intended. Whether anything is in flight is sampled
  // immediately before the first invalidation, which is what decides
  // whether that invalidation could have coalesced at all.
  const bootRecheck = setTimeout(() => {
    const termsPredicate = (q: { queryKey: readonly unknown[] }) =>
      q.queryKey[0] === TOS_QUERY_ROOT;
    const termsOnly = { refetchType: 'active' as const, predicate: termsPredicate };
    // Only a DATA-LESS in-flight fetch coalesces (round 32 P2 —
    // TanStack v5 joins the running promise only when `state.data` is
    // undefined; with cached data, invalidation's default
    // cancelRefetch restarts the fetch instead, and an unconditional
    // chain would re-create the six-request overhead whenever a
    // background refetch happened to overlap this timer).
    const wasInFlight = queryClient
      .getQueryCache()
      .findAll({ predicate: termsPredicate })
      .some((q) => q.state.fetchStatus === 'fetching' && q.state.data === undefined);
    void queryClient
      .invalidateQueries(termsOnly)
      .then(() => (wasInFlight ? queryClient.invalidateQueries(termsOnly) : undefined))
      .catch(() => {
        /* refetch failures surface through the queries themselves */
      });
  }, SECOND_READ_DELAY_MS);

  return () => {
    clearTimeout(bootRecheck);
    ch?.removeEventListener('message', onMessage);
    window.removeEventListener('storage', onStorage);
  };
}
