/**
 * The two operator scripts moved onto `lib/b2-native.mjs` in #3032, run as
 * an operator runs them, against the in-memory B2 on API version 4 (#3222).
 *
 * Each run is a child process with only `PATH` from the parent environment,
 * so no credential on the machine running the tests can reach it, and the
 * preload replaces `fetch`, so nothing leaves the process.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ARCHIVE_KEY_SCOPE, LEDGER_KEY_SCOPE } from './backup-ledger.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PRELOAD = pathToFileURL(join(HERE, 'test-helpers', 'fake-fetch-preload.mjs')).href;
const DECL = JSON.parse(readFileSync(join(HERE, '..', 'bucket-lifecycle.json'), 'utf8'));
const WARM = DECL.bucket;

function runScript(script, args, { world, env }) {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', PRELOAD, join(HERE, script), ...args], {
    env: { PATH: process.env.PATH, FAKE_B2_WORLD: JSON.stringify(world), ...env },
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

// ── find-archive-baselines ──────────────────────────────────────────────

const READ = ['listBuckets', 'listFiles', 'readFiles'];
const baselineWorld = (key) => ({
  buckets: [{ name: WARM }, { name: 'other' }],
  keys: [key],
  files: [
    { bucket: WARM, name: `manifests-monthly/2026-09/${'a'.repeat(32)}.json` },
    { bucket: WARM, name: `archives-monthly/2026-10/${'b'.repeat(32)}.bin` },
    { bucket: WARM, name: `archives-monthly/2026-00/${'c'.repeat(32)}.bin` },
  ],
});
const readEnv = { B2_READ_ACCESS_KEY_ID: 'reader', B2_READ_SECRET_ACCESS_KEY: 's' };

test('the baseline finder reads the earliest real period with a read key scoped to the bucket', () => {
  const r = runScript('find-archive-baselines.mjs', [], { world: baselineWorld({ id: 'reader', bucket: WARM, capabilities: READ }), env: readEnv });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ARCHIVE_FIRST_MONTHLY: '2026-09'/);
  assert.match(r.out, /periods: {2}NONE/);
});

test('the baseline finder refuses a key wider than the one bucket, or with more authority', () => {
  for (const [key, why] of [
    [{ id: 'reader', bucket: null, capabilities: READ }, /may reach every bucket/],
    [{ id: 'reader', buckets: [WARM, 'other'], capabilities: READ }, /confined to 2 buckets/],
    [{ id: 'reader', bucket: 'other', capabilities: READ }, /scoped to other/],
    [{ id: 'reader', bucket: WARM, capabilities: [...READ, 'deleteFiles'] }, /must not have: deleteFiles/],
    [{ id: 'reader', bucket: WARM, capabilities: READ, namePrefix: 'archives-monthly/' }, /name prefix/],
  ]) {
    const r = runScript('find-archive-baselines.mjs', [], { world: baselineWorld(key), env: readEnv });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, why);
  }
});

// ── apply-bucket-lifecycle ──────────────────────────────────────────────

const lifecycleWorld = (key, rules) => ({ buckets: [{ name: WARM, lifecycleRules: rules }], keys: [key] });
const keyEnv = { BACKBLAZE_KEY_ID: 'k', BACKBLAZE_APP_KEY: 's' };
const drifted = DECL.rules.map((r) => ({ ...r, daysFromHidingToDeleting: 1 }));

test('the lifecycle check reports a match and a drift with the read key', () => {
  const read = { id: 'k', bucket: WARM, capabilities: READ };
  const same = runScript('apply-bucket-lifecycle.mjs', ['--check'], { world: lifecycleWorld(read, DECL.rules), env: keyEnv });
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /MATCH/);
  const drift = runScript('apply-bucket-lifecycle.mjs', ['--check'], { world: lifecycleWorld(read, drifted), env: keyEnv });
  assert.equal(drift.code, 1, drift.out);
  assert.match(drift.out, /DRIFT/);
});

test('apply writes the declaration and verifies it by reading it back', () => {
  const writer = { id: 'k', bucket: WARM, capabilities: ['listBuckets', 'writeBuckets'] };
  const r = runScript('apply-bucket-lifecycle.mjs', ['--apply'], { world: lifecycleWorld(writer, drifted), env: keyEnv });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /applied and verified by readback/);
});

test('the lifecycle tool refuses the master key', () => {
  const master = { id: 'k', bucket: null, capabilities: ['listBuckets', 'writeBuckets', 'writeKeys', 'deleteBuckets'] };
  const r = runScript('apply-bucket-lifecycle.mjs', ['--check'], { world: lifecycleWorld(master, DECL.rules), env: keyEnv });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /looks like the MASTER key/);
});

// ── b2-keys ─────────────────────────────────────────────────────────────

const MASTER = { id: 'master', bucket: null, capabilities: ['listBuckets', 'listKeys', 'writeKeys', 'deleteKeys'] };
const accountKeys = [
  { id: 'k1', name: 'watcher', bucket: WARM, capabilities: READ },
  { id: 'k2', name: 'watcher-20261223-114553', bucket: WARM, capabilities: READ },
  { id: 'k3', name: 'uploader', bucket: 'other', capabilities: ['listBuckets', 'writeFiles'] },
  { id: 'k4', name: 'wide', bucket: null, capabilities: READ },
];
const keysWorld = (over = {}) => ({ buckets: [{ name: WARM }, { name: 'other' }], keys: [MASTER, ...accountKeys], ...over });
const masterEnv = { BACKBLAZE_MASTER_KEY_ID: 'master', BACKBLAZE_MASTER_APP_KEY: 'the-secret' };
const b2Keys = (args, world = keysWorld(), env = masterEnv) => runScript('b2-keys.mjs', args, { world, env });

test('the key list names every key on every page, its buckets and rights, and no secret', () => {
  const r = b2Keys([]);
  assert.equal(r.code, 0, r.out);
  for (const k of accountKeys) assert.match(r.out, new RegExp(`^${k.name}\\n  id       ${k.id}$`, 'm'));
  assert.match(r.out, /4 application key\(s\)/);
  assert.match(r.out, /wide\n.*\n  buckets  EVERY bucket/);
  assert.doesNotMatch(r.out, /the-secret/);
});

test('a key is revoked by its id and its name together, and only then', () => {
  for (const [args, why] of [
    [['--revoke', 'k1'], /give both/],
    [['--name', 'watcher'], /give both/],
    [['--revoke', 'k1', '--name', 'watcher-20261223-114553'], /is named watcher, not .* Nothing was revoked/],
    [['--revoke', 'k9', '--name', 'watcher'], /no key on the account has the id k9\. Nothing was revoked/],
    [['--revoke', '--name'], /usage/],
    [['--delete', 'k1'], /usage/],
  ]) {
    const r = b2Keys(args);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, why);
  }
  const ok = b2Keys(['--revoke', 'k1', '--name', 'watcher']);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /Revoked watcher \(k1\)\. It is no longer on the account/);
});

test('the account decides whether a key is gone, not the answer to the revoke', () => {
  const lost = (store) => keysWorld({ faults: [{ path: '/b2_delete_key', status: 500, store }] });
  const gone = b2Keys(['--revoke', 'k1', '--name', 'watcher'], lost(true));
  assert.equal(gone.code, 0, gone.out);
  const kept = b2Keys(['--revoke', 'k1', '--name', 'watcher'], lost(false));
  assert.equal(kept.code, 1, kept.out);
  assert.match(kept.out, /is STILL on the account/);
});

test('the key list refuses any key but the master, and a half pair', () => {
  const narrow = b2Keys([], keysWorld(), { BACKBLAZE_MASTER_KEY_ID: 'k1', BACKBLAZE_MASTER_APP_KEY: 's' });
  assert.equal(narrow.code, 1, narrow.out);
  assert.match(narrow.out, /not the account master key/);
});

// ── setup-backup-ledger, a second run ───────────────────────────────────

test('a second setup run makes nothing and names every key of each purpose', () => {
  // `gh` answers only the listing: any other call is a change, and fails.
  const bin = mkdtempSync(join(tmpdir(), 'fake-gh-'));
  const four = ['B2_ARCHIVE_READ_KEY_ID', 'B2_ARCHIVE_READ_KEY', 'B2_LEDGER_KEY_ID', 'B2_LEDGER_KEY'].map((n) => `${n} 2026-12-23`).join('\\n');
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\n[ "$1 $2" = "secret list" ] || exit 9\nprintf '${four}\\n'\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  const LEDGER = 'vaipakam-offchain-backup-ledger';
  const pair = (base, bucket, capabilities) => [base, `${base}-20261223-114553`].map((name, i) => ({ id: `${bucket}-${i}`, name, bucket, capabilities }));
  // The in-memory B2 has no call that makes a key or a bucket, so an attempt would fail the run.
  const world = {
    buckets: [{ name: WARM }, { name: LEDGER, lock: true }],
    keys: [MASTER, ...pair('vaipakam-backup-watcher-archive-read', WARM, ARCHIVE_KEY_SCOPE.allowed), ...pair('vaipakam-backup-watcher-ledger', LEDGER, LEDGER_KEY_SCOPE.allowed)],
  };
  const r = runScript('setup-backup-ledger.mjs', [], { world, env: { ...masterEnv, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.match(/Nothing to make/g)?.length, 2, r.out);
  assert.equal(r.out.match(/2 keys exist for this purpose/g)?.length, 2, r.out);
  assert.match(r.out, /vaipakam-backup-watcher-ledger-20261223-114553 \(/);
  assert.doesNotMatch(r.out, /NEXT, in this order/);
});
