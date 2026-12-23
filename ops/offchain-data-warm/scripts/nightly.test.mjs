/**
 * node:test suite for the nightly itself (#1463): the Worker's
 * `runNightlyBackup`, run against stand-ins for D1, R2 and the B2 S3 API,
 * and its uploads then judged by the real backup watcher.
 *
 * The archives are sealed to the COMMITTED recipients, whose private keys are
 * offline, so nothing here decrypts them. What is pinned is what the Worker
 * can be held to without a private key: every tier is sealed on its own,
 * under its own nonce, to the set in force; each manifest describes its own
 * archive; the run's report names no object; and the watcher, reading the
 * bucket the run left, finds nothing to page on.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { register } from 'node:module';

import { PK_SCHEME, parseArchiveHeader } from '../src/archiveFormat.ts';
import { runWatcher } from './backup-ledger.mjs';
import { fakeB2 } from './test-helpers/fake-b2.mjs';
import { primaryKeyTypes } from '../src/archiveRules.mjs';
import { MIGRATIONS, asD1, insert, migrate, migrated } from './test-helpers/indexer-schema.mjs';

register('./test-helpers/worker-source-hooks.mjs', import.meta.url);
const { runNightlyBackup } = await import('../src/backup.ts');
const { default: worker } = await import('../src/index.ts');

const committed = (await import('../backup-recipients/recipients.json', { with: { type: 'json' } })).default;
const sha = (b) => createHash('sha256').update(b).digest('hex');

const before = (n) => MIGRATIONS.filter((m) => m < n);

/** The tables a fully migrated database holds, as far as the nightly asks. */
const LIVE_TABLES = [
  'diag_errors', 'diag_legal_holds', 'diag_legal_hold_audit', 'user_thresholds', 'notify_state', 'pre_grace_notify_state',
  'telegram_links', 'signed_offers', 'support_tickets', 'loan_orphans', 'failed_tx', 'failed_tx_cursor', 'failed_tx_range',
  'service_build_history', 'service_errors', 'service_error_hours', 'signed_offer_withdrawals', 'offers', 'loans',
  'activity_events', 'oracle_snapshot_state', 'indexer_cursor', 'liquidity_confidence',
];

/** Each table's columns after `applied`, or after every migration where those
 *  do not make it: the nightly judges the schema it read (#4944 r5). */
const columnsAt = new Map();
function columnsOf(table, applied) {
  const at = (list) => {
    if (!columnsAt.has(list.length)) columnsAt.set(list.length, migrated(list));
    return columnsAt.get(list.length).prepare(`PRAGMA table_info(${table})`).all().map((r) => ({ ...r }));
  };
  const then = at(applied ?? MIGRATIONS);
  return then.length > 0 ? then : at(MIGRATIONS);
}

/** The tables whose columns a statement reads. */
const describedBy = (sql) => [...sql.matchAll(/pragma_table_info\('(\w+)'\)/g)].map((m) => m[1]);

/**
 * D1 holding `tables` (name to rows). The rows are stand-ins, not ones a
 * writer stores, so what they are judged to be is not what these tests ask. `applied` is the
 * migration list (null: the database has none).
 * `betweenReads` runs after every round trip that is not the last word: what
 * another writer may do between two of the nightly's reads. Statements in one
 * `batch` see one state, as D1's transaction gives them. `reads` records each
 * round trip's tables.
 */
function fakeD1(tables, { applied = MIGRATIONS, betweenReads = () => {}, fail = () => false } = {}) {
  const reads = [];
  const statements = [];
  if (applied !== null) tables = Object.assign(tables, { d1_migrations: applied.map((name, i) => ({ id: i + 1, name })) });
  const answer = (sql) => {
    if (/FROM sqlite_master/.test(sql)) return { results: Object.keys(tables).map((name) => ({ name })) };
    // The columns of a whole group come back in one statement.
    const described = describedBy(sql);
    if (described.length > 0) {
      // D1 joins at most five queries in one statement; local SQLite takes 500.
      if (described.length > 5) throw new Error('D1_ERROR: too many terms in compound SELECT');
      const there = described.filter((t) => Object.hasOwn(tables, t));
      return { results: there.flatMap((t) => columnsOf(t, applied).map((c) => ({ tbl: t, ...c }))) };
    }
    const table = /FROM (\w+)/.exec(sql)[1];
    if (fail(table)) throw new Error('D1_ERROR: storage fault');
    if (!Object.hasOwn(tables, table)) throw new Error(`D1_ERROR: no such table: ${table}`);
    if (table === 'd1_migrations') return { results: structuredClone(tables[table]) };
    return { results: tables[table].map((row) => Object.fromEntries(columnsOf(table, applied).map((c) => [c.name, row[c.name] ?? keyDefault(table, c.name)]))) };
  };
  const trip = (sqls) => {
    reads.push([...new Set(sqls.flatMap((s) => (describedBy(s).length > 0 ? describedBy(s) : [/FROM (\w+)/.exec(s)[1]])))]);
    statements.push(...sqls);
    const out = sqls.map(answer);
    betweenReads(tables);
    return out;
  };
  return {
    reads,
    statements,
    prepare(sql) {
      return { sql, bind: () => this.prepare(sql), all: async () => trip([sql])[0], first: async () => trip([sql])[0].results[0] ?? null };
    },
    batch: async (stmts) => trip(stmts.map((s) => s.sql)),
  };
}
/** A key the row does not give, in the key's own type, so a restore takes it. */
const keyDefault = (table, column) => ({ INTEGER: 1, TEXT: 'k' })[primaryKeyTypes(table)?.[column]] ?? null;
/** One row in each table the nightly asks for, support_tickets included. */
const oneRowEach = () => Object.fromEntries(LIVE_TABLES.map((t) => [t, [{ id: `${t}-1` }]]));
const r2 = { list: async () => ({ objects: [], truncated: false }), get: async () => null };

/** Run the nightly at `at`, capturing every PUT it makes. */
async function nightlyAt(at, d1 = fakeD1(oneRowEach()), vault = r2) {
  const puts = [];
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  globalThis.fetch = async (url, init) => {
    puts.push({ key: decodeURI(new URL(url).pathname.split('/').slice(2).join('/')), body: Buffer.from(init.body) });
    return new Response('', { status: 200 });
  };
  Date.now = () => at;
  try {
    const out = await runNightlyBackup(
      { DB_ARCHIVE: d1, R2_LEGAL_VAULT: vault },
      { endpoint: 's3.us-west-004.backblazeb2.com', bucket: 'vaipakam-offchain-data-warm', region: 'us-west-004', accessKeyId: 'k', secretAccessKey: 's' },
    );
    return { out, puts };
  } finally {
    globalThis.fetch = realFetch;
    Date.now = realNow;
  }
}

const JAN1 = Date.UTC(2027, 0, 1, 3, 17);

test('on 1 January each tier is sealed on its own, to the set in force, under its own nonce', async () => {
  const { out, puts } = await nightlyAt(JAN1);
  const archives = puts.filter((p) => p.key.endsWith('.bin'));
  assert.deepEqual(archives.map((p) => p.key.split('/').slice(0, 2).join('/')), ['archives/2027-01-01', 'archives-monthly/2027-01', 'archives-yearly/2027']);
  const nonces = archives.map((p) => p.key.split('/')[2]);
  assert.equal(new Set(nonces).size, 3, 'one nonce per archive');
  assert.equal(new Set(archives.map((p) => sha(p.body))).size, 3, 'three unrelated ciphertexts');
  const set = committed.sets.at(-1).recipients.map((r) => r.fingerprint).sort();
  for (const a of archives) {
    const h = parseArchiveHeader(a.body);
    assert.equal(h.ok, true, h.reason);
    assert.equal(h.header.createdAt, new Date(JAN1).toISOString());
    assert.deepEqual(h.header.recipients.map((r) => r.fingerprint).sort(), set);
    const manifest = JSON.parse(puts.find((p) => p.key === a.key.replace('archives', 'manifests').replace('.bin', '.json')).body);
    assert.deepEqual(manifest.archive, { sha256: sha(a.body), byteLength: a.body.length, encryption: PK_SCHEME, recipientSet: committed.sets.at(-1).set });
  }
  // The long tiers leave support tickets out, so their manifests list one table fewer.
  const tables = (k) => JSON.parse(puts.find((p) => p.key.startsWith(k)).body).d1.archive.map((t) => t.table);
  assert.ok(tables('manifests/').includes('support_tickets'));
  assert.ok(!tables('manifests-monthly/').includes('support_tickets'));
  assert.ok(!tables('manifests-yearly/').includes('support_tickets'));
  // The report names tiers, periods, sizes and digests, never an object.
  assert.deepEqual(out.archives.map((a) => [a.tier, a.period]), [['daily', '2027-01-01'], ['monthly', '2027-01'], ['yearly', '2027']]);
  assert.ok(!JSON.stringify(out).includes(nonces[0]));
});

test('an ordinary night writes the daily alone', async () => {
  const { out, puts } = await nightlyAt(Date.UTC(2027, 0, 9, 3, 17));
  assert.deepEqual(puts.map((p) => p.key.split('/')[0]), ['archives', 'manifests']);
  assert.equal(out.archives.length, 1);
});

test('the watcher, reading the bucket a night left, records it in the new format and pages nothing', async () => {
  const at = JAN1;
  const { puts } = await nightlyAt(at);
  const b2 = fakeB2({ now: at + 3_600_000 })
    .bucket('vaipakam-offchain-data-warm')
    .bucket('vaipakam-offchain-backup-ledger', { lock: true })
    .key('reader', { bucket: 'vaipakam-offchain-data-warm', capabilities: ['listBuckets', 'listFiles', 'readFiles'] })
    .key('ledger', { bucket: 'vaipakam-offchain-backup-ledger', capabilities: ['listFiles', 'readFiles', 'writeFiles', 'readFileRetentions', 'writeFileRetentions'] });
  puts.forEach((p, i) => b2.put('vaipakam-offchain-data-warm', p.key, p.body, at + 60_000 + i * 1000));
  const r = await runWatcher({
    env: { B2_ARCHIVE_READ_KEY_ID: 'reader', B2_ARCHIVE_READ_KEY: 's', B2_LEDGER_KEY_ID: 'ledger', B2_LEDGER_KEY: 's' },
    now: at + 3_600_000,
    fetchImpl: b2.fetch,
    sleep: async () => {},
  });
  assert.deepEqual(r.live, []);
  assert.equal(r.written.length, 3);
  for (const e of r.written) {
    assert.equal(e.format, 'pk-rsa-oaep-256-a256gcm');
    assert.equal(e.header, 'ok');
    assert.equal(e.check, 'match');
  }
});

/** The archive's row counts by table, from the daily manifest. */
const manifestCounts = (puts) =>
  Object.fromEntries(
    JSON.parse(puts.find((p) => p.key.startsWith('manifests/')).body).d1.archive.map((t) => [t.table, t.rowCount]),
  );
const NIGHT = Date.UTC(2027, 0, 9, 3, 17);

test('a withdrawal that lands during the nightly never leaves its order and its record in one archive (#4944 r3)', async () => {
  // The route's one batch: record the withdrawal, drop the order. It lands at
  // each point between two reads in turn, so every interleaving is tried.
  const trips = (await (async () => { const d = fakeD1(oneRowEach()); await nightlyAt(NIGHT, d); return d; })()).reads.length;
  for (let at = 0; at < trips; at++) {
    const tables = { ...oneRowEach(), signed_offers: [{ id: 'order' }], signed_offer_withdrawals: [] };
    let trip = 0;
    const d1 = fakeD1(tables, {
      betweenReads: (t) => {
        if (trip++ !== at) return;
        t.signed_offers = [];
        t.signed_offer_withdrawals = [{ id: 'order' }];
      },
    });
    const n = manifestCounts((await nightlyAt(NIGHT, d1)).puts);
    assert.equal(n.signed_offers + n.signed_offer_withdrawals, 1, `withdrawn after read ${at}`);
  }
});

test('a service error that lands during the nightly is archived with its hour’s count, or neither is', async () => {
  const trips = (await (async () => { const d = fakeD1(oneRowEach()); await nightlyAt(NIGHT, d); return d; })()).reads.length;
  for (let at = 0; at < trips; at++) {
    let trip = 0;
    const d1 = fakeD1({ ...oneRowEach(), service_errors: [], service_error_hours: [] }, {
      betweenReads: (t) => {
        if (trip++ !== at) return;
        t.service_errors = [{ id: 1 }];
        t.service_error_hours = [{ failures: 1 }];
      },
    });
    const n = manifestCounts((await nightlyAt(NIGHT, d1)).puts);
    assert.equal(n.service_errors, n.service_error_hours, `after read ${at}`);
  }
});

test('tables whose rows depend on each other are read together, and every table once', async () => {
  const d1 = fakeD1(oneRowEach());
  const { puts } = await nightlyAt(NIGHT, d1);
  const together = d1.reads.filter((r) => r.length > 1).map((r) => [...r].sort().join());
  assert.deepEqual(together.sort(), [
    'diag_legal_hold_audit,diag_legal_holds',
    'failed_tx,failed_tx_cursor,failed_tx_range',
    'notify_state,pre_grace_notify_state,user_thresholds',
    'service_error_hours,service_errors',
    'signed_offer_withdrawals,signed_offers',
  ]);
  assert.deepEqual(Object.keys(manifestCounts(puts)).sort(), [...LIVE_TABLES].sort());
});

test('a table whose migration has not run is left out, and the rest of its group is still read', async () => {
  const { signed_offer_withdrawals: _w, failed_tx: _f, ...tables } = oneRowEach();
  const n = manifestCounts((await nightlyAt(NIGHT, fakeD1(tables, { applied: before('0123') }))).puts);
  assert.equal(n.signed_offers, 1);
  assert.equal(n.failed_tx_cursor, 1);
  assert.equal(n.failed_tx_range, 1);
  assert.ok(!('signed_offer_withdrawals' in n) && !('failed_tx' in n));
});

test('a lost table or a failed read of the record aborts the nightly; a re-derivable one is skipped', async () => {
  const { signed_offer_withdrawals: _w, ...lost } = oneRowEach();
  await assert.rejects(nightlyAt(NIGHT, fakeD1(lost)), /signed_offer_withdrawals is missing on a post-migration DB/);
  const { signed_offers: _s, ...noBook } = oneRowEach();
  await assert.rejects(nightlyAt(NIGHT, fakeD1(noBook)), /required tables missing.*signed_offers/);
  await assert.rejects(
    nightlyAt(NIGHT, fakeD1(oneRowEach(), { fail: (t) => t === 'notify_state' })),
    /export of vaipakam-warm.user_thresholds, notify_state, pre_grace_notify_state failed/,
  );
  const n = manifestCounts((await nightlyAt(NIGHT, fakeD1(oneRowEach(), { fail: (t) => t === 'loans' }))).puts);
  assert.ok(!('loans' in n) && n.offers === 1);
});

test('no migration state it cannot read lets a missing table pass as one not made yet (#4944 r4)', async () => {
  // One missing table for each gate, with the list unreadable, then gone.
  const gated = ['support_tickets', 'loan_orphans', 'failed_tx', 'service_build_history', 'service_errors', 'signed_offer_withdrawals'];
  for (const t of gated) {
    const without = () => Object.fromEntries(Object.entries(oneRowEach()).filter(([k]) => k !== t));
    for (const [d1, why] of [
      [fakeD1(without(), { fail: (x) => x === 'd1_migrations' }), /migration list of vaipakam-warm could not be read/],
      [fakeD1(without(), { applied: null }), new RegExp(`${t} is missing, and there is no migration list`)],
      [fakeD1(without()), new RegExp(`${t} is missing on a post-migration DB`)],
    ]) {
      let wrote = false;
      await assert.rejects(nightlyAt(NIGHT, d1).then((r) => { wrote = r.puts.length > 0; }), why);
      assert.equal(wrote, false, 'no archive and no manifest');
    }
  }
  // Every table there and the list unreadable: still a failed read.
  await assert.rejects(nightlyAt(NIGHT, fakeD1(oneRowEach(), { fail: (x) => x === 'd1_migrations' })), /could not be read/);
});

test('a read that answers without rows, or a migration landing part-way, aborts (#4944 r4)', async () => {
  const d1 = fakeD1(oneRowEach());
  const noAnswer = { ...d1, prepare: (sql) => d1.prepare(sql), batch: async (st) => (await d1.batch(st)).map((r, i) => (i === 1 ? {} : r)) };
  await assert.rejects(nightlyAt(NIGHT, noAnswer), /the rows of \w+ gave no answer/);
  let trip = 0;
  const moving = fakeD1(oneRowEach(), {
    applied: before('0165'),
    betweenReads: (t) => { if (trip++ === 4) t.d1_migrations.push({ id: 999, name: MIGRATIONS.at(-1) }); },
  });
  await assert.rejects(nightlyAt(NIGHT, moving), /a migration ran during the backup/);
});

test('a legal document that is listed and cannot be read aborts, never left out in silence (#4944 r4)', async () => {
  const listed = { list: async () => ({ objects: [{ key: 'legal-holds/x.pdf' }], truncated: false }), get: async () => null };
  await assert.rejects(nightlyAt(NIGHT, fakeD1(oneRowEach()), listed), /legal-holds\/x.pdf is listed but could not be read/);
  const cut = { list: async () => ({ objects: [], truncated: true }), get: async () => null };
  await assert.rejects(nightlyAt(NIGHT, fakeD1(oneRowEach()), cut), /list stopped part-way/);
});

// ── The nightly judges by the restore's own rules (#4944 r5) ──────────

const user = (wallet, over = {}) => ({ wallet, chain_id: 84532, warn_hf: 1.5, alert_hf: 1.2, critical_hf: 1.05, created_at: 1, updated_at: 2, ...over });

test('with an upgrade part-way through, nothing is published and the report says why (#4944 r5)', async () => {
  const db = migrated(before('0161'));
  insert(db, 'user_thresholds', user('0xaa'));
  const night = async () => {
    const puts = [];
    await nightlyAt(NIGHT, asD1(db)).then((r) => puts.push(...r.puts));
    return puts;
  };
  assert.equal((await night()).length, 2);
  for (const m of MIGRATIONS.filter((x) => x >= '0161')) {
    migrate(db, m);
    if (m < '0165') await assert.rejects(night(), /migrations are only partly applied.*Nothing was written tonight.*min_term_days/, m);
    else assert.equal((await night()).length, 2, m);
  }
});

test('a record the restore would refuse is archived and reported, named without its contents (#4944 r5)', async () => {
  const bad = {
    'user_thresholds row 1': (db) => { insert(db, 'user_thresholds', user('0xaa')); insert(db, 'user_thresholds', user('0xsecret', { tg_chat_id: new Uint8Array([1]) })); },
    'signed_offer_withdrawals row 0': (db) => insert(db, 'signed_offer_withdrawals', { chain_id: 1, order_hash: '0xSECRET', withdrawn_at: 5 }),
    'the legal hold records (1 of them)': (db) => insert(db, 'diag_legal_hold_audit', { at: 1, action: 'lift', wallet_hash: 'secret', admin_wallet: `0x${'a'.repeat(40)}`, detail: null }),
  };
  for (const [where, spoil] of Object.entries(bad)) {
    const db = migrated();
    spoil(db);
    const { out, puts } = await nightlyAt(NIGHT, asD1(db));
    assert.equal(out.refusedRecord, where);
    assert.doesNotMatch(JSON.stringify(out), /secret/i);
    assert.equal(puts.length, 2);
  }
  const doc = { list: async () => ({ objects: [{ key: 'legal-holds/x.pdf' }], truncated: false }), get: async () => ({ arrayBuffer: async () => new ArrayBuffer(4) }) };
  assert.equal((await nightlyAt(NIGHT, asD1(migrated()), doc)).out.refusedRecord, 'legal document legal-holds/x.pdf');
  assert.equal((await nightlyAt(NIGHT, asD1(migrated()))).out.refusedRecord, null);
});

test('a re-derivable table the restore would refuse is left out, so it cannot stop the rest (#4944 r5)', async () => {
  const db = migrated();
  insert(db, 'user_thresholds', user('0xaa'));
  insert(db, 'indexer_cursor', { chain_id: 1, kind: new Uint8Array([1]), last_block: 1, updated_at: 1 });
  const { out, puts } = await nightlyAt(NIGHT, asD1(db));
  const n = manifestCounts(puts);
  assert.ok(!('indexer_cursor' in n));
  assert.equal(n.user_thresholds, 1);
  assert.equal(out.refusedRecord, null);
});

// ── The free plan's budget (#4944 r7) ─────────────────────────────────

/** Run the whole scheduled night, report included, counting what it spends. */
async function wholeNight(tables, at) {
  const d1 = fakeD1(tables);
  const sent = [];
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: init.body });
    return new Response('{}', { status: 200 });
  };
  Date.now = () => at;
  const pending = [];
  try {
    await worker.scheduled({}, {
      DB_ARCHIVE: d1, R2_LEGAL_VAULT: r2, B2_ENDPOINT: 's3.us-west-004.backblazeb2.com', B2_BUCKET: 'b',
      B2_WRITE_ACCESS_KEY_ID: 'k', B2_WRITE_SECRET_ACCESS_KEY: 's', TG_OPS_BOT_TOKEN: 't', TG_OPS_CHAT_ID: '1',
    }, { waitUntil: (p) => pending.push(p) });
    await Promise.all(pending);
  } finally {
    globalThis.fetch = realFetch;
    Date.now = realNow;
  }
  const report = sent.filter((s) => s.url.includes('telegram')).map((s) => JSON.parse(s.body).text).join('\n');
  return { d1, sent, report };
}

test('the whole night, with every table there and all three tiers due, stays inside the free plan’s 50 statements and 50 requests (#4944 r7)', async () => {
  const tickets = [{ id: '1', status: 'open' }, { id: '2', status: 'closed' }, { id: '3', status: 'open' }];
  const { d1, sent, report } = await wholeNight({ ...oneRowEach(), support_tickets: tickets }, JAN1);
  assert.match(report, /open support tickets: 2\n/);
  assert.equal(d1.statements.length, 43, 'each statement of a batch counts');
  assert.ok(sent.length <= 50, `${sent.length} requests`);
});

test('the stand-in refuses a sixth table in one group, as D1 does, so the tests above catch a group that grew too large', async () => {
  const columns = (n) => LIVE_TABLES.slice(0, n).map((t) => `SELECT * FROM pragma_table_info('${t}')`).join(' UNION ALL ');
  const d1 = fakeD1(oneRowEach());
  await d1.prepare(columns(5)).all();
  await assert.rejects(d1.prepare(columns(6)).all(), /too many terms in compound SELECT/);
});
