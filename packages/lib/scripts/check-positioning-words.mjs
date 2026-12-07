#!/usr/bin/env node
/**
 * The "peer-to-peer" wording rule (#3317, 2026-11-08; #4305): "P2P",
 * "peer-to-peer" and "person-to-person" are the retired product label
 * (#3317), so no surface describes Vaipakam with them. The line to use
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
 * The vault wording rule (#4310, owner decision 2026-12-07): the ENGLISH
 * user copy (every `en.json` locale file and every `*.en.md` page found
 * under the given paths) also never says "deposit" for putting assets in a
 * vault (it says "add to your vault"), never calls the vault "custody" (only
 * "non-custodial" and "self-custody" remain), and never puts "secure",
 * "trustless", "risk-free" or "guaranteed" in a heading, title or tagline.
 * Code spans (`...`) and fenced blocks in the pages are not copy: a
 * function or event name such as `depositToVault` stays as it is. The
 * translations are written from the English, so the rule reads English only,
 * like the leverage check.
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

/** The vault wording rule (#4310). Each entry names a neutral use. */
const VAULT_RULES = [
  {
    name: '"deposit" (say "add to your vault")',
    banned: /\bdeposit(?:s|ed|ing)?\b/i,
    allowed: [
      // An exchange's own receiving address, which the guides warn about.
      /deposit\s+address/gi,
      // The legal statement that VPFI held in a vault is not a deposit product.
      /not\s+a\s+deposit\b/gi,
      /deposit\s+product/gi,
    ],
  },
  {
    name: '"custody" for the vault',
    banned: /\bcustod(?:y|ial|ian|ians)\b/i,
    allowed: [/non-custodial/gi, /self-custod(?:y|ial)/gi],
    // The reward programme's own holding contract, not a user's vault.
    // Its copy belongs to the recycling pages, which carry their own rules.
    allowedKeys: [/^copy\.recycling\./],
  },
];
const HEADLINE_BANNED = /\b(secure|secured|trustless|risk-free|guaranteed?)\b/i;
const HEADLINE_KEY = /(title|heading|headline|tagline)/i;

/** Blanks code spans and fenced blocks, keeping line breaks. */
function maskCode(text) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  return text
    .replace(/```[\s\S]*?```/g, blank)
    .replace(/`[^`\n]*`/g, blank)
    // An anchor id is a link target kept stable for old links, not copy.
    .replace(/<a\s+id="[^"]*"\s*><\/a>/g, blank);
}

function vaultHits(text, key) {
  const out = [];
  for (const r of VAULT_RULES) {
    if (key && r.allowedKeys?.some((k) => k.test(key))) continue;
    let masked = text;
    for (const a of r.allowed) masked = masked.replace(a, (m) => m.replace(/[^\n]/g, ' '));
    masked.split('\n').forEach((line, i) => {
      if (r.banned.test(line)) out.push({ line: i + 1, rule: r.name });
    });
  }
  return out;
}

function stringsOf(value, path, out) {
  if (typeof value === 'string') out.push({ path, value });
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) stringsOf(v, path ? `${path}.${k}` : k, out);
  return out;
}

const vaultProblems = [];
function checkVaultWords(f) {
  const text = readFileSync(f, 'utf8');
  if (f.endsWith('/en.json') || f === 'en.json') {
    for (const s of stringsOf(JSON.parse(text), '', [])) {
      for (const h of vaultHits(s.value, s.path)) vaultProblems.push(`${f} ${s.path}: ${h.rule}: ${s.value.slice(0, 120)}`);
      const last = s.path.split('.').pop() ?? '';
      if (HEADLINE_KEY.test(last) && HEADLINE_BANNED.test(s.value))
        vaultProblems.push(`${f} ${s.path}: a guarantee word in a heading: ${s.value.slice(0, 120)}`);
    }
  } else if (f.endsWith('.en.md')) {
    const masked = maskCode(text);
    const lines = text.split('\n');
    for (const h of vaultHits(masked)) vaultProblems.push(`${f}:${h.line}: ${h.rule}: ${lines[h.line - 1].trim().slice(0, 120)}`);
    masked.split('\n').forEach((line, i) => {
      if (/^\s*#{1,6}\s/.test(line) && HEADLINE_BANNED.test(line))
        vaultProblems.push(`${f}:${i + 1}: a guarantee word in a heading: ${lines[i].trim().slice(0, 120)}`);
    });
  }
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
    checkVaultWords(f);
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
if (vaultProblems.length) {
  console.error('[check-positioning-words] vault wording in English user copy (#4310):');
  for (const p of vaultProblems) console.error(`  ${p}`);
  console.error('  Say "add to your vault", "your own vault"; no custody words for the vault;');
  console.error('  no "secure", "trustless", "risk-free" or "guaranteed" in a heading.');
  process.exit(1);
}
console.log(`[check-positioning-words] OK — no peer-to-peer wording, and no vault wording in English copy, in ${targets.length} source(s).`);
