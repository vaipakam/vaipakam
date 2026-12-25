/**
 * #3771 — goals: the store on SQLite as the
 * state object runs it, and the signed routes.
 */
import { describe, expect, it } from 'vitest';
import type { GoalInput } from '@vaipakam/lib/goals';
import { TelegramStateStore } from '../src/telegramState/store';
import { GoalStore, type GoalLimits } from '../src/telegramState/goals';
import type { OwnerRequest } from '../src/telegramState/ownerLists';
import { goalLimitsOf, handleGoalRoute, type GoalRouteDeps } from '../src/goalRoutes';
import type { AlertAuthorisation } from '../src/linkAuth';
import { sqliteDo } from './helpers/sqliteDo';

const W = '0xAbC0000000000000000000000000000000000001';
const OTHER = '0x00000000000000000000000000000000000000ee';
const ASSET = '0x00000000000000000000000000000000000000Aa';
const dep = { chainId: 84532, diamond: '0x00000000000000000000000000000000000000a1' };
const LIMITS: GoalLimits = { maxPerWallet: 2, maxChangesPerDay: 4 };

const goal = (over: Partial<GoalInput> = {}): GoalInput => ({
  name: 'House deposit',
  asset: ASSET.toLowerCase(),
  targetAmount: '5000000000',
  targetDate: 1_900_000_000,
  attachTo: { kind: 'loans', loanIds: [3, 9] },
  ...over,
});

function goals() {
  const h = sqliteDo();
  new TelegramStateStore(h.sql, h.tx);
  return { ...h, store: new GoalStore(h.sql, h.tx) };
}

/** A verified request, as the routes hand it to the store. */
const by = (over: Partial<OwnerRequest> = {}): OwnerRequest => ({
  wallet: W,
  dep,
  deployments: [dep],
  via: 'ecdsa',
  issuedAt: over.now ?? 10,
  now: 10,
  ...over,
});

describe('goal store', () => {
  it('saves, changes, lists and deletes a wallet’s own goals only', () => {
    const { store } = goals();
    const a = store.save(by(), null, goal(), LIMITS);
    expect(a).toEqual({ kind: 'saved', id: 1 });
    expect(store.save(by({ wallet: OTHER }), 1, goal(), LIMITS)).toEqual({ kind: 'not-found' });
    expect(store.save(by({ now: 20 }), 1, goal({ name: 'Car' }), LIMITS)).toEqual({ kind: 'saved', id: 1 });
    const list = store.list(W, [dep]);
    expect(list).toEqual([
      { ...goal({ name: 'Car' }), id: 1, chainId: 84532, createdAt: 10, updatedAt: 20 },
    ]);
    expect(store.list(OTHER, [dep])).toEqual([]);
    expect(store.delete(by({ wallet: OTHER, now: 30 }), 1, LIMITS)).toBe('not-found');
    expect(store.delete(by({ now: 30 }), 1, LIMITS)).toBe('deleted');
    expect(store.list(W, [dep])).toEqual([]);
  });

  it('keeps the goal and change limits', () => {
    const { store } = goals();
    store.save(by(), null, goal(), LIMITS);
    store.save(by(), null, goal(), LIMITS);
    expect(store.save(by(), null, goal(), LIMITS)).toEqual({ kind: 'too-many-goals' });
    store.save(by(), 1, goal(), LIMITS);
    store.save(by(), 1, goal(), LIMITS);
    expect(store.save(by(), 1, goal(), LIMITS)).toEqual({ kind: 'changes-spent' });
    expect(store.delete(by({ now: 10 + 86_400 }), 1, LIMITS)).toBe('deleted');
  });

  it('keeps a slot attachment whole', () => {
    const { store } = goals();
    const attachTo = { kind: 'slot' as const, lendingAsset: ASSET.toLowerCase(), collateralAsset: OTHER, slot: 3 };
    store.save(by(), null, goal({ attachTo }), LIMITS);
    expect(store.list(W, [dep])[0]!.attachTo).toEqual(attachTo);
  });

  it('deletes a goal kept for a retired Diamond, so it takes no place', () => {
    const { db, store } = goals();
    store.save(by(), null, goal(), LIMITS);
    store.save(by(), null, goal(), LIMITS);
    const next = { chainId: 84532, diamond: '0x00000000000000000000000000000000000000b2' };
    expect(store.save(by({ dep: next, deployments: [next] }), null, goal(), LIMITS).kind).toBe('saved');
    expect(store.list(W, [next])).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM goals').get()).toEqual({ n: 1 });
  });

  it('refuses a change signed before the one it holds, and spends nothing on it', () => {
    const { store } = goals();
    store.save(by({ issuedAt: 5 }), null, goal(), LIMITS);
    store.save(by({ issuedAt: 9 }), 1, goal({ name: 'Newer' }), LIMITS);
    expect(store.save(by({ issuedAt: 7 }), 1, goal({ name: 'Older' }), LIMITS)).toEqual({ kind: 'superseded' });
    expect(store.delete(by({ issuedAt: 7 }), 1, LIMITS)).toBe('superseded');
    expect(store.list(W, [dep])[0]!.name).toBe('Newer');
    expect(store.save(by({ issuedAt: 9 }), 1, goal(), LIMITS).kind).toBe('saved');
    expect(store.delete(by({ issuedAt: 10 }), 1, LIMITS)).toBe('deleted');
  });

  it('counts a contract wallet’s entries and changes apart from another network’s', () => {
    const { store } = goals();
    const other = { chainId: 421614, diamond: '0x00000000000000000000000000000000000000c3' };
    const there = by({ via: 'chain', dep: other, deployments: [other] });
    expect(store.save(there, null, goal(), LIMITS).kind).toBe('saved');
    expect(store.save(there, null, goal(), LIMITS).kind).toBe('saved');
    expect(store.save(there, null, goal(), LIMITS).kind).toBe('too-many-goals');
    const here = by({ via: 'chain' });
    expect(store.save(here, null, goal(), LIMITS).kind).toBe('saved');
    expect(store.save(by({ deployments: [dep, other] }), null, goal(), LIMITS).kind).toBe('saved');
  });
});

function routeDeps(over: Partial<GoalRouteDeps> = {}): GoalRouteDeps & { authorised: AlertAuthorisation[] } {
  const { store } = goals();
  const authorised: AlertAuthorisation[] = [];
  return {
    authorised,
    state: {
      saveGoal: (r, id, g, l) => store.save(r, id, g, l),
      deleteGoal: (r, id, l) => store.delete(r, id, l),
      listGoals: (w, deps) => store.list(w, deps),
    },
    authorise: async (_req, auth) => {
      authorised.push(auth);
      return { ok: true, via: 'ecdsa' };
    },
    deployments: () => [dep],
    limits: LIMITS,
    now: () => 100,
    ...over,
  };
}

const body = (extra: Record<string, unknown> = {}) => ({
  wallet: W,
  chain_id: 84532,
  issuedAt: 100,
  signature: '0x' + '11'.repeat(65),
  requestKey: '0x' + '22'.repeat(32),
  ...extra,
});

describe('goal routes', () => {
  it('signs over the checked values and stores exactly those', async () => {
    const d = routeDeps();
    const res = await handleGoalRoute('/goals/save', body({ goal: { ...goal(), asset: ASSET } }), d);
    expect(res).toEqual({ status: 200, body: { ok: true, id: 1 } });
    expect(d.authorised[0]).toEqual({ action: 'save-goal', goalId: null, goal: goal() });
    const list = await handleGoalRoute('/goals/list', body(), d);
    expect((list.body.goals as unknown[]).length).toBe(1);
    expect(d.authorised[1]).toBe('list-goals');
    expect(await handleGoalRoute('/goals/delete', body({ goalId: 1 }), d)).toEqual({ status: 200, body: { ok: true } });
    expect(d.authorised[2]).toEqual({ action: 'delete-goal', goalId: 1 });
  });

  it('refuses a bad goal before asking for the signature, and a failed signature', async () => {
    const d = routeDeps();
    const res = await handleGoalRoute('/goals/save', body({ goal: { ...goal(), name: 'a\nb' } }), d);
    expect(res.status).toBe(400);
    expect(d.authorised).toEqual([]);
    const bad = routeDeps({ authorise: async () => ({ ok: false, status: 409, reason: 'used' }) });
    expect((await handleGoalRoute('/goals/list', body(), bad)).body.error).toBe('request-already-used');
    expect((await handleGoalRoute('/goals/save', body({ goal: goal(), chain_id: 1 }), d)).body.error).toBe('chain-not-served');
  });

  it('a contract’s approval lists the signed network only, and says so', async () => {
    const other = { chainId: 421614, diamond: '0x00000000000000000000000000000000000000c3' };
    let via: 'ecdsa' | 'chain' = 'ecdsa';
    const d = routeDeps({ deployments: () => [dep, other], authorise: async () => ({ ok: true, via }) });
    await handleGoalRoute('/goals/save', body({ goal: goal() }), d);
    await handleGoalRoute('/goals/save', body({ goal: goal(), chain_id: 421614 }), d);
    const all = (await handleGoalRoute('/goals/list', body(), d)).body;
    expect([all.scope, (all.goals as unknown[]).length]).toEqual(['wallet', 2]);
    via = 'chain';
    const one = (await handleGoalRoute('/goals/list', body(), d)).body;
    expect(one.scope).toBe('chain');
    expect((one.goals as { chainId: number }[]).map((x) => x.chainId)).toEqual([84532]);
  });

  it('names a request signed before a newer one', async () => {
    const d = routeDeps();
    await handleGoalRoute('/goals/save', body({ goal: goal() }), d);
    const res = await handleGoalRoute('/goals/delete', body({ goalId: 1, issuedAt: 99 }), d);
    expect([res.status, res.body.error]).toEqual([409, 'request-superseded']);
  });

  it('reads the limits from configuration', () => {
    expect(goalLimitsOf({})).toEqual({ maxPerWallet: 20, maxChangesPerDay: 50 });
    expect(goalLimitsOf({ GOALS_MAX_PER_WALLET: '5' })).toEqual({ maxPerWallet: 5, maxChangesPerDay: 50 });
  });
});
