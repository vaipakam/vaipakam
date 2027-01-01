#!/usr/bin/env node
/**
 * wave-nightly.mjs — the long tests of the wave branches, at night.
 *
 *   node .github/scripts/wave-nightly.mjs --start     # start what is due
 *   node .github/scripts/wave-nightly.mjs --judge     # say how the last night went
 *   node .github/scripts/wave-nightly.mjs --selftest
 *
 * --start: the first wave branch (wave 11 before wave 12) whose tip lacks a
 * part gets the parts it lacks: the full regression, the normal checks and
 * the browser and keeper scenarios. GitHub starts a workflow on a branch, not
 * on a commit, so a merge between two starts splits a night over two commits;
 * the next start then adds what the newer one lacks. One regression at a
 * time: it takes 16 machines, so nothing starts while another runs, on any
 * branch. A branch that did not move since its last night starts nothing.
 *
 * --judge: for each wave branch, the newest commit whose regression ended.
 * It fails, and names each red part, when one is red. `judged` says whether
 * every part of that night had ended; only then may the alert close.
 *
 * GitHub's own run list is the only record: nothing is stored.
 */
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WAVES = [11, 12];
// A wave branch ends in its time stamp, so a try-out branch beside it starts no night.
const BRANCH = /^claude\/batch-wave(\d+)-\d+$/;
const GATE = 'mainnet-gate.yml';
// The regression last: a start that breaks off before it is tried again.
const WORKFLOWS = ['ci.yml', 'app-e2e.yml', 'alpha05-e2e.yml', 'keeper-e2e.yml', 'protocol-e2e.yml', GATE];
// A launch check that passes only on release refs (mainnet-gate.yml).
const RELEASE_ONLY = 'Review findings closed (#3937)';
const FULL_JOB = /^mainnet-gate-full\b/;
const SHARD_JOB = /^mainnet-gate shard (\d+)\/(\d+)$/;

/** Wave branches in the order they take their turn. */
export function order(branches) {
  return branches
    .map((b) => ({ ...b, wave: Number(b.name.match(BRANCH)?.[1]) }))
    .filter((b) => WAVES.includes(b.wave))
    .sort((a, b) => a.wave - b.wave || a.name.localeCompare(b.name));
}

/**
 * The branch to start now and the parts its tip lacks, or null with the
 * reason. `gates`: every regression run on any branch; `runs`: per branch
 * name, { workflow: [run] }.
 */
export function next(branches, gates, runs) {
  if (gates.some((r) => r.status !== 'completed')) return { branch: null, parts: [], why: 'a full regression is still running' };
  for (const b of order(branches)) {
    const parts = WORKFLOWS.filter((w) => !(runs[b.name]?.[w] ?? []).some((r) => r.head_sha === b.sha && r.conclusion !== 'cancelled'));
    if (parts.length) return { branch: b, parts, why: `${b.name} @ ${b.sha.slice(0, 10)} lacks ${parts.length} of ${WORKFLOWS.length} parts` };
  }
  return { branch: null, parts: [], why: 'every wave branch has had its whole night' };
}

/** What is red in a regression run, from its jobs. The release-only check does not count. */
export function gateProblems(jobs) {
  const out = [];
  const shards = jobs.filter((j) => SHARD_JOB.test(j.name));
  const total = Math.max(0, ...shards.map((j) => Number(j.name.match(SHARD_JOB)[2])));
  if (shards.length === 0 || shards.length !== total) out.push(`${shards.length} of ${total || '?'} test groups reported`);
  for (const j of shards) if (j.conclusion !== 'success') out.push(`${j.name}: ${j.conclusion}`);
  const full = jobs.find((j) => FULL_JOB.test(j.name));
  if (!full) out.push('the closing job is missing');
  else {
    const red = (full.steps ?? []).filter((s) => !['success', 'skipped'].includes(s.conclusion) && s.name !== RELEASE_ONLY);
    for (const s of red) out.push(`${s.name}: ${s.conclusion}`);
    const excused = (full.steps ?? []).some((s) => s.name === RELEASE_ONLY && s.conclusion === 'failure');
    if (full.conclusion !== 'success' && red.length === 0 && !excused) out.push(`the closing job: ${full.conclusion}`);
  }
  return out;
}

/**
 * How one branch's last night went. `runs`: { workflow: [run] }, newest
 * first; `gateJobs(runId)` reads a regression's jobs.
 */
export async function judge(branch, runs, gateJobs) {
  const ended = (runs[GATE] ?? []).find((r) => r.status === 'completed' && r.conclusion !== 'cancelled');
  if (!ended) return { sha: null, whole: false, problems: [] };
  const sha = ended.head_sha;
  const problems = [];
  let whole = true;
  for (const w of WORKFLOWS) {
    const run = w === GATE ? ended : (runs[w] ?? []).find((r) => r.head_sha === sha);
    if (!run) problems.push({ key: `${branch.name}:${w}:missing`, text: `${branch.name} @ ${sha.slice(0, 10)}: ${w} did not run` });
    else if (run.status !== 'completed') whole = false;
    else {
      const red = w === GATE ? gateProblems(await gateJobs(run.id)) : run.conclusion === 'success' ? [] : [run.conclusion];
      if (red.length) problems.push({ key: `${branch.name}:${w}:${sha.slice(0, 10)}`, text: `${branch.name} @ ${sha.slice(0, 10)}: ${w}: ${red.join('; ')} (${run.html_url})` });
    }
  }
  return { sha, whole, problems };
}

// ── GitHub ────────────────────────────────────────────────────────────────

const API = process.env.GITHUB_API_URL ?? 'https://api.github.com';
const REPO = process.env.GITHUB_REPOSITORY;

async function gh(path, init = {}) {
  const res = await fetch(`${API}/repos/${REPO}/${path}`, {
    ...init,
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${process.env.GH_TOKEN}`, ...init.headers },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path.split('?')[0]}`);
  return res.status === 204 ? null : res.json();
}

async function waveBranches() {
  const lists = await Promise.all(WAVES.map((w) => gh(`git/matching-refs/heads/claude/batch-wave${w}-`)));
  return order(lists.flat().map((r) => ({ name: r.ref.replace('refs/heads/', ''), sha: r.object.sha })).filter((b) => BRANCH.test(b.name)));
}

const runsOf = async (workflow, query = '') => (await gh(`actions/workflows/${workflow}/runs?per_page=50${query}`)).workflow_runs;

/** The nightly runs of one branch: { workflow: [run] }, newest first. */
async function branchRuns(name) {
  const q = `&event=workflow_dispatch&branch=${encodeURIComponent(name)}`;
  return Object.fromEntries(await Promise.all(WORKFLOWS.map(async (w) => [w, await runsOf(w, q)])));
}

async function start() {
  const branches = await waveBranches();
  const runs = Object.fromEntries(await Promise.all(branches.map(async (b) => [b.name, await branchRuns(b.name)])));
  const { branch, parts, why } = next(branches, await runsOf(GATE), runs);
  console.log(branch ? `Starting: ${why}` : `Nothing to start: ${why}`);
  for (const w of parts) {
    await gh(`actions/workflows/${w}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: branch.name }) });
    console.log(`  ${w}`);
  }
}

async function report() {
  const problems = [];
  let judged = 'all';
  for (const b of await waveBranches()) {
    const night = await judge(b, await branchRuns(b.name), async (id) => (await gh(`actions/runs/${id}/jobs?per_page=100`)).jobs);
    console.log(`${b.name}: ${night.sha ? `${night.sha.slice(0, 10)}, ${night.problems.length} red${night.whole ? '' : ', not all ended'}` : 'no night yet'}`);
    if (!night.whole) judged = 'some';
    problems.push(...night.problems);
  }
  for (const p of problems) console.log(`  ✗ ${p.text}`);
  if (process.env.GITHUB_OUTPUT) {
    const end = `end-${process.pid}-${Date.now()}`;
    appendFileSync(process.env.GITHUB_OUTPUT, `judged=${judged}\nproblems<<${end}\n${problems.map((p) => p.text).join('\n')}\n${end}\nkeys=${problems.map((p) => p.key).join(',')}\n`);
  }
  if (problems.length) process.exitCode = 1;
}

// ── Selftest ──────────────────────────────────────────────────────────────

async function selftest() {
  let bad = 0;
  const is = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` -> ${JSON.stringify(got)}`}`);
  };
  const b11 = { name: 'claude/batch-wave11-1', sha: 'a'.repeat(40) };
  const b12 = { name: 'claude/batch-wave12-1', sha: 'b'.repeat(40) };
  const run = (b, o = {}) => ({ id: 1, head_branch: b.name, head_sha: b.sha, status: 'completed', conclusion: 'success', html_url: 'u', ...o });
  const all = (o = {}, b = b11) => Object.fromEntries(WORKFLOWS.map((w) => [w, [run(b, o[w])]]));
  const every = (o) => Object.fromEntries(WORKFLOWS.map((w) => [w, o]));
  const ask = (branches, runs = {}, gates = Object.values(runs).flatMap((r) => r[GATE] ?? [])) => next(branches, gates, runs);
  const pick = (...a) => ask(...a).branch?.name ?? null;
  const night11 = { [b11.name]: all() };
  const night12 = { [b12.name]: all({}, b12) };

  is('wave 11 goes first', pick([b12, b11]), b11.name);
  is('a new tip gets every part', ask([b11]).parts, WORKFLOWS);
  is('wave 12 follows once wave 11 is tested', pick([b12, b11], night11), b12.name);
  is('a red night is tested too', pick([b11], { [b11.name]: all(every({ conclusion: 'failure' })) }), null);
  is('a branch that did not move starts nothing', pick([b11, b12], { ...night11, ...night12 }), null);
  is('a branch that moved starts', pick([b11], { [b11.name]: all(every({ head_sha: 'c'.repeat(40) })) }), b11.name);
  is('a cancelled run does not count', ask([b11], { [b11.name]: all({ [GATE]: { conclusion: 'cancelled' } }) }).parts, [GATE]);
  is('a merge between two starts: the newer commit gets what it lacks', ask([b11], { [b11.name]: all({ 'ci.yml': { head_sha: 'c'.repeat(40) } }) }).parts, ['ci.yml']);
  is('nothing starts beside a running one, on any branch', pick([b11], {}, [{ ...run(b12), status: 'queued', head_branch: 'release/x' }]), null);
  is('no wave branch, nothing to do', pick([]), null);
  is('another branch is not a wave', pick([{ name: 'claude/batch-wave9-1', sha: 'd' }]), null);
  is('a try-out branch is not a wave', pick([{ name: 'claude/batch-wave11-tryout', sha: 'd' }]), null);

  const jobs = (over = {}) => [
    { name: 'mainnet-gate shard 1/2', conclusion: 'success' },
    { name: 'mainnet-gate shard 2/2', conclusion: over.shard ?? 'success' },
    { name: 'review findings closed', conclusion: 'failure' },
    { name: 'mainnet-gate-full (forge + predeploy-check --full)', conclusion: 'failure', steps: [
      { name: 'Every chunk ran once, on one shard, and passed', conclusion: over.chunks ?? 'success' },
      { name: RELEASE_ONLY, conclusion: over.chunks ? 'skipped' : 'failure' },
    ] },
  ];
  is('the release-only check is no fault', gateProblems(jobs()), []);
  is('a red group is', gateProblems(jobs({ shard: 'failure' })), ['mainnet-gate shard 2/2: failure']);
  is('a chunk that did not run is', gateProblems(jobs({ chunks: 'failure' })), ['Every chunk ran once, on one shard, and passed: failure']);
  is('a missing group is', gateProblems(jobs().slice(1)), ['1 of 2 test groups reported']);
  is('no jobs at all is', gateProblems([]).length, 2);
  is('a closing job stopped without a red step is', gateProblems([...jobs().slice(0, 2), { name: 'mainnet-gate-full', conclusion: 'cancelled', steps: [] }]), ['the closing job: cancelled']);

  const night = async (runs, js = jobs()) => {
    const n = await judge(b11, runs, async () => js);
    return [n.whole, n.problems.length];
  };
  is('a green night', await night(all()), [true, 0]);
  is('a red browser run', await night(all({ 'app-e2e.yml': { conclusion: 'failure' } })), [true, 1]);
  is('a part still running', await night(all({ 'app-e2e.yml': { status: 'in_progress', conclusion: null } })), [false, 0]);
  is('a part that never ran', await night({ ...all(), 'ci.yml': [] }), [true, 1]);
  is('no night yet', await night({}), [false, 0]);
  const newer = run(b11, { head_sha: 'e'.repeat(40), status: 'in_progress', conclusion: null });
  const red = all({ 'ci.yml': { conclusion: 'failure' } });
  is('a newer run under way keeps the last verdict', await night({ ...red, [GATE]: [newer, ...red[GATE]] }), [true, 1]);

  console.log(bad ? `${bad} failed` : 'All nightly cases pass');
  process.exitCode = bad ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  const run = { '--start': start, '--judge': report, '--selftest': selftest }[mode];
  if (!run) {
    console.error('usage: wave-nightly.mjs --start | --judge | --selftest');
    process.exitCode = 2;
  } else await run();
}
