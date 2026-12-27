// Tests for contracts/script/second-round.mjs (#5016,
// ReviewCoveragePassDesign §9.1 and acceptance items 37 to 39).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReport } from '../../../contracts/script/review-coverage.mjs';
import { fullHistory, gitFacts, limitAt, recordProblems, secondRoundAsked, secondRoundReport, treeReader, verdict } from '../../../contracts/script/second-round.mjs';
import { coverageVerdict } from '../../../.github/scripts/review-findings-check.mjs';

const OLD = '0'.repeat(40);
const FROZEN = 'a'.repeat(40);
const FIXED = 'b'.repeat(40);
const HEAD = 'c'.repeat(40);
const SIDE = 'd'.repeat(40);

const d = (label, hash = `h-${label}`, lines = 100) => ({ path: 'src/facets/A.sol', start: label, label, hash, hashes: [{ hash, contracts: ['A'] }], contracts: ['A'], lines, size: 10, contractKind: 'contract' });
const k = (label) => `src/facets/A.sol:${label}`;
const TREE = [d('A.f'), d('A.g'), d('A.h')];

const planted = (id, at, over = {}) => ({
  id, at, size: 1000, planted: 4, missed: 0, missingRule: 1, lenses: ['funds'], depths: ['single'], ...over,
});
const PROVED = [planted('P1', '2027-01-01T00:00:00Z'), planted('P2', '2027-01-02T00:00:00Z')];
const run = (review, labels, over = {}) => ({
  review, unit: `unit-${review}`, commit: FROZEN, thread: 't-new', recordedAt: '2027-02-01T00:00:00Z', complete: true, clean: true, declarations: labels.map(k), ...over,
});
const FULL = [run('S1', ['A.f', 'A.g']), run('S2', ['A.h'])];
const record = (over = {}) => ({ frozenCommit: FROZEN, runs: FULL, accepted: {}, ...over });

// History: the reference tag, then OLD, FROZEN, FIXED, HEAD in one line; SIDE is on none of it.
const LINE = ['v0.9-pre-refactor', OLD, FROZEN, FIXED, HEAD];
const git = {
  isAncestor: (a, b) => LINE.includes(a) && LINE.includes(b) && LINE.indexOf(a) <= LINE.indexOf(b),
  tags: () => ['v0.9-pre-refactor'],
  ledgers: () => [],
};
const judge = ({ rec = record(), ledger = { entries: {}, plantedRuns: PROVED }, trees = {}, g = git } = {}) =>
  verdict({ record: rec, ledger, head: HEAD, declsAt: (c) => trees[c] ?? TREE, git: g });
const refused = (args, why) => {
  const v = judge(args);
  assert.match(v.problems.join('\n'), why);
};

test('every declaration in a complete clean run on its present text: pass', () => {
  const v = judge();
  assert.deepEqual(v.problems, []);
  assert.equal(v.report.read, 3);
});

test('first-round marks on every declaration do not stand in for the second round', () => {
  const entries = Object.fromEntries(TREE.map((x) => [x.hash, { firstRead: 'R1', secondRead: 'R2', reviewer: 'V1', specification: 'S', crossReview: 'X1', commit: OLD }]));
  assert.equal(buildReport(TREE, { entries }, {}).covered, 30, 'coverage is full');
  refused({ rec: record({ frozenCommit: null, runs: [] }), ledger: { entries, plantedRuns: PROVED } }, /has not started/);
  refused({ rec: record({ runs: [] }), ledger: { entries, plantedRuns: PROVED } }, /3 of 3 declarations/);
});

test('a fix to one declaration voids the whole run it is in, and no other', () => {
  const now = [d('A.f', 'h-edited'), d('A.g'), d('A.h')];
  const v = judge({ trees: { [HEAD]: now } });
  assert.deepEqual(v.report.unread, [k('A.f'), k('A.g')]);
  assert.deepEqual(v.report.voided, ['unit-S1']);
  const again = [...FULL, run('S3', ['A.f', 'A.g'], { commit: FIXED })];
  assert.deepEqual(judge({ rec: record({ runs: again }), trees: { [HEAD]: now, [FIXED]: now } }).problems, []);
});

test('an edit to a function a declaration calls by its full name voids that run too', () => {
  const then = [{ ...d('A.f'), relied: 'r-1' }, d('A.g'), d('A.h')];
  const now = [{ ...d('A.f'), relied: 'r-2' }, d('A.g'), d('A.h')];
  const v = judge({ trees: { [FROZEN]: then, [HEAD]: now } });
  assert.deepEqual(v.report.voided, ['unit-S1']);
  assert.deepEqual(v.report.unread, [k('A.f'), k('A.g')]);
});

test('two contracts that exchange what an inherited declaration means void the run it is in', () => {
  const inherited = (...hashes) => [{ ...d('A.f'), hashes: hashes.map(([hash, ...contracts]) => ({ hash, contracts })) }, d('A.g'), d('A.h')];
  const then = inherited(['m-1', 'One'], ['m-2', 'Two']);
  const v = judge({ trees: { [FROZEN]: then, [HEAD]: inherited(['m-2', 'One'], ['m-1', 'Two']) } });
  assert.deepEqual(v.report.voided, ['unit-S1']);
  assert.deepEqual(v.report.unread, [k('A.f'), k('A.g')]);
  assert.deepEqual(judge({ trees: { [FROZEN]: then, [HEAD]: then } }).problems, []);
  // One meaning everywhere: one more contract that inherits it changes nothing read.
  assert.deepEqual(judge({ trees: { [FROZEN]: inherited(['m-1', 'One']), [HEAD]: inherited(['m-1', 'One', 'Two']) } }).problems, []);
});

test('two declarations under one name are refused, in a run and in the code being tagged', () => {
  const twice = [...TREE, d('A.f', 'h-other')];
  refused({ trees: { [FROZEN]: twice } }, /two declarations share the name src\/facets\/A\.sol:A\.f/);
  refused({ trees: { [HEAD]: twice } }, /two declarations share the name/);
});

test('a removed declaration voids its run; an added one is unread', () => {
  assert.deepEqual(judge({ trees: { [HEAD]: [d('A.g'), d('A.h')] } }).report.unread, [k('A.g')]);
  assert.deepEqual(judge({ trees: { [HEAD]: [...TREE, d('A.new')] } }).report.unread, [k('A.new')]);
});

test('the same text at another place is not read', () => {
  assert.deepEqual(secondRoundReport(record(), [...TREE, d('B.f', 'h-A.f')], () => TREE).unread, [k('B.f')]);
});

test('an interface and an excluded path are not owed; an owner acceptance counts apart', () => {
  const extra = [{ ...d('I.f'), contractKind: 'interface' }];
  assert.deepEqual(judge({ trees: { [HEAD]: [...TREE, ...extra] } }).problems, []);
  const runs = [FULL[0]];
  const ok = judge({ rec: record({ runs, accepted: { [k('A.h')]: { reason: 'why', owner: 'https://example/words' } } }) });
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.report.accepted, 1);
  assert.equal(ok.report.read, 2);
  refused({ rec: record({ runs, accepted: { [k('A.h')]: { reason: '', owner: 'x' } } }) }, /needs a reason/);
});

test('a run that is not complete and clean, or carries another field, is refused', () => {
  for (const over of [{ complete: false }, { clean: false }, { clean: undefined }]) refused({ rec: record({ runs: [run('S1', ['A.f'], over)] }) }, /not stated complete and clean/);
  refused({ rec: record({ runs: [run('S1', ['A.f'], { findings: 2 })] }) }, /unknown field findings/);
  refused({ rec: record({ runs: [run('S1', ['A.nope'])] }) }, /not in its commit/);
  refused({ rec: record({ runs: [FULL[0], FULL[0]] }) }, /recorded twice/);
});

test('a run by a first-round thread, or under a first-round review number, is refused', () => {
  const e = { firstRead: 'R1', firstReaderThread: 't-new', commit: OLD };
  // The hash it was read under may be gone: the code was edited since.
  for (const entries of [{ 'h-A.f': e }, { 'h-before-the-refactor': e }, { x: { secondReaderThread: 't-new' } }, { x: { fixThread: 't-new' } }, { x: { crossReviewThread: 't-new' } }]) {
    refused({ ledger: { entries, plantedRuns: PROVED } }, /took part in round 1/);
  }
  refused({ ledger: { entries: { other: { reviewer: 'S1', commit: OLD } }, plantedRuns: PROVED } }, /round 1 review number/);
});

test('a first-round reader whose mark is gone from the ledger is still not fresh', () => {
  const past = { entries: { x: { secondRead: 'S1', secondReaderThread: 't-new' } } };
  refused({ g: { ...git, ledgers: () => [past] } }, /took part in round 1/);
  refused({ g: { ...git, ledgers: () => [past] } }, /S1: is a round 1 review number/);
  refused({ g: { ...git, ledgers: () => { throw new Error('this clone has no full history'); } } }, /who took part in round 1 cannot be read \(this clone has no full history\)/);
});

// Skipped where the checkout is shallow: reading them would fetch the whole history.
const shallowHere = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: import.meta.dirname, encoding: 'utf8' }).trim() !== 'false';
test('the committed versions of the ledger are read', { skip: shallowHere }, () => {
  assert.ok(gitFacts.ledgers().every((l) => typeof l.entries === 'object'));
});

test('a shallow checkout gets the rest of its history, or is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'full-history-'));
  const git = (at, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: join(dir, at), encoding: 'utf8', stdio: 'pipe' }).trim();
  const count = (at) => git(at, 'rev-list', '--count', 'HEAD');
  try {
    git('.', 'init', '-q', '-b', 'main', 'origin');
    for (const n of [1, 2, 3]) git('origin', 'commit', '-q', '--allow-empty', '-m', `${n}`);
    const shallow = (name) => git('.', 'clone', '-q', '--depth=1', `file://${join(dir, 'origin')}`, name);
    shallow('ci');
    git('ci', 'checkout', '-q', '--detach');
    git('ci', 'commit', '-q', '--allow-empty', '-m', 'never pushed');
    assert.equal(count('ci'), '2');
    fullHistory(join(dir, 'ci'));
    assert.equal(count('ci'), '4');
    fullHistory(join(dir, 'ci'));
    shallow('alone');
    git('alone', 'remote', 'set-url', 'origin', join(dir, 'gone'));
    assert.throws(() => fullHistory(join(dir, 'alone')), /no full history/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('history: runs read the freeze or later, in the tagged line, after the reference tag', () => {
  refused({ rec: record({ runs: [run('S1', ['A.f', 'A.g', 'A.h'], { commit: OLD })] }) }, /before the freeze/);
  refused({ rec: record({ runs: [run('S1', ['A.f', 'A.g', 'A.h'], { commit: SIDE })] }) }, /not in the code being tagged/);
  refused({ rec: record({ frozenCommit: SIDE }) }, /frozen commit is not in the code/);
  refused({ g: { ...git, tags: () => [] } }, /does not come after/);
  refused({ rec: record({ frozenCommit: 'abc' }) }, /not a full commit hash/);
});

test('the size limit: proved by two planted-fault runs before, held to, and no miss after', () => {
  const at = Date.parse('2027-02-01T00:00:00Z');
  assert.deepEqual(limitAt(PROVED, at), { lines: 1000 });
  assert.match(limitAt([], at).reason, /no planted-fault run/);
  assert.match(limitAt([PROVED[0]], at).reason, /not yet proved by two/);
  assert.match(limitAt([PROVED[0], { ...PROVED[1], missingRule: 0 }], at).reason, /not yet proved by two/);
  assert.match(limitAt([...PROVED, planted('P3', '2027-01-03T00:00:00Z', { missed: 1 })], at).reason, /has a miss/);
  const long = { [FROZEN]: [d('A.f', 'h-A.f', 1200), d('A.g'), d('A.h')] };
  refused({ trees: long }, /read 1300 lines, over the 1000-line limit/);
  // Only a struct is cut, at its fields and as the first round cuts it.
  const field = (name, lineStart, lineEnd) => ({ name, lineStart, lineEnd, start: 0, end: 0, size: 5 });
  const struct = { ...long, [FROZEN]: [{ ...long[FROZEN][0], fields: [field('a', 1, 700), field('b', 701, 1200)] }, d('A.g'), d('A.h')] };
  struct[HEAD] = struct[FROZEN];
  const parts = (n, first = ['A.f']) => record({ runs: [run('S1', first, { parts: n }), run('S2', ['A.g', 'A.h'])] });
  assert.deepEqual(judge({ rec: parts(2), trees: struct }).problems, []);
  refused({ rec: parts(3), trees: struct }, /states 3 parts, but the 1000-line limit cuts this struct in 2/);
  refused({ rec: parts(2), trees: long }, /parts is only for one struct/);
  refused({ rec: parts(2) }, /parts is only for one struct/);
  refused({ rec: parts(2, ['A.f', 'A.g']), trees: struct }, /parts is only for one struct/);
  // A field over the limit on its own cannot be cut: the part is refused too.
  const wide = { [FROZEN]: [{ ...long[FROZEN][0], lineStart: 1, lines: 1300, fields: [field('a', 1, 1200), field('b', 1201, 1300)] }, d('A.g'), d('A.h')] };
  refused({ rec: parts(2), trees: wide }, /one field of its struct is over the 1000-line limit/);
  const miss = planted('P3', '2027-02-02T00:00:00Z', { missed: 1 });
  refused({ ledger: { entries: {}, plantedRuns: [...PROVED, miss] } }, /P3\) has a miss/);
});

test('the empty record is well formed', () => {
  const committed = JSON.parse(readFileSync(new URL('../../../contracts/review-coverage/second-round.json', import.meta.url), 'utf8'));
  if (!committed.runs.length) assert.deepEqual(recordProblems(committed, { entries: {} }, () => assert.fail('reads no tree')), []);
  assert.match(recordProblems(null, {}, () => TREE)[0], /missing or unreadable/);
});

test('only the pre-refactor reference tags are not asked', () => {
  for (const r of ['v0.9-pre-refactor', 'refs/tags/v0.9-pre-refactor.2']) assert.equal(secondRoundAsked(r), false);
  for (const r of ['v1.0-audit-freeze', 'refs/tags/v1.0-audit-fix.1', 'v1.0-mainnet.1', 'refs/heads/release/x', 'refs/heads/v0.9-pre-refactor', 'v0.9-pre-refactor-x', undefined]) assert.equal(secondRoundAsked(r), true);
});

test('no solc is a refusal, never a pass', () => {
  assert.throws(() => treeReader(undefined)(HEAD), /no solc/);
});

test('the launch check reads the coverage report the tool writes (#3937)', () => {
  const entry = { firstRead: 'R', secondRead: 'R2', reviewer: 'V', specification: 'S', crossReview: 'X' };
  const launch = { commit: HEAD, countedHash: 'e'.repeat(64) };
  const judged = (entries, accepted = {}) => coverageVerdict({ ...launch, ...buildReport(TREE, { entries }, accepted) }, launch);
  const all = Object.fromEntries(TREE.map((x) => [x.hash, entry]));
  assert.equal(judged(all).pass, true);
  assert.match(judged({}).reason, /coverage 0%: 3 uncovered/);
  assert.equal(judged({}, { declarations: Object.fromEntries(TREE.map((x) => [k(x.label), { reason: 'kept', owner: 'https://example.test/words' }])) }).pass, true);
  assert.equal(coverageVerdict({ ...launch, commit: FIXED, ...buildReport(TREE, { entries: all }, {}) }, launch).reason, 'coverage report is for another commit');
});
