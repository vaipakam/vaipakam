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
  createPublicClient,
  http,
  type Abi,
  type Address,
  type PublicClient,
} from 'viem';
import {
  AutoLifecycleSettingsFacetABI,
  LoanClockFacetABI,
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
import { passWouldRun, resolveKeeperAccount, subStepArmed } from './keeper';
import { AlertDelivery, worthRetrying } from './alertDelivery';
// #1722 — the warning's wording lives once, in the catalogue the agent
// renders Telegram from, so the Push body and the chat message match.
import { formatPreGraceWarning } from '@vaipakam/lib/telegramAlerts/message';
import { describeFailure, redactedError } from '@vaipakam/lib/errorDescription';
import { pauseInForceAt, readPauseLog, type PauseLog } from '@vaipakam/lib/loanClock';
import { positionHolderCalls, positionHolderFrom, positionNftForDiamond } from './positionNft';

const METRICS_ABI: Abi = MetricsFacetABI as Abi;
/** #3410 — the caps readers live on the settings facet. */
const AUTO_LIFECYCLE_ABI: Abi = AutoLifecycleSettingsFacetABI as Abi;
const LOAN_ABI: Abi = LoanFacetABI as Abi;
/** #4425 — the due window the contract states for a loan (#4424). */
const CLOCK_ABI: Abi = LoanClockFacetABI as Abi;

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
  const publicClient = createPublicClient({
    transport: http(chain.rpc),
  }) as PublicClient;
  const diamond = chain.diamond as Address;

  // Enumerate active loans on this chain.
  let total: bigint;
  try {
    total = (await publicClient.readContract({
      address: diamond,
      abi: METRICS_ABI,
      functionName: 'getActiveLoansCount',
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
    pauseLog = await readPauseLog({ client: publicClient, diamond });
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
    await warnChain(env, chain, alerts, publicClient, diamond, optedIn, subsByWallet, nowSec);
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
      notify: notifyDue(alerts, chain, subsByWallet, env.FRONTEND_ORIGIN ?? ''),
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
  );

  const due: { loanId: bigint; loan: LoanDetails; endTime: number }[] = [];
  optedIn.forEach((loanIdBig, i) => {
    const r = detailResults[2 * i];
    const w = detailResults[2 * i + 1];
    // The due window refuses a loan that is not Active, so a closed loan's
    // refusal is not a failed read.
    if (r?.status === 'success' && (r.result as LoanDetails).status !== 0) return;
    if (!r || r.status !== 'success' || !w || w.status !== 'success') {
      const bad = !r || r.status !== 'success' ? r : w;
      console.warn(
        `[keeper] preGraceWatcher details loan=${loanIdBig} chain=${chain.id}: ${String(
          bad?.error ?? 'no result',
        ).slice(0, 200)}`,
      );
      return;
    }
    const loan = r.result as LoanDetails;
    if (loan.status !== 0 /* Active */) return;
    const window = dueWindowFrom(w.result as readonly bigint[]);
    const endTime = Number(window.maturity);
    if (endTime <= nowSec) return; // already past its due date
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
  const flatResults = await chunkedRead(publicClient, flat, (call) => call, `${chain.id} holder`);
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

  // The dispatch tail stays serial: it writes D1 and sends messages, so it is
  // not a read to batch, and it runs only for loans that survived all three
  // filters.
  for (let i = 0; i < due.length; i += 1) {
    const { loanId: loanIdBig, endTime } = due[i];
    const r = ownerResults[i];
    if (!r || r.status !== 'success') {
      console.warn(
        `[keeper] preGraceWatcher owner loan=${loanIdBig} chain=${chain.id}: ${String(
          r?.error ?? 'no result',
        ).slice(0, 200)}`,
      );
      continue;
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      await notifyLoan(
        env,
        alerts,
        chain,
        loanIdBig,
        r.result as Address,
        subsByWallet,
        endTime,
        nowSec,
      );
    } catch (err) {
      console.warn(
        `[keeper] preGraceWatcher loan=${loanIdBig} chain=${chain.id}: ${redactedError(err, { stack: false }).slice(0, 200)}`,
      );
    }
  }
}

/**
 * Dedupe-check, format and dispatch the warning for one loan that has already
 * cleared every on-chain filter. Reads nothing from the chain — the three reads
 * this used to make are batched by `watchChain`.
 */
async function notifyLoan(
  env: Env,
  alerts: AlertDelivery,
  chain: ChainConfig,
  loanIdBig: bigint,
  ownerAddr: Address,
  subsByWallet: Map<string, UserThresholds>,
  endTime: number,
  nowSec: number,
): Promise<void> {
  const sub = subsByWallet.get(ownerAddr.toLowerCase());
  if (!sub) return; // borrower hasn't subscribed → no channel to dispatch on
  // #1033 — the "message me before a payment comes due" opt-out
  // covers this lane too: the pre-grace warning is a due-date
  // warning, and an advertised opt-out that one detector ignores
  // isn't a real control. (HF-band alerts stay governed by the
  // bands, not this flag.)
  if (sub.notify_maturity_approaching === 0) return;

  // Dedupe — throttle re-notifications.
  const lastSent = await getPreGraceNotifyState(
    env.DB!,
    sub.wallet,
    chain.id,
    Number(loanIdBig),
  );
  if (nowSec - lastSent < THROTTLE_SECONDS) return;

  // Format + dispatch.
  const hoursToEnd = Math.max(0, Math.floor((endTime - nowSec) / 3600));
  const frontendOrigin = env.FRONTEND_ORIGIN ?? '';
  const text = formatPreGraceWarning(
    chain.name,
    Number(loanIdBig),
    hoursToEnd,
    frontendOrigin,
  );

  const outcome = await alerts.deliver({
    // #1722 — as data, for the chat the owner linked through the agent.
    telegram: {
      diamond: chain.diamond,
      message: {
        chainId: chain.id,
        wallet: sub.wallet,
        alert: { kind: 'preGrace', loanId: Number(loanIdBig), hoursToEnd },
      },
    },
    pushSubscriber: sub.push_channel ? sub.wallet : null,
    text,
    pushTitle: 'Auto-refinance: no match found yet',
    deepLinkUrl: `${frontendOrigin}/loans/${loanIdBig}`,
  });
  // No channel took it and one may next run (the agent or the Push rail was
  // unreachable): leave the throttle unstamped so the warning goes again.
  if (worthRetrying(outcome)) return;

  await putPreGraceNotifyState(
    env.DB!,
    sub.wallet,
    chain.id,
    Number(loanIdBig),
    nowSec,
  );
}
