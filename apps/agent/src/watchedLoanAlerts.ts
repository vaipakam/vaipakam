/**
 * #3769 — the alert pass for loans a wallet watches without holding them
 * (FeaturesOverExistingPartsDesign.md §9; the routes are in
 * `watchedLoanRoutes.ts`).
 *
 * For each chain this agent serves it takes the watches least recently
 * checked, reads their loans from the shared `loans` projection and, for the
 * active ones, the health level and due dates from the chain in ONE
 * Multicall3 read, then tells each watching wallet's linked Telegram chat:
 *
 *   - the health level fell into a worse band (the app's default bands; a
 *     recovery is recorded without a message, so a level moving around a
 *     line does not repeat itself);
 *   - the loan's final due date is within three days, or has passed (once per
 *     due date: a due date moved by a protocol pause is told again);
 *   - the loan was repaid, or closed any other way. The watch then ends.
 *
 * Every message says the wallet is watching and holds no position (§12
 * test 8). A wallet that has since come to hold a side of the loan gets its
 * own holder alerts, so the pass sends it nothing here rather than a sentence
 * that is no longer true.
 *
 * WHAT IT DOES NOT COVER, stated rather than implied: periodic interest
 * checkpoints (only the final due date), a partial repayment, a fall in
 * health for a loan whose health level the protocol gives none (an NFT side,
 * a missing price, a basket), and alerts in any language but English. A
 * wallet with no Telegram chat linked on the loan's network is told nothing;
 * the add route says so when the watch is made, and once it links, the first
 * check tells it where the loan stands.
 *
 * ITS OWN INVOCATION. The pass has a minute of its own (`tickCadence.ts`) and
 * the one owner-alert budget (`ownerAlertBudget.ts`): every step charges what
 * it may cost before it runs.
 *
 * DELIVERY. Each event is recorded on its own, and only once Telegram took
 * the message or refused it for good. Anything else is decided again on the
 * next run and sent again, without repeating the ones that were taken.
 */
import { createPublicClient, http, type Abi, type Address } from 'viem';
import { LoanClockFacetABI, RiskFacetABI } from '@vaipakam/contracts/abis';
import { aggregateReads, MULTICALL3_ADDRESS } from '@vaipakam/lib/multicall';
import { isRpcIdentityVerified, verifyRpcChainIdentity } from '@vaipakam/lib/rpcIdentity';
import type { AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';
import { redactedError } from '@vaipakam/lib/errorDescription';
import {
  WATCH_BAND_RANK,
  WATCH_DUE_NOTICE_SECONDS,
  watchBandOf,
  watchEndOf,
  type WatchBand,
  type WatchEvent,
} from '@vaipakam/lib/watchedLoans';
import type { KeeperChannelResult } from './keeperRoutes';
import { take, type AlertBudget } from './ownerAlertBudget';
import type { ChainDeployment } from './telegramState/store';
import type { WatchRow, WatchUpdate } from './telegramState/watches';
import type { LoanView } from './watchedLoanRoutes';

/** Most watches checked per network per run. */
export const WATCH_BATCH = 25;
/** The due watches, their loans and the record: what a network costs before
 *  its chain read and its messages. */
export const WATCH_CHAIN_COST = 3;
/** One message: the locale, the alert phrase and the send (`deliver`). */
export const WATCH_SEND_COST = 3;

/** What the chain says about one active loan. `hf` is null when the loan has
 *  no health level (an NFT side, a missing price); `maturity` is 0 when the
 *  due dates could not be read. */
export interface LoanReading {
  hf: number | null;
  maturity: number;
  graceEnd: number;
}

/** The messages one watch needs now, each with what to record once it is
 *  told, and what the check records whatever happens to them. */
export interface WatchDecision {
  steps: { event: WatchEvent; told: Partial<WatchUpdate> }[];
  base: WatchUpdate;
}

/**
 * Decide one watch. Pure, so the rules are tested without a chain.
 * `reading` is undefined when the chain could not be read this run.
 */
export function decideWatch(
  row: WatchRow,
  loan: LoanView | undefined,
  reading: LoanReading | undefined,
  now: number,
): WatchDecision {
  const key = { wallet: row.wallet, loanId: row.loanId };
  const none: WatchDecision = { steps: [], base: key };
  // Not indexed (yet): the indexer may be behind the loan; check again later.
  if (!loan) return none;
  const wallet = row.wallet.toLowerCase();
  const holds = wallet === loan.lenderHolder.toLowerCase() || wallet === loan.borrowerHolder.toLowerCase();
  const ended = watchEndOf(loan.status);
  if (ended) {
    // A holder is told by its own alerts; the watch ends either way.
    if (holds) return { steps: [], base: { ...key, end: true } };
    return { steps: [{ event: ended, told: { end: true } }], base: key };
  }
  // Open but in settlement: it can return to active or end, so the watch waits.
  if (loan.status !== 'active') return none;
  if (holds || !reading) return none;

  const steps: WatchDecision['steps'] = [];
  const base: WatchUpdate = { ...key };
  if (reading.hf !== null) {
    const band = watchBandOf(reading.hf);
    const last = (row.lastBand in WATCH_BAND_RANK ? row.lastBand : 'healthy') as WatchBand;
    if (band !== 'healthy' && WATCH_BAND_RANK[band] > WATCH_BAND_RANK[last]) {
      steps.push({ event: { kind: 'band', band, hf: reading.hf }, told: { lastBand: band } });
    } else {
      // A recovery, or no change: recorded now, told never.
      base.lastBand = band;
    }
  }
  if (reading.maturity > 0 && now >= reading.maturity - WATCH_DUE_NOTICE_SECONDS && row.dueToldFor !== reading.maturity) {
    steps.push({
      event: { kind: 'due', dueAt: reading.maturity, graceEnd: reading.graceEnd, now },
      told: { dueToldFor: reading.maturity },
    });
  }
  return { steps, base };
}

export interface WatchLaneChain {
  id: number;
  name: string;
  diamond: string;
}

export interface WatchLaneDeps {
  chains: readonly WatchLaneChain[];
  state: {
    dueWatches(dep: ChainDeployment, limit: number): Promise<WatchRow[]> | WatchRow[];
    recordWatches(dep: ChainDeployment, updates: WatchUpdate[], now: number): Promise<void> | void;
  };
  /** The indexed loans by id (one D1 read). */
  loans(chainId: number, ids: number[]): Promise<Map<number, LoanView>>;
  /** The chain's readings of active loans by id; null when the chain could
   *  not be read. `costs` is how many subrequests the read may spend. */
  reader(chain: WatchLaneChain): { costs: number; read(ids: number[]): Promise<Map<number, LoanReading> | null> };
  deliver(m: AddressedAlert, chatId: string): Promise<KeeperChannelResult>;
  budget: AlertBudget;
  now: number;
}

/** One network's pass. Returns how many messages Telegram took. Watches not
 *  reached for want of budget are left unrecorded, so they come first next
 *  time. */
async function runChain(chain: WatchLaneChain, d: WatchLaneDeps): Promise<number> {
  const reader = d.reader(chain);
  if (!take(d.budget, WATCH_CHAIN_COST + reader.costs)) return 0;
  const dep: ChainDeployment = { chainId: chain.id, diamond: chain.diamond };
  const rows = await d.state.dueWatches(dep, WATCH_BATCH);
  if (rows.length === 0) return 0;
  const ids = [...new Set(rows.map((r) => r.loanId))];
  const loans = await d.loans(chain.id, ids);
  const active = ids.filter((id) => loans.get(id)?.status === 'active');
  const readings = active.length > 0 ? await reader.read(active) : null;

  let sent = 0;
  const updates: WatchUpdate[] = [];
  try {
    for (const row of rows) {
      const { steps, base } = decideWatch(row, loans.get(row.loanId), readings?.get(row.loanId), d.now);
      if (!take(d.budget, steps.length * WATCH_SEND_COST)) break;
      const update: WatchUpdate = { ...base };
      updates.push(update);
      for (const { event, told } of steps) {
        const m: AddressedAlert = { chainId: chain.id, wallet: row.wallet, alert: { kind: 'watchedLoan', loanId: row.loanId, event } };
        const outcome = await d.deliver(m, row.chatId);
        if (outcome === 'sent') sent += 1;
        if (outcome === 'sent' || outcome === 'refused') Object.assign(update, told);
      }
    }
  } finally {
    // Whatever stopped the loop, what was told is recorded as told.
    if (updates.length > 0) await d.state.recordWatches(dep, updates, d.now);
  }
  return sent;
}

/** One run of the pass, network by network. One network's failure is logged
 *  and the next still runs. */
export async function runWatchedLoanAlerts(d: WatchLaneDeps): Promise<{ sent: number }> {
  let sent = 0;
  for (const chain of d.chains) {
    try {
      sent += await runChain(chain, d);
    } catch (err) {
      console.error(`[agent] watched loans chain ${chain.id} failed:`, redactedError(err));
    }
  }
  return { sent };
}

/** The chain reader over viem: one identity probe the first time, then one
 *  Multicall3 call for every loan's health level and due dates. */
export function viemWatchReader(chain: WatchLaneChain, rpc: string): ReturnType<WatchLaneDeps['reader']> {
  const client = createPublicClient({ transport: http(rpc, { retryCount: 0, timeout: 5_000 }) });
  return {
    costs: isRpcIdentityVerified(chain.id, rpc) ? 1 : 2,
    async read(ids) {
      const identity = await verifyRpcChainIdentity(client, chain.id, rpc, 'watchedLoanAlerts');
      if (!identity.ok) return null;
      const diamond = chain.diamond as Address;
      try {
        const slots = await aggregateReads(
          client,
          MULTICALL3_ADDRESS,
          ids.flatMap((id) => [
            { address: diamond, abi: RiskFacetABI as Abi, functionName: 'calculateHealthFactor', args: [BigInt(id)] },
            { address: diamond, abi: LoanClockFacetABI as Abi, functionName: 'getLoanDeadlines', args: [BigInt(id)] },
          ]),
        );
        const out = new Map<number, LoanReading>();
        ids.forEach((id, i) => {
          const hfSlot = slots[2 * i]!;
          const dlSlot = slots[2 * i + 1]!;
          const hf = hfSlot.status === 'success' ? Number(hfSlot.result as bigint) / 1e18 : null;
          const dl = dlSlot.status === 'success' ? (dlSlot.result as readonly bigint[]) : null;
          out.set(id, {
            hf,
            maturity: dl ? Number(dl[2]) : 0,
            graceEnd: dl ? Number(dl[3]) : 0,
          });
        });
        return out;
      } catch (err) {
        console.warn(`[agent] watched loans chain ${chain.id}: read failed:`, redactedError(err));
        return null;
      }
    },
  };
}

/** The statement {@link d1LoansOf} runs; exported so a test runs it on the
 *  migrated schema. */
export const LOANS_BY_IDS_SQL = `SELECT loan_id, status, lender_current_owner, borrower_current_owner FROM loans
  WHERE chain_id = ? AND loan_id IN (SELECT value FROM json_each(?))`;

/** The indexed loans by id, in one D1 read. */
export async function d1LoansOf(db: D1Database, chainId: number, ids: number[]): Promise<Map<number, LoanView>> {
  const { results } = await db
    .prepare(LOANS_BY_IDS_SQL)
    .bind(chainId, JSON.stringify(ids))
    .all<{ loan_id: number; status: string; lender_current_owner: string; borrower_current_owner: string }>();
  return new Map(
    results.map((r) => [
      Number(r.loan_id),
      { status: r.status, lenderHolder: r.lender_current_owner, borrowerHolder: r.borrower_current_owner },
    ]),
  );
}
