/**
 * apps/keeper — one bounded window of a chain's active-loan list, read at
 * one pinned block. Shared by the passes that walk the active list a window
 * per visit (the grace-default pass, the periodic-interest settler).
 *
 * Pinned because swap-and-pop on the active list can skip a loan
 * mid-pagination when a scan spans blocks — the liquidator's reason for
 * pinning, and the same here. Bounded because the run's subrequest
 * allowance is shared: a window costs at most `1 + 1 + ⌈window ÷
 * SCAN_PAGE⌉` requests however large the book, and a larger book is walked
 * a window per visit. How soon a loan is looked at again is the number of
 * windows times the pass's cadence, so a pass that runs less often because
 * nothing in it is urgent, but must still see every loan within hours, takes a
 * wider window ({@link windowFor}).
 *
 * Two ways to read it. {@link sharedActiveWindow} is one list for every pass
 * of a round: the first pass to ask reads the head, the count and the pages,
 * and the others take its answer. {@link readActiveWindow} reads the list for
 * the caller alone, at the head of that moment; the pass that carries out
 * exit instructions uses it. Either way the list only says which loans to
 * look at: a pass that sends judges the loan again, at the head, in its own
 * attempt (`attempt.ts`), and the health-factor liquidator reads neither.
 */

import type { Abi, Address, PublicClient } from 'viem';
import { MetricsFacetABI } from '@vaipakam/contracts/abis';
import { PastRunDeadline, deadlineClient } from './batchRead';
import { boundedCall } from './passReader';
import { priorStageCutoffMs } from './runWindow';
import { chainIdForDiamond, noteRead } from './decisionRecord';
import { sessionNetwork } from './providers';

const METRICS_ABI: Abi = MetricsFacetABI as Abi;

/** Pagination size for `getActiveLoansPaginated`. */
const SCAN_PAGE = 200n;

/** Active-list ids one run scans: two pages, so a window costs at most four
 *  requests (block, count, pages) before the pass's own per-loan reads. */
export const SCAN_WINDOW = 400;

/** The window of a pass that must get round the book as fast at `cadenceSec`
 *  as it would with one {@link SCAN_WINDOW} every minute. */
export function windowFor(cadenceSec: number): number {
  return SCAN_WINDOW * Math.max(1, Math.ceil(cadenceSec / 60));
}

/** Where a scan looked: window `index` of `count` over `total` active loans,
 *  on this window's `round`-th visit. */
export interface ScanWindow {
  index: number;
  count: number;
  total: number;
  /** How many times this window has been visited before: `visit ÷ count`.
   *  A pass rotating the window's candidates across visits rotates by this,
   *  never by the global visit. With `count` windows, the global visit steps
   *  by `count` between two visits to one window, so rotating by it advances
   *  a batch `count` steps at a time and can skip candidates for good. */
  round: number;
}

/** When a run's window scan stops: the per-loan reads a stage reserve before
 *  the read cutoff that bounds the pass's later reads, the window itself a
 *  stage reserve before those (`runWindow.ts` rule 3). */
export interface ScanCutoffs {
  window: number;
  reads: number;
}

/** The scan's cutoffs for a pass whose next stage reads until `nextStage`. */
export function scanCutoffs(nextStage: number): ScanCutoffs {
  const reads = priorStageCutoffMs(nextStage);
  return { window: priorStageCutoffMs(reads), reads };
}

/** The ids of window `visit mod count`, the block they were read at, and
 *  where the window sits. Successive visits walk the list and wrap. Every
 *  request stops at `cutoff`: one not started by then is refused and one
 *  still in flight is abandoned, so the window is read whole or the call
 *  throws `PastRunDeadline` (`runWindow.ts` rule 3). */
export function readActiveWindow(
  client: PublicClient,
  diamond: Address,
  visit: number,
  cutoff: number,
): Promise<{ ids: bigint[]; blockNumber: bigint; window: ScanWindow }> {
  return boundedCall(cutoff, 'the active-loan window', () => readWindow(deadlineClient(client, cutoff), diamond, visit));
}

async function readWindow(
  client: PublicClient,
  diamond: Address,
  visit: number,
): Promise<{ ids: bigint[]; blockNumber: bigint; window: ScanWindow }> {
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const total = await readCount(client, diamond, blockNumber);
  const at = windowAt(total, visit);
  const ids = await readPages(pageReader(client, diamond, blockNumber), at);
  noteWindow(diamond, ids, at, blockNumber);
  return { ids, blockNumber, window: at.window };
}

/** A window's place in the list: where it sits, and the ids it covers. */
interface WindowAt {
  window: ScanWindow;
  from: bigint;
  to: bigint;
}

function windowAt(total: bigint, visit: number, size: number = SCAN_WINDOW): WindowAt {
  const count = Math.max(1, Math.ceil(Number(total) / size));
  const index = visit % count;
  const from = BigInt(index * size);
  const to = from + BigInt(size) < total ? from + BigInt(size) : total;
  return { window: { index, count, total: Number(total), round: Math.floor(visit / count) }, from, to };
}

async function readCount(client: PublicClient, diamond: Address, blockNumber: bigint): Promise<bigint> {
  return (await client.readContract({
    address: diamond,
    abi: METRICS_ABI,
    functionName: 'getActiveLoansCount',
    blockNumber,
  })) as bigint;
}

/** One page of the list: `cursor` is a multiple of SCAN_PAGE. */
type ReadPage = (cursor: bigint, limit: bigint) => Promise<readonly bigint[]>;

function pageReader(client: PublicClient, diamond: Address, blockNumber: bigint): ReadPage {
  return async (cursor, limit) =>
    (await client.readContract({
      address: diamond,
      abi: METRICS_ABI,
      functionName: 'getActiveLoansPaginated',
      args: [cursor, limit],
      blockNumber,
    })) as bigint[];
}

async function readPages(read: ReadPage, { from, to }: WindowAt): Promise<bigint[]> {
  const ids: bigint[] = [];
  for (let cursor = from; cursor < to; cursor += SCAN_PAGE) {
    // eslint-disable-next-line no-await-in-loop
    ids.push(...(await read(cursor, cursor + SCAN_PAGE > to ? to - cursor : SCAN_PAGE)));
  }
  return ids;
}

/** #3920 — the run row says what this pass looked at, so a loan outside the
 *  window is a finding about the feed, not a silence. */
function noteWindow(diamond: Address, ids: readonly bigint[], at: WindowAt, blockNumber: bigint): void {
  const chainId = chainIdForDiamond(diamond);
  if (chainId === null) return;
  noteRead({ chainId, feed: 'active-loan window', count: ids.length, from: Number(at.from), to: Number(at.to), of: at.window.total, block: blockNumber.toString() });
}

// ─── One list for a round ───────────────────────────────────────────

/** How long after it was opened a round's list may still be taken. The passes
 *  of a tick start together, so this covers the slower starters and never
 *  reaches the next tick. */
export const ROUND_MS = 15_000;

/** One network's active-loan list at one block. Each part is read once, when
 *  first asked for, and asked for one at a time: each caller waits for a part,
 *  or starts it, only until its own `cutoff`. So a caller that ran out of time
 *  asks for nothing more, and one with time left goes on from what is there. */
class LoanRound {
  readonly openedAt = Date.now();
  #head?: Promise<{ number: bigint; time: bigint }>;
  #total?: Promise<bigint>;
  readonly #pages = new Map<bigint, Promise<readonly bigint[]>>();

  constructor(
    private readonly client: PublicClient,
    private readonly diamond: Address,
  ) {}

  head(cutoff: number): Promise<{ number: bigint; time: bigint }> {
    return boundedCall(cutoff, 'the active-loan head', () => {
      return (this.#head ??= this.client.getBlock().then((b) => {
        if (b.number === null) throw new Error('the head block carries no number');
        return { number: b.number, time: b.timestamp };
      }));
    });
  }

  async total(cutoff: number): Promise<bigint> {
    const { number } = await this.head(cutoff);
    return boundedCall(cutoff, 'the active-loan count', () => (this.#total ??= readCount(this.client, this.diamond, number)));
  }

  /** The ids of a window. Kept by page, so passes with windows of different
   *  sizes still share what their windows have in common. */
  async pages(at: WindowAt, cutoff: number): Promise<bigint[]> {
    const read = pageReader(this.client, this.diamond, (await this.head(cutoff)).number);
    return readPages(
      (cursor, limit) =>
        boundedCall(cutoff, 'the active-loan window', () => {
          let page = this.#pages.get(cursor);
          if (!page) this.#pages.set(cursor, (page = read(cursor, limit)));
          return page;
        }),
      at,
    );
  }
}

const rounds = new Map<string, LoanRound>();

/** Forget every round's list (tests). */
export function resetLoanRounds(): void {
  rounds.clear();
}

/**
 * `read` on this round's list. A round is dropped once a read of it fails,
 * and a pass that did not open it then asks once more: another pass's bad
 * read is not its own. A caller past its own cutoff says nothing of the
 * round, which stays for the others. A client that is not a network's ordinary
 * session shares nothing.
 */
async function inRound<T>(client: PublicClient, diamond: Address, read: (round: LoanRound) => Promise<T>): Promise<T> {
  const network = sessionNetwork(client);
  if (network === null) return read(new LoanRound(client, diamond));
  const key = `${network} ${diamond.toLowerCase()}`;
  const attempt = async (last: boolean): Promise<T> => {
    let round = rounds.get(key);
    const opened = !round || Date.now() - round.openedAt >= ROUND_MS;
    if (!round || opened) rounds.set(key, (round = new LoanRound(client, diamond)));
    try {
      return await read(round);
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      if (rounds.get(key) === round) rounds.delete(key);
      if (opened || last) throw err;
      return attempt(true);
    }
  };
  return attempt(false);
}

/** {@link readActiveWindow} from the round's shared list, with its block's
 *  time. For passes whose sends judge the loan again at the head. `size` is
 *  the pass's window: a multiple of SCAN_WINDOW ({@link windowFor}). */
export function sharedActiveWindow(
  client: PublicClient,
  diamond: Address,
  visit: number,
  cutoff: number,
  size: number = SCAN_WINDOW,
): Promise<{ ids: bigint[]; blockNumber: bigint; blockTime: bigint; window: ScanWindow }> {
  return inRound(client, diamond, async (round) => {
    const head = await round.head(cutoff);
    const at = windowAt(await round.total(cutoff), visit, size);
    const ids = await round.pages(at, cutoff);
    noteWindow(diamond, ids, at, head.number);
    return { ids, blockNumber: head.number, blockTime: head.time, window: at.window };
  });
}

/** The window of a network with no active loan this round, or null when it
 *  has one: a pass over loans asks this first, and ends before it reads
 *  anything of its own. */
export function emptyLoanWindow(client: PublicClient, diamond: Address, visit: number, cutoff: number): Promise<ScanWindow | null> {
  return inRound(client, diamond, async (round) => {
    const total = await round.total(cutoff);
    return total === 0n ? windowAt(total, visit).window : null;
  });
}
