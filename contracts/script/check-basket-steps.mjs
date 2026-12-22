#!/usr/bin/env node
/**
 * check-basket-steps.mjs — every entry whose code can refuse a basket has a
 * recorded decision (#4537).
 *
 * A basket loan holds two or three collateral assets. A step written for one
 * asset reads it through `LibLoanCollateral`, which refuses a basket with
 * `BasketNotSupported`, so a step nobody thought about fails safely but
 * silently: before this check a basket borrower had no way to repay, and only
 * a hand-kept list said otherwise.
 *
 * `packages/contracts/src/errorRaisers.json` is built from the compiler's
 * syntax tree and lists every entry whose reachable code can raise that error.
 * This script compares that list with `contracts/basket-steps.json`: one row
 * per entry, keyed `Contract.function`. An entry with no row fails, and so
 * does a row whose entry can no longer refuse a basket.
 *
 * The map says the code REACHES the refusal, not that a basket always hits
 * it, so each row states what happens to a basket there:
 *
 *   "carried"   the step works on a basket loan. `test` names the test that
 *               walks it (`File.t.sol::testName`), which must exist; or
 *               `why` says why no test is owed yet.
 *   "basket"    the basket's own entry, or its preview.
 *   "pending"   to be carried; `part` names the part of #4537 that does it.
 *   "refused"   refused by name; `why` gives the reason.
 *   "n/a"       no basket reaches it; `why` says what keeps it out.
 *   "internal"  only the Diamond calls it. Its own text must gate the caller.
 *   "outside"   a contract beside the Diamond; its calls end in Diamond
 *               entries, each of which has its own row.
 *
 * CLI: node contracts/script/check-basket-steps.mjs [--list]
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const LEDGER_FILE = join(ROOT, 'contracts', 'basket-steps.json');
export const RAISERS_FILE = join(ROOT, 'packages', 'contracts', 'src', 'errorRaisers.json');
/** `BasketNotSupported(bytes4)`. */
export const REFUSAL = '0x4ca3ee87';
const WHY = new Set(['refused', 'n/a']);
const CLASSES = new Set(['carried', 'basket', 'pending', 'refused', 'n/a', 'internal', 'outside']);
const DIAMOND_GATE = /onlyDiamondInternal|msg\.sender\s*!=\s*address\(this\)|onlyDiamond\b|onlyInternal\b|onlySelf\b|_requireSelf\(|requireDiamond|_onlyDiamond/;

/** `Contract.function` of every entry that can raise the refusal. */
export function entriesOf(raisers) {
  const list = raisers.raisers?.[REFUSAL];
  if (!Array.isArray(list) || list.length === 0) throw new Error(`no entry raises ${REFUSAL}: the map is stale or the error was renamed`);
  return [...new Set(list.map((e) => e.replace(/\(0x[0-9a-f]{8}\)$/, '')))].sort();
}

/** The problems between the map and the ledger; empty when they agree. */
export function problems(entries, rows, { testExists, gated }) {
  const out = [];
  const known = new Set(entries);
  for (const e of entries) {
    if (!Object.hasOwn(rows, e)) out.push(`${e} can refuse a basket and has no row: decide what it does on a basket loan`);
  }
  for (const [name, row] of Object.entries(rows)) {
    if (!known.has(name)) out.push(`${name} has a row but can no longer refuse a basket: remove the row`);
    if (!CLASSES.has(row.class)) out.push(`${name}: unknown class ${JSON.stringify(row.class)}`);
    if (WHY.has(row.class) && !row.why) out.push(`${name}: class "${row.class}" needs a "why"`);
    if (row.class === 'pending' && !row.part) out.push(`${name}: class "pending" needs a "part"`);
    if (row.class === 'carried') {
      if (!row.test && !row.why) out.push(`${name}: class "carried" needs a "test" or a "why"`);
      if (row.test && !testExists(row.test)) out.push(`${name}: no test ${row.test}`);
    }
    if (row.class === 'internal' && known.has(name) && !gated(name)) out.push(`${name}: class "internal", but its text does not gate the caller`);
  }
  return out;
}

function sources(dir, map = new Map()) {
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, d.name);
    if (d.isDirectory()) sources(p, map);
    else if (d.name.endsWith('.sol')) map.set(d.name.slice(0, -4), p);
  }
  return map;
}

function main() {
  const entries = entriesOf(JSON.parse(readFileSync(RAISERS_FILE, 'utf8')));
  const { rows } = JSON.parse(readFileSync(LEDGER_FILE, 'utf8'));
  if (process.argv.includes('--list')) for (const e of entries) console.log(`${rows[e]?.class ?? '(no row)'}\t${e}`);
  const src = sources(join(ROOT, 'contracts', 'src'));
  const text = new Map();
  const read = (p) => text.get(p) ?? text.set(p, readFileSync(p, 'utf8')).get(p);
  const bad = problems(entries, rows, {
    testExists: (t) => {
      const [file, fn] = t.split('::');
      const p = join(ROOT, 'contracts', 'test', file);
      return existsSync(p) && new RegExp(`function ${fn}\\(`).test(read(p));
    },
    gated: (name) => {
      const [contract, fn] = name.split('.');
      const p = src.get(contract);
      if (!p) return false;
      const s = read(p);
      const bodies = [...s.matchAll(new RegExp(`\\n    function ${fn}\\b`, 'g'))].map((m) => s.slice(m.index, s.indexOf('\n    }\n', m.index)));
      return bodies.some((b) => DIAMOND_GATE.test(b));
    },
  });
  for (const b of bad) console.error(`  ✗ ${b}`);
  if (bad.length) process.exit(1);
  const count = (c) => Object.values(rows).filter((r) => r.class === c).length;
  console.log(`  ✓ basket steps: ${entries.length} entries can refuse a basket, each decided (${[...CLASSES].map((c) => `${count(c)} ${c}`).join(', ')})`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
