/**
 * The live database and a new one apply some migrations in a different order.
 *
 * 0159 and 0160 shipped to main while 0152 to 0156 were still on the wave 9
 * branch. The live database therefore runs 0152 to 0156 after them; a new
 * database runs every file in number order. Both must end in the same schema
 * and keep the same data, or a query could work on one and fail on the other.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from './helpers/sqliteD1';

const DIR = new URL('../migrations/', import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const sql = (f: string) => readFileSync(new URL(f, DIR), 'utf8');
const number = (f: string) => Number(f.slice(0, 4));

// What the live database had applied when wave 9 was assembled: everything to
// 0151, then 0159 and 0160.
const liveFirst = files.filter((f) => number(f) <= 151 || number(f) === 159 || number(f) === 160);
const late = files.filter((f) => !liveFirst.includes(f));
const before = files.filter((f) => number(f) <= 151);
const after = files.filter((f) => number(f) > 151);

type Db = ReturnType<typeof createSqliteD1>['db'];

/** Rows in the tables the later migrations read, alter or delete from. */
function seed(db: Db) {
  const offer = db.prepare(
    `INSERT INTO signed_offers
       (chain_id, order_hash, signer, order_json, signature,
        offer_type, lending_asset, collateral_asset, duration_days,
        asset_type, collateral_asset_type, interest_rate_bps, interest_rate_bps_max,
        amount, amount_max, collateral_amount, collateral_amount_max,
        fill_mode, expires_at, deadline, nonce, status, filled_amount, created_at, updated_at)
     VALUES (84532, ?, '0xs', ?, '0xsig', 0, '0xl', '0xc', 30, 0, 0, 500, 500,
             '1', '1', '1', '1', 0, 0, 0, '0', 'active', '0', 1, 1)`,
  );
  offer.run('0xold', JSON.stringify({ coSigner: '0x0000000000000000000000000000000000000000' }));
  offer.run(
    '0xcurrent',
    JSON.stringify({
      dueBy: '0',
      takerRoot: '0x' + '00'.repeat(32),
      listOpenAt: '0',
      openToAllAt: '0',
      minLiquidationLtvBps: 0,
      maxLiqDiscountBps: 0,
      settingsVersion: '1',
    }),
  );
  db.prepare(
    `INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (84532, 'market_summary_sweep', 5000, 5000)`,
  ).run();
}

function schemaOf(db: Db) {
  return db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`).all();
}

function dataOf(db: Db) {
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [name, (db.prepare(`SELECT * FROM "${name}"`).all() as object[]).map((r) => JSON.stringify(r)).sort()]),
  );
}

describe('migration order: the live database against a new one', () => {
  it('runs 0152 to 0156 after 0159 and 0160 on the live database', () => {
    expect(late.slice(0, 5).map(number)).toEqual([152, 153, 154, 155, 156]);
    expect(late.length + liveFirst.length).toBe(files.length);
  });

  it('ends in the same schema and data in both orders', () => {
    const numbered = createSqliteD1(before.map(sql)).db;
    const live = createSqliteD1(before.map(sql)).db;
    seed(numbered);
    seed(live);
    for (const f of after) numbered.exec(sql(f));
    for (const f of [...liveFirst.filter((x) => !before.includes(x)), ...late]) live.exec(sql(f));

    expect(schemaOf(live)).toEqual(schemaOf(numbered));
    expect(dataOf(live)).toEqual(dataOf(numbered));
    // The comparison saw real rows: the old order is gone, the current one kept.
    expect(live.prepare('SELECT order_hash FROM signed_offers').all().map((r) => (r as { order_hash: string }).order_hash)).toEqual(['0xcurrent']);
  });
});
