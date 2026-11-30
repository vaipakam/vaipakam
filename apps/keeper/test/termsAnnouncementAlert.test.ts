/**
 * #3734 — the Terms announcement alert: which wallets are told, once, and
 * what the run says about the rest.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Alert, DeliveryOutcome } from '../src/alertDelivery';
import type { ChainConfig } from '../src/env';
import type { UserThresholds } from '../src/db';
import type { EventLedger } from '../src/eventLedger';
import {
  WALLETS_PER_RUN,
  alertChain,
  d1TermsAlertStore,
  dailyBudget,
  describeReport,
  INSTRUCTION_EVENTS,
  carriesInstruction,
  instructionHolders,
  type BorrowingRead,
  nextLook,
  QUIET_SEC,
  pendingAnnouncement,
  versionsToConfirm,
  type ChainDeps,
  type TermsAlertStore,
} from '../src/termsAnnouncementAlert';
import type { KeeperD1 } from '../src/env';
import { createSqliteD1 } from './helpers/sqliteD1';

const NOW = 1_800_000_000;
const CHAIN = { id: 84532, name: 'Base Sepolia', rpc: 'http://x', diamond: '0x00000000000000000000000000000000000000d1' } as unknown as ChainConfig;
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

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

/** A borrowing as `getBorrowing` reads it: no instruction unless given. */
const borrowing = (owner: string, loans: number[], set: Partial<{ topUp: boolean; payInterest: boolean; repayAtDue: boolean; exit: number; pendingExit: number }> = {}): BorrowingRead => ({
  owner,
  instructions: { topUpTriggerHf: set.topUp ? 1_200_000_000_000_000_000n : 0n, payInterest: set.payInterest ?? false, repayAtDue: set.repayAtDue ?? false },
  exitLive: { form: set.exit ?? 0 },
  exitPending: { form: set.pendingExit ?? 0 },
  exitPendingAt: set.pendingExit ? BigInt(NOW + 3600) : 0n,
  countedLoans: loans.map(BigInt),
});

describe('carriesInstruction', () => {
  it('reads each borrower instruction, a live exit instruction and a waiting exit change', () => {
    expect(carriesInstruction(borrowing(addr(1), [1]))).toBe(false);
    expect(carriesInstruction(borrowing(addr(1), [1], { topUp: true }))).toBe(true);
    expect(carriesInstruction(borrowing(addr(1), [1], { payInterest: true }))).toBe(true);
    expect(carriesInstruction(borrowing(addr(1), [1], { repayAtDue: true }))).toBe(true);
    expect(carriesInstruction(borrowing(addr(1), [1], { exit: 1 }))).toBe(true);
    expect(carriesInstruction(borrowing(addr(1), [1], { pendingExit: 2 }))).toBe(true);
  });
  it('nominates from both lifecycles', () => {
    for (const k of ['StandingInstructionsSet', 'StandingInstructionsCleared', 'ExitInstructionSet', 'ExitInstructionChangeQueued', 'ExitInstructionChangeApplied', 'ExitInstructionChangeCancelled', 'ExitInstructionCleared']) {
      expect(INSTRUCTION_EVENTS).toContain(k);
    }
  });
});

describe('instructionHolders', () => {
  const row = (kind: string, borrowingId: string | bigint, owner: string) => ({ kind, args: { borrowingId, owner } });
  it('nominates from the rows, decides on-chain, and needs a counted loan active', async () => {
    const rows = [
      row('StandingInstructionsSet', '1', addr(1)),
      row('StandingInstructionsSet', '2', addr(2)), // cleared since: the chain says so
      row('ExitInstructionSet', 3n, addr(3)), // exit only, but its loan is repaid
      row('ExitInstructionChangeQueued', '4', addr(4)), // a waiting exit change
      row('ExitInstructionSet', '5', addr(5)), // exit only, on an active loan
      row('StandingInstructionsCleared', '6', addr(6)), // the last row clears, the chain says set
    ];
    const askedBorrowings: bigint[][] = [];
    const askedLoans: bigint[][] = [];
    const h = await instructionHolders(
      rows,
      async (ids) => {
        askedBorrowings.push(ids);
        return new Map([
          ['1', borrowing(addr(1).toUpperCase().replace('0X', '0x'), [10, 11], { topUp: true })],
          ['2', borrowing(addr(2), [20])],
          ['3', borrowing(addr(3), [30], { exit: 1 })],
          ['4', borrowing(addr(4), [11], { pendingExit: 2 })],
          ['5', borrowing(addr(5), [50], { exit: 2 })],
          ['6', borrowing(addr(6), [60], { repayAtDue: true })],
        ]);
      },
      async (ids) => {
        askedLoans.push(ids);
        return new Map([['10', false], ['11', true], ['30', false], ['50', true], ['60', true]]);
      },
    );
    expect(askedBorrowings).toEqual([[1n, 2n, 3n, 4n, 5n, 6n]]);
    // Loan ids are asked for, never borrowing ids, and a loan once.
    expect(askedLoans).toEqual([[10n, 11n, 30n, 50n, 60n]]);
    expect([...h!].sort()).toEqual([addr(1), addr(4), addr(5), addr(6)]);
  });
  it('counts the borrowing for its current owner, not the wallet a row named', async () => {
    const h = await instructionHolders([row('ExitInstructionSet', '1', addr(1))], async () => new Map([['1', borrowing(addr(9), [1], { exit: 1 })]]), async () => new Map([['1', true]]));
    expect([...h!]).toEqual([addr(9)]);
  });
  it('ignores a row that names no borrowing', async () => {
    let asked = 0;
    const h = await instructionHolders([{ kind: 'StandingInstructionsSet', args: { loanId: '1', owner: addr(1) } }], async () => {
      asked += 1;
      return new Map();
    }, async () => new Map());
    expect([...h!]).toEqual([]);
    expect(asked).toBe(0);
  });
  it('is null when the borrowings or the loans cannot be read, and asks no loan when none is set', async () => {
    const one = [row('StandingInstructionsSet', '1', addr(1))];
    expect(await instructionHolders(one, async () => null, async () => new Map())).toBeNull();
    expect(await instructionHolders(one, async () => new Map([['1', borrowing(addr(1), [5], { payInterest: true })]]), async () => null)).toBeNull();
    let calls = 0;
    const none = await instructionHolders([], async () => { calls += 1; return new Map(); }, async () => { calls += 1; return new Map(); });
    expect([...none!]).toEqual([]);
    const unset = await instructionHolders(one, async () => new Map([['1', borrowing(addr(1), [5])]]), async () => { calls += 1; return new Map(); });
    expect([...unset!]).toEqual([]);
    expect(calls).toBe(0);
  });
});

describe('dailyBudget', () => {
  it('reads a positive whole number and says when it falls back', () => {
    expect(dailyBudget(undefined)).toEqual({ value: 500 });
    expect(dailyBudget('40')).toEqual({ value: 40 });
    expect(dailyBudget('-1').malformed).toContain('TERMS_ALERT_DAILY_BUDGET');
  });
});

interface WalletState {
  accepted: number[];
  offers?: number;
  autoLend?: boolean;
  fail?: boolean;
  /** Position tokens held: [loanId, tokenId]. */
  positions?: [number, number][];
  /** The balance the position read reports (defaults to the count). */
  held?: number;
}

/** A loan's token ids and which due-date caps are switched on. */
interface LoanState {
  status: number;
  lenderTokenId: number;
  borrowerTokenId: number;
  extendB?: boolean;
  refinance?: boolean;
  extendL?: boolean;
  failCaps?: boolean;
}

/** A fake chain: the announcement, each wallet's reads, the versions in force
 *  and the loans' status. */
function fakeClient(opts: {
  announcement?: readonly [number, string, bigint, number, boolean] | 'throw';
  wallets: Record<string, WalletState>;
  inForce?: Record<number, bigint>;
  loanStatus?: Record<string, number>;
  loans?: Record<string, LoanState>;
  /** Each borrowing as `getBorrowing` reads it. */
  borrowings?: Record<string, BorrowingRead>;
}) {
  return {
    async readContract({ functionName, args }: { functionName: string; args?: readonly unknown[] }) {
      if (functionName === 'getAnnouncedTos') {
        if (opts.announcement === 'throw') throw new Error('rpc down');
        return opts.announcement ?? [5, '0x', BigInt(NOW + 86_400), 4, false];
      }
      if (functionName === 'getTosVersionInForceAt') return opts.inForce?.[Number(args![0])] ?? 0n;
      throw new Error(`unexpected ${functionName}`);
    },
    async multicall({ contracts }: { contracts: { functionName: string; args: readonly unknown[] }[] }) {
      return contracts.map((c) => {
        if (c.functionName === 'getBorrowing') {
          const b = opts.borrowings?.[String(c.args[0])];
          return b === undefined ? { status: 'failure' } : { status: 'success', result: b };
        }
        if (c.functionName === 'getLoanDetails') {
          const l = opts.loans?.[String(c.args[0])];
          if (l) return { status: 'success', result: { status: l.status, lenderTokenId: BigInt(l.lenderTokenId), borrowerTokenId: BigInt(l.borrowerTokenId) } };
          const s = opts.loanStatus?.[String(c.args[0])];
          return s === undefined ? { status: 'failure' } : { status: 'success', result: { status: s } };
        }
        const caps = { getAutoExtendBorrowerCaps: 'extendB', getAutoRefinanceCaps: 'refinance', getAutoExtendLenderCaps: 'extendL' } as const;
        if (c.functionName in caps) {
          const l = opts.loans?.[String(c.args[0])];
          if (!l || l.failCaps) return { status: 'failure' };
          return { status: 'success', result: { enabled: l[caps[c.functionName as keyof typeof caps]] ?? false } };
        }
        const w = opts.wallets[String(c.args[0]).toLowerCase()];
        if (!w || w.fail) return { status: 'failure' };
        if (c.functionName === 'getUserAcceptedTosVersions') return { status: 'success', result: w.accepted };
        if (c.functionName === 'getUserActiveOffers') return { status: 'success', result: Array.from({ length: w.offers ?? 0 }, (_, i) => BigInt(i + 1)) };
        if (c.functionName === 'getLenderIntentsByOwner') return { status: 'success', result: [[{ active: w.autoLend ?? false }], 1n] };
        if (c.functionName === 'getUserPositionLoansPaginated') {
          const p = w.positions ?? [];
          return { status: 'success', result: [p.map(([l]) => BigInt(l)), p.map(([, tk]) => BigInt(tk)), BigInt(w.held ?? p.length)] };
        }
        throw new Error(`unexpected ${c.functionName}`);
      });
    },
  };
}

/** An in-memory store keyed like the D1 one: per announcement (version and
 *  date). `seed.alerted` are wallets seen for the default announcement. */
function memStore(seed: { alerted?: string[]; deliveredToday?: number } = {}) {
  const records: { wallet: string; delivered: boolean }[] = [];
  const seen = new Map<string, Set<string>>([[`5:${NOW + 86_400}`, new Set(seed.alerted ?? [])]]);
  const key = (a: { version: number; effectiveAt: number }) => `${a.version}:${a.effectiveAt}`;
  const store: TermsAlertStore = {
    alerted: async (_c, _d, a) => new Set(seen.get(key(a)) ?? []),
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
  const ledger: EventLedger = { matching: async () => [], page: async () => [] } as unknown as EventLedger;
  return {
    ledger,
    store: memStore().store,
    subscribers: async () => [],
    deliver: async (a) => {
      sent.push(a);
      return outcome;
    },
    nowSec: NOW,
    run: 0,
    budget: 500,
    appOrigin: 'https://app.example',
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
        [D]: { accepted: [4], autoLend: true },
      },
      inForce: { 4: 0n },
    });
    const r = await alertChain(CHAIN, deps({ client: client as never, store, subscribers: async () => [sub(A, true), sub(B), sub(C), sub(D)] }, sent));
    expect(r).toMatchObject({ version: 5, looked: 4, sent: 2, current: 1, noCommitments: 1 });
    expect(records).toEqual([{ wallet: A, delivered: true }, { wallet: D, delivered: true }]);
    const toA = sent[0];
    expect(toA.pushSubscriber).toBe(A);
    expect(toA.telegram?.message.alert).toEqual({ kind: 'termsAnnounced', version: 5, effectiveAt: NOW + 86_400, offers: true, autoLend: false, instructions: false, plans: false });
    expect(sent[1].pushSubscriber).toBeNull();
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
    const { store } = memStore({ alerted: [A] });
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
    expect((sent[0].telegram?.message.alert as { effectiveAt: number }).effectiveAt).toBe(NOW + 10 * 86_400);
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
    ['a borrower instruction', 'StandingInstructionsSet', { payInterest: true }],
    ['an exit instruction', 'ExitInstructionSet', { exit: 1 }],
  ] as const)('tells a wallet whose only commitment is %s on a borrowing with an active loan', async (_label, kind, set) => {
    const sent: Alert[] = [];
    // Borrowing 3 counts loan 7, which is active.
    const client = fakeClient({ wallets: { [A]: { accepted: [] } }, borrowings: { '3': borrowing(A, [7], set) }, loanStatus: { '7': 0 } });
    const asked: string[][] = [];
    const ledger = {
      matching: async (_c: number, _k: readonly string[], _arg: string, values: readonly string[]) => {
        asked.push([...values]);
        return [{ kind, args: { borrowingId: '3', owner: A } }];
      },
    } as unknown as EventLedger;
    const r = await alertChain(CHAIN, deps({ client: client as never, ledger, subscribers: async () => [sub(A)] }, sent));
    expect(r.sent).toBe(1);
    // Both spellings of the address are asked for.
    expect(asked[0]).toHaveLength(2);
    expect((sent[0].telegram?.message.alert as { instructions: boolean }).instructions).toBe(true);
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
    expect(sent.map((s) => (s.telegram?.message.alert as { plans: boolean }).plans)).toEqual([true, true]);
    expect(sent[0].text).toContain('runs to its agreed end');
  });

  it('does not count a plan it could not read, and says when positions went unread', async () => {
    const sent: Alert[] = [];
    const client = fakeClient({
      wallets: { [A]: { accepted: [], offers: 1, positions: [[7, 70]] }, [B]: { accepted: [], offers: 1, positions: [], held: 65 } },
      loans: { '7': { status: 0, lenderTokenId: 71, borrowerTokenId: 70, failCaps: true } },
    });
    const r = await alertChain(CHAIN, deps({ client: client as never, subscribers: async () => [sub(A), sub(B)] }, sent));
    expect(r.sent).toBe(1);
    expect(r.unread.join(' ')).toContain(`${A} (its loans' due-date plans`);
    expect(r.unread.join(' ')).toContain(`${B} (positions beyond the first 64`);
    expect(sent[0].text).not.toContain('agreed end');
  });

  it('says when the ledger or a wallet could not be read, and alerts only on what it read', async () => {
    const client = fakeClient({ wallets: { [A]: { accepted: [], fail: true }, [B]: { accepted: [], offers: 1 } } });
    const ledger = { matching: async () => null } as unknown as EventLedger;
    const r = await alertChain(CHAIN, deps({ client: client as never, ledger, subscribers: async () => [sub(A), sub(B)] }));
    expect(r.sent).toBe(1);
    expect(r.unread.join(' ')).toContain('the event ledger');
    expect(r.unread.join(' ')).toContain(A);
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
    expect([...(await store.alerted(CHAIN.id, D, a))].sort()).toEqual([addr(1), addr(2)]);
    // The same version announced again with a new date: nobody has heard it.
    expect([...(await store.alerted(CHAIN.id, D, { ...a, effectiveAt: a.effectiveAt + 86_400 }))]).toEqual([]);
    expect(await store.deliveredSince(CHAIN.id, D, NOW)).toBe(1);
    await store.record(CHAIN.id, D, { ...a, effectiveAt: a.effectiveAt + 86_400 }, addr(1), NOW + 2, true);
    expect(await store.deliveredSince(CHAIN.id, D, NOW)).toBe(2);
  });
});
