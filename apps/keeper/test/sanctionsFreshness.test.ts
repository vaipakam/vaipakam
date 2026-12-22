/**
 * #4319 — the sanctions freshness alert: a stale publication or one left part
 * applied is told to the ops chat, once per interval while it holds, and one
 * recovery message closes it.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Address, Hex } from 'viem';
import {
  ALERT_INTERVAL_SEC,
  assess,
  checkChain,
  d1PartialRecord,
  describeOutcome,
  LOOK_INTERVAL_MS,
  nextLookMs,
  RETRY_AFTER_MS,
  partialKey,
  PARTIAL_AFTER_MS,
  partialText,
  publicationDayMs,
  readList,
  recoveredKey,
  staleKey,
  staleText,
  STALE_AFTER_DAYS,
  type FreshnessDeps,
  type ListReading,
} from '../src/sanctionsFreshness';
import type { Env } from '../src/env';
import type { OpsAlertOutcome } from '../src/opsAlert';
import { createSqliteD1 } from './helpers/sqliteD1';
import { parseProviderList } from '../src/providers';

const DDL = readFileSync(new URL('../migrations/0019_keeper_sanctions_freshness.sql', import.meta.url), 'utf8');
const CHAIN = { id: 1, name: 'Ethereum', providers: parseProviderList(1, 'https://rpc.invalid')!, diamond: '0x00000000000000000000000000000000000000d1' };
const LIST = '0x00000000000000000000000000000000000000a1' as Address;
const DAY = 24 * 3600 * 1000;
// 2026-12-07 00:00 UTC.
const NOW = Date.UTC(2026, 11, 7);

function reading(over: Partial<ListReading> = {}): ListReading {
  return {
    listVersion: 4n,
    publicationDate: 20261201,
    sourceHash: `0x${'ab'.repeat(32)}` as Hex,
    lastUpdatedAt: 1n,
    pendingAdditions: 0,
    pendingDelistings: 0,
    screened: true,
    ...over,
  };
}

/** Deps with an in-memory alert log and the real D1 record. */
function harness(r: () => ListReading) {
  const { d1 } = createSqliteD1([DDL]);
  const open = new Map<string, string>();
  const sent: { key: string; text: string; interval: number }[] = [];
  let now = NOW;
  const deps: FreshnessDeps = {
    read: async () => r(),
    record: d1PartialRecord(d1 as never),
    send: async (_e, key, text, interval): Promise<OpsAlertOutcome> => {
      sent.push({ key, text, interval });
      open.set(key, text);
      return 'sent';
    },
    prior: async (_e, key) => (open.has(key) ? open.get(key) : null),
    clear: async (_e, key) => {
      open.delete(key);
    },
    nowMs: () => now,
  };
  return { deps, sent, open, advance: (ms: number) => (now += ms) };
}

const env = {} as Env;

describe('publicationDayMs', () => {
  it('reads a real YYYYMMDD date and refuses anything else', () => {
    expect(publicationDayMs(20261201)).toBe(Date.UTC(2026, 11, 1));
    expect(publicationDayMs(20260231)).toBeNull();
    expect(publicationDayMs(0)).toBeNull();
    expect(publicationDayMs(2026120)).toBeNull();
  });
});

describe('assess', () => {
  it(`is stale only above ${STALE_AFTER_DAYS} whole days`, () => {
    expect(assess(reading({ publicationDate: 20261128 }), NOW)).toMatchObject({ ageDays: 9, stale: false });
    expect(assess(reading({ publicationDate: 20261127 }), NOW)).toMatchObject({ ageDays: 10, stale: true });
  });

  it('counts a never-updated list, or an unreadable date, as stale with an unknown age', () => {
    expect(assess(reading({ listVersion: 0n, publicationDate: 0 }), NOW)).toMatchObject({ ageDays: null, stale: true, partial: false });
    expect(assess(reading({ publicationDate: 20261340 }), NOW)).toMatchObject({ ageDays: null, stale: true });
  });

  it('is part applied while additions or delistings are outstanding', () => {
    expect(assess(reading({ pendingAdditions: 3 }), NOW).partial).toBe(true);
    expect(assess(reading({ pendingDelistings: 1 }), NOW).partial).toBe(true);
    expect(assess(reading(), NOW).partial).toBe(false);
  });
});

describe('the alert text', () => {
  it('states the age and asks the operator to check, without claiming a newer publication exists', () => {
    const r = reading({ publicationDate: 20261120 });
    const t = staleText(CHAIN, LIST, r, assess(r, NOW));
    expect(t).toContain('2026-11-20, 17 days ago');
    expect(t).toContain('check whether a newer publication exists');
    expect(t).toContain('The Diamond screens against this list.');
  });

  it('names what is outstanding and says the time is a lower bound', () => {
    const t = partialText(CHAIN, LIST, reading({ pendingAdditions: 2, pendingDelistings: 1 }), NOW - 30 * 3600_000, NOW);
    expect(t).toContain('for at least 30 hours');
    expect(t).toContain('2 addition(s) for the adder and 1 delisting(s) for the remover');
  });

  it('says when the Diamond does not screen against the list', () => {
    const r = reading({ publicationDate: 20261120, screened: false });
    expect(staleText(CHAIN, LIST, r, assess(r, NOW))).toContain('does not screen against this list');
  });
});

describe('checkChain', () => {
  it('alerts a stale list on its own key and interval, and recovers once', async () => {
    let r = reading({ publicationDate: 20261120 });
    const h = harness(() => r);
    const first = await checkChain(env, CHAIN, LIST, h.deps);
    expect(first).toMatchObject({ kind: 'read', stale: 'alert:sent', partial: 'ok' });
    expect(h.sent.map((s) => [s.key, s.interval])).toEqual([[staleKey(1), ALERT_INTERVAL_SEC]]);

    r = reading({ publicationDate: 20261206 });
    expect(await checkChain(env, CHAIN, LIST, h.deps)).toMatchObject({ stale: 'recovered:sent' });
    expect(h.sent.at(-1)?.key).toBe(recoveredKey(1, 'stale'));
    expect(h.open.size).toBe(0);
    // Nothing more once recovered.
    expect(await checkChain(env, CHAIN, LIST, h.deps)).toMatchObject({ stale: 'ok' });
    expect(h.sent).toHaveLength(2);
  });

  it('waits a day from the first run that saw a publication part applied, then alerts', async () => {
    const h = harness(() => reading({ publicationDate: 20261206, pendingAdditions: 5 }));
    expect(await checkChain(env, CHAIN, LIST, h.deps)).toMatchObject({ partial: 'pending' });
    h.advance(PARTIAL_AFTER_MS);
    expect(await checkChain(env, CHAIN, LIST, h.deps)).toMatchObject({ partial: 'pending' });
    h.advance(1);
    expect(await checkChain(env, CHAIN, LIST, h.deps)).toMatchObject({ partial: 'alert:sent' });
    expect(h.sent.map((s) => s.key)).toEqual([partialKey(1)]);
  });

  it('restarts the wait when a newer publication starts landing', async () => {
    let r = reading({ publicationDate: 20261205, pendingAdditions: 5 });
    const h = harness(() => r);
    await checkChain(env, CHAIN, LIST, h.deps);
    h.advance(PARTIAL_AFTER_MS + 1);
    r = reading({ publicationDate: 20261206, sourceHash: `0x${'cd'.repeat(32)}` as Hex, pendingAdditions: 2 });
    expect(await checkChain(env, CHAIN, LIST, h.deps)).toMatchObject({ partial: 'pending' });
  });

  it('clears its record and closes the alert once the publication is fully applied', async () => {
    let r = reading({ publicationDate: 20261206, pendingDelistings: 1 });
    const h = harness(() => r);
    await checkChain(env, CHAIN, LIST, h.deps);
    h.advance(PARTIAL_AFTER_MS + 1);
    await checkChain(env, CHAIN, LIST, h.deps);
    r = reading({ publicationDate: 20261206 });
    expect(await checkChain(env, CHAIN, LIST, h.deps)).toMatchObject({ partial: 'recovered:sent' });
    expect(await h.deps.record.get(1, LIST)).toBeNull();
    expect(h.open.size).toBe(0);
  });

  it('keeps an alert open when the recovery message is not delivered', async () => {
    let r = reading({ publicationDate: 20261120 });
    const h = harness(() => r);
    await checkChain(env, CHAIN, LIST, h.deps);
    r = reading({ publicationDate: 20261206 });
    const failing = { ...h.deps, send: async (): Promise<OpsAlertOutcome> => 'failed' };
    expect(await checkChain(env, CHAIN, LIST, failing)).toMatchObject({ stale: 'recovered:failed' });
    expect(h.open.has(staleKey(1))).toBe(true);
  });

  it('changes no alert state when the list cannot be read', async () => {
    const h = harness(() => {
      throw new Error('rpc down');
    });
    const out = await checkChain(env, CHAIN, LIST, h.deps);
    expect(out.kind).toBe('unread');
    expect(h.sent).toEqual([]);
    expect(describeOutcome(CHAIN, out)).toContain('alert state unchanged');
  });
});

describe('the run line', () => {
  it('states an unknown age as unknown', async () => {
    const h = harness(() => reading({ listVersion: 0n, publicationDate: 0, screened: null }));
    const line = describeOutcome(CHAIN, await checkChain(env, CHAIN, LIST, h.deps));
    expect(line).toContain('age=unknown ');
    expect(line).toContain('screened=unknown');
  });
});

it('alerts every 12 hours while a condition holds', () => {
  expect(ALERT_INTERVAL_SEC).toBe(12 * 3600);
  expect(DAY).toBe(PARTIAL_AFTER_MS);
});

describe('pacing', () => {
  it('looks again an hour after a read, five minutes after an unread look', () => {
    expect(nextLookMs({ kind: 'read' }, NOW)).toBe(NOW + LOOK_INTERVAL_MS);
    expect(nextLookMs({ kind: 'unread' }, NOW)).toBe(NOW + RETRY_AFTER_MS);
    expect(LOOK_INTERVAL_MS).toBe(3600 * 1000);
    expect(RETRY_AFTER_MS).toBeLessThan(LOOK_INTERVAL_MS);
  });
});

describe('readList', () => {
  it('takes the publication and its outstanding counts from one freshness() call', async () => {
    const calls: string[] = [];
    const client = {
      readContract: async ({ functionName }: { functionName: string }) => {
        calls.push(functionName);
        if (functionName === 'freshness') return [3n, 1_765_000_000n, `0x${'ab'.repeat(32)}`, 20261201, 4, 1, false, false, 0n];
        if (functionName === 'getSanctionsOracle') return LIST;
        throw new Error(`unexpected ${functionName}`);
      },
    };
    const r = await readList(client as never, CHAIN.diamond as Address, LIST);
    expect(calls.filter((c) => c !== 'getSanctionsOracle')).toEqual(['freshness']);
    expect(r).toEqual({
      listVersion: 3n,
      lastUpdatedAt: 1_765_000_000n,
      sourceHash: `0x${'ab'.repeat(32)}`,
      publicationDate: 20261201,
      pendingAdditions: 4,
      pendingDelistings: 1,
      screened: true,
    });
  });
});
