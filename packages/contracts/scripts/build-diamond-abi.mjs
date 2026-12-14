#!/usr/bin/env node
/**
 * Build the combined Diamond ABI (`src/diamondAbi.json`) from the per-facet
 * ABIs in `src/abis/` (UX3-008, 2026-10-03 live review).
 *
 * Why this exists. `DIAMOND_ABI` used to be every facet's ABI spread into one
 * array at module load. Each facet's ABI carries the shared error and event
 * definitions it can surface, so the same entries were repeated across 80
 * facets: about 2.15 MB of the 2.8 MB "contract-abis" chunk that every
 * connected session downloads was exact duplicates. Removing an EXACT
 * duplicate cannot change what the ABI encodes or decodes — the entry it
 * removes is byte-for-byte the one it keeps — so the union is the same ABI
 * at a quarter of the size.
 *
 * The facet list is `diamond-facets.json`, the single source. Entries are
 * compared on a canonical form (keys sorted, recursively), and the FIRST
 * occurrence is kept, so the union's order follows the manifest's.
 *
 * The PROXY's own declarations (#2399). One revert is raised by the Diamond
 * contract itself rather than by any facet: `VaipakamDiamond`'s fallback
 * reverts `FunctionDoesNotExist()` for an unrouted selector — exactly what a
 * stale ABI or a partial refresh produces, and the one revert a caller most
 * needs to be able to name. The manifest lists the proxy under `proxy`, and
 * the union takes only its ERRORS and EVENTS: its constructor is not part of
 * the deployed interface, and its `fallback` / `receive` entries would tell
 * an ABI consumer the Diamond accepts arbitrary calldata and plain ETH, which
 * is a statement about routing, not an entry point anyone should encode.
 *
 * Run by `contracts/script/exportFrontendAbis.sh` against its STAGED facet
 * ABIs, before anything is published (#2392 r1): a failure here leaves the
 * committed bundle untouched. Every run first checks that each ABI file is
 * classified exactly once in the manifest and that every manifest name
 * exists, so a facet exported but left out of the manifest fails the export
 * itself, not only the package test. `build-diamond-abi.test.mjs` fails CI
 * when the committed union is stale.
 *
 * Each facet's file holds its OWN entries only, and the shared list once
 * (#4443). Every facet inherits the platform's errors and events, so 86% of
 * the per-facet bytes were that one list written out 160 times. `--split`
 * (run by the export on its staged files, before anything else reads them)
 * moves every error and event out of the facet files into `_shared.json`,
 * deduplicated as the union is, with the proxy's errors and events after the
 * facets'. A facet file then carries its functions (and a constructor,
 * receive or fallback where it has one); `readComposedAbi` gives a facet's
 * whole ABI back as its own entries followed by the shared list, which is
 * what the package's `XFacetABI` exports are. Each is composed in its own
 * module, `src/abis/facet/<Facet>.ts`, which `--facet-modules` writes, so a
 * bundler can put each facet's ABI with the page that reads it. Standalone
 * contracts and the proxy keep their whole ABI in their own file.
 *
 * Usage: node packages/contracts/scripts/build-diamond-abi.mjs
 *          [--check] [--abi-dir <dir>] [--out <file>]
 *        node packages/contracts/scripts/build-diamond-abi.mjs --split --abi-dir <dir>
 *        node packages/contracts/scripts/build-diamond-abi.mjs --facet-modules [--check]
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PKG_DIR = join(HERE, '..');
export const ABI_DIR = join(PKG_DIR, 'src', 'abis');
export const UNION_PATH = join(PKG_DIR, 'src', 'diamondAbi.json');
export const MANIFEST_PATH = join(HERE, 'diamond-facets.json');
/** The shared error and event list's file name inside an ABI directory. */
export const SHARED_FILE = '_shared.json';

/** JSON with object keys sorted at every depth — the identity two ABI
 *  entries share exactly when they are the same entry. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function readManifest(path = MANIFEST_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function readFacetAbi(name, dir = ABI_DIR) {
  const parsed = JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8'));
  const abi = Array.isArray(parsed) ? parsed : parsed.abi;
  if (!Array.isArray(abi)) throw new Error(`${name}.json is not an ABI array`);
  return abi;
}

/** The kinds of entry the shared list holds, and no facet file may (#4443). */
export const SHARED_ENTRY_TYPES = new Set(['error', 'event']);

/** A facet's own entries: everything but errors and events. */
export const ownEntries = (abi) => abi.filter((e) => !SHARED_ENTRY_TYPES.has(e.type));

/** The shared error and event list of an ABI directory. */
export function readSharedAbi(dir = ABI_DIR) {
  const path = join(dir, SHARED_FILE);
  if (!existsSync(path)) throw new Error(`${path} is missing: run the ABI export (contracts/script/exportFrontendAbis.sh)`);
  const abi = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(abi)) throw new Error(`${SHARED_FILE} is not an ABI array`);
  return abi;
}

/** A contract's whole ABI: a facet's own entries followed by the shared
 *  list, or a standalone or proxy file as it is. What the package's
 *  `XFacetABI` exports hold, for scripts that read the files directly. */
export function readComposedAbi(name, dir = ABI_DIR, manifest = readManifest()) {
  const abi = readFacetAbi(name, dir);
  return manifest.facets.includes(name) ? [...abi, ...readSharedAbi(dir)] : abi;
}

/** Every exact entry once, first occurrence kept. */
export function dedupe(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    const key = canonical(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/** The split of whole facet ABIs into each facet's own entries and the one
 *  shared list: every facet's errors and events in manifest order, then the
 *  proxies', exact duplicates removed. */
export function splitFacetAbis(manifest, readWhole = readFacetAbi) {
  const own = new Map();
  const shared = [];
  for (const name of manifest.facets) {
    const abi = readWhole(name);
    own.set(name, ownEntries(abi));
    shared.push(...abi.filter((e) => SHARED_ENTRY_TYPES.has(e.type)));
  }
  for (const name of manifest.proxy ?? []) shared.push(...proxyEntries(readWhole(name)));
  return { own, shared: dedupe(shared) };
}

/** Facet files that still carry an error or event: each one is a shared
 *  entry written twice, the repeat #4443 removed. */
export function facetFileProblems(manifest, read = readFacetAbi) {
  const problems = [];
  for (const name of manifest.facets) {
    const carried = read(name).filter((e) => SHARED_ENTRY_TYPES.has(e.type));
    if (carried.length) {
      problems.push(`${name}.json carries ${carried.length} shared entr${carried.length === 1 ? 'y' : 'ies'} (${carried[0].type} ${carried[0].name}); errors and events belong in ${SHARED_FILE} only`);
    }
  }
  return problems;
}

/** A facet file as the export writes it: forge's own layout. */
export const serializeFacet = (abi) => `${JSON.stringify(abi, null, 2)}\n`;

/** The kinds of proxy entry the union takes (#2399). */
export const PROXY_ENTRY_TYPES = new Set(['error', 'event']);

/** The entries of a proxy ABI that belong in the union. */
export const proxyEntries = (abi) => abi.filter((e) => PROXY_ENTRY_TYPES.has(e.type));

/** The union of the listed facets' ABIs plus the proxies' errors and events,
 *  exact duplicates removed, first occurrence kept. */
export function buildDiamondAbi(facets, read = readFacetAbi, proxies = []) {
  return dedupe([...facets.flatMap((name) => read(name)), ...proxies.flatMap((name) => proxyEntries(read(name)))]);
}

/** The union `diamond-facets.json` describes: every facet's own entries in
 *  manifest order, then the shared list (which already holds the proxies'
 *  errors and events). */
export const buildFromManifest = (manifest, read = readFacetAbi, shared = readSharedAbi()) =>
  dedupe([...manifest.facets.flatMap((name) => ownEntries(read(name))), ...shared]);

/** One entry per line: small enough to ship, still reviewable as a diff. */
export function serialize(abi) {
  return `[\n${abi.map((e) => JSON.stringify(e)).join(',\n')}\n]\n`;
}

/** Every ABI JSON in the directory (metadata files excluded). */
export function listAbiFiles(dir = ABI_DIR) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort();
}

/** Every ABI file classified exactly once, every manifest name present.
 *  Returns the problems found; an empty list means the manifest and the
 *  directory agree. Shared by the generator and the package test, so the
 *  export and CI apply one rule. */
export function classificationProblems(manifest, files) {
  const named = [...manifest.facets, ...(manifest.proxy ?? []), ...(manifest.standalone ?? [])];
  const problems = [];
  const dupes = named.filter((n, i) => named.indexOf(n) !== i);
  if (dupes.length) problems.push(`named twice in diamond-facets.json: ${[...new Set(dupes)].join(', ')}`);
  const missing = files.filter((f) => !named.includes(f));
  if (missing.length) problems.push(`ABI files not classified in diamond-facets.json: ${missing.join(', ')}`);
  const stale = named.filter((n) => !files.includes(n));
  if (stale.length) problems.push(`diamond-facets.json names ABIs that do not exist: ${stale.join(', ')}`);
  return problems;
}

/** Where each facet's composed module lives, beside the ABI files (#4443). */
export const FACET_MODULE_DIR = join(ABI_DIR, 'facet');

/**
 * The text of a facet's composed module: its own entries followed by the
 * shared errors and events. One module per facet, so a bundler puts each
 * facet's ABI in the chunk of the page that reads it; composing them all in
 * the barrel made the barrel one module that every page pulled whole.
 */
export function facetModuleText(name) {
  return (
    `// GENERATED by packages/contracts/scripts/build-diamond-abi.mjs (#4443): the\n` +
    `// facet's own entries followed by the errors and events every facet shares.\n` +
    `// Do not edit; re-run the script with --facet-modules.\n` +
    `import own from '../${name}.json';\n` +
    `import { withShared } from '../withShared';\n\n` +
    `export default /*#__PURE__*/ withShared(own);\n`
  );
}

/** What is out of step between the manifest's facets and the composed
 *  modules in `dir`: a module missing or stale, or one for no facet. With
 *  `write`, puts them right instead and returns nothing. */
export function facetModuleProblems(manifest, dir = FACET_MODULE_DIR, write = false) {
  const want = new Map(manifest.facets.map((n) => [`${n}.ts`, facetModuleText(n)]));
  const have = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.ts')) : [];
  const problems = [];
  for (const [file, text] of want) {
    const path = join(dir, file);
    // One read, no separate existence check, so nothing can change between a
    // check and the use of its answer.
    let current = null;
    try {
      current = readFileSync(path, 'utf8');
    } catch (e) {
      if (e?.code !== 'ENOENT') throw e;
    }
    if (current === text) continue;
    if (write) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path, text);
    } else problems.push(`src/abis/facet/${file} is ${current === null ? 'missing' : 'stale'}`);
  }
  for (const file of have) {
    if (want.has(file)) continue;
    if (write) rmSync(join(dir, file));
    else problems.push(`src/abis/facet/${file} names no facet in diamond-facets.json`);
  }
  return problems;
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? undefined : process.argv[i + 1];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const manifest = readManifest();
  const abiDir = argValue('--abi-dir') ?? ABI_DIR;
  const outPath = argValue('--out') ?? UNION_PATH;
  const problems = classificationProblems(manifest, listAbiFiles(abiDir));
  if (problems.length) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
  const read = (n) => readFacetAbi(n, abiDir);
  if (process.argv.includes('--facet-modules')) {
    const problems = facetModuleProblems(manifest, FACET_MODULE_DIR, !process.argv.includes('--check'));
    if (problems.length) {
      for (const p of problems) console.error(p);
      console.error('run node packages/contracts/scripts/build-diamond-abi.mjs --facet-modules');
      process.exit(1);
    }
    console.log(`facet modules current: ${manifest.facets.length}`);
    process.exit(0);
  }
  if (process.argv.includes('--split')) {
    // The export's staged files are whole `forge inspect` ABIs; a directory
    // that already has a shared list was split before, and splitting it
    // again would lose the errors and events already moved out.
    if (existsSync(join(abiDir, SHARED_FILE))) {
      console.error(`${abiDir} already holds ${SHARED_FILE}; --split takes freshly exported ABIs`);
      process.exit(1);
    }
    const { own, shared } = splitFacetAbis(manifest, read);
    for (const [name, entries] of own) writeFileSync(join(abiDir, `${name}.json`), serializeFacet(entries));
    writeFileSync(join(abiDir, SHARED_FILE), serialize(shared));
    console.log(`split ${own.size} facets: ${shared.length} shared errors and events in ${SHARED_FILE}`);
    process.exit(0);
  }
  const carried = facetFileProblems(manifest, read);
  if (carried.length) {
    for (const p of carried) console.error(p);
    process.exit(1);
  }
  const text = serialize(buildFromManifest(manifest, read, readSharedAbi(abiDir)));
  if (process.argv.includes('--check')) {
    const current = readFileSync(outPath, 'utf8');
    if (current !== text) {
      console.error('src/diamondAbi.json is stale — run node packages/contracts/scripts/build-diamond-abi.mjs');
      process.exit(1);
    }
    console.log('src/diamondAbi.json is current');
  } else {
    writeFileSync(outPath, text);
    console.log(`wrote ${outPath}`);
  }
}
