/**
 * #3734 — the Terms announcement alert: which wallets are told, once, and
 * what the run says about the rest.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Alert, DeliveryOutcome } from '../src/alertDelivery';
import { renderPushAlert } from '@vaipakam/lib/telegramAlerts/message';
import type { ChainConfig } from '../src/env';
import type { UserThresholds } from '../src/db';
import {
  UNREACHABLE_RETRY_SEC,
  WALLETS_PER_RUN,
  alertChain,
  d1TermsAlertStore,
  dailyBudget,
  describeReport,
  nextLook,
  QUIET_SEC,
  pendingAnnouncement,
  versionsToConfirm,
  type ChainDeps,
  type TermsAlertStore,
  lookChainsFairly,
  type ChainReport,
} from '../src/termsAnnouncementAlert';
import type { KeeperD1 } from '../src/env';
import { createSqliteD1 } from './helpers/sqliteD1';
import { addr, borrowing, fakeClient, NOW, type WalletState } from './helpers/fakeCommitmentChain';
import { parseProviderList } from '../src/providers';

const CHAIN = { id: 84532, name: 'Base Sepolia', providers: parseProviderList(84532, 'http://x')!, diamond: '0x00000000000000000000000000000000000000d1' } as unknown as ChainConfig;

describe('pendingAnnouncement', () => {
  it('is null when nothing is announced or its date has come', () => {
    expect(pendingAnnouncement([0, '0x', 0n, 0, false], NOW)).toBeNull();
    expect(pendingAnnouncement([5, '0x', BigInt(NOW), 4, false], NOW)).toBeNull();
  });
  it('reads the version, the date and the new minimum', () => {
    expect(pendingAnnouncement([5, '0x', BigInt(NOW + 10), 4, false], NOW)).toEqual({ version: 5, effectiveAt: NOW + 10, minVersion: 4 });
  });
});

describe('versionsToConfirm', () => {
  const a = { version: 5, effectiveAt: NOW + 10, minVersion: 4 };
  it('counts the announced version outright', () => {
    expect(versionsToConfirm([3, 5], a)).toEqual({ counts: true, confirm: [] });
  });
  it('asks about accepted versions from the minimum up, and ignores older ones', () => {
    expect(versionsToConfirm([2, 3, 4], a)).toEqual({ counts: false, confirm: [4] });
    expect(versionsToConfirm([3], a)).toEqual({ counts: false, confirm: [] });
  });
});

describe('dailyBudget', () => {
  it('reads a positive whole number and says when it falls back', () => {
    expect(dailyBudget(undefined)).toEqual({ value: 500 });
    expect(dailyBudget('40')).toEqual({ value: 40 });
    expect(dailyBudget('-1').malformed).toContain('TERMS_ALERT_DAILY_BUDGET');
  });
});

/** An in-memory store keyed like the D1 one: per announcement (version and
 *  date). `seed.settled` are wallets seen for the default announcement. */
function memStore(seed: { settled?: string[]; deliveredToday?: number } = {}) {
  const records: { wallet: string; delivered: boolean }[] = [];
  const seen = new Map<string, Set<string>>([[`5:${NOW + 86_400}`, new Set(seed.settled ?? [])]]);
  const key = (a: { version: number; effectiveAt: number }) => `${a.version}:${a.effectiveAt}`;
  const store: TermsAlertStore = {
    settled: async (_c, _d, a) => new Set(seen.get(key(a)) ?? []),
    deliveredSince: async () => seed.deliveredToday ?? 0,
    record: async (_c, _d, a, wallet, _at, wasDelivered) => {
      records.push({ wallet, delivered: wasDelivered });
      seen.set(key(a), (seen.get(key(a)) ?? new Set()).add(wallet));
    },
  };
  return { store, records };
}

const sub = (wallet: string, push = false): UserThresholds =>
  ({ wallet, chain_id: CHAIN.id, warn_hf: 0, alert_hf: 0, critical_hf: 0, push_channel: push ? 'x' : null, locale: 'en', notify_maturity_approaching: 1 });

function deps(over: Partial<ChainDeps> & { client: ChainDeps['client'] }, sent: Alert[] = [], outcome: DeliveryOutcome = { telegram: 'sent', push: 'off' }): ChainDeps {
  return {
    signedOffers: async () => new Set(),
    store: memStore().store,
    subscribers: async () => [],
    deliver: async (a) => {
      sent.push(a);
      return outcome;
    },
    nowSec: NOW,
    run: 0,
    budget: 500,
    ...over,
  };
}

describe('alertChain', () => {
  const A = addr(0xa), B = addr(0xb), C = addr(0xc), D = addr(0xd);

  it('does nothing without an announcement in its notice period, or when it cannot read one', async () => {
    const r = await alertChain(CHAIN, deps({ client: fakeClient({ announcement: [0, '0x', 0n, 0, false], wallets: {} }) as never }));
    expect(r.idle).toBe('no announcement in its notice period');
    const r2 = await alertChain(CHAIN, deps({ client: fakeClient({ announcement: 'throw', wallets: {} }) as never }));
    expect(r2.idle).toContain('could not be read');
  });

  it('tells a wallet with commitments once, skips the current and the uncommitted, and records each told', async () => {
    const sent: Alert[] = [];
    const { store, records } = memStore();
    const client = fakeClient({
      wallets: {
        [A]: { accepted: [3], offers: 2 },
        [B]: { accepted: [5], offers: 1 },
        [C]: { accepted: [], offers: 0 },
        [D]: { accepted: [4], slots: [false, true] },
      },
      inForce: { 4: 0n },
    });
    const r = await alertChain(CHAIN, deps({ client: client as never, store, subscribers: async () => [sub(A, true), sub(B), sub(C), sub(D)] }, sent));
    expect(r).toMatchObject({ version: 5, looked: 4, sent: 2, current: 1, noCommitments: 1 });
    expect(records).toEqual([{ wallet: A, delivered: true }, { wallet: D, delivered: true }]);
    const toA = sent[0];
    expect((toA.push?.subscriber ?? null)).toBe(A);
    expect(toA.message.alert).toEqual({ kind: 'termsAnnounced', version: 5, effectiveAt: NOW + 86_400, offers: true, autoLend: false, instructions: false, plans: false });
    expect((sent[1].push?.subscriber ?? null)).toBeNull();
    expect(describeReport(r)).toContain('sent=2');
  });

  it('counts an accepted version from the minimum up only if it came into force', async () => {
    const sent: Alert[] = [];
    const client = fakeClient({ wallets: { [A]: { accepted: [4], offers: 1 } }, inForce: { 4: 123n } });
    const r = await alertChain(CHAIN, deps({ client: client as never, subscribers: async () => [sub(A)] }, sent));
    expect(r.current).toBe(1);
    expect(sent).toHaveLength(0);
  });

  it('passes over wallets already alerted for this version', async () => {
    const { store } = memStore({ settled: [A] });
    const client = fakeClient({ wallets: { [A]: { accepted: [], offers: 1 } } });
    const r = await alertChain(CHAIN, deps({ client: client as never, store, subscribers: async () => [sub(A)] }));
    expect(r.idle).toContain('every subscribed wallet has been seen');
  });

  it('tells a wallet again when the version is withdrawn and announced again with a new date', async () => {
    const { store, records } = memStore();
    const first = fakeClient({ wallets: { [A]: { accepted: [], offers: 1 } } });
    const r1 = await alertChain(CHAIN, deps({ client: first as never, store, subscribers: async () => [sub(A)] }));
    expect(r1.sent).toBe(1);
    // Same announcement again: already told.
    const again = await alertChain(CHAIN, deps({ client: first as never, store, subscribers: async () => [sub(A)] }));
    expect(again.idle).toContain('every subscribed wallet has been seen');
    // Same version, a new date: a new notice.
    const later = fakeClient({ announcement: [5, '0x', BigInt(NOW + 10 * 86_400), 4, false], wallets: { [A]: { accepted: [], offers: 1 } } });
    const sent: Alert[] = [];
    const r2 = await alertChain(CHAIN, deps({ client: later as never, store, subscribers: async () => [sub(A)] }, sent));
    expect(r2.sent).toBe(1);
    expect((sent[0].message.alert as { effectiveAt: number }).effectiveAt).toBe(NOW + 10 * 86_400);
    expect(records).toHaveLength(2);
  });

  it('stops at the day budget and says how many wait', async () => {
    const { store } = memStore({ deliveredToday: 499 });
    const sent: Alert[] = [];
    const client = fakeClient({ wallets: { [A]: { accepted: [], offers: 1 }, [B]: { accepted: [], offers: 1 } } });
    const r = await alertChain(CHAIN, deps({ client: client as never, store, subscribers: async () => [sub(A), sub(B)] }, sent));
    expect(r.sent).toBe(1);
    expect(r.waiting).toBe(1);
    const spent = await alertChain(CHAIN, deps({ client: client as never, store: memStore({ deliveredToday: 500 }).store, subscribers: async () => [sub(A)] }));
    expect(spent.idle).toContain("the day's budget of 500 alerts is spent");
  });

  it('looks at no more than the per-run cap', async () => {
    const wallets: Record<string, WalletState> = {};
    const subs: UserThresholds[] = [];
    for (let i = 1; i <= WALLETS_PER_RUN + 5; i++) {
      wallets[addr(i)] = { accepted: [5] };
      subs.push(sub(addr(i)));
    }
    const r = await alertChain(CHAIN, deps({ client: fakeClient({ wallets }) as never, subscribers: async () => subs }));
    expect(r.looked).toBe(WALLETS_PER_RUN);
    expect(r.waiting).toBe(5);
  });

  it('leaves a delivery worth retrying unrecorded, and records an unreachable wallet as not delivered', async () => {
    const client = fakeClient({ wallets: { [A]: { accepted: [], offers: 1 } } });
    const retry = memStore();
    const r = await alertChain(CHAIN, deps({ client: client as never, store: retry.store, subscribers: async () => [sub(A)] }, [], { telegram: 'retry', push: 'off' }));
    expect(r.retry).toBe(1);
    expect(retry.records).toEqual([]);
    const off = memStore();
    const r2 = await alertChain(CHAIN, deps({ client: client as never, store: off.store, subscribers: async () => [sub(A)] }, [], { telegram: 'refused', push: 'off' }));
    expect(r2.unreachable).toBe(1);
    expect(off.records).toEqual([{ wallet: A, delivered: false }]);
  });

  it.each([
    ['a borrower instruction', { payInterest: true }],
    ['an exit instruction', { exit: 1 }],
  ] as const)('tells a wallet whose only commitment is %s on a borrowing it owns', async (_label, set) => {
    const sent: Alert[] = [];
    // A holds loan 7's borrower position; the loan counts in borrowing 3.
    const client = fakeClient({
      wallets: { [A]: { accepted: [], positions: [[7, 70]] } },
      loans: { '7': { status: 0, lenderTokenId: 71, borrowerTokenId: 70, borrowing: 3 } },
      borrowings: { '3': borrowing(A, [7], set) },
    });
    const r = await alertChain(CHAIN, deps({ client: client as never, subscribers: async () => [sub(A)] }, sent));
    expect(r.sent).toBe(1);
    expect((sent[0].message.alert as { instructions: boolean }).instructions).toBe(true);
  });

  it('tells a wallet whose only commitment is a signed offer off the book, asking the book once for the batch', async () => {
    const sent: Alert[] = [];
    const asked: string[][] = [];
    const client = fakeClient({ wallets: { [A]: { accepted: [] }, [B]: { accepted: [] } } });
    const r = await alertChain(
      CHAIN,
      deps({ client: client as never, subscribers: async () => [sub(A), sub(B)], signedOffers: async (w) => (asked.push([...w]), new Set([B])) }, sent),
    );
    expect(asked).toHaveLength(1);
    expect(r).toMatchObject({ sent: 1, noCommitments: 1 });
    expect((sent[0].message.alert as { offers: boolean }).offers).toBe(true);
  });

  it('tells a wallet whose only commitment is a due-date plan on its own side of a loan', async () => {
    const sent: Alert[] = [];
    const client = fakeClient({
      wallets: {
        [A]: { accepted: [], positions: [[7, 70]] }, // borrower of loan 7, auto-refinance on
        [B]: { accepted: [], positions: [[8, 81]] }, // lender of loan 8, extend on
        [C]: { accepted: [], positions: [[9, 91], [10, 100]] }, // lender of 9 with only the borrower's caps on; 10 repaid
      },
      loans: {
        '7': { status: 0, lenderTokenId: 71, borrowerTokenId: 70, refinance: true },
        '8': { status: 0, lenderTokenId: 81, borrowerTokenId: 80, extendL: true },
        '9': { status: 0, lenderTokenId: 91, borrowerTokenId: 90, extendB: true, refinance: true },
        '10': { status: 1, lenderTokenId: 100, borrowerTokenId: 101, extendL: true },
      },
    });
    const r = await alertChain(CHAIN, deps({ client: client as never, subscribers: async () => [sub(A), sub(B), sub(C)] }, sent));
    expect(r.sent).toBe(2);
    expect(r.noCommitments).toBe(1);
    expect(sent.map((s) => (s.message.alert as { plans: boolean }).plans)).toEqual([true, true]);
    expect(renderPushAlert(sent[0].message, { locale: 'en', chainName: 'Base Sepolia', appOrigin: 'https://app.example' }).body).toContain('runs to its agreed end');
  });

  it('alerts nothing on a wallet read in part, names what it could not read, and tells the rest', async () => {
    const sent: Alert[] = [];
    const client = fakeClient({
      wallets: { [A]: { accepted: [], offers: 1, positions: [[7, 70]] }, [B]: { accepted: [], offers: 1 }, [C]: { accepted: [], fail: true } },
      loans: { '7': { status: 0, lenderTokenId: 71, borrowerTokenId: 70, failCaps: true } },
    });
    const { store, records } = memStore();
    const r = await alertChain(CHAIN, deps({ client: client as never, store, subscribers: async () => [sub(A), sub(B), sub(C)] }, sent));
    expect(r.sent).toBe(1);
    expect(r.noCommitments).toBe(0);
    expect(r.unread.join(' ')).toContain(`${A} (its loans' due-date plans and borrowings`);
    expect(r.unread.join(' ')).toContain(`${C} (its acceptances`);
    // Neither is recorded, so both are read again next run.
    expect(records).toEqual([{ wallet: B, delivered: true }]);
  });

  it('reads no wallet as uncommitted when the signed-offer book cannot be read', async () => {
    const client = fakeClient({ wallets: { [A]: { accepted: [] } } });
    const r = await alertChain(CHAIN, deps({ client: client as never, subscribers: async () => [sub(A)], signedOffers: async () => null }));
    expect(r.noCommitments).toBe(0);
    expect(r.unread.join(' ')).toContain('the signed offers off the book');
  });
});

describe('nextLook', () => {
  const base = { chain: { id: 1 } as never, looked: 0, current: 0, noCommitments: 0, sent: 0, retry: 0, unreachable: 0, waiting: 0, unread: [] };
  it('looks again the next minute only while wallets wait for the per-run cap', () => {
    expect(nextLook({ ...base, sent: 60, waiting: 12 }, 1000)).toBe(1000);
  });
  it('waits an hour after a look with nothing more to do now', () => {
    expect(nextLook({ ...base, idle: 'no announcement in its notice period' }, 1000)).toBe(1000 + QUIET_SEC);
    expect(nextLook({ ...base, sent: 3 }, 1000)).toBe(1000 + QUIET_SEC);
    // Nothing went out (every delivery left to retry): no tight loop.
    expect(nextLook({ ...base, retry: 60, waiting: 12 }, 1000)).toBe(1000 + QUIET_SEC);
  });
});

describe('the alert record on its migration DDL', () => {
  const DDL = readFileSync(new URL('../migrations/0011_terms_alert_sent.sql', import.meta.url), 'utf8');
  const a = { version: 5, effectiveAt: NOW + 86_400, minVersion: 4 };

  it('keys a wallet by the announcement, version and date, and counts the delivered ones', async () => {
    const { d1 } = createSqliteD1([DDL]);
    const store = d1TermsAlertStore(d1 as unknown as KeeperD1);
    const D = CHAIN.diamond as string;
    await store.record(CHAIN.id, D.toUpperCase(), a, addr(1).toUpperCase(), NOW, true);
    await store.record(CHAIN.id, D, a, addr(1), NOW + 1, false); // the same notice: kept as first written
    await store.record(CHAIN.id, D, a, addr(2), NOW, false);
    expect([...(await store.settled(CHAIN.id, D, a, NOW))].sort()).toEqual([addr(1), addr(2)]);
    // The same version announced again with a new date: nobody has heard it.
    expect([...(await store.settled(CHAIN.id, D, { ...a, effectiveAt: a.effectiveAt + 86_400 }, NOW))]).toEqual([]);
    expect(await store.deliveredSince(CHAIN.id, D, NOW)).toBe(1);
    await store.record(CHAIN.id, D, { ...a, effectiveAt: a.effectiveAt + 86_400 }, addr(1), NOW + 2, true);
    expect(await store.deliveredSince(CHAIN.id, D, NOW)).toBe(2);
  });

  it('tries a wallet no channel reached again later, and one delivered to never', async () => {
    const { d1 } = createSqliteD1([DDL]);
    const store = d1TermsAlertStore(d1 as unknown as KeeperD1);
    const D = CHAIN.diamond as string;
    await store.record(CHAIN.id, D, a, addr(1), NOW, true);
    await store.record(CHAIN.id, D, a, addr(2), NOW, false);
    const later = NOW + UNREACHABLE_RETRY_SEC;
    expect([...(await store.settled(CHAIN.id, D, a, later))]).toEqual([addr(1)]);
    // Still unreachable: passed over again from this try. Then reached: for good.
    await store.record(CHAIN.id, D, a, addr(2), later, false);
    expect((await store.settled(CHAIN.id, D, a, later + 1)).has(addr(2))).toBe(true);
    await store.record(CHAIN.id, D, a, addr(2), later + 10, true);
    expect([...(await store.settled(CHAIN.id, D, a, later + 10 * UNREACHABLE_RETRY_SEC))].sort()).toEqual([addr(1), addr(2)]);
    expect(await store.deliveredSince(CHAIN.id, D, later)).toBe(1);
  });
});

describe('lookChainsFairly — the chains share the tick', () => {
  const A = { id: 1, diamond: '0xa' };
  const B = { id: 2, diamond: '0xb' };
  const report = (chain: { id: number }, over: Partial<ChainReport> = {}): ChainReport =>
    ({ chain, looked: 0, current: 0, noCommitments: 0, sent: 0, retry: 0, unreachable: 0, waiting: 0, unread: [], ...over }) as ChainReport;

  /** A tick over A then B on a fake clock: `slow` chains run to the deadline. */
  async function tick(looks: Map<string, number>, run: number, nowSec: number, slow: Set<number>) {
    let clock = nowSec * 1000;
    const deadlineMs = clock + 40_000;
    const served: { id: number; share: number }[] = [];
    await lookChainsFairly([A, B], {
      run,
      nowSec,
      deadlineMs,
      now: () => clock,
      look: async (chain, sliceEndMs) => {
        served.push({ id: chain.id, share: sliceEndMs - clock });
        clock = slow.has(chain.id) ? deadlineMs : clock + 1_000;
        return report(chain, { idle: slow.has(chain.id) ? 'a read failed' : 'no announcement' });
      },
    }, looks);
    return served;
  }

  it('gives each chain an equal share and the leftover to the next', async () => {
    const served = await tick(new Map(), 0, 1_000, new Set());
    expect(served).toEqual([{ id: 1, share: 20_000 }, { id: 2, share: 39_000 }]);
  });

  it('serves a chain an early chain starved, on the next tick, without an hour\'s wait', async () => {
    const looks = new Map<string, number>();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const first = await tick(looks, 0, 1_000, new Set([1]));
      expect(first.map((x) => x.id)).toEqual([1]);
      // A ran out of its share: due again next tick. B never had a turn: still due.
      expect(looks.get('1:0xa')).toBe(1_000);
      expect(looks.get('2:0xb')).toBeUndefined();

      const second = await tick(looks, 1, 1_060, new Set([1]));
      expect(second[0].id).toBe(2);
      expect(looks.get('2:0xb')).toBe(1_060 + QUIET_SEC);
    } finally {
      log.mockRestore();
    }
  });

  it('sets the hour\'s wait only from a look that finished in its share', async () => {
    const looks = new Map<string, number>();
    await tick(looks, 0, 1_000, new Set());
    expect(looks.get('1:0xa')).toBe(1_000 + QUIET_SEC);
    expect(looks.get('2:0xb')).toBe(1_000 + QUIET_SEC);
  });
});
