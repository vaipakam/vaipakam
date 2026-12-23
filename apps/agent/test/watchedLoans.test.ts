/**
 * #3769 — watching a loan the wallet does not hold: the store (on SQLite, as
 * the state object runs it), the signed routes, the alert pass's rules, and
 * the two D1 statements against the shared database's real migrations.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { TelegramStateStore } from '../src/telegramState/store';
import type { OwnerRequest } from '../src/telegramState/ownerLists';
import { WatchStore, type WatchLimits } from '../src/telegramState/watches';
import {
  LOAN_BY_ID_SQL,
  handleWatchRoute,
  watchLimitsOf,
  type LoanView,
  type WatchRouteDeps,
} from '../src/watchedLoanRoutes';
import {
  LOANS_BY_IDS_SQL,
  WATCH_CHAIN_COST,
  WATCH_SEND_COST,
  decideWatch,
  runWatchedLoanAlerts,
  type LoanReading,
  type WatchLaneDeps,
} from '../src/watchedLoanAlerts';
import { newAlertBudget } from '../src/ownerAlertBudget';
import type { KeeperChannelResult } from '../src/keeperRoutes';
import type { AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';
import { sqliteDo } from './helpers/sqliteDo';

const W = '0xAbC0000000000000000000000000000000000001';
const w = W.toLowerCase();
const OTHER = '0x00000000000000000000000000000000000000ee';
const D1 = '0x00000000000000000000000000000000000000a1';
const D2 = '0x00000000000000000000000000000000000000b2';
const dep = { chainId: 84532, diamond: D1 };
const dep2 = { chainId: 421614, diamond: D2 };
const LIMITS: WatchLimits = { maxLoansPerWallet: 3, maxChangesPerDay: 5 };
const DAY = 86_400;

function store(linked = true) {
  const h = sqliteDo();
  const tg = new TelegramStateStore(h.sql, h.tx); // runs the schema
  const link = (wallet: string, chainId: number) => {
    expect(tg.commit(wallet, chainId, tg.linkedRows(wallet, chainId), [{ op: 'link', chainId, chatId: '42' }], 1).ok).toBe(true);
  };
  if (linked) for (const wallet of [W, OTHER]) link(wallet, 84532);
  return { ...h, watches: new WatchStore(h.sql, h.tx), link };
}

/** A verified request, as the routes hand it to the store. */
const by = (over: Partial<OwnerRequest> = {}): OwnerRequest => ({
  wallet: W,
  dep,
  deployments: [dep, dep2],
  via: 'ecdsa',
  issuedAt: over.now ?? 10,
  now: 10,
  ...over,
});

describe('watch store', () => {
  it('adds once, counts the loan limit across chains, and spends nothing on a repeat', () => {
    const { watches } = store();
    expect(watches.add(by(), 1, LIMITS)).toBe('added');
    expect(watches.add(by(), 1, LIMITS)).toBe('already-watching');
    expect(watches.add(by({ dep: dep2 }), 1, LIMITS)).toBe('added');
    expect(watches.add(by(), 2, LIMITS)).toBe('added');
    expect(watches.add(by(), 3, LIMITS)).toBe('too-many-loans');
    expect(watches.list(W, [dep]).map((x) => x.loanId)).toEqual([1, 2]);
  });

  it('caps adds and removes per day, and starts again the next day', () => {
    const { watches } = store();
    const lim = { maxLoansPerWallet: 10, maxChangesPerDay: 2 };
    expect(watches.add(by(), 1, lim)).toBe('added');
    expect(watches.remove(by(), 1, lim)).toBe('removed');
    expect(watches.add(by(), 1, lim)).toBe('changes-spent');
    expect(watches.remove(by(), 9, lim)).toBe('changes-spent');
    expect(watches.add(by({ now: 10 + DAY }), 1, lim)).toBe('added');
  });

  it('an older request cannot undo a newer one, even after the watch is gone', () => {
    const { watches } = store();
    expect(watches.add(by({ issuedAt: 5 }), 1, LIMITS)).toBe('added');
    expect(watches.remove(by({ issuedAt: 9 }), 1, LIMITS)).toBe('removed');
    expect(watches.add(by({ issuedAt: 7 }), 1, LIMITS)).toBe('superseded');
    expect(watches.list(W, [dep])).toEqual([]);
    // A stop that arrives before the watch it answers is kept too.
    expect(watches.remove(by({ issuedAt: 9 }), 2, LIMITS)).toBe('not-watching');
    expect(watches.add(by({ issuedAt: 8 }), 2, LIMITS)).toBe('superseded');
    expect(watches.add(by({ issuedAt: 10 }), 1, LIMITS)).toBe('added');
  });

  it('a refused watch leaves no mark, and another network’s contract has its own limits', () => {
    const { watches } = store();
    const lim = { maxLoansPerWallet: 1, maxChangesPerDay: 9 };
    expect(watches.add(by({ issuedAt: 5 }), 1, lim)).toBe('added');
    expect(watches.add(by({ issuedAt: 9 }), 2, lim)).toBe('too-many-loans');
    expect(watches.remove(by({ issuedAt: 6 }), 1, lim)).toBe('removed');
    expect(watches.add(by({ issuedAt: 7 }), 2, lim)).toBe('added');
    expect(watches.add(by({ via: 'chain', dep: dep2, deployments: [dep2] }), 2, lim)).toBe('added');
  });

  it('checks only wallets with a chat linked on that network', () => {
    const { watches, link } = store(false);
    watches.add(by(), 1, LIMITS);
    expect(watches.due(dep, 10)).toEqual([]);
    link(W, 421614);
    expect(watches.due(dep, 10)).toEqual([]);
    link(W, 84532);
    expect(watches.due(dep, 10)).toEqual([{ wallet: w, loanId: 1, chatId: '42', lastBand: 'healthy', dueToldFor: 0 }]);
  });

  it('drops a retired Diamond’s watches and works the least recently checked first', () => {
    const { watches } = store();
    watches.add(by({ dep: { chainId: 84532, diamond: D2 }, deployments: [{ chainId: 84532, diamond: D2 }], now: 1 }), 5, LIMITS);
    watches.add(by({ now: 1 }), 1, LIMITS);
    watches.add(by({ wallet: OTHER, now: 1 }), 2, LIMITS);
    watches.record(dep, [{ wallet: w, loanId: 1, lastBand: 'warn' }], 100);
    const due = watches.due(dep, 10);
    expect(due.map((r) => r.loanId)).toEqual([2, 1]);
    expect(due[1]).toMatchObject({ lastBand: 'warn' });
    expect(watches.list(W, [{ chainId: 84532, diamond: D2 }])).toEqual([]);
    watches.record(dep, [{ wallet: w, loanId: 1, end: true }], 200);
    expect(watches.list(W, [dep])).toEqual([]);
  });
});

const ACTIVE: LoanView = { status: 'active', lenderHolder: '0x01', borrowerHolder: '0x02' };

function routeDeps(over: Partial<WatchRouteDeps> = {}): WatchRouteDeps & { authorised: unknown[] } {
  const { watches } = store();
  const authorised: unknown[] = [];
  return {
    authorised,
    state: {
      watchLoan: (r, id, l) => watches.add(r, id, l),
      unwatchLoan: (r, id, l) => watches.remove(r, id, l),
      watchedLoans: (wa, deps) => watches.list(wa, deps),
      chatsOf: (pairs) => pairs.map(() => null),
    },
    loanOf: async () => ACTIVE,
    authorise: async (_req, auth) => {
      authorised.push(auth);
      return { ok: true, via: 'ecdsa' };
    },
    deployments: () => [dep],
    limits: LIMITS,
    now: () => 1000,
    ...over,
  };
}

const body = (extra: Record<string, unknown> = {}) => ({
  wallet: W,
  chain_id: 84532,
  issuedAt: 1000,
  signature: '0x' + '11'.repeat(65),
  requestKey: '0x' + '22'.repeat(32),
  ...extra,
});

describe('watch routes', () => {
  it('watches an active loan, signed over that loan, and says whether alerts can arrive', async () => {
    const d = routeDeps();
    const res = await handleWatchRoute('/watch/loans/add', body({ loanId: 7 }), d);
    expect(res).toEqual({ status: 200, body: { ok: true, watching: true, already: false, telegramLinked: false } });
    expect(d.authorised).toEqual([{ action: 'watch-loan', loanId: 7 }]);
    const list = await handleWatchRoute('/watch/loans/list', body(), d);
    expect(list.body.loans).toEqual([{ chainId: 84532, loanId: 7, watchedAt: 1000 }]);
    expect(d.authorised[1]).toBe('list-watched');
  });

  it('refuses before taking the signature when the loan is missing, closed or the wallet holds it', async () => {
    for (const [loan, error] of [
      [null, 'loan-not-found'],
      [{ ...ACTIVE, status: 'repaid' }, 'loan-not-active'],
      [{ ...ACTIVE, borrowerHolder: W }, 'wallet-holds-a-position'],
    ] as const) {
      const d = routeDeps({ loanOf: async () => loan });
      const res = await handleWatchRoute('/watch/loans/add', body({ loanId: 7 }), d);
      expect(res.body.error).toBe(error);
      expect(d.authorised).toEqual([]);
    }
  });

  it('refuses an unserved chain, a bad loan id, and a failed signature', async () => {
    expect((await handleWatchRoute('/watch/loans/add', body({ loanId: 7, chain_id: 1 }), routeDeps())).body.error).toBe(
      'chain-not-served',
    );
    expect((await handleWatchRoute('/watch/loans/add', body({ loanId: 0 }), routeDeps())).status).toBe(400);
    const bad = routeDeps({ authorise: async () => ({ ok: false, status: 401, reason: 'no' }) });
    expect((await handleWatchRoute('/watch/loans/remove', body({ loanId: 7 }), bad)).status).toBe(401);
    expect((await handleWatchRoute('/watch/loans/list', body(), bad)).status).toBe(401);
  });

  it('reports the limits by name', async () => {
    const d = routeDeps({ limits: { maxLoansPerWallet: 1, maxChangesPerDay: 9 } });
    await handleWatchRoute('/watch/loans/add', body({ loanId: 1 }), d);
    const res = await handleWatchRoute('/watch/loans/add', body({ loanId: 2 }), d);
    expect(res).toEqual({ status: 409, body: { error: 'too-many-loans', limit: 1 } });
  });

  it('reads the limits from configuration, with the defaults for anything unusable', () => {
    expect(watchLimitsOf({})).toEqual({ maxLoansPerWallet: 10, maxChangesPerDay: 20 });
    expect(watchLimitsOf({ WATCH_MAX_LOANS_PER_WALLET: '4', WATCH_MAX_CHANGES_PER_DAY: 'x' })).toEqual({
      maxLoansPerWallet: 4,
      maxChangesPerDay: 20,
    });
  });
});

const events = (d: ReturnType<typeof decideWatch>) => d.steps.map((x) => x.event);
const row = (over: Partial<{ lastBand: string; dueToldFor: number; loanId: number }> = {}) => ({
  wallet: w,
  loanId: 7,
  chatId: '42',
  lastBand: 'healthy',
  dueToldFor: 0,
  ...over,
});
const NOW = 2_000_000_000;
const reading = (over: Partial<LoanReading> = {}): LoanReading => ({ hf: 2, maturity: NOW + 30 * DAY, graceEnd: NOW + 33 * DAY, ...over });

describe('watch alert rules', () => {
  it('tells a worse band once and records a recovery silently', () => {
    const fall = decideWatch(row(), ACTIVE, reading({ hf: 1.18 }), NOW);
    expect(events(fall)).toEqual([{ kind: 'band', band: 'alert', hf: 1.18 }]);
    expect(fall.steps[0]!.told).toEqual({ lastBand: 'alert' });
    expect(events(decideWatch(row({ lastBand: 'alert' }), ACTIVE, reading({ hf: 1.19 }), NOW))).toEqual([]);
    const up = decideWatch(row({ lastBand: 'alert' }), ACTIVE, reading({ hf: 2 }), NOW);
    expect(events(up)).toEqual([]);
    expect(up.base.lastBand).toBe('healthy');
  });

  it('tells a coming due date once per due date', () => {
    const r = reading({ maturity: NOW + DAY });
    const first = decideWatch(row(), ACTIVE, r, NOW);
    expect(events(first).map((e) => e.kind)).toEqual(['due']);
    expect(events(decideWatch(row({ dueToldFor: NOW + DAY }), ACTIVE, r, NOW))).toEqual([]);
    expect(events(decideWatch(row({ dueToldFor: NOW + DAY }), ACTIVE, reading({ maturity: NOW + 2 * DAY }), NOW))).toHaveLength(1);
  });

  it('ends the watch when the loan ends, and tells a holder nothing', () => {
    const repaid = decideWatch(row(), { ...ACTIVE, status: 'repaid' }, undefined, NOW);
    expect(events(repaid)).toEqual([{ kind: 'repaid' }]);
    expect(repaid.steps[0]!.told).toEqual({ end: true });
    expect(events(decideWatch(row(), { ...ACTIVE, status: 'liquidated' }, undefined, NOW))).toEqual([
      { kind: 'closed', status: 'liquidated' },
    ]);
    expect(events(decideWatch(row(), { ...ACTIVE, lenderHolder: W }, reading({ hf: 1.01 }), NOW))).toEqual([]);
    expect(events(decideWatch(row(), { ...ACTIVE, lenderHolder: W, status: 'repaid' }, undefined, NOW))).toEqual([]);
  });

  it('keeps the watch while the loan is in settlement, for a holder too', () => {
    const waiting = { ...ACTIVE, status: 'fallback_pending' };
    const kept = { steps: [], base: { wallet: row().wallet, loanId: row().loanId } };
    expect(decideWatch(row(), waiting, undefined, NOW)).toEqual(kept);
    expect(decideWatch(row(), { ...waiting, lenderHolder: W }, undefined, NOW)).toEqual(kept);
    // It ends only when the loan does.
    expect(events(decideWatch(row(), { ...waiting, status: 'defaulted' }, undefined, NOW))).toEqual([
      { kind: 'closed', status: 'defaulted' },
    ]);
  });

  it('decides nothing for a loan the indexer has not recorded or the chain did not answer', () => {
    expect(events(decideWatch(row(), undefined, undefined, NOW))).toEqual([]);
    expect(events(decideWatch(row(), ACTIVE, undefined, NOW))).toEqual([]);
  });
});

function lane(outcome: KeeperChannelResult | ((m: AddressedAlert) => KeeperChannelResult), over: { budget?: number; read?: LoanReading } = {}) {
  const { watches } = store();
  watches.add(by(), 7, LIMITS);
  const sent: AddressedAlert[] = [];
  const deps = (): WatchLaneDeps => ({
    chains: [{ id: 84532, name: 'Base Sepolia', diamond: D1 }],
    state: { dueWatches: (d, n) => watches.due(d, n), recordWatches: (d, u, now) => watches.record(d, u, now) },
    loans: async () => new Map([[7, ACTIVE]]),
    reader: () => ({ costs: 1, read: async () => new Map([[7, over.read ?? reading({ hf: 1.1 })]]) }),
    deliver: async (m) => {
      sent.push(m);
      return typeof outcome === 'function' ? outcome(m) : outcome;
    },
    budget: newAlertBudget(over.budget),
    now: NOW,
  });
  const kindOf = (m: AddressedAlert) => (m.alert.kind === 'watchedLoan' ? m.alert.event.kind : m.alert.kind);
  return { watches, sent, run: () => runWatchedLoanAlerts(deps()), kinds: () => sent.map(kindOf), kindOf };
}

describe('watch alert pass', () => {
  it('sends the event as data and records the band as told', async () => {
    const t = lane('sent');
    expect(await t.run()).toEqual({ sent: 1 });
    expect(t.sent[0]).toEqual({
      chainId: 84532,
      wallet: w,
      alert: { kind: 'watchedLoan', loanId: 7, event: { kind: 'band', band: 'alert', hf: 1.1 } },
    });
    expect(t.watches.due(dep, 5)[0]!.lastBand).toBe('alert');
    await t.run();
    expect(t.sent).toHaveLength(1);
  });

  it('sends again next run what Telegram did not take, and only that', async () => {
    let due: KeeperChannelResult = 'retry';
    const t = lane((m) => (t.kindOf(m) === 'due' ? due : 'sent'), { read: reading({ hf: 1.1, maturity: NOW + DAY }) });
    await t.run();
    expect(t.kinds()).toEqual(['band', 'due']);
    due = 'sent';
    await t.run();
    expect(t.kinds()).toEqual(['band', 'due', 'due']);
    await t.run();
    expect(t.sent).toHaveLength(3);
  });

  it('a refusal for good is recorded, so it is not repeated', async () => {
    const t = lane('refused');
    await t.run();
    await t.run();
    expect(t.sent).toHaveLength(1);
  });

  it('keeps what was told when a later send throws', async () => {
    const t = lane(
      (m) => {
        if (t.kindOf(m) === 'due') throw new Error('down');
        return 'sent';
      },
      { read: reading({ hf: 1.1, maturity: NOW + DAY }) },
    );
    await t.run();
    expect(t.watches.due(dep, 5)[0]).toMatchObject({ lastBand: 'alert', dueToldFor: 0 });
  });

  it('starts nothing the budget cannot finish, and leaves the watch first in line', async () => {
    const short = lane('sent', { budget: WATCH_CHAIN_COST });
    await short.run();
    expect(short.sent).toEqual([]);
    const noSend = lane('sent', { budget: WATCH_CHAIN_COST + 1 + WATCH_SEND_COST - 1 });
    await noSend.run();
    expect(noSend.sent).toEqual([]);
    expect(noSend.watches.due(dep, 5)[0]!.lastBand).toBe('healthy');
  });
});

describe('the two D1 statements, on the shared database’s migrations', () => {
  const MIGRATIONS = new URL('../../indexer/migrations/', import.meta.url);
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(f, MIGRATIONS), 'utf8'));
  }
  db.prepare(
    `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower, principal, collateral_amount,
       lender_current_owner, borrower_current_owner, start_block, start_at, updated_at)
     VALUES (84532, 7, 1, 'active', '0x1', '0x2', '1', '1', '0x3', '0x4', 1, 1, 1)`,
  ).run();

  it('read a loan and loans by id', () => {
    expect(db.prepare(LOAN_BY_ID_SQL).get(84532, 7)).toEqual({
      status: 'active',
      lender_current_owner: '0x3',
      borrower_current_owner: '0x4',
    });
    expect(db.prepare(LOANS_BY_IDS_SQL).all(84532, JSON.stringify([7, 8]))).toHaveLength(1);
  });
});
