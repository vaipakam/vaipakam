#!/usr/bin/env node
/**
 * signed-result.mjs — the one writer and the one reader of a deploy rehearsal
 * GitHub ran and signed (#5225 part 5).
 *
 * `.github/workflows/prepare-deploy.yml` builds, checks and rehearses the
 * commit a `deploy/<name>` tag names, joins what its jobs found into one file,
 * `signed.json`, and signs that file with GitHub's artifact attestations: the
 * repository, the workflow file, the commit and the tag are part of what is
 * signed, and nobody keeps a signing key. The file and everything it lists
 * stay on the tag's release.
 *
 *   network <tag>
 *       `testnet` or `mainnet`, from the tag's name: `deploy/testnets-<name>`
 *       or `deploy/mainnets-<name>`. Any other name is refused.
 *
 *   on-main --commit <sha>
 *       Refuse a commit that is not on the public `main`, fetched fresh.
 *
 *   join --tag <tag> --commit <sha> --run <rehearsal folder> --build-digest <hex>
 *        --saves <digest,digest,...> --archive <file> --out <folder>
 *       The signing job's step: refuse unless the rehearsal passed, on this
 *       commit, on the build the build job made, with every fork confirmed by
 *       a second provider and with exactly the saves its jobs handed on; then
 *       write `<out>/signed.json` and the files it lists beside it.
 *
 *   fetch <tag> [--dir <folder>]
 *       Download the tag's release into `<folder>/<name>` and verify it.
 *
 *   verify <tag> [--dir <folder>]
 *       Verify what was fetched. Prints the digest of `signed.json`.
 *
 *   unpack <tag> [--dir <folder>]
 *       Verify, then put the signed build where a deploy reads it. Refuses
 *       when a build is already there.
 *
 *   approval-text <tag> [--dir <folder>]
 *       Main networks only: the message the admin's hardware wallet signs. It
 *       is printed only after this command has itself built the commit from a
 *       clean checkout with no build in it, and that second build has the
 *       signed build digest. An unpacked build of GitHub's would only compare
 *       GitHub with itself, so one that is already there is refused. It holds for
 *       {@link APPROVAL_HOURS} hours. The answer goes beside `signed.json` as
 *       `approval.json`: {"message": "...", "signature": "0x..."}.
 *
 * {@link readSigned} accepts a file only when all of these hold:
 *   1. `gh attestation verify` accepts it for this repository, this workflow,
 *      this tag, this commit as both the source and the workflow's own commit,
 *      on a runner GitHub hosts;
 *   2. the commit is on the public `main`, fetched now. A tag on a commit
 *      outside `main` can carry a workflow of its own, so this is not left to
 *      the workflow;
 *   3. what it says about itself is the tag and commit asked for;
 *   4. for a main network, the admin's signed message is there, says exactly
 *      what `approval-text` prints, and has not run out.
 * What the deploy compares with the present tree (digests, plan, inputs, age
 * of the forks) stays with `rehearsal-gate.mjs` and `predeploy-verdict.mjs`,
 * which both read signed results through this module alone.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOLDERS, INDEXES, buildDigest, buildFiles, openBuild } from './build-output.mjs';
import { readPlain } from './plain-archive.mjs';
import { REPO_ROOT, treeDigest } from './rehearsal-tree.mjs';

export const REPOSITORY = 'vaipakam/vaipakam';
export const WORKFLOW = `${REPOSITORY}/.github/workflows/prepare-deploy.yml`;
export const KIND = 'vaipakam-signed-deploy-result';
export const VERSION = 1;
export const APPROVAL_HOURS = 24;
/** Where `fetch` puts a tag's release, and where the deploy scripts look. */
export const DEFAULT_SIGNED = join(REPO_ROOT, 'contracts', 'deployments', '.forge-test', 'signed');
const CONTRACTS_DIR = join(REPO_ROOT, 'contracts');
const MAINNET_SETTINGS = join(CONTRACTS_DIR, 'deployments', 'mainnets.settings.env');

const SIGNED = 'signed.json';
const SIGNATURE = 'signed.sigstore.json';
const ARCHIVE = 'build.tar.gz';
/** What the rehearsal folder gives the release, beside the build archive. */
const FROM_RUN = ['verdict.json', 'report.md', 'plan.txt', 'build-files.txt', 'fork-agreement.json', 'live-code.json'];

const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const run = (cmd, args, options = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26, ...options });

/** A deploy tag's network and the name its folder gets; anything else throws. */
export function readTag(tag) {
  const m = /^deploy\/((testnet|mainnet)s-[a-z0-9][a-z0-9.-]{0,60})$/.exec(tag ?? '');
  if (!m) throw new Error(`"${tag ?? ''}" is not a deploy tag: deploy/testnets-<name> or deploy/mainnets-<name>, in small letters, digits, dots and dashes`);
  return { tag, name: m[1], network: m[2] };
}

/** Refuses a commit that is not on the public main as it is now. */
export function requireOnMain(commit, exec = run) {
  if (!COMMIT.test(commit ?? '')) throw new Error('no commit was named');
  const git = (...args) => exec('git', ['-C', REPO_ROOT, ...args]);
  // Named by address: a remote called origin can point anywhere.
  try {
    git('fetch', '--quiet', '--no-tags', `https://github.com/${REPOSITORY}.git`, '+refs/heads/main:refs/vaipakam/public-main');
  } catch {
    throw new Error('the public main could not be fetched, so nothing shows that the commit is on it');
  }
  try {
    git('merge-base', '--is-ancestor', commit, 'refs/vaipakam/public-main');
  } catch {
    throw new Error(`commit ${commit} is not on the public main`);
  }
}

/** The arguments of the one attestation check every signed file passes. */
export const attestationArgs = (file, bundle, { tag, commit }) => [
  'attestation', 'verify', file,
  '--bundle', bundle,
  '--repo', REPOSITORY,
  '--signer-workflow', WORKFLOW,
  '--source-ref', `refs/tags/${tag}`,
  '--source-digest', commit,
  '--signer-digest', commit,
  '--deny-self-hosted-runners',
  '--format', 'json',
];

/** The message a main network's admin signs. One text, so one comparison. */
export const approvalText = (signed, digest, until) =>
  [
    'Vaipakam deploy approval',
    `Tag: ${signed.tag}`,
    `Commit: ${signed.commit}`,
    `Networks: ${signed.rehearsal.chains.join(', ')}`,
    `Build: ${signed.rehearsal.buildDigest}`,
    `Second build, made without GitHub: ${signed.rehearsal.buildDigest}`,
    `Plan: ${signed.rehearsal.planDigest}`,
    `Inputs: ${signed.rehearsal.inputDigest}`,
    `Signed result: ${digest}`,
    `Valid until: ${new Date(until * 1000).toISOString()}`,
  ].join('\n');

/** The admin's address, as the committed settings of the main networks state it. */
function adminAddress(settingsFile) {
  if (!existsSync(settingsFile)) throw new Error('deployments/mainnets.settings.env does not exist, so no admin address is known to have signed');
  const m = /^ADMIN_ADDRESS=(0x[0-9a-fA-F]{40})\s*$/m.exec(readFileSync(settingsFile, 'utf8'));
  if (!m) throw new Error('deployments/mainnets.settings.env states no ADMIN_ADDRESS');
  return m[1];
}

/** Refuses a main-network result the admin has not approved, or no longer approves. */
export function requireApproval(dir, signed, digest, nowSec, { exec = run, settingsFile = MAINNET_SETTINGS } = {}) {
  const file = join(dir, 'approval.json');
  if (!existsSync(file)) throw new Error('a main network also needs the message the admin\'s hardware wallet signed (approval.json, see approval-text)');
  const { message, signature } = JSON.parse(readFileSync(file, 'utf8'));
  const until = Date.parse(/^Valid until: (.+)$/m.exec(message ?? '')?.[1] ?? '') / 1000;
  if (!Number.isInteger(until) || message !== approvalText(signed, digest, until)) throw new Error('the admin\'s message is not about this signed result');
  if (nowSec >= until) throw new Error('the admin\'s message has run out; sign a new one');
  if (until > nowSec + APPROVAL_HOURS * 3600) throw new Error(`the admin's message is valid for longer than ${APPROVAL_HOURS} hours`);
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature ?? '')) throw new Error('approval.json holds no signature');
  const admin = adminAddress(settingsFile);
  try {
    exec('cast', ['wallet', 'verify', '--address', admin, message, signature]);
  } catch {
    throw new Error(`the message is not signed by the admin address ${admin}`);
  }
}

/**
 * The signed result of `tag` under `root`, checked as the header says, for
 * the commit checked out here. Throws with the reason it is not accepted.
 * `approval: false` leaves out rule 4, for the steps before the admin signs.
 */
export function readSigned(tag, { root = DEFAULT_SIGNED, commit = treeDigest().commit, nowSec = Math.floor(Date.now() / 1000), approval = true, exec = run, settingsFile } = {}) {
  const { name, network } = readTag(tag);
  const dir = join(root, name);
  const file = join(dir, SIGNED);
  const bundle = join(dir, SIGNATURE);
  for (const f of [file, bundle]) if (!existsSync(f)) throw new Error(`${f} is missing: fetch the tag's signed result first (signed-result.mjs fetch ${tag})`);
  requireOnMain(commit, exec);
  try {
    exec('gh', attestationArgs(file, bundle, { tag, commit }));
  } catch (e) {
    const why = String(e.stderr ?? '').trim().split('\n').pop();
    throw new Error(`GitHub's signature does not cover this file for tag ${tag} and commit ${commit}${why ? `: ${why}` : ''}`);
  }
  const text = readFileSync(file);
  const signed = JSON.parse(text.toString('utf8'));
  if (signed.kind !== KIND || signed.version !== VERSION) throw new Error('it is not a signed deploy result this checkout can read');
  if (signed.tag !== tag || signed.commit !== commit || signed.network !== network) throw new Error('it speaks of another tag, commit or network');
  const digest = sha256(text);
  if (network === 'mainnet' && approval) requireApproval(dir, signed, digest, nowSec, { exec, ...(settingsFile ? { settingsFile } : {}) });
  return { dir, path: file, sha256: digest, signed };
}

/** Everything in which a rehearsal's folder is not what its jobs must have made. Pure. */
export function joinProblems(verdict, agreement, { commit, network, buildDigest: built, saves }) {
  const out = [];
  if (verdict.kind !== 'vaipakam-deploy-rehearsal-verdict' || verdict.result !== 'pass') out.push(`the rehearsal did not pass (${verdict.failedStage || verdict.result || 'no result'})`);
  if (verdict.predeploy !== 'elsewhere') out.push('the rehearsal was not one made for signing (--for-signing)');
  if (verdict.network !== network) out.push(`the rehearsal was of ${verdict.network || 'no network'}, and the tag names ${network}`);
  if (verdict.commit !== commit) out.push(`the rehearsal ran on commit ${verdict.commit || 'none'}, and the tag names ${commit}`);
  if (!HEX64.test(built ?? '') || verdict.buildDigest !== built) out.push('the rehearsal did not run on the build the build job made');
  if ((verdict.saves ?? []).join(',') !== saves.join(',')) out.push('the saves the rehearsal went through are not the ones its jobs handed on');
  const agreed = new Map(agreement.map((a) => [a.chain, a.block]));
  for (const f of verdict.forks ?? []) {
    if (!Object.keys(f.nonces ?? {}).length) out.push(`the rehearsal does not say how many transactions the signing roles had sent on ${f.chain}`);
    if (agreed.get(f.chain) !== f.forkBlock) out.push(`no second provider confirmed ${f.chain}'s fork block ${f.forkBlock}`);
  }
  if ((verdict.forks ?? []).length !== (verdict.chains ?? []).length || !verdict.chains?.length) out.push('the rehearsal does not state a fork for every network');
  return out;
}

/** The signing job's step; see the header. */
export function joinResult({ tag, commit, runDir, built, saves, archive, out }) {
  const { network } = readTag(tag);
  // The run's folder was made by jobs that ran packages and deploy code, so
  // no link in it is followed (plain-archive.mjs).
  const verdict = JSON.parse(readPlain(join(runDir, 'verdict.json'), 'verdict.json').toString('utf8'));
  const agreement = JSON.parse(readPlain(join(runDir, 'fork-agreement.json'), 'fork-agreement.json').toString('utf8'));
  const problems = joinProblems(verdict, agreement, { commit, network, buildDigest: built, saves });
  if (problems.length) throw new Error(problems.join('; '));
  mkdirSync(out, { recursive: true });
  const files = {};
  const add = (from, name) => {
    const content = readPlain(from, name);
    writeFileSync(join(out, name), content);
    files[name] = sha256(content);
  };
  for (const f of FROM_RUN) add(join(runDir, f), f);
  if (sha256(readFileSync(join(out, 'build-files.txt'))) !== built) throw new Error('the list of build files is not the one the build digest stands for');
  if (sha256(readFileSync(join(out, 'plan.txt'))) !== verdict.planDigest) throw new Error('the plan is not the one the rehearsal ran');
  add(join(CONTRACTS_DIR, 'deployments', `${network}s.settings.env`), `${network}s.settings.env`);
  add(archive, ARCHIVE);
  const signed = {
    kind: KIND, version: VERSION, tag, commit, network,
    // The jobs this one waited for; the workflow's `needs` is what proves it,
    // and the workflow file at this commit is part of the signature.
    predeploy: { mode: network === 'mainnet' ? 'full' : 'default', treeDigest: verdict.treeDigest },
    rehearsal: verdict,
    files,
  };
  writeFileSync(join(out, SIGNED), `${JSON.stringify(signed, null, 1)}\n`);
}

/** Download the release of `tag`. Everything it brings is untrusted until read. */
function fetchRelease(tag, root) {
  const { name } = readTag(tag);
  const dir = join(root, name);
  const incoming = `${dir}.incoming`;
  rmSync(incoming, { recursive: true, force: true });
  mkdirSync(incoming, { recursive: true });
  const base = `https://github.com/${REPOSITORY}/releases/download/${encodeURIComponent(tag)}`;
  const get = (asset) => {
    try {
      run('curl', ['-sSfL', '--proto', '=https', '--proto-redir', '=https', '--retry', '3', '--max-time', '900', '--max-filesize', '2147483648', '-o', join(incoming, asset), `${base}/${asset}`]);
    } catch {
      throw new Error(`${asset} could not be downloaded from the release of ${tag}`);
    }
  };
  get(SIGNED);
  get(SIGNATURE);
  for (const [f, hash] of Object.entries(JSON.parse(readFileSync(join(incoming, SIGNED), 'utf8')).files ?? {})) {
    if (f !== basename(f) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f)) throw new Error('the release lists a file with a name that is not one');
    get(f);
    if (sha256(readFileSync(join(incoming, f))) !== hash) throw new Error(`${f} is not the file the signed result lists`);
  }
  // A main network's approval is made on this side and stays.
  if (existsSync(join(dir, 'approval.json'))) copyFileSync(join(dir, 'approval.json'), join(incoming, 'approval.json'));
  rmSync(dir, { recursive: true, force: true });
  renameSync(incoming, dir);
}

/** Put the signed build under contracts/, and check it file by file. */
export function unpack({ dir, signed }, contractsDir = CONTRACTS_DIR) {
  const archive = join(dir, ARCHIVE);
  if (sha256(readFileSync(archive)) !== signed.files[ARCHIVE]) throw new Error('the build archive is not the one the signed result lists');
  openBuild(archive, signed.rehearsal.buildDigest, contractsDir);
}

/** The digest of a build this machine makes itself, now, from a clean checkout. */
export function ownBuildDigest({ contractsDir = CONTRACTS_DIR, exec = run } = {}) {
  for (const f of [...FOLDERS, ...INDEXES.map((i) => dirname(i))]) {
    if (existsSync(join(contractsDir, f))) throw new Error(`contracts/${f} is there already; the second build is made by this command alone, so move it away first`);
  }
  if (exec('git', ['-C', contractsDir, 'status', '--porcelain']).trim()) throw new Error('the checkout has changes, so a build of it is not a build of the commit');
  exec('forge', ['build', '--skip', 'test'], { cwd: contractsDir });
  exec('node', ['script/storage-layout-guard.mjs', 'check'], { cwd: contractsDir });
  return buildDigest(buildFiles(contractsDir));
}

export function main(argv = process.argv.slice(2)) {
  const [cmd, ...args] = argv;
  const option = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const tag = args[0] && !args[0].startsWith('--') ? args[0] : option('--tag');
  const root = resolve(option('--dir') ?? DEFAULT_SIGNED);
  try {
    switch (cmd) {
      case 'network':
        console.log(readTag(tag).network);
        return 0;
      case 'on-main':
        requireOnMain(option('--commit'));
        console.log(`  ✓ ${option('--commit')} is on the public main`);
        return 0;
      case 'join':
        joinResult({
          tag, commit: option('--commit'), runDir: resolve(option('--run') ?? ''), built: option('--build-digest'),
          saves: (option('--saves') ?? '').split(',').filter(Boolean), archive: resolve(option('--archive') ?? ''), out: resolve(option('--out') ?? ''),
        });
        console.log('  ✓ the parts belong together; signed.json written');
        return 0;
      case 'fetch':
      case 'verify':
      case 'unpack': {
        if (cmd === 'fetch') fetchRelease(tag, root);
        const found = readSigned(tag, { root, approval: cmd === 'verify' });
        if (cmd === 'unpack') unpack(found);
        console.log(`  ✓ ${tag} (${found.signed.commit}): signed by GitHub, on main${cmd === 'unpack' ? ', build unpacked' : ''}`);
        console.log(found.sha256);
        return 0;
      }
      case 'approval-text': {
        const found = readSigned(tag, { root, approval: false });
        if (found.signed.network !== 'mainnet') throw new Error('only a main network needs an approval');
        if (ownBuildDigest() !== found.signed.rehearsal.buildDigest) throw new Error('this machine\'s own build is not the signed one; do not sign');
        console.log(approvalText(found.signed, found.sha256, Math.floor(Date.now() / 1000) + APPROVAL_HOURS * 3600));
        return 0;
      }
      default:
        console.error('usage: signed-result.mjs network|fetch|verify|unpack|approval-text <tag> [--dir <folder>] | on-main --commit <sha> | join --tag <tag> --commit <sha> --run <folder> --build-digest <hex> --saves <list> --archive <file> --out <folder>');
        return 2;
    }
  } catch (e) {
    console.error(`  ✗ signed result: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = main();
