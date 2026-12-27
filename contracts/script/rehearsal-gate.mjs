#!/usr/bin/env node
/**
 * rehearsal-gate.mjs — the gate a real fresh deploy passes before its first
 * broadcast (#3896; deploy rehearsal design sections 8 and 18).
 *
 *   check --network <testnet|mainnet> --chain <slug> --plan <file>
 *         --input-digest <hex> [--verdicts <dir>] [--build <contracts dir>]
 *         [--signed <deploy tag>] [--now <unix>]
 *         [--without-rehearsal <reason>]
 *       Accepts when a rehearsal verdict under <dir> (default: every run under
 *       `contracts/deployments/.forge-test/rehearsal/`) passed, and its commit,
 *       tree digest, build digest, input digest, plan digest, network and
 *       chain set equal the present ones, the chain is in that set, and its forks were taken less
 *       than {@link MAX_AGE_HOURS} hours ago. Otherwise it prints, for the
 *       newest verdict found, every value that differs, and refuses.
 *
 *       The present values are worked out here, the same way the rehearsal
 *       records them: the commit and tree digest from `rehearsal-tree.mjs`,
 *       the build digest from `build-output.mjs` (the compiled output on disk:
 *       with no build here there is none, and the gate refuses),
 *       the plan digest as the plan file's SHA-256, the chain set from the
 *       plan's `chains` line. The input digest is passed in: the deploy script
 *       computes it right after it loads `.env`, before it derives anything,
 *       which is the point at which the rehearsal driver computes its own.
 *       The plan's `# desired <file> sha256 <hex>` line is checked too, so a
 *       desired-state file changed after the plan was made is refused.
 *
 *       `--signed <tag>` takes the verdict from the result GitHub signed for
 *       that tag instead (`signed-result.mjs`, #5225): signed by our workflow,
 *       for this tag and this commit, on the public main. The comparison is
 *       the same. A main network accepts nothing else, and its result also
 *       needs the message the admin's hardware wallet signed. A verdict whose
 *       pre-deploy check ran in another job (`predeploy: "elsewhere"`) counts
 *       only when it is signed, because only the signing job knows that the
 *       other job passed.
 *
 *       `--without-rehearsal <reason>` is the emergency override, for test
 *       networks only. It needs a
 *       reason with words in it; it still prints what differs, and its result
 *       carries the reason so the deploy can write it into the phase marker
 *       and the chain's history record.
 *
 *       On acceptance it prints one JSON line: the verdict's path and SHA-256
 *       (or the override), what was compared, and when.
 *
 * A verdict made here is a local file: the gate then guards against mistakes
 * (a deploy from another commit, other inputs, another plan, a stale
 * rehearsal), not against someone who means to skip it. A signed result can't
 * be changed on this machine, but whoever controls the machine can still skip
 * the gate. Its refusal says so.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDigest, buildFiles, otherLocation } from './build-output.mjs';
import { REPO_ROOT, treeDigest } from './rehearsal-tree.mjs';
import { readSigned } from './signed-result.mjs';

const CONTRACTS_DIR = join(REPO_ROOT, 'contracts');

/**
 * How old a rehearsal's forks may be. Fixed by the design (section 25 item 5,
 * settled 2026-11-22): it changes by a change to the design, never by a flag,
 * so a verdict's own `maxAgeHours` is not read.
 */
export const MAX_AGE_HOURS = 24;

/** Where the rehearsal driver writes each run (`rehearse.sh`, VAIPAKAM_REHEARSAL_ROOT). */
export const DEFAULT_VERDICTS = join(CONTRACTS_DIR, 'deployments', '.forge-test', 'rehearsal');

export const NOT_A_LOCK =
  'The verdict is a local file: this gate guards against deploying something other than what was rehearsed, not against someone who means to skip it.';
export const STILL_NOT_A_LOCK =
  'A signed result cannot be changed on this machine, but this gate is no lock against someone who controls the machine that sends.';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * What a plan file says about itself: its digest, its chain set, and the
 * desired-state file it was made from with that file's hash.
 */
export function readPlan(text) {
  const lines = text.split('\n');
  let chains = null;
  let desired = null;
  for (const raw of lines) {
    const line = raw.trim();
    const d = /^#\s*desired\s+(\S+)\s+sha256\s+([0-9a-f]{64})\s*$/.exec(line);
    if (d && !desired) desired = { path: d[1], sha256: d[2] };
    if (!line || line.startsWith('#')) continue;
    const words = line.split(/\s+/);
    if (words[0] === 'chains' && !chains) chains = words.slice(1);
  }
  return { planDigest: sha256(text), chains, desired };
}

/** Why the forks a verdict was made on are too old to begin a deploy now; '' when they are not. */
export function forkAgeProblem(verdict, nowSec) {
  const taken = Number(verdict.forkTakenAt);
  if (!Number.isFinite(taken) || taken <= 0) return 'the verdict records no fork time';
  if (taken > nowSec + 300) return 'the verdict says its forks were taken in the future';
  const hours = (nowSec - taken) / 3600;
  return hours >= MAX_AGE_HOURS ? `the forks are ${hours.toFixed(1)} hours old; a verdict is valid for ${MAX_AGE_HOURS} hours` : '';
}

/**
 * Every value in which `verdict` differs from `present`, as one sentence
 * each. Empty means the verdict covers this deploy. `signed` says that the
 * verdict came out of a result GitHub signed.
 */
export function differences(verdict, present, nowSec, signed = false) {
  const out = [];
  if (verdict.kind !== 'vaipakam-deploy-rehearsal-verdict') return ['it is not a rehearsal verdict'];
  if (verdict.result !== 'pass') out.push(`the rehearsal did not pass (result ${verdict.result || 'none'}${verdict.failedStage ? `, at ${verdict.failedStage}` : ''})`);
  if (present.network === 'mainnet' && !signed) out.push('it was made on this machine; a main network takes only a result GitHub signed (--signed <deploy tag>)');
  if (verdict.predeploy === 'elsewhere' && !signed) out.push('its pre-deploy check was left to another job, and nothing here shows that the job passed');
  if (verdict.network !== present.network) out.push(`network: rehearsed ${verdict.network || 'none'}, deploying ${present.network}`);
  for (const k of ['commit', 'treeDigest', 'buildDigest', 'inputDigest', 'planDigest']) {
    if (!verdict[k] || verdict[k] !== present[k]) out.push(`${k}: rehearsed ${verdict[k] || 'none'}, now ${present[k] || 'none'}`);
  }
  const rehearsed = Array.isArray(verdict.chains) ? [...verdict.chains].sort() : [];
  const now = [...present.chains].sort();
  if (rehearsed.join(' ') !== now.join(' ')) out.push(`chain set: rehearsed ${rehearsed.join(' ') || 'none'}, the plan names ${now.join(' ')}`);
  if (!present.chains.includes(present.chain)) out.push(`${present.chain} is not in the plan's chain set (${now.join(' ')})`);
  const age = forkAgeProblem(verdict, nowSec);
  if (age) out.push(age);
  return out;
}

/** Every `verdict.json` one level under `dir` (one per rehearsal run), newest first. */
export function findVerdicts(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const f = join(dir, name, 'verdict.json');
    if (!existsSync(f)) continue;
    const text = readFileSync(f);
    let verdict;
    try {
      verdict = JSON.parse(text.toString('utf8'));
    } catch {
      continue;
    }
    out.push({ path: f, sha256: sha256(text), verdict, mtime: statSync(f).mtimeMs });
  }
  return out.sort((a, b) => (Number(b.verdict.forkTakenAt) || 0) - (Number(a.verdict.forkTakenAt) || 0) || b.mtime - a.mtime);
}

/**
 * The gate's decision: the first verdict with no difference, else a refusal
 * naming the differences of the newest one (the run the operator most likely
 * meant). An override accepts, carrying its reason and what differed.
 */
export function decide(found, present, nowSec, override) {
  const match = found.find((f) => differences(f.verdict, present, nowSec, f.signed).length === 0);
  if (match) return { ok: true, verdict: match };
  const newest = found[0];
  const diffs = newest ? differences(newest.verdict, present, nowSec, newest.signed) : ['no rehearsal verdict was found'];
  if (override !== undefined && present.network === 'mainnet') return { ok: false, newest, diffs: [...diffs, NO_OVERRIDE] };
  if (override !== undefined) {
    if (!/[A-Za-z]{3,}/.test(String(override).trim())) return { ok: false, newest, diffs, badOverride: true };
    return { ok: true, override: String(override).trim(), newest, diffs };
  }
  return { ok: false, newest, diffs };
}

const NO_OVERRIDE = 'a main network has no --without-rehearsal; an urgent fix of a live network goes through the Timelock';

/** The digest of the build on disk, or '' (saying why) when there is none. */
function presentBuild(contractsDir) {
  try {
    const elsewhere = otherLocation(contractsDir);
    if (elsewhere) throw new Error(elsewhere);
    return buildDigest(buildFiles(contractsDir));
  } catch (e) {
    console.error(`  · build output: ${e.message}`);
    return '';
  }
}

function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export function main(argv = process.argv.slice(2), now = Math.floor(Date.now() / 1000), { signedResult = readSigned } = {}) {
  const [cmd, ...args] = argv;
  if (cmd !== 'check') {
    console.error('usage: rehearsal-gate.mjs check --network <n> --chain <slug> --plan <file> --input-digest <hex> [--verdicts <dir>] [--build <contracts dir>] [--signed <deploy tag>] [--now <unix>] [--without-rehearsal <reason>]');
    return 2;
  }
  const network = option(args, '--network');
  const chain = option(args, '--chain');
  const planFile = option(args, '--plan');
  const inputDigest = option(args, '--input-digest');
  const verdicts = resolve(option(args, '--verdicts') ?? DEFAULT_VERDICTS);
  const nowSec = option(args, '--now') ? Number(option(args, '--now')) : now;
  const overrideAt = args.indexOf('--without-rehearsal');
  const override = overrideAt >= 0 ? (args[overrideAt + 1] ?? '') : undefined;

  if (!network || !chain || !/^[0-9a-f]{64}$/.test(inputDigest ?? '')) {
    console.error('  ✗ rehearsal gate: --network, --chain and --input-digest are required (the deploy script supplies them)');
    return 2;
  }
  // Without a plan there is nothing to compare; only the override can pass.
  let plan = null;
  const planProblems = [];
  if (!planFile) planProblems.push('no plan was named: pass --plan <the plan file the rehearsal ran>');
  else if (!existsSync(planFile)) planProblems.push(`the plan file ${planFile} does not exist`);
  else {
    plan = readPlan(readFileSync(planFile, 'utf8'));
    if (!plan.chains) planProblems.push(`the plan ${planFile} has no chains line`);
    if (!plan.desired) planProblems.push(`the plan ${planFile} names no desired-state file`);
    else {
      const p = isAbsolute(plan.desired.path) ? plan.desired.path : join(CONTRACTS_DIR, plan.desired.path);
      if (!existsSync(p)) planProblems.push(`the desired-state file ${plan.desired.path} the plan was made from is missing`);
      else if (sha256(readFileSync(p)) !== plan.desired.sha256) planProblems.push(`the desired-state file ${plan.desired.path} changed since the plan was made`);
    }
  }

  const { commit, digest } = treeDigest();
  const present = { network, chain, commit, treeDigest: digest, buildDigest: presentBuild(resolve(option(args, '--build') ?? CONTRACTS_DIR)), inputDigest, planDigest: plan?.planDigest ?? '', chains: plan?.chains ?? [] };
  // Chosen by naming the tag: a signed result that is not accepted never falls
  // back to a verdict made here.
  const tag = args.includes('--signed') ? (option(args, '--signed') ?? '') : undefined;
  let found = [];
  if (tag === undefined) found = findVerdicts(verdicts);
  else {
    try {
      const s = signedResult(tag, { commit, nowSec });
      found = [{ path: s.path, sha256: s.sha256, verdict: s.signed.rehearsal, signed: true }];
    } catch (e) {
      planProblems.push(`the signed result of ${tag || 'no tag'} is not accepted: ${e.message}`);
    }
  }
  if (planProblems.length && override !== undefined && network === 'mainnet') planProblems.push(NO_OVERRIDE);
  const result = planProblems.length
    ? override !== undefined && network !== 'mainnet' && /[A-Za-z]{3,}/.test(String(override).trim())
      ? { ok: true, override: String(override).trim(), diffs: planProblems }
      : { ok: false, diffs: planProblems, badOverride: override !== undefined && network !== 'mainnet' }
    : decide(found, present, nowSec, override);

  const rel = (p) => relative(REPO_ROOT, p);
  if (!result.ok) {
    console.error(`  ✗ rehearsal gate: no green rehearsal covers this deploy of ${chain}.`);
    if (result.newest) console.error(`    newest verdict: ${rel(result.newest.path)}`);
    for (const d of result.diffs) console.error(`    - ${d}`);
    if (result.badOverride) console.error('    --without-rehearsal needs a reason in words, which is written into the phase marker and the history record.');
    console.error(
      network === 'mainnet'
        ? '    Rehearse this commit, inputs and plan on GitHub (a deploy/mainnets-<name> tag) and pass --signed <that tag>.'
        : '    Rehearse this commit, inputs and plan (script/rehearse.sh, or a deploy/testnets-<name> tag and --signed), or, in an emergency, pass --without-rehearsal "<reason>".',
    );
    console.error(`    ${tag === undefined ? NOT_A_LOCK : STILL_NOT_A_LOCK}`);
    return 1;
  }
  const at = new Date(nowSec * 1000).toISOString();
  if (result.override !== undefined) {
    console.error(`  ! rehearsal gate overridden for ${chain}: ${result.override}`);
    for (const d of result.diffs) console.error(`    - not covered: ${d}`);
    console.log(JSON.stringify({ gate: 'overridden', reason: result.override, notCovered: result.diffs, chain, network, commit, treeDigest: digest, buildDigest: present.buildDigest, inputDigest, planDigest: present.planDigest, checkedAt: at }));
    return 0;
  }
  const v = result.verdict;
  console.error(`  ✓ rehearsal gate: ${rel(v.path)} covers this deploy of ${chain} (forks taken ${new Date(Number(v.verdict.forkTakenAt) * 1000).toISOString()})`);
  console.log(
    JSON.stringify({
      gate: 'passed',
      verdict: rel(v.path),
      verdictSha256: v.sha256,
      ...(v.signed ? { signedTag: tag } : {}),
      chain,
      network,
      commit,
      treeDigest: digest,
      buildDigest: present.buildDigest,
      inputDigest,
      planDigest: present.planDigest,
      chains: present.chains,
      forkTakenAt: Number(v.verdict.forkTakenAt),
      checkedAt: at,
    }),
  );
  return 0;
}

// The exit code is set, never forced with process.exit(): Node 24 can freeze
// for good in process.exit() while its compiler still works in the background
// (seen here about once in ten test runs), which would hold a deploy. Every
// program a deploy or a rehearsal calls ends this way.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = main();
