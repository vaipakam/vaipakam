/** The operators' notice of an index replay, over the real table on SQLite. */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { newAlertBudget } from '../src/ownerAlertBudget';
import { REPLAY_LONG_SECONDS, tellOpsOfReplays } from '../src/replayOpsNotice';

const T0 = 1_800_000_000;

function setup() {
  const db = new DatabaseSync(':memory:');
  const all = ['0005_loans_and_activity.sql', '0063_indexer_deployment.sql', '0170_indexer_replay_state.sql'];
  db.exec(readFileSync(new URL('../../indexer/migrations/0004_offer_indexer.sql', import.meta.url), 'utf8'));
  for (const f of [...all, '0007_periodic_interest.sql', '0175_replay_times_and_reminder_sent.sql']) {
    db.exec(readFileSync(new URL(`../../indexer/migrations/${f}`, import.meta.url), 'utf8'));
  }
  db.prepare(
    `INSERT INTO indexer_deployment (chain_id, diamond, deploy_block, adopted_at, replay_reason, replay_started_at) VALUES (84532, '0xd', 1, 1, 'rebuild', ?)`,
  ).run(T0);
  const d1 = {
    prepare: (sql: string) => ({
      bind: (...a: unknown[]) => ({
        all: async () => ({ results: db.prepare(sql).all(...(a as never[])) }),
        run: async () => db.prepare(sql).run(...(a as never[])),
      }),
    }),
  } as unknown as D1Database;
  const said: string[] = [];
  const run = (now: number, ok = true) =>
    tellOpsOfReplays({
      db: d1,
      now,
      networkName: (id) => `net-${id}`,
      budget: newAlertBudget(),
      tell: async (t) => {
        if (ok) said.push(t);
        return ok;
      },
    });
  return { db, said, run };
}

describe('tellOpsOfReplays', () => {
  it('says once that a replay began, once that it passed an hour, once that it ended', async () => {
    const { db, said, run } = setup();
    expect(await run(T0 + 60, false)).toBe(0); // not accepted: tried again
    await run(T0 + 120);
    await run(T0 + 720);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('net-84532');
    expect(said[0]).toContain('replaced a block');
    await run(T0 + REPLAY_LONG_SECONDS + 1);
    await run(T0 + REPLAY_LONG_SECONDS + 700);
    expect(said).toHaveLength(2);
    expect(said[1]).toContain('more than an hour');
    db.prepare(`UPDATE indexer_deployment SET replay_reason = NULL, replay_ended_at = ?`).run(T0 + 9_000);
    await run(T0 + 9_100);
    await run(T0 + 9_700);
    expect(said).toHaveLength(3);
    expect(said[2]).toContain('complete again');
    expect(said[2]).not.toContain('not told');
  });

  it('says what is not told when the wait was longer than the alerts reach back', async () => {
    const { db, said, run } = setup();
    const ended = T0 + 4 * 86_400;
    db.prepare(`UPDATE indexer_deployment SET replay_reason = NULL, replay_ended_at = ?`).run(ended);
    await run(ended + 60);
    expect(said[0]).toContain(`Movements before ${new Date((ended - 3 * 86_400) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC are not told.`);
  });

  it('says nothing about a network whose replay was never timed', async () => {
    const { db, said, run } = setup();
    db.prepare(`UPDATE indexer_deployment SET replay_reason = NULL, replay_started_at = NULL`).run();
    await run(T0);
    expect(said).toEqual([]);
  });
});
