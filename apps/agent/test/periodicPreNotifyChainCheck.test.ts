/**
 * The periodic-interest lane asks the CHAIN before it speaks (#2213 r3).
 *
 * This lane sends a payment-due Push/Telegram and stamps the checkpoint
 * permanently — unretractable, derived from `status = 'active'` in D1. A loan
 * whose terminal event the platform missed for good sits at exactly that
 * status, so the stored row is not enough to justify the message.
 *
 * An earlier revision consulted the indexer's quarantine table instead. Three
 * review findings followed, none of them about the rule itself: a race
 * against the other Worker's write, a deploy-window coupling, and an
 * availability answer that could not separate "absent" from "could not ask".
 * Asking the chain here removes the coordination rather than tuning it — the
 * pattern the keeper's alert lane already uses.
 *
 * NO REAL NETWORK. The previous version of this file pointed viem at a closed
 * port and finished ~5ms inside the 5s deadline, which is a flake waiting for
 * a slow CI box (round 3 `4011960585`). The transport is stubbed.
 *
 * THE STUB ANSWERS `aggregate3`, NOT `getLoanDetails` (#2213 r5
 * `4012300071`). The reads are batched through Multicall3 now, and the stub
 * decodes each sub-call's calldata to find out which loan it is being asked
 * about — so a positional mix-up between the candidate slice and the results
 * array fails these tests instead of silently answering about the wrong loan.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import {
  CHAIN_OPENING_REQUESTS_AFTER_IDENTITY,
  BATCH_READS,
  EXAMINED_MARK_RESERVE,
  MAX_SUBREQUESTS_PER_INVOCATION,
  MAX_SENDS_PER_LOAN,
  MAX_SUBREQUESTS_PER_LOAN,
} from '../src/periodicPreNotify';

/**
 * Every outbound send the lane made this run, in order.
 *
 * The allowance counts SENDS, so a suite whose stubs never send exercises
 * none of it — which is how rounds 5 and 6 shipped a budget that a
 * non-sending candidate could hold (#2213 r7 `4012662252`). Both rails are
 * stubbed and counted here so the cap tests below cost what a real tick costs.
 */
const sends: string[] = [];
/** Every Push message body the lane sent this run — what the reader is told. */
const pushBodies: string[] = [];
/**
 * What the stubbed `sendPush` reports back.
 *
 * It swallows its own failures, so "called" and "made a request" are
 * different answers and the lane must charge from the second (#2213 r9
 * `4012940120`). A stub that always reported success could not see that.
 */
let pushAttemptFor: (subscriber: string) => 'accepted' | 'failed' | 'not-requested';
/**
 * What Telegram says about the message.
 *
 * A VERDICT, not a boolean (#2213 r24 `4015538638`). `refused` is a service
 * that answered and said no — a rotated token, a stale chat — and `unknown` is
 * a transport failure that may or may not have delivered. They are counted
 * apart because they need opposite operator responses, so a stub collapsing
 * them could not exercise the distinction.
 */
let tgAccepts: 'accepted' | 'refused' | 'unknown';
// The shared rail (#2248): the lane passes its whole rail configuration, not
// a bare key, and reads the rail's status once per chain for its disclosure.
vi.mock('@vaipakam/push', () => ({
  sendPush: vi.fn(async (_rail: unknown, m: { subscriber: string; body: string }) => {
    const attempt = pushAttemptFor(m.subscriber);
    if (attempt !== 'not-requested') {
      sends.push(`push:${m.subscriber}`);
      pushBodies.push(m.body);
    }
    return attempt;
  }),
  pushRailStatus: vi.fn(() => ({ usable: false, reason: 'signer-malformed' })),
  isPushOffered: (config: { offered?: string }) => config.offered === 'true',
}));
vi.mock('../src/telegram', () => ({
  sendMessage: vi.fn(async (_t: string, chat: string) => {
    sends.push(`tg:${chat}`);
    return tgAccepts;
  }),
}));

/**
 * How much ONE chain's tick can actually do, derived rather than memorised.
 *
 * Ten tests used to hard-code these, computed by hand from the three
 * constants — so adding one opening read (the r22 pause gate) failed all ten
 * at once, none of them because the behaviour under test had changed. Derived
 * here, the suite fails when a RULE changes and survives arithmetic moving.
 *
 * A chain spends its opening calls, then one batched status read, and then
 * refuses to BEGIN a loan it cannot finish.
 *
 * D1 IS IN THESE NUMBERS since r27 (`4016129218`): a binding call is a
 * subrequest, so the lane's own bookkeeping competes with its sends for the
 * same ceiling. It did not used to be, which is how a full tick could reach
 * the high sixties against a limit of fifty.
 */
const PRE_MESSAGE_SUBREQUESTS =
  1 + // the rotation WRITE (its read is skipped on a single-chain tick)
  1 + // the identity probe, cold
  1 + // the head
  1 + // the indexer cursor (D1)
  1 + // the pause
  1 + // the pause log (#2808)
  1 + // the config
  1 + // the candidate query (D1) — the examination marks ride on it (#2230)
  1 + // the first batched status read
  1; //  the chats linked to the batch's wallets, one state-object call (#1722)

/**
 * What one loan actually spends HERE: a subscriber lookup per counterparty,
 * four sends, and the checkpoint stamp.
 *
 * The same as the reservation: a loan is only STARTED when all of it fits, so
 * one already begun always finishes.
 */
const TYPICAL_SUBREQUESTS_PER_LOAN = 2 + MAX_SENDS_PER_LOAN + 1;

/**
 * Whole loans, modelling the gate the loop really uses — it begins another
 * while the RESERVATION still fits, and each then spends the typical amount.
 * Written as the loop rather than as division because those two numbers
 * differ, and dividing by either one alone gives the wrong answer.
 */
function loansThatFit(costPerLoan: number, available = MAX_SUBREQUESTS_PER_INVOCATION): number {
  let remaining = available - PRE_MESSAGE_SUBREQUESTS;
  let n = 0;
  // The gate holds the batch's examination-mark write back as well as a
  // loan's worth (#2213 r32 `4017648029`, #2230) — a batch that spends its
  // last request on a loan and then cannot record what it examined is the
  // failure the budget exists to prevent, so the loop refuses to begin one
  // that would.
  while (remaining >= MAX_SUBREQUESTS_PER_LOAN + EXAMINED_MARK_RESERVE) {
    remaining -= costPerLoan;
    n += 1;
  }
  return n;
}

/**
 * Loans of DIFFERENT SHAPES cost different amounts, so no single number
 * serves every case: one with no usable rail spends two lookups and a stamp,
 * one on Telegram only spends two sends fewer than one on both. Tests below
 * ask `loansThatFit` for their own shape rather than reaching for this.
 */
const LOANS_PER_TICK = loansThatFit(TYPICAL_SUBREQUESTS_PER_LOAN);
/** A loan nobody could be reached for: two lookups and the stamp, no sends. */
const NO_ROUTE_SUBREQUESTS_PER_LOAN = 3;

/**
 * How many of a MIXED run of loans a tick reaches, given each one's cost.
 *
 * Mirrors the loop's own gate — begin another while the reservation fits,
 * then spend what that loan actually costs — so a scenario with cheap loans
 * ahead of expensive ones can state its expectation instead of hard-coding
 * a number somebody has to re-derive whenever the cost model moves. It moved
 * substantially in r27, when D1 stopped being free.
 */
function loansReached(costs: number[]): number {
  let remaining = MAX_SUBREQUESTS_PER_INVOCATION - PRE_MESSAGE_SUBREQUESTS;
  let n = 0;
  for (const c of costs) {
    if (remaining < MAX_SUBREQUESTS_PER_LOAN + EXAMINED_MARK_RESERVE) break;
    remaining -= c;
    n += 1;
  }
  return n;
}
/** One rail only: two lookups, two sends, the stamp. */
const ONE_RAIL_SUBREQUESTS_PER_LOAN = 5;
/** Two sends and the stamp, with the two lookups: a Telegram-only pair. */
const TG_ONLY_SUBREQUESTS_PER_LOAN = ONE_RAIL_SUBREQUESTS_PER_LOAN;
/** An opted-out loan still costs its two lookups — asking IS a subrequest. */
const OPTED_OUT_SUBREQUESTS_PER_LOAN = 2;
/**
 * Marking what a batch examined — one write per batch that examined anything
 * (#2230). Every window in this suite that the tick reaches fits one batch.
 */
const MARK_SUBREQUESTS = 1;
/**
 * Reading which chain led last time and writing which one led this time — two
 * D1 calls, paid once per invocation rather than once per chain. A tick with
 * a single chain skips the read (there is nothing to rotate between).
 */
const ROTATION_SUBREQUESTS = 2;
const SENDS_PER_TICK = LOANS_PER_TICK * MAX_SENDS_PER_LOAN;
/** What is left over after the last whole loan — what the summary reports. */
const LEFTOVER_AFTER_TICK =
  MAX_SUBREQUESTS_PER_INVOCATION -
  PRE_MESSAGE_SUBREQUESTS -
  LOANS_PER_TICK * TYPICAL_SUBREQUESTS_PER_LOAN -
  MARK_SUBREQUESTS;

/** Who is subscribed, and how. `null` = no subscription row at all. */
let subscriberFor: (wallet: string) => Record<string, unknown> | null;

/** A subscriber on both rails — four sends for a loan with two of them. */
function bothRails(wallet: string) {
  return {
    wallet,
    push_channel: '0xchannel',
    tg_chat_id: '12345',
    locale: 'en',
    notify_maturity_approaching: 1,
  };
}

/**
 * What the stubbed chain answers for one loan. `null` = that sub-call failed.
 *
 * The struct carries the PERIOD fields as well as id and status, because the
 * rule now checks that the checkpoint the lane is about to speak about is the
 * one the chain is still on (#2213 r12 `4013387394`). `chainSettledAt` lets a
 * case move the chain's last settlement without touching the stored row —
 * which is exactly the "they just paid, the indexer has not caught up" shape.
 */
let answer: (
  loanId: number,
) =>
  | {
      id: bigint;
      status: number;
      periodicInterestCadence?: number;
      lastPeriodicInterestSettledAt?: number;
      startTime?: bigint;
    }
  | null;
/** When set, the whole batched call throws — the RPC being unreachable. */
let batchError: Error | null = null;
/** When set, the Nth batched call (1-based) and every later one throws. */
let failBatchFrom: number | null = null;
/** How many batched `aggregate3` calls the lane made this run. */
let batchedReads = 0;
/** What the stubbed RPC reports as its current head. */
let headBlock: bigint;
/** What the stubbed RPC says it IS. `null` → it answers with the chain asked for. */
let reportedChainId: number | null;
/** When set, the identity probe cannot answer at all. */
let identityThrows: boolean;
/** How many identity probes actually went out — a chain skipped must spend none. */
let identityProbes = 0;
/** When set, stamping the checkpoint throws — the delivery still happened. */
let stampThrows: boolean;
/** When set, the loan scan sees nothing — used to warm caches without doing work. */
let warmupOnly: boolean;
/** What the chain says its periodic-interest master switch is. */
let periodicEnabled: boolean;
/** When set, the config read throws — so the switch's state is UNKNOWN. */
let configThrows: boolean;
/** How many config reads the lane issued — the switch must cost no extra call. */
let configReads = 0;
/** The block each config read was pinned to — it must be the pass's one anchor. */
const configPinnedAt: (bigint | undefined)[] = [];
/** Whether the diamond reports itself PAUSED — settlement reverts before the switch. */
let diamondPaused: boolean;
/** When set, the pause read throws — so whether settlement is open is UNKNOWN. */
let pauseThrows: boolean;
/** The block each pause read was pinned to. */
const pauseReads: (bigint | undefined)[] = [];
/** The protocol's pause-interval log, as `getPauseIntervals` returns it (#2808). */
let pauseLog: { start: bigint; end: bigint; pausedBefore: bigint }[];
/** What the pause-log read does instead of answering: throw, or revert as a
 *  Diamond without the loan clock does (`FunctionDoesNotExist`). */
let pauseLogFails: 'throws' | 'unrouted' | null;
/** The block each pause-log read was pinned to, and the page it asked for. */
const pauseLogReads: { blockNumber?: bigint; count: bigint }[] = [];
/** What the shared database says the indexer has scanned this chain through. */
let indexedBlock: number | null;
/** Whether reading the indexer cursor FAILS (a different thing from absent). */
let cursorReadFails: boolean;
/** Which of the lane's OWN cursor kinds fails to WRITE, if any. */
let cursorWriteFails: string | null;
/** The rotation position, surviving across ticks like D1 does. */
const scanOffsets = new Map<string, number>();
/**
 * #2230 — the examination marks on each loan row, keyed `chain:loan`, and
 * surviving across ticks the way the columns do. The fixtures' rows carry
 * none, so the candidate query merges these in as the database would.
 */
const marks = new Map<string, { lap: number; checkpoint: number }>();
/**
 * #2230 — each chain's pass record (`prenotify_pass`), keyed by chain id and
 * surviving across ticks like the table does. The candidate query returns it
 * on every row, as its two scalar subselects do.
 */
const passes = new Map<
  number,
  { lap: unknown; startedAt: unknown; completedAt: unknown }
>();
/** When set, the mark write fails — the examinations are not recorded. */
let markThrows = false;
/** When set, the pass-record write fails — the pass cannot begin. */
let passThrows = false;
/**
 * Each D1 batch the lane sent that WRITES, in order, as the kinds of its
 * statements: `begin`, `mark`, `complete`. The read batch every tick sends
 * (candidates and the pass record) is not listed.
 */
const d1Batches: string[][] = [];
/**
 * Mark loans examined in a pass, as a pass the lane ran earlier would have,
 * and record that pass as the chain's pass in progress, begun at `startedAt`.
 */
function markAs(lap: number, ids: number[], startedAt = NOW - 3600) {
  passes.set(84532, { lap, startedAt, completedAt: null });
  for (const id of ids) {
    const settledAt = settledAtOf.get(id);
    if (settledAt === undefined) throw new Error(`no fixture loan ${id}`);
    marks.set(`84532:${id}`, { lap, checkpoint: settledAt + 30 * DAY });
  }
}
/** Blocks the batched read was pinned to, so the pin can be asserted. */
const pinnedAt: (bigint | undefined)[] = [];
/** The rows D1 hands back for the loan scan, in the order it hands them back. */
let loanRows: Record<string, unknown>[] = [];
/** Per-chain override of the above, for the multi-chain allowance tests. */
let loanRowsByChain: Record<number, Record<string, unknown>[]> | null = null;

vi.mock('viem', async (importOriginal) => {
  const actual = await importOriginal<typeof import('viem')>();
  const { LoanFacetABI } = await import('@vaipakam/contracts/abis');
  const abi = LoanFacetABI as import('viem').Abi;

  /** A Loan struct of the right SHAPE with every field at zero. */
  const zeroFor = (t: { type: string; components?: { name: string; type: string }[] }): unknown => {
    const arr = /^(.*)\[(\d*)\]$/.exec(t.type);
    if (arr) {
      const inner = { ...t, type: arr[1]! };
      const n = arr[2] ? Number(arr[2]) : 0;
      return Array.from({ length: n }, () => zeroFor(inner));
    }
    if (t.type === 'tuple') {
      return Object.fromEntries((t.components ?? []).map((c) => [c.name, zeroFor(c)]));
    }
    if (t.type === 'address') return '0x0000000000000000000000000000000000000000';
    if (t.type === 'bool') return false;
    if (t.type === 'string') return '';
    if (t.type === 'bytes') return '0x';
    if (t.type.startsWith('bytes')) return `0x${'00'.repeat(Number(t.type.slice(5)))}`;
    return 0n;
  };
  const outputs = (
    abi.find((e) => e.type === 'function' && e.name === 'getLoanDetails') as {
      outputs: { type: string; components?: { name: string; type: string }[] }[];
    }
  ).outputs;

  return {
    ...actual,
    // The transport is tagged with its URL so the stubbed client can answer
    // `eth_chainId` as the chain that URL is configured for — the lane now
    // refuses an endpoint that says it is a different chain (#2213 r14
    // `4013761179`), so a stub answering one id for every chain would look
    // like a mis-pointed secret on all but the first.
    http: (url: string) => ({ __stubUrl: url }),
    createPublicClient: ({ transport }: { transport: { __stubUrl: string } }) => ({
      getChainId: async () => {
        identityProbes += 1;
        if (identityThrows) throw new Error('transport down');
        return reportedChainId ?? Number(/stub-(\d+)/.exec(transport.__stubUrl)?.[1] ?? 84532);
      },
      getBlockNumber: async () => headBlock,
      readContract: async ({
        functionName,
        args,
        blockNumber,
      }: {
        functionName: string;
        args?: readonly unknown[];
        blockNumber?: bigint;
      }) => {
        if (functionName === 'paused') {
          pauseReads.push(blockNumber);
          if (pauseThrows) throw new Error('pause read failed');
          return diamondPaused;
        }
        if (functionName === 'getPauseIntervals') {
          const [from, count] = args as readonly [bigint, bigint];
          pauseLogReads.push({ blockNumber, count });
          if (pauseLogFails === 'throws') throw new Error('pause log read failed');
          if (pauseLogFails === 'unrouted') {
            // The structural shape `isFunctionDoesNotExistRevert` reads.
            const err = new Error('reverted') as Error & {
              walk: (fn: (x: unknown) => boolean) => unknown;
            };
            const node = { name: 'ContractFunctionRevertedError', raw: '0xa9ad62f8' };
            err.walk = (fn) => (fn(node) ? node : null);
            throw err;
          }
          return [
            pauseLog.slice(Number(from), Number(from + count)),
            BigInt(pauseLog.length),
          ];
        }
        if (functionName === 'getPeriodicInterestConfig') {
          configReads += 1;
          configPinnedAt.push(blockNumber);
          if (configThrows) throw new Error('config read failed');
          // [symbol, threshold, preNotify, periodicEnabled]
          return ['0x00', 0n, 3, periodicEnabled];
        }
        if (functionName !== 'aggregate3') {
          throw new Error(`the lane must batch its reads; saw a bare ${functionName}`);
        }
        if (batchError) throw batchError;
        batchedReads += 1;
        if (failBatchFrom !== null && batchedReads >= failBatchFrom) {
          throw new Error('rpc gave out mid-pass');
        }
        pinnedAt.push(blockNumber);
        const calls = (args?.[0] ?? []) as { callData: `0x${string}` }[];
        return calls.map((c) => {
          const decoded = actual.decodeFunctionData({ abi, data: c.callData });
          const loanId = Number((decoded.args as readonly unknown[])[0]);
          const a = answer(loanId);
          if (!a) return { success: false, returnData: '0x' as const };
          const loan = { ...(zeroFor(outputs[0]!) as Record<string, unknown>), ...a };
          return {
            success: true,
            returnData: actual.encodeFunctionResult({
              abi,
              functionName: 'getLoanDetails',
              result: loan as never,
            }),
          };
        });
      },
    }),
  };
});

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86_400;

/** The stored `last_period_settled_at` for a loan, so the stub can agree with it. */
const settledAtOf = new Map<number, number>();

/** One periodic loan, due inside the window, never pre-notified. */
function periodicLoan(loanId: number, settledAt: number) {
  settledAtOf.set(loanId, settledAt);
  return {
    loan_id: loanId,
    chain_id: 84532,
    lender: '0x1111111111111111111111111111111111111111',
    borrower: '0x2222222222222222222222222222222222222222',
    // The chain's zero struct starts at 0 too, so stored and chain agree.
    start_time: 0,
    periodic_interest_cadence: 1,
    last_period_settled_at: settledAt,
    period_pre_notified_at: null,
  };
}

const dueLoan = periodicLoan(7, NOW - 29 * DAY);

/** Ten due loans, ids DESCENDING with the deadline, handed back FARTHEST FIRST. */
function tenLoans() {
  // k = 0 is nearest (settled longest ago), and carries the highest id — so
  // neither row order nor id order accidentally produces the right answer.
  const loans = Array.from({ length: 10 }, (_, k) =>
    periodicLoan(100 - k, NOW - 29 * DAY + k * 3600),
  );
  return loans.reverse();
}


/** Run with the clock pinned to a minute of the given parity. */
async function atMinute(minute: number, extra: Record<string, unknown> = {}) {
  vi.useFakeTimers();
  const m = Math.floor(Date.now() / 60_000);
  vi.setSystemTime((m - (m % 2) + minute) * 60_000);
  try {
    return await run(extra);
  } finally {
    vi.useRealTimers();
  }
}

/** The Telegram state object as pre-notify reads it: one `chatsOf` per
 *  subscriber, answered from `subscriberFor`'s `tg_chat_id`. Set
 *  `tgStateThrows` to make the read fail. */
let tgStateThrows = false;
/** The wallet whose settings row cannot be read, and how often it was tried. */
let settingsReadFailsFor: string | null = null;
let settingsReadFailures = 0;
function tgStateFake() {
  const stub = {
    async chatsOf(pairs: { wallet: string; chainId: number }[]) {
      if (tgStateThrows) throw new Error('state object unavailable');
      return pairs.map((p) => {
        const row = subscriberFor(p.wallet);
        const chat = row?.tg_chat_id;
        return typeof chat === 'string' ? chat : null;
      });
    },
    async chatMarksOf(pairs: { wallet: string; chainId: number }[]) {
      const chats = await stub.chatsOf(pairs);
      return chats.map((chatId) => ({ chatId, mark: null }));
    },
  };
  return { idFromName: () => 'global', get: () => stub };
}

function env(extra: Record<string, unknown> = {}) {
  const writes: { sql: string; params: unknown[] }[] = [];
  const DB = {
    prepare(sql: string) {
      const isLoanScan = sql.includes('periodic_interest_cadence') && sql.includes('FROM loans');
      // The loan scan binds the chain id first, so a multi-chain test can hand
      // each chain its own rows.
      const rowsFor = (params: unknown[]) => {
        if (!isLoanScan || warmupOnly) return [];
        const chainId = Number(params[0]);
        const rows = loanRowsByChain?.[chainId] ?? (loanRowsByChain ? [] : loanRows);
        return rows.map((r) => {
          const m = marks.get(`${chainId}:${Number(r.loan_id)}`);
          return {
            prenotify_examined_lap: m?.lap ?? 0,
            prenotify_examined_checkpoint: m?.checkpoint ?? 0,
            ...r,
          };
        });
      };
      const record = (params: unknown[]) => {
        if (!sql.trim().startsWith('SELECT')) writes.push({ sql, params });
      };
      const isSubscriberLookup = sql.includes('FROM user_thresholds');
      const isIndexerCursor =
        sql.includes('FROM indexer_cursor') && sql.includes('kind = ?');
      const isCursorWrite = sql.includes('INSERT INTO indexer_cursor');
      // #2230 — the mark write, modelled the way SQLite applies it: every loan
      // in the JSON array gets this pass, this time and its own period. The
      // statement itself is run against real SQLite in
      // periodicPreNotifyMarks.test.ts; this fake only has to keep the state.
      const isMarkWrite = sql.includes('prenotify_examined_lap = ?1');
      const isPassWrite = sql.includes('INSERT INTO prenotify_pass');
      const isPassComplete = sql.includes('UPDATE prenotify_pass');
      const isPassDrop = sql.includes('DELETE FROM prenotify_pass');
      const isPassRead = sql.includes('FROM prenotify_pass') && sql.trim().startsWith('SELECT');
      const kind = isPassWrite ? 'begin' : isMarkWrite ? 'mark' : isPassComplete ? 'complete' : 'other';
      const leaf = (params: unknown[]) => ({
        sql,
        kind,
        all: async () => {
          if (isPassRead) {
            const p = passes.get(Number(params[0]));
            return {
              results: p
                ? [{ lap: p.lap, started_at: p.startedAt, completed_at: p.completedAt }]
                : [],
            };
          }
          return { results: rowsFor(params) };
        },
        first: async () => {
          if (isIndexerCursor) {
            const kind = String(params[1] ?? '');
            if (kind.startsWith('prenotify_')) {
              // The lane's OWN rows — scan position and rotation leader —
              // which persist across ticks exactly as D1 does.
              const at = scanOffsets.get(`${kind}:${Number(params[0])}`);
              return at === undefined ? null : { last_block: at };
            }
            if (cursorReadFails) throw new Error('D1_ERROR: cursor unavailable');
            return indexedBlock === null ? null : { last_block: indexedBlock };
          }
          if (isSubscriberLookup && settingsReadFailsFor === String(params[1] ?? '')) {
            settingsReadFailures += 1;
            throw new Error('D1_ERROR: transient');
          }
          return isSubscriberLookup ? subscriberFor(String(params[1] ?? '')) : null;
        },
        run: async () => {
          if (stampThrows && sql.includes('period_pre_notified_at')) {
            throw new Error('D1_ERROR: write failed');
          }
          if (isMarkWrite) {
            if (markThrows) throw new Error('D1_ERROR: mark write failed');
            const [lap, chainId, json] = params as [number, number, string];
            for (const [loanId, checkpoint] of JSON.parse(json) as [number, number][]) {
              marks.set(`${chainId}:${loanId}`, { lap, checkpoint });
            }
            record(params);
            return { meta: { changes: 0 } };
          }
          if (isPassWrite) {
            if (passThrows) throw new Error('D1_ERROR: pass write failed');
            const [chainId, lap, startedAt] = params as [number, number, number];
            passes.set(chainId, { lap, startedAt, completedAt: null });
            record(params);
            return { meta: { changes: 0 } };
          }
          if (isPassComplete) {
            if (passThrows) throw new Error('D1_ERROR: pass write failed');
            const [chainId, lap, at] = params as [number, number, number];
            const p = passes.get(chainId);
            if (p && p.lap === lap && p.completedAt === null) passes.set(chainId, { ...p, completedAt: at });
            record(params);
            return { meta: { changes: 0 } };
          }
          if (isPassDrop) {
            passes.delete(Number(params[0]));
            record(params);
            return { meta: { changes: 0 } };
          }
          if (isCursorWrite && String(params[1] ?? '').startsWith('prenotify_')) {
            if (cursorWriteFails === String(params[1])) {
              throw new Error('D1_ERROR: cursor write failed');
            }
            scanOffsets.set(`${String(params[1])}:${Number(params[0])}`, Number(params[2]));
          }
          record(params);
          return { meta: { changes: 0 } };
        },
      });
      return { bind: (...params: unknown[]) => leaf(params), ...leaf([]) };
    },
    // D1's batch: one request, applied whole or not at all. The fake keeps
    // the all-or-nothing half by restoring the lane's state on a failure.
    async batch(
      stmts: { sql: string; kind: string; run: () => Promise<unknown>; all: () => Promise<unknown> }[],
    ) {
      const savedMarks = new Map(marks);
      const savedPasses = new Map(passes);
      const reads = stmts.every((st) => st.sql.trim().startsWith('SELECT'));
      if (!reads) d1Batches.push(stmts.map((st) => st.kind));
      try {
        const out = [];
        for (const st of stmts) {
          out.push(st.sql.trim().startsWith('SELECT') ? await st.all() : await st.run());
        }
        return out;
      } catch (err) {
        marks.clear();
        for (const [k, v] of savedMarks) marks.set(k, v);
        passes.clear();
        for (const [k, v] of savedPasses) passes.set(k, v);
        throw err;
      }
    },
  };
  return {
    env: {
      DB,
      // #1722 — the chat now lives in the agent's Telegram state object, not
      // on the subscriber row. The fake answers from the row the test
      // describes, so each test still states its rails in one place.
      TG_STATE: tgStateFake(),
      RPC_BASE_SEPOLIA: 'https://stub-84532.invalid',
      // Both rails configured, so a reminded loan costs the full four sends
      // the lane reserves for one.
      PUSH_ALERTS_OFFERED: 'true',
      PUSH_CHANNEL_PK: '0xpk',
      TG_BOT_TOKEN: 'bot-token',
      FRONTEND_ORIGIN: 'https://app.example',
      ...extra,
    } as never,
    writes,
  };
}

/**
 * PAY THE COLD IMPORT ONCE, OUTSIDE ANY TEST'S DEADLINE (#2213 r7
 * `4012662256`). `run()` calls `vi.resetModules()` and re-imports the lane,
 * and while the module REGISTRY is cleared each time, the transform is cached
 * — so only the first import is expensive. Left inside the first test it put a
 * multi-second transform under a five-second deadline, which review observed
 * failing twice at ~5.0s and ~5.3s. Worse than the flake itself is what
 * follows it: the timed-out case goes on to restore the warning spy while the
 * NEXT case is running, so one slow import fails two tests and the second
 * failure looks unrelated to the first.
 */
beforeAll(async () => {
  await import('../src/periodicPreNotify');
}, 30_000);

async function run(extra: Record<string, unknown> = {}) {
  vi.resetModules();
  const { env: e, writes } = env(extra);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  warn.mockClear();
  let said: string;
  try {
    const mod = await import('../src/periodicPreNotify');
    await mod.runPeriodicPreNotify(e).catch(() => undefined);
  } finally {
    // RESTORED ON THE WAY OUT, whatever happened. A spy left installed by a
    // throwing or timing-out case is what turns one failure into two, and the
    // second one names a test that is fine.
    said = warn.mock.calls.map((c) => c.join(' ')).join('\n');
    warn.mockRestore();
  }
  // `UPDATE loans SET period_pre_notified_at = ?, updated_at = ? WHERE chain_id = ? AND loan_id = ?`
  const stamps = writes
    .filter((w) => w.sql.includes('period_pre_notified_at'))
    .map((w) => ({ chainId: Number(w.params[2]), loanId: Number(w.params[3]) }));
  return { writes, said, stamps, stamped: stamps.map((s) => s.loanId) };
}

/**
 * Two invocations in ONE module instance, so the identity cache is WARM on
 * the second — which `run()` cannot show, since it resets modules each time.
 */
async function runTwiceWarm(extra: Record<string, unknown> = {}) {
  vi.resetModules();
  const mod = await import('../src/periodicPreNotify');
  // The first invocation exists only to WARM the identity cache: it sees no
  // due loans, so it stamps nothing and saves no scan position, and the
  // second invocation faces a full window with a warm probe — which is the
  // configuration the admission test is about.
  warmupOnly = true;
  const first = env(extra);
  await mod.runPeriodicPreNotify(first.env).catch(() => undefined);
  warmupOnly = false;
  const second = env(extra);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  warn.mockClear();
  sends.length = 0;
  let said: string;
  try {
    await mod.runPeriodicPreNotify(second.env).catch(() => undefined);
  } finally {
    // READ BEFORE RESTORING, as `run()` does. This used to read `mock.calls`
    // on the line AFTER `mockRestore()`, and vitest's restore resets the mock
    // state — so `said` was the empty string on every path and the one
    // assertion that consumed it (`not.toContain('skipped')`) could not fail.
    // Found in r27 while re-deriving the cost model: the warm-admission case
    // was silently passing on a run where the trailing chain WAS skipped.
    // That is the eighth "test passed for the wrong reason" in this PR, and
    // the first one in the harness rather than in a case.
    said = warn.mock.calls.map((c) => c.join(' ')).join('\n');
    warn.mockRestore();
  }
  const stamps = second.writes
    .filter((w) => w.sql.includes('period_pre_notified_at'))
    .map((w) => ({ chainId: Number(w.params[2]), loanId: Number(w.params[3]) }));
  return { said, stamps };
}

beforeEach(() => {
  // AGREES WITH THE STORED ROW by default: the ordinary case is a chain and an
  // index that are in step, and every pre-r12 case was written assuming it.
  answer = (id) => ({
    id: BigInt(id),
    status: 0,
    periodicInterestCadence: 1,
    lastPeriodicInterestSettledAt: settledAtOf.get(id) ?? 0,
  });
  batchError = null;
  failBatchFrom = null;
  batchedReads = 0;
  pinnedAt.length = 0;
  headBlock = 1_000n;
  reportedChainId = null;
  identityThrows = false;
  identityProbes = 0;
  stampThrows = false;
  warmupOnly = false;
  periodicEnabled = true;
  configThrows = false;
  configReads = 0;
  configPinnedAt.length = 0;
  diamondPaused = false;
  pauseThrows = false;
  pauseReads.length = 0;
  pauseLog = [];
  pauseLogFails = null;
  pauseLogReads.length = 0;
  pushBodies.length = 0;
  indexedBlock = 900;
  cursorReadFails = false;
  cursorWriteFails = null;
  scanOffsets.clear();
  marks.clear();
  passes.clear();
  tgStateThrows = false;
  settingsReadFailsFor = null;
  settingsReadFailures = 0;
  d1Batches.length = 0;
  markThrows = false;
  passThrows = false;
  sends.length = 0;
  pushAttemptFor = () => 'accepted';
  tgAccepts = 'accepted';
  subscriberFor = (w) => bothRails(w);
  loanRows = [dueLoan];
  loanRowsByChain = null;
});

describe('periodic pre-notify checks the chain before an unretractable send', () => {
  it('does not remind when the chain says the loan has ended', async () => {
    // Status 1 = Repaid. The stored row still says active — that IS the
    // defect this guards, and the reason a stored-status check is not enough.
    answer = (id) => ({ id: BigInt(id), status: 1, periodicInterestCadence: 1 });
    const { stamped, said } = await run();
    // Nothing stamped: no delivery happened, so the checkpoint stays open for
    // a later tick if the row turns out to be right after all.
    expect(stamped).toEqual([]);
    expect(said).toContain('reports status 1');
  });

  it('does not remind when the whole batched read FAILS', async () => {
    // Sending on a failed read would choose the unretractable outcome on no
    // evidence. Skipping costs a tick, and the window is days wide.
    batchError = new Error('rpc unavailable');
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(said).toContain('status read');
  });

  it('does not put the RPC URL in the log when the read fails', async () => {
    // #2213 r5 `4012300079`. viem's HttpRequestError carries the full request
    // URL — API key and all — near the START of its message, so truncating is
    // not redaction. Only bounded fields may be logged.
    const err = Object.assign(
      new Error('HTTP request failed.\nURL: https://rpc.example/v1/SUPERSECRETKEY'),
      { name: 'HttpRequestError', status: 429 },
    );
    batchError = err;
    const { said } = await run();
    expect(said).not.toContain('SUPERSECRETKEY');
    expect(said).not.toContain('rpc.example');
    // Still useful: the class and the status are what an operator separates on.
    expect(said).toContain('HttpRequestError');
    expect(said).toContain('HTTP 429');
  });

  it('does not remind when the batch returns but THIS loan’s sub-call failed', async () => {
    // `aggregate3` reports per-call success, so one unreadable loan must not
    // cost the rest of the slice its reminders — nor be treated as an answer.
    answer = () => null;
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(said).toContain('status read');
  });

  it('proceeds when the chain confirms the loan is still open', async () => {
    // The ordinary case must not be collateral damage of the guard.
    const { stamped, said } = await run();
    expect(stamped).toEqual([7]);
    expect(said).not.toContain('reports status');
    expect(said).not.toContain('status read');
  });

  it('does not remind on the ZERO STRUCT of a loan the chain has never had', async () => {
    // #2213 r4 `4012114089`. `getLoanDetails` does not revert for an unknown
    // id — it returns the mapping's zero struct, whose status is 0, which is
    // Active. So the orphaned row this whole feature exists to catch reads
    // back as a healthy running loan unless `id` is checked. The
    // reconciliation reader has rejected the zero struct since #2190; asking
    // the chain in a second place meant carrying the rule there too, and the
    // first version did not.
    answer = () => ({ id: 0n, status: 0, periodicInterestCadence: 1 });
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(said).toContain('no such loan');
  });

  it('does not remind on FallbackPending, which cannot be settled', async () => {
    // #2213 r4 `4012114096`. Non-terminal is not the same as eligible:
    // `settlePeriodicInterest` accepts only `Active` and reverts on anything
    // else, so "your payment is due" here invites an action the contract
    // refuses. Eligibility is the ACTION's precondition, not generic liveness.
    answer = (id) => ({ id: BigInt(id), status: 4, periodicInterestCadence: 1 });
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(said).toContain('reports status 4');
  });

  it('treats a status this build does not recognise as ended', async () => {
    // An allow-list of open states, not a deny-list of terminal ones: a
    // member appended to the enum must not silently become "still running"
    // in a lane that messages users about running loans.
    answer = (id) => ({ id: BigInt(id), status: 99, periodicInterestCadence: 1 });
    const { said } = await run();
    expect(said).toContain('reports status 99');
  });
});

describe('an endpoint that may not be the chain it claims', () => {
  it('sends nothing when the RPC answers a DIFFERENT chain id', async () => {
    // #2213 r14 `4013761179`. An `RPC_*` secret swapped to a foreign network
    // — head past our cursor, plausible state at the same address — answers
    // every read below confidently and wrongly, certifying a foreign loan as
    // running. The indexer has refused this configuration before reading
    // state since #1415; this lane became authoritative in r11 and did not.
    reportedChainId = 1; // Ethereum, not Base Sepolia
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(sends).toEqual([]);
    expect(batchedReads).toBe(0); // it never gets as far as asking
    expect(said).toContain('not this chain');
  });

  it('checks identity BEFORE the chain gets to influence the candidate set', async () => {
    // #2213 r16 `4014095561`. The identity probe used to run after the
    // lead-time read, and an empty candidate window returns before it — so a
    // foreign deployment answering a shorter notification window could empty
    // the set and skip the check on its own identity, suppressing every
    // reminder on the chain for as long as the secret stayed wrong. A
    // precondition a later step can skip is not a precondition.
    reportedChainId = 1;
    loanRows = []; // nothing due, so the old order would have returned early
    const { said } = await run();
    expect(said).toContain('not this chain');
  });

  it('sends nothing when the RPC cannot say which chain it serves', async () => {
    // An endpoint that cannot answer could BE the mis-pointed one, so an
    // unanswered identity probe stops the chain exactly as a mismatch does.
    // Same rule as the cursor read: an unanswered question is not an answer.
    identityThrows = true;
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(batchedReads).toBe(0);
    expect(said).toContain('could not confirm which chain it serves');
  });
});

describe('a head that cannot confirm anything', () => {
  it('sends nothing when the RPC is behind what the platform has indexed', async () => {
    // #2213 r11 `4013218986`. The chain check exists to catch a stored row
    // whose ending was missed. An endpoint behind the indexer's own cursor
    // still reports such a loan as running, so the check passes and the lane
    // sends the very reminder it was built to withhold — a check that
    // endorses the wrong answer is worse than no check.
    headBlock = 800n;
    indexedBlock = 900;
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(sends).toEqual([]);
    expect(batchedReads).toBe(0); // it does not even ask
    expect(said).toContain('behind the indexed cursor');
  });

  it('proceeds, and pins the read, when the head covers the indexed state', async () => {
    // The ordinary case, and the pin: every loan in a batch is read at ONE
    // block, so a load-balanced endpoint answering one chunk from a node
    // several blocks behind another errors instead of quietly mixing states.
    headBlock = 1_000n;
    indexedBlock = 900;
    const { stamped } = await run();
    expect(stamped).toEqual([7]);
    expect(pinnedAt).toEqual([1_000n]);
  });

  it('sends nothing when the cursor cannot be READ, which is not the same as absent', async () => {
    // #2213 r12 `4013387361`. A transient D1 failure used to look exactly like
    // "no cursor exists" and waved the pass through — so a database hiccup
    // became permission to send on precisely the stale head the comparison
    // exists to catch. An unanswered question is not an answer.
    cursorReadFails = true;
    headBlock = 800n; // and the head IS behind, so the guard matters here
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(batchedReads).toBe(0);
    expect(said).toContain('could not read the indexer cursor');
  });

  it('sends NOTHING when there is no cursor row for this chain at all', async () => {
    // INVERTED IN r29 (`4016866279`), and the old reasoning is worth keeping
    // because it is half right. It said a chain the indexer has never scanned
    // has no cursor to be behind, so blocking would silence a fresh
    // deployment for a comparison that could say nothing. True — and it
    // proves too much: on that chain there are no stored loans either, so
    // nothing would be sent whatever this returns. The absence costs nothing
    // to respect.
    //
    // Where the absence does NOT explain itself — a partial restore, a
    // deleted row — stored loans exist whose freshness cannot be
    // established, and a lagging RPC will report one of them active at an
    // older head. That is the send this comparison exists to stop, and the
    // cheap reading of "no row" was permission to make it.
    //
    // This case is exactly that shape: a stored loan AND no cursor. Nothing
    // goes out.
    indexedBlock = null;
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(sends).toEqual([]);
    expect(said).toContain('no indexer cursor row');
  });

  it('still says WHICH of the two happened — absent is not unreadable', async () => {
    // r12 `4013387361` established that these must not collapse, and r29 did
    // not retire it: the two now take the same ACTION and keep different
    // DIAGNOSES, because a failed read clears on its own and a row that is
    // gone does not. Folding them into one message would rediscover r12's
    // defect through the opposite door.
    indexedBlock = null;
    const absent = await run();
    cursorReadFails = true;
    const unreadable = await run();
    expect(absent.said).toContain('no indexer cursor row');
    expect(absent.said).toContain('does not clear on its own');
    expect(unreadable.said).toContain('could not read the indexer cursor');
    expect(unreadable.said).not.toContain('no indexer cursor row');
    // Same action either way: nothing sent, nothing stamped.
    expect(absent.stamped).toEqual([]);
    expect(unreadable.stamped).toEqual([]);
  });
});

describe('what counts as a send, and what only looks like one', () => {
  it('does not charge the allowance when the deployment has no Push signer', async () => {
    // #2213 r8 `4012811567`. `sendPush` returns without issuing anything when
    // `PUSH_CHANNEL_PK` is unset, so charging for it spends the allowance on a
    // request that was never made — the r7 failure one layer down, where the
    // condition that decides whether a request happens was not the condition
    // that charged for it.
    loanRows = [dueLoan];
    const { stamped } = await run({ PUSH_CHANNEL_PK: undefined });
    expect(stamped).toEqual([7]);
    // Telegram still goes out for both counterparties; Push does not, and is
    // not charged for.
    expect(sends).toEqual(['tg:12345', 'tg:12345']);
  });

  it('does not count a subscriber with no usable rail as reminded', async () => {
    // #2213 r8 `4012811575`. A row with both rails empty is a real shape the
    // settings upsert produces. It still STAMPS — there is nothing to retry
    // for them, so re-querying every tick is waste — but reporting it as a
    // reminder would let the operator count claim hundreds were told on a
    // tick that sent nothing.
    loanRows = tenLoans();
    subscriberFor = (w) => ({
      wallet: w,
      push_channel: null,
      tg_chat_id: null,
      locale: 'en',
      notify_maturity_approaching: 1,
    });
    const { stamped, said } = await run();
    expect(sends).toEqual([]);
    // Stamped, which is the semantics this pins — but no longer all ten, and
    // that is the r27 subrequest accounting biting rather than a change here
    // (#2213 r27 `4016129218`). A no-route loan still spends two subscriber
    // lookups and a stamp, and those are subrequests too, so the allowance
    // now reaches fewer of them.
    const fit = loansThatFit(NO_ROUTE_SUBREQUESTS_PER_LOAN);
    expect(fit).toBeLessThan(10); // the cap really does bite in this scenario
    expect(stamped.length).toBe(fit);
    // THIS ASSERTION USED TO BE `toBe('')`, and that was pinning the defect
    // (#2213 r19 `4014677438`). Its own comment said the quiet part: nothing
    // was sent, so the allowance was untouched, so no early-stop summary fired
    // and there was "no warning to read a count out of". A tick that stamps
    // ten loans as handled having reached nobody is precisely what an operator
    // needs told, and the completed-scan path now tells them.
    expect(said).toContain(`${fit} with nobody to tell`);
    expect(said).not.toContain('reminded, 10');
  });

  it('reports only the loans that actually sent, when the tick stops early', async () => {
    // The assertion above cannot see the count, so this one makes the count
    // observable: ten loans with no usable rail, then ten fully subscribed.
    // The subscribed ones exhaust the allowance and the warning fires, and it
    // must say EIGHT reminded out of EIGHTEEN examined — not eighteen.
    // FOUR cheap ones, not ten (#2213 r27 `4016129218`). A no-route loan used
    // to cost nothing, so ten of them in front changed nothing; now each
    // spends two subscriber lookups and a stamp, and ten would consume the
    // tick before it reached a single routed loan. The property under test is
    // unchanged — sends are counted apart from examinations — so the scenario
    // is sized to the real cost model rather than the old belief about it.
    const ids = Array.from({ length: 14 }, (_, k) => 200 - k); // nearest first
    const noRoute = new Set(ids.slice(0, 4));
    const known = new Map<string, number>();
    loanRows = ids
      .map((id, k) => periodicLoan(id, NOW - 29 * DAY + k * 60))
      .reverse()
      .map((r) => {
        const id = r.loan_id as number;
        const lender = `0x${String(id).padStart(40, '1')}`;
        const borrower = `0x${String(id).padStart(40, '2')}`;
        known.set(lender.toLowerCase(), id);
        known.set(borrower.toLowerCase(), id);
        return { ...r, lender, borrower };
      });
    subscriberFor = (w) => {
      const id = known.get(w.toLowerCase());
      if (id === undefined) return null;
      if (noRoute.has(id)) {
        return {
          wallet: w,
          push_channel: null,
          tg_chat_id: null,
          locale: 'en',
          notify_maturity_approaching: 1,
        };
      }
      return bothRails(w);
    };
    const { said } = await run();
    const costs = [
      ...Array(4).fill(NO_ROUTE_SUBREQUESTS_PER_LOAN),
      ...Array(10).fill(TYPICAL_SUBREQUESTS_PER_LOAN),
    ];
    const examined = loansReached(costs);
    const reminded = examined - 4; // the cheap prefix reached nobody
    expect(reminded).toBeGreaterThan(0); // the scenario must still reach some
    expect(sends.length).toBe(reminded * MAX_SENDS_PER_LOAN);
    expect(said).toContain(`${examined} examined, ${reminded} reminded`);
    // #2213 r12 `4013387370`: and the ten unreachable ones are accounted for
    // rather than vanishing between "examined" and "reminded".
    expect(said).toContain('4 with nobody to tell');
  });

  it('does not charge — or count — a Push that never left', async () => {
    // #2213 r9 `4012940120`. A malformed channel key is non-empty, so the
    // rail LOOKS usable; `sendPush` then fails inside and returns quietly. On
    // a deployment misconfigured that way every push behaves like this, so
    // charging on "we called it" spends the whole allowance on requests that
    // never happened and defers the recipients the platform could still reach.
    // FOUR Push-only ones, not ten — see the sizing note on the test above
    // (#2213 r27 `4016129218`). Their Push never leaves, but their two
    // subscriber lookups and stamp do cost, so ten would consume the tick
    // before a routed loan was reached.
    const ids = Array.from({ length: 14 }, (_, k) => 300 - k); // nearest first
    const pushOnly = new Set(ids.slice(0, 4));
    const known = new Map<string, number>();
    loanRows = ids
      .map((id, k) => periodicLoan(id, NOW - 29 * DAY + k * 60))
      .reverse()
      .map((r) => {
        const id = r.loan_id as number;
        const lender = `0x${String(id).padStart(40, '1')}`;
        const borrower = `0x${String(id).padStart(40, '2')}`;
        known.set(lender.toLowerCase(), id);
        known.set(borrower.toLowerCase(), id);
        return { ...r, lender, borrower };
      });
    subscriberFor = (w) => {
      const id = known.get(w.toLowerCase());
      if (id === undefined) return null;
      // The nearest ten are Push-only...
      return pushOnly.has(id) ? { ...bothRails(w), tg_chat_id: null } : bothRails(w);
    };
    // ...and their Push is the one that never leaves.
    pushAttemptFor = (subscriber) => {
      const id = known.get(subscriber.toLowerCase());
      return id !== undefined && pushOnly.has(id) ? 'not-requested' : 'accepted';
    };
    const { said, stamped } = await run();
    const costs = [
      // Push-only, the push never leaves, and since r30 they are OWED another
      // tick rather than stamped — so two lookups and nothing else.
      ...Array(4).fill(OPTED_OUT_SUBREQUESTS_PER_LOAN),
      ...Array(10).fill(TYPICAL_SUBREQUESTS_PER_LOAN),
    ];
    const examined = loansReached(costs);
    const reminded = examined - 4;
    expect(reminded).toBeGreaterThan(0);
    // Nothing went out for the Push-only prefix; the routed ones spend sends.
    expect(sends.filter((s) => s.startsWith('push:')).length).toBe(reminded * 2);
    expect(sends.length).toBe(reminded * MAX_SENDS_PER_LOAN);
    // The ones whose only rail never left are NOT among the reminded.
    // Charging on truthiness gave them the allowance and called them reminded.
    expect(said).toContain(`${examined} examined, ${reminded} reminded`);
    // AND THEY ARE NOT STAMPED (#2213 r30 `4017166970`). They used to be,
    // which wrote off their reminder for good: the subscriber ASKED for a
    // rail this deployment cannot currently use, and an operator repairing
    // the secret or the dependency inside the window could then deliver it.
    // Marking them handled while delivering nothing is the failure the spec
    // names, and r29's own fix is what exposed it here — reporting the rail
    // as `not-requested` left them with nothing that said they were owed.
    for (const id of pushOnly) expect(stamped).not.toContain(id);
  });

  it('does not remind about a period the chain has already moved past', async () => {
    // #2213 r12 `4013387394`. The loan is legitimately ACTIVE and the stored
    // row is legitimately in the window — the borrower simply paid, and the
    // indexer has not caught up. Every earlier condition passes, and the
    // reminder would land moments after the payment. The chain's own
    // `lastPeriodicInterestSettledAt` was already in the answer being read.
    answer = (id) => ({
      id: BigInt(id),
      status: 0,
      periodicInterestCadence: 1,
      // One period further on than the stored row believes.
      lastPeriodicInterestSettledAt: (settledAtOf.get(id) ?? 0) + 30 * DAY,
    });
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(sends).toEqual([]);
    // Named as the chain being AHEAD, which is what makes it self-healing.
    expect(said).toContain('has settled PAST it');
    expect(said).toContain('indexer has not caught up');
  });

  it('separates a checkpoint AHEAD of the chain from the indexer being behind', async () => {
    // #2213 r21 `4015014110`. `periodicInterestEligibility` is a strict
    // equality, so it disqualified both directions — correctly, since neither
    // justifies an unretractable message — but it returned ONE verdict, and
    // the wording and the tally then diagnosed both as index lag.
    //
    // The reverse direction is not lag and does not heal: a settlement indexed
    // and then reorged out, or a corrupted row, leaves the stored checkpoint
    // ahead of the chain, and the active-loan reconciliation does not repair a
    // checkpoint. Telling an operator to wait suppresses that loan's reminders
    // indefinitely while pointing them away from the row that needs them.
    answer = (id) => ({
      id: BigInt(id),
      status: 0,
      periodicInterestCadence: 1,
      // One period BEHIND what the stored row believes.
      lastPeriodicInterestSettledAt: (settledAtOf.get(id) ?? 0) - 30 * DAY,
    });
    loanRows = tenLoans().slice(-3);
    const { stamped, said } = await run();
    // Still disqualifying — nothing is sent either way.
    expect(stamped).toEqual([]);
    expect(sends).toEqual([]);
    // ...but diagnosed as its own thing, with the consequence stated.
    expect(said).toContain('AHEAD of the chain');
    expect(said).toContain('does not heal on its own');
    // And NOT filed as lag, which would say "wait" for something that never
    // resolves.
    expect(said).not.toContain('indexer has not caught up');
    expect(said).toContain('3 with a checkpoint ahead of the chain');
  });

  it('does not call a rejected delivery a reminder', async () => {
    // #2213 r10 `4013087415`. Telegram answering 401 (a rotated token) and the
    // Push SDK throwing are both REQUESTS — charged, because one may have gone
    // — and neither is evidence that anyone was told. Counting them as
    // reminders lets a run report deliveries it has no basis for, which is the
    // number an operator reads while investigating silence.
    tgAccepts = 'refused';
    pushAttemptFor = () => 'failed';
    const ids = Array.from({ length: 12 }, (_, k) => 400 - k);
    loanRows = ids.map((id, k) => periodicLoan(id, NOW - 29 * DAY + k * 60)).reverse();
    const { stamped, said } = await run();
    // Both rails were issued for eight loans, so the allowance is spent and
    // the stamp behaviour is unchanged — nothing here is about who gets told
    // NEXT tick.
    expect(sends.length).toBe(SENDS_PER_TICK);
    expect(stamped.length).toBe(LOANS_PER_TICK);
    // ...and the report says plainly that nobody was confirmed reached.
    expect(said).toContain('0 reminded');
    expect(said).toContain(`${LOANS_PER_TICK} reached nobody`);
    // AND THE TWO KINDS OF FAILURE ARE APART (#2213 r24 `4015538638`). Both
    // rails failed on every loan the allowance reached, but they failed
    // DIFFERENTLY: Telegram answered and refused, which is a credential or a
    // target to fix, while the Push SDK threw, which says nothing about
    // whether the message arrived. One bucket could not tell an operator
    // which of those was happening.
    expect(said).toContain(`${SENDS_PER_TICK / 2} rail(s) unconfirmed`);
    expect(said).toContain(`${SENDS_PER_TICK / 2} refused by the service`);
  });

  it('counts a loan as reminded when EITHER rail is accepted', async () => {
    // The mirror of the case above, so "0 reminded" cannot be passing because
    // the counter is simply stuck at zero. Push fails, Telegram accepts, and
    // the loan is a reminder — one confirmed rail is enough to have told
    // someone.
    pushAttemptFor = () => 'failed';
    tgAccepts = 'accepted';
    // The SAME shape as the case above — twelve loans, both rails issued,
    // eight of them fitting the allowance — so the two differ in exactly one
    // thing: whether Telegram accepted. That is what makes "0 reminded" above
    // a measurement rather than a counter stuck at zero.
    const ids = Array.from({ length: 12 }, (_, k) => 400 - k);
    loanRows = ids.map((id, k) => periodicLoan(id, NOW - 29 * DAY + k * 60)).reverse();
    const { said, stamped } = await run();
    expect(sends.length).toBe(SENDS_PER_TICK);
    expect(stamped.length).toBe(LOANS_PER_TICK);
    expect(said).toContain(`${LOANS_PER_TICK} reminded`);
    expect(said).toContain('0 reached nobody');
    // #2213 r11 `4013218976`: Telegram carried these, and Push failed on every
    // one of them — one failed rail per counterparty. A run that reported only
    // the reminders would hide a deployment-wide Push outage behind a working
    // second channel.
    expect(said).toContain(`${LOANS_PER_TICK * 2} rail(s) unconfirmed`);
  });

  it('does NOT stamp when one side has no route and the other opted out', async () => {
    // THIS ASSERTION IS INVERTED FROM WHAT IT WAS, and the inversion is a
    // deliberate behaviour change rather than a test being bent to fit
    // (#2213 r28). It is called out here, in the release note and in the
    // functional spec, because the old behaviour predates this PR (#1056) and
    // nobody asked for it to change.
    //
    // It used to stamp, on the reasoning that the side with no usable rail
    // "was handled — there is nothing to retry for them". That is true of
    // THEM and says nothing about the other side, who has switched the
    // reminder off and may switch it back on before the deadline. Stamping
    // here spends that person's reminder on their counterparty's missing
    // channel.
    //
    // The P1 of round 28 (`4016565753`) made exactly this argument about a
    // DEFERRED party. Fixing it there and leaving it here would be the
    // symmetric hole this PR keeps rediscovering — the rule applied to the
    // instance that prompted it rather than to the class — so the gate now
    // treats both reasons alike, and this case moves with them.
    //
    // What justifies the stamp is the risk of telling somebody twice, and
    // nothing was sent here at all, so there is no such risk. The
    // per-loan-granularity note in the code says the same thing from the
    // other side: an opted-out party re-enabling mid-window loses this
    // checkpoint only WHEN THE OTHER SIDE WAS NOTIFIED. Nobody was.
    //
    // The cost is that this loan is re-examined each tick for the rest of its
    // window, at two lookups a tick — the same cost a both-opted-out loan has
    // always had, and the scan position still advances past it, so nothing
    // behind it is starved.
    const lender = `0x${'1'.repeat(40)}`;
    const borrower = `0x${'2'.repeat(40)}`;
    loanRows = [{ ...dueLoan, lender, borrower }];
    subscriberFor = (w) =>
      w.toLowerCase() === borrower.toLowerCase()
        ? {
            wallet: w,
            push_channel: null,
            tg_chat_id: null,
            locale: 'en',
            notify_maturity_approaching: 1,
          }
        : { ...bothRails(w), notify_maturity_approaching: 0 };
    const { stamped } = await run();
    expect(sends).toEqual([]);
    expect(stamped).toEqual([]);
  });

  it('still stamps when NEITHER side is owed anything — no route, no subscription', async () => {
    // The neighbouring case, kept explicit so the change above cannot be read
    // as "a loan that sends nothing never stamps". A subscriber with no usable
    // rail and a counterparty with no subscription row at all are both
    // settled: no later tick does anything for either of them, so re-querying
    // every tick for the rest of the window is pure waste.
    const lender = `0x${'3'.repeat(40)}`;
    const borrower = `0x${'4'.repeat(40)}`;
    loanRows = [{ ...dueLoan, lender, borrower }];
    subscriberFor = (w) =>
      w.toLowerCase() === borrower.toLowerCase()
        ? {
            wallet: w,
            push_channel: null,
            tg_chat_id: null,
            locale: 'en',
            notify_maturity_approaching: 1,
          }
        : null;
    const { stamped } = await run();
    expect(sends).toEqual([]);
    expect(stamped).toEqual([7]);
  });
});

describe('the invocation spends a bounded allowance, nearest deadline first', () => {
  // #2213 r5 `4012300071`. A Worker invocation has ~50 outbound subrequests
  // and each reminded loan costs up to four, so the lane caps how many it
  // messages about. A cap without an order is what starves a borrower: the
  // database hands back the same rows every tick, so the ones behind them are
  // never reached and miss the very deadline the reminder was for.

  it('reminds only as many as the allowance permits, and takes the nearest', async () => {
    loanRows = tenLoans();
    const { stamped, said } = await run();
    expect(stamped.length).toBe(LOANS_PER_TICK);
    // THE NEAREST deadlines, in order, however many fit — ids count down from
    // 100, so the ones the allowance reaches are the top `LOANS_PER_TICK`.
    expect([...stamped].sort((a, b) => b - a)).toEqual(
      Array.from({ length: LOANS_PER_TICK }, (_, k) => 100 - k),
    );
    // SAID, with what happens to the rest — a silently dropped reminder is
    // indistinguishable from one that was never due.
    expect(said).toContain('10 loan(s) in the notification window');
    expect(said).toContain(`${LOANS_PER_TICK} examined, ${LOANS_PER_TICK} reminded`);
    expect(said).toContain('outbound-request allowance is down to');
    expect(sends.length).toBe(SENDS_PER_TICK);
  });

  it('matches each answer to the loan it was asked about', async () => {
    // The batch returns an ARRAY, and the candidates are a separate array;
    // pairing them by position is only correct if nothing reorders in
    // between. Here exactly one loan in the middle has ended, so a lane that
    // read the wrong slot would withhold the wrong borrower's reminder —
    // and, worse, send the one it was supposed to withhold.
    // ids 97…100 — the four nearest deadlines. Four, so that with the ended
    // one costing nothing the other three are one whole tick's worth
    // (`LOANS_PER_TICK`) and every one of them is reached: a lane reading the
    // wrong slot then shows up as a wrong id, never as a loan the budget left.
    expect(LOANS_PER_TICK).toBeGreaterThanOrEqual(3);
    loanRows = tenLoans().slice(-4);
    answer = (id) => ({
      id: BigInt(id),
      status: id === 98 ? 1 : 0,
      periodicInterestCadence: 1,
      lastPeriodicInterestSettledAt: settledAtOf.get(id) ?? 0,
    });
    const { stamped, said } = await run();
    expect([...stamped].sort((a, b) => b - a)).toEqual([100, 99, 97]);
    expect(said).toContain('loan=98');
    expect(said).toContain('reports status 1');
  });

  it('is ONE allowance for the whole invocation, not one per chain', async () => {
    // The budget's whole purpose is the invocation's subrequest ceiling,
    // which every chain draws from. A per-chain allowance would let two
    // chains spend sixteen against a limit of about fifty — and then the
    // throw lands in the per-chain catch, costing later chains everything.
    //
    // STATED AS A PROPERTY, not as arithmetic (#2213 r27 `4016129218`). The
    // previous version hand-computed the expected split from the constants,
    // which made it a mirror of the implementation: it failed when the cost
    // model moved even though the behaviour under test had not. What the
    // budget actually promises is observable without knowing any of the
    // numbers — both chains draw from one pool, so giving each of them a
    // window it could finish ALONE leaves the second one short.
    const WINDOW = 3;
    const windowFor = (base: number) =>
      Array.from({ length: WINDOW }, (_, k) => periodicLoan(base - k, NOW - 29 * DAY + k * 60));
    loanRowsByChain = { 84532: windowFor(600), 421614: windowFor(700) };
    // Nobody subscribed, so a loan costs its two lookups and its stamp and
    // nothing more, and the second chain is squeezed rather than shut out
    // entirely — which is the state this test needs to observe. (It was
    // Telegram-only until #2808 added the pause-log read to every chain's
    // opening; at two sends a loan the second chain no longer fit at all.)
    subscriberFor = () => null;
    const { stamps } = await run({ RPC_ARB_SEPOLIA: 'https://stub-421614.invalid' });
    // Both chains were reached: the second got the REMAINDER rather than
    // nothing, which is what distinguishes a shared pool from a pool the first
    // chain drains.
    const perChain = new Map<number, number>();
    for (const s of stamps) perChain.set(s.chainId, (perChain.get(s.chainId) ?? 0) + 1);
    expect(perChain.size).toBe(2);
    // And ONE of them did not finish a window it would have finished on its
    // own — the whole claim. Each window fits comfortably inside a single
    // chain's tick (the first chain proves it by finishing one), so a
    // per-chain allowance would have completed both.
    const finished = [...perChain.values()].filter((n) => n === WINDOW).length;
    const shortChanged = [...perChain.values()].filter((n) => n < WINDOW);
    expect(finished).toBeGreaterThan(0);
    expect(shortChanged.length).toBe(1);
    expect(stamps.length).toBeLessThan(2 * WINDOW);
  });

  it('leads with a different chain on each invocation, remembering which', async () => {
    // #2213 r13 `4013571003`. This rotation was `minute % chains.length` —
    // the same clock aliasing r12 retired one level down, which I left in
    // place here without noticing. At a `*/3` schedule with three chains the
    // minute is always a multiple of three, so one chain leads every tick and
    // could hold the shared allowance forever. It is remembered now, so this
    // test manipulates no clock: two consecutive invocations, different
    // leaders.
    const rows = Array.from({ length: 10 }, (_, k) =>
      periodicLoan(100 - k, NOW - 29 * DAY + k * 3600),
    ).reverse();
    loanRowsByChain = { 84532: rows, 421614: rows };
    const first = await run({ RPC_ARB_SEPOLIA: 'https://stub-421614.invalid' });
    const second = await run({ RPC_ARB_SEPOLIA: 'https://stub-421614.invalid' });
    const leaderOf = (stamps: { chainId: number }[]) => stamps[0]?.chainId;
    expect(leaderOf(first.stamps)).toBeDefined();
    expect(leaderOf(second.stamps)).toBeDefined();
    expect(leaderOf(first.stamps)).not.toBe(leaderOf(second.stamps));
  });

  it('scans PAST loans the chain rejects, in the same tick', async () => {
    // #2213 r6 `4012464544`. Round 5 read and messaged inside ONE slice of
    // `budget.remaining`, so a rejected candidate held a read slot while
    // spending no allowance. Eight orphans at the head of the deadline order
    // therefore filled the slice on every tick, forever, and the eligible
    // loans behind them were never looked at — a cap meant to defer a loan by
    // a tick deferred those indefinitely.
    loanRows = tenLoans(); // ids 100…91, nearest deadline first
    // The nearest eight are orphans: the chain has no such loan. The two
    // behind them are healthy and inside their own window.
    const orphans = new Set([100, 99, 98, 97, 96, 95, 94, 93]);
    answer = (id) => ({
      id: orphans.has(id) ? 0n : BigInt(id),
      status: 0,
      periodicInterestCadence: 1,
      lastPeriodicInterestSettledAt: settledAtOf.get(id) ?? 0,
    });
    const { stamped, said } = await run();
    expect([...stamped].sort((a, b) => b - a)).toEqual([92, 91]);
    expect(said).toContain('no such loan');
    // One batch covered all ten — the scan does not pay a read per loan to do
    // this.
    expect(batchedReads).toBe(1);
  });

  it('does not let opted-out loans hold the allowance', async () => {
    // #2213 r7 `4012662252`. The same failure as the rejected-candidate one,
    // a door further in: the eight nearest loans have both counterparties
    // opted out, so nothing is sent AND nothing is stamped (an opt-out is
    // deliberately not stamped — the user may re-enable before the deadline).
    // Charging them a loan slot, as rounds 5 and 6 did, meant they consumed
    // the whole allowance on every tick while the subscribed borrowers behind
    // them were never reached.
    loanRows = tenLoans(); // ids 100…91, nearest deadline first
    const optedOut = new Set([100, 99, 98, 97, 96, 95, 94, 93]);
    // The subscriber rows are per WALLET, so the opted-out loans get their own
    // counterparties rather than sharing the shared test pair.
    const wallets = new Map<string, number>();
    loanRows = loanRows.map((r) => {
      const id = r.loan_id as number;
      const lender = `0x${String(id).padStart(40, '1')}`;
      const borrower = `0x${String(id).padStart(40, '2')}`;
      wallets.set(lender.toLowerCase(), id);
      wallets.set(borrower.toLowerCase(), id);
      return { ...r, lender, borrower };
    });
    subscriberFor = (w) => {
      const id = wallets.get(w.toLowerCase());
      if (id === undefined) return null;
      const row = bothRails(w);
      return optedOut.has(id) ? { ...row, notify_maturity_approaching: 0 } : row;
    };
    const { stamped } = await run();
    // THE PROPERTY THIS PINS HAS NARROWED, and the narrowing is real rather
    // than a test concession (#2213 r27 `4016129218`).
    //
    // r7's claim was that a record which sends nothing cannot consume the
    // allowance. That was only true while D1 was believed free. Establishing
    // that someone has opted out REQUIRES reading their row, and a binding
    // call is a subrequest — so eight opted-out loans really do spend sixteen
    // before a subscribed one is reached. There is no way to know a user
    // opted out without asking.
    //
    // What survives, and is what the fairness argument actually needs: they
    // cost only their LOOKUPS, never the four sends; a subscribed loan behind
    // them is still reached in the same tick; and they are marked as examined
    // in this pass, so the next tick goes on to the loans behind them rather
    // than re-paying for them forever. That last part is the examination
    // marks (#2230) doing the work r7 thought the counting unit was doing.
    const costs = [
      ...Array(8).fill(2), // two subscriber lookups each, no sends, no stamp
      ...Array(2).fill(TYPICAL_SUBREQUESTS_PER_LOAN),
    ];
    const reached = loansReached(costs);
    expect(reached).toBeGreaterThan(8); // at least one subscribed loan IS reached
    const remindedHere = reached - 8;
    expect([...stamped].sort((a, b) => b - a)).toEqual(
      [92, 91].slice(0, remindedHere),
    );
    expect(sends.length).toBe(remindedHere * MAX_SENDS_PER_LOAN);
  });

  it('never overshoots the ceiling, even when loans cost different amounts', async () => {
    // The allowance only divides evenly by chance. Give the nearest loan one
    // subscribed counterparty instead of two and the running total stops
    // landing on a multiple of four — so a tick that merely checks "is there
    // anything left" starts a four-send loan with two left and overshoots.
    // Nothing inside a loan re-checks (stopping mid-loan would stamp the
    // checkpoint with one side never told), so refusing to begin is the only
    // place the ceiling can be held.
    loanRows = Array.from({ length: 12 }, (_, k) =>
      periodicLoan(100 - k, NOW - 29 * DAY + k * 3600),
    ).reverse();
    const lenderOf = (id: number) => `0x${String(id).padStart(40, '1')}`;
    const borrowerOf = (id: number) => `0x${String(id).padStart(40, '2')}`;
    const known = new Map<string, number>();
    loanRows = loanRows.map((r) => {
      const id = r.loan_id as number;
      known.set(lenderOf(id).toLowerCase(), id);
      known.set(borrowerOf(id).toLowerCase(), id);
      return { ...r, lender: lenderOf(id), borrower: borrowerOf(id) };
    });
    subscriberFor = (w) => {
      const id = known.get(w.toLowerCase());
      if (id === undefined) return null;
      // Loan 100 (the nearest) has no lender subscription: two sends, not four.
      if (id === 100 && w.toLowerCase() === lenderOf(100).toLowerCase()) return null;
      return bothRails(w);
    };
    const { stamped } = await run();
    // The nearest loan costs one rail's worth, every loan behind it the full
    // amount — so the running total never lands on a multiple of anything and
    // the last loan the tick could begin is decided by the RESERVATION, not by
    // what happens to be left. Derived from the shapes rather than counted by
    // hand, since the cost model moved in r27 when D1 stopped being free.
    const costs = [
      ONE_RAIL_SUBREQUESTS_PER_LOAN,
      ...Array(11).fill(TYPICAL_SUBREQUESTS_PER_LOAN),
    ];
    const reached = loansReached(costs);
    expect(reached).toBeGreaterThan(1); // the mixed shapes really are exercised
    expect(reached).toBeLessThan(12); // and the ceiling really does bite
    expect(stamped.length).toBe(reached);
    expect(sends.length).toBe(2 + (reached - 1) * MAX_SENDS_PER_LOAN);
    // THE CEILING ITSELF, stated separately from the count: everything this
    // tick spent — its opening reads, the loans it began, the marks it wrote —
    // is inside the allowance. A gate that merely asked "is there anything
    // left" would begin one more loan and pass every assertion above.
    const spent =
      PRE_MESSAGE_SUBREQUESTS +
      costs.slice(0, reached).reduce((a, b) => a + b, 0) +
      MARK_SUBREQUESTS;
    expect(spent).toBeLessThanOrEqual(MAX_SUBREQUESTS_PER_INVOCATION);
  });

  it('goes on past what this pass examined, so a wide window cannot hide its tail', async () => {
    // #2213 r8 `4012464544` found the starvation; r12 `4013387382` found that
    // the clock-derived rotation which fixed it aliased with the chain
    // rotation. What a pass has examined is remembered per loan now (#2230),
    // so this test manipulates no clock at all: that is the property being
    // bought.
    //
    // THE PREFIX IS DERIVED, not 300 as it was before r27 (`4016129218`).
    // Establishing that someone opted out costs a subscriber lookup, and a
    // binding call is a subrequest, so one tick covers about a dozen
    // opted-out rows rather than hundreds. The property is the same either
    // way — a prefix that fills a whole tick does not block the tail forever.
    const prefix = loansThatFit(OPTED_OUT_SUBREQUESTS_PER_LOAN);
    const N = prefix + 5;
    const ids = Array.from({ length: N }, (_, k) => 1000 - k); // nearest first
    loanRows = ids
      .map((id, k) => periodicLoan(id, NOW - 29 * DAY + k * 60))
      .reverse();
    // The whole prefix has opted out: they send nothing, are never stamped,
    // and never leave the front of the deadline order.
    const optedOut = new Set(ids.slice(0, prefix));
    const known = new Map<string, number>();
    loanRows = loanRows.map((r) => {
      const id = r.loan_id as number;
      const lender = `0x${String(id).padStart(40, '1')}`;
      const borrower = `0x${String(id).padStart(40, '2')}`;
      known.set(lender.toLowerCase(), id);
      known.set(borrower.toLowerCase(), id);
      return { ...r, lender, borrower };
    });
    subscriberFor = (w) => {
      const id = known.get(w.toLowerCase());
      if (id === undefined) return null;
      const row = bothRails(w);
      return optedOut.has(id) ? { ...row, notify_maturity_approaching: 0 } : row;
    };

    const first = await run();
    expect(first.stamped).toEqual([]); // the whole first tick is opted-out
    expect(first.said).toContain(`${prefix} examined`);
    // Each of them is marked as examined in the pass this tick began.
    expect(ids.slice(0, prefix).every((id) => marks.get(`84532:${id}`)?.lap === 1)).toBe(true);
    const second = await run();
    // The tail is reached on the very next tick, with no clock involved.
    expect(second.stamped.length).toBeGreaterThan(0);
    expect(second.stamped.every((id) => !optedOut.has(id))).toBe(true);
    expect(second.said).toContain(`pass 1: ${prefix} of ${N} in the window already examined`);
  });

  it('takes a loan that turns up mid-pass in deadline order, not after the pass (#2230)', async () => {
    // THE DEFECT THIS CHANGE FIXES. A stored place in the order could not take
    // a loan that arrived IN FRONT of it — newly indexed, or a period that
    // just entered the window — so the nearest deadline of all waited for the
    // whole pass to wrap. Re-checking the front every tick would have brought
    // back the starvation the stored place ended. Per-loan marks give both.
    loanRows = tenLoans(); // ids 100…91, nearest first
    // An earlier tick of this pass examined the nearest six. They are still in
    // the window (nobody was reached for them, say), so a lane that re-read the
    // front would spend its allowance on them again.
    markAs(1, [100, 99, 98, 97, 96, 95]);
    // And a loan the indexer has only just found, due before all of them.
    loanRows = [...loanRows, periodicLoan(500, NOW - 29 * DAY - 3600)];
    const { stamped, said } = await run();
    // The newcomer goes first, then the nearest the pass has not examined.
    expect(stamped).toEqual([500, 94, 93, 92, 91].slice(0, LOANS_PER_TICK));
    // Nothing this pass already examined is looked at again.
    expect(stamped.some((id) => id >= 95 && id <= 100)).toBe(false);
    expect(said).not.toContain('pass 2');
  });

  it('does not claim a remainder when the pass finishes the window', async () => {
    // #2213 r13 `4013571024`. A tick that takes up a pass with 3 loans left
    // in a 10-row window examines 3 and reaches the end — `examined` is 3,
    // which is less than the window, but there is nothing left. Testing the
    // count rather than what is left announced a remainder the tick had just
    // consumed, telling an operator the run was partial when it had completed.
    loanRows = tenLoans();
    markAs(1, [100, 99, 98, 97, 96, 95, 94]);
    const { stamped, said } = await run();
    expect(stamped.length).toBe(3);
    expect(said).toBe('');
  });

  it('starts the next pass once every loan has been examined in this one', async () => {
    // A finished pass wraps: every candidate carries the pass number, so none
    // is pending, and the next pass begins under the next number with all of
    // them pending again, nearest first.
    loanRows = tenLoans();
    markAs(2, [100, 99, 98, 97, 96, 95, 94, 93, 92, 91]);
    const { stamped } = await run();
    expect(stamped).toEqual(Array.from({ length: LOANS_PER_TICK }, (_, k) => 100 - k));
    expect(marks.get('84532:100')?.lap).toBe(3);
  });

  it('counts a mark for an earlier period as no mark', async () => {
    // A mark names the period it was examined for. A loan whose next period
    // has come into the window is a different reminder, so the mark left by
    // the previous period's examination must not hide it.
    loanRows = tenLoans();
    markAs(1, [100, 99, 98, 97, 96, 95, 94, 93, 92]);
    // Loan 100's mark is for the period before.
    marks.set('84532:100', { ...marks.get('84532:100')!, checkpoint: NOW - 60 * DAY });
    const { stamped } = await run();
    expect(stamped).toEqual([100, 91].slice(0, LOANS_PER_TICK));
  });

  it('treats an examination mark that is not a whole number as no mark, and says so', async () => {
    // #2229 r2 `4034537653`, carried over to the marks. The columns are not
    // STRICT, so a restore or a hand-run statement could leave a REAL or a
    // string in one. Reading it as no mark fails toward examining the loan
    // again rather than skipping it, and the summary counts it.
    loanRows = tenLoans();
    markAs(1, [100, 99, 98, 97, 96, 95, 94]);
    marks.set('84532:100', { ...marks.get('84532:100')!, lap: 1.5 });
    const { stamped, said } = await run();
    expect(stamped[0]).toBe(100);
    expect(said).toContain('1 with an unreadable examination mark');
  });

  it('says when a pass has run longer than the window itself', async () => {
    // #2230's provisioning half. A loan a pass examined without stamping is
    // looked at again only in the next pass, so a pass longer than the window
    // can let it reach its deadline first. That is a fact about this lane's
    // allowance and cadence, stated rather than absorbed.
    loanRows = tenLoans();
    markAs(4, [100, 99], NOW - 4 * DAY);
    const { said } = await run();
    expect(said).toContain('pass 4 over the notification window began 96h ago');
    expect(said).toContain('longer than the 3-day window itself');
  });

  it('keeps a pass, its number and its start, when every loan it marked has left the window', async () => {
    // Codex #2845 r1. A marked loan leaves the window once its deadline
    // passes. Dated from the marks still in the window, a long pass kept
    // looking young and was never reported; numbered from them, a pass whose
    // marks had ALL left fell back to the number before it. The record has
    // neither failure: here pass 4 began four days ago and none of the loans
    // now in the window carries its mark.
    loanRows = tenLoans();
    passes.set(84532, { lap: 4, startedAt: NOW - 4 * DAY, completedAt: null });
    const { said, stamped } = await run();
    expect(said).toContain('pass 4 over the notification window began 96h ago');
    expect(said).not.toContain('pass 5');
    // The pass goes on under its own number, nearest first.
    expect(stamped).toEqual(Array.from({ length: LOANS_PER_TICK }, (_, k) => 100 - k));
    expect(marks.get('84532:100')?.lap).toBe(4);
    // And its record is not rewritten: it began when it began.
    expect(passes.get(84532)).toEqual({ lap: 4, startedAt: NOW - 4 * DAY, completedAt: null });
    // Its marks went out alone: nothing begun, nothing closed.
    expect(d1Batches).toEqual([]);
  });

  it('reports a pass that ran over on the tick that finishes it', async () => {
    // A pass can cross the window's length between its last tick and the one
    // that begins the next. The finished pass is judged on that tick too.
    loanRows = tenLoans();
    markAs(2, [100, 99, 98, 97, 96, 95, 94, 93, 92, 91], NOW - 4 * DAY);
    const { said } = await run();
    expect(said).toContain('pass 2 over the notification window began 96h ago');
    expect(passes.get(84532)?.lap).toBe(3);
  });

  it('records a pass it begins in the same write as the pass\'s first marks', async () => {
    // One batch, one request: the record and the first marks land together or
    // not at all, so no mark names a pass the record does not.
    loanRows = tenLoans();
    await run();
    expect(d1Batches).toEqual([['begin', 'mark']]);
    const record = passes.get(84532);
    expect(record?.lap).toBe(1);
    expect(Math.abs(Number(record?.startedAt) - NOW)).toBeLessThan(600);
    expect(marks.get('84532:100')?.lap).toBe(1);
  });

  it('leaves the pass unbegun when its first marks cannot be written', async () => {
    // The batch is applied whole or not at all, so a failed mark write leaves
    // no record behind, and the next tick begins the same pass afresh.
    loanRows = tenLoans();
    markThrows = true;
    const first = await run();
    expect(passes.has(84532)).toBe(false);
    expect(marks.size).toBe(0);
    expect(first.said).toContain('could not mark');
    markThrows = false;
    await run();
    expect(passes.get(84532)?.lap).toBe(1);
  });

  it('numbers a new pass above every mark when the record cannot be read', async () => {
    // A cleared or unreadable record counts as none. The next pass is numbered
    // above every mark in the window, so no old mark can count in it.
    loanRows = tenLoans();
    markAs(6, [100, 99]);
    passes.set(84532, { lap: 'six', startedAt: NOW - 3600, completedAt: null });
    const { stamped, said } = await run();
    expect(stamped[0]).toBe(100);
    // Said, not silent: the repeat it causes has a reason an operator can see.
    expect(said).toContain("the chain's pass record could not be read");
    expect(passes.get(84532)?.lap).toBe(7);
    expect(marks.get('84532:100')?.lap).toBe(7);
  });

  it('closes a pass in the write that examines the last of it', async () => {
    // Codex #2845 r2. On a quiet chain one tick can examine every candidate.
    // Its last batch closes the pass, in the same write as its marks, so a
    // loan arriving later begins the next pass.
    loanRows = [dueLoan];
    const { stamped } = await run();
    expect(stamped).toEqual([7]);
    expect(d1Batches).toEqual([['begin', 'mark', 'complete']]);
    expect(passes.get(84532)?.lap).toBe(1);
    expect(passes.get(84532)?.completedAt).not.toBeNull();
  });

  it('begins a new pass for a loan arriving after the last one finished, with no backlog reported', async () => {
    // THE DEFECT r2 FOUND: the finished pass stayed open, so a loan arriving
    // days later joined it and its age read as a pass that had run longer
    // than the window, with advice to add allowance the lane did not need.
    loanRows = [dueLoan];
    passes.set(84532, { lap: 1, startedAt: NOW - 4 * DAY, completedAt: NOW - 4 * DAY + 60 });
    const { said, stamped } = await run();
    expect(stamped).toEqual([7]);
    expect(said).not.toContain('longer than the');
    expect(passes.get(84532)?.lap).toBe(2);
  });

  it('closes the pass in progress when it finds the window empty', async () => {
    // Nothing in the window is left unexamined, which is what finishing a
    // pass means, so the record says so once; the next idle tick writes
    // nothing.
    loanRows = [];
    passes.set(84532, { lap: 3, startedAt: NOW - 3600, completedAt: null });
    const first = await run();
    expect(passes.get(84532)?.completedAt).not.toBeNull();
    expect(first.said).not.toContain('longer than the');
    const writesBefore = d1Batches.length;
    await run();
    expect(passes.get(84532)?.lap).toBe(3);
    expect(d1Batches.length).toBe(writesBefore);
  });

  it('reports a pass that ran over when the window empties under it', async () => {
    // Its unexamined loans left the window without being examined. If that
    // took longer than the window, it is the provisioning fact the warning
    // states, and the tick that closes the pass is the last chance to say it.
    loanRows = [];
    passes.set(84532, { lap: 3, startedAt: NOW - 4 * DAY, completedAt: null });
    const { said } = await run();
    expect(said).toContain('pass 3 over the notification window began 96h ago');
  });

  it('reports and removes an unreadable pass record when the window is empty', async () => {
    loanRows = [];
    passes.set(84532, { lap: -1, startedAt: NOW, completedAt: null });
    const { said } = await run();
    expect(said).toContain("the chain's pass record could not be read");
    expect(passes.has(84532)).toBe(false);
  });

  it('says nothing about pass length while a pass fits inside the window', async () => {
    loanRows = tenLoans();
    markAs(4, [100, 99], NOW - 3600);
    const { said } = await run();
    expect(said).not.toContain('longer than the');
  });

  it('takes the nearest REMAINING deadline after a stamped prefix (#2219)', async () => {
    // THE DEFECT #2219 REPLACED, kept as a regression case. The lane stamped
    // the nearest few and stored its POSITION; next tick those loans were gone
    // from the list, so the same position pointed that many loans further
    // along and the nearest remaining deadlines were stepped over.
    //
    // Two ticks, with the first tick's loans removed from the second's list
    // exactly as being stamped removes them.
    const manyLoans = () =>
      Array.from({ length: LOANS_PER_TICK * 4 }, (_, k) =>
        periodicLoan(100 - k, NOW - 29 * DAY + k * 3600),
      ).reverse();
    loanRows = manyLoans();
    const first = await run();
    expect(first.stamped.length).toBe(LOANS_PER_TICK);

    const stampedIds = new Set(first.stamped);
    loanRows = manyLoans().filter((l) => !stampedIds.has(l.loan_id));
    const second = await run();

    // The nearest remaining deadlines, not the ones a shifted index points at.
    const expected = Array.from({ length: LOANS_PER_TICK }, (_, i) => 100 - (LOANS_PER_TICK + i));
    expect(second.stamped).toEqual(expected);
    expect(loanRows.length).toBeGreaterThan(LOANS_PER_TICK * 2);
  });

  it('keeps the tick\u2019s outcomes when a checkpoint stamp fails', async () => {
    // #2213 r17 `4014237577`. The messages have already gone out when the
    // stamp is attempted, so letting the failure escape discarded the
    // delivery counters, skipped the summary, and left what it examined
    // unrecorded — an operator would see a generic chain error and no sign that
    // anyone had been messaged.
    stampThrows = true;
    const ids = Array.from({ length: 12 }, (_, k) => 500 - k);
    loanRows = ids.map((id, k) => periodicLoan(id, NOW - 29 * DAY + k * 60)).reverse();
    const { said } = await run();
    // The sends happened and are still counted...
    expect(sends.length).toBe(SENDS_PER_TICK);
    expect(said).toContain(`${LOANS_PER_TICK} reminded`);
    // ...the stamp failure is named per loan, with its consequence...
    expect(said).toContain('could not be stamped');
    expect(said).toContain('will send it again');
    // ...and what the tick examined is still marked, so the next tick moves
    // on: the loans it reached carry this pass, the first it did not reach
    // carries none.
    expect(marks.get(`84532:${500 - LOANS_PER_TICK + 1}`)?.lap).toBe(1);
    expect(marks.has(`84532:${500 - LOANS_PER_TICK}`)).toBe(false);
  });

  it('admits a chain on what identity ACTUALLY costs when the cache is warm', async () => {
    // #2213 r17 `4014237569`. The admission test assumed the identity probe
    // always costs a request. On a warm isolate it costs nothing, so a chain
    // whose real need — lead time, head, one batch, one loan's sends — fits
    // in seven was skipped as though it needed eight, and the warning said so.
    //
    // The leading chain is tuned to leave EXACTLY the trailing chain's
    // requirement — its opening reads plus one loan's sends — so a caller that
    // charges the warm probe anyway refuses by exactly one. Derived, because
    // the tuning is what broke when r22 added the pause read.
    const warmNeed = CHAIN_OPENING_REQUESTS_AFTER_IDENTITY + MAX_SUBREQUESTS_PER_LOAN;
    // What the LEAD chain must spend for the trailing chain to face exactly
    // its own requirement and not one request more. A whole chain pass costs
    // its opening calls — `CHAIN_OPENING_REQUESTS_AFTER_IDENTITY` covers the
    // saved scan position too, which is written on EVERY pass and not only on
    // an interrupted one — plus whatever its loans cost.
    const target =
      MAX_SUBREQUESTS_PER_INVOCATION -
      ROTATION_SUBREQUESTS -
      CHAIN_OPENING_REQUESTS_AFTER_IDENTITY -
      warmNeed;
    // Composed from several loan SHAPES rather than one, because the target
    // need not be a multiple of any single loan's cost — it was not, once D1
    // came into the model in r27, and again once #2808 added the pause-log
    // read. One routed loan, then no-route and opted-out ones, land on it
    // exactly: any remainder of two or more is a sum of threes and twos.
    const rest = target - TYPICAL_SUBREQUESTS_PER_LOAN;
    let fillers = -1;
    let optedOutFillers = 0;
    for (let b = 0; b * OPTED_OUT_SUBREQUESTS_PER_LOAN <= rest; b++) {
      const left = rest - b * OPTED_OUT_SUBREQUESTS_PER_LOAN;
      if (left % NO_ROUTE_SUBREQUESTS_PER_LOAN === 0) {
        fillers = left / NO_ROUTE_SUBREQUESTS_PER_LOAN;
        optedOutFillers = b;
        break;
      }
    }
    // THE TUNING IS THE TEST, so a composition that no longer lands exactly
    // must fail loudly rather than leave the trailing chain with a request to
    // spare — which would pass whether the warm probe is charged for or not.
    expect(fillers).toBeGreaterThanOrEqual(0);
    const known = new Map<string, number>();
    const withWallets = (rows: Record<string, unknown>[]) =>
      rows.map((r) => {
        const id = r.loan_id as number;
        const lender = `0x${String(id).padStart(40, '1')}`;
        const borrower = `0x${String(id).padStart(40, '2')}`;
        known.set(lender.toLowerCase(), id);
        known.set(borrower.toLowerCase(), id);
        return { ...r, lender, borrower };
      });
    const lead = withWallets([
      periodicLoan(600, NOW - 29 * DAY),
      ...Array.from({ length: fillers + optedOutFillers }, (_, k) =>
        periodicLoan(599 - k, NOW - 29 * DAY + (k + 1) * 60),
      ),
    ]);
    const trail = withWallets([periodicLoan(700, NOW - 29 * DAY)]);
    // Every loan on the lead chain BEHIND its first has a subscriber row with
    // no rail on it — two lookups and a stamp, no sends — and the last
    // `optedOutFillers` of them have opted out — two lookups, nothing else.
    const noRoute = new Set(lead.slice(1).map((r) => r.loan_id as number));
    const optedOut = new Set(
      lead.slice(lead.length - optedOutFillers).map((r) => r.loan_id as number),
    );
    if (optedOutFillers === 0) optedOut.clear();
    subscriberFor = (w) => {
      const id = known.get(w.toLowerCase());
      if (id === undefined) return null;
      if (!noRoute.has(id)) return bothRails(w);
      return {
        wallet: w,
        push_channel: null,
        tg_chat_id: null,
        locale: 'en',
        notify_maturity_approaching: optedOut.has(id) ? 0 : 1,
      };
    };
    // The SECOND invocation leads with Arb (the rotation advanced), so Arb is
    // the chain that must spend the allowance down to exactly `warmNeed`.
    loanRowsByChain = { 421614: lead, 84532: trail };
    const { said, stamps } = await runTwiceWarm({
      RPC_ARB_SEPOLIA: 'https://stub-421614.invalid',
    });
    // The chain that goes second faces EXACTLY its warm requirement, so it
    // must not be refused for a request the warm probe never spends.
    expect(said).not.toContain('skipped');
    expect(new Set(stamps.map((s) => s.chainId)).size).toBe(2);
  });

  it('never spends its last request on a loan and then fail to record where it got to', async () => {
    // #2213 r32 `4017648029`. The scan-position write is inside the chain's
    // ADMISSION cost, so a chain is only started when there is room for it —
    // and nothing stopped the loan loop spending it afterwards. A run of
    // cheap loans could take the remainder to exactly a loan's worth, admit
    // one more, spend all of it, and then issue that write anyway: one
    // request past the stated cap.
    //
    // The property, not the arithmetic: whatever the loop does, the total
    // this tick issues stays inside the allowance AND the position is still
    // saved. Those two together are the whole point — a tick that stayed
    // inside the cap by skipping the write would re-read the same prefix for
    // ever, which is the starvation r8 and r12 removed.
    const ids = Array.from({ length: 40 }, (_, k) => 900 - k);
    const known = new Map<string, number>();
    loanRows = ids
      .map((id, k) => periodicLoan(id, NOW - 29 * DAY + k * 60))
      .reverse()
      .map((r) => {
        const id = r.loan_id as number;
        const lender = `0x${String(id).padStart(40, '1')}`;
        const borrower = `0x${String(id).padStart(40, '2')}`;
        known.set(lender.toLowerCase(), id);
        known.set(borrower.toLowerCase(), id);
        return { ...r, lender, borrower };
      });
    // A mix of shapes, so the running total does not land on a multiple of
    // anything and the gate is what decides where it stops.
    subscriberFor = (w) => {
      const id = known.get(w.toLowerCase());
      if (id === undefined) return null;
      if (id % 3 === 0) return { ...bothRails(w), push_channel: null };
      if (id % 3 === 1) {
        return {
          wallet: w,
          push_channel: null,
          tg_chat_id: null,
          locale: 'en',
          notify_maturity_approaching: 1,
        };
      }
      return bothRails(w);
    };
    const { said } = await run();
    // The marks WERE written — the tick kept enough to record itself.
    expect(marks.size).toBeGreaterThan(0);
    // And it stopped for the allowance rather than running out inside a loan:
    // whatever it reports as left is non-negative, which is the observable
    // form of "it never overshot".
    const left = /allowance is down to (-?\d+)/.exec(said);
    if (left) expect(Number(left[1])).toBeGreaterThanOrEqual(0);
  });

  it('names the allowance when it stops one request short of a batch', async () => {
    // #2213 r14 `4013761165`. The loop needs a batch read AND a loan's sends
    // to continue, so a tick that finishes a batch with exactly four requests
    // left was stopped by the allowance — and the stop reason tested only
    // four, so it reported a bare "stopping" and told an operator nothing.
    const ids = Array.from({ length: 150 }, (_, k) => 3000 - k);
    const known = new Map<string, number>();
    loanRows = ids
      .map((id, k) => periodicLoan(id, NOW - 29 * DAY + k * 60))
      .reverse()
      .map((r) => {
        const id = r.loan_id as number;
        const lender = `0x${String(id).padStart(40, '1')}`;
        const borrower = `0x${String(id).padStart(40, '2')}`;
        known.set(lender.toLowerCase(), id);
        known.set(borrower.toLowerCase(), id);
        return { ...r, lender, borrower };
      });
    // The nearest eight are routed and the other ninety-two in the batch have
    // nobody to tell; the tick reaches only the first few routed ones before
    // its allowance falls below what another loan needs.
    const routed = new Set(ids.slice(0, 8));
    subscriberFor = (w) => {
      const id = known.get(w.toLowerCase());
      if (id === undefined) return null;
      if (routed.has(id)) return bothRails(w);
      return {
        wallet: w,
        push_channel: null,
        tg_chat_id: null,
        locale: 'en',
        notify_maturity_approaching: 1,
      };
    };
    const { said } = await run();
    // The tick spends every whole loan it can afford and stops with a
    // remainder BELOW the threshold the lane itself tests (a batch read, a
    // loan's worth and the examination-mark write), so the stop reason must name
    // the allowance rather than say "stopping".
    expect(LOANS_PER_TICK).toBeLessThan(8);
    expect(sends.length).toBe(SENDS_PER_TICK);
    expect(LEFTOVER_AFTER_TICK).toBeLessThan(BATCH_READS + MAX_SUBREQUESTS_PER_LOAN + EXAMINED_MARK_RESERVE);
    expect(said).toContain(
      `outbound-request allowance is down to ${LEFTOVER_AFTER_TICK}`,
    );
  });

  it('keeps what earlier batches did when a later read fails', async () => {
    // #2213 r12 `4013387389`. The first batch may already have sent messages
    // and stamped checkpoints permanently. Returning on the second batch's
    // failure discarded those counters and skipped the summary, so an RPC
    // incident showed an operator only "not pre-notifying this tick" — while
    // deliveries and failed rails from the completed batch went unreported.
    failBatchFrom = 2;
    const ids = Array.from({ length: 150 }, (_, k) => 2000 - k);
    const known = new Map<string, number>();
    loanRows = ids
      .map((id, k) => periodicLoan(id, NOW - 29 * DAY + k * 60))
      .reverse()
      .map((r) => {
        const id = r.loan_id as number;
        const lender = `0x${String(id).padStart(40, '1')}`;
        const borrower = `0x${String(id).padStart(40, '2')}`;
        known.set(lender.toLowerCase(), id);
        known.set(borrower.toLowerCase(), id);
        return { ...r, lender, borrower };
      });
    // WHAT FILLS THE FIRST BATCH CHANGED IN r27 (`4016129218`), and the change
    // is the finding rather than a test concession. Ninety-eight loans with a
    // subscriber row and no rail used to fill it for free; each of those now
    // costs two lookups and a stamp, so a hundred of them is three hundred
    // subrequests and the tick would never see a second batch. Rows the CHAIN
    // rejects cost nothing — no lookup is worth making about a loan that does
    // not exist — so they are what a batch can be full of while the allowance
    // survives it. Two loans are messaged and one more has nobody to tell, so
    // the completed batch still does every kind of work whose survival this
    // test is about. (One, not two, since #2808's pause-log read: a second
    // would leave the allowance below a second batch read.)
    const reachable = new Set([2000, 1999]);
    const noRoute = new Set([1998]);
    const orphan = (id: number) => !reachable.has(id) && !noRoute.has(id);
    answer = (id) => ({
      id: orphan(id) ? 0n : BigInt(id),
      status: 0,
      periodicInterestCadence: 1,
      lastPeriodicInterestSettledAt: settledAtOf.get(id) ?? 0,
    });
    subscriberFor = (w) => {
      const id = known.get(w.toLowerCase());
      if (id === undefined) return null;
      if (reachable.has(id)) return bothRails(w);
      return {
        wallet: w,
        push_channel: null,
        tg_chat_id: null,
        locale: 'en',
        notify_maturity_approaching: 1,
      };
    };
    const { stamped, said } = await run();
    // The completed batch's work survives: a hundred loans examined, two of
    // them messaged and one more stamped with nobody to tell.
    expect(stamped.length).toBe(reachable.size + noRoute.size);
    expect(said).toContain('100 examined, 2 reminded');
    expect(said).toContain('1 with nobody to tell');
    // The failure is still stated, and described as THIS batch's.
    expect(said).toContain('status read failed');
    // #2213 r15 `4013952981`: and the SUMMARY names it as the reason the tick
    // stopped, rather than the bare "stopping" it used to end on — this is
    // the line an operator reads during the incident.
    expect(said).toContain('a status read failed for the batch after these');
    expect(said).not.toContain('— stopping.');
  });

  it('stops scanning at the read cap, and says what it found', async () => {
    // The residue, stated rather than implied: a window whose first three
    // hundred candidates are all rejected still defers whatever is behind
    // them. That is a chain with three hundred orphaned rows — an operator
    // problem the scan REPORTS rather than a load problem it absorbs.
    loanRows = Array.from({ length: 350 }, (_, k) =>
      periodicLoan(1000 - k, NOW - 29 * DAY + k * 60),
    ).reverse();
    answer = () => ({ id: 0n, status: 0 }); // every one an orphan
    // THE MINUTE IS PINNED because the scan start rotates once the window
    // exceeds one tick's reach (#2213 r8) — 350 candidates is two spans, so an
    // unpinned clock would scan 300 on one tick and 50 on the next and this
    // assertion would flake. Span 1 is the one with a full read cap to hit.
    const { stamped, said } = await atMinute(0);
    expect(stamped).toEqual([]);
    expect(batchedReads).toBe(3); // 3 × 100, not 350 reads and not one
    expect(said).toContain('300 examined');
    expect(said).toContain('300 rejected by the chain');
    expect(said).toContain('read cap');
  });

  it('sends NOTHING when the periodic-interest master switch is off', async () => {
    // #2213 r18 `4014510645`. The switch gates `createOffer` and
    // `settlePeriodicInterest`, NOT the loans already open: `Loan
    // .periodicInterestCadence` is snapshotted at init and immutable
    // "regardless of any later governance change". So with the switch off,
    // every existing cadence loan still looks due here while the payment the
    // reminder demands reverts `PeriodicInterestDisabled`. Telling a borrower
    // to pay before their collateral is sold, for a payment the chain refuses,
    // is worse than silence — and worst during the emergency that flipped it.
    periodicEnabled = false;
    loanRows = tenLoans().slice(-3);
    const { stamped, said } = await run();
    expect(sends.length).toBe(0);
    // Nothing stamped, so the reminders resume by themselves when it is on.
    expect(stamped).toEqual([]);
    expect(said).toContain('master switch is off');
  });

  it('sends nothing when it could not ASK whether the switch is on', async () => {
    // Absent is not the same as unknown, and neither may be read as "on". The
    // old code swallowed a failed config read and fell back to a default lead
    // time — defensible when the answer only set a window width, not once the
    // same call carries whether the payment is possible at all.
    configThrows = true;
    loanRows = tenLoans().slice(-3);
    const { stamped, said } = await run();
    expect(sends.length).toBe(0);
    expect(stamped).toEqual([]);
    expect(said).toContain('is unknown');
  });

  it('reads the switch WITHOUT spending an extra request', async () => {
    // The facet bundles the lead time and the switch, so needing the second
    // answer must not cost a second call — otherwise the opening cost, and
    // every admission decision derived from it, is off by one per chain.
    loanRows = tenLoans().slice(-3);
    await run();
    expect(configReads).toBe(1);
  });

  it('counts index lag apart from rows the chain rejects', async () => {
    // #2213 r18 `4014510655`. A borrower who has just paid leaves the chain's
    // checkpoint ahead of our copy for a few blocks. The per-loan line already
    // called that indexer lag, while the tally filed it under `rejected` and
    // the summary told the operator to go hunting for orphaned rows — a repair
    // for something already correct, which heals itself on the next pass.
    //
    // Sized and pinned like the read-cap test above, because the summary this
    // asserts on is only printed by a run that stopped early — 350 candidates
    // is two spans, so the minute is pinned to the one with a full read cap.
    loanRows = Array.from({ length: 350 }, (_, k) =>
      periodicLoan(1000 - k, NOW - 29 * DAY + k * 60),
    ).reverse();
    // Alive, cadenced, and settled more recently than our stored row knows —
    // the shape a borrower leaves behind by paying a few blocks ago.
    answer = (id) => ({
      id: BigInt(id),
      status: 0,
      periodicInterestCadence: 1,
      lastPeriodicInterestSettledAt: NOW,
    });
    const { said, stamped } = await atMinute(0);
    expect(sends.length).toBe(0);
    expect(stamped).toEqual([]);
    expect(said).toContain('300 awaiting the indexer');
    // The distinction is the point: these are NOT reported as chain rejections,
    // so the summary does not send an operator hunting for orphaned rows.
    expect(said).toContain('0 rejected by the chain');
  });

  it('does not call a stamp failure a delivery when nothing was delivered', async () => {
    // #2213 r18 `4014510672`. Stamping keys on "handled", which includes a
    // loan nobody could be reached for — so this catch is reachable with zero
    // requests issued. The r17 wording said "the reminder went out"
    // unconditionally, turning a D1 error into a claimed user notification.
    stampThrows = true;
    subscriberFor = () => null; // nobody to tell, so nothing is ever sent
    loanRows = tenLoans().slice(-2);
    const { said } = await run();
    expect(sends.length).toBe(0);
    expect(said).toContain('nobody had a usable route');
    expect(said).not.toContain('a reminder was delivered');
    expect(said).not.toContain('will send it again');
  });

  it('discloses a Push channel the deployment cannot sign for', async () => {
    // #2213 r19 `4014677438`. `sendPush` used to log "PUSH_CHANNEL_PK unset"
    // when reached without a signer. Moving that check up into the condition
    // that decides whether a request happens was right — it stopped the lane
    // charging for requests it never made — but `sendPush` was then never
    // reached and the diagnostic went with it. A fix to the accounting
    // silently removed a disclosure, and these subscribers WANT Push.
    loanRows = tenLoans().slice(-2);
    const { said } = await run({ PUSH_CHANNEL_PK: undefined });
    // "missing or unusable", because this disclosure covers both (#2213 r25
    // `4015755007`) — an unset binding and a present-but-malformed value.
    //
    // r29 `4016866267` had added a THIRD cause, the installed SDK and ethers
    // major disagreeing about how to sign, and this case asserted the line
    // named it. #2220 removed that cause by correcting the SDK pin, so the
    // assertion is removed with it (#2220 r1). Keeping it would have pinned a
    // diagnostic pointing responders at a dependency pair that can no longer
    // be the answer — a test holding a stale explanation in place.
    expect(said).toContain('deployment cannot send Push at all');
    expect(said).toContain('PUSH_CHANNEL_PK is unset');
    expect(said).not.toContain('disagree about how to sign');
    // Telegram still worked, so this is a disclosure and not an outage.
    expect(sends.some((x) => x.startsWith('tg:'))).toBe(true);
    expect(sends.some((x) => x.startsWith('push:'))).toBe(false);
  });

  it('sends no Push and reports no fault while Push alerts are not offered', async () => {
    // A choice made in the configuration, not a rail that is broken: with a
    // usable signer still in place nothing leaves on Push, nobody is owed
    // another try for it, and Telegram carries the reminder.
    loanRows = tenLoans().slice(-2);
    const { said, stamped } = await run({ PUSH_ALERTS_OFFERED: 'false' });
    expect(sends.some((x) => x.startsWith('push:'))).toBe(false);
    expect(sends.some((x) => x.startsWith('tg:'))).toBe(true);
    expect(said).not.toContain('cannot send Push');
    expect(said).not.toContain('Push channel set');
    expect(stamped).toHaveLength(2);
  });

  it('reports a COMPLETED scan that reached nobody', async () => {
    // The summary used to fire only on an early stop, on the reasoning that a
    // finished window needs no explanation. True of a window where everything
    // went right; false of one that stamped every loan as handled having
    // delivered nothing — which is the ORDINARY shape of a misconfigured
    // deployment, where nothing is ever capped and the scan finishes each time.
    subscriberFor = () => null;
    loanRows = tenLoans().slice(-4);
    const { said, stamped } = await run();
    expect(sends.length).toBe(0);
    expect(stamped.length).toBe(4); // handled, so the scan does move on
    expect(said).toContain('pass complete');
    expect(said).toContain('4 with nobody to tell');
  });

  it('reads the kill switch at the SAME block the loan states are read at', async () => {
    // #2213 r20 `4014807939`. The config read asked `latest` while every loan
    // read was pinned to the resolved head. Governance disabling settlement
    // between the two — or one node behind a load balancer answering from a
    // different height — let the switch report enabled for a block at which it
    // was already off, and the lane would then send and stamp the very warning
    // the r18 fix exists to prevent. The r14 pin closed this class for the loan
    // reads; pinning one and not the other was half a fix.
    loanRows = tenLoans().slice(-3);
    await run();
    // One anchor: the config and the batched status read describe one block.
    expect(configPinnedAt).toEqual([1_000n]);
    expect(pinnedAt).toEqual([1_000n]);
  });

  it('names the ROTATION position, and its own consequence, when that write fails', async () => {
    // Found by auditing this file's operator-facing lines against the evidence
    // each one has, rather than from a review finding. One shared message
    // served both cursor writes and was wrong for the rotation one twice.
    //
    // It said "chain 0" — the rotation row's id is a SENTINEL chosen because
    // it cannot collide with a real chain — so it sent an operator looking for
    // a chain that does not exist. And it asserted the SCAN's consequence,
    // where a failed rotation write instead means the same chain leads every
    // tick and the ones behind it can be starved of the shared allowance.
    cursorWriteFails = 'prenotify_rotation';
    loanRows = tenLoans().slice(-2);
    const { said } = await run({ RPC_ARB_SEPOLIA: 'https://stub-421614.invalid' });
    expect(said).toContain('the chain rotation position');
    expect(said).toContain('may not be reached at all');
    // The sentinel is never presented as a chain...
    expect(said).not.toContain('for chain 0');
    // ...and the scan's consequence is not borrowed for this failure.
    expect(said).not.toContain('where it stopped');
  });

  it('sends NOTHING when the diamond is globally PAUSED', async () => {
    // #2213 r22 `4015173439`. `settlePeriodicInterest` is declared
    // `nonReentrant whenNotPaused`, and a MODIFIER RUNS BEFORE THE BODY — so
    // the pause is checked before `periodicInterestEnabled` is even read. The
    // r18 fix asked the switch and stopped there.
    //
    // It is also the worse case: while a pause lasts, the loan clock (#668 /
    // #935) moves every deadline later, so no date the lane could name is
    // final (#2808).
    diamondPaused = true;
    loanRows = tenLoans().slice(-3);
    const { stamped, said } = await run();
    expect(sends.length).toBe(0);
    expect(stamped).toEqual([]);
    expect(said).toContain('diamond is PAUSED');
  });

  it('sends nothing when it could not ASK whether the diamond is paused', async () => {
    pauseThrows = true;
    loanRows = tenLoans().slice(-3);
    const { stamped, said } = await run();
    expect(sends.length).toBe(0);
    expect(stamped).toEqual([]);
    expect(said).toContain('could not read whether the diamond is paused');
  });

  it('reads the pause at the SAME block as everything else', async () => {
    loanRows = tenLoans().slice(-3);
    await run();
    expect(pauseReads).toEqual([1_000n]);
    expect(pauseLogReads.map((r) => r.blockNumber)).toEqual([1_000n]);
    expect(configPinnedAt).toEqual([1_000n]);
    expect(pinnedAt).toEqual([1_000n]);
  });

  it('refuses a loan whose chain cadence is not the one it was read with', async () => {
    // #2213 r22 `4015173426`. Checking only that the chain's cadence is a
    // RECOGNISED enum, then comparing derived dates, lets two different
    // cadences agree by coincidence — a stored quarterly checkpoint and a
    // chain monthly one whose last settlement is sixty days later land on the
    // same timestamp. The reminder then goes out permanently stamped and
    // labelled with a cadence the chain does not have.
    //
    // Stored rows are Monthly (cadence 1, 30d). The chain says Quarterly
    // (cadence 2, 90d) with a settlement 60 days EARLIER — so the derived
    // checkpoints coincide exactly and every date-based check passes.
    loanRows = tenLoans().slice(-3);
    answer = (id) => ({
      id: BigInt(id),
      status: 0,
      periodicInterestCadence: 2,
      lastPeriodicInterestSettledAt: (settledAtOf.get(id) ?? 0) - 60 * DAY,
    });
    const { stamped, said } = await run();
    expect(sends.length).toBe(0);
    expect(stamped).toEqual([]);
    expect(said).toContain('read with cadence 1 and the chain reports cadence 2');
    expect(said).toContain('matching them proves nothing here');
  });

  it('discloses a Telegram route the deployment cannot use', async () => {
    // #2213 r22 `4015173418`. r19 fixed the Push rail and left this one — a
    // rule applied to the instance that prompted it rather than to the class.
    // Without it, a subscriber with a chat id on a deployment with no bot
    // token was counted under "nobody to tell": a statement about the USER
    // when the truth is about the operator.
    subscriberFor = (w) => ({ ...bothRails(w), push_channel: null });
    loanRows = tenLoans().slice(-2);
    const { said } = await run({ TG_BOT_TOKEN: undefined });
    expect(sends.length).toBe(0);
    // Four subscribers (two loans × two counterparties) wanted Telegram.
    // TWO, not four (#2213 r27 `4016129208`) — both loans share one pair of
    // counterparties, and the sentence counts subscribers.
    // ANCHORED ON THE PREFIX, because `toContain` alone is not a count check:
    // "12 subscriber(s)" contains "2 subscriber(s)", so a tally that went back
    // to counting appearances would satisfy the loose form.
    expect(said).toContain(': 2 subscriber(s) this tick have a Telegram chat set');
    expect(said).toContain('no TG_BOT_TOKEN');
    // The loans ARE still counted as unroutable — that part is true, the
    // reminder did not reach anyone. What the disclosure adds is WHY, which
    // the count alone presents as a fact about the user.
    expect(said).toContain('2 with nobody to tell');
  });

  it('treats a MALFORMED Push signer as a deployment failure, not a missing route', async () => {
    // #2213 r23 `4015375741`. `pushUnconfigured` was `push_channel && !PK` —
    // a truthiness test on the env. A non-empty but MALFORMED key passes it,
    // so the rail looked configured while `sendPush` returned `not-requested`
    // having issued nothing. The loan then fell into the user-routing bucket
    // and was reported as "nobody to tell".
    //
    // That is the worse of the two misconfigurations: an unset key is at least
    // obviously unset, where a malformed one fails EVERY push on the
    // deployment while looking fine.
    subscriberFor = (w) => ({ ...bothRails(w), tg_chat_id: null });
    pushAttemptFor = () => 'not-requested'; // the shape a bad key produces
    loanRows = tenLoans().slice(-2);
    const { said } = await run(); // PUSH_CHANNEL_PK is SET, and unusable
    expect(sends.length).toBe(0);
    // Reported where it belongs: against the deployment, once, with a count.
    // TWO, not four (#2213 r27 `4016129208`): these two loans share one pair
    // of counterparties, so four OCCURRENCES are two subscribers.
    expect(said).toContain(': 2 subscriber(s) this tick have a Push channel set');
    expect(said).toContain('no Push was sent to them');
  });

  it('counts SUBSCRIBERS in the configuration warning, not appearances', async () => {
    // #2213 r27 `4016129208`. The sentence says "N subscriber(s)" and the
    // number was a tally of counterparty slots, so one wallet lending on five
    // loans reported as five misconfigured subscribers. On a busy chain that
    // turns a single stale subscription into what reads like a
    // deployment-wide outage — and the operator response to those two is not
    // the same.
    //
    // Two shapes in ONE case, because the bug is only visible in the
    // difference between them: the same count either way would prove nothing.
    subscriberFor = (w) => ({ ...bothRails(w), tg_chat_id: null });
    pushAttemptFor = () => 'not-requested';
    // Six loans, all on the shared pair of wallets: twelve appearances.
    loanRows = tenLoans().slice(-6);
    const shared = await run();
    // Anchored on the `chain=…: ` prefix — "12 subscriber(s)" contains
    // "2 subscriber(s)", so the loose form would pass on the very regression
    // this case exists to catch.
    expect(shared.said).toContain(': 2 subscriber(s) this tick have a Push channel set');

    // The same six loans with a counterparty pair of their own each.
    const known = new Map<string, number>();
    loanRows = tenLoans()
      .slice(-6)
      .map((r) => {
        const id = r.loan_id as number;
        const lender = `0x${String(id).padStart(40, '1')}`;
        const borrower = `0x${String(id).padStart(40, '2')}`;
        known.set(lender.toLowerCase(), id);
        known.set(borrower.toLowerCase(), id);
        return { ...r, lender, borrower };
      });
    subscriberFor = (w) =>
      known.has(w.toLowerCase()) ? { ...bothRails(w), tg_chat_id: null } : null;
    const distinct = await run();
    // Twelve wallets, and the allowance reaches some of them — however many
    // that is, it is MORE than the shared case's two, which is the whole
    // point: the number tracks subscribers and not loans.
    const reported = /: (\d+) subscriber\(s\) this tick have a Push channel/.exec(distinct.said);
    expect(reported).not.toBeNull();
    expect(Number(reported![1])).toBeGreaterThan(2);
  });

  it('reports the PAUSE, not the periodic switch, when both are off', async () => {
    // #2213 r24 `4015538614`. r22 added the pause read BELOW the periodic
    // gate, so with both off the periodic gate returned first and the operator
    // was told only about the switch — the milder of the two states, and the
    // one that leaves ordinary repayment open. A failed config read hid the
    // pause entirely. The contract checks the pause first because
    // `whenNotPaused` is a modifier; this lane now reports in the same order.
    diamondPaused = true;
    periodicEnabled = false;
    loanRows = tenLoans().slice(-3);
    const { stamped, said } = await run();
    expect(sends.length).toBe(0);
    expect(stamped).toEqual([]);
    expect(said).toContain('diamond is PAUSED');
    // The weaker state must not be the one reported in its place.
    expect(said).not.toContain('master switch is off');
  });

  it('does not spend a COLD identity probe on a chain it cannot admit', async () => {
    // #2213 r24 `4015538606`. r17 moved admission after the verdict so a warm
    // probe was not charged for — and left the opposite hole: a cold chain
    // that cannot be admitted still burns its probe, and the chain behind it,
    // whose probe is warm and which could have afforded the pass, is then
    // refused for the request the first one wasted.
    //
    // Base leads and spends down; Arb is cold on this first invocation, so its
    // probe is the request at stake.
    // The LEAD chain spends the allowance down to below what a cold chain
    // needs (its opening reads, one loan's sends, AND its probe). The two
    // behind it are then inadmissible — and the question this pins is whether
    // they nonetheless burn a probe each on the way to being refused.
    // One loan fewer than a tick fits, so something is left, but not enough.
    const lead = Array.from({ length: LOANS_PER_TICK - 1 }, (_, k) =>
      periodicLoan(600 - k, NOW - 29 * DAY + k * 60),
    );
    loanRowsByChain = {
      84532: lead,
      421614: [periodicLoan(700, NOW - 29 * DAY)],
      11155111: [periodicLoan(800, NOW - 29 * DAY)],
    };
    const { said } = await run({
      RPC_ARB_SEPOLIA: 'https://stub-421614.invalid',
      RPC_SEPOLIA: 'https://stub-11155111.invalid',
    });
    expect(said).toContain('skipped');
    // THE FIX HAS TWO HALVES AND BOTH NEED PINNING. An earlier version of
    // this test asserted only the WORDING, which is printed either way, so it
    // passed with the fix reverted — the fifth "passed for the wrong reason"
    // in this PR, and the same shape each time: the assertion sat where it
    // could not observe the change.
    //
    // Half one — ORDERING: admission runs before the probe, so a chain it
    // refuses spends nothing. Exactly one probe went out, the lead chain's.
    expect(identityProbes).toBe(1);
    // Half two — ARITHMETIC: the requirement INCLUDES the probe for a cold
    // chain, so the number an operator reads is what the chain would really
    // have needed. Derived, so it survives the constants moving.
    const coldNeed = CHAIN_OPENING_REQUESTS_AFTER_IDENTITY + MAX_SUBREQUESTS_PER_LOAN + 1;
    expect(said).toContain(`below the ${coldNeed} needed`);
  });

  it('does not claim progress the database refused to record', async () => {
    // #2213 r25 `4015755019`, carried over to the marks. A summary promising
    // that the next tick moves on, beside a warning that the record of what it
    // examined could not be written, is two lines of one report contradicting
    // each other — and the reassuring one is the one an operator acts on.
    markThrows = true;
    loanRows = tenLoans();
    const { said } = await run();
    // It still reports the tick honestly...
    expect(said).toContain('loan(s) in the notification window');
    // ...names the failed write and its consequence...
    expect(said).toContain('could not mark the');
    expect(said).toContain('the rest of the window is not reached');
    // ...and the summary says the next tick examines them again.
    expect(said).toContain('could not be marked');
    expect(marks.size).toBe(0);
  });

  it('counts a DEFERRED rail apart from a refused one', async () => {
    // #2213 r26 `4015927527`. The `refused` bucket's stated meaning is "keeps
    // failing until someone repairs it", which is what an operator acts on.
    // A 429 or a 5xx clears itself, so filing it there sends them to rotate a
    // credential during an incident that needed nobody.
    tgAccepts = 'transient';
    pushAttemptFor = () => 'failed';
    const ids = Array.from({ length: 12 }, (_, k) => 400 - k);
    loanRows = ids.map((id, k) => periodicLoan(id, NOW - 29 * DAY + k * 60)).reverse();
    const { said } = await run();
    // Telegram deferred on every loan the allowance reached; Push threw.
    expect(said).toContain(`${SENDS_PER_TICK / 2} deferred by the service`);
    // And NOTHING is filed as a refusal, which is the claim that would have
    // sent someone to repair a configuration that is fine.
    expect(said).toContain('0 refused by the service');
    expect(said).toContain(`${SENDS_PER_TICK / 2} rail(s) unconfirmed`);
  });

  it('leaves a loan the service only DEFERRED unstamped, so a later tick retries', async () => {
    // #2213 r27 `4016129201`, and the finding is that r26 bought half of its
    // own fix. Introducing `transient` told the operator the send would be
    // retried — while the loan STAMPED, because `attempted` was true and the
    // stamp is what `candidatesInWindow` excludes on. The diagnostic said
    // "deferred" and the behaviour was "abandoned": a thirty-second rate limit
    // could suppress a borrower's payment reminder for that checkpoint
    // permanently, which is worse than the flattening r26 set out to fix.
    tgAccepts = 'transient';
    subscriberFor = (w) => ({ ...bothRails(w), push_channel: null });
    loanRows = tenLoans().slice(-2);
    const { stamped, said } = await run();
    expect(sends.length).toBeGreaterThan(0); // it really did try
    expect(stamped).toEqual([]); // and kept the checkpoint retryable
    expect(said).toContain('deferred by the service');
  });

  it('leaves a loan unstamped when the linked chats cannot be read (#1722)', async () => {
    // The chat now lives in the agent's Telegram state object. A failed read
    // is NOT "no chat linked": that would stamp the checkpoint and lose the
    // Telegram reminder for good. It is a deferred rail, so the loan stays
    // retryable, exactly as a 429 from Telegram leaves it.
    tgStateThrows = true;
    subscriberFor = (w) => ({ ...bothRails(w), push_channel: null });
    loanRows = tenLoans().slice(-2);
    const { stamped, said } = await run();
    expect(sends.length).toBe(0); // nothing went to Telegram without a chat
    expect(stamped).toEqual([]);
    expect(said).toContain('deferred by the service');
  });

  it.each(['borrower', 'lender'] as const)(
    'sends nothing for a loan whose %s settings could not be read, and stamps nothing',
    async (unread) => {
      const lender = `0x${'5'.repeat(40)}`;
      const borrower = `0x${'6'.repeat(40)}`;
      loanRows = [{ ...dueLoan, lender, borrower }];
      settingsReadFailsFor = unread === 'borrower' ? borrower : lender;
      const { stamped, said } = await run();
      expect(sends.length).toBe(0);
      expect(stamped).toEqual([]);
      expect(settingsReadFailures).toBe(1); // no second read that could answer with a default
      expect(said).toContain('1 with reminder settings unread');
    },
  );

  it('keeps a DEFERRED party retryable when the other merely has no route', async () => {
    // #2213 r28 `4016565753` (P1). The old gate counted "subscribed with no
    // usable rail" as handled, so the moment one counterparty turned out to
    // have no channel, the OTHER one's rate-limited reminder stopped being
    // retryable and the checkpoint stamped — the lender's absence silently
    // spending the borrower's retry. Nothing was delivered to anybody, so
    // there was never a duplicate to protect against.
    const lender = `0x${'5'.repeat(40)}`;
    const borrower = `0x${'6'.repeat(40)}`;
    loanRows = [{ ...dueLoan, lender, borrower }];
    tgAccepts = 'transient';
    subscriberFor = (w) =>
      w.toLowerCase() === borrower.toLowerCase()
        ? { ...bothRails(w), push_channel: null } // Telegram only, deferred
        : {
            wallet: w,
            push_channel: null,
            tg_chat_id: null,
            locale: 'en',
            notify_maturity_approaching: 1,
          };
    const { stamped } = await run();
    expect(sends.length).toBeGreaterThan(0); // the borrower's rail really tried
    expect(stamped).toEqual([]);
  });

  it('does NOT call a mixed unknown-and-deferred attempt a clean deferral', async () => {
    // #2213 r28 `4016565763`. A Push whose fate is unknown MAY have arrived.
    // Retrying the loan because Telegram was rate-limited would then tell that
    // person about the same payment twice — so an unknown blocks the retry
    // exactly as a confirmed delivery does. The honest position is that the
    // platform cannot tell, and the two ways of being wrong are not
    // symmetrical: a duplicate reminder is worse than a missed courtesy one.
    tgAccepts = 'transient';
    pushAttemptFor = () => 'failed'; // issued, never confirmed
    loanRows = tenLoans().slice(-2);
    const { stamped, said } = await run();
    expect(stamped.length).toBe(2);
    // And the report still names both things for what they are.
    expect(said).toContain('deferred by the service');
    expect(said).toContain('rail(s) unconfirmed');
  });

  it('comes back for an opted-out party even though the other party was REFUSED', async () => {
    // FOUND IN MY OWN ADVERSARIAL PASS over the r28 root fix, not by a review
    // round, and recorded here because it is a consequence with a cost rather
    // than a free one.
    //
    // A refusal does not EARN a retry — it will fail identically until a
    // person repairs a credential — but neither may it BLOCK one, because it
    // is definitively not a delivery and so cannot tell anybody twice. The
    // opted-out party is owed another tick, and there is no way to reach them
    // without running the loop that re-attempts the refused rail beside them.
    //
    // So the price of that person's reminder is a futile send each time this
    // loan comes round, and on a deployment with a rotated token that is
    // every loan with an opted-out counterparty. What keeps it bounded is the
    // examination mark: an unstamped loan is marked exactly as a stamped one
    // would be, so the futile send costs once per pass round the window
    // rather than once per tick. Before r28 this case stamped and
    // cost nothing — that is the trade, stated rather than discovered later.
    const lender = `0x${'7'.repeat(40)}`;
    const borrower = `0x${'8'.repeat(40)}`;
    loanRows = [{ ...dueLoan, lender, borrower }];
    tgAccepts = 'refused';
    subscriberFor = (w) =>
      w.toLowerCase() === borrower.toLowerCase()
        ? { ...bothRails(w), push_channel: null }
        : { ...bothRails(w), notify_maturity_approaching: 0 };
    const { stamped } = await run();
    expect(sends.length).toBe(1); // the refused rail was tried, and refused
    expect(stamped).toEqual([]); // and the opted-out party keeps their tick
    // The loan is marked anyway, which is what bounds the cost above.
    expect(marks.get('84532:7')?.lap).toBe(1);
  });

  it('DOES stamp a loan the service refused — there is nothing to retry there', async () => {
    // The mirror of the case above, stated because the asymmetry is
    // deliberate rather than an oversight: `refused` means the same message
    // fails again until a person repairs a credential, so re-sending it every
    // tick for the rest of the window is waste that buys nobody a reminder.
    // `transient` means the opposite. Pinning only the retryable half would
    // leave the pair free to collapse back into one.
    tgAccepts = 'refused';
    subscriberFor = (w) => ({ ...bothRails(w), push_channel: null });
    loanRows = tenLoans().slice(-2);
    const { stamped } = await run();
    expect(stamped.length).toBe(2);
  });

  it('stamps a loan whose OTHER rail got through, however the first one failed', async () => {
    // A per-loan stamp, so leaving it unstamped for the deferred rail would
    // re-send to the counterparty that was already reached. Being told twice
    // about one payment is its own defect, and the reached party is the one
    // the reminder was for.
    tgAccepts = 'transient';
    pushAttemptFor = () => 'accepted';
    loanRows = tenLoans().slice(-2);
    const { stamped } = await run();
    expect(stamped.length).toBe(2);
  });

  it('says nothing about a cap it did not reach', async () => {
    // The ordinary case: a handful of due loans, everything sent, no warning
    // an operator has to learn to ignore.
    loanRows = tenLoans().slice(-3);
    const { stamped, said } = await run();
    expect(stamped.length).toBe(3);
    expect(said).not.toContain('in the notification window');
  });
});

describe('the payment deadline is the loan clock’s (#2808)', () => {
  // These cases use loan 70, never the shared `dueLoan` (7): `periodicLoan`
  // records the settlement the stub answers with per id, so re-using 7 with a
  // different settlement would leave later cases' chain disagreeing with it.

  /** A closed pause of `days`, long before now, after the loans' start at 0. */
  const closedPause = (days: number) => [
    { start: BigInt(NOW - 200 * DAY), end: BigInt(NOW - (200 - days) * DAY), pausedBefore: 0n },
  ];

  it('reminds about a period whose unmoved end has passed but whose deadline has not', async () => {
    // Monthly, settled 31 days ago: the unmoved end was yesterday. A 3-day
    // pause while the loan was open moves the deadline to two days from now,
    // which is inside the 3-day window — the chain still accepts payment.
    pauseLog = closedPause(3);
    loanRows = [periodicLoan(70, NOW - 31 * DAY)];
    const { stamps, writes } = await run();
    expect(stamps.map((s) => s.loanId)).toEqual([70]);
    // The stamp is the period's identity — the UNMOVED end — so the de-dup and
    // the chain's eligibility rule keep speaking about the same period.
    const stamp = writes.find((w) => w.sql.includes('period_pre_notified_at'))!;
    expect(Number(stamp.params[0])).toBe(NOW - 31 * DAY + 30 * DAY);
    // And the reader is told the deadline moved, by exactly how much.
    expect(pushBodies.length).toBeGreaterThan(0);
    expect(pushBodies[0]).toContain('3 days later than the loan');
    expect(pushBodies[0]).toContain('paused');
  });

  it('does not remind early when the credit puts the deadline past the window', async () => {
    // Unmoved end tomorrow; a 5-day pause moves the deadline to six days out,
    // past the 3-day lead time. A reminder now would be days early.
    pauseLog = closedPause(5);
    loanRows = [periodicLoan(70, NOW - 29 * DAY)];
    const { stamped } = await run();
    expect(stamped).toEqual([]);
    expect(sends).toEqual([]);
  });

  it('says nothing about a moved deadline when the protocol was never paused', async () => {
    const { stamped } = await run();
    expect(stamped).toEqual([7]);
    expect(pushBodies.every((b) => !b.includes('paused'))).toBe(true);
  });

  it('names the deadline the chain’s own start gives, and holds when it disagrees', async () => {
    // The stored start (0) predates the pause, so the stored row looks due in
    // two days. The chain re-originated the term after the pause — its start
    // credits nothing, and the deadline it gives was yesterday.
    pauseLog = closedPause(3);
    loanRows = [periodicLoan(70, NOW - 31 * DAY)];
    answer = (id) => ({
      id: BigInt(id),
      status: 0,
      periodicInterestCadence: 1,
      lastPeriodicInterestSettledAt: settledAtOf.get(id) ?? 0,
      startTime: BigInt(NOW - 100 * DAY),
    });
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(sends).toEqual([]);
    expect(said).toContain('is not the stored one');
  });

  it('reads a Diamond without the loan clock as never moving a deadline', async () => {
    pauseLogFails = 'unrouted';
    const { stamped } = await run();
    expect(stamped).toEqual([7]);
  });

  it('sends nothing when the pause log cannot be read', async () => {
    pauseLogFails = 'throws';
    const { stamped, said } = await run();
    expect(stamped).toEqual([]);
    expect(sends).toEqual([]);
    expect(said).toContain('could not read the pause log');
  });

  it('reads the log in one request and refuses one longer than that', async () => {
    await run();
    expect(pauseLogReads).toHaveLength(1);
    const page = pauseLogReads[0]!.count;
    // One entry past the single read: refused, never truncated.
    pauseLog = Array.from({ length: Number(page) + 1 }, (_, i) => ({
      start: BigInt(10 * i),
      end: BigInt(10 * i + 1),
      pausedBefore: BigInt(i),
    }));
    pauseLogReads.length = 0;
    const { stamped, said } = await run();
    expect(pauseLogReads).toHaveLength(1);
    expect(stamped).toEqual([]);
    expect(said).toContain('the pause log has');
  });
});
