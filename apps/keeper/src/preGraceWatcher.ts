/**
 * apps/keeper — T-092-C (#532) pre-grace notification pass.
 *
 * Closes the "auto-refinance is best-effort, not a guarantee" UX
 * gap. Per cron tick, per chain:
 *
 *   1. Walk active loans via `MetricsFacet.getActiveLoansPaginated`.
 *   2. For each loan, read `AutoLifecycleFacet.getAutoRefinanceCaps`.
 *      Skip if disabled (borrower hasn't opted in → no warning
 *      expected).
 *   3. Read `LoanFacet.getLoanDetails` for `status` and the borrower
 *      token, and `LoanClockFacet.getDueWindow` (#4424) for the
 *      EFFECTIVE due date and the term-scaled lead. Skip non-Active
 *      loans.
 *   4. The pause log is read once per chain: a log that does not read
 *      skips the chain this tick, and a pause in force holds every
 *      warning, since the dates are still moving. The warning window
 *      is the contract's (#4425): it opens where the repayment steps
 *      open, a third of the lead before the due date (24 hours on
 *      loans of 6 days or more, 4 hours on a 1-day loan), and ends at
 *      the due date (the separate default flow handles a loan past
 *      it). The keeper computes no due date or window of its own.
 *   5. Resolve the borrower-NFT owner via `ERC721.ownerOf`.
 *      Look up their subscription in the `user_thresholds` table —
 *      same row the HF watcher uses. If they haven't subscribed,
 *      skip (no channel to send on).
 *   6. Check the `pre_grace_notify_state` dedupe — if we warned in
 *      the last `THROTTLE_SECONDS`, skip.
 *   7. Send the warning via Telegram + Push, then stamp the dedupe.
 *
 * #4425 — the same run, armed by AUTOMATION_NOTICE_ENABLED, also tells the
 * borrower-position holder of every loan with an automatic plan when an
 * automatic step has not run (`automationNotice.ts`): at the repayment
 * opening for a pending continuation, and at the due date when nothing ran.
 *
 * One reminder per borrowing (Raaj 2026-12-20). A loan that counts in a
 * borrowing (`BorrowingFacet.borrowingOf`) is not warned alone: when the
 * borrowing's earliest part enters the window, one reminder lists every part
 * set to auto-refinance with the hours left to its own due date, and counts
 * the parts it does not list. The rule is `planPreGraceNotices`
 * (`preGraceGroups.ts`); a failed borrowing read falls back to the
 * single-loan warning, never to silence.
 *
 * No offer in the book silences the warning (#2761). This pass used to skip
 * a loan when any lender offer loosely matched its asset pair and principal,
 * ignoring expiry, duration, remaining capacity, rate and collateral terms,
 * so anyone could suppress a borrower's warning by posting one offer that
 * would never fill. Deciding viability properly is `previewMatch` per loan,
 * which still races the offer book. A warning the borrower did not need
 * costs them little; a missed one can cost them the collateral. So every
 * opted-in loan inside the window is warned, whatever the book holds.
 *
 * Gated only on the watcher being enabled (`env.DB` present + at
 * least one chain with a Diamond). Unlike the liquidator + matcher
 * + auto-extend passes, this one doesn't require a signing key — it
 * only reads + dispatches notifications.
 *
 * Why a separate pass and not folded into `runWatcher`?
 *
 *   The HF watcher already iterates the user's active loans via
 *   `getUserActiveLoans` (subscribed-user subset). The pre-grace
 *   watcher's job is different in two ways:
 *
 *     (a) It cares about ALL active loans on the chain, not just
 *         subscribed users — auto-refinance caps can be set on any
 *         loan, by any borrower, regardless of whether they've
 *         subscribed for HF alerts. (However, we DO use the
 *         subscription table for the dispatch channel; a borrower
 *         who hasn't subscribed gets no warning. Future
 *         enhancement: auto-subscribe on cap-set.)
 *
 *     (b) The trigger is time-to-grace, not HF-band transition.
 *         Mixing the two would muddy `notify_state.last_band`
 *         hysteresis logic.
 *
 *   Splitting keeps each pass's invariant simple.
 */

import {
  type Abi,
  type Address,
  type PublicClient,
} from 'viem';
import {
  AutoLifecycleSettingsFacetABI,
  LoanClockFacetABI,
  BorrowingFacetABI,
  LoanFacetABI,
  MetricsFacetABI,
} from '@vaipakam/contracts/abis';
import type { ChainConfig, Env } from './env';
import { getChainConfigs } from './env';
import { listThresholdsForChain, type UserThresholds } from './db';
import {
  getPreGraceNotifyState,
  putPreGraceNotifyState,
} from './db';
import { chunkedRead } from './batchRead';
import {
  automationNoticesOnce,
  d1DueNoticeStore,
  describeDueNoticeReport,
  dueWindowFrom,
  notifyDue,
  repaymentStepsOpenAt,
} from './automationNotice';
import { stillSo, type SaidOfLoan } from './dueNoticeState';
import { passWouldRun, resolveKeeperAccount, subStepArmed } from './keeper';
import { AlertDelivery, delivered } from './alertDelivery';
// #1722, #4889 — the warning's wording lives once, in the shared renderer
// the agent (chat) and the alert seam (Push) both use.
import type { TelegramAlert } from '@vaipakam/lib/telegramAlerts/message';
import { planPreGraceNotices, type DueLoan, type PreGraceNotice } from './preGraceGroups';
import { describeFailure, redactedError } from '@vaipakam/lib/errorDescription';
import { pauseInForceAt, readPauseLog, type PauseLog } from '@vaipakam/lib/loanClock';
import { positionHolderCalls, positionHolderFrom, positionNftForDiamond } from './positionNft';
import { readClient } from './providers';

const METRICS_ABI: Abi = MetricsFacetABI as Abi;
/** #3410 — the caps readers live on the settings facet. */
const AUTO_LIFECYCLE_ABI: Abi = AutoLifecycleSettingsFacetABI as Abi;
const LOAN_ABI: Abi = LoanFacetABI as Abi;
/** #4425 — the due window the contract states for a loan (#4424). */
const CLOCK_ABI: Abi = LoanClockFacetABI as Abi;
const BORROWING_ABI: Abi = BorrowingFacetABI as Abi;

const SCAN_PAGE = 200n;

/** Dedupe throttle — don't re-warn the same loan within this window. On
 *  loans of 6 days or more the warning window is 24 hours, so the borrower
 *  gets at most 2 reminders before the due date; on shorter loans, one. The
 *  automatic-step notices (#4425) have their own once-only record, so this
 *  throttle never holds the due-date notice back. */
const THROTTLE_SECONDS = 12 * 60 * 60;

interface RefinanceCaps {
  enabled: boolean;
  maxRateBps: bigint;
  maxNewExpiry: bigint;
  setter: Address;
}

interface LoanDetails {
  status: number;
  borrowerTokenId: bigint;
}

export async function runPreGraceWatcher(env: Env): Promise<void> {
  if (!env.DB) {
    console.log('[keeper] preGraceWatcher skipped: DB not bound');
    return;
  }
  const chains = getChainConfigs(env);
  const alerts = new AlertDelivery(env);
  // #4425 — the automatic-step notices ride this run, on their own flag.
  const notices = subStepArmed(env, 'preGraceWatcher', 'automation notices', 'AUTOMATION_NOTICE_ENABLED');
  for (const chain of chains) {
    try {
      await watchChain(env, chain, alerts, notices);
    } catch (err) {
      console.error(
        `[keeper] preGraceWatcher chain=${chain.id} failed:`,
        redactedError(err),
      );
    }
  }
  alerts.disclose('preGraceWatcher');
}

async function watchChain(env: Env, chain: ChainConfig, alerts: AlertDelivery, notices: boolean): Promise<void> {
  if (!chain.diamond) return;
  const publicClient = readClient(chain.providers);
  const diamond = chain.diamond as Address;

  // Every read a message is assembled from is made at this one block: the
  // loan list, the plans, the due dates and the holders agree with each other.
  let blockNumber: bigint;
  // Enumerate active loans on this chain.
  let total: bigint;
  try {
    blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 });
    total = (await publicClient.readContract({
      address: diamond,
      abi: METRICS_ABI,
      functionName: 'getActiveLoansCount',
      blockNumber,
    })) as bigint;
  } catch (err) {
    console.warn(
      `[keeper] preGraceWatcher count failed chain=${chain.id}: ${redactedError(err, { stack: false }).slice(0, 200)}`,
    );
    return;
  }
  if (total === 0n) return;

  const loanIds: bigint[] = [];
  for (let cursor = 0n; cursor < total; cursor += SCAN_PAGE) {
    const limit =
      cursor + SCAN_PAGE > total ? total - cursor : SCAN_PAGE;
    try {
      const page = (await publicClient.readContract({
        address: diamond,
        abi: METRICS_ABI,
        functionName: 'getActiveLoansPaginated',
        args: [cursor, limit],
        blockNumber,
      })) as bigint[];
      loanIds.push(...page);
    } catch (err) {
      console.warn(
        `[keeper] preGraceWatcher page failed chain=${chain.id}: ${redactedError(err, { stack: false }).slice(0, 200)}`,
      );
      return;
    }
  }

  // Pre-fetch the subscription map so we don't hit D1 once per loan.
  // `listThresholdsForChain` returns one row per (wallet, chain_id);
  // we re-key by wallet for O(1) lookup.
  const subs = await listThresholdsForChain(env.DB!, chain.id);
  const subsByWallet = new Map(
    subs.map((s) => [s.wallet.toLowerCase(), s]),
  );

  const nowSec = Math.floor(Date.now() / 1000);

  // #2808 — the warning names the time left to the EFFECTIVE due date on the
  // loan clock (#668 / #935): the original one moved later by the paused
  // time since the loan's start. One pause-log read serves every loan on the
  // chain. When it does not read, no loan's due date is known, so the chain
  // is skipped this tick and says why; while a pause is in force the dates
  // are still moving, so warnings are held until it ends, as the indexer's
  // and the agent's reminders are.
  let pauseLog: PauseLog;
  try {
    pauseLog = await readPauseLog({ client: publicClient, diamond, blockNumber });
  } catch (err) {
    console.warn(
      `[keeper] preGraceWatcher skipped chain=${chain.id}: pause log unread, so no due date is known: ${describeFailure(err)}`,
    );
    return;
  }
  if (pauseInForceAt(pauseLog, BigInt(nowSec))) {
    console.log(
      `[keeper] preGraceWatcher held chain=${chain.id}: the protocol is paused, so every due date is still moving`,
    );
    return;
  }

  // BATCHED IN THREE STAGES, not three sequential reads per loan (#1896).
  //
  // This loop used to call `getAutoRefinanceCaps`, then `getLoanDetails`, then
  // `ownerOf` one loan at a time — 150 subrequests per chain for a 50-loan book,
  // 450 across the fixture's three chains, against a 50-per-invocation ceiling.
  // The #1945 harness's per-selector attribution showed this pass at 612 calls
  // per tick with ZERO of them on a transaction path: unlike the liquidator or
  // the matcher, every single call here is book scan, which is the case
  // batching actually fixes.
  //
  // The stages are sequential because each one's input is the previous one's
  // survivors — reading loan details for a loan whose caps are disabled would
  // trade the saved round-trips back for wasted ones. Within a stage the reads
  // are one `aggregate3` per `READ_CHUNK`. Per-loan failure isolation is
  // preserved: `batchedRead` returns one entry per contract, so a loan whose
  // read reverted is warned about and skipped exactly as its own `catch` did.
  const capsResults = await chunkedRead(
    publicClient,
    loanIds,
    (loanIdBig) => ({
      address: diamond,
      abi: AUTO_LIFECYCLE_ABI,
      functionName: 'getAutoRefinanceCaps' as const,
      args: [loanIdBig] as const,
    }),
    `${chain.id} getAutoRefinanceCaps`,
    blockNumber,
  );

  const optedIn: bigint[] = [];
  const capsUnread: bigint[] = [];
  loanIds.forEach((loanIdBig, i) => {
    const r = capsResults[i];
    if (!r || r.status !== 'success') {
      capsUnread.push(loanIdBig);
      console.warn(
        `[keeper] preGraceWatcher caps loan=${loanIdBig} chain=${chain.id}: ${String(
          r?.error ?? 'no result',
        ).slice(0, 200)}`,
      );
      return;
    }
    // No opt-in → no warning expected.
    if ((r.result as RefinanceCaps).enabled) optedIn.push(loanIdBig);
  });
  if (optedIn.length > 0) {
    await warnChain(env, chain, alerts, publicClient, diamond, blockNumber, optedIn, subsByWallet, nowSec);
  }

  // #4425 — the automatic-step notices, on the same loan list and after the
  // same pause check. The refinance caps were read above for every loan.
  if (notices) {
    // The extension is previewed as the address the keeper's extension pass
    // signs from, so the notice tells the refusals an automated run meets
    // (Codex #4449). With no usable key that pass is not running at all.
    const signer = resolveKeeperAccount(env.KEEPER_PRIVATE_KEY ?? '');
    const extendCaller = 'account' in signer ? signer.account.address : undefined;
    const report = await automationNoticesOnce(chain.id, diamond, {
      client: publicClient,
      blockNumber,
      loanIds,
      refinanceOn: new Set(optedIn),
      refinanceUnread: new Set(capsUnread),
      extendCaller: extendCaller ?? diamond,
      running: {
        extend: extendCaller !== undefined && passWouldRun(env, 'AUTO_EXTEND_ENABLED'),
        repay: passWouldRun(env, 'STANDING_PAYMENTS_ENABLED'),
      },
      subsByWallet,
      store: d1DueNoticeStore(env.KEEPER_DB),
      notify: notifyDue(alerts, chain, subsByWallet),
      nowSec,
    });
    console.log(describeDueNoticeReport(report));
  }
}

/**
 * The pre-grace warning for the loans with auto-refinance caps on. The window
 * opens where the contract's due window opens the repayment steps (#4424,
 * #4425): a third of the term-scaled lead before the effective due date, so
 * 24 hours on loans of 6 days or more and 4 hours on a 1-day loan. The due
 * date is the contract's (`getDueWindow`), not rebuilt here.
 */
async function warnChain(
  env: Env,
  chain: ChainConfig,
  alerts: AlertDelivery,
  publicClient: PublicClient,
  diamond: Address,
  blockNumber: bigint,
  optedIn: readonly bigint[],
  subsByWallet: Map<string, UserThresholds>,
  nowSec: number,
): Promise<void> {
  const detailResults = await chunkedRead(
    publicClient,
    optedIn.flatMap((loanIdBig) => [
      { address: diamond, abi: LOAN_ABI, functionName: 'getLoanDetails' as const, args: [loanIdBig] as const },
      { address: diamond, abi: CLOCK_ABI, functionName: 'getDueWindow' as const, args: [loanIdBig] as const },
    ]),
    (call) => call,
    `${chain.id} getLoanDetails+getDueWindow`,
    blockNumber,
  );

  const due: { loanId: bigint; loan: LoanDetails; endTime: number }[] = [];
  // Every opted-in active loan still before its due date, inside the window
  // or not: a borrowing reminder lists its later parts too.
  const endTimeOf = new Map<bigint, number>();
  // Active loans already past their due date (in grace or beyond): a
  // borrowing reminder says how many of its parts are, never folds them into
  // "not listed" (Codex #4744 r1).
  const pastDue = new Set<bigint>();
  // Loans whose details were read, whatever they said: a borrowing's other
  // parts are read only when absent here.
  const detailsRead = new Set<bigint>();
  optedIn.forEach((loanIdBig, i) => {
    const r = detailResults[2 * i];
    const w = detailResults[2 * i + 1];
    // The due window refuses a loan that is not Active, so a closed loan's
    // refusal is not a failed read.
    if (r?.status === 'success' && (r.result as LoanDetails).status !== 0) {
      detailsRead.add(loanIdBig);
      return;
    }
    if (!r || r.status !== 'success' || !w || w.status !== 'success') {
      const bad = !r || r.status !== 'success' ? r : w;
      console.warn(
        `[keeper] preGraceWatcher details loan=${loanIdBig} chain=${chain.id}: ${String(
          bad?.error ?? 'no result',
        ).slice(0, 200)}`,
      );
      return;
    }
    detailsRead.add(loanIdBig);
    const loan = r.result as LoanDetails;
    const window = dueWindowFrom(w.result as readonly bigint[]);
    const endTime = Number(window.maturity);
    if (endTime <= nowSec) {
      pastDue.add(loanIdBig); // already past its due date
      return;
    }
    endTimeOf.set(loanIdBig, endTime);
    if (BigInt(nowSec) < repaymentStepsOpenAt(window)) return; // too early
    due.push({ loanId: loanIdBig, loan, endTime });
  });
  if (due.length === 0) return;

  // Resolve the LIVE borrower-position holders on the chain's position-NFT
  // surface (#3205): the owner and whether the token was retired, both in the
  // same batch. The shared rule (`positionHolderCalls` + `positionHolderFrom`)
  // decides; a retired token has no holder (#3318 r2).
  const surface = positionNftForDiamond(diamond);
  const holderCalls = due.map((d) => positionHolderCalls(surface, d.loan.borrowerTokenId));
  const flat = holderCalls.flatMap((c) => [c.owner, c.retired]);
  const flatResults = await chunkedRead(publicClient, flat, (call) => call, `${chain.id} holder`, blockNumber);
  const ownerResults: { status: 'success' | 'failure'; result?: unknown; error?: unknown }[] = [];
  for (let i = 0; i < holderCalls.length; i += 1) {
    const owner = flatResults[2 * i];
    const retired = flatResults[2 * i + 1];
    if (!owner || owner.status !== 'success' || !retired || retired.status !== 'success') {
      ownerResults.push({ status: 'failure', error: owner?.status !== 'success' ? owner?.error : retired?.error });
      continue;
    }
    const holder = positionHolderFrom(owner.result as Address, retired.result as boolean);
    ownerResults.push(
      holder === 'gone' ? { status: 'failure', error: 'position retired: no live holder' } : { status: 'success', result: holder },
    );
  }

  const dueLoans: DueLoan[] = [];
  for (let i = 0; i < due.length; i += 1) {
    const r = ownerResults[i];
    if (!r || r.status !== 'success') {
      console.warn(
        `[keeper] preGraceWatcher owner loan=${due[i].loanId} chain=${chain.id}: ${String(
          r?.error ?? 'no result',
        ).slice(0, 200)}`,
      );
      continue;
    }
    dueLoans.push({ loanId: due[i].loanId, holder: r.result as Address, endTime: due[i].endTime });
  }
  if (dueLoans.length === 0) return;

  // Which borrowing each due loan counts in, then each such borrowing's parts.
  // A read that fails leaves the loan out of the maps, and the plan warns it
  // on its own (a Diamond without BorrowingFacet answers every loan that way).
  const borrowingOf = new Map<bigint, bigint>();
  const ofResults = await chunkedRead(
    publicClient,
    dueLoans,
    (d) => ({
      address: diamond,
      abi: BORROWING_ABI,
      functionName: 'borrowingOf' as const,
      args: [d.loanId] as const,
    }),
    `${chain.id} borrowingOf`,
    blockNumber,
  );
  dueLoans.forEach((d, i) => {
    const r = ofResults[i];
    if (r && r.status === 'success') borrowingOf.set(d.loanId, r.result as bigint);
  });
  const borrowingIds = [...new Set([...borrowingOf.values()].filter((b) => b !== 0n))];
  const borrowingLoans = new Map<bigint, readonly bigint[]>();
  if (borrowingIds.length > 0) {
    const loansResults = await chunkedRead(
      publicClient,
      borrowingIds,
      (b) => ({
        address: diamond,
        abi: BORROWING_ABI,
        functionName: 'getBorrowingLoans' as const,
        args: [b] as const,
      }),
      `${chain.id} getBorrowingLoans`,
      blockNumber,
    );
    borrowingIds.forEach((b, i) => {
      const r = loansResults[i];
      if (r && r.status === 'success') borrowingLoans.set(b, r.result as readonly bigint[]);
      else {
        console.warn(
          `[keeper] preGraceWatcher borrowing=${b} chain=${chain.id} parts unread, warning its due loans one by one: ${String(
            r?.error ?? 'no result',
          ).slice(0, 200)}`,
        );
      }
    });
  }

  // A borrowing's parts that are not set to auto-refinance were never read
  // above. Read their due windows so a part already past its due date is
  // counted as such. The window refuses a loan that is not Active, so a closed
  // part, like one not read, is never counted as past due.
  const otherParts = [...new Set([...borrowingLoans.values()].flat())].filter((id) => !detailsRead.has(id));
  if (otherParts.length > 0) {
    const otherResults = await chunkedRead(
      publicClient,
      otherParts,
      (loanIdBig) => ({
        address: diamond,
        abi: CLOCK_ABI,
        functionName: 'getDueWindow' as const,
        args: [loanIdBig] as const,
      }),
      `${chain.id} borrowing parts getDueWindow`,
      blockNumber,
    );
    otherParts.forEach((loanIdBig, i) => {
      const r = otherResults[i];
      if (!r || r.status !== 'success') return;
      const window = dueWindowFrom(r.result as readonly bigint[]);
      if (Number(window.maturity) <= nowSec) pastDue.add(loanIdBig);
    });
  }

  const tokenOf = new Map(due.map((d) => [d.loanId, d.loan.borrowerTokenId]));
  const notices = planPreGraceNotices({ due: dueLoans, borrowingOf, borrowingLoans, endTimeOf, pastDue });

  // The dispatch tail stays serial: it writes D1 and sends messages, so it is
  // not a read to batch, and it runs only for reminders that survived every
  // filter.
  for (const notice of notices) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await notify(env, alerts, chain, notice, subsByWallet, nowSec, () => stillSo(publicClient, diamond, saidOf(notice, tokenOf), [], `${chain.id} pre-grace`));
    } catch (err) {
      const what = notice.kind === 'loan' ? `loan=${notice.loanId}` : `borrowing=${notice.borrowingId}`;
      console.warn(
        `[keeper] preGraceWatcher ${what} chain=${chain.id}: ${redactedError(err, { stack: false }).slice(0, 200)}`,
      );
    }
  }
}

/** What a warning says, for the last check before it goes. Every loan it lists
 *  is set to auto-refinance; in a borrowing's reminder each also counts in
 *  that borrowing, which holds only while its owner has the position. */
function saidOf(notice: PreGraceNotice, tokenOf: ReadonlyMap<bigint, bigint>): SaidOfLoan[] {
  const said = (loanId: bigint, endTime: number): SaidOfLoan => {
    const borrowerTokenId = tokenOf.get(loanId);
    return {
      loanId,
      maturity: BigInt(endTime),
      refinance: true,
      recipient: borrowerTokenId === undefined ? undefined : { borrowerTokenId, holder: notice.holder },
    };
  };
  if (notice.kind === 'loan') return [said(notice.loanId, notice.endTime)];
  return notice.parts.map((p) => ({ ...said(p.loanId, p.endTime), borrowingId: notice.borrowingId }));
}

/** Whole hours from `nowSec` to `endTime`, never negative. */
function hoursTo(endTime: number, nowSec: number): number {
  return Math.max(0, Math.floor((endTime - nowSec) / 3600));
}

/**
 * Dedupe-check, format and dispatch one reminder that has already cleared
 * every on-chain filter: a single loan's warning, or a borrowing's.
 * `holds` reads the chain once more, last thing before the message goes: when
 * what it says is no longer so, or could not be read, it is neither sent nor
 * stamped.
 *
 * The throttle is kept per loan. A borrowing reminder goes when any of its
 * parts inside the window is past its throttle, and stamps every such part,
 * so the parts in one window share one message and a part whose window opens
 * later gets its own.
 */
export async function notify(
  env: Pick<Env, 'DB'>,
  alerts: Pick<AlertDelivery, 'deliver'>,
  chain: ChainConfig,
  notice: PreGraceNotice,
  subsByWallet: Map<string, UserThresholds>,
  nowSec: number,
  holds: () => Promise<boolean>,
): Promise<void> {
  const sub = subsByWallet.get(notice.holder.toLowerCase());
  if (!sub) return; // borrower hasn't subscribed → no channel to dispatch on
  // #1033 — the "message me before a payment comes due" opt-out
  // covers this lane too: the pre-grace warning is a due-date
  // warning, and an advertised opt-out that one detector ignores
  // isn't a real control. (HF-band alerts stay governed by the
  // bands, not this flag.)
  if (sub.notify_maturity_approaching === 0) return;

  const stamp = notice.kind === 'loan' ? [notice.loanId] : notice.due;

  // Dedupe — throttle re-notifications.
  let fresh = false;
  for (const loanId of stamp) {
    // eslint-disable-next-line no-await-in-loop
    const lastSent = await getPreGraceNotifyState(env.DB!, sub.wallet, chain.id, Number(loanId));
    if (nowSec - lastSent >= THROTTLE_SECONDS) {
      fresh = true;
      break;
    }
  }
  if (!fresh) return;
  if (!(await holds())) {
    console.log(`[keeper] preGraceWatcher held a warning chain=${chain.id} loans=${stamp.join(',')}: the loan changed or did not read again`);
    return;
  }

  // As data (#1722, #4889): the agent renders the chat message and the alert
  // seam renders Push from the same message, with its one link.
  let alert: TelegramAlert;
  if (notice.kind === 'loan') {
    alert = { kind: 'preGrace', loanId: Number(notice.loanId), hoursToEnd: hoursTo(notice.endTime, nowSec) };
  } else {
    const parts = notice.parts.map((p) => ({ loanId: Number(p.loanId), hoursToEnd: hoursTo(p.endTime, nowSec) }));
    alert = { kind: 'preGraceBorrowing', borrowingId: Number(notice.borrowingId), parts, pastDue: notice.pastDue, more: notice.more };
  }

  const outcome = await alerts.deliver({
    diamond: chain.diamond,
    message: { chainId: chain.id, wallet: sub.wallet, alert },
    push: sub.push_channel ? { subscriber: sub.wallet, locale: sub.locale ?? null, chainName: chain.name } : null,
  });
  // No channel took it: leave the throttle unstamped, so the warning goes
  // again next run, until one does or the window closes.
  if (!delivered(outcome)) return;

  for (const loanId of stamp) {
    // eslint-disable-next-line no-await-in-loop
    await putPreGraceNotifyState(env.DB!, sub.wallet, chain.id, Number(loanId), nowSec);
  }
}
