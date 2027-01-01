#!/usr/bin/env node
/**
 * Every step a vault owner can take on their protection, their recovery and
 * their positions is either offered by a page of this app or has a written
 * reason why it is not (#5097).
 *
 * These steps are functions of the vault's four protection contracts and of the
 * position token, not of the Diamond, so no other check in the app sees them:
 * a step the contracts gain, or one the app stops offering, would otherwise go
 * unnoticed until an owner needs it.
 *
 * `vault-calls.json` lists each contract's state-changing functions:
 *   "name": "src/pages/Page.tsx"   the file that sends it
 *   "name": { "not": "reason" }    why the app does not
 *
 * The function names come from the compiled ABIs. A function missing from the
 * table fails, a line for a function that is gone fails, and a named file must
 * contain the function's name as a string. That last test is a plain presence
 * test: it proves the page still names the call, not that the button works.
 * The page's own tests do that.
 *
 * Run: node apps/app/scripts/check-vault-calls.mjs (part of `typecheck`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..');
const ABIS = resolve(HERE, '../../../packages/contracts/src/abis');
const table = JSON.parse(readFileSync(resolve(HERE, 'vault-calls.json'), 'utf8'));

const problems = [];
let offered = 0;
for (const [contract, calls] of Object.entries(table)) {
  const abi = JSON.parse(readFileSync(resolve(ABIS, `${contract}.json`), 'utf8'));
  const writes = new Set(
    abi
      .filter((e) => e.type === 'function' && e.stateMutability !== 'view' && e.stateMutability !== 'pure')
      .map((e) => e.name),
  );
  if (writes.size === 0) problems.push(`${contract}: its ABI has no state-changing function; is the file right?`);
  for (const name of writes) {
    if (!(name in calls)) problems.push(`${contract}.${name}: not in vault-calls.json. Name the page that offers it, or say why none does.`);
  }
  for (const [name, entry] of Object.entries(calls)) {
    if (!writes.has(name)) {
      problems.push(`${contract}.${name}: no such state-changing function any more. Remove its line.`);
    } else if (typeof entry !== 'string') {
      if (typeof entry?.not !== 'string' || entry.not.trim() === '') problems.push(`${contract}.${name}: give the reason it is not offered.`);
    } else if (!existsSync(resolve(APP, entry))) {
      problems.push(`${contract}.${name}: ${entry} does not exist.`);
    } else if (!readFileSync(resolve(APP, entry), 'utf8').includes(`'${name}'`)) {
      problems.push(`${contract}.${name}: ${entry} no longer names it.`);
    } else {
      offered += 1;
    }
  }
}

if (problems.length > 0) {
  console.error(`\n[check-vault-calls] FAILED\n\n  ${problems.join('\n  ')}\n`);
  process.exit(1);
}
console.log(`[check-vault-calls] OK — ${offered} vault steps offered, every other one has a reason.`);
