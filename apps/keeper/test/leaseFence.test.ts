/**
 * The one-runner lease fence (#4320): a pass begun under a lease that has
 * since lapsed signs and sends nothing more. Run against the real migration
 * DDL on SQLite, since the renewal's WHERE clause is the behaviour.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  claimRunnerLease,
  createPassLeaseFence,
  LEASE_BROADCAST_MARGIN_MS,
  LEASE_NAME,
  LEASE_TTL_MS,
  renewHeldLease,
} from '../src/runnerLease';
import {
  LeaseLapsedBeforeBroadcast,
  requireLeaseForBroadcast,
  resetSigningGuard,
  runUnderLeaseFence,
  signGuarded,
  SigningRefused,
} from '../src/signingGuard';
import { isDefinitiveRejection } from '../src/submissionQueue';
import { createSqliteD1 } from './helpers/sqliteD1';
import { PREPARED_FEES_84532 } from './helpers/preparedFees';

const DDL = readFileSync(new URL('../migrations/0009_keeper_runner_lease.sql', import.meta.url), 'utf8');
const account = privateKeyToAccount(`0x${'11'.repeat(32)}` as Hex);
const REQUEST = { ...PREPARED_FEES_84532, to: `0x${'22'.repeat(20)}` as Hex, data: '0x' as Hex, nonce: 0 };

function fresh() {
  const { d1, db } = createSqliteD1([DDL]);
  return { db: d1 as D1Database, raw: db };
}

/** Moves the lease row `ms` into the past on the database's clock, and the
 *  fences claimed from it with it (their acquisition time is the row's). */
function age(raw: ReturnType<typeof fresh>['raw'], ms: number, ...fences: { acquiredAt: number }[]) {
  raw.prepare('UPDATE keeper_runner_lease SET acquired_at = acquired_at - ?1, renewed_at = renewed_at - ?1, expires_at = expires_at - ?1').run(ms);
  for (const f of fences) f.acquiredAt -= ms;
}

async function claimFence(db: D1Database, holder: string) {
  const claim = await claimRunnerLease(db, holder);
  if (!claim.held) throw new Error(claim.reason);
  return { lease: LEASE_NAME, holder, acquiredAt: claim.acquiredAt };
}

afterEach(() => resetSigningGuard());

describe('renewHeldLease', () => {
  it('renews a held, unexpired lease under the same acquisition', async () => {
    const { db, raw } = fresh();
    const fence = await claimFence(db, 'host:a');
    age(raw, 4 * 60_000, fence);
    expect(await renewHeldLease(db, fence)).toEqual({ held: true });
    const row = raw.prepare('SELECT renewed_at, expires_at FROM keeper_runner_lease').get() as Record<string, number>;
    expect(row.expires_at).toBe(row.renewed_at + LEASE_TTL_MS);
  });

  it('refuses, and extends nothing, once the lease has lapsed with no successor', async () => {
    const { db, raw } = fresh();
    const fence = await claimFence(db, 'host:a');
    age(raw, LEASE_TTL_MS, fence);
    const before = raw.prepare('SELECT expires_at FROM keeper_runner_lease').get();
    const renewal = await renewHeldLease(db, fence);
    expect(renewal.held).toBe(false);
    expect(renewal.held === false && renewal.reason).toContain('lapsed');
    expect(raw.prepare('SELECT expires_at FROM keeper_runner_lease').get()).toEqual(before);
  });

  it('refuses once a standby has taken the lease', async () => {
    const { db, raw } = fresh();
    const fence = await claimFence(db, 'host:a');
    age(raw, LEASE_TTL_MS, fence);
    expect((await claimRunnerLease(db, 'host:standby')).held).toBe(true);
    const renewal = await renewHeldLease(db, fence);
    expect(renewal.held === false && renewal.reason).toContain('"host:standby" now holds');
    expect(raw.prepare('SELECT holder FROM keeper_runner_lease').get()).toEqual({ holder: 'host:standby' });
  });

  it("refuses the older pass once its own runner's next tick re-acquires a lapsed lease", async () => {
    const { db, raw } = fresh();
    const stalled = await claimFence(db, 'host:a');
    age(raw, LEASE_TTL_MS + 1_000, stalled);
    const next = await claimRunnerLease(db, 'host:a');
    expect(next).toMatchObject({ held: true, acquired: true });
    expect(next.held && next.acquiredAt).not.toBe(stalled.acquiredAt);
    const renewal = await renewHeldLease(db, stalled);
    expect(renewal.held === false && renewal.reason).toContain('re-acquired');
  });

  it('refuses, without throwing, when the table is missing', async () => {
    const { d1 } = createSqliteD1([]);
    const renewal = await renewHeldLease(d1 as D1Database, { lease: LEASE_NAME, holder: 'host:a', acquiredAt: 1 });
    expect(renewal.held === false && renewal.reason).toContain('could not confirm');
  });
});

describe('a pass under the fence', () => {
  it('signs while its lease holds', async () => {
    const { db } = fresh();
    const pass = createPassLeaseFence(db, await claimFence(db, 'host:a'));
    const signed = await runUnderLeaseFence(pass, async () => {
      const bytes = await signGuarded(84532, account, REQUEST);
      await requireLeaseForBroadcast(84532);
      return bytes;
    });
    expect(signed.startsWith('0x')).toBe(true);
  });

  it('a stalled pass signs nothing after its lease lapses and a standby takes over', async () => {
    const { db, raw } = fresh();
    const fence = await claimFence(db, 'host:a');
    const pass = createPassLeaseFence(db, fence);
    // The pass stalls past the TTL (a hung RPC, a paused machine); the
    // standby claims the lapsed lease; then the stalled pass tries to sign.
    age(raw, LEASE_TTL_MS + 1_000, fence);
    expect((await claimRunnerLease(db, 'host:standby')).held).toBe(true);
    await expect(runUnderLeaseFence(pass, () => signGuarded(84532, account, REQUEST))).rejects.toThrow(SigningRefused);
    await expect(runUnderLeaseFence(pass, () => signGuarded(84532, account, REQUEST))).rejects.toThrow(/no longer holds the one-runner lease/);
  });

  it('discards a signed send whose renewal is older than the broadcast margin allows', async () => {
    const { db } = fresh();
    let mono = 1_000_000;
    const pass = createPassLeaseFence(db, await claimFence(db, 'host:a'), () => mono);
    const err = await runUnderLeaseFence(pass, async () => {
      await signGuarded(84532, account, REQUEST);
      // Stalled between the signature and the broadcast, measured on the
      // monotonic clock, past TTL minus the margin.
      mono += LEASE_TTL_MS - LEASE_BROADCAST_MARGIN_MS + 1;
      return requireLeaseForBroadcast(84532).catch((e: unknown) => e);
    });
    expect(err).toBeInstanceOf(LeaseLapsedBeforeBroadcast);
    // The slot reads it as "nothing sent", so the nonce is released.
    expect(isDefinitiveRejection(err)).toBe(true);
  });

  it('broadcasts just inside the margin', async () => {
    const { db } = fresh();
    let mono = 1_000_000;
    const pass = createPassLeaseFence(db, await claimFence(db, 'host:a'), () => mono);
    await runUnderLeaseFence(pass, async () => {
      await signGuarded(84532, account, REQUEST);
      mono += LEASE_TTL_MS - LEASE_BROADCAST_MARGIN_MS;
      await requireLeaseForBroadcast(84532);
    });
  });

  it('discards too when only the wall clock moved on (a suspended machine), never when it moved back', async () => {
    const { db } = fresh();
    const mono = 1_000_000;
    let wall = 5_000_000;
    const pass = createPassLeaseFence(db, await claimFence(db, 'host:a'), () => mono, LEASE_TTL_MS, LEASE_BROADCAST_MARGIN_MS, () => wall);
    const forward = await runUnderLeaseFence(pass, async () => {
      await signGuarded(84532, account, REQUEST);
      wall += LEASE_TTL_MS - LEASE_BROADCAST_MARGIN_MS + 1;
      return requireLeaseForBroadcast(84532).catch((e: unknown) => e);
    });
    expect(forward).toBeInstanceOf(LeaseLapsedBeforeBroadcast);
    let mono2 = 1_000_000;
    const pass2 = createPassLeaseFence(db, await claimFence(db, 'host:a'), () => mono2, LEASE_TTL_MS, LEASE_BROADCAST_MARGIN_MS, () => wall);
    const back = await runUnderLeaseFence(pass2, async () => {
      await signGuarded(84532, account, REQUEST);
      wall -= 3_600_000;
      mono2 += LEASE_TTL_MS - LEASE_BROADCAST_MARGIN_MS + 1;
      return requireLeaseForBroadcast(84532).catch((e: unknown) => e);
    });
    expect(back).toBeInstanceOf(LeaseLapsedBeforeBroadcast);
  });

  it('counts the margin from before the renew request, so a slow reply eats into it', async () => {
    const { db } = fresh();
    let mono = 1_000_000;
    const fence = await claimFence(db, 'host:a');
    // Every statement the renewal sends takes most of the broadcast window to answer.
    const slowDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'prepare') {
          return (sql: string) => {
            mono += LEASE_TTL_MS - LEASE_BROADCAST_MARGIN_MS + 1;
            return target.prepare(sql);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const pass = createPassLeaseFence(slowDb, fence, () => mono);
    const outcome = await runUnderLeaseFence(pass, async () => {
      await signGuarded(84532, account, REQUEST);
      return requireLeaseForBroadcast(84532).catch((e: unknown) => e);
    });
    expect(outcome).toBeInstanceOf(LeaseLapsedBeforeBroadcast);
  });

  it('refuses a broadcast that no renewal preceded', async () => {
    const { db } = fresh();
    const pass = createPassLeaseFence(db, await claimFence(db, 'host:a'));
    await expect(runUnderLeaseFence(pass, () => requireLeaseForBroadcast(84532))).rejects.toThrow(LeaseLapsedBeforeBroadcast);
  });

  it('checks nothing outside a fence (scripts and unit tests)', async () => {
    await expect(signGuarded(84532, account, REQUEST)).resolves.toMatch(/^0x/);
    await expect(requireLeaseForBroadcast(84532)).resolves.toBeUndefined();
  });
});
