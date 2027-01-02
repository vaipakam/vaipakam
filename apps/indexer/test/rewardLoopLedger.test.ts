/**
 * RL-2 (#1303) — reward loop-closure ledger + /metrics/loop-closure
 * (docs/DesignsAndPlans/VpfiRecyclingLoopClosureDesign.md §6 RL-2).
 *
 * Runs against the REAL migrated schema (0042). Covers the design's
 * load-bearing rules: retention credits/min-clamped debits
 * (rewards-spent-first, never re-inflated), exactly-once replay safety,
 * per-user same-day netting (the 200%-day and mixed-user-day cases), the
 * zero-distribution `null` convention, and the cumulative stock ratio.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import {
  applyRewardLoopLedger,
  ensureRewardLoopBackfill,
  type RewardLoopLog,
} from '../src/rewardLoopLedger';
import { handleLoopClosure, handleRewardsClaimed } from '../src/rewardRoutes';
import { _stampIngestedBeforeTime } from '../src/chainIndexer';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const CHAIN = 84532;
const ALICE = '0x00000000000000000000000000000000000000aa';
const BOB = '0x00000000000000000000000000000000000000bb';
const ZERO = '0x0000000000000000000000000000000000000000';

// Fixed "today" so day bucketing is deterministic: the route computes
// todayId from Date.now(), so anchor test blocks to the CURRENT epoch-day.
const NOW = Math.floor(Date.now() / 1000);
const TODAY = Math.floor(NOW / 86400);
const TODAY_TS = TODAY * 86400 + 3600; // 01:00 UTC today
// The route publishes a day's figures as FINAL only once the day has ended
// and the ingest's time watermark has passed it (#1349 M5) — today is always
// in progress. So the route cases put their events on YESTERDAY and stamp
// the watermark into today, through the real caught-up stamp.
const CLOSED = TODAY - 1;
const CLOSED_TS = CLOSED * 86400 + 3600; // 01:00 UTC yesterday

/** Record "every claim before 00:01 UTC today is ingested", as a caught-up
 *  pass would, so yesterday reads as complete. */
async function recordThroughYesterday(env: Env) {
  await _stampIngestedBeforeTime(env, CHAIN, BigInt(TODAY * 86400 + 60));
}

function makeHarness() {
  const h: SqliteD1 = createSqliteD1(ALL_MIGRATIONS);
  // The chain under test must be one this Worker serves, or the route
  // refuses it as unserved (#2654).
  const env = { DB: h.d1, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
  return { h, env };
}

/**
 * One scan pass as `runChainPass` drives it (#2835): the one-time backfill
 * runs once in the pass prologue, then the per-block writer. The writer no
 * longer runs the backfill check itself, so a bare call would skip the
 * replay the real pass always runs first.
 */
async function scanPass(
  ...args: Parameters<typeof applyRewardLoopLedger>
): Promise<number> {
  await ensureRewardLoopBackfill(args[1], args[2]);
  return applyRewardLoopLedger(...args);
}

let logCounter = 0;
function log(
  eventName: string,
  user: string,
  amount: bigint,
  blockNumber = 100n,
  extra: Record<string, unknown> = {},
): RewardLoopLog {
  return {
    eventName,
    args: { user, amount, ...extra },
    blockNumber,
    transactionHash: `0x${(++logCounter).toString(16).padStart(64, '0')}`,
    logIndex: logCounter,
  };
}

function ts(blocks: Array<[bigint, number]>): Map<bigint, number> {
  return new Map(blocks);
}

async function retained(h: SqliteD1, user: string): Promise<string> {
  const row = h.db
    .prepare(
      `SELECT retained FROM reward_retention WHERE chain_id = ? AND user = ?`,
    )
    .get(CHAIN, user) as { retained: string } | undefined;
  return row?.retained ?? '0';
}


describe('the reward ledger rows name their last event (#3921 B2)', () => {
  it('each row names the latest event folded into it', async () => {
    const { h, env } = makeHarness();
    const U = '0x00000000000000000000000000000000000000a1';
    await scanPass(
      [
        { ...log('RewardDeliveredToVault', U, 10n, 300n), transactionIndex: 4, logIndex: 2 },
        { ...log('InteractionRewardsClaimed', U, 3n, 301n), transactionIndex: 1, logIndex: 0 },
      ],
      env,
      CHAIN,
      ts([
        [300n, 86_400 * 5],
        [301n, 86_400 * 5 + 10],
      ]),
    );
    const at = (sql: string) => Object.values(h.db.prepare(sql).get() as object);
    const cols = 'last_event_block, last_event_tx_index, last_event_log_index';
    // Every reward event rewrites the user's retention row (a claim with the
    // figure unchanged), so it names the later event too.
    expect(at(`SELECT ${cols} FROM reward_retention`)).toEqual([301, 1, 0]);
    expect(at(`SELECT ${cols} FROM reward_day_user`)).toEqual([301, 1, 0]);
    expect(at(`SELECT ${cols} FROM reward_loop_totals`)).toEqual([301, 1, 0]);
  });
});

describe('applyRewardLoopLedger', () => {
  it('credits retention on vault delivery and records the day flow', async () => {
    const { h, env } = makeHarness();
    const applied = await scanPass(
      [
        log('InteractionRewardsClaimed', ALICE, 100n),
        log('RewardDeliveredToVault', ALICE, 100n, 100n, { claimDayId: 5n }),
      ],
      env,
      CHAIN,
      ts([[100n, TODAY_TS]]),
    );
    expect(applied).toBe(2);
    expect(await retained(h, ALICE)).toBe('100');

    const day = h.db
      .prepare(
        `SELECT distributed, vault_delivered, reward_funded_debits
           FROM reward_day_user WHERE chain_id = ? AND user = ?`,
      )
      .get(CHAIN, ALICE) as Record<string, string>;
    expect(day.distributed).toBe('100');
    expect(day.vault_delivered).toBe('100');
    expect(day.reward_funded_debits).toBe('0');
  });

  it('min-clamps debits: rewards spent first, never negative, personal deposits never re-inflate', async () => {
    const { h, env } = makeHarness();
    await scanPass(
      [
        log('RewardDeliveredToVault', ALICE, 60n),
        // Debit 100 > retained 60 → ledger drops to 0, clamp records 60.
        log('VaultVpfiDebited', ALICE, 100n, 100n, { recipient: ALICE }),
        // A further debit with zero retained is a no-op on the ledger.
        log('VaultVpfiDebited', ALICE, 50n, 100n, { recipient: ALICE }),
      ],
      env,
      CHAIN,
      ts([[100n, TODAY_TS]]),
    );
    expect(await retained(h, ALICE)).toBe('0');
    const day = h.db
      .prepare(
        `SELECT reward_funded_debits FROM reward_day_user
          WHERE chain_id = ? AND user = ?`,
      )
      .get(CHAIN, ALICE) as { reward_funded_debits: string };
    // Only the CLAMPED decrement counts (60, not 150) — a naive raw sum
    // would understate closure on mixed-fund days.
    expect(day.reward_funded_debits).toBe('60');
  });

  it('is exactly-once: replaying the same logs changes nothing', async () => {
    const { h, env } = makeHarness();
    const logs = [
      log('RewardDeliveredToVault', ALICE, 40n),
      log('InteractionRewardsClaimed', ALICE, 40n),
    ];
    const first = await scanPass(
      logs,
      env,
      CHAIN,
      ts([[100n, TODAY_TS]]),
    );
    const replay = await scanPass(
      logs,
      env,
      CHAIN,
      ts([[100n, TODAY_TS]]),
    );
    expect(first).toBe(2);
    expect(replay).toBe(0);
    expect(await retained(h, ALICE)).toBe('40');
    const totals = h.db
      .prepare(
        `SELECT cum_distributed, retained_stock FROM reward_loop_totals
          WHERE chain_id = ?`,
      )
      .get(CHAIN) as Record<string, string>;
    expect(totals.cum_distributed).toBe('40');
    expect(totals.retained_stock).toBe('40');
  });
});

describe('GET /metrics/loop-closure', () => {
  async function fetchMetric(env: Env) {
    await recordThroughYesterday(env);
    const res = await handleLoopClosure(
      new Request(
        `http://indexer.local/metrics/loop-closure?chainId=${CHAIN}&days=7`,
      ),
      env,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as {
      daily: Array<{
        dayId: number;
        distributed: string;
        netVaultDelivered: string;
        ratio: number | null;
      }>;
      cumulative: {
        cumDistributed: string;
        retainedStock: string;
        ratio: number | null;
      };
    };
  }

  it('same-day claim-and-spend counts once, never 200% (pre-governor: reads as 0, the conservative lower bound)', async () => {
    const { env } = makeHarness();
    // Alice claims 100 to the vault and spends the same 100 the same day.
    await scanPass(
      [
        log('InteractionRewardsClaimed', ALICE, 100n),
        log('RewardDeliveredToVault', ALICE, 100n),
        log('VaultVpfiDebited', ALICE, 100n, 100n, { recipient: ALICE }),
      ],
      env,
      CHAIN,
      ts([[100n, CLOSED_TS]]),
    );
    const body = await fetchMetric(env);
    // Dense series: every day in the 7-day window gets a bucket.
    expect(body.daily).toHaveLength(7);
    const day = body.daily.find((d) => d.dayId === CLOSED)!;
    // net = max(0, 100 − 100) = 0; with absorbed still 0 (pre-PR-3a) the
    // day reads 0.0 — the tokens re-entered as a tariff the ledger can't
    // yet see, and the metric may NEVER overstate closure.
    expect(day.netVaultDelivered).toBe('0');
    expect(day.ratio).toBe(0);
    // Quiet RECORDED days are explicit null-ratio buckets, not missing
    // entries — a zero there is a fact, because the record covers the day.
    const quiet = body.daily.find((d) => d.dayId === CLOSED - 3)!;
    expect(quiet.distributed).toBe('0');
    expect(quiet.ratio).toBeNull();
  });

  it('nets PER USER: Bob spending old rewards cannot cancel Alice’s same-day delivery', async () => {
    const { env } = makeHarness();
    await scanPass(
      // The day before: Bob earned 50 into his vault.
      [log('RewardDeliveredToVault', BOB, 50n, 90n)],
      env,
      CHAIN,
      ts([[90n, CLOSED_TS - 86400]]),
    );
    await scanPass(
      [
        // The closed day: Alice claims 100 to vault and keeps it; Bob spends his 50.
        log('InteractionRewardsClaimed', ALICE, 100n),
        log('RewardDeliveredToVault', ALICE, 100n),
        log('VaultVpfiDebited', BOB, 50n, 100n, { recipient: BOB }),
      ],
      env,
      CHAIN,
      ts([[100n, CLOSED_TS]]),
    );
    const body = await fetchMetric(env);
    const day = body.daily.find((d) => d.dayId === CLOSED);
    // Aggregate netting would report 100 − 50 = 50; per-user netting keeps
    // Alice's full 100 (Bob's row nets max(0, 0 − 50) = 0).
    expect(day?.netVaultDelivered).toBe('100');
    expect(day?.ratio).toBe(1);
  });

  it('reports null (not 0/NaN/∞) on zero-distribution days and serves the cumulative stock ratio', async () => {
    const { env } = makeHarness();
    // A delivery-only day (no InteractionRewardsClaimed row — synthetic,
    // but exercises the convention directly).
    await scanPass(
      [log('RewardDeliveredToVault', ALICE, 70n)],
      env,
      CHAIN,
      ts([[100n, CLOSED_TS]]),
    );
    const body = await fetchMetric(env);
    const day = body.daily.find((d) => d.dayId === CLOSED)!;
    expect(day.ratio).toBeNull();
    expect(body.cumulative.cumDistributed).toBe('0');
    expect(body.cumulative.retainedStock).toBe('70');
    expect(body.cumulative.ratio).toBeNull();
  });
});

describe('GET /metrics/loop-closure — which days are known (#1349 M5)', () => {
  type Day = {
    dayId: number;
    status: string;
    distributed: string | null;
    netVaultDelivered: string | null;
    absorbed: string | null;
    ratio: number | null;
  };
  async function body(env: Env) {
    const res = await handleLoopClosure(
      new Request(`http://indexer.local/metrics/loop-closure?chainId=${CHAIN}&days=7`),
      env,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as { recordedBefore: string | null; daily: Day[]; cumulative: unknown };
  }
  async function claimOn(env: Env, at: number) {
    await scanPass(
      [log('InteractionRewardsClaimed', ALICE, 100n), log('RewardDeliveredToVault', ALICE, 100n)],
      env,
      CHAIN,
      ts([[100n, at]]),
    );
  }

  it('with no watermark, NO day is known: every day unrecorded, amounts null — never zero', async () => {
    const { env } = makeHarness();
    // A real claim exists, but nothing says how far the record reaches.
    await claimOn(env, CLOSED_TS);
    const b = await body(env);
    expect(b.recordedBefore).toBeNull();
    // No lifetime figures either: a missing totals row is not "zero, lifetime".
    expect(b.cumulative).toBeNull();
    expect(b.daily).toHaveLength(7);
    for (const d of b.daily) {
      expect(d).toMatchObject({
        status: 'unrecorded',
        distributed: null,
        netVaultDelivered: null,
        absorbed: null,
        ratio: null,
      });
    }
  });

  it('the day in progress is partial — its amounts so far, and NO ratio', async () => {
    const { env } = makeHarness();
    await claimOn(env, TODAY_TS);
    await recordThroughYesterday(env);
    // Advance the record past the claim: still partial, because the day
    // has not ended — a part-day ratio is not a lower bound on the final.
    await _stampIngestedBeforeTime(env, CHAIN, BigInt(TODAY_TS + 60));
    const b = await body(env);
    expect(b.recordedBefore).toBe(new Date((TODAY_TS + 60) * 1000).toISOString());
    expect(b.daily.find((d) => d.dayId === TODAY)).toMatchObject({
      status: 'partial',
      distributed: '100',
      netVaultDelivered: '100',
      ratio: null,
    });
    // Straddle partner: the closed day before it is complete, zero and all.
    expect(b.daily.find((d) => d.dayId === CLOSED)).toMatchObject({
      status: 'complete',
      distributed: '0',
      ratio: null,
    });
  });

  it('a LAGGING record: the day it stops in is partial, the days after it unrecorded', async () => {
    const { env } = makeHarness();
    await ensureRewardLoopBackfill(env, CHAIN);
    // The record reaches only to 06:00 three days ago.
    const stoppedAt = (TODAY - 3) * 86400 + 6 * 3600;
    await _stampIngestedBeforeTime(env, CHAIN, BigInt(stoppedAt));
    const b = await body(env);
    const st = (id: number) => b.daily.find((d) => d.dayId === id)!;
    expect(st(TODAY - 4).status).toBe('complete');
    expect(st(TODAY - 4).distributed).toBe('0');
    expect(st(TODAY - 3)).toMatchObject({ status: 'partial', distributed: '0', ratio: null });
    for (const id of [TODAY - 2, TODAY - 1, TODAY]) {
      expect(st(id)).toMatchObject({ status: 'unrecorded', distributed: null, ratio: null });
    }
  });

  it('the stamp is monotonic: a regressed head never moves the record back', async () => {
    const { env } = makeHarness();
    await ensureRewardLoopBackfill(env, CHAIN);
    await _stampIngestedBeforeTime(env, CHAIN, BigInt(TODAY * 86400 + 60));
    await _stampIngestedBeforeTime(env, CHAIN, BigInt((TODAY - 2) * 86400));
    const b = await body(env);
    expect(b.recordedBefore).toBe(new Date((TODAY * 86400 + 60) * 1000).toISOString());
    expect(b.daily.find((d) => d.dayId === CLOSED)!.status).toBe('complete');
  });

  it('the stamp writes the time row ALONE — the notified watermark has its own stamp', async () => {
    // The notified watermark carries the replay planning of Codex #2489 and
    // is stamped separately; this stamp must never touch it.
    const { h, env } = makeHarness();
    await _stampIngestedBeforeTime(env, CHAIN, BigInt(TODAY * 86400 + 60));
    await _stampIngestedBeforeTime(env, CHAIN, BigInt((TODAY - 2) * 86400));
    const rows = h.db
      .prepare(`SELECT kind, last_block FROM indexer_cursor WHERE chain_id = ? ORDER BY kind`)
      .all(CHAIN) as Array<{ kind: string; last_block: number }>;
    expect(rows).toEqual([{ kind: 'ingested-before-time', last_block: TODAY * 86400 + 60 }]);
  });
});

describe('robustness (Codex #1310 round 1)', () => {
  it('retries sentinel block timestamps in place, and THROWS (failing the scan) when unrecoverable', async () => {
    const { h, env } = makeHarness();
    const l = log('RewardDeliveredToVault', ALICE, 30n, 100n);
    // Retry also fails → the ledger must throw so the ingest scan fails
    // and the cursor never advances past the reward event (the cron path
    // has no guaranteed overlapping scan — a silent skip loses it).
    await expect(
      scanPass(
        [l],
        env,
        CHAIN,
        ts([[100n, TODAY_TS]]),
        new Set([100n]),
        async () => null,
      ),
    ).rejects.toThrow(/unrecoverable block timestamp/);
    expect(await retained(h, ALICE)).toBe('0');
    // Same log, retry now returns the real chain timestamp → applied
    // under the true day (no dedup row was written by the failed pass).
    const applied = await scanPass(
      [l],
      env,
      CHAIN,
      ts([[100n, TODAY_TS]]),
      new Set([100n]),
      async () => TODAY_TS,
    );
    expect(applied).toBe(1);
    expect(await retained(h, ALICE)).toBe('30');
  });

  it('backfill replays pre-boundary fee pulls as debits, excludes post-boundary ones', async () => {
    const { h, env } = makeHarness();
    const seedActivity = (
      block: number,
      logIndex: number,
      kind: string,
      args: Record<string, string>,
      blockAt: number,
    ) =>
      h.db
        .prepare(
          `INSERT INTO activity_events
             (chain_id, block_number, log_index, tx_hash, kind,
              loan_id, offer_id, actor, args_json, block_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
        )
        .run(
          CHAIN,
          block,
          logIndex,
          `0x${block.toString(16).padStart(64, '0')}`,
          kind,
          ALICE,
          JSON.stringify(args),
          blockAt,
        );

    const t0 = TODAY_TS - 3 * 86400;
    // Historical: delivery 100, then a fee of 40 observable only as
    // NotificationFeeBilled (pre-VaultVpfiDebited era).
    seedActivity(10, 0, 'RewardDeliveredToVault', { user: ALICE, amount: '100' }, t0);
    seedActivity(20, 0, 'NotificationFeeBilled', { payer: ALICE, vpfiAmount: '40' }, t0 + 3600);
    // Boundary: the first VaultVpfiDebited row (both events fire in the
    // same transaction from here on — replaying the fee twin would
    // double-decrement).
    seedActivity(30, 0, 'VaultVpfiDebited', { user: ALICE, amount: '10', recipient: ALICE }, t0 + 7200);
    seedActivity(30, 1, 'NotificationFeeBilled', { payer: ALICE, vpfiAmount: '10' }, t0 + 7200);

    await scanPass([], env, CHAIN, ts([]));

    // 100 delivered − 40 (pre-boundary fee) − 10 (boundary debit,
    // counted ONCE despite its fee twin) = 50.
    expect(await retained(h, ALICE)).toBe('50');
  });

  it('backfill with NO VaultVpfiDebited rows treats every fee pull as pre-boundary', async () => {
    const { h, env } = makeHarness();
    const seed = (block: number, kind: string, args: Record<string, string>) =>
      h.db
        .prepare(
          `INSERT INTO activity_events
             (chain_id, block_number, log_index, tx_hash, kind,
              loan_id, offer_id, actor, args_json, block_at)
           VALUES (?, ?, 0, ?, ?, NULL, NULL, ?, ?, ?)`,
        )
        .run(
          CHAIN,
          block,
          `0x${block.toString(16).padStart(64, '0')}`,
          kind,
          ALICE,
          JSON.stringify(args),
          TODAY_TS - 2 * 86400,
        );

    // Right-after-migration state: deliveries + a reward-funded fee,
    // but the VaultVpfiDebited event has never fired on this chain yet.
    seed(10, 'RewardDeliveredToVault', { user: ALICE, amount: '100' });
    seed(20, 'NotificationFeeBilled', {
      payer: ALICE,
      vpfiAmount: '60',
    });

    await scanPass([], env, CHAIN, ts([]));

    // A null boundary must mean "replay ALL of them", not "skip all"
    // (Codex #1310 r3): 100 − 60 = 40; skipping would overstate at 100.
    expect(await retained(h, ALICE)).toBe('40');
  });

  it('VpfiRecycled feeds the absorption term: daily absorbed + cumulative + ratio', async () => {
    const { env } = makeHarness();
    await scanPass(
      [
        log('InteractionRewardsClaimed', ALICE, 100n),
        // A forfeit recycled into the bucket the same day (PR-3a feed).
        // VpfiRecycled carries no user arg — day-aggregate only.
        {
          eventName: 'VpfiRecycled',
          args: { source: 0, refId: 42n, amount: 60n, dayId: 5n },
          blockNumber: 100n,
          transactionHash: `0x${'cd'.repeat(32)}`,
          logIndex: 999,
        },
      ],
      env,
      CHAIN,
      ts([[100n, CLOSED_TS]]),
    );
    await recordThroughYesterday(env);
    const res = await handleLoopClosure(
      new Request(
        `http://indexer.local/metrics/loop-closure?chainId=${CHAIN}&days=7`,
      ),
      env,
    );
    const body = (await res.json()) as {
      daily: Array<{ dayId: number; absorbed: string; ratio: number | null }>;
      cumulative: { cumAbsorbed: string; ratio: number | null };
    };
    const day = body.daily.find((d) => d.dayId === CLOSED)!;
    expect(day.absorbed).toBe('60');
    // (net 0 + absorbed 60) / distributed 100 = 0.6
    expect(day.ratio).toBe(0.6);
    expect(body.cumulative.cumAbsorbed).toBe('60');
  });

  it('VpfiRecycledPreLaunch feeds absorption too — this ratio is not day-scoped', async () => {
    const { env } = makeHarness();
    // #1504 split pre-launch absorption onto its own event so the RECYCLING
    // day series would stop filing it under day 0. RL-2's ratio is a
    // different metric: it buckets by the UTC BLOCK day and asks whether
    // value came back into the sink, not which programme day earned it.
    // Dropping the new event here would have made `absorbed`, `cum_absorbed`
    // and both ratios permanently undercount — a fix for one metric
    // silently breaking another (Codex #1508 r1 P2).
    await scanPass(
      [
        log('InteractionRewardsClaimed', ALICE, 100n),
        {
          // No dayId at all: the event deliberately names no day.
          eventName: 'VpfiRecycledPreLaunch',
          args: { source: 0, refId: 7n, amount: 40n },
          blockNumber: 100n,
          transactionHash: `0x${'ef'.repeat(32)}`,
          logIndex: 998,
        },
      ],
      env,
      CHAIN,
      ts([[100n, CLOSED_TS]]),
    );
    await recordThroughYesterday(env);
    const res = await handleLoopClosure(
      new Request(
        `http://indexer.local/metrics/loop-closure?chainId=${CHAIN}&days=7`,
      ),
      env,
    );
    const body = (await res.json()) as {
      daily: Array<{ dayId: number; absorbed: string; ratio: number | null }>;
      cumulative: { cumAbsorbed: string };
    };
    const day = body.daily.find((d) => d.dayId === CLOSED)!;
    expect(day.absorbed).toBe('40');
    expect(day.ratio).toBe(0.4);
    expect(body.cumulative.cumAbsorbed).toBe('40');
  });

  it('backfill replays historical fee debits (NotificationFeeBilled) pre-boundary, with (block, log_index) precision', async () => {
    const { h, env } = makeHarness();
    const seed = (
      block: number,
      logIndex: number,
      kind: string,
      args: Record<string, unknown>,
    ) =>
      h.db
        .prepare(
          `INSERT INTO activity_events
             (chain_id, block_number, log_index, tx_hash, kind,
              loan_id, offer_id, actor, args_json, block_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
        )
        .run(
          CHAIN,
          block,
          logIndex,
          `0x${(block * 1000 + logIndex).toString(16).padStart(64, '0')}`,
          kind,
          ALICE,
          JSON.stringify(args),
          TODAY_TS - 86400,
        );

    seed(10, 0, 'RewardDeliveredToVault', { user: ALICE, amount: '100' });
    // Historical fee debits, only observable via their own events then:
    seed(20, 0, 'NotificationFeeBilled', {
      loanId: '1',
      isLenderSide: true,
      payer: ALICE,
      vpfiAmount: '15',
      configuredFeeVpfi1e18: '15',
    });
    // Upgrade block 30: an old-facet fee at log_index 1 (BEFORE the
    // first debit at log_index 5) must replay; the fee twin AFTER it must
    // not.
    seed(30, 1, 'NotificationFeeBilled', {
      payer: ALICE,
      vpfiAmount: '10',
    });
    seed(30, 5, 'VaultVpfiDebited', {
      user: ALICE,
      amount: '20',
      recipient: ALICE,
    });
    seed(30, 6, 'NotificationFeeBilled', {
      loanId: '3',
      isLenderSide: false,
      payer: ALICE,
      vpfiAmount: '20',
      configuredFeeVpfi1e18: '20',
    });

    await scanPass([], env, CHAIN, ts([]));

    // 100 − 15 (fee) − 10 (same-block pre-boundary fee) − 20
    // (canonical debit; its fee twin skipped) = 55.
    expect(await retained(h, ALICE)).toBe('55');
  });

  it('backfills historical reward events from activity_events once, dedup-safe against live replay', async () => {
    const { h, env } = makeHarness();
    // A historical wallet-paid claim the ingest cursor already passed —
    // present only in activity_events.
    h.db
      .prepare(
        `INSERT INTO activity_events
           (chain_id, block_number, log_index, tx_hash, kind,
            loan_id, offer_id, actor, args_json, block_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
      )
      .run(
        CHAIN,
        50,
        7,
        '0x' + 'ab'.repeat(32),
        'InteractionRewardsClaimed',
        ALICE,
        JSON.stringify({ user: ALICE, fromDay: '1', toDay: '2', amount: '80' }),
        TODAY_TS - 86400,
      );

    // First ledger invocation (empty live logs) runs the backfill.
    await scanPass([], env, CHAIN, ts([]));
    let totals = h.db
      .prepare(
        `SELECT cum_distributed, backfill_done FROM reward_loop_totals
          WHERE chain_id = ?`,
      )
      .get(CHAIN) as { cum_distributed: string; backfill_done: number };
    expect(totals.cum_distributed).toBe('80');
    expect(totals.backfill_done).toBe(1);

    // A live re-delivery of the SAME log (overlap) must not double-count,
    // and the backfill must not re-run.
    await scanPass(
      [
        {
          eventName: 'InteractionRewardsClaimed',
          args: { user: ALICE, amount: 80n },
          blockNumber: 50n,
          transactionHash: '0x' + 'ab'.repeat(32),
          logIndex: 7,
        },
      ],
      env,
      CHAIN,
      ts([[50n, TODAY_TS - 86400]]),
    );
    totals = h.db
      .prepare(
        `SELECT cum_distributed, backfill_done FROM reward_loop_totals
          WHERE chain_id = ?`,
      )
      .get(CHAIN) as { cum_distributed: string; backfill_done: number };
    expect(totals.cum_distributed).toBe('80');
  });
});

describe('a reward paid by its last page (StagingDelivered)', () => {
  const WALLET = 1;
  const VAULT = 2;
  const HELD = 3;
  const figures = (h: SqliteD1) => ({
    totals: h.db.prepare(`SELECT cum_distributed, retained_stock, backfill_done FROM reward_loop_totals WHERE chain_id = ?`).get(CHAIN),
    day: h.db.prepare(`SELECT distributed, vault_delivered FROM reward_day_user WHERE chain_id = ? AND user = ?`).get(CHAIN, ALICE),
  });
  const activity = (h: SqliteD1, block: number, kind: string, args: Record<string, unknown>) =>
    h.db
      .prepare(
        `INSERT INTO activity_events
           (chain_id, block_number, log_index, tx_hash, kind, loan_id, offer_id, actor, args_json, block_at)
         VALUES (?, ?, 1, ?, ?, NULL, NULL, ?, ?, ?)`,
      )
      .run(CHAIN, block, '0x' + 'cd'.repeat(32), kind, ALICE, JSON.stringify({ user: ALICE, ...args }), CLOSED_TS);

  it('the total is what arrived: the payment and the vault credit are one event', async () => {
    const { h, env } = makeHarness();
    const paid = log('StagingDelivered', ALICE, 40n, 100n, { venue: VAULT });
    await scanPass([paid], env, CHAIN, ts([[100n, CLOSED_TS]]));
    const once = figures(h);
    expect(once).toEqual({
      totals: { cum_distributed: '40', retained_stock: '40', backfill_done: 1 },
      day: { distributed: '40', vault_delivered: '40' },
    });
    // The same log read again changes nothing.
    await scanPass([paid], env, CHAIN, ts([[100n, CLOSED_TS]]));
    expect(figures(h)).toEqual(once);
  });

  it('two payments of one claim both count; a share set apart counts when released', async () => {
    const { h, env } = makeHarness();
    await scanPass(
      [
        log('StagingDelivered', ALICE, 40n, 100n, { venue: VAULT }),
        log('RewardDeliveredToVault', ALICE, 10n),
        log('InteractionRewardsClaimed', ALICE, 10n),
        log('StagingDelivered', ALICE, 7n, 100n, { venue: HELD }),
        log('StagingDelivered', ALICE, 5n, 100n, { venue: WALLET }),
      ],
      env,
      CHAIN,
      ts([[100n, CLOSED_TS]]),
    );
    expect(figures(h).day).toEqual({ distributed: '55', vault_delivered: '50' });
  });

  it('a ledger built before the event was counted is rebuilt in order, once', async () => {
    const { h, env } = makeHarness();
    // Paid 40 into the vault, then 30 left it: the old rules knew no credit,
    // so the debit was clamped at nothing.
    activity(h, 10, 'StagingDelivered', { amount: '40', venue: VAULT });
    activity(h, 11, 'VaultVpfiDebited', { amount: '30' });
    h.db.prepare(`INSERT INTO reward_loop_totals (chain_id, backfill_done) VALUES (?, 1)`).run(CHAIN);
    h.db
      .prepare(
        `INSERT INTO reward_loop_events
           (chain_id, block_number, log_index, tx_hash, kind, user, amount, day_id, retained_delta, block_at)
         VALUES (?, 11, 1, '0xcd', 'VaultVpfiDebited', ?, '30', ?, '0', ?)`,
      )
      .run(CHAIN, ALICE, CLOSED, CLOSED_TS);

    await ensureRewardLoopBackfill(env, CHAIN);
    expect(figures(h).totals).toEqual({ cum_distributed: '40', retained_stock: '10', backfill_done: 1 });

    // Rebuilt once: what is only in the ledger now stays there.
    h.db.prepare(`DELETE FROM activity_events`).run();
    await ensureRewardLoopBackfill(env, CHAIN);
    expect(figures(h).totals).toEqual({ cum_distributed: '40', retained_stock: '10', backfill_done: 1 });
  });

  it('a replay longer than one pass may query finishes over several passes', async () => {
    const { h, env } = makeHarness();
    for (let b = 1; b <= 70; b++) activity(h, b, 'StagingDelivered', { amount: '1', venue: VAULT });
    h.db.prepare(`INSERT INTO reward_loop_totals (chain_id, backfill_done) VALUES (?, 1)`).run(CHAIN);
    // One pass: at most 50 queries, every statement of a batch counted.
    const pass = () => {
      let left = 50;
      const spend = (n: number) => {
        if ((left -= n) < 0) throw new Error('too many queries in one pass');
      };
      const wrap = (st: D1PreparedStatement): D1PreparedStatement =>
        new Proxy(st, {
          get(t, k) {
            const v = Reflect.get(t, k) as unknown;
            if (typeof v !== 'function') return v;
            return (...args: unknown[]) => {
              if (k === 'first' || k === 'all' || k === 'run') spend(1);
              const out = (v as (...x: unknown[]) => unknown).apply(t, args);
              return k === 'bind' ? wrap(out as D1PreparedStatement) : out;
            };
          },
        });
      const DB = {
        prepare: (sql: string) => wrap(env.DB.prepare(sql)),
        batch: (sts: D1PreparedStatement[]) => {
          spend(sts.length);
          return env.DB.batch(sts);
        },
      };
      return ensureRewardLoopBackfill({ ...env, DB } as unknown as Env, CHAIN);
    };
    let passes = 0;
    while (figures(h).totals.backfill_done !== 1 || passes === 0) {
      const before = Number(figures(h).totals.cum_distributed);
      await pass().catch(() => undefined);
      expect(++passes).toBeLessThan(30);
      if (passes > 1) expect(Number(figures(h).totals.cum_distributed) + figures(h).totals.backfill_done).toBeGreaterThan(before);
    }
    expect(figures(h).totals).toEqual({ cum_distributed: '70', retained_stock: '70', backfill_done: 1 });
  });
});

describe('/rewards/claimed (RW-31)', () => {
  type Claimed = {
    wallet: string;
    recordedBefore: string | null;
    pending: string | null;
    totals: { claimed: string; vaultDelivered: string; claimDays: number; firstClaimDay: string | null; lastClaimDay: string | null } | null;
  };
  async function fetchClaimed(env: Env, wallet: string): Promise<{ status: number; body: Claimed }> {
    const res = await handleRewardsClaimed(new Request(`http://indexer.local/rewards/claimed?chainId=${CHAIN}&wallet=${wallet}`), env);
    return { status: res.status, body: (await res.json()) as Claimed };
  }
  const day = (d: number) => new Date(d * 86_400_000).toISOString().slice(0, 10);

  it('sums every claim the wallet was paid, venue or not, on the claim-day basis', async () => {
    const { env } = makeHarness();
    await scanPass(
      [
        // Day before yesterday: 100 claimed into the vault.
        log('InteractionRewardsClaimed', ALICE, 100n, 100n),
        log('RewardDeliveredToVault', ALICE, 100n, 100n, { claimDayId: 1n }),
        // Yesterday: 40 claimed to the wallet, then a held release of 5 to the vault.
        log('InteractionRewardsClaimed', ALICE, 40n, 101n),
        log('InteractionRewardsClaimed', ALICE, 5n, 101n, { fromDay: 0n, toDay: 0n }),
        log('RewardDeliveredToVault', ALICE, 5n, 101n, { claimDayId: 2n }),
        // Someone else's claim is not Alice's.
        log('InteractionRewardsClaimed', BOB, 999n, 101n),
      ],
      env,
      CHAIN,
      ts([
        [100n, CLOSED_TS - 86400],
        [101n, CLOSED_TS],
      ]),
    );
    await recordThroughYesterday(env);
    const { status, body } = await fetchClaimed(env, ALICE.toUpperCase().replace('0X', '0x'));
    expect(status).toBe(200);
    expect(body.wallet).toBe(ALICE);
    expect(body.pending).toBeNull();
    expect(body.totals).toEqual({
      claimed: '145',
      vaultDelivered: '105',
      claimDays: 2,
      firstClaimDay: day(CLOSED - 1),
      lastClaimDay: day(CLOSED),
    });
  });

  it('a wallet that never claimed reads zero only against a recorded moment', async () => {
    const { env } = makeHarness();
    await scanPass([log('InteractionRewardsClaimed', BOB, 1n)], env, CHAIN, ts([[100n, CLOSED_TS]]));
    // No caught-up pass yet: unknown, never zero.
    let r = await fetchClaimed(env, ALICE);
    expect(r.body.pending).toBe('unrecorded');
    expect(r.body.totals).toBeNull();
    await recordThroughYesterday(env);
    r = await fetchClaimed(env, ALICE);
    expect(r.body.pending).toBeNull();
    expect(r.body.totals).toEqual({ claimed: '0', vaultDelivered: '0', claimDays: 0, firstClaimDay: null, lastClaimDay: null });
  });

  it('withholds totals while the chain’s ledger replay has not finished', async () => {
    const { env } = makeHarness();
    // The watermark exists, but the one-time replay never ran on this chain.
    await recordThroughYesterday(env);
    const r = await fetchClaimed(env, ALICE);
    expect(r.body.pending).toBe('replaying');
    expect(r.body.totals).toBeNull();
  });

  it('the loop route states no figure while the replay has not finished, and returns them after it', async () => {
    const { env } = makeHarness();
    await recordThroughYesterday(env);
    const get = async () => {
      const res = await handleLoopClosure(
        new Request(`http://indexer.local/metrics/loop-closure?chainId=${CHAIN}&days=7`),
        env,
      );
      return (await res.json()) as {
        recordedBefore: string | null;
        pending: string | null;
        daily: { status: string; distributed: string | null }[];
        cumulative: unknown;
      };
    };
    const before = await get();
    expect(before.pending).toBe('replaying');
    expect(before.recordedBefore).toBeNull();
    expect(before.cumulative).toBeNull();
    expect(before.daily.every((d) => d.status === 'unrecorded' && d.distributed === null)).toBe(true);
    await ensureRewardLoopBackfill(env, CHAIN);
    const after = await get();
    expect(after.pending).toBeNull();
    expect(after.cumulative).not.toBeNull();
    expect(after.daily.some((d) => d.status === 'complete')).toBe(true);
  });

  it('the loop route reads rows and completeness markers in one batch', async () => {
    const { env } = makeHarness();
    const db = env.DB;
    let batches = 0;
    const counted = { ...env, DB: { prepare: db.prepare.bind(db), batch: (s: never) => { batches++; return db.batch(s); } } } as unknown as Env;
    await handleLoopClosure(new Request(`http://indexer.local/metrics/loop-closure?chainId=${CHAIN}&days=7`), counted);
    expect(batches).toBe(1);
  });

  it('refuses a malformed wallet', async () => {
    const { env } = makeHarness();
    const r = await fetchClaimed(env, '0x1234');
    expect(r.status).toBe(400);
  });
});

describe('per-block writer reads no one-time flag (#2835)', () => {
  it('applyRewardLoopLedger does not re-check the backfill flag per block', async () => {
    const { env } = makeHarness();
    // The pass prologue's check, done once.
    await ensureRewardLoopBackfill(env, CHAIN);
    const seen: string[] = [];
    const db = env.DB;
    const spied = {
      ...env,
      DB: new Proxy(db, {
        get(target, prop, receiver) {
          if (prop === 'prepare') {
            return (sql: string) => {
              seen.push(sql);
              return target.prepare(sql);
            };
          }
          const v = Reflect.get(target, prop, receiver);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      }),
    } as Env;
    // Three event blocks, as the block-by-block scan delivers them.
    for (const b of [100n, 101n, 102n]) {
      await applyRewardLoopLedger(
        [log('InteractionRewardsClaimed', ALICE, 10n, b)],
        spied,
        CHAIN,
        ts([[b, TODAY_TS]]),
      );
    }
    expect(seen.filter((q) => /backfill_done/.test(q))).toEqual([]);
    // A block with none of the ledger's events costs no query at all.
    seen.length = 0;
    await applyRewardLoopLedger(
      [{ eventName: 'LoanRepaid', args: {}, blockNumber: 103n, transactionHash: `0x${'01'.repeat(32)}`, logIndex: 0 }],
      spied,
      CHAIN,
      ts([[103n, TODAY_TS]]),
    );
    expect(seen).toEqual([]);
  });
});
