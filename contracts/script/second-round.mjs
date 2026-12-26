#!/usr/bin/env node
/**
 * second-round.mjs — the audit tag's check that the frozen code was read
 * again, fresh and in full (#5016, ReviewCoveragePassDesign §9.1, register
 * row A10).
 *
 * Why the coverage ledger cannot answer this: it is keyed by the hash of each
 * declaration, so code the refactor carries unchanged keeps round 1's marks.
 * That is right for coverage and says nothing about a second read. This round
 * has a record of its own, contracts/review-coverage/second-round.json, bound
 * to the commit each run read.
 *
 * The rule, in one place ({@link secondRoundReport}):
 *   - every declaration that counts for coverage is in a run that still holds;
 *   - a run holds while EVERY declaration it read is unchanged. One changed or
 *     removed declaration voids the run, so a fix makes the whole unit run
 *     again, never only the edited lines. Unchanged covers what it relies on:
 *     its hash follows every unqualified name, and an edit to the text of a
 *     function or constant it calls by a full name (`LibX.f`) voids it too;
 *   - a run is one complete, clean read of a unit no larger than the size
 *     limit proved by the planted-fault runs before it, and a planted-fault
 *     miss right after it voids it;
 *   - a run reads the frozen commit or a later one, never an earlier one, and
 *     the frozen commit comes after the `v0.9-pre-refactor` tag;
 *   - a run is not made by a thread that read or fixed ANY code in round 1:
 *     code changed, moved or renamed since has another hash and another name,
 *     so which code a thread has met cannot be told, and only a thread with no
 *     part in round 1 is fresh. It does not reuse a round 1 review number. Who
 *     took part is read from every committed version of the ledger, because a
 *     planted-fault miss or a new read takes marks out of the present one.
 *
 * This repository is public: the output is counts by area and the names of
 * declarations still to read, never a finding.
 *
 * CLI:
 *   node contracts/script/second-round.mjs check [--solc <path>]
 *       the record is well formed (an empty record passes)
 *   node contracts/script/second-round.mjs gate [--ref <git ref or tag>] [--solc <path>]
 *       the round is complete for HEAD. Needs the tags.
 *       `v0.9-pre-refactor[.N]` is before the round, so it is not asked.
 * Exit 0 pass, 1 refuse, 2 usage.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findSolc } from './check-signer-seam.mjs';
import {
  applyPlantedRun,
  areaOf,
  CONTRACTS_DIR,
  excludedReason,
  LEDGER_FILE,
  linesIn,
  MARKS,
  partsOf,
  readJson,
  RECORD_DIR,
  treesAt,
} from './review-coverage.mjs';
import { THREAD_FIELDS } from './lib/review-marks.mjs';

export const SECOND_ROUND_FILE = join(RECORD_DIR, 'second-round.json');

const REFERENCE_TAG = /^v0\.9-pre-refactor(\.\d+)?$/;
const COMMIT = /^[0-9a-f]{40}$/;
const RUN_FIELDS = ['review', 'unit', 'commit', 'thread', 'recordedAt', 'complete', 'clean', 'declarations', 'parts'];

/** Whether a ref owes the second round. Only the pre-refactor reference tags do not; an unknown ref does. */
export const secondRoundAsked = (ref) => !REFERENCE_TAG.test(String(ref ?? '').replace(/^refs\/tags\//, ''));

/** A declaration's key: where it is and what it is called. */
export const keyOf = (d) => `${d.path}:${d.label}`;

/**
 * `value(d)` for each declaration, by its key. Two declarations under one key
 * are refused: the later would hide the earlier, and a change to the hidden
 * one would void nothing.
 */
export function byKey(decls, value) {
  const m = new Map();
  for (const d of decls) {
    const k = keyOf(d);
    if (m.has(k)) throw new Error(`two declarations share the name ${k}: rename one`);
    m.set(k, value(d));
  }
  return m;
}

const isText = (v) => typeof v === 'string' && v.trim().length > 0;
const timeOf = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : NaN);

/**
 * The size limit in force at a moment, replayed from the planted-fault runs
 * recorded up to then by the ledger's own rule, or a reason there is none.
 */
export function limitAt(plantedRuns, at) {
  const before = plantedRuns.filter((r) => timeOf(r.at) <= at);
  if (!before.length) return { reason: 'no planted-fault run comes before it' };
  if (before.at(-1).missed > 0) return { reason: `the planted-fault run before it (${before.at(-1).id}) has a miss` };
  let ledger = { entries: {}, plantedRuns: [] };
  for (const r of before) ledger = applyPlantedRun(ledger, r).ledger;
  const { lines, provisional } = ledger.sizeLimit;
  const sinceMiss = before.slice(before.findLastIndex((r) => r.missed > 0) + 1);
  const proofs = sinceMiss.filter((r) => r.missingRule > 0 && r.size >= lines);
  if (provisional || proofs.length < 2) return { reason: `the ${lines}-line limit is not yet proved by two planted-fault runs, each with a missing-rule fault` };
  return { lines };
}

/**
 * Problems with the record itself. `declsAt(commit)` returns the declarations
 * of that commit with their line counts; it throws on a commit it cannot read.
 * `pastLedgers()` returns every committed version of the ledger, or throws.
 */
export function recordProblems(record, ledger, declsAt, pastLedgers) {
  const problems = [];
  const runs = record?.runs;
  if (!record || !Array.isArray(runs) || !record.accepted || typeof record.accepted !== 'object') {
    return ['the second-round record is missing or unreadable'];
  }
  for (const [key, a] of Object.entries(record.accepted)) {
    if (!isText(a?.reason) || !isText(a?.owner)) problems.push(`acceptance of ${key}: needs a reason and the owner's own words`);
  }
  if (record.frozenCommit !== null && !COMMIT.test(record.frozenCommit)) problems.push('frozenCommit is not a full commit hash');
  if (!runs.length) return problems;
  if (record.frozenCommit === null) problems.push('runs are recorded, but no frozen commit is named');

  const planted = ledger?.plantedRuns ?? [];
  let entries;
  try {
    entries = [ledger, ...pastLedgers()].flatMap((l) => Object.values(l?.entries ?? {}));
  } catch (e) {
    return [...problems, `who took part in round 1 cannot be read (${e.message.split('\n')[0]})`];
  }
  const named = (fields) => new Set(entries.flatMap((e) => fields.map((f) => e[f]).filter(Boolean)));
  const firstRound = named(MARKS);
  const firstThreads = named(THREAD_FIELDS);
  const seen = new Set();
  for (const run of runs) {
    const name = `run ${isText(run?.review) ? run.review : '(no review number)'}`;
    const bad = (why) => problems.push(`${name}: ${why}`);
    if (!isText(run?.review) || !isText(run.unit) || !isText(run.thread)) bad('needs a review number, a unit and a reading thread');
    for (const k of Object.keys(run ?? {})) if (!RUN_FIELDS.includes(k)) bad(`unknown field ${k} (the record holds complete clean runs only, never a finding)`);
    if (seen.has(run?.review)) bad('recorded twice');
    seen.add(run?.review);
    if (firstRound.has(run?.review)) bad('is a round 1 review number');
    if (firstThreads.has(run?.thread)) bad('was made by a thread that took part in round 1');
    if (run?.complete !== true || run?.clean !== true) bad('is not stated complete and clean');
    const at = timeOf(run?.recordedAt);
    if (Number.isNaN(at)) bad('has no ISO recordedAt');
    if (!Array.isArray(run?.declarations) || !run.declarations.length) {
      bad('lists no declarations');
      continue;
    }
    if (new Set(run.declarations).size !== run.declarations.length) bad('lists a declaration twice');
    if (!COMMIT.test(run.commit ?? '')) {
      bad('names no full commit hash');
      continue;
    }
    let tree;
    try {
      tree = byKey(declsAt(run.commit), (d) => d);
    } catch (e) {
      bad(`commit ${run.commit} cannot be read (${e.message.split('\n')[0]})`);
      continue;
    }
    const read = run.declarations.map((k) => tree.get(k));
    const unknown = run.declarations.filter((k) => !tree.has(k));
    if (unknown.length) {
      bad(`names ${unknown.length} declaration(s) that are not in its commit, first ${unknown[0]}`);
      continue;
    }
    if (Number.isNaN(at)) continue;
    const limit = limitAt(planted, at);
    if (limit.reason) bad(limit.reason);
    else {
      const lines = linesIn(read);
      // The one cut the first round allows: a struct, at its fields (design §3.2).
      const cut = read.length === 1 ? partsOf(read[0], limit.lines) : [];
      if (run.parts !== undefined) {
        if (cut.length < 2) bad('parts is only for one struct longer than the size limit; a function that long is split in the code');
        else if (cut.some((p) => p.lines > limit.lines)) bad(`one field of its struct is over the ${limit.lines}-line limit on its own: shorten it in the code`);
        else if (run.parts !== cut.length) bad(`states ${run.parts} parts, but the ${limit.lines}-line limit cuts this struct in ${cut.length}`);
      } else if (lines > limit.lines) bad(`read ${lines} lines, over the ${limit.lines}-line limit then in force`);
    }
    const next = planted.find((r) => timeOf(r.at) > at);
    if (next?.missed > 0) bad(`the planted-fault run after it (${next.id}) has a miss: the unit is read again`);
  }
  return problems;
}

/**
 * All a run answers for in one declaration: what it means, the text it names
 * in full, and, where it means different things in different contracts, which
 * contract has which meaning. The combined hash alone leaves the last out, so
 * two contracts that exchange meanings would look unchanged.
 */
const meaningOf = (d) => JSON.stringify([d.hash, d.relied ?? null, d.hashes?.length > 1 ? d.hashes.map((h) => [h.hash, h.contracts]) : null]);

/**
 * How much of `tree` (the declarations of the commit being tagged) the runs
 * that still hold have read. A run is void as a whole once any declaration it
 * read has changed or gone. Pure.
 */
export function secondRoundReport(record, tree, declsAt) {
  const meant = (decls) => byKey(decls, meaningOf);
  const now = meant(tree);
  const read = new Set();
  const voided = [];
  for (const run of record.runs) {
    const then = meant(declsAt(run.commit));
    const holds = run.declarations.every((k) => then.has(k) && then.get(k) === now.get(k));
    if (holds) for (const k of run.declarations) read.add(k);
    else voided.push(run.unit);
  }
  const byArea = {};
  const unread = [];
  let total = 0;
  let accepted = 0;
  for (const d of tree) {
    if (excludedReason(d)) continue;
    const a = (byArea[areaOf(d.path)] ??= { total: 0, read: 0 });
    a.total += 1;
    total += 1;
    if (read.has(keyOf(d))) a.read += 1;
    else if (Object.hasOwn(record.accepted, keyOf(d))) accepted += 1;
    else unread.push(keyOf(d));
  }
  return { total, read: total - accepted - unread.length, accepted, unread, voided, byArea };
}

/**
 * Problems with where the round sits in history. `git.isAncestor(a, b)` and
 * `git.tags()` answer from a full checkout.
 */
export function historyProblems(record, head, git) {
  const { frozenCommit } = record;
  if (!frozenCommit) return ['the second round has not started: no frozen commit is recorded'];
  const problems = [];
  const reference = git.tags().filter((t) => REFERENCE_TAG.test(t));
  if (!reference.some((t) => git.isAncestor(t, frozenCommit) && !git.isAncestor(frozenCommit, t))) {
    problems.push('the frozen commit does not come after the v0.9-pre-refactor tag');
  }
  if (!git.isAncestor(frozenCommit, head)) problems.push('the frozen commit is not in the code being tagged');
  for (const commit of new Set(record.runs.map((r) => r.commit))) {
    if (!git.isAncestor(frozenCommit, commit)) problems.push(`runs at ${commit} read code from before the freeze`);
    if (!git.isAncestor(commit, head)) problems.push(`runs at ${commit} read code that is not in the code being tagged`);
  }
  return problems;
}

/** The whole verdict for HEAD: `{ problems, report }`. A record with problems is not counted. */
export function verdict({ record, ledger, head, declsAt, git }) {
  const problems = recordProblems(record, ledger, declsAt, git.ledgers);
  if (!problems.length) problems.push(...historyProblems(record, head, git));
  if (problems.length) return { problems, report: null };
  let report;
  try {
    report = secondRoundReport(record, declsAt(head), declsAt);
  } catch (e) {
    return { problems: [e.message.split('\n')[0]], report: null };
  }
  if (!report.total) problems.push('no declaration was read from the code being tagged');
  if (report.unread.length) problems.push(`${report.unread.length} of ${report.total} declarations have no complete clean run on the text being tagged`);
  return { problems, report };
}

/**
 * Make sure the repository at `cwd` has its full history: a shallow checkout
 * (CI's) fetches the rest, from the commits it was cut at, which the remote
 * has even when HEAD was never pushed. A history that stays cut is refused.
 */
export function fullHistory(cwd) {
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const shallow = () => git('rev-parse', '--is-shallow-repository').stdout?.trim() !== 'false';
  if (!shallow()) return;
  const cutAt = readFileSync(resolve(cwd, git('rev-parse', '--git-path', 'shallow').stdout.trim()), 'utf8').split('\n').filter(Boolean);
  const f = git('fetch', '--quiet', '--no-tags', '--unshallow', 'origin', ...cutAt);
  if (f.status !== 0 || shallow()) throw new Error(`this clone has no full history, and the rest could not be fetched (${(f.stderr || '').trim().split('\n')[0]})`);
}

export const gitFacts = {
  isAncestor(a, b) {
    const r = spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: CONTRACTS_DIR });
    return r.status === 0; // an unknown commit is not an ancestor
  },
  tags() {
    const r = spawnSync('git', ['tag', '--list', 'v0.9-pre-refactor*'], { cwd: CONTRACTS_DIR, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
  },
  /** Every committed version of the ledger, side branches included. */
  ledgers() {
    const git = (...args) => {
      const r = spawnSync('git', args, { cwd: CONTRACTS_DIR, encoding: 'utf8', maxBuffer: 1 << 28 });
      if (r.status !== 0) throw new Error(`git ${args[0]} failed`);
      return r.stdout;
    };
    fullHistory(CONTRACTS_DIR);
    const path = relative(git('rev-parse', '--show-toplevel').trim(), LEDGER_FILE);
    const commits = git('log', '--full-history', '--diff-filter=AMR', '-m', '--format=%H', '--', LEDGER_FILE).split('\n').filter(Boolean);
    if (!commits.length) throw new Error('the ledger has no committed version');
    return [...new Set(commits)].map((c) => JSON.parse(git('show', `${c}:${path}`)));
  },
};

/** The declarations of any commit, or a refusal when there is no solc to read them with. */
export function treeReader(solc) {
  let read;
  return (commit) => {
    if (!solc) throw new Error('no solc 0.8.29 found (run forge build once, or pass --solc)');
    return (read ??= treesAt(solc))(commit);
  };
}

/** The verdict for this checkout's HEAD, printed. Returns whether it passes. */
export function gateHead({ ref, solc, log = console.log } = {}) {
  if (!secondRoundAsked(ref)) {
    log(`second round: ${ref} is the reference before the refactor, so it is not asked`);
    return true;
  }
  const record = readJson(SECOND_ROUND_FILE, null);
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: CONTRACTS_DIR, encoding: 'utf8' }).stdout.trim();
  const { problems, report } = verdict({ record, ledger: readJson(LEDGER_FILE, null), head, declsAt: treeReader(solc), git: gitFacts });
  if (report) {
    log(`second round: ${report.read}/${report.total} declarations read on the text being tagged, ${report.accepted} accepted by the owner, ${report.voided.length} run(s) void after a change`);
    for (const [area, a] of Object.entries(report.byArea).sort()) log(`  ${area.padEnd(14)} ${a.read}/${a.total}`);
    for (const k of report.unread.slice(0, 20)) log(`  to read: ${k}`);
    if (report.unread.length > 20) log(`  and ${report.unread.length - 20} more`);
  }
  for (const p of problems) log(`  ✗ ${p}`);
  log(`SECOND_ROUND_VERDICT=${problems.length ? 'refuse' : 'pass'}`);
  return problems.length === 0;
}

export function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  const opt = {};
  for (let i = 0; i < rest.length; i++) {
    if (['--solc', '--ref'].includes(rest[i]) && rest[i + 1]) opt[rest[i].slice(2)] = rest[++i];
    else {
      console.error(`second-round: unknown argument ${rest[i]}`);
      return 2;
    }
  }
  if (!['check', 'gate'].includes(cmd)) {
    console.error('usage: second-round.mjs check | gate [--ref <ref>]  [--solc <path>]');
    return 2;
  }
  const solc = opt.solc ?? findSolc();
  if (cmd === 'gate') return gateHead({ ref: opt.ref, solc }) ? 0 : 1;
  const record = readJson(SECOND_ROUND_FILE, null);
  const problems = recordProblems(record, readJson(LEDGER_FILE, null), treeReader(solc), gitFacts.ledgers);
  for (const p of problems) console.error(`  ✗ ${p}`);
  if (!problems.length) console.log(`  ✓ second round record: ${record.runs.length} run(s)`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    process.exitCode = main();
  } catch (e) {
    console.error(`  ✗ second round: ${e.message.split('\n')[0]}`);
    process.exitCode = 1;
  }
}
