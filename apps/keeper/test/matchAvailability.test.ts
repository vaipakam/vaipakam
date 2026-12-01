/**
 * The internal match availability record (#4142): the window rule, how an
 * episode opens, is looked at and ends, how its closing route is read from the
 * event log, and the weekly figures. Read-only: the fake client has no way to
 * send, and the module is never given one.
 */
import { describe, expect, it } from 'vitest';
import { encodeErrorResult, type Address } from 'viem';
import { INTERNAL_MATCH_EXECUTED_TOPIC } from '@vaipakam/lib/routeBuilder';
import type { EventLedger, LedgerRow } from '../src/eventLedger';
import {
  chooseLookLoans,
  classifyLook,
  median,
  observeMatchAvailability,
  reportLines,
  weekFigures,
  weekStart,
  weeklyMatchAvailabilityReport,
  MAX_LOOK_LOANS,
  MAX_PREVIEWS,
  NEW_LOOK_ROOM,
  ROUTE_LOOKUP_SEC,
  type MatchAvailabilityDeps,
} from '../src/matchAvailability';
import { createKeeperD1 } from './helpers/schemas';

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const DIAMOND = A(0xd1);
const KEEPER = A(0xee);
const OTHER = A(0x77);
const E18 = 10n ** 18n;
const topicOf = (id: bigint) => `0x${id.toString(16).padStart(64, '0')}`;

interface LoanState {
  status: number;
  threshold: number;
  ltv: bigint;
  hf: bigint;
  /** What the match preview shows. In the window, no match is the priority
   *  window's refusal (`InternalMatchOnlyBand`), as on chain. */
  preview?: 'match' | 'none' | 'revert';
}

const BAND_REFUSAL = encodeErrorResult({
  abi: [{ type: 'error', name: 'InternalMatchOnlyBand', inputs: [{ type: 'uint256' }, { type: 'uint256' }] }],
  errorName: 'InternalMatchOnlyBand',
  args: [8100n, 8500n],
});

function chain(loans: Map<bigint, LoanState>, cfg = { enabled: true, window: 500n }) {
  const previewed: bigint[] = [];
  const client = {
    readContract: async (args: { functionName: string; args?: readonly unknown[] }) => {
      if (args.functionName === 'getInternalMatchConfigBundle') return [cfg.enabled, cfg.window, 100n];
      throw new Error(`unexpected read ${args.functionName}`);
    },
    multicall: async (args: { contracts: { functionName: string; args: readonly [bigint] }[] }) =>
      args.contracts.map((c) => {
        const l = loans.get(c.args[0]);
        if (!l) return { status: 'failure', error: new Error('InvalidLoan') };
        if (c.functionName === 'getLoanDetails')
          return { status: 'success', result: { status: l.status, liquidationLtvBpsAtInit: l.threshold } };
        if (c.functionName === 'calculateLTV') return { status: 'success', result: l.ltv };
        return { status: 'success', result: l.hf };
      }),
    simulateCalls: async (args: { calls: { data: `0x${string}` }[] }) => {
      // The loan id is the call's first argument word.
      const id = BigInt(`0x${args.calls[0]!.data.slice(10, 74)}`);
      previewed.push(id);
      const l = loans.get(id)!;
      if (l.preview === 'revert') return { results: [{ status: 'failure', data: '0xdeadbeef', logs: [] }] };
      if (l.preview !== 'match') return { results: [{ status: 'failure', data: BAND_REFUSAL, logs: [] }] };
      return { results: [{ status: 'success', logs: [{ address: DIAMOND, topics: [INTERNAL_MATCH_EXECUTED_TOPIC, topicOf(id)] }] }] };
    },
  };
  return { client, previewed };
}

function ledgerOf(rows: LedgerRow[] | null): EventLedger {
  return {
    matching: async (_chain, kinds, arg, values) =>
      rows === null
        ? null
        : rows.filter((r) => kinds.includes(r.kind) && values.includes(String(r.args[arg]))),
    page: async () => null,
  };
}

/** A ledger row; rows of one block are one transaction unless `tx` says. */
const row = (kind: string, block: number, args: Record<string, unknown>, log = 1, tx = `0x${block}`): LedgerRow => ({
  kind,
  args,
  blockAt: 0,
  block,
  log,
  tx,
});
/** The status edge every status write emits; `from` Active unless given. */
const edge = (block: number, loanId: string, to: number, from = 0): LedgerRow =>
  row('LoanStatusChanged', block, { loanId, from, to }, 0);

function deps(
  db: ReturnType<typeof createKeeperD1>,
  client: ReturnType<typeof chain>['client'],
  over: Partial<MatchAvailabilityDeps> = {},
): MatchAvailabilityDeps {
  return {
    keeperDb: db.d1,
    ledger: ledgerOf([]),
    client: client as unknown as MatchAvailabilityDeps['client'],
    chainId: 84532,
    chainName: 'base-sepolia',
    diamond: DIAMOND,
    keeper: KEEPER,
    block: 1000n,
    nowSec: 1_000_000,
    deadlineMs: Number.POSITIVE_INFINITY,
    ...over,
  };
}

const episodes = (db: ReturnType<typeof createKeeperD1>) =>
  db.db.prepare(`SELECT * FROM match_availability_episode ORDER BY id`).all() as Record<string, unknown>[];

describe('classifyLook — the window rule', () => {
  const cfg = { enabled: true, windowBps: 500n };
  it('liquidatable below threshold plus window is in the window', () => {
    expect(classifyLook({ status: 0, thresholdBps: 8000, ltvBps: 8200n, hf: E18 - 1n }, cfg)).toMatchObject({
      kind: 'in-window',
      ceilingBps: 8500n,
    });
  });
  it('at the ceiling the outside routes are open', () => {
    expect(classifyLook({ status: 0, thresholdBps: 8000, ltvBps: 8500n, hf: E18 - 1n }, cfg).kind).toBe('above-window');
  });
  it('a health factor of 1 is not liquidatable', () => {
    expect(classifyLook({ status: 0, thresholdBps: 8000, ltvBps: 7000n, hf: E18 }, cfg).kind).toBe('cured');
  });
  it('a closed loan is closed whatever else it reads', () => {
    expect(classifyLook({ status: 1 }, cfg).kind).toBe('closed');
  });
  it('switch off, missing reads and a zero threshold', () => {
    expect(classifyLook({ status: 0, hf: 1n }, { ...cfg, enabled: false }).kind).toBe('switch-off');
    expect(classifyLook({}, cfg).kind).toBe('unread');
    expect(classifyLook({ status: 0, thresholdBps: 0, ltvBps: 1n, hf: 1n }, cfg).kind).toBe('unread');
  });
});

describe('observeMatchAvailability', () => {
  it('opens an episode, counts the looks and ends it matched by the platform keeper', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: E18 - 5n, preview: 'none' }]]);
    const { client } = chain(loans);

    const r1 = await observeMatchAvailability(deps(db, client, { nowSec: 100 }), [7n]);
    expect(r1).toMatchObject({ switchOn: true, inWindow: 1, opened: 1 });
    loans.get(7n)!.preview = 'match';
    await observeMatchAvailability(deps(db, client, { nowSec: 160 }), [7n]);
    await observeMatchAvailability(deps(db, client, { nowSec: 220 }), [7n]);
    let [e] = episodes(db);
    expect(e).toMatchObject({ looks: 3, available_looks: 2, first_available_at: 160, last_available_at: 220, ended_at: null });

    // Matched: the loan is no longer Active, and the event log names this
    // keeper as the matcher with the loan as leg B.
    loans.get(7n)!.status = 3;
    const ledger = ledgerOf([
      edge(1001, '7', 5),
      row('InternalMatchExecuted', 1001, { loanIdA: '9', loanIdB: '7', loanIdC: '0', matcher: KEEPER }),
    ]);
    const r4 = await observeMatchAvailability(deps(db, client, { nowSec: 280, block: 1002n, ledger }), []);
    expect(r4).toMatchObject({ ended: 1, routesResolved: 1 });
    [e] = episodes(db);
    expect(e).toMatchObject({ ended_at: 280, outcome: 'matched', matcher: 'platform', route: 'internal-match', route_pending: 0 });
  });

  it('an outside matcher is told apart from the keeper', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n, preview: 'match' }]]);
    const { client } = chain(loans);
    await observeMatchAvailability(deps(db, client), [7n]);
    loans.get(7n)!.status = 3;
    const ledger = ledgerOf([
      edge(1000, '7', 5),
      row('InternalMatchExecuted', 1000, { loanIdA: '7', loanIdB: '8', loanIdC: '0', matcher: OTHER }),
    ]);
    await observeMatchAvailability(deps(db, client, { ledger, nowSec: 1_000_060 }), []);
    expect(episodes(db)[0]).toMatchObject({ outcome: 'matched', matcher: 'outside' });
  });

  it('a loan that leaves upward waits for the route that closes it', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n, preview: 'none' }]]);
    const { client } = chain(loans);
    await observeMatchAvailability(deps(db, client, { block: 1000n }), [7n]);
    loans.get(7n)!.ltv = 8600n;
    // A partial liquidation from before the episode ended does not count.
    const early = row('LoanPartiallyLiquidated', 1001, { loanId: '7' });
    await observeMatchAvailability(deps(db, client, { block: 1005n, ledger: ledgerOf([early]) }), [7n]);
    expect(episodes(db)[0]).toMatchObject({ outcome: 'left_upward', route_pending: 1, route: null });
    const ledger = ledgerOf([early, edge(1010, '7', 4), row('HFLiquidationTriggered', 1010, { loanId: '7' })]);
    await observeMatchAvailability(deps(db, client, { block: 1011n, ledger }), []);
    expect(episodes(db)[0]).toMatchObject({ outcome: 'left_upward', route: 'hf-liquidation', route_pending: 0 });
  });

  it('a cure ends the episode with no route to find; a loan back in the window opens a new one', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n }]]);
    const { client } = chain(loans);
    await observeMatchAvailability(deps(db, client), [7n]);
    loans.get(7n)!.hf = E18;
    await observeMatchAvailability(deps(db, client), []);
    loans.get(7n)!.hf = 1n;
    await observeMatchAvailability(deps(db, client), [7n]);
    const all = episodes(db);
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ outcome: 'cured', route_pending: 0 });
    expect(all[1]).toMatchObject({ ended_at: null });
  });

  it('the switch going off ends open episodes; while off with none open nothing is read', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n }]]);
    const on = chain(loans);
    await observeMatchAvailability(deps(db, on.client), [7n]);
    const off = chain(loans, { enabled: false, window: 500n });
    await observeMatchAvailability(deps(db, off.client), [7n]);
    expect(episodes(db)[0]).toMatchObject({ outcome: 'switch_off' });
    const r = await observeMatchAvailability(deps(db, off.client), [7n]);
    expect(r).toMatchObject({ switchOn: false, inWindow: 0 });
    expect(off.previewed).toEqual([]);
  });

  it('a failed preview, or one past the deadline, is an unread look and never "no match"', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n, preview: 'revert' }]]);
    const { client } = chain(loans);
    await observeMatchAvailability(deps(db, client), [7n]);
    expect(episodes(db)[0]).toMatchObject({ looks: 0, unread_looks: 1, available_looks: 0 });
  });

  it('with more loans in the window than the preview budget, the budget rotates so every episode is read', async () => {
    const db = createKeeperD1();
    const n = MAX_PREVIEWS + 5;
    const loans = new Map<bigint, LoanState>();
    const ids: bigint[] = [];
    for (let i = 1; i <= n; i++) {
      loans.set(BigInt(i), { status: 0, threshold: 8000, ltv: 8100n, hf: 1n, preview: 'none' });
      ids.push(BigInt(i));
    }
    const { client, previewed } = chain(loans);

    const r1 = await observeMatchAvailability(deps(db, client, { nowSec: 100 }), ids);
    expect(r1).toMatchObject({ inWindow: n, opened: n, previews: { noMatch: MAX_PREVIEWS, unread: 5 } });
    expect(previewed).toEqual(ids.slice(0, MAX_PREVIEWS));

    // The second run previews the five the first could not reach first, then
    // the longest-unpreviewed of the rest.
    previewed.length = 0;
    await observeMatchAvailability(deps(db, client, { nowSec: 160 }), ids);
    expect(previewed.slice(0, 5)).toEqual(ids.slice(MAX_PREVIEWS));
    expect(previewed).toHaveLength(MAX_PREVIEWS);
    for (const e of episodes(db)) expect(Number(e.looks)).toBeGreaterThanOrEqual(1);

    // Every open episode is still checked for its end, budget or not.
    loans.get(ids[n - 1]!)!.hf = E18;
    const r3 = await observeMatchAvailability(deps(db, client, { nowSec: 220 }), ids.slice(0, n - 1));
    expect(r3.ended).toBe(1);
  });

  it('a partial match that leaves the loan open is not its route; the edge that closes it is', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n, preview: 'match' }]]);
    const { client } = chain(loans);
    await observeMatchAvailability(deps(db, client, { block: 1000n }), [7n]);
    loans.get(7n)!.status = 1;
    const ledger = ledgerOf([
      // A partial match in block 1001 leaves loan 7 Active (no edge); it is
      // repaid in block 1003, in a transaction of its own.
      row('InternalMatchExecuted', 1001, { loanIdA: '7', loanIdB: '8', loanIdC: '0', matcher: KEEPER }),
      edge(1001, '8', 5),
      edge(1003, '7', 1),
      row('LoanRepaid', 1003, { loanId: '7' }),
    ]);
    await observeMatchAvailability(deps(db, client, { block: 1004n, ledger }), []);
    expect(episodes(db)[0]).toMatchObject({ outcome: 'closed', matcher: null, route: 'repaid', route_pending: 0 });
  });

  it('a close with no route event in its transaction is named by the status it closed to; none yet stays pending', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n }]]);
    const { client } = chain(loans);
    await observeMatchAvailability(deps(db, client, { block: 1000n }), [7n]);
    loans.get(7n)!.status = 3;
    // Only a partial liquidation so far: the loan was still Active after it.
    const partial = row('LoanPartiallyLiquidated', 1001, { loanId: '7' });
    await observeMatchAvailability(deps(db, client, { block: 1002n, ledger: ledgerOf([partial]) }), []);
    expect(episodes(db)[0]).toMatchObject({ outcome: 'closed', route: null, route_pending: 1 });
    await observeMatchAvailability(deps(db, client, { block: 1006n, ledger: ledgerOf([partial, edge(1005, '7', 3)]) }), []);
    expect(episodes(db)[0]).toMatchObject({ outcome: 'closed', route: 'settled', route_pending: 0 });
  });

  it('open episodes cannot take the whole look limit: new loans keep their room, and what is skipped is counted for the week', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>();
    const first: bigint[] = [];
    for (let i = 1; i <= MAX_LOOK_LOANS; i++) {
      loans.set(BigInt(i), { status: 0, threshold: 8000, ltv: 8100n, hf: 1n });
      first.push(BigInt(i));
    }
    const { client } = chain(loans);
    const now = Date.UTC(2026, 10, 25, 12) / 1000;
    await observeMatchAvailability(deps(db, client, { nowSec: now }), first);
    expect(episodes(db)).toHaveLength(MAX_LOOK_LOANS);

    // 10 new loans arrive; the 100 open episodes alone would fill the limit.
    const fresh: bigint[] = [];
    for (let i = 1001; i <= 1010; i++) {
      loans.set(BigInt(i), { status: 0, threshold: 8000, ltv: 8100n, hf: 1n });
      fresh.push(BigInt(i));
    }
    const r = await observeMatchAvailability(deps(db, client, { nowSec: now + 60 }), [...fresh, ...first]);
    expect(r).toMatchObject({ opened: 10, skipped: { new: 0, open: 10 } });
    // The ten open episodes left unread are the least recently seen next time.
    const unread = episodes(db).filter((e) => e.last_seen_at === now).map((e) => e.loan_id);
    expect(unread).toHaveLength(10);
    const r2 = await observeMatchAvailability(deps(db, client, { nowSec: now + 120 }), [...fresh, ...first]);
    expect(r2.skipped).toEqual({ new: 0, open: 10 });
    for (const e of episodes(db)) if (unread.includes(e.loan_id)) expect(e.last_seen_at).toBe(now + 120);

    // More new loans than their room: the rest is counted, not dropped silently.
    const many: bigint[] = [];
    for (let i = 2001; i <= 2000 + NEW_LOOK_ROOM + 7; i++) {
      loans.set(BigInt(i), { status: 0, threshold: 8000, ltv: 8100n, hf: 1n });
      many.push(BigInt(i));
    }
    const r3 = await observeMatchAvailability(deps(db, client, { nowSec: now + 180 }), [...many, ...fresh, ...first]);
    expect(r3.skipped.new).toBe(7);

    const posts: string[][] = [];
    const d = { keeperDb: db.d1, chainId: 84532, chainName: 'base-sepolia', diamond: DIAMOND, nowSec: Date.UTC(2026, 11, 1) / 1000 };
    await weeklyMatchAvailabilityReport(d, true, async (h, lines) => (posts.push([h, ...lines]), true));
    const skippedOpen = 10 + 10 + r3.skipped.open;
    expect(posts[0]).toContain(
      `Left unread by the ${MAX_LOOK_LOANS}-loan look limit, over 4 looks: 7 sightings of liquidatable loans not yet in an episode, ${skippedOpen} of open episodes`,
    );
  });

  it('a failed read of an open episode counts as a look that could not tell, and neither ends it nor counts it seen', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n, preview: 'none' }]]);
    const { client } = chain(loans);
    const now = Date.UTC(2026, 10, 25, 12) / 1000;
    await observeMatchAvailability(deps(db, client, { nowSec: now }), [7n]);
    // The loan's reads now fail (the fake answers InvalidLoan for an unknown id).
    const kept = loans.get(7n)!;
    loans.delete(7n);
    await observeMatchAvailability(deps(db, client, { nowSec: now + 60 }), [7n]);
    await observeMatchAvailability(deps(db, client, { nowSec: now + 120 }), []);
    expect(episodes(db)[0]).toMatchObject({ looks: 1, unread_looks: 2, ended_at: null, last_seen_at: now });
    loans.set(7n, kept);
    await observeMatchAvailability(deps(db, client, { nowSec: now + 180 }), [7n]);
    expect(episodes(db)[0]).toMatchObject({ looks: 2, unread_looks: 2, ended_at: null, last_seen_at: now + 180 });

    const posts: string[][] = [];
    const d = { keeperDb: db.d1, chainId: 84532, chainName: 'base-sepolia', diamond: DIAMOND, nowSec: Date.UTC(2026, 11, 1) / 1000 };
    await weeklyMatchAvailabilityReport(d, true, async (h, lines) => (posts.push([h, ...lines]), true));
    expect(posts[0]).toContain('Looks that could not tell: 2 of 4');
  });

  it('episodes whose reads keep failing cannot starve the rest: every attempted look counts toward the rotation', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>();
    const all: bigint[] = [];
    const total = MAX_LOOK_LOANS + 20;
    for (let i = 1; i <= total; i++) {
      loans.set(BigInt(i), { status: 0, threshold: 8000, ltv: 8100n, hf: 1n });
      all.push(BigInt(i));
    }
    const { client } = chain(loans);
    const now = Date.UTC(2026, 10, 25, 12) / 1000;
    // Two runs open an episode for every loan (the first opens 100, the second the rest).
    await observeMatchAvailability(deps(db, client, { nowSec: now }), all);
    await observeMatchAvailability(deps(db, client, { nowSec: now + 60 }), all);
    expect(episodes(db).filter((e) => e.ended_at === null)).toHaveLength(total);

    // More episodes than the look limit now fail every read; ten stay healthy.
    const healthy = all.slice(-10).map(String);
    const kept = new Map(loans);
    for (const id of all.slice(0, total - 10)) loans.delete(id);
    // The scan no longer lists any of them; only open episodes are looked at.
    let t = now + 120;
    for (let run = 0; run < 3; run++, t += 60) await observeMatchAvailability(deps(db, client, { nowSec: t }), []);
    const rows = episodes(db);
    for (const e of rows) {
      expect(e.ended_at).toBeNull();
      if (healthy.includes(String(e.loan_id))) expect(Number(e.last_seen_at)).toBeGreaterThan(now + 60);
      // A failing episode's window record is untouched by its failed looks.
      else expect(Number(e.last_seen_at)).toBeLessThanOrEqual(now + 60);
    }
    // Each failing episode was attempted, and counted as a look that could not tell.
    expect(rows.filter((e) => !healthy.includes(String(e.loan_id))).every((e) => Number(e.unread_looks) >= 1)).toBe(true);
    for (const [id, l] of kept) loans.set(id, l);
  });

  it('loans with no open episode rotate too: one that keeps reading outside the window does not hold its place', () => {
    const report = { skipped: { new: 0, open: 0 } } as Parameters<typeof chooseLookLoans>[3];
    const fresh = Array.from({ length: MAX_LOOK_LOANS + 30 }, (_, i) => BigInt(i + 1));
    const lookedAt = new Map<string, number>();
    const first = chooseLookLoans([], fresh, lookedAt, report);
    expect(first).toEqual(fresh.slice(0, MAX_LOOK_LOANS));
    expect(report.skipped).toEqual({ new: 30, open: 0 });
    for (const id of first) lookedAt.set(String(id), 100);
    // Next run: the thirty never looked at go first, then the oldest of the rest in scan order.
    const second = chooseLookLoans([], fresh, lookedAt, report);
    expect(second.slice(0, 30)).toEqual(fresh.slice(MAX_LOOK_LOANS));
    expect(second).toHaveLength(MAX_LOOK_LOANS);
    // With open episodes filling the limit, new loans keep their room and rotate within it.
    const open = Array.from({ length: MAX_LOOK_LOANS }, (_, i) => String(10_000 + i));
    const third = chooseLookLoans(open, fresh, lookedAt, report);
    expect(third.filter((id) => id < 10_000n)).toHaveLength(NEW_LOOK_ROOM);
    expect(report.skipped).toEqual({ new: fresh.length - NEW_LOOK_ROOM, open: MAX_LOOK_LOANS - NEW_LOOK_ROOM });
  });

  it('route lookups rotate: episodes whose route is never found cannot hold up newer ones', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>();
    const ids: bigint[] = [];
    for (let i = 1; i <= 60; i++) {
      loans.set(BigInt(i), { status: 0, threshold: 8000, ltv: 8100n, hf: 1n });
      ids.push(BigInt(i));
    }
    const { client } = chain(loans);
    await observeMatchAvailability(deps(db, client, { nowSec: 100, block: 1000n }), ids);
    for (const l of loans.values()) l.status = 1;
    // Every loan closes; the event log has nothing for any of them yet.
    await observeMatchAvailability(deps(db, client, { nowSec: 160, block: 1002n }), []);
    const lookedUp = (rows: Record<string, unknown>[]) => rows.filter((e) => e.route_looked_at !== null).length;
    expect(lookedUp(episodes(db))).toBe(50);
    // The next run looks up the ten not yet looked up first.
    await observeMatchAvailability(deps(db, client, { nowSec: 220, block: 1003n }), []);
    const rows = episodes(db);
    expect(lookedUp(rows)).toBe(60);
    expect(rows.filter((e) => e.route_looked_at === 220)).toHaveLength(50);
  });

  it('a node slower than the run\'s deadline cannot hold the pass: the look returns by it, unread', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n, preview: 'none' }]]);
    const { client } = chain(loans);
    await observeMatchAvailability(deps(db, client), [7n]);
    expect(episodes(db)[0]).toMatchObject({ looks: 1, unread_looks: 0 });

    let multicalls = 0;
    const slow = {
      ...client,
      multicall: () => {
        multicalls += 1;
        return new Promise<never>(() => undefined);
      },
    };
    const started = Date.now();
    const r = await observeMatchAvailability(deps(db, slow, { deadlineMs: started + 100 }), [7n]);
    expect(Date.now() - started).toBeLessThan(2_000);
    // One aggregate, no per-loan serial retry; the open episode's look is unread.
    expect(multicalls).toBe(1);
    expect(r).toMatchObject({ switchOn: true, inWindow: 0 });
    expect(episodes(db)[0]).toMatchObject({ looks: 1, unread_looks: 1, ended_at: null });

    // A preview that outlasts the deadline is unread too, and no other starts.
    const slowPreview = { ...client, simulateCalls: () => new Promise<never>(() => undefined) };
    await observeMatchAvailability(deps(db, slowPreview, { deadlineMs: Date.now() + 100 }), [7n]);
    expect(episodes(db)[0]).toMatchObject({ looks: 1, unread_looks: 2, ended_at: null });
  });

  it('no match in the window is the priority window\'s refusal, read as no match, not as unread', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n, preview: 'none' }]]);
    const { client } = chain(loans);
    const r = await observeMatchAvailability(deps(db, client), [7n]);
    expect(r.previews).toEqual({ match: 0, noMatch: 1, unread: 0 });
    expect(episodes(db)[0]).toMatchObject({ looks: 1, unread_looks: 0, available_looks: 0 });
  });

  it('past the run deadline nothing is read', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n }]]);
    const { client, previewed } = chain(loans);
    const r = await observeMatchAvailability(deps(db, client, { deadlineMs: 0 }), [7n]);
    expect(r.switchOn).toBeNull();
    expect(previewed).toEqual([]);
    expect(episodes(db)).toHaveLength(0);
  });

  it('an unreadable ledger keeps the route pending; seven days on it is unresolved', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n }]]);
    const { client } = chain(loans);
    await observeMatchAvailability(deps(db, client), [7n]);
    loans.get(7n)!.status = 2;
    await observeMatchAvailability(deps(db, client, { ledger: ledgerOf(null) }), []);
    expect(episodes(db)[0]).toMatchObject({ outcome: 'closed', route_pending: 1 });
    await observeMatchAvailability(deps(db, client, { nowSec: 1_000_000 + ROUTE_LOOKUP_SEC }), []);
    expect(episodes(db)[0]).toMatchObject({ outcome: 'closed', route: 'unresolved', route_pending: 0 });
  });
});

describe('the weekly report', () => {
  it('weekStart is the Monday 00:00 UTC that opens the week', () => {
    // 2026-12-01 is a Tuesday.
    const tue = Date.UTC(2026, 11, 1, 15) / 1000;
    expect(new Date(weekStart(tue) * 1000).toISOString()).toBe('2026-11-30T00:00:00.000Z');
  });

  it('weekFigures and median', () => {
    const base = { looks: 2, unread_looks: 1, route_pending: 0 };
    const f = weekFigures([
      { ...base, first_available_at: null, last_available_at: null, ended_at: 50, outcome: 'cured', matcher: null },
      { ...base, first_available_at: 10, last_available_at: 70, ended_at: 100, outcome: 'matched', matcher: 'platform' },
      { ...base, first_available_at: 10, last_available_at: 40, ended_at: 50, outcome: 'matched', matcher: 'outside' },
      { ...base, first_available_at: 10, last_available_at: 30, ended_at: 90, outcome: 'left_upward', matcher: null },
      { ...base, first_available_at: 10, last_available_at: 10, ended_at: null, outcome: null, matcher: null },
    ]);
    expect(f).toMatchObject({ seen: 5, available: 4, matched: 2, matchedOutside: 1, leftUnmatched: 1, stillOpen: 1, unreadLooks: 5, looks: 15 });
    // Spans 90, 40, 20 → median 40.
    expect(f.medianAvailableSec).toBe(40);
    expect(median([1, 2, 3, 4])).toBe(3);
    expect(reportLines(f, true)[0]).toContain('on');
  });

  it('a match-available loan closed by another route counts as left unmatched, with its span', async () => {
    const base = { looks: 2, unread_looks: 0, matcher: null, first_available_at: 10, last_available_at: 40, ended_at: 60, outcome: 'closed' };
    // Route found (repaid), route unresolved after seven days, route still looked for.
    const f = weekFigures([
      { ...base, route_pending: 0 },
      { ...base, route_pending: 0, last_available_at: 20 },
      { ...base, route_pending: 1 },
    ]);
    expect(f).toMatchObject({ available: 3, matched: 0, leftUnmatched: 2, stillOpen: 1 });
    // Spans 30 and 10.
    expect(f.medianAvailableSec).toBe(20);
  });

  it('end to end: a match-available loan that is repaid is reported as left unmatched', async () => {
    const db = createKeeperD1();
    const loans = new Map<bigint, LoanState>([[7n, { status: 0, threshold: 8000, ltv: 8100n, hf: 1n, preview: 'match' }]]);
    const { client } = chain(loans);
    const now = Date.UTC(2026, 10, 25, 12) / 1000;
    await observeMatchAvailability(deps(db, client, { nowSec: now, block: 1000n }), [7n]);
    loans.get(7n)!.status = 1;
    const ledger = ledgerOf([edge(1001, '7', 1), row('LoanRepaid', 1001, { loanId: '7' })]);
    await observeMatchAvailability(deps(db, client, { nowSec: now + 60, block: 1002n, ledger }), []);
    expect(episodes(db)[0]).toMatchObject({ outcome: 'closed', route: 'repaid', route_pending: 0 });
    const posts: string[][] = [];
    const d = { keeperDb: db.d1, chainId: 84532, chainName: 'base-sepolia', diamond: DIAMOND, nowSec: Date.UTC(2026, 11, 1) / 1000 };
    await weeklyMatchAvailabilityReport(d, true, async (h, lines) => (posts.push([h, ...lines]), true));
    expect(posts[0]).toContain('  left the window unmatched: 1 (100%)');
    expect(posts[0]).toContain('  still open or route not yet known: 0 (0%)');
    expect(posts[0]).toContain('Median time a match stayed available: 0s');
  });

  it('posts last week once per network, counting episodes by the week they opened', async () => {
    const db = createKeeperD1();
    const now = Date.UTC(2026, 11, 1, 12) / 1000;
    const lastWeek = Date.UTC(2026, 10, 25) / 1000;
    db.db
      .prepare(
        `INSERT INTO match_availability_episode (chain_id, diamond, loan_id, opened_at, opened_block, open_ltv_bps, ceiling_bps,
           looks, available_looks, first_available_at, last_available_at, last_seen_at, ended_at, outcome, matcher)
         VALUES (84532, ?, '7', ?, 1, 8100, 8500, 3, 2, ?, ?, ?, ?, 'matched', 'outside')`,
      )
      .run(DIAMOND.toLowerCase(), lastWeek, lastWeek + 60, lastWeek + 120, lastWeek + 120, lastWeek + 180);
    const posts: string[][] = [];
    const deliver = async (h: string, lines: string[]) => {
      posts.push([h, ...lines]);
      return true;
    };
    const d = { keeperDb: db.d1, chainId: 84532, chainName: 'base-sepolia', diamond: DIAMOND, nowSec: now };
    expect(await weeklyMatchAvailabilityReport(d, true, deliver)).toBe('sent');
    expect(await weeklyMatchAvailabilityReport(d, true, deliver)).toBe('not-due');
    expect(posts).toHaveLength(1);
    expect(posts[0]![0]).toContain('week from 2026-11-23');
    expect(posts[0]).toContain('Episodes seen: 1');
    expect(posts[0]).toContain('  matched by an outside matcher: 1 (100%)');
    expect(posts[0]).toContain('Median time a match stayed available: 2m');
  });

  it('a failed delivery is tried again', async () => {
    const db = createKeeperD1();
    const d = { keeperDb: db.d1, chainId: 84532, chainName: 'base-sepolia', diamond: DIAMOND, nowSec: 2_000_000 };
    expect(await weeklyMatchAvailabilityReport(d, false, async () => false)).toBe('failed');
    expect(await weeklyMatchAvailabilityReport(d, false, async () => true)).toBe('sent');
  });
});
