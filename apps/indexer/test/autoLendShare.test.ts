/**
 * #4145 part 2a — the share of Auto-lend money lent, per lending asset: the
 * shared rule and parser, the capture against a stub RPC, and the read
 * against the migrated schema.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { createSqliteD1 } from './helpers/sqliteD1';
import {
  assetsToRead,
  autoLendShareAnswerOf,
  captureAutoLendShare,
  handleAutoLendShare,
  refreshAutoLendShare,
  rotatedForHour,
} from '../src/autoLendShare';
import {
  AutoLendShareAnswerError,
  autoLendShareOf,
  parseAutoLendShareAnswer,
} from '@vaipakam/lib/autoLendShareAnswer';
import type { Env } from '../src/env';

const DAY = 86_400;
const BASE = 84532;
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const USDC = addr(0xc1);
const WETH = addr(0xe1);
const OPEN = { limit: async () => ({ success: true }) };

const row = (day: number, lent: string, available: string) => ({
  day,
  block_number: day,
  block_at: day * DAY,
  block_settled: 1,
  lent_from_slots: lent,
  available,
});

describe('auto-lend share: the rule', () => {
  it('averages the daily shares, leaving out days with no money', () => {
    expect(
      autoLendShareOf([
        { lentFromSlots: '1', available: '3' }, // 25%
        { lentFromSlots: '3', available: '1' }, // 75%
        { lentFromSlots: '0', available: '0' }, // no money
      ]),
    ).toEqual({ daysCounted: 2, daysWithoutMoney: 1, shareBps: 5000 });
    expect(autoLendShareOf([{ lentFromSlots: '1', available: '2' }]).shareBps).toBe(3333);
    expect(autoLendShareOf([]).shareBps).toBeNull();
  });
});

describe('auto-lend share: the order networks are tried in', () => {
  it('starts one further along each hour, so a failing network never holds the rest back', () => {
    const H = 3600 * 1000;
    expect(rotatedForHour([1, 2, 3], H * 3)).toEqual([1, 2, 3]);
    expect(rotatedForHour([1, 2, 3], H * 3 + 3600)).toEqual([2, 3, 1]);
    expect(rotatedForHour([1, 2, 3], H * 3 + 7200)).toEqual([3, 1, 2]);
    expect(rotatedForHour([], 0)).toEqual([]);
  });
});

describe('auto-lend share: the answer', () => {
  const NOW = 20_100 * DAY + 3600;
  const today = 20_100;
  const scope = { chainId: BASE, lendingAsset: USDC };

  it('shows the figure from 20 or more days with money', () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(today - i, i % 2 ? '1' : '3', i % 2 ? '3' : '1'));
    const a = parseAutoLendShareAnswer(JSON.parse(JSON.stringify(autoLendShareAnswerOf(scope, rows, NOW))), scope);
    expect(a).toMatchObject({ state: 'shown', daysCounted: 20, shareBps: 5000, windowDays: 30, minDays: 20 });
    expect(a.days[0]!.day).toBe(today - 19);
  });

  it('withholds below 20 days and does not fill missing days', () => {
    const rows = Array.from({ length: 19 }, (_, i) => row(today - 2 * i, '1', '1'));
    const a = parseAutoLendShareAnswer(autoLendShareAnswerOf(scope, rows, NOW));
    // Days older than the window are left out; the rest are not filled in.
    expect(a).toMatchObject({ state: 'withheld', reason: 'not-enough-activity', daysCounted: 15, shareBps: null });
  });

  it('is stale when the latest reading is older than yesterday, and not computed with none', () => {
    expect(autoLendShareAnswerOf(scope, [row(today - 2, '1', '1')], NOW).state).toBe('stale');
    expect(autoLendShareAnswerOf(scope, [row(today - 1, '1', '1')], NOW).state).toBe('withheld');
    expect(autoLendShareAnswerOf(scope, [], NOW).state).toBe('not-computed');
  });

  it('refuses a stated share the days do not give, and other malformed parts', () => {
    const good = () =>
      JSON.parse(
        JSON.stringify(
          autoLendShareAnswerOf(scope, Array.from({ length: 20 }, (_, i) => row(today - i, '1', '1')), NOW),
        ),
      );
    const refuses = (mutate: (b: any) => void, part: string) => {
      const b = good();
      mutate(b);
      expect(() => parseAutoLendShareAnswer(b)).toThrow(new AutoLendShareAnswerError(part));
    };
    refuses((b) => (b.shareBps = 9000), 'shareBps');
    refuses((b) => (b.daysCounted = 25), 'daysCounted');
    refuses((b) => (b.days[1].day = b.days[0].day), 'days[1].day');
    refuses((b) => (b.days[0].available = '-1'), 'days[0].available');
    refuses((b) => (b.state = 'withheld'), 'state');
    refuses((b) => (b.scope = 'pair'), 'scope');
    expect(() => parseAutoLendShareAnswer(good(), { chainId: BASE, lendingAsset: WETH })).toThrow(
      new AutoLendShareAnswerError('lendingAsset'),
    );
  });
});

// ─── Against the migrated schema ─────────────────────────────────────

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const migrations = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

/** A stub RPC: chain id, a settled block, and `getMarketLedger` answering per asset. */
function stubRpc(chainId: number, blockAt: number, ledger: Record<string, [bigint, bigint]>) {
  const calls: string[] = [];
  const word = (v: bigint) => v.toString(16).padStart(64, '0');
  const fetchFn = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const one = (req: { id: number; method: string; params: any[] }) => {
      calls.push(req.method);
      if (req.method === 'eth_chainId') return { jsonrpc: '2.0', id: req.id, result: `0x${chainId.toString(16)}` };
      if (req.method === 'eth_getBlockByNumber') {
        return {
          jsonrpc: '2.0',
          id: req.id,
          result: { number: '0x64', timestamp: `0x${blockAt.toString(16)}`, hash: `0x${'11'.repeat(32)}` },
        };
      }
      if (req.method === 'eth_call') {
        const data: string = req.params[0].data;
        const asset = `0x${data.slice(-40)}`;
        const [lent, available] = ledger[asset] ?? [0n, 0n];
        return { jsonrpc: '2.0', id: req.id, result: `0x${word(0n)}${word(available)}${word(lent)}${word(lent)}${word(0n)}` };
      }
      return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'no' } };
    };
    const out = Array.isArray(body) ? body.map(one) : one(body);
    return new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

describe('auto-lend share against the migrated schema', () => {
  function seeded() {
    const h = createSqliteD1(migrations());
    const ins = h.db.prepare(
      `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, actor, args_json, block_at)
       VALUES (?, ?, 0, ?, ?, NULL, NULL, ?, 1)`,
    );
    ins.run(BASE, 1, '0x1', 'LendingBalanceSet', JSON.stringify({ owner: addr(1), lendingAsset: USDC.toUpperCase().replace('0X', '0x'), balance: '5', openRoom: '5' }));
    ins.run(BASE, 2, '0x2', 'SlotLedgerSet', JSON.stringify({ owner: addr(1), lendingAsset: WETH, collateralAsset: USDC, slot: '1', loanId: '0', live: '0' }));
    ins.run(BASE, 3, '0x3', 'LendingBalanceSet', JSON.stringify({ owner: addr(2), lendingAsset: USDC, balance: '1', openRoom: '1' }));
    return h;
  }

  it('lists each reported lending asset once, and none already read today', async () => {
    const h = seeded();
    expect(await assetsToRead(h.d1 as D1Database, BASE, 20_000)).toEqual([USDC, WETH]);
    h.db
      .prepare(
        `INSERT INTO auto_lend_share_daily VALUES (?, ?, 20000, 1, 1, 1, '0', '0', 1)`,
      )
      .run(BASE, USDC);
    expect(await assetsToRead(h.d1 as D1Database, BASE, 20_000)).toEqual([WETH]);
  });

  it('captures one reading per asset at the settled block, then serves it through the parser', async () => {
    const h = seeded();
    const now = Math.floor(Date.now() / 1000);
    const rpc = stubRpc(BASE, now - 60, { [USDC]: [300n, 100n], [WETH]: [0n, 0n] });
    const env = {
      DB: h.d1,
      fetchFn: rpc.fetchFn,
      RPC_BASE_SEPOLIA: 'http://rpc.test',
      LENDER_WAIT_RATELIMIT: OPEN,
    } as unknown as Env;
    let asked = 0;
    await refreshAutoLendShare(env, [BASE], now, (c) => {
      asked = c.external;
      return true;
    });
    expect(asked).toBe(6);
    const stored = h.db.prepare('SELECT lending_asset, lent_from_slots, available, block_number, block_settled FROM auto_lend_share_daily ORDER BY lending_asset').all();
    expect(stored).toEqual([
      { lending_asset: USDC, lent_from_slots: '300', available: '100', block_number: 100, block_settled: 1 },
      { lending_asset: WETH, lent_from_slots: '0', available: '0', block_number: 100, block_settled: 1 },
    ]);
    // A second run the same day reads nothing.
    rpc.calls.length = 0;
    await refreshAutoLendShare(env, [BASE], now, () => true);
    expect(rpc.calls).toEqual([]);

    const res = await handleAutoLendShare(
      new Request(`https://x/lenders/auto-lend-share?chainId=${BASE}&lendingAsset=${USDC}`),
      env,
    );
    expect(res.status).toBe(200);
    const a = parseAutoLendShareAnswer(await res.json(), { chainId: BASE, lendingAsset: USDC });
    expect(a).toMatchObject({ state: 'withheld', daysCounted: 1, shareBps: null });
    expect(a.days[0]).toMatchObject({ lentFromSlots: '300', available: '100', blockSettled: true });
  });

  it('stores nothing when the RPC answers for another network', async () => {
    const h = seeded();
    const now = Math.floor(Date.now() / 1000);
    const rpc = stubRpc(1, now, { [USDC]: [1n, 1n] });
    const env = { DB: h.d1, fetchFn: rpc.fetchFn, RPC_BASE_SEPOLIA: 'http://rpc.test' } as unknown as Env;
    expect(await captureAutoLendShare(env, BASE, [USDC], now)).toBe(0);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM auto_lend_share_daily').get()).toEqual({ n: 0 });
  });

  it('waits for the next hour when the allowance cannot pay for the reads', async () => {
    const h = seeded();
    const now = Math.floor(Date.now() / 1000);
    const rpc = stubRpc(BASE, now, {});
    const env = { DB: h.d1, fetchFn: rpc.fetchFn, RPC_BASE_SEPOLIA: 'http://rpc.test' } as unknown as Env;
    await refreshAutoLendShare(env, [BASE], now, () => false);
    expect(rpc.calls).toEqual([]);
  });

  it('refuses a bad asset', async () => {
    const h = seeded();
    const env = { DB: h.d1, LENDER_WAIT_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    const res = await handleAutoLendShare(new Request(`https://x/lenders/auto-lend-share?chainId=${BASE}&lendingAsset=x`), env);
    expect(res.status).toBe(400);
  });
});
