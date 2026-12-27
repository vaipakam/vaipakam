#!/usr/bin/env node
/**
 * The baseline record generator (#3964, RefactorRulesDesign §3.2).
 *
 * Writes `contracts/baseline/<tag>.json` for the current commit, which must be
 * clean. The contracts come from a FRESH build of that commit in a temporary
 * worktree, with its own output and cache folders (the check's `buildAt`), so
 * no artifact left over from an earlier build of another tree can enter the
 * record, and every AST id belongs to one compilation. It reads the rest from
 * what the steps before it produced:
 *
 *   - `--gas DIR`: the gas suite's figures (default `contracts/out-gas-suite`,
 *     written by the full regression, #3915);
 *   - `--manifests DIR`: the full regression's `--manifest` files, which this
 *     tool requires `run-regression.sh --verify-shards DIR` to accept;
 *   - the storage-layout guard's recorded file, hashed as committed.
 *
 * A tag after the pre-refactor reference also needs the second round complete
 * for the commit (`second-round.mjs`, #5016), or no record is written.
 *
 * The record names the commit it was built from and the digest of its source
 * (§3.2's rule: every tracked file but contracts/baseline/; a file cannot name
 * the commit that contains it, nor hash a tree that contains it), the tag's message carries the record's hash,
 * and the tag names the commit that adds the record: each binds the other two.
 * `docs/procedures/BaselineTagging.md` is the procedure; `baseline-check.mjs`
 * is the check.
 *
 * CLI: node contracts/script/baseline-record.mjs --tag <tag> --manifests <dir>
 *        [--gas <dir>] [--allow-dirty-for-test]
 * Prints `record sha256 <hex>`, the line the tag message carries.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RECORD_SCHEMA,
  canonicalJson,
  collectContracts,
  collectGas,
  collectRegression,
  GAS_BUDGETS_FILE,
  gasCompleteness,
  recordHash,
  recordPath,
  SOURCE_DIGEST_RULE,
  sha256,
  sourceDigest,
  planInvocation,
  regressionAgreement,
} from './lib/baseline.mjs';
import { librariesAt, treeEntries } from './lib/baseline-git.mjs';
import { buildAt } from './baseline-check.mjs';
import { findSolc } from './check-signer-seam.mjs';
import { gateHead } from './second-round.mjs';

const CONTRACTS_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const REPO = resolve(CONTRACTS_DIR, '..');
const LAYOUT_FILE = join(CONTRACTS_DIR, 'storage-layout/layout.golden.json');

const git = (args, cwd = REPO) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/** The build tool's version line (`forge --version`, first line). */
export function forgeVersion() {
  return execFileSync('forge', ['--version'], { encoding: 'utf8' }).split('\n')[0].trim();
}

export function buildRecord({ tag, outDir, gasDir, manifestsDir, source, forge, libraries, layoutText }) {
  const { contracts, build } = collectContracts(outDir);
  return {
    schema: RECORD_SCHEMA,
    hash: 'sha256',
    tag,
    source,
    contracts,
    storageLayout: { file: 'contracts/storage-layout/layout.golden.json', sha256: sha256(layoutText) },
    gas: collectGas(gasDir),
    regression: collectRegression(manifestsDir),
    versions: { build, forge, libraries },
  };
}

export function main(argv = process.argv.slice(2)) {
  const opt = { gas: join(CONTRACTS_DIR, 'out-gas-suite') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--tag', '--gas', '--manifests'].includes(a) && argv[i + 1]) opt[a.slice(2)] = argv[++i];
    else if (a === '--allow-dirty-for-test') opt.dirtyOk = true;
    else {
      console.error(`baseline-record: unknown argument ${a}`);
      return 2;
    }
  }
  if (!opt.tag || !opt.manifests) {
    console.error('baseline-record: --tag and --manifests are required');
    return 2;
  }
  const rel = recordPath(opt.tag);
  // The record describes a tree; uncommitted edits would make it describe none.
  const dirty = git(['status', '--porcelain', '--untracked-files=no']);
  if (dirty && !opt.dirtyOk) {
    console.error(`baseline-record: the working tree has uncommitted changes; a record is made from a clean commit:\n${dirty}`);
    return 1;
  }
  // An audit or mainnet tag is made only of code that was read again, fresh
  // and in full, after the refactor (#5016). Asked before the long build.
  if (!gateHead({ ref: opt.tag, solc: findSolc(), log: console.error })) {
    console.error(`baseline-record: ${opt.tag} is not made: the second round is not complete (#5016)`);
    return 1;
  }
  const gasGaps = gasCompleteness(existsSync(opt.gas) ? collectGas(opt.gas) : {}, JSON.parse(readFileSync(join(REPO, GAS_BUDGETS_FILE), 'utf8')));
  if (gasGaps.length) {
    for (const g of gasGaps) console.error(`baseline-record: ${g}`);
    console.error(`baseline-record: the record carries a figure for every action of the gas suite (${opt.gas}; the full regression writes them, #3915)`);
    return 1;
  }
  // Verify under the plan inputs the manifests recorded, not this shell's
  // (a regression run with `CHUNK_SIZE=7 bash ...` set them for that command).
  const commit = git(['rev-parse', 'HEAD']);
  let regression;
  try {
    regression = collectRegression(resolve(opt.manifests));
  } catch (e) {
    console.error(`baseline-record: ${e.message.replace(/^baseline: /, '')}`);
    return 1;
  }
  // The same rule the check applies, before the build: a green regression of
  // a clean checkout of exactly this commit, whose totals add up.
  const regressionGaps = regressionAgreement(regression, commit);
  if (regressionGaps.length) {
    for (const g of regressionGaps) console.error(`baseline-record: ${g}`);
    return 1;
  }
  try {
    const { env, args } = planInvocation(regression.planInputs);
    execFileSync('bash', [join(CONTRACTS_DIR, 'script/run-regression.sh'), ...args, '--verify-shards', resolve(opt.manifests)], { stdio: ['ignore', 'inherit', 'inherit'], env });
  } catch {
    console.error('baseline-record: run-regression.sh --verify-shards refused the manifests; the record carries a verified regression only');
    return 1;
  }
  const { outDir, cleanup } = buildAt(REPO, commit);
  let record;
  try {
    record = buildRecord({
      tag: opt.tag,
      outDir,
      gasDir: opt.gas,
      manifestsDir: opt.manifests,
      source: { commit, digest: sourceDigest(treeEntries(REPO, 'HEAD')), digestRule: SOURCE_DIGEST_RULE },
      forge: forgeVersion(),
      libraries: librariesAt(REPO, 'HEAD'),
      layoutText: readFileSync(LAYOUT_FILE),
    });
  } finally {
    cleanup();
  }
  const text = canonicalJson(record);
  const dest = join(REPO, rel);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, text);
  console.log(`wrote ${rel}: ${Object.keys(record.contracts).length} contracts, ${Object.keys(record.gas).length} gas actions, ${record.regression.chunks} regression chunks`);
  console.log(`record sha256 ${recordHash(text)}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
