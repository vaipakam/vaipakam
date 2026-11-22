// Pins the TypeScript launch list ids (#3824) to the committed list,
// contracts/script/launch/launch-list.json, and checks that every chain's
// "not installed" declaration in the consolidated bundle names rows the list
// carries. The list is the one statement of what a chain is meant to carry
// at launch; an app or Worker reading a stale id set would treat a declared
// row as unknown, or miss a new one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const list = JSON.parse(
  fs.readFileSync(path.resolve(here, '../../../contracts/script/launch/launch-list.json'), 'utf8'),
);
const bundle = JSON.parse(fs.readFileSync(path.resolve(here, '../src/deployments.json'), 'utf8'));

/** The `LAUNCH_LIST_ROW_IDS` array as written in src/deployments.ts. */
function tsIds() {
  const src = fs.readFileSync(path.resolve(here, '../src/deployments.ts'), 'utf8');
  const m = src.match(/export const LAUNCH_LIST_ROW_IDS = \[([^\]]*)\] as const;/);
  assert.ok(m, 'LAUNCH_LIST_ROW_IDS not found in src/deployments.ts');
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

const VALUES = new Set(['on', 'off', 'not-installed']);

test('the list is schema 1 with unique, kebab-case ids and closed values', () => {
  assert.equal(list.schema, 1);
  assert.ok(Array.isArray(list.rows) && list.rows.length > 0, 'the list has no rows');
  const seen = new Set();
  for (const row of list.rows) {
    assert.match(row.id, /^[a-z0-9]+(-[a-z0-9]+)*$/, `row id '${row.id}' is not kebab-case`);
    assert.ok(!seen.has(row.id), `row ${row.id} is listed twice`);
    seen.add(row.id);
    const launch = row.launch ?? {};
    for (const key of Object.keys(launch)) {
      assert.ok(['mainnet', 'testnet', 'chains'].includes(key), `row ${row.id}: unknown key launch.${key}`);
    }
    for (const cls of ['mainnet', 'testnet']) {
      if (cls in launch) assert.ok(VALUES.has(launch[cls]), `row ${row.id}: launch.${cls} = '${launch[cls]}'`);
    }
    for (const [chain, value] of Object.entries(launch.chains ?? {})) {
      assert.match(chain, /^\d+$/, `row ${row.id}: launch.chains key '${chain}' is not a chain id`);
      assert.ok(VALUES.has(value), `row ${row.id}: launch.chains.${chain} = '${value}'`);
    }
  }
});

test('LAUNCH_LIST_ROW_IDS equals the list, in file order', () => {
  assert.deepEqual(tsIds(), list.rows.map((r) => r.id));
});

test('every declaration in the bundle names rows the list carries, once each', () => {
  const ids = new Set(list.rows.map((r) => r.id));
  for (const [chainId, d] of Object.entries(bundle)) {
    if (!('notInstalled' in d)) continue;
    assert.ok(Array.isArray(d.notInstalled), `chain ${chainId}: notInstalled is not an array`);
    assert.equal(new Set(d.notInstalled).size, d.notInstalled.length, `chain ${chainId}: a row is declared twice`);
    for (const id of d.notInstalled) assert.ok(ids.has(id), `chain ${chainId} declares unknown row '${id}'`);
  }
});

test('every recorded network state is open or closed (#3858)', () => {
  const src = fs.readFileSync(path.resolve(here, '../src/deployments.ts'), 'utf8');
  const m = src.match(/export const NETWORK_STATES = \[([^\]]*)\] as const;/);
  assert.ok(m, 'NETWORK_STATES not found in src/deployments.ts');
  const states = [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
  // The same closed set the launch check accepts (NetworkWindDown.recorded).
  assert.deepEqual(states, ['open', 'closed']);
  const deployments = JSON.parse(fs.readFileSync(path.resolve(here, '../src/deployments.json'), 'utf8'));
  for (const [chainId, dep] of Object.entries(deployments)) {
    if (dep.networkState === undefined) continue;
    assert.ok(states.includes(dep.networkState), `chain ${chainId}: networkState '${dep.networkState}' is neither open nor closed`);
  }
});
