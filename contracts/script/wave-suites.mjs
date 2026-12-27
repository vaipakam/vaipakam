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
 *      standalone contract) carries it only to an importer that creates it
 *      (`new X`, `type(X).creationCode`), which compiles its code in; an
 *      importer that only calls it is unchanged code. Repeat until nothing
 *      new is reached. A source file the change deletes is read from <base>,
 *      so the suites that name what it declared are still selected.
 *   3. A top-level suite is selected when its own text names a contract,
 *      library or interface declared in a reached file (word match, comments
 *      left out).
 *   4. On the test side, a changed test file (the suite itself, a helper, a
 *      mock, the shared setup) selects every top-level suite that imports it,
 *      directly or through other test files.
 * Imports are resolved as the compiler does: relative paths and the
 * remappings in contracts/remappings.txt.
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

/**
 * The import targets of a file, as paths relative to contracts/: a relative
 * import against the file's directory, a remapped one through `remappings`
 * ([prefix, target] pairs from remappings.txt, longest prefix first). Others
 * (a library under lib/, or an unmapped name) are returned as written and
 * match no file of ours.
 */
export function importsOf(file, text, remappings = []) {
  const out = [];
  for (const m of stripComments(text).matchAll(/\bimport\b[^;]*?["']([^"']+)["']\s*;/g)) {
    const spec = m[1];
    if (spec.startsWith('.')) {
      out.push(normalize(join(dirname(file), spec)).split('\\').join('/'));
      continue;
    }
    const r = remappings.find(([prefix]) => spec.startsWith(prefix));
    out.push(r ? normalize(r[1] + spec.slice(r[0].length)).split('\\').join('/') : spec);
  }
  return out;
}

/** remappings.txt as [prefix, target] pairs, longest prefix first. */
export function parseRemappings(text) {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
    .sort((a, b) => b[0].length - a[0].length);
}

/** Whether a file's code is compiled into its importers (see the rule, step 2). */
export function carriesToImporters(decls) {
  if (decls.length === 0) return true; // free types, constants, functions
  return decls.some((d) => d.kind !== 'contract');
}

/** Whether `text` compiles in the creation code of a contract `decls` declares. */
export function embeds(text, decls) {
  const body = stripComments(text ?? '');
  return decls.some(({ name }) => new RegExp(`\\bnew\\s+${name}\\b|\\btype\\(\\s*${name}\\s*\\)\\.(creationCode|runtimeCode)`).test(body));
}

/**
 * The selection.
 * @param sources   Map path -> text for every .sol under src/ (paths relative to contracts/).
 * @param tests     Map path -> text for every .sol under test/, suites included.
 * @param changed   paths (relative to contracts/) that changed, under src/ or test/.
 * @param remappings [prefix, target] pairs (see parseRemappings).
 * @returns Map stem -> the reason it was selected, for the top-level suites.
 */
export function selectSuites(sources, tests, changed, remappings = []) {
  const suiteOf = (p) => (p.match(/^test\/([^/]+)\.t\.sol$/) ?? [])[1];
  const suites = new Map([...tests].filter(([p]) => suiteOf(p)).map(([p, text]) => [suiteOf(p), { path: p, text }]));

  // Source side: step 2 of the rule.
  const importers = new Map();
  const decls = new Map();
  for (const [path, text] of sources) {
    decls.set(path, declarations(text));
    for (const target of importsOf(path, text, remappings)) {
      if (!importers.has(target)) importers.set(target, []);
      importers.get(target).push(path);
    }
  }
  const reached = new Set();
  const queue = changed.filter((p) => sources.has(p));
  while (queue.length) {
    const p = queue.shift();
    if (reached.has(p)) continue;
    reached.add(p);
    const carries = carriesToImporters(decls.get(p));
    for (const q of importers.get(p) ?? []) {
      if (reached.has(q)) continue;
      // A concrete contract's creation code is compiled into an importer that
      // creates it (`new X`, `type(X).creationCode`): that importer carries it.
      if (carries || embeds(sources.get(q), decls.get(p))) queue.push(q);
    }
  }
  const names = new Map(); // name -> the reached file that declares it
  for (const p of [...reached].sort()) for (const d of decls.get(p)) if (!names.has(d.name)) names.set(d.name, p);

  // Test side: a changed test file (a helper, a mock, the shared setup, a
  // suite another suite inherits) is compiled into every suite that imports
  // it, directly or through other test files, so each of those is selected.
  const testImporters = new Map();
  for (const [path, text] of tests) {
    for (const target of importsOf(path, text, remappings)) {
      if (!tests.has(target)) continue;
      if (!testImporters.has(target)) testImporters.set(target, []);
      testImporters.get(target).push(path);
    }
  }
  const viaTest = new Map(); // test path -> the changed test file that reaches it
  const tq = changed.filter((p) => tests.has(p)).sort().map((p) => [p, p]);
  while (tq.length) {
    const [p, from] = tq.shift();
    if (viaTest.has(p)) continue;
    viaTest.set(p, from);
    for (const q of testImporters.get(p) ?? []) if (!viaTest.has(q)) tq.push([q, from]);
  }

  const out = new Map();
  const byName = [...names.keys()].sort();
  for (const [stem, { path, text }] of [...suites].sort()) {
    const from = viaTest.get(path);
    if (from === path) { out.set(stem, 'the suite changed'); continue; }
    if (from) { out.set(stem, `imports ${from}, which changed`); continue; }
    const words = new Set(stripComments(text).match(/[A-Za-z_]\w*/g) ?? []);
    const hit = byName.find((n) => words.has(n));
    if (hit) out.set(stem, `names ${hit} (${names.get(hit)})`);
  }
  return out;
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
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).split('\n').filter(Boolean);

  // The files are read from the working tree, so it must be the head.
  const headSha = execFileSync('git', ['-C', root, 'rev-parse', head], { encoding: 'utf8' }).trim();
  const treeSha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (headSha !== treeSha) { err(`--head ${head} is not the checked-out commit; check it out first`); return 2; }

  const read = (root) => new Map(walk(join(contracts, root)).map((p) => [relative(contracts, p).split('\\').join('/'), readFileSync(p, 'utf8')]));
  const sources = read('src');
  const tests = read('test');
  const remapFile = join(contracts, 'remappings.txt');
  const remappings = existsSync(remapFile) ? parseRemappings(readFileSync(remapFile, 'utf8')) : [];
  const changed = diff.map((f) => f.slice(prefix.length + 1)).filter((rel) => rel.endsWith('.sol'));
  const changedSources = changed.filter((p) => p.startsWith('src/'));
  const fork = execFileSync('git', ['-C', root, 'merge-base', args.base, head], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  for (const p of changedSources) {
    if (sources.has(p)) continue; // deleted by the change: analyse it as it was
    sources.set(p, execFileSync('git', ['-C', root, 'show', `${fork}:${prefix}/${p}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  }
  const changedTests = changed.filter((p) => p.startsWith('test/'));
  const suiteCount = [...tests.keys()].filter((p) => /^test\/[^/]+\.t\.sol$/.test(p)).length;
  const picked = selectSuites(sources, tests, changed, remappings);
  for (const [stem, why] of picked) log(args.why ? `${stem}\t${why}` : stem);
  err(`wave-suites: ${changedSources.length} source file(s) and ${changedTests.length} test file(s) changed; ${picked.size} of ${suiteCount} suites selected`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const contracts = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (!existsSync(join(contracts, 'src'))) { console.error('wave-suites: no contracts/src beside this script'); process.exit(2); }
  try {
    process.exitCode = main(process.argv.slice(2), { contracts });
  } catch (e) {
    console.error(`wave-suites: ${(e.stderr || e.message || String(e)).toString().trim()}`);
    process.exit(2);
  }
}
