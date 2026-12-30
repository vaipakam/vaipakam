/**
 * #4960: how long a failing forced sale waits for a silent venue, over the
 * keeper's real private tables. What decides that a sale is failing, and that
 * a working one is never held, is in failedSale.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Address, PublicClient } from 'viem';
import { judgeFailedSale } from '@vaipakam/lib/routeBuilder';
import type { Env } from '../src/env';
import { venueHold, type HeldSale } from '../src/failedSale';
import { LoanSkips } from '../src/loanSkips';
import { READ_GAP_MAX_SEC, observeSaleHolds, saleHoldLimitSec, saleHolds, type SaleHoldKind } from '../src/saleHold';
import { createKeeperD1 } from './helpers/schemas';
import type { SqliteD1 } from './helpers/sqliteD1';

const CHAIN = 84532;
const DIAMOND = '0x00000000000000000000000000000000000000D1' as Address;
const HOUR = 3_600;
const T0 = 1_800_000_000;
const SOME = [{ failed: ['zeroex:unanswered', 'univ3:declined'], ranked: [] as never[] }];
const NONE = [{ failed: ['zeroex:unanswered', 'univ3:unanswered'], ranked: [] as never[] }];
const ALL = [{ failed: ['zeroex:declined', 'univ3:declined'], ranked: [] as never[] }];

let h: SqliteD1;
let env: Env;
let at: number;
beforeEach(() => {
  h = createKeeperD1();
  env = { KEEPER_DB: h.d1 } as unknown as Env;
  at = T0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const client = (opensAt = 0n) =>
  ({ readContract: async () => [opensAt === 0n ? 0n : 1n, 0n, opensAt], getBlock: async () => ({ timestamp: BigInt(at) }) }) as unknown as PublicClient;

/** Ask the rule afresh, as each run does: nothing is kept in memory. Null when
 *  the failing sale may be sent. */
const ask = async (kind: SaleHoldKind, quotes: readonly { failed: string[]; ranked: never[] }[], loanId = 7n, opensAt = 0n) => {
  const venues = venueHold({
    loanId,
    kind,
    holds: saleHolds(env, CHAIN, DIAMOND, () => at),
    quotes: quotes.map((q) => ({ ...q, notHeard: q.failed.filter((f) => !f.endsWith(':declined')) })),
  });
  const { verdict } = await judgeFailedSale({
    client: client(opensAt), diamond: DIAMOND, loanId, blockNumber: 1n, ending: 'deferred', triesSale: true,
    notHeard: venues.notHeard, silence: venues.silence, saleHold: async () => null,
  });
  await venues.saleFailed();
  if (verdict.act === 'send') return null;
  if (verdict.act !== 'wait') throw new Error(verdict.reason);
  return verdict.lacks === 'venues' ? { kind: 'unanswered' as const, held: venues.held()! } : { kind: 'waiting' as const };
};
/** Minutes in which the liquidator read the network. */
const readable = async (minutes: number, seen: Partial<Parameters<typeof observeSaleHolds>[4]> = {}) => {
  for (let i = 0; i < minutes; i += 1) {
    at += 60;
    // eslint-disable-next-line no-await-in-loop
    await observeSaleHolds(env, CHAIN, DIAMOND, at, { active: null, healthy: [], ...seen });
  }
};
const rows = () => h.db.prepare('SELECT loan_id, kind, held_sec FROM keeper_sale_hold ORDER BY loan_id, kind').all();
const heldOf = (r: Awaited<ReturnType<typeof ask>>) => (r?.kind === 'unanswered' ? r.held : null);

describe('the end of a hold', () => {
  it.each([
    ['default', SOME, 6],
    ['liquidation', SOME, 1],
    ['default', NONE, 24],
    ['liquidation', NONE, 6],
  ] as [SaleHoldKind, typeof SOME, number][])('%s sale, %j: held until %i h of readable time, then sent', async (kind, quotes, hours) => {
    expect((await ask(kind, quotes))?.kind).toBe('unanswered');
    await readable(hours * 60 - 1);
    expect((await ask(kind, quotes))?.kind).toBe('unanswered');
    await readable(1);
    expect(await ask(kind, quotes)).toBeNull();
  });

  it('a recorded failure still waits out its own time after the hold ended', async () => {
    await ask('liquidation', SOME);
    await readable(60);
    expect((await ask('liquidation', SOME, 7n, BigInt(at) + 60n))?.kind).toBe('waiting');
    expect(await ask('liquidation', SOME)).toBeNull();
  });

  it('time in which the network was not read does not count', async () => {
    await ask('liquidation', SOME);
    await readable(30);
    at += 5 * HOUR;
    await readable(30);
    // The first run after the gap counts nothing for it.
    expect((await ask('liquidation', SOME))?.kind).toBe('unanswered');
    await readable(1);
    expect(await ask('liquidation', SOME)).toBeNull();
    expect(READ_GAP_MAX_SEC).toBeLessThan(HOUR);
  });

  it('each leg of a sale must have been answered about for the shorter time', async () => {
    const legs = [{ failed: ['zeroex:declined'], ranked: [] as never[] }, { failed: ['zeroex:unanswered'], ranked: [] as never[] }];
    await ask('liquidation', legs);
    await readable(60);
    expect((await ask('liquidation', legs))?.kind).toBe('unanswered');
  });

  it('a venue list that was not read whole never ends', async () => {
    const quotes = [{ failed: ['roster-incomplete', 'univ3:declined'], ranked: [] as never[] }];
    await ask('default', SOME);
    await readable(25 * 60);
    expect(heldOf(await ask('default', quotes))?.endsInSec).toBeNull();
  });

  it('a hold that cannot be read does not end', async () => {
    env = {} as Env;
    expect(heldOf(await ask('default', SOME))?.endsInSec).toBeNull();
  });
});

describe('what drops a hold', () => {
  it('every venue answering, so a later silence counts from zero', async () => {
    await ask('liquidation', SOME);
    await readable(59);
    expect(await ask('liquidation', ALL)).toBeNull();
    expect(rows()).toEqual([]);
    await ask('liquidation', SOME);
    await readable(1);
    expect((await ask('liquidation', SOME))?.kind).toBe('unanswered');
  });

  it('a loan that is closed, healthy again or not overdue; nothing on a partial read', async () => {
    for (const id of [1n, 2n, 3n]) {
      // eslint-disable-next-line no-await-in-loop
      await ask('liquidation', SOME, id);
      // eslint-disable-next-line no-await-in-loop
      await ask('default', SOME, id);
    }
    await readable(1);
    expect(rows()).toHaveLength(6);
    await readable(1, { active: new Set([2n, 3n]), healthy: [2n] });
    expect(rows().map((r) => [Number((r as { loan_id: number }).loan_id), (r as { kind: string }).kind])).toEqual([
      [2, 'default'], [3, 'default'], [3, 'liquidation'],
    ]);
    await saleHolds(env, CHAIN, DIAMOND).notDue('default', [2n, 3n]);
    expect(rows()).toHaveLength(1);
  });

  it('another network or an earlier Diamond is left alone', async () => {
    await ask('default', SOME);
    await observeSaleHolds(env, 421614, DIAMOND, at + 60, { active: new Set(), healthy: [] });
    await observeSaleHolds(env, CHAIN, '0x00000000000000000000000000000000000000d2', at + 60, { active: new Set(), healthy: [] });
    expect(rows()).toMatchObject([{ loan_id: 7, held_sec: 0 }]);
  });
});

describe('the settings', () => {
  it.each([
    [undefined, 6 * HOUR],
    ['120', 2 * HOUR],
    ['10', 600],
    ['9', 6 * HOUR],
    ['0', 6 * HOUR],
    ['-5', 6 * HOUR],
    ['2h', 6 * HOUR],
    ['99999', 24 * HOUR],
  ])('SALE_HOLD_OVERDUE_MINUTES=%s', (raw, sec) => {
    const e = { SALE_HOLD_OVERDUE_MINUTES: raw } as Env;
    expect(saleHoldLimitSec(e, 'default', true)).toBe(sec);
    // It never shortens the time given when nobody answered.
    expect(saleHoldLimitSec(e, 'default', false)).toBe(24 * HOUR);
  });
  it('the other kind has its own', () => {
    expect(saleHoldLimitSec({ SALE_HOLD_LIQUIDATION_MINUTES: '30' } as Env, 'liquidation', true)).toBe(1_800);
    expect(saleHoldLimitSec({ SALE_HOLD_LIQUIDATION_MINUTES: '9999' } as Env, 'liquidation', true)).toBe(6 * HOUR);
  });
});

describe('what operators are told', () => {
  /** The entries one pass's flush would send. */
  const told = async (held: readonly [bigint, HeldSale | null][], pass = 'liquidator') => {
    const skips = new LoanSkips(pass, CHAIN);
    for (const [id, x] of held) skips.note(id, 'sale-held', x!);
    const out: { header: string; entries: readonly { key: string; id: string; detail: string }[] }[] = [];
    await skips.flush(env, Number.MAX_SAFE_INTEGER, (async (_e: unknown, header: (n: number) => string, entries: never) => {
      out.push({ header: header((entries as unknown[]).length), entries });
      return 'sent';
    }) as never);
    return out;
  };

  it('one entry per venue and network for many loans, the same key from either pass', async () => {
    const a = heldOf(await ask('liquidation', SOME, 1n));
    const b = heldOf(await ask('default', SOME, 2n));
    const [d] = await told([[1n, a], [2n, b]]);
    expect(d.header).toContain('URGENT');
    expect(d.entries).toHaveLength(1);
    expect(d.entries[0].id).toBe('venue=zeroex');
    expect(d.entries[0].detail).toContain('2 forced sales held');
    expect(d.entries[0].detail).toContain('in 1h 0m');
    expect((await told([[2n, b]], 'graceDefault'))[0].entries[0].key).toBe(d.entries[0].key);
  });

  it('says it again halfway and in the last hour, under keys of their own', async () => {
    const stages: string[] = [];
    await ask('default', SOME);
    for (const minutes of [0, 180, 120]) {
      // eslint-disable-next-line no-await-in-loop
      await readable(minutes);
      // eslint-disable-next-line no-await-in-loop
      stages.push(heldOf(await ask('default', SOME))!.stage);
    }
    expect(stages).toEqual(['started', 'halfway', 'last-hour']);
  });

  it('forgets the venue once nothing on the network is held, and not before', async () => {
    const put = h.db.prepare('INSERT INTO keeper_ops_alert (alert_key, first_seen_at, last_sent_at) VALUES (?, 1, ?)');
    for (const k of [`held-venue:${CHAIN}:zeroex:started`, 'held-venue:421614:zeroex:started', 'other']) put.run(k, 1);
    await ask('default', SOME, 1n);
    await ask('default', SOME, 2n);
    const keys = () => h.db.prepare('SELECT alert_key FROM keeper_ops_alert').all().length;
    await saleHolds(env, CHAIN, DIAMOND).clear(1n, 'default');
    expect(keys()).toBe(3);
    await saleHolds(env, CHAIN, DIAMOND).clear(2n, 'default');
    expect(keys()).toBe(2);
  });
});
