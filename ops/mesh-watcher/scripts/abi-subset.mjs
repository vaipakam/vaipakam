#!/usr/bin/env node
/**
 * The mesh watcher's ABI subset: the compiled facet ABIs, cut down to the
 * views this Worker reads.
 *
 * WHY. `src/abi.ts` used to import five COMPLETE per-facet ABI files from
 * `packages/contracts/src/abis/`, about 300 KB of the Worker's 1.1 MB
 * bundle and nearly all of it error and event entries the watcher never
 * decodes. Every cold start parsed all of it, and viem searched those
 * arrays on every call. The watcher runs on a 5-minute cron on the Workers
 * Free plan (10 ms CPU), and most firings meet a cold isolate, so that cost
 * landed on nearly every tick.
 *
 * WHAT STAYS THE SAME. Every entry in `src/abiSubset.json` is copied
 * VERBATIM from the compiled facet ABI. Nothing is hand-typed: the Solidity
 * compiler is still the only source of each decode shape (CLAUDE.md,
 * "Worker ABI consumption"). `assertAbiShape()` still runs before every
 * tick, against the subset.
 *
 * WHAT THIS SCRIPT ADDS. The subset is a second copy, and a copy can go
 * stale. `--check` (the default) refuses a subset whose entry differs in
 * ANY way from the function of that name in today's compiled ABI, or whose
 * function is missing or overloaded there. It runs in CI (the mesh-watcher
 * job, path-triggered by any change under `packages/contracts/src/abis/`)
 * and in `npm run build` and `npm run deploy`, so a stale subset cannot
 * reach the Worker by either route. Before this change a re-export that
 * moved a watched shape failed the first live tick; now it fails before
 * the deploy.
 *
 * EVENTS TOO (#3239, #3237). The event-alert pass (`src/eventAlerts.ts`)
 * decodes events from the sanctions list, the delisting timelock and the
 * governance timelock, so the subset also carries `event` entries, copied
 * and checked exactly like the views. An entry is identified by its TYPE and
 * name together, so a view and an event of the same name never shadow each
 * other. The same pass also carries the state-changing functions it DECODES
 * a queued governance call against (#3237); those are `function` entries too,
 * checked the same way, and never called.
 *
 * Usage (from ops/mesh-watcher):
 *   node scripts/abi-subset.mjs            # --check: exit 1 on any drift
 *   node scripts/abi-subset.mjs --write    # re-copy every listed entry
 *   node scripts/abi-subset.mjs --write --add RepatriationFacet:getFoo
 *   node scripts/abi-subset.mjs --write --add SanctionsList:event:ListUpdated
 *
 * WHAT IS READ is `src/abiReaders.json`: `--check` compares it with the
 * subset both ways, `--write` rebuilds the subset from it, and
 * `--add Facet:function` lists a new entry. The unit tests hold the list
 * equal to the code that does the reading (`src/abi.ts`,
 * `src/eventAlerts.ts`).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SUBSET_PATH = join(HERE, '..', 'src', 'abiSubset.json');
/** What the readers read, one `Facet.type:name` per entry. `test/` holds it
 *  equal to the code that does the reading. */
const READERS_PATH = join(HERE, '..', 'src', 'abiReaders.json');
const ABI_DIR = join(HERE, '..', '..', '..', 'packages', 'contracts', 'src', 'abis');

const MANIFEST_PATH = join(HERE, '..', '..', '..', 'packages', 'contracts', 'scripts', 'diamond-facets.json');

/** Load the compiled ABI of `facet` (a file name under packages/contracts/src/abis).
 *  A Diamond facet's file holds its functions only; its errors and events are
 *  the shared list in `_shared.json` (#4443), so a facet's whole ABI is the
 *  two together, as the package's `XFacetABI` export is. */
function loadCompiled(facet) {
  if (!/^[A-Za-z0-9]+$/.test(facet)) throw new Error(`not a facet name: ${facet}`);
  const own = JSON.parse(readFileSync(join(ABI_DIR, `${facet}.json`), 'utf8'));
  const { facets } = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  if (!facets.includes(facet)) return own;
  return [...own, ...JSON.parse(readFileSync(join(ABI_DIR, '_shared.json'), 'utf8'))];
}

/** The entry types the subset may carry. */
const ENTRY_TYPES = new Set(['function', 'event']);

/** The single compiled entry of `type` named `name` in `abi`, or a problem string. */
function compiledEntry(abi, facet, type, name) {
  const label = type === 'function' ? `${facet}.${name}` : `${facet}.${type}:${name}`;
  const matches = abi.filter((e) => e.type === type && e.name === name);
  if (matches.length === 0) return { problem: `${label}: missing from the compiled ABI` };
  if (matches.length > 1) {
    return { problem: `${label}: ${matches.length} overloads in the compiled ABI, expected exactly 1` };
  }
  return { entry: matches[0] };
}

/** Key-order-independent JSON, so the check compares content, not layout. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

const idsOf = (subset) =>
  Object.entries(subset).flatMap(([facet, entries]) => entries.map((e) => `${facet}.${e.type}:${e.name}`));

/** Every way `subset` differs from the list of what is read (both ways) and
 *  from the compiled ABIs. Empty = in sync. */
export function subsetProblems(subset, readers) {
  const problems = [];
  const held = new Set(idsOf(subset));
  const read = new Set(readers);
  for (const id of read) if (!held.has(id)) problems.push(`${id}: read, but missing from the subset`);
  for (const id of held) if (!read.has(id)) problems.push(`${id}: in the subset, but nothing reads it`);
  for (const [facet, entries] of Object.entries(subset)) {
    let compiled;
    try {
      compiled = loadCompiled(facet);
    } catch (e) {
      problems.push(`${facet}: cannot read its compiled ABI (${e.message})`);
      continue;
    }
    const seen = new Set();
    for (const entry of entries) {
      if (!ENTRY_TYPES.has(entry.type)) {
        problems.push(`${facet}: the subset carries a ${entry.type} entry; it holds functions and events only`);
        continue;
      }
      const id = `${entry.type}:${entry.name}`;
      if (seen.has(id)) problems.push(`${facet}.${id}: listed twice in the subset`);
      seen.add(id);
      const found = compiledEntry(compiled, facet, entry.type, entry.name);
      if (found.problem) {
        problems.push(found.problem);
      } else if (canonical(found.entry) !== canonical(entry)) {
        problems.push(`${facet}.${id}: differs from the compiled ABI`);
      }
    }
  }
  return problems;
}

/** The options, or `null` for anything unknown, incomplete or contradictory. */
function parseArgs(argv) {
  let write = false;
  let check = false;
  const adds = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--write') write = true;
    else if (argv[i] === '--check') check = true;
    else if (argv[i] === '--add') {
      const parts = (argv[++i] ?? '').split(':');
      const [facet, type, name] =
        parts.length === 2 ? [parts[0], 'function', parts[1]] : parts;
      if (parts.length > 3 || !facet || !name || !ENTRY_TYPES.has(type)) return null;
      adds.push(`${facet}.${type}:${name}`);
    } else return null;
  }
  if ((write && check) || (adds.length > 0 && !write)) return null;
  return { write, adds };
}

export function main(argv) {
  const args = parseArgs(argv);
  if (!args) {
    console.error(
      'usage: abi-subset.mjs [--check] | --write [--add Facet:function | --add Facet:event:Name]...',
    );
    return 2;
  }

  const subset = JSON.parse(readFileSync(SUBSET_PATH, 'utf8'));
  const readers = JSON.parse(readFileSync(READERS_PATH, 'utf8'));

  if (!args.write) {
    const problems = subsetProblems(subset, readers);
    if (problems.length > 0) {
      console.error(
        'mesh-watcher ABI subset is out of date.\n' +
          'Run `npm run abi:write` in ops/mesh-watcher, then re-check the readers in\n' +
          'src/mesh.ts against any view whose shape moved (assertAbiShape names them).\n  ' +
          problems.join('\n  '),
      );
      return 1;
    }
    console.log(`mesh-watcher ABI subset: ${readers.length} entries match the compiled ABIs.`);
    return 0;
  }

  // Rebuilt from the list of what is read, so an entry nothing reads is
  // dropped and a listed one that is missing is added.
  const listed = new Set([...readers, ...args.adds]);
  // The existing order is kept, so a regeneration shows only what changed.
  const ids = [...new Set([...idsOf(subset).filter((id) => listed.has(id)), ...listed])];
  const problems = [];
  const next = {};
  for (const id of ids) {
    const [, facet, type, name] = /^([A-Za-z0-9]+)\.(function|event):(\w+)$/.exec(id) ?? [];
    if (!facet) {
      problems.push(`${id}: not Facet.type:name`);
      continue;
    }
    const found = compiledEntry(loadCompiled(facet), facet, type, name);
    if (found.problem) problems.push(found.problem);
    else (next[facet] ??= []).push(found.entry);
  }
  if (problems.length > 0) {
    console.error(`Nothing written:\n  ${problems.join('\n  ')}`);
    return 1;
  }
  writeFileSync(SUBSET_PATH, `${JSON.stringify(next, null, 2)}\n`);
  writeFileSync(READERS_PATH, `${JSON.stringify([...ids].sort(), null, 2)}\n`);
  console.log(`Wrote ${SUBSET_PATH}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
