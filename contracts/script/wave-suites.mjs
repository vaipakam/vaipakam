#!/usr/bin/env node
/**
 * wave-suites.mjs — which top-level contract suites a wave must run.
 *
 * Top-level suites (contracts/test/*.t.sol) are outside the per-PR CI lane,
 * so a wave can turn one red and nobody sees it until the full regression
 * before a testnet deploy. Three such reds reached batch waves (priority plan
 * 2026-12-06, item 5). This picks the top-level suites a wave's change can
 * reach, so each wave cut runs those (targeted, not the full regression).
 *
 * The rule, from the change between <base> and <head>:
 *   1. The changed source files under contracts/src.
 *   2. Those whose code is compiled INTO other contracts carry the change to
 *      their importers: a library, an abstract contract, an interface or a
 *      file of free types and functions. A concrete contract (a facet, a
 *      standalone contract) does not: it is called, not inlined, so its
 *      importers are unchanged code. Repeat until nothing new is reached.
 *   3. A top-level suite is selected when its own text names a contract,
 *      library or interface declared in a reached file (word match, comments
 *      left out), or when the suite file itself changed.
 * Naming is the signal because every suite inherits the shared setup, which
 * imports every facet: an import graph would select everything.
 *
 * It selects; it does not prove a suite unaffected. A suite that reaches a
 * changed facet only through another facet's self-call and never names it
 * is missed, which is why the full regression still gates every testnet
 * deploy.
 *
 * Usage (from the repository root or contracts/):
 *   node contracts/script/wave-suites.mjs --base <ref> [--head <ref>] [--why]
 * Prints the selected suite stems, one per line, sorted; --why prints each
 * with the name that selected it. Exit 2 on a usage error.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Source text without comments; string literals are kept (import paths). */
export function stripComments(text) {
  let out = '';
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (text.startsWith('//', i)) {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      const block = text.slice(i, end < 0 ? text.length : end + 2);
      out += block.replace(/[^\n]/g, ' ');
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** The units a file declares: [{ name, kind }], kind one of contract, abstract, library, interface. */
export function declarations(text) {
  const out = [];
  const re = /(^|[\s;}])(abstract\s+contract|contract|library|interface)\s+([A-Za-z_]\w*)/g;
  for (const m of stripComments(text).matchAll(re)) {
    const kind = m[2].startsWith('abstract') ? 'abstract' : m[2];
    out.push({ name: m[3], kind });
  }
  return out;
}

/** The relative import targets of a file, resolved against its directory. */
export function importsOf(file, text) {
  const out = [];
  for (const m of stripComments(text).matchAll(/\bimport\b[^;]*?["']([^"']+)["']\s*;/g)) {
    if (m[1].startsWith('.')) out.push(normalize(join(dirname(file), m[1])));
  }
  return out;
}

/** Whether a file's code is compiled into its importers (see the rule, step 2). */
export function carriesToImporters(decls) {
  if (decls.length === 0) return true; // free types, constants, functions
  return decls.some((d) => d.kind !== 'contract');
}

/**
 * The selection.
 * @param sources   Map path -> text for every .sol under the source root.
 * @param suites    Map stem -> text for every top-level suite.
 * @param changedSources  paths (keys of `sources`) that changed.
 * @param changedSuites   stems that changed.
 * @returns Map stem -> the reason it was selected.
 */
export function selectSuites(sources, suites, changedSources, changedSuites) {
  const importers = new Map();
  const decls = new Map();
  for (const [path, text] of sources) {
    decls.set(path, declarations(text));
    for (const target of importsOf(path, text)) {
      if (!importers.has(target)) importers.set(target, []);
      importers.get(target).push(path);
    }
  }
  const reached = new Set();
  const queue = [...changedSources].filter((p) => sources.has(p));
  while (queue.length) {
    const p = queue.shift();
    if (reached.has(p)) continue;
    reached.add(p);
    if (!carriesToImporters(decls.get(p))) continue;
    for (const q of importers.get(p) ?? []) if (!reached.has(q)) queue.push(q);
  }
  const names = new Map(); // name -> the changed or reached file that declares it
  for (const p of [...reached].sort()) for (const d of decls.get(p)) if (!names.has(d.name)) names.set(d.name, p);

  const out = new Map();
  for (const stem of changedSuites) if (suites.has(stem)) out.set(stem, 'the suite changed');
  const byName = [...names.keys()].sort();
  for (const [stem, text] of [...suites].sort()) {
    if (out.has(stem)) continue;
    const body = stripComments(text);
    const words = new Set(body.match(/[A-Za-z_]\w*/g) ?? []);
    const hit = byName.find((n) => words.has(n));
    if (hit) out.set(stem, `names ${hit} (${names.get(hit)})`);
  }
  return new Map([...out].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}

// ─── CLI ──────────────────────────────────────────────────────────────────

function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.sol')) out.push(p);
  }
  return out;
}

export function main(argv, { contracts, log = console.log, err = console.error } = {}) {
  const args = { why: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--why') args.why = true;
    else if (a === '--base' || a === '--head') {
      if (!argv[i + 1]) { err(`${a} needs a ref`); return 2; }
      args[a.slice(2)] = argv[++i];
    } else { err(`unknown argument ${a}`); return 2; }
  }
  if (!args.base) { err('usage: wave-suites.mjs --base <ref> [--head <ref>] [--why]'); return 2; }
  const head = args.head ?? 'HEAD';
  const root = execFileSync('git', ['-C', contracts, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const prefix = relative(root, contracts).split('\\').join('/');
  const diff = execFileSync(
    'git',
    ['-C', root, 'diff', '--name-only', '--no-renames', `${args.base}...${head}`, '--', `${prefix}/src`, `${prefix}/test`],
    { encoding: 'utf8' },
  ).split('\n').filter(Boolean);

  // The files are read from the working tree, so it must be the head.
  const headSha = execFileSync('git', ['-C', root, 'rev-parse', head], { encoding: 'utf8' }).trim();
  const treeSha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (headSha !== treeSha) { err(`--head ${head} is not the checked-out commit; check it out first`); return 2; }

  const srcRoot = join(contracts, 'src');
  const sources = new Map(walk(srcRoot).map((p) => [relative(contracts, p).split('\\').join('/'), readFileSync(p, 'utf8')]));
  const testRoot = join(contracts, 'test');
  const suites = new Map(
    readdirSync(testRoot).filter((f) => f.endsWith('.t.sol')).map((f) => [f.slice(0, -'.t.sol'.length), readFileSync(join(testRoot, f), 'utf8')]),
  );
  const changedSources = [];
  const changedSuites = [];
  for (const f of diff) {
    const rel = f.slice(prefix.length + 1);
    if (rel.startsWith('src/') && rel.endsWith('.sol')) changedSources.push(rel);
    const m = rel.match(/^test\/([^/]+)\.t\.sol$/);
    if (m) changedSuites.push(m[1]);
  }
  const picked = selectSuites(sources, suites, changedSources, changedSuites);
  for (const [stem, why] of picked) log(args.why ? `${stem}\t${why}` : stem);
  err(`wave-suites: ${changedSources.length} source file(s) and ${changedSuites.length} top-level suite(s) changed; ${picked.size} of ${suites.size} suites selected`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const contracts = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (!existsSync(join(contracts, 'src'))) { console.error('wave-suites: no contracts/src beside this script'); process.exit(2); }
  process.exit(main(process.argv.slice(2), { contracts }));
}
