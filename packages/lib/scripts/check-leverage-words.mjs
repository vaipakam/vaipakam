#!/usr/bin/env node
/**
 * The leverage wording rule (owner decision 2026-12-02): the app, the
 * website and the guides never mention leverage, loops or "multiply", and
 * the platform builds no leverage button. Showing a way to borrow against
 * borrowed money reads as guidance from the platform, which the "no
 * guiding" principle rules out; a user who does it anyway, after the
 * initiation fee, does it on their own judgement.
 *
 * This scans the ENGLISH user copy only: the source every translation is
 * made from (app and website locale files) and the website's English
 * content pages. A word that cannot reach a reader of English cannot be
 * translated into one either, and a word-list in ten languages would be a
 * guess. Code, comments and test names are out of scope: the rule is about
 * what a reader is told.
 *
 * Usage: node check-leverage-words.mjs <file-or-dir>...
 *   A .json file is read as a locale file (every string value is copy).
 *   A directory is walked for *.en.md files.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const BANNED = /\b(lever(?:age|aged|aging|ages)|loop(?:s|ing|ed)?|multipl(?:y|ies|ied|ier|iers))\b/i;

/** Uses that name something else, each with its reason. Keep this short. */
const ALLOWED = [
  // React's own error #185, quoted for the support page: a render loop.
  /infinite render loop/i,
  // The rewards recycling metric "loop closure" (RL-2, TokenomicsTechSpec):
  // the reward cycle, not borrowing. Held for the owner's word on the term.
  // Written across a line break in the guides, so the space may be a newline.
  /loop[-\s]+closure/i,
];

function lineHits(text) {
  // Blank the allowed uses over the whole text first (keeping line breaks,
  // so line numbers stay true), since an allowed phrase may wrap.
  let masked = text;
  for (const a of ALLOWED) masked = masked.replace(new RegExp(a.source, 'gi'), (m) => m.replace(/[^\n]/g, ' '));
  const lines = text.split('\n');
  const out = [];
  masked.split('\n').forEach((rest, i) => {
    if (BANNED.test(rest)) out.push({ line: i + 1, text: lines[i].trim().slice(0, 160) });
  });
  return out;
}

function stringsOf(value, path, out) {
  if (typeof value === 'string') out.push({ path, value });
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) stringsOf(v, path ? `${path}.${k}` : k, out);
  return out;
}

/** Lists a directory's entries, or null when the path is not a directory.
 *  The listing itself answers the question, so there is no separate stat
 *  whose answer the later read could contradict. */
function listDir(path) {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOTDIR') return null;
    throw err;
  }
}

function walk(entries, dir, out) {
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(readdirSync(p, { withFileTypes: true }), p, out);
    else if (e.isFile() && e.name.endsWith('.en.md')) out.push(p);
  }
  return out;
}

const targets = process.argv.slice(2);
if (targets.length === 0) {
  console.error('[check-leverage-words] no files given');
  process.exit(2);
}
const problems = [];
for (const t of targets) {
  const entries = listDir(t);
  if (entries) {
    for (const f of walk(entries, t, [])) for (const h of lineHits(readFileSync(f, 'utf8'))) problems.push(`${f}:${h.line}: ${h.text}`);
  } else if (t.endsWith('.json')) {
    for (const s of stringsOf(JSON.parse(readFileSync(t, 'utf8')), '', []))
      if (lineHits(s.value).length) problems.push(`${t} ${s.path}: ${s.value.slice(0, 160)}`);
  } else {
    for (const h of lineHits(readFileSync(t, 'utf8'))) problems.push(`${t}:${h.line}: ${h.text}`);
  }
}
if (problems.length) {
  console.error('[check-leverage-words] user copy mentions leverage, loops or "multiply" (owner rule 2026-12-02):');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`[check-leverage-words] OK — no leverage, loop or "multiply" wording in ${targets.length} source(s).`);
