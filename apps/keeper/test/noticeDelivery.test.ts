/**
 * A notice is recorded as sent only when a channel took it: the health-factor
 * band and the pre-grace throttle (the other notices' own suites hold the same
 * rule for their records).
 */
import { describe, expect, it } from 'vitest';
import type { Alert, DeliveryOutcome } from '../src/alertDelivery';
import { listThresholdsForChain, type UserThresholds } from '../src/db';
import type { ChainConfig, Env } from '../src/env';
import { notify } from '../src/preGraceWatcher';
import { alertOnBand } from '../src/watcher';
import { settleIndexer } from './helpers/epochFence';
import { createSharedD1 } from './helpers/schemas';

const NOW = 1_800_000_000;
const WALLET = '0x' + 'a'.repeat(40);
const CHAIN = { id: 84532, name: 'Base Sepolia', diamond: '0x' + 'd'.repeat(40) } as unknown as ChainConfig;
const USER = { wallet: WALLET, chain_id: CHAIN.id, warn_hf: 1.5, alert_hf: 1.3, critical_hf: 1.1, push_channel: null, locale: 'en', notify_maturity_approaching: 1 } as UserThresholds;
/** The shared database, with the indexer settled on this Diamond. */
function sharedDb(): D1Database {
  const shared = createSharedD1();
  settleIndexer(shared, CHAIN.id, CHAIN.diamond as string);
  shared.db
    .prepare('INSERT INTO user_thresholds (wallet, chain_id, warn_hf, alert_hf, critical_hf, created_at, updated_at) VALUES (?, ?, 1.5, 1.3, 1.1, 1, 1)')
    .run(WALLET, CHAIN.id);
  return shared.d1 as unknown as D1Database;
}

/** A delivery that answers `outcome` until told otherwise. */
function channel(outcome: DeliveryOutcome) {
  const c = { outcome, sent: [] as Alert[], deliver: async (a: Alert) => (c.sent.push(a), c.outcome) };
  return c;
}

const UNDELIVERED: [string, DeliveryOutcome][] = [
  ['no channel is linked', { telegram: 'off', push: 'off' }],
  ['the chat refuses it', { telegram: 'refused', push: 'off' }],
  ['the Push rail cannot send', { telegram: 'off', push: 'refused' }],
  ['a send failed for now', { telegram: 'retry', push: 'off' }],
];

describe('the health-factor band', () => {
  it.each(UNDELIVERED)('stays unrecorded while %s, then is told once', async (_label, outcome) => {
    const db = sharedDb();
    const c = channel(outcome);
    const look = (hf: number) => alertOnBand(db, c, USER, CHAIN, 7, hf, async () => false);
    await look(1.2);
    c.outcome = { telegram: 'sent', push: 'off' };
    await look(1.2);
    expect(c.sent).toHaveLength(2);
    await look(1.2);
    expect(c.sent).toHaveLength(2);
  });

  it('says nothing late once the loan recovered', async () => {
    const db = sharedDb();
    const c = channel({ telegram: 'off', push: 'off' });
    await alertOnBand(db, c, USER, CHAIN, 7, 1.2, async () => false);
    await alertOnBand(db, c, USER, CHAIN, 7, 2, async () => false);
    expect(c.sent).toHaveLength(1);
  });
});

describe('the pre-grace warning', () => {
  it.each(UNDELIVERED)('leaves its throttle unstamped while %s, then is told once', async (_label, outcome) => {
    const db = sharedDb();
    const c = channel(outcome);
    const env = { DB: db } as Pick<Env, 'DB'>;
    let holds = false;
    const look = () => notify(env, c, CHAIN, { kind: 'loan', loanId: 7n, holder: WALLET as `0x${string}`, endTime: NOW + 3600 }, new Map([[WALLET, USER]]), NOW, async () => holds);
    // What it says is no longer so: neither sent nor stamped.
    await look();
    expect(c.sent).toHaveLength(0);
    holds = true;
    await look();
    c.outcome = { telegram: 'retry', push: 'sent' };
    await look();
    expect(c.sent).toHaveLength(2);
    await look();
    expect(c.sent).toHaveLength(2);
  });
});

describe('the wallets to notify', () => {
  it('carry each wallet\'s own due-date choice', async () => {
    const db = sharedDb();
    await db.prepare('UPDATE user_thresholds SET notify_maturity_approaching = 0').run();
    expect((await listThresholdsForChain(db, CHAIN.id)).map((s) => s.notify_maturity_approaching)).toEqual([0]);
  });

  it('are not known when the choice cannot be read: one read, no guess', async () => {
    const db = sharedDb();
    let reads = 0;
    const failing = {
      prepare: (sql: string) => {
        reads += 1;
        if (sql.includes('notify_maturity_approaching')) throw new Error('D1_ERROR: timed out');
        return db.prepare(sql);
      },
    } as unknown as D1Database;
    await expect(listThresholdsForChain(failing, CHAIN.id)).rejects.toThrow('timed out');
    expect(reads).toBe(1);
  });
});
