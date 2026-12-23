#!/usr/bin/env node
/**
 * One-time setup for the backup watcher and its ledger (#1469, #1473; design:
 * docs/DesignsAndPlans/BackupSecurityDesign.md §5 and §9).
 *
 * Runs LOCALLY, on the owner's workstation, with the account master key from
 * the environment or the repo `.env` (BACKBLAZE_MASTER_KEY_ID +
 * BACKBLAZE_MASTER_APP_KEY), and
 * with `gh` signed in as an account that can set this repository's secrets.
 * Idempotent; each step says what it found:
 *
 *   1. Checks `gh` can set secrets here, BEFORE anything is created: B2 shows
 *      a new key's secret exactly once, so a key created when its secret
 *      cannot then be stored would have to be revoked and made again.
 *   2. Creates the ledger bucket, private, with Object Lock enabled. B2 allows
 *      Object Lock only at creation, so an existing bucket without it is
 *      refused, never reused.
 *   3. Creates two keys, each confined to one bucket:
 *        - the watcher's own archive read key (listBuckets, listFiles,
 *          readFiles on the archive bucket), apart from the Worker's;
 *        - the ledger key (listBuckets, listFiles, readFiles, writeFiles,
 *          readFileRetentions, writeFileRetentions on the ledger bucket), with
 *          no deleteFiles and no bypassGovernance.
 *   4. Stores each in the `main-only` environment through `gh secret set
 *      --env main-only`, reading the value from stdin. Only jobs running on
 *      main can read that environment, so the four values never stand at
 *      repository level (ProjectProcedures §7.7). No value is printed, so no
 *      key reaches a terminal scrollback or a shell history.
 *
 * A new key is ADDED beside any older one and never replaces it here: the old
 * key keeps working until the owner revokes it, after a run with the new one
 * has passed. Each new key's name ends with the UTC time it was made, which is
 * how the owner tells the two apart in the list `npm run backup:keys` prints. If a new key cannot be
 * stored whole, it is revoked and a half-replaced pair removed, so the
 * workflow never signs in with one key's id and another key's secret; a pair
 * the failed run did not change is left working.
 *
 * When the environment already holds both secrets and the key exists, nothing
 * is made. `--new-keys` makes a new pair of keys anyway (a rotation).
 *
 *   node scripts/setup-backup-ledger.mjs [--repo owner/name] [--new-keys]
 */

import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { authorize, call, isMasterKey, keyScopeDrift, listKeys } from './lib/b2-native.mjs';
import { masterPair } from './lib/env-file.mjs';
import { datedKeyName, isKeyOf, needsNewKey, pairChanged, secretLines } from './lib/ledger-setup.mjs';
import { ARCHIVE_KEY_SCOPE, LEDGER_KEY_SCOPE } from './backup-ledger.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

const ARCHIVE_BUCKET = process.env.ARCHIVE_BUCKET || 'vaipakam-offchain-data-warm';
const LEDGER_BUCKET = process.env.LEDGER_BUCKET || 'vaipakam-offchain-backup-ledger';
const ARCHIVE_KEY_NAME = 'vaipakam-backup-watcher-archive-read';
const LEDGER_KEY_NAME = 'vaipakam-backup-watcher-ledger';
/** The environment the watcher's job names (.github/workflows/backup-ledger.yml). */
const ENVIRONMENT = 'main-only';

/** Each key gets exactly its allowlist; the watcher refuses anything wider. */
const KEYS = [
  { name: ARCHIVE_KEY_NAME, bucket: ARCHIVE_BUCKET, caps: ARCHIVE_KEY_SCOPE.allowed, idSecret: 'B2_ARCHIVE_READ_KEY_ID', keySecret: 'B2_ARCHIVE_READ_KEY' },
  { name: LEDGER_KEY_NAME, bucket: LEDGER_BUCKET, caps: LEDGER_KEY_SCOPE.allowed, idSecret: 'B2_LEDGER_KEY_ID', keySecret: 'B2_LEDGER_KEY' },
];

function log(msg) {
  console.log(`[setup-backup-ledger] ${msg}`);
}

function fail(msg) {
  console.error(`[setup-backup-ledger] ERROR: ${msg}`);
  process.exit(1);
}

function gh(args, input) {
  const r = spawnSync('gh', args, { input, encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  if (r.error) fail(`could not run gh: ${r.error.message}`);
  return r;
}

async function bucketByName(auth, bucketName) {
  const data = await call(auth, 'b2_list_buckets', { accountId: auth.accountId, bucketName });
  return (data.buckets ?? [])[0] ?? null;
}

async function main() {
  const repoArg = process.argv.indexOf('--repo');
  const repo = repoArg > 0 ? process.argv[repoArg + 1] : 'vaipakam/vaipakam';

  const forced = process.argv.includes('--new-keys');
  const at = ['--repo', repo, '--env', ENVIRONMENT];

  // 1. gh first, so no key is created that cannot be stored.
  const probe = gh(['secret', 'list', ...at]);
  if (probe.status !== 0) {
    fail(`gh cannot list the secrets of the ${ENVIRONMENT} environment of ${repo} (${probe.stderr.trim().slice(0, 200)}). Sign in with an account that administers the repository, then run this again.`);
  }
  const stored = secretLines(probe.stdout);

  const pair = masterPair(resolve(REPO_ROOT, '.env'));
  if (!pair) {
    fail('BACKBLAZE_MASTER_KEY_ID and BACKBLAZE_MASTER_APP_KEY must both be set, in the environment or in the repo .env; creating a bucket and keys needs the master key.');
  }
  const auth = await authorize(...pair);
  if (!isMasterKey(auth)) {
    fail('the key in BACKBLAZE_MASTER_* is not the account master key (it lacks writeKeys or is confined to a bucket).');
  }

  const archive = await bucketByName(auth, ARCHIVE_BUCKET);
  if (!archive) fail(`the archive bucket ${ARCHIVE_BUCKET} does not exist`);

  // 2. The ledger bucket, locked from birth.
  let ledger = await bucketByName(auth, LEDGER_BUCKET);
  if (ledger) {
    const lock = ledger.fileLockConfiguration;
    if (!lock?.isClientAuthorizedToRead || lock.value?.isFileLockEnabled !== true) {
      fail(`${LEDGER_BUCKET} exists without Object Lock. B2 enables it only at creation, so this bucket cannot be the ledger; delete it or choose another name (LEDGER_BUCKET, and the same name in .github/workflows/backup-ledger.yml).`);
    }
    if (ledger.bucketType !== 'allPrivate') fail(`${LEDGER_BUCKET} is ${ledger.bucketType}, not allPrivate`);
    log(`ledger bucket ${LEDGER_BUCKET} exists, private, with Object Lock. Reusing.`);
  } else {
    ledger = await call(auth, 'b2_create_bucket', { accountId: auth.accountId, bucketName: LEDGER_BUCKET, bucketType: 'allPrivate', fileLockEnabled: true });
    log(`created ledger bucket ${LEDGER_BUCKET}, private, with Object Lock.`);
  }
  const bucketIds = { [ARCHIVE_BUCKET]: archive.bucketId, [LEDGER_BUCKET]: ledger.bucketId };

  // 3 and 4. The keys, each stored as it is made.
  const now = new Date();
  // Only a key this run replaced is named for revocation: this run stored its
  // successor, so the stored pair is known not to be the older one.
  const older = [];
  const inUse = [];
  let made = 0;
  for (const k of KEYS) {
    const existing = (await listKeys(auth)).filter((key) => isKeyOf(k.name, key.keyName));
    const idStored = stored.has(k.idSecret);
    const secretStored = stored.has(k.keySecret);
    if (!needsNewKey({ idStored, secretStored, existing, forced })) {
      for (const key of existing) {
        const drift = keyScopeDrift(key, { bucketId: bucketIds[k.bucket], capabilities: k.caps });
        if (drift.length > 0) {
          fail(`key ${key.keyName} exists with a different scope (${drift.join('; ')}). Run this again with --new-keys, then revoke that key: npm run backup:keys -- --revoke ${key.applicationKeyId} --name ${key.keyName}`);
        }
      }
      log(`key ${k.name} exists with the expected scope, and ${ENVIRONMENT} holds ${k.idSecret} and ${k.keySecret}. Nothing to make.`);
      if (existing.length > 1) {
        // The stored id cannot be read back, and the newest key need not be
        // the stored one: a creation whose answer was lost leaves a newer,
        // unused key. So nothing is named for revocation here.
        log(`  ${existing.length} keys exist for this purpose, and GitHub cannot say which one is stored:`);
        for (const key of existing) log(`    ${key.keyName} (${key.applicationKeyId})`);
        log('  The run that stored one named it with "keep". If you have that name and a "Backup ledger" run made after it is green, revoke the others. If not, revoke none: run this again with --new-keys, which stores a new key and then names the others.');
      }
      continue;
    }
    const keyName = datedKeyName(k.name, now);
    const key = await call(auth, 'b2_create_key', { accountId: auth.accountId, keyName, capabilities: k.caps, bucketIds: [bucketIds[k.bucket]] });
    for (const [name, value] of [[k.idSecret, key.applicationKeyId], [k.keySecret, key.applicationKey]]) {
      const set = gh(['secret', 'set', name, ...at], value);
      if (set.status !== 0) await undo(auth, k, key, at, stored, `could not store ${name} (${set.stderr.trim().slice(0, 200)})`);
    }
    made += 1;
    older.push(...existing);
    inUse.push(keyName);
    log(`created key ${keyName} and stored ${k.idSecret} and ${k.keySecret} in the ${ENVIRONMENT} environment of ${repo}.`);
  }

  if (made === 0) return;
  log('');
  log('NEXT, in this order:');
  log('  1. On GitHub: Actions, "Backup ledger", Run workflow, on main. Wait until it is green.');
  log('  2. Only then, delete any copies of these four names under Settings, Secrets and variables, Actions, "Repository secrets":');
  log(`     ${KEYS.flatMap((k) => [k.idSecret, k.keySecret]).join(', ')}`);
  if (older.length > 0) {
    log('  3. Then REVOKE the older keys, one command each. The B2 web page may not list every key, so use these:');
    for (const key of older) log(`     npm run backup:keys -- --revoke ${key.applicationKeyId} --name ${key.keyName}`);
    log('     Keep every other key. This run made and stored:');
    for (const name of inUse) log(`     keep    ${name}`);
  }
}

/**
 * A key that could not be stored whole: revoke it, and clear its two names if
 * either was replaced, so the environment never holds one key's id with
 * another key's secret. A pair the failed run never changed still works, and
 * is left alone.
 */
async function undo(auth, k, key, at, before, why) {
  const names = [k.idSecret, k.keySecret];
  const done = [];
  const byHand = [];
  const after = gh(['secret', 'list', ...at]);
  if (after.status !== 0) {
    byHand.push(`look at ${names.join(' and ')} in the ${ENVIRONMENT} environment and delete both if either was updated just now`);
  } else if (pairChanged(names, before, secretLines(after.stdout))) {
    for (const name of names) {
      if (gh(['secret', 'delete', name, ...at]).status === 0) done.push(`${name} was cleared`);
      else if (before.has(name) || name === k.idSecret) byHand.push(`delete ${name} from the ${ENVIRONMENT} environment`);
    }
  } else {
    done.push(`${names.join(' and ')} were not changed`);
  }
  try {
    await call(auth, 'b2_delete_key', { applicationKeyId: key.applicationKeyId });
    done.push('the new key was revoked');
  } catch {
    byHand.push(`revoke the new key: npm run backup:keys -- --revoke ${key.applicationKeyId} --name ${key.keyName}`);
  }
  fail(`${why}. ${done.length > 0 ? `Done: ${done.join('; ')}. ` : ''}${byHand.length > 0 ? `By hand: ${byHand.join('; ')}. ` : ''}Then run this again.`);
}

main().catch((e) => fail(e?.message ?? String(e)));
