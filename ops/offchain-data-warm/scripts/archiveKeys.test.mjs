/**
 * The checks that come before every other one on an archive: columns named as
 * the database names them, keys in their declared types, a well-formed
 * migration list, and every table whose migration ran. Asked of the nightly
 * and of the restore, which share them.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

import { BORN_OFF_CHAIN_TABLES, RE_DERIVABLE_TABLES, RestoreError, judgeSection, primaryKeyTypes, tableToSql } from '../src/archiveRules.mjs';
import { convertD1 } from './restore-from-archive.mjs';
import { MIGRATIONS, asD1, insert, migrated } from './test-helpers/indexer-schema.mjs';

register('./test-helpers/worker-source-hooks.mjs', import.meta.url);
const { exportArchiveDb } = await import('../src/backup.ts');

const TABLES = [...BORN_OFF_CHAIN_TABLES, ...RE_DERIVABLE_TABLES];
const H = (c) => `0x${c.repeat(64)}`;

/** The archive a database gives, with one row in a table of each key kind. */
async function archived() {
  const db = migrated();
  insert(db, 'user_thresholds', { wallet: '0xaa', chain_id: 84532, warn_hf: 1.5, alert_hf: 1.2, critical_hf: 1.05, created_at: 1, updated_at: 2 });
  insert(db, 'signed_offer_withdrawals', { chain_id: 84532, order_hash: H('1'), withdrawn_at: 5 });
  insert(db, 'service_errors', { service: 'indexer', method: 'GET', route: '/loans/:n', status: 500, reference: '7ZK4M9QX2B', reference_source: 'service', build: 'unstamped', at: 7 });
  const { archive, migrations } = await exportArchiveDb(asD1(db));
  return structuredClone({ version: 1, d1: { archive, migrations } });
}
const tableOf = (a, name) => a.d1.archive.find((t) => t.name === name);
/** Both ends refuse the section, the restore before it writes a file. */
function refused(a, re, why) {
  assert.throws(() => judgeSection(a.d1.archive, { migrations: a.d1.migrations, warn: () => {} }), re, why);
  const out = path.join(mkdtempSync(path.join(tmpdir(), 'keys-')), 'out');
  assert.throws(() => convertD1(a, out), (e) => e instanceof RestoreError && re.test(e.message), why);
}
/** Give a column of `table` another name, in its schema and its rows. */
function rename(table, from, to) {
  table.schema = table.schema.map((c) => (c.name === from ? { ...c, name: to } : c));
  table.rows = table.rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k === from ? to : k, v])));
}
/** Add a column to `table` ahead of the others. */
function prepend(table, name, value) {
  table.schema = [{ ...table.schema[0], name, pk: 0 }, ...table.schema];
  table.rows = table.rows.map((r) => ({ [name]: value, ...r }));
}

test('every archived table’s key is the one its migrations declare, in the same order and types, and every column is named as the checks expect', () => {
  const db = migrated();
  for (const t of TABLES) {
    const info = db.prepare(`PRAGMA table_info(${t})`).all();
    const key = info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => [c.name, c.type]);
    assert.deepEqual(Object.entries(primaryKeyTypes(t) ?? {}), key, t);
    for (const c of info) assert.match(c.name, /^[a-z][a-z0-9_]*$/, `${t}.${c.name}`);
  }
});

test('an archive the nightly writes passes', async () => {
  const a = await archived();
  assert.ok(convertD1(a, mkdtempSync(path.join(tmpdir(), 'keys-'))).length > 0);
});

test('a column named twice, or named other than the database names it, is refused', async () => {
  for (const [t, col] of [['signed_offers', 'public_from'], ['signed_offer_withdrawals', 'order_hash'], ['user_thresholds', 'tg_chat_id'], ['loans', 'status']]) {
    for (const extra of [col, col.toUpperCase(), col[0].toUpperCase() + col.slice(1)]) {
      const a = await archived();
      prepend(tableOf(a, t), extra, 0);
      refused(a, /names a column more than once/, `${t}.${extra}`);
    }
    const a = await archived();
    rename(tableOf(a, t), col, col.toUpperCase());
    refused(a, /which the database names otherwise/, `${t}.${col}`);
  }
  // A table converted by itself is held to the same rule.
  const t = tableOf(await archived(), 'signed_offer_withdrawals');
  prepend(t, 'Order_Hash', H('2'));
  assert.throws(() => tableToSql(t), /names a column more than once/);
});

test('a key is accepted only in its column’s own type', async () => {
  for (const [t, col, values] of [
    ['signed_offer_withdrawals', 'chain_id', ['84532', '084532', 84532.5, -1, null, true, 2 ** 60]],
    ['signed_offer_withdrawals', 'order_hash', [1, null, '\ud800']],
    ['user_thresholds', 'wallet', [170, null]],
    ['service_errors', 'id', ['1', null]],
  ]) {
    for (const v of values) {
      const a = await archived();
      tableOf(a, t).rows[0][col] = v;
      refused(a, new RegExp(`${t} row 0: key column ${col} is not`), `${t}.${col} = ${JSON.stringify(v)}`);
    }
  }
  // Two rows whose keys the database would read as one.
  const a = await archived();
  const w = tableOf(a, 'signed_offer_withdrawals');
  w.rows.push({ ...w.rows[0], chain_id: '84532' });
  w.rowCount = 2;
  refused(a, /signed_offer_withdrawals row 1: key column chain_id/);
});

test('a key in another type is reported by the nightly as the one record at fault', () => {
  const t = (name) => ({ name, schema: [{ name: 'chain_id', pk: 1 }, { name: 'order_hash', pk: 2 }], rowCount: 1, rows: [{ chain_id: '1', order_hash: H('1') }] });
  assert.throws(() => judgeSection([t('signed_offer_withdrawals')]), (e) => e.where === 'signed_offer_withdrawals row 0');
});

test('a stated migration list is names, each once, at both ends', async () => {
  for (const m of [[], ['x'], [1], 'x', {}, [MIGRATIONS[0], MIGRATIONS[0]]]) {
    const a = await archived();
    a.d1.migrations = m;
    refused(a, /not a list of migration names/, JSON.stringify(m));
  }
  // A database whose list is there and empty, or holds something else.
  for (const spoil of ['DELETE FROM d1_migrations', "INSERT INTO d1_migrations (name) VALUES ('not a migration')"]) {
    const db = migrated();
    db.exec(spoil);
    await assert.rejects(exportArchiveDb(asD1(db)), /BACKUP ABORT/);
  }
});

test('every table whose migration ran is there; an archive that states no migrations is warned about', async () => {
  for (const t of BORN_OFF_CHAIN_TABLES) {
    if (t === 'support_tickets') continue; // left out of the long tiers by design
    for (const migrations of [MIGRATIONS, null]) {
      const a = await archived();
      a.d1.archive = a.d1.archive.filter((x) => x.name !== t);
      a.d1.migrations = migrations;
      refused(a, /truncated or hostile/, `${t}, ${migrations === null ? 'no list' : 'all ran'}`);
    }
  }
  const a = await archived();
  a.d1.archive = a.d1.archive.filter((x) => x.name !== 'pre_grace_notify_state');
  const said = [];
  judgeSection(a.d1.archive, { warn: (m) => said.push(m) });
  assert.equal(said.filter((m) => m.includes('pre_grace_notify_state')).length, 1);
});
