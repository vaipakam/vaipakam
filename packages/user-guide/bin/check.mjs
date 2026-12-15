#!/usr/bin/env node
/**
 * The guide package's check (#4518). Reads the guide files, the canonical
 * record (docs/CanonicalSpec/record) and statements.lock.json, and runs
 * `checkGuides`.
 *
 *   node packages/user-guide/bin/check.mjs                # the check
 *   node packages/user-guide/bin/check.mjs --pre-mainnet  # also refuse open rechecks
 *
 * Exit 0 when nothing is refused, 1 on any finding.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseFile, recordEntries } from '@vaipakam/canonical-spec/src/parse.mjs';
import { checkGuides } from '../src/check.mjs';
import { GUIDE_DIR, PACKAGE_ROOT, STATEMENT_LOCK } from '../src/paths.mjs';

const RECORD_DIR = resolve(PACKAGE_ROOT, '../../docs/CanonicalSpec/record');

/** Statement id → the approval hash its record entry carries. */
export function readRecords(dir = RECORD_DIR) {
  const out = new Map();
  if (!existsSync(dir)) throw new Error(`no canonical record folder at ${dir}`);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
    const p = join(dir, f);
    for (const e of recordEntries(parseFile(p, readFileSync(p, 'utf8'))).entries) out.set(e.id, e.approved ?? '');
  }
  return out;
}

const preMainnet = process.argv.includes('--pre-mainnet');
const files = readdirSync(GUIDE_DIR)
  .filter((f) => f.endsWith('.md'))
  .sort()
  .map((name) => ({ name, text: readFileSync(join(GUIDE_DIR, name), 'utf8') }));
if (files.length === 0) {
  console.error(`[user-guide check] no guide files under ${GUIDE_DIR}`);
  process.exit(1);
}
const lock = JSON.parse(readFileSync(STATEMENT_LOCK, 'utf8'));
const { problems, notes } = checkGuides({ files, records: readRecords(), lock, preMainnet });

for (const n of notes) console.log(`  · ${n}`);
if (problems.length > 0) {
  console.error('[user-guide check] FAILED\n');
  for (const p of problems) console.error(`  ${p.text}`);
  console.error(`\n${problems.length} problem(s).`);
  process.exit(1);
}
console.log(`[user-guide check] OK: ${files.length} guide files${preMainnet ? ' (pre-mainnet)' : ''}.`);
