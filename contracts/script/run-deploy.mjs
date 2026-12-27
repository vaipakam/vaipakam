#!/usr/bin/env node
/**
 * The sending program: runs a rehearsed plan, line by line (#5225 part 6,
 * design docs/DesignsAndPlans/DeployRehearsalDesign.md section 18).
 *
 *   run --tag <deploy tag> --state <folder> [--answer "line <n> repeat|done"]
 *       On the sending machine. Verifies the result GitHub signed for the tag
 *       (signed-result.mjs), takes the plan out of it, checks that the signed
 *       files, the checkout and the build here are still the signed ones and,
 *       until the first broadcast has begun, that the rehearsal is not older than a
 *       day, that every network answers with its own chain id, and runs the plan's lines on
 *       the live test networks. A main network is refused: its deploys are
 *       signed on a hardware wallet, which this program does not do.
 *   line --state <folder> --plan <file> --line <n> --local-url <loopback URL>
 *        [--deploy-script <file>] [--env-file <file>]
 *       One line on a local copy of its network. The rehearsal driver runs
 *       every deploy step and hand command through this, so what a rehearsal
 *       proves is the program that sends.
 *
 * Every line has a folder under the state folder. progress.jsonl is written
 * and flushed to the disk before a line starts and after it ends:
 *
 *   - a finished line is never run again;
 *   - the first line that fails ends the run, and nothing after it starts;
 *   - a line that started and did not finish stops the next run too, until a
 *     person has read the chain and says which it is: `line <n> repeat` or
 *     `line <n> done`. Repeating is safe for the forge broadcasts in it,
 *     because each one goes through the line's ledger (broadcast-ledger.mjs),
 *     which never sends a transaction twice and goes on at the exact next
 *     nonce. Every single send from the shell goes through it too
 *     (`vk_cast_send`).
 *
 * Before the contracts phase of a network has begun to send, giving up costs
 * nothing: start again with a new run. After it, go on from here or give up
 * all networks of that deploy, because their planned addresses are used.
 *
 * Output goes to the line's log with every secret and every address of a node
 * masked.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, createWriteStream, existsSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { settleDisk, unfinishedCalls, writeDurable } from './broadcast-ledger.mjs';
import { buildDigest, buildFiles } from './build-output.mjs';
import { CHAINS, CONTRACTS_DIR, REPO_ROOT } from './deploy-plan.mjs';
import { compareLive } from './live-code.mjs';
import { readPlain } from './plain-archive.mjs';
import { forkAgeProblem } from './rehearsal-gate.mjs';
import { readSigned, readTag } from './signed-result.mjs';

const SCRIPT_DIR = join(CONTRACTS_DIR, 'script');
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The plan's lines that do something: `{ n, kind, words, text }`, numbered as in the file. */
export function planLines(text) {
  const out = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const words = line.split(/\s+/);
    if (words[0] === 'chains') return;
    const n = i + 1;
    if (!['step', 'cmd', 'clock', 'relay', 'manual'].includes(words[0])) throw new Error(`plan line ${n} is of no known kind`);
    const item = { n, kind: words[0], words };
    if (words[0] === 'cmd') {
      const at = raw.indexOf('-- ');
      if (words[2] !== '--' || at === -1) throw new Error(`plan line ${n} is a hand command without its text`);
      item.text = raw.slice(at + 3);
    }
    out.push(item);
  });
  return out;
}

export const planChains = (text) => (/^chains\s+(.+)$/m.exec(text)?.[1] ?? '').trim().split(/\s+/).filter(Boolean);

/** Where the run stands: one JSON line per event, each on the disk before the next thing happens. */
export class Progress {
  constructor(state) {
    mkdirSync(state, { recursive: true, mode: 0o700 });
    this.file = join(state, 'progress.jsonl');
    this.last = new Map();
    /** When each line was started for the first time. */
    this.first = new Map();
    if (!existsSync(this.file)) return;
    const lines = readFileSync(this.file, 'utf8').split('\n');
    lines.forEach((l, i) => {
      if (!l) return;
      let e;
      try {
        e = JSON.parse(l);
      } catch {
        // Only the very last write can be cut off, and it says nothing that
        // was acted on: an event is on the disk before the next step.
        if (lines.slice(i + 1).some(Boolean)) throw new Error('progress.jsonl is damaged; a person has to read it');
        return;
      }
      this.keep(e);
    });
  }

  keep(e) {
    if (!e.line) return;
    this.last.set(e.line, e);
    if (!this.first.has(e.line)) this.first.set(e.line, e.at);
  }

  write(what) {
    const event = { ...what, at: new Date().toISOString() };
    const fd = openSync(this.file, 'a+', 0o600);
    try {
      // An entry a power cut left half written is taken off, not built upon.
      const text = readFileSync(fd);
      const whole = text.lastIndexOf(0x0a) + 1;
      if (whole !== text.length) ftruncateSync(fd, whole);
      appendFileSync(fd, `${JSON.stringify(event)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    this.keep(event);
  }

  isDone(n) {
    return this.last.get(n)?.event === 'done';
  }

  /** The line that started and did not finish, if there is one. */
  underWay() {
    for (const [n, e] of this.last) if (e.event !== 'done') return n;
    return null;
  }
}

/** The person's answer about a line under way: `line <n> repeat` or `line <n> done`. */
export function readAnswer(text) {
  if (!text) return null;
  const m = /^line ([1-9][0-9]{0,4}) (repeat|done)$/.exec(text.trim());
  if (!m) throw new Error('an answer is written `line <number> repeat` or `line <number> done`');
  return { line: Number(m[1]), what: m[2] };
}

/** A writer's filter: every secret value and every node address replaced. */
export function masker(values) {
  const secrets = [...new Set(values.filter((v) => v && v.length >= 8))].sort((a, b) => b.length - a.length);
  return (line) => {
    let out = line;
    for (const s of secrets) out = out.split(s).join('<secret>');
    return out.replace(/\b(https?|wss?):\/\/[^\s"')]+/g, (u) => (LOOPBACK.test(u) ? u : '<url>'));
  };
}

/** The values in a NAME=value file, quotes taken off. */
const fileValues = (file) =>
  readFileSync(file, 'utf8').split('\n').map((l) => /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*=(.*)$/.exec(l)?.[1].trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);

/** Runs a command in its own process group, its output masked into the file `log`, or onto stdout with none; resolves to its exit code. */
export function runLogged(cmd, args, { cwd, env, log, mask }) {
  return new Promise((done, fail) => {
    const out = log ? createWriteStream(log, { flags: 'a', mode: 0o600 }) : null;
    // Its own group: archive-manifest.mjs proves a stopped deploy dead by its
    // group, which must not be this program's.
    // bash with the plan's own lines (GitHub signed the plan, the owner
    // approved it) or this program's fixed reads. No path or setting is
    // written into a shell line: the reads take theirs as variables.
    // lgtm[js/shell-command-injection-from-environment, js/indirect-command-line-injection]
    // codeql[js/shell-command-injection-from-environment, js/indirect-command-line-injection]
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = (signal) => { try { process.kill(-child.pid, signal); } catch { /* already gone */ } };
    const onSignal = () => stop('SIGTERM');
    process.on('SIGTERM', onSignal);
    process.on('SIGINT', onSignal);
    const readers = [child.stdout, child.stderr].map((s) => {
      const r = createInterface({ input: s, crlfDelay: Infinity });
      r.on('line', (l) => (out ?? process.stdout).write(`${mask(l)}\n`));
      return new Promise((end) => r.on('close', end));
    });
    const off = () => { process.off('SIGTERM', onSignal); process.off('SIGINT', onSignal); };
    child.on('error', (e) => { off(); fail(e); });
    child.on('close', async (code, signal) => {
      off();
      await Promise.all(readers);
      const end = () => done(signal ? 1 : code);
      if (out) out.end(end);
      else end();
    });
  });
}

const tail = (file, n = 20) => (existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n').slice(-n).map((l) => `      ${l}`).join('\n') : '');

/** The names a deploy process may take from the service's own environment. */
const PASSED = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'CREDENTIALS_DIRECTORY'];

/** The live networks, as a plan line sees them. */
export function liveWorld({ tag, planFile, env = process.env, run = runLogged, wait = sleep, now = Date.now, relayHours = 3 }) {
  const clean = Object.fromEntries(PASSED.filter((n) => env[n]).map((n) => [n, env[n]]));
  const secretsFile = env.CREDENTIALS_DIRECTORY ? join(env.CREDENTIALS_DIRECTORY, 'deploy-secrets') : join(CONTRACTS_DIR, '.env');
  const mask = masker(existsSync(secretsFile) ? fileValues(secretsFile) : []);
  const bash = (text, ctx, vars = {}) => run('bash', [join(SCRIPT_DIR, 'with-env.sh'), '--network', 'testnet', `source script/lib/rehearsal.sh && set -eo pipefail\n${text}`], { cwd: CONTRACTS_DIR, env: { ...clean, ...vars, DEPLOY_LEDGER_DIR: ctx.dir }, log: ctx.log, mask });
  const url = (chain) => `"$${CHAINS[chain].prefix}_RPC_URL"`;
  const diamond = (chain) => `$(jq -er .diamond deployments/${chain}/addresses.json)`;
  /** What a read prints, through its own file so the log stays whole; null when it failed. */
  const textOf = async (text, ctx, vars = {}) => {
    const file = resolve(ctx.dir, 'read.out');
    rmSync(file, { force: true });
    const code = await bash(`{ ${text}\n} > "$READ_TO"`, ctx, { ...vars, READ_TO: file });
    return code === 0 && existsSync(file) ? readFileSync(file, 'utf8') : null;
  };
  const read = async (text, ctx) => (await textOf(text, ctx))?.trim().split('\n').pop() ?? null;
  const chainTime = (chain, ctx) => read(`cast block latest --field timestamp --rpc-url ${url(chain)}`, ctx);

  return {
    mask,
    read,
    settle: settleDisk,
    /** `<address> <hash of its code, or none>` per line, for the addresses in `list` (live-code.mjs). */
    codeHashes: (chain, list, ctx) => textOf(`while read -r a; do
  c=$(cast code "$a" --rpc-url ${url(chain)})
  if [ "$c" = 0x ]; then echo "$a none"; else echo "$a $(printf '%s' "$c" | tr A-F a-f | sha256sum | cut -c1-64)"; fi
done < "$READ_LIST"`, ctx, { READ_LIST: resolve(list) }),
    async step({ words }, ctx) {
      const [, chain, phase, ...rest] = words;
      // It changes no network: it rewrites packages/contracts for the apps,
      // with the workspace's own packages. The pull request that brings the
      // records to `main` does that; the sending machine has neither.
      if (phase === 'abi-sync') {
        ctx.say('left to the pull request with the records: nothing on a network');
        return 0;
      }
      const args = [join(SCRIPT_DIR, 'deploy-testnet.sh'), chain, '--phase', phase, ...rest];
      if (phase === 'contracts') args.push('--plan', planFile, '--signed', tag);
      return run('bash', args, { cwd: REPO_ROOT, env: { ...clean, DEPLOY_LEDGER_DIR: ctx.dir, ...(ctx.sendingSince ? { DEPLOY_SENDING_SINCE: String(ctx.sendingSince) } : {}) }, log: ctx.log, mask });
    },
    cmd: ({ text }, ctx) => bash(text, ctx),
    /** A rehearsal moves its clock; a live network's is waited for. */
    async clock({ words }, ctx) {
      const [, arg, chain = ctx.chains[0]] = words;
      const file = join(ctx.dir, 'target');
      // Worked out once: `+n` and `grace` count from when the line first ran.
      if (!existsSync(file)) {
        const q = {
          armed: `D=${diamond(chain)}; L=$(cast call "$D" 'getInteractionLaunchTimestamp()(uint256)' --rpc-url ${url(chain)} | cut -d' ' -f1); A=$(cast call "$D" 'getGovernorCommitState()(uint256,uint256,uint256,uint256)' --rpc-url ${url(chain)} | sed -n 1p | cut -d' ' -f1); test "$L" != 0 -a "$A" != 0; echo $((L + A * 86400))`,
          grace: `D=${diamond(chain)}; G=$(cast call "$D" 'getRewardGraceSeconds()(uint64)' --rpc-url ${url(chain)} | cut -d' ' -f1); N=$(cast block latest --field timestamp --rpc-url ${url(chain)}); echo $((N + G + 1))`,
        }[arg] ?? (/^@\d+$/.test(arg) ? `echo ${arg.slice(1)}` : /^\+\d+$/.test(arg) ? `N=$(cast block latest --field timestamp --rpc-url ${url(chain)}); echo $((N + ${arg.slice(1)}))` : null);
        if (!q) return 1;
        const target = await read(q, ctx);
        if (!/^\d+$/.test(target ?? '')) return 1;
        writeDurable(file, target);
      }
      const target = Number(readFileSync(file, 'utf8'));
      ctx.say(`waiting until ${chain}'s block time is ${new Date(target * 1000).toISOString()}`);
      for (;;) {
        const t = await chainTime(chain, ctx);
        if (/^\d+$/.test(t ?? '') && Number(t) >= target) return 0;
        await wait(60_000);
      }
    },
    /** Live, the message service delivers by itself: wait until the other network has armed the same day. */
    async relay({ words }, ctx) {
      const [, from, to] = words;
      const state = (c) => `cast call ${diamond(c)} 'getGovernorCommitState()(uint256,uint256,uint256,uint256)' --rpc-url ${url(c)} | sed -n 1p | cut -d' ' -f1`;
      const q = `a=$(${state(from)}); b=$(${state(to)}); d=$(cast call ${diamond(to)} 'getInteractionCurrentDay()(uint256,bool)' --rpc-url ${url(to)} | tr '\\n' ' '); test "$a" != 0 -a "$a" = "$b" -a "$(echo "$d" | awk '{print $NF}')" = true -a "$(echo "$d" | cut -d' ' -f1)" -ge "$b" && echo delivered`;
      const until = now() + relayHours * 3_600_000;
      ctx.say(`waiting until ${to} has received ${from}'s message`);
      while ((await read(q, ctx)) !== 'delivered') {
        if (now() >= until) {
          ctx.say(`${to} has not received it after ${relayHours} hours; nothing was sent meanwhile, start the run again to go on waiting`);
          return 'waiting';
        }
        await wait(120_000);
      }
      return bash(`CHAIN_SLUG=${to} forge script script/Launch.s.sol --sig 'requireLaunchable()' --rpc-url ${url(to)}`, ctx);
    },
  };
}

/** One local copy of a network, for the rehearsal driver. */
export function localWorld({ url, deployScript = join(SCRIPT_DIR, 'deploy-testnet.sh'), envFile = join(CONTRACTS_DIR, '.env'), env = process.env, run = runLogged }) {
  if (!LOOPBACK.test(url ?? '')) throw new Error('--local-url is not an address on this machine');
  const base = { ...env, VAIPAKAM_REHEARSAL_RPC_URL: url };
  // Onto stdout: the driver keeps the log of each step.
  const mask = masker(Object.entries(env).filter(([n]) => /_RPC_URL$|_KEY$|_TOKEN$/.test(n) && n !== 'VAIPAKAM_REHEARSAL_RPC_URL').map(([, v]) => v));
  return {
    mask,
    step: ({ words }, ctx) => run('bash', [deployScript, words[1], '--phase', words[2], ...words.slice(3), '--rehearse'], { cwd: REPO_ROOT, env: { ...base, DEPLOY_LEDGER_DIR: ctx.dir }, log: ctx.log, mask }),
    cmd: ({ text }, ctx) => run('bash', ['-c', `source '${SCRIPT_DIR}/lib/rehearsal.sh' && rehearsal_enter "$RPC" '${CONTRACTS_DIR}' '${envFile}' || exit 1; set -eo pipefail; ${text}`], { cwd: CONTRACTS_DIR, env: { ...base, REHEARSE: '1', VAIPAKAM_REHEARSAL: '1', RPC: url, DEPLOY_LEDGER_DIR: ctx.dir }, log: ctx.log, mask }),
  };
}

const lineName = (line) => `${String(line.n).padStart(3, '0')}-${line.words.slice(0, 3).filter((w) => /^[a-z0-9-]+$/i.test(w) && w !== '--').join('-')}`;

/** One line with its position. Returns true when it is done, false when the run has to stop. */
export async function runLine(line, { state, progress, world, chains = [], say = console.log, keepLog = true, sendingSince = null }) {
  const dir = join(state, 'lines', lineName(line));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = keepLog ? join(dir, 'output.log') : null;
  // The count of equal calls starts again with every run of the line
  // (broadcast-ledger.mjs); the calls themselves are kept.
  rmSync(join(dir, 'seen.json'), { force: true });
  const what = line.kind === 'cmd' ? `hand command on ${line.words[1]}` : line.words.slice(0, 3).join(' ');
  say(`→ line ${line.n}: ${what}`);
  progress.write({ line: line.n, event: 'start', what });
  let code;
  try {
    // Live only: that the line began, and the folders it is written in, outlast
    // a power cut before the line may send anything.
    world.settle?.(state);
    code = line.kind === 'manual' ? 'manual' : await world[line.kind](line, { dir, log, chains, sendingSince, say: (m) => say(`   ${m}`) });
  } catch (e) {
    say(`   ${world.mask(e.message)}`);
    code = 1;
  }
  if (code === 0) {
    progress.write({ line: line.n, event: 'done' });
    return true;
  }
  if (code === 'manual') say('   this line is a step for a person; do it, then answer `line N done`');
  progress.write({ line: line.n, event: code === 'waiting' ? 'waiting' : code === 'manual' ? 'manual' : 'failed' });
  if (code !== 'waiting' && code !== 'manual') say(`✗ line ${line.n} stopped the run; nothing after it was started\n${log ? tail(log) : ''}`);
  return false;
}

/** The whole plan from where it stands. Returns 0 when every line is done. */
export async function runPlan({ text, state, world, answer, say = console.log }) {
  const progress = new Progress(state);
  const lines = planLines(text);
  const chains = planChains(text);
  const stopped = progress.underWay();
  if (answer && answer.line !== stopped) throw new Error(stopped === null ? 'no line is under way, so there is nothing to answer' : `the line under way is ${stopped}, not ${answer.line}`);
  // A wait and the reads of a relay line send nothing, so they need no answer.
  const harmless = stopped !== null && ['clock', 'relay'].includes(lines.find((l) => l.n === stopped)?.kind);
  if (stopped !== null && !answer && !harmless) {
    say(`line ${stopped} was started and did not finish. Read the chain first: which of its transactions are there, and is one still waiting? Then answer \`line ${stopped} repeat\` or \`line ${stopped} done\`.`);
    return 3;
  }
  if (answer?.what === 'done') {
    // The ledger's own word goes first: a broadcast it saw begin and not end
    // is not finished by saying so. Repeating the line sends only what the
    // chain does not hold.
    const open = unfinishedCalls(join(state, 'lines', lineName(lines.find((l) => l.n === stopped))));
    if (open.length) throw new Error(`line ${stopped} left ${[...new Set(open)].join(', ')} half sent, so it is not done; answer \`line ${stopped} repeat\`: what is on the chain is not sent again`);
  }
  if (answer?.what === 'done') progress.write({ line: stopped, event: 'done', by: 'a person, after reading the chain' });
  if (answer?.what === 'repeat') progress.write({ line: stopped, event: 'repeat', by: 'a person, after reading the chain' });
  for (const line of lines) {
    if (progress.isDone(line.n)) continue;
    if (!(await runLine(line, { state, progress, world, chains, say, sendingSince: sendingSince({ text, state, progress }) }))) return 1;
  }
  say(`✓ every line of the plan is done (${lines.length})`);
  return 0;
}

/**
 * Since when this run may have sent something, in unix seconds; null when it
 * has sent nothing. The one answer for the whole deploy: the age of the
 * rehearsal is asked until then and never after, on every network of the plan
 * (`requireSigned` here, the gate of each contracts phase through
 * DEPLOY_SENDING_SINCE), so a network whose own turn comes later is not
 * refused half way. Only the lines before a network's
 * first broadcast are known not to: a preflight, and a contracts phase whose
 * folder holds no ledger entry (broadcast-ledger.mjs writes one before forge
 * starts). Any other line that was started counts as sent.
 */
export function sendingSince({ text, state, progress = new Progress(state) }) {
  const from = planLines(text).filter((l) => progress.last.has(l.n)).filter((l) => {
    if (l.kind !== 'step' || !['preflight', 'contracts'].includes(l.words[2])) return true;
    const dir = join(state, 'lines', lineName(l));
    return existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.json') && f !== 'seen.json');
  }).map((l) => Math.floor(Date.parse(progress.first.get(l.n)) / 1000));
  return from.length ? Math.min(...from) : null;
}

const option = (args, n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);

const digestOf = (file) => createHash('sha256').update(readPlain(file)).digest('hex');

/**
 * Everything on this machine that must still be what GitHub signed, asked at
 * every start of a run before anything is sent. The signature is checked when
 * the result is read; what is used are the files beside it, the checkout and
 * the unpacked build, and any of those can have changed since. `began` says
 * that a line of the plan has already started, so this deploy's own records may
 * have changed. `sent` says that something may be on a network ({@link sendingSince}):
 * then going on is allowed whatever the rehearsal's age, because stopping half
 * way is worse.
 */
export function requireSigned({ dir, signed, chains, began, sent, nowSec = Math.floor(Date.now() / 1000), repoRoot = REPO_ROOT, contractsDir = CONTRACTS_DIR, exec = execFileSync }) {
  for (const [name, hash] of Object.entries(signed.files)) {
    if (!existsSync(join(dir, name)) || digestOf(join(dir, name)) !== hash) throw new Error(`${name} is not the file GitHub signed`);
  }
  const settings = `${signed.network}s.settings.env`;
  if (!signed.files[settings] || digestOf(join(contractsDir, 'deployments', settings)) !== signed.files[settings]) throw new Error(`deployments/${settings} is not the one GitHub signed`);
  if (!signed.files['plan.txt'] || !signed.files['live-code.json']) throw new Error('the signed result does not list the plan and the expected code');
  // A deploy writes its own networks' records and nothing else in the tree.
  const own = (p) => began && (p === 'contracts/deployments/archive-manifest.json' || chains.some((c) => p.startsWith(`contracts/deployments/${c}/`)));
  const changed = exec('git', ['-C', repoRoot, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean).map((e) => e.slice(3)).filter((p) => !own(p));
  if (changed.length) throw new Error(`the checkout differs from the signed commit outside this deploy's own records: ${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ` and ${changed.length - 3} more` : ''}`);
  if (buildDigest(buildFiles(contractsDir)) !== signed.rehearsal.buildDigest) throw new Error('the build here is not the one GitHub signed');
  const age = sent ? '' : forkAgeProblem(signed.rehearsal, nowSec);
  if (age) throw new Error(`${age}, and this run has sent nothing yet; rehearse again`);
}

/**
 * Refuses to begin where a signing role has sent anything since the forks were
 * taken. The addresses of the new contracts follow from the sender's
 * transaction count, so one transaction in between moves them, and the
 * comparison after the deploy (live-code.mjs) would find out too late. It
 * happened between two of our own rehearsals: the admin role had answered a
 * price change on one network. Read from the live networks, before any line.
 */
export async function requireUnusedSenders({ forks, chains, world, dir }) {
  const moved = [];
  for (const c of chains) {
    const nonces = Object.entries(forks?.find((f) => f.chain === c)?.nonces ?? {});
    if (!nonces.length) throw new Error(`the signed result does not say how many transactions the signing roles had sent on ${c}`);
    for (const [address, was] of nonces) {
      if (!/^0x[0-9a-f]{40}$/.test(address) || !Number.isSafeInteger(was)) throw new Error(`the signed result's transaction counts on ${c} do not read as counts`);
      const is = await world.read(`cast nonce ${address} --rpc-url "$${CHAINS[c].prefix}_RPC_URL"`, { dir, log: join(dir, 'output.log') });
      if (!/^\d+$/.test(is ?? '')) throw new Error(`the transaction count of ${address} on ${c} could not be read; nothing was sent`);
      if (Number(is) !== was) moved.push(`${address} on ${c} (${was} then, ${is} now)`);
    }
  }
  if (moved.length) throw new Error(`a signing role was used since the rehearsal, so the new addresses would not be the rehearsed ones: ${moved.join(', ')}. Nothing was sent; rehearse again`);
}

async function runLive(args) {
  const tag = option(args, '--tag') ?? '';
  const state = option(args, '--state');
  if (!state) throw new Error('--state names the folder this run keeps its position in');
  if (readTag(tag).network !== 'testnet') throw new Error('this program sends to test networks only; a main network is signed on a hardware wallet');
  const { dir, sha256, signed } = readSigned(tag);
  const planFile = join(dir, 'plan.txt');
  const text = readFileSync(planFile, 'utf8');
  const chains = planChains(text);
  const known = chains.length && chains.every((c) => CHAINS[c]?.network === 'testnet');
  if (!known) throw new Error('the plan names a network this program does not send to');
  const home = join(resolve(state), readTag(tag).name);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const bound = join(home, 'signed-result.sha256');
  if (existsSync(bound) && readFileSync(bound, 'utf8') !== sha256) throw new Error('this run began with another signed result');
  if (!existsSync(bound)) writeDurable(bound, sha256);
  // forge reads this file by itself, and git ignores it.
  if (process.env.CREDENTIALS_DIRECTORY && existsSync(join(CONTRACTS_DIR, '.env'))) throw new Error('there is a contracts/.env here; on the sending machine every secret comes from the service');
  const progress = new Progress(home);
  const began = progress.last.size > 0;
  const sent = sendingSince({ text, state: home, progress }) !== null;
  requireSigned({ dir, signed, chains, began, sent });
  const world = liveWorld({ tag, planFile });
  const check = join(home, 'networks');
  mkdirSync(check, { recursive: true });
  for (const c of chains) {
    const got = await world.read(`cast chain-id --rpc-url "$${CHAINS[c].prefix}_RPC_URL"`, { dir: check, log: join(check, 'output.log') });
    if (got !== String(CHAINS[c].chainId)) throw new Error(`the address given for ${c} answers as network ${got ?? 'unknown'}; nothing was sent`);
  }
  if (!sent) await requireUnusedSenders({ forks: signed.rehearsal.forks, chains, world, dir: check });
  console.log(`${tag} at ${signed.commit}: ${chains.join(', ')}`);
  const code = await runPlan({ text, state: home, world, answer: readAnswer(option(args, '--answer')) });
  if (code !== 0) return code;
  return compareLive({ expectedFile: join(dir, 'live-code.json'), chains, world, dir: check, since: startedAt(home), out: join(home, 'live-code-result.json') });
}

/** When this run's first line started, in unix seconds. */
function startedAt(state) {
  const first = readFileSync(join(state, 'progress.jsonl'), 'utf8').split('\n')[0];
  return Math.floor(Date.parse(JSON.parse(first).at) / 1000);
}

async function runLocal(args) {
  const state = resolve(option(args, '--state') ?? '');
  const n = Number(option(args, '--line'));
  const line = planLines(readFileSync(option(args, '--plan'), 'utf8')).find((l) => l.n === n);
  if (!line || !['step', 'cmd'].includes(line.kind)) throw new Error(`plan line ${n} is no deploy step or hand command`);
  const world = localWorld({ url: option(args, '--local-url'), deployScript: option(args, '--deploy-script'), envFile: option(args, '--env-file') });
  const progress = new Progress(state);
  if (progress.isDone(n)) return 0;
  // On a local copy a repeat costs nothing, so no person is asked.
  return (await runLine(line, { state, progress, world, say: () => {}, keepLog: false })) ? 0 : 1;
}

export async function main(argv = process.argv.slice(2)) {
  const [cmd, ...args] = argv;
  try {
    if (cmd === 'run') return await runLive(args);
    if (cmd === 'line') return await runLocal(args);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    return 1;
  }
  console.error('usage: run-deploy.mjs run --tag <deploy tag> --state <folder> [--answer "line <n> repeat|done"] | line --state <folder> --plan <file> --line <n> --local-url <URL> [--deploy-script <file>] [--env-file <file>]');
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = await main();
