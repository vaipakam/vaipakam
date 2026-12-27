#!/usr/bin/env node
/**
 * build-output.mjs — one digest and one file list for the compiled output a
 * deploy sends (#5225 part 2; deploy rehearsal design sections 8, 9 and 18).
 *
 *   digest        prints {"buildDigest":"<sha256>","files":<count>}
 *   list <file>   writes one `<sha256>  <path>` line per file to <file>, and
 *                 prints what `digest` prints
 *   pack <file>   puts the build into one archive (`.tar.gz`)
 *   open <file> <digest>
 *                 unpacks an archive `pack` made, into a checkout that has no
 *                 build, and refuses it unless it has exactly this digest
 *
 * The tree digest says which SOURCE was rehearsed. It cannot say which
 * bytecode was: `out/` is ignored by git, so a second build, another compiler
 * or one edited artifact leaves the tree digest as it was. This digest covers
 * the output itself, so a deploy sends the files that were rehearsed or is
 * refused by name.
 *
 * What it covers, under `contracts/` ({@link FOLDERS}, {@link INDEXES}):
 *   - every file of `out/` and `out-storage-layout/` (the storage-layout
 *     guard's own build, which the deploy scripts read before they send);
 *   - the compile index beside each, without the source files' modification
 *     times. Forge decides from the index whether an artifact is current, so
 *     an index that names other sources changes what a deploy would run; a
 *     fresh checkout of the same commit only has other times. The rest of a
 *     cache folder (forge writes notes there on every `forge inspect`) is
 *     never read back by a deploy and is left out.
 *
 * Forge can be pointed at other folders by FOUNDRY_OUT and FOUNDRY_CACHE_PATH.
 * The digest would then describe a build that is not the one being sent, so
 * {@link otherLocation} refuses such a run by name.
 *
 * A symbolic link in the output is refused rather than followed: it would let
 * the content change without this digest seeing it.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openArchive, readPlain, tar } from './plain-archive.mjs';

export const CONTRACTS_DIR = fileURLToPath(new URL('..', import.meta.url));

/** Output folders, every file of which is covered. */
export const FOLDERS = ['out', 'out-storage-layout'];

/** The compile index of each output folder. */
export const INDEXES = ['cache/solidity-files-cache.json', 'cache-storage-layout/solidity-files-cache.json'];

/** Index keys that hold a source file's modification time. */
const TIME_KEYS = new Set(['lastModificationDate']);

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** A build file's content; a missing one is named with the way to make it. */
function readRegular(abs, rel) {
  try {
    return readPlain(abs, rel);
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`${rel} is missing: build first (forge build --skip test, then storage-layout-guard.mjs check)`);
    throw e;
  }
}

/** An index's content with the times dropped and every object's keys in order. */
export function normalizedIndex(text) {
  const order = (v) => {
    if (Array.isArray(v)) return v.map(order);
    if (v === null || typeof v !== 'object') return v;
    return Object.fromEntries(
      Object.keys(v)
        .filter((k) => !TIME_KEYS.has(k))
        .sort()
        .map((k) => [k, order(v[k])]),
    );
  };
  return JSON.stringify(order(JSON.parse(text)));
}

/**
 * Every covered file of the build under `contractsDir`, as `[path, sha256]`
 * sorted by path. Throws, naming the path, when any part of the build is
 * missing or is not a plain file.
 */
export function buildFiles(contractsDir = CONTRACTS_DIR) {
  const files = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = readdirSync(join(contractsDir, rel), { withFileTypes: true });
    } catch (e) {
      if (e.code === 'ENOENT') throw new Error(`${rel}/ is missing: build first (forge build --skip test, then storage-layout-guard.mjs check)`);
      throw e;
    }
    for (const e of entries) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else files.push([p, sha256(readRegular(join(contractsDir, p), p))]);
    }
  };
  for (const f of FOLDERS) {
    const before = files.length;
    walk(f);
    if (files.length === before) throw new Error(`${f}/ holds no files: build first`);
  }
  for (const f of INDEXES) files.push([f, sha256(normalizedIndex(readRegular(join(contractsDir, f), f).toString('utf8')))]);
  return files.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

/**
 * Why the digest under `contractsDir` would not describe what forge reads, or
 * undefined: a variable of forge's names another output folder or index.
 */
export function otherLocation(contractsDir = CONTRACTS_DIR, env = process.env) {
  for (const [name, own] of [['OUT', 'out'], ['CACHE_PATH', 'cache']]) {
    for (const key of [`FOUNDRY_${name}`, `DAPP_${name}`]) {
      if (env[key] && resolve(contractsDir, env[key]) !== resolve(contractsDir, own)) {
        return `${key} points forge at ${env[key]}, but the recorded build is ${own}/. Unset it: a rehearsal and a deploy use the build in contracts/${own}`;
      }
    }
  }
  return undefined;
}

/** The list's text: one `<sha256>  <path>` line per file. */
export const listText = (files) => files.map(([p, h]) => `${h}  ${p}\n`).join('');

/** The build digest: the SHA-256 of the list's text. */
export const buildDigest = (files) => sha256(listText(files));

/** Put the build in `contractsDir` into the archive `file`. */
export function packBuild(file, contractsDir = CONTRACTS_DIR) {
  tar(['-czf', file, '-C', contractsDir, ...FOLDERS, ...INDEXES]);
}

/** Unpack `file` into `contractsDir` and require its build to have `digest`. */
export function openBuild(file, digest, contractsDir = CONTRACTS_DIR) {
  for (const f of [...FOLDERS, ...INDEXES]) if (existsSync(join(contractsDir, f))) throw new Error(`contracts/${f} already exists; remove the old build first`);
  openArchive(file, contractsDir, (n) => INDEXES.includes(n) || FOLDERS.some((f) => n.startsWith(`${f}/`)));
  // Refuses links and other odd files too, and names any that is missing.
  if (buildDigest(buildFiles(contractsDir)) !== digest) throw new Error('the unpacked build does not have the expected digest');
}

export function main(argv = process.argv.slice(2), contractsDir = CONTRACTS_DIR) {
  const [cmd, out, digest] = argv;
  if (cmd !== 'digest' && !(['list', 'pack'].includes(cmd) && out) && !(cmd === 'open' && out && digest)) {
    console.error('usage: build-output.mjs digest | list <file> | pack <file> | open <file> <digest>');
    return 2;
  }
  let files;
  try {
    const elsewhere = otherLocation(contractsDir);
    if (elsewhere) throw new Error(elsewhere);
    if (cmd === 'open') openBuild(out, digest, contractsDir);
    files = buildFiles(contractsDir);
  } catch (e) {
    console.error(`  ✗ build output: ${e.message}`);
    return 1;
  }
  if (cmd === 'list') writeFileSync(out, listText(files));
  if (cmd === 'pack') packBuild(out, contractsDir);
  console.log(JSON.stringify({ buildDigest: buildDigest(files), files: files.length }));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = main();
