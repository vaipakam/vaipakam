#!/usr/bin/env node
/**
 * The "peer-to-peer" wording rule (#3317, 2026-11-08; #4305): "P2P",
 * "peer-to-peer" and "person-to-person" are a regulated label in several
 * places, so no surface describes Vaipakam with them. The line to use
 * instead is "non-custodial, vault-to-vault lending and borrowing at a fixed
 * rate and term that the lender and borrower agree, with no pool and no
 * middleman".
 *
 * Unlike the leverage check, this one reads EVERY language: the label is
 * written "P2P" in most of them, and the translated forms below are the
 * ones the app's editions used before #4305. It reads every text file under
 * the paths it is given (copy, code and comments alike), because the label
 * reaches readers through page titles, share images, API descriptions and
 * icon descriptions as well as through locale files.
 *
 * Usage: node check-positioning-words.mjs <file-or-dir>...
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const BANNED = new RegExp(
  [
    String.raw`\bp2p\b`,
    String.raw`\bpeer[-\s]+to[-\s]+peer\b`,
    String.raw`\bperson[-\s]+to[-\s]+person\b`,
    // The translated forms the app's editions carried.
    'von Person zu Person',
    'Person-zu-Person',
    'persona a persona',
    'personne à personne',
    'pair à pair',
    'من شخص إلى شخص',
    'بين الأشخاص',
    'व्यक्ति-से-व्यक्ति',
    '人対人',
    '人と人との',
    '사람 대 사람',
    '개인 간',
    'நபருக்கு நபர்',
    'நபருக்கு-நபர்',
    '点对点',
  ].join('|'),
  'i',
);

const TEXT = /\.(json|ts|tsx|js|mjs|cjs|md|svg|html|txt)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'out']);

/** Lists a directory's entries, or null when the path is not a directory. */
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
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(readdirSync(p, { withFileTypes: true }), p, out);
    else if (e.isFile() && TEXT.test(e.name)) out.push(p);
  }
  return out;
}

const targets = process.argv.slice(2);
if (targets.length === 0) {
  console.error('[check-positioning-words] no files given');
  process.exit(2);
}
const problems = [];
for (const t of targets) {
  const entries = listDir(t);
  const files = entries ? walk(entries, t, []) : [t];
  for (const f of files) {
    readFileSync(f, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (BANNED.test(line)) problems.push(`${f}:${i + 1}: ${line.trim().slice(0, 160)}`);
      });
  }
}
if (problems.length) {
  console.error('[check-positioning-words] "P2P", "peer-to-peer" or "person-to-person" wording found (#3317, #4305):');
  for (const p of problems) console.error(`  ${p}`);
  console.error('  Use: non-custodial, vault-to-vault lending and borrowing at a fixed rate and term');
  console.error('  that the lender and borrower agree, with no pool and no middleman.');
  process.exit(1);
}
console.log(`[check-positioning-words] OK — no peer-to-peer wording in ${targets.length} source(s).`);
