#!/usr/bin/env node
/**
 * predeploy-verdict.mjs — the pre-deploy check's own verdict, recorded once
 * per tree (#3896; deploy rehearsal design §18 "Tree digest", hardening
 * lesson 10).
 *
 * `predeploy-check.sh` reads a property of the tree, not of a chain, so a
 * deploy across several chains (and the rehearsal before it) need not run it
 * once per chain. A passing run records a verdict keyed by the tree digest
 * (`rehearsal-tree.mjs`), and the next step that needs the check reuses it
 * when it covers the present tree in a mode at least as strong.
 *
 *   start
 *       The tree digest and the context digest, printed as one JSON line.
 *       The check calls it before its first step.
 *   record --mode <default|full> --start <digest> --start-context <digest> [--dir <d>]
 *       After a passing run: writes the verdict with the check's context,
 *       unless the tree or the context changed while the check ran (either
 *       digest now differs from the one taken at start), in which case it
 *       says so and writes nothing.
 *   covers --mode default [--dir <d>]
 *       Exit 0 and print the verdict's path when a passing verdict (of the
 *       default or the full check) covers the present tree and the present
 *       context. Exit 1 with the reason otherwise.
 *
 *   covers --mode <default|full> --signed <deploy tag>
 *       The same from the result GitHub signed for the tag (#5225): the tree
 *       is the present one and the check it ran was at least as strong. The
 *       full check is accepted here, because the run is one the workflow made
 *       for this very commit and tag, and the signed result it belongs to is
 *       valid for a day only.
 *
 * Without a signed result only the default check is ever answered from a verdict. The full check
 * (mainnet) runs every time: its regression includes the live-fork suites,
 * which read live chains and the deployment records under
 * `contracts/deployments`, both outside the tree digest and outside anything
 * a verdict could pin. A full pass is still recorded, and covers a later
 * default step.
 *
 * The context is what outside the tree changes the default check's decision,
 * worked out in one place ({@link checkContext}): the forge version, forge's
 * own resolved configuration (which folds in foundry.toml, the profile, the
 * environment and contracts/.env; a profile can leave tests out), and every
 * FOUNDRY_* setting in the environment. A
 * storage-layout baseline (STORAGE_LAYOUT_BASE) names a file outside the
 * tree, so a run with one is never recorded or reused (predeploy-check.sh,
 * lib/predeploy-once.sh). The deployment records are outside the tree digest
 * by design (§18), so that a launch's later chains reuse the verdict after the
 * first chain writes its records; the one default step that reads them is the
 * LayerZero-residue lint over committed addresses.json files, which the
 * deploy writes from the tree's own code.
 *
 * The verdict is a local file under the ignored
 * `contracts/deployments/.forge-test/predeploy/`, outside the tree digest.
 * Like the rehearsal verdict it guards against mistakes, not against someone
 * who means to skip the check.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, treeDigest } from './rehearsal-tree.mjs';
import { readSigned } from './signed-result.mjs';

export const DEFAULT_DIR = join(REPO_ROOT, 'contracts', 'deployments', '.forge-test', 'predeploy');
export const KIND = 'vaipakam-predeploy-verdict';
const MODES = ['default', 'full'];

/** The toolchain a verdict was reached with: forge's version line. */
export function toolchain() {
  try {
    return execFileSync('forge', ['--version'], { encoding: 'utf8' }).split('\n')[0].trim();
  } catch {
    return 'forge unavailable';
  }
}

export const verdictPath = (dir, digest) => join(dir, `${digest}.json`);

/** Where forge writes, in its resolved configuration and in the environment. */
export const LOCATION_KEYS = ['out', 'cache_path'];
const LOCATION_ENV = new Set(['FOUNDRY_OUT', 'FOUNDRY_CACHE_PATH']);

/** Forge's resolved configuration without the location keys. Pure. */
export function withoutLocations(json) {
  const config = JSON.parse(json);
  for (const k of LOCATION_KEYS) delete config[k];
  return JSON.stringify(config);
}

/**
 * forge's own resolved configuration, as the check's forge sees it (run from
 * contracts/, like the check): foundry.toml, the selected profile, every
 * FOUNDRY_* / DAPP_* setting and contracts/.env, which forge loads by itself,
 * folded into one digest. Reading forge's answer instead of each source in
 * turn is what keeps a setting from reaching forge without reaching the
 * verdict (#3896).
 *
 * Where the output and the compile index are written ({@link LOCATION_KEYS})
 * is left out: it changes no decision of the check, and the check runs in
 * folders of its own (lib/predeploy-once.sh), whose verdict the deploy reads
 * back from the ordinary ones.
 */
export function forgeConfig() {
  try {
    const out = execFileSync('forge', ['config', '--json'], { cwd: join(REPO_ROOT, 'contracts'), encoding: 'utf8', maxBuffer: 1 << 26 });
    return createHash('sha256').update(withoutLocations(out)).digest('hex');
  } catch {
    return 'forge config unavailable';
  }
}

/** Everything outside the tree that changes what the check decides. */
export function checkContext({ env = process.env, tool = toolchain, config = forgeConfig } = {}) {
  const foundry = Object.keys(env)
    .filter((k) => k.startsWith('FOUNDRY_') && !LOCATION_ENV.has(k) && !(k === 'FOUNDRY_PROFILE' && env[k] === 'default'))
    .sort()
    .map((k) => `${k}=${env[k]}`);
  return { toolchain: tool(), forgeConfig: config(), foundry: foundry.join(' ') || 'none' };
}

/** The digest of a context, as `start` prints it and `record` compares it. */
export const contextDigest = (ctx) => createHash('sha256').update(JSON.stringify(ctx)).digest('hex');

/**
 * Why `verdict` does not cover `present` ({treeDigest, mode, context}), or ''
 * when it does. Every key of the present context must equal the verdict's.
 * A full step is never covered. Pure.
 */
export function whyNot(verdict, present) {
  if (present.mode === 'full') return 'the full check is never reused: its live-fork suites read chains and deployment records outside the tree';
  if (!verdict) return 'no pre-deploy verdict was recorded for this tree';
  if (verdict.kind !== KIND || verdict.result !== 'pass') return 'the recorded verdict is not a passing pre-deploy verdict';
  if (verdict.treeDigest !== present.treeDigest) return 'the recorded verdict is of another tree';
  for (const [k, v] of Object.entries(present.context ?? {})) {
    const was = verdict.context?.[k];
    if (was !== v) return `the verdict's ${k} was ${was ?? 'not recorded'}, now ${v}`;
  }
  return '';
}

/** Why a signed result's check does not cover a step, or ''. Pure. */
export function whyNotSigned(signed, { treeDigest: tree, mode }) {
  const p = signed.predeploy ?? {};
  if (p.treeDigest !== tree) return 'the signed pre-deploy check is of another tree';
  if (!MODES.includes(p.mode) || MODES.indexOf(p.mode) < MODES.indexOf(mode)) return `the signed pre-deploy check is the ${p.mode ?? 'missing'} one, and this step needs the ${mode} one`;
  return '';
}

function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export function main(argv = process.argv.slice(2), { now = () => new Date(), context = checkContext, signedResult = readSigned } = {}) {
  const [cmd, ...args] = argv;
  const dir = resolve(option(args, '--dir') ?? DEFAULT_DIR);
  const mode = option(args, '--mode');
  if (cmd === 'start') {
    const { commit, digest } = treeDigest();
    console.log(JSON.stringify({ commit, treeDigest: digest, contextDigest: contextDigest(context()) }));
    return 0;
  }
  if ((cmd === 'record' && !MODES.includes(mode)) || (cmd === 'covers' && mode !== 'default' && mode !== 'full')) {
    console.error(`  ✗ predeploy-verdict: --mode must be one of ${MODES.join(', ')}`);
    return 2;
  }
  if (cmd === 'record') {
    const start = option(args, '--start');
    const startContext = option(args, '--start-context');
    if (!/^[0-9a-f]{64}$/.test(start ?? '') || !/^[0-9a-f]{64}$/.test(startContext ?? '')) {
      console.error('  ✗ predeploy-verdict: record needs --start <digest> --start-context <digest>');
      return 2;
    }
    const { commit, digest } = treeDigest();
    if (digest !== start) {
      console.log('  · the tree changed while the pre-deploy check ran: no verdict recorded, the next step runs the check again');
      return 0;
    }
    // The context (forge, its resolved configuration, contracts/.env) is
    // outside the tree digest, so it is compared on its own: a verdict names
    // only the configuration the whole run saw.
    const ctx = context();
    if (contextDigest(ctx) !== startContext) {
      console.log('  · the forge configuration changed while the pre-deploy check ran: no verdict recorded, the next step runs the check again');
      return 0;
    }
    mkdirSync(dir, { recursive: true });
    const verdict = { kind: KIND, version: 1, result: 'pass', mode, commit, treeDigest: digest, context: ctx, passedAt: now().toISOString() };
    const f = verdictPath(dir, digest);
    // A full verdict is never replaced by a default one for the same tree.
    if (existsSync(f)) {
      try {
        const old = JSON.parse(readFileSync(f, 'utf8'));
        if (whyNot(old, { treeDigest: digest, mode: 'default', context: ctx }) === '' && MODES.indexOf(old.mode) > MODES.indexOf(mode)) {
          console.log(`  · ${relative(REPO_ROOT, f)} already records the ${old.mode} check for this tree`);
          return 0;
        }
      } catch {
        // An unreadable file is replaced.
      }
    }
    writeFileSync(`${f}.tmp`, `${JSON.stringify(verdict)}\n`);
    renameSync(`${f}.tmp`, f);
    console.log(`  ✓ pre-deploy verdict recorded for this tree: ${relative(REPO_ROOT, f)}`);
    return 0;
  }
  if (cmd === 'covers') {
    const { commit, digest } = treeDigest();
    const tag = args.includes('--signed') ? (option(args, '--signed') ?? '') : undefined;
    if (tag !== undefined) {
      let why;
      let found;
      try {
        found = signedResult(tag, { commit });
        why = whyNotSigned(found.signed, { treeDigest: digest, mode });
      } catch (e) {
        why = e.message;
      }
      if (why) {
        console.error(`  · ${why}`);
        return 1;
      }
      console.log(`signed for ${tag}`);
      return 0;
    }
    const f = verdictPath(dir, digest);
    let verdict = null;
    try {
      verdict = JSON.parse(readFileSync(f, 'utf8'));
    } catch {
      verdict = null;
    }
    const why = whyNot(verdict, { treeDigest: digest, mode, context: context() });
    if (why) {
      console.error(`  · ${why}`);
      return 1;
    }
    console.log(relative(REPO_ROOT, f));
    return 0;
  }
  console.error('usage: predeploy-verdict.mjs start | record --mode <m> --start <digest> --start-context <digest> | covers --mode <m> [--dir <d>] [--signed <deploy tag>]');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = main();
