#!/usr/bin/env node
/**
 * Runs the claim ledger check (#3886) over the site's pages and components.
 * See claimLedger.mjs for the rule.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkClaims } from './claimLedger.mjs';
import { GUIDE_CONTENT_ROOT } from '@vaipakam/user-guide/paths';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = join(ROOT, 'src', 'content', 'claims.json');

function walk(dir, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(md|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
}

// The user guides live in the shared guide package (#4518) and are pages too.
const files = [...walk(join(ROOT, 'src'), []), ...walk(GUIDE_CONTENT_ROOT, [])].map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, 'utf8') }));
const { problems, unused } = checkClaims(JSON.parse(readFileSync(LEDGER, 'utf8')), files);
if (problems.length) {
  console.error('[check-claim-ledger] claims the site cannot make (src/content/claims.json):');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
if (unused.length) console.log(`[check-claim-ledger] rows no page marks yet: ${unused.join(', ')}`);
console.log(`[check-claim-ledger] OK — ${files.length} page(s) and component(s) read.`);
