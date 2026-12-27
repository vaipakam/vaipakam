#!/usr/bin/env node
/**
 * List the account's application keys, and revoke one (#5140).
 *
 *   npm run backup:keys                                    every key: name, id, buckets, rights
 *   npm run backup:keys -- --revoke <key id> --name <key name>
 *
 * WHY A SCRIPT. The keys our setup scripts make are confined to a LIST of
 * buckets, which only API version 4 can state. Backblaze documents that
 * older versions of `b2_list_keys` leave such keys out, so a tool on an
 * older version, a web page included, may not show them. A key nobody can
 * see cannot be revoked in a hurry. This lists through version 4, so it is
 * the list to trust.
 *
 * Runs LOCALLY, on the owner's workstation, with the account master key:
 * BACKBLAZE_MASTER_KEY_ID and BACKBLAZE_MASTER_APP_KEY, from the environment
 * or else from the repo `.env`. It never prints a key's secret; B2 does not
 * return one here either.
 *
 * Revoking takes the id AND the name, both as listed, so a slip in one of
 * them stops the step. A revoked key stops working at once and cannot be
 * brought back. The script lists again afterwards and says whether the key
 * is gone, because an answer lost on the way does not tell.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { authorize, call, listKeys } from './lib/b2-native.mjs';
import { masterPair } from './lib/env-file.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function fail(msg) {
  console.error(`[b2-keys] ERROR: ${msg}`);
  process.exit(1);
}

function options(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = { '--revoke': 'id', '--name': 'name' }[argv[i]];
    const value = argv[i + 1];
    if (!name || out[name] !== undefined || !value || value.startsWith('--')) {
      fail('usage: b2-keys.mjs [--revoke <key id> --name <key name>]');
    }
    out[name] = value;
  }
  if ((out.id === undefined) !== (out.name === undefined)) fail('to revoke a key, give both --revoke <key id> and --name <key name>, as listed');
  return out;
}

async function main() {
  const { id, name } = options(process.argv.slice(2));
  const pair = masterPair(resolve(REPO_ROOT, '.env'));
  if (!pair) fail('BACKBLAZE_MASTER_KEY_ID and BACKBLAZE_MASTER_APP_KEY must both be set, in the environment or in the repo .env; only the master key sees every key.');
  const [keyId, appKey] = pair;
  const auth = await authorize(keyId, appKey);
  const needed = ['listKeys', ...(id ? ['deleteKeys'] : [])].filter((c) => !auth.capabilities.includes(c));
  if (needed.length > 0 || auth.buckets != null) fail(`the key given is not the account master key${needed.length > 0 ? ` (it lacks ${needed.join(', ')})` : ''}`);

  const keys = await listKeys(auth);
  if (id) {
    const key = keys.find((k) => k.applicationKeyId === id);
    if (!key) fail(`no key on the account has the id ${id}. Nothing was revoked.`);
    if (key.keyName !== name) fail(`the key ${id} is named ${key.keyName}, not ${name}. Nothing was revoked.`);
    let answer = null;
    try {
      await call(auth, 'b2_delete_key', { applicationKeyId: id });
    } catch (e) {
      answer = e?.message ?? String(e);
    }
    const left = await listKeys(auth);
    if (left.some((k) => k.applicationKeyId === id)) fail(`${name} (${id}) is STILL on the account${answer ? `: ${answer}` : ''}. Run this again.`);
    console.log(`Revoked ${name} (${id}). It is no longer on the account.`);
    return;
  }

  const buckets = (await call(auth, 'b2_list_buckets', { accountId: auth.accountId })).buckets ?? [];
  const bucketName = (b) => buckets.find((x) => x.bucketId === b)?.bucketName ?? `${b} (no such bucket now)`;
  for (const k of [...keys].sort((a, b) => a.keyName.localeCompare(b.keyName))) {
    console.log(k.keyName);
    console.log(`  id       ${k.applicationKeyId}`);
    console.log(`  buckets  ${k.bucketIds == null ? 'EVERY bucket in the account' : k.bucketIds.map(bucketName).join(', ')}${k.namePrefix ? `, only names starting ${k.namePrefix}` : ''}`);
    console.log(`  may      ${[...(k.capabilities ?? [])].sort().join(', ')}`);
    if (k.expirationTimestamp) console.log(`  expires  ${new Date(k.expirationTimestamp).toISOString()}`);
  }
  console.log(`${keys.length} application key(s). The master key is not among them.`);
}

main().catch((e) => fail(e?.message ?? String(e)));
