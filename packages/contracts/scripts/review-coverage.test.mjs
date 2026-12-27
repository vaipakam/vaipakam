// Tests for contracts/script/review-coverage.mjs (#3936,
// ReviewCoveragePassDesign §10). The tool reads solc's parse tree, so these
// cases read a real one: fixtures/review-coverage/ast.json, generated from
// the .sol files beside it by regen.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildReport,
  linesIn,
  declarationsOf,
  ledgerProblems,
  marksReader,
  normalize,
  partHash,
  partsOf,
  piecesOf,
  unitDeclarations,
} from '../../../contracts/script/review-coverage.mjs';
import { commitId, countedAt, countedOnDisk, uncommitted } from '../../../contracts/script/lib/coverage-identity.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures', 'review-coverage');
const UNITS = JSON.parse(readFileSync(join(FIXTURE, 'ast.json'), 'utf8')).units;
const ALL = unitDeclarations(Object.values(UNITS), (p) => readFileSync(join(FIXTURE, p)));
const decls = (file) => ALL.filter((d) => d.path === file);
/** A planted-fault run caught in full, before every second read below unless a test records its own. */
const CAUGHT = { id: 'P0', at: '2026-11-01T00:00:00Z', missed: 0 };
const READ_AT = '2026-11-10T00:00:00Z';
const lp = (ledger, at) => ledgerProblems({ plantedRuns: [CAUGHT], ...ledger }, at);
/** Each mark made in one contract. */
const made = (contract, ...marks) => ({ contracts: Object.fromEntries(marks.map((m) => [m, contract])) });
const fn = (file, name) => decls(file).find((d) => d.label.endsWith(`.${name}`));

test('normalize drops comments and spacing but keeps string literals and token boundaries', () => {
  assert.equal(normalize('uint256  a = b + 1; // note\n/* x */ return a;'), 'uint256 a=b+1;return a;');
  assert.equal(normalize('x = "a // b";'), 'x="a // b";');
  assert.equal(normalize("y = 'c /* d */';"), "y='c /* d */';");
  assert.notEqual(normalize('x = a - --b;'), normalize('x = a-- - b;'));
  assert.notEqual(normalize('x = a + +b;'), normalize('x = a++b;'));
});

test('a function moved to another contract and file keeps its hash (design §10.1)', () => {
  assert.equal(fn('src/Moved.sol', 'add(uint256)').hash, fn('src/Original.sol', 'add(uint256)').hash);
  assert.equal(fn('src/Moved.sol', 'event Added(uint256)').hash, fn('src/Original.sol', 'event Added(uint256)').hash);
});

test('one changed operator changes the hash (design §10.1)', () => {
  assert.notEqual(fn('src/Edited.sol', 'add(uint256)').hash, fn('src/Original.sol', 'add(uint256)').hash);
});

test('a comment-only change keeps the hash (design §10.1)', () => {
  assert.equal(fn('src/Commented.sol', 'add(uint256)').hash, fn('src/Original.sol', 'add(uint256)').hash);
  assert.equal(fn('src/Commented.sol', 'total').hash, fn('src/Original.sol', 'total').hash);
});

test('every kind of declaration is listed, and a contract header is its own entry', () => {
  const labels = decls('src/Original.sol').map((d) => d.label);
  assert.deepEqual(labels, [
    'Original (header)',
    'Original.total',
    'Original.event Added(uint256)',
    'Original.error TooMuch(uint256)',
    'Original.add(uint256)',
  ]);
  assert.ok(decls('src/Iface.sol').some((d) => d.label === 'LibText.using LibText for uint256'));
});

test('overloads that differ only in an array length have names of their own', () => {
  const text = 'contract C{function f()public{}function f()public{}}';
  const array = (length) => ({ nodeType: 'ArrayTypeName', baseType: { nodeType: 'ElementaryTypeName', name: 'uint256' }, ...(length && { length: { nodeType: 'Literal', value: length } }) });
  const f = (at, type) => ({ nodeType: 'FunctionDefinition', kind: 'function', name: 'f', src: `${at}:20:0`, parameters: { parameters: [{ typeName: type }] } });
  const contract = { nodeType: 'ContractDefinition', name: 'C', contractKind: 'contract', src: `0:${text.length}:0`, nodes: [f(11, array('1')), f(31, array('2')), f(31, array())] };
  assert.deepEqual(declarationsOf('src/C.sol', { nodes: [contract] }, Buffer.from(text)).map((d) => d.label), ['C (header)', 'C.f(uint256[1])', 'C.f(uint256[2])', 'C.f(uint256[])']);
});

test('the report: code with all five marks over all code, each mark beside it, exclusions with reasons (design §2.1, §10.6, §10.11, §10.21, §10.26)', () => {
  const all = [...decls('src/Original.sol'), ...decls('src/Iface.sol')];
  const add = all.find((d) => d.label === 'Original.add(uint256)');
  const total = all.find((d) => d.label === 'Original.total');
  const head = all.find((d) => d.label === 'Original (header)');
  const five = { firstRead: 'R1', secondRead: 'Q1', reviewer: 'V1', specification: 'S1', crossReview: 'X1', crossReviewThread: 't-x', commit: 'abcdef1' };
  const ledger = {
    entries: {
      [add.hash]: five,
      [total.hash]: { firstRead: 'R1', secondRead: 'Q1', reviewer: 'V1', specification: 'S1', commit: 'abcdef1' }, // no cross review: not covered
      [head.hash]: { firstRead: 'R1', reviewer: 'V1', commit: 'abcdef1' }, // one security read only: not covered
    },
  };
  const r = buildReport(all, ledger, { declarations: {} });
  const counted = all.filter((d) => d.contractKind !== 'interface');
  assert.equal(r.total, counted.reduce((a, d) => a + d.size, 0));
  assert.equal(r.covered, add.size);
  assert.equal(r.coveredSecondRead, add.size + total.size);
  assert.deepEqual(r.marks, ['firstRead', 'secondRead', 'reviewer', 'specification', 'crossReview'], 'the launch check reads which marks were required');
  assert.equal(r.coveredReviewer, add.size + total.size + head.size);
  assert.equal(r.coveredSpecification, add.size + total.size);
  assert.equal(r.coveredCrossReview, add.size);
  const unc = Object.fromEntries(r.uncovered.map((u) => [u.declaration, u.marks]));
  assert.deepEqual(unc['src/Original.sol:Original.total'], { firstRead: true, secondRead: true, reviewer: true, specification: true, crossReview: false }, 'every mark but the cross review is not coverage');
  assert.equal(unc['src/Original.sol:Original (header)'].secondRead, false, 'one security read and the reviewer is not coverage');
  assert.ok(!unc['src/Original.sol:Original.add(uint256)']);
  assert.ok(!r.uncovered.some((u) => u.declaration.includes('IAdder')), 'an interface is excluded, not uncovered');
  const iface = r.exclusions.find((x) => x.prefix === '(any interface)');
  assert.ok(iface.declarations >= 2 && iface.reason.length > 20);
  assert.match(r.limit, /not every combination/);
});

test('a cross-review mark made by the first reader thread, or naming no thread, is refused (§10.27)', () => {
  const [d] = decls('src/Original.sol');
  const at = [d];
  const e = { firstRead: 'R1', firstReaderThread: 't-a', crossReview: 'X1', commit: 'abcdef1', ...made('Original', 'firstRead', 'crossReview') };
  assert.match(lp({ entries: { [d.hash]: { ...e, crossReviewThread: 't-a' } } }, () => at).join(), /cross review was made by a thread that read the same code in its first review/);
  assert.match(lp({ entries: { [d.hash]: e } }, () => at).join(), /names no thread/);
  assert.deepEqual(lp({ entries: { [d.hash]: { ...e, crossReviewThread: 't-b' } } }, () => at), []);
  assert.match(lp({ entries: { [d.hash]: { ...e, crossReviewThread: 't-b', fixThread: 't-b' } } }, () => at).join(), /cross review was made by the thread that wrote the fix under review/);
});

test('the launch-check shape: covered, total, uncovered[{declaration, ownerAcceptance}]', () => {
  const all = decls('src/Original.sol');
  const key = 'src/Original.sol:Original.total';
  const r = buildReport(all, { entries: {} }, { declarations: { [key]: { reason: 'storage kept as is', owner: 'https://example/decision' } } });
  assert.equal(typeof r.covered, 'number');
  assert.equal(typeof r.total, 'number');
  for (const u of r.uncovered) assert.deepEqual(Object.keys(u).filter((k) => ['declaration', 'ownerAcceptance'].includes(k)).sort(), ['declaration', 'ownerAcceptance']);
  assert.deepEqual(r.uncovered.find((u) => u.declaration === key).ownerAcceptance, { reason: 'storage kept as is', owner: 'https://example/decision' });
  assert.equal(r.uncovered.find((u) => u.declaration === 'src/Original.sol:Original.add(uint256)').ownerAcceptance, null);
});

test('entry check: a hash that matches no declaration at its commit is refused (design §10.4)', () => {
  const at = decls('src/Original.sol');
  const good = fn('src/Original.sol', 'add(uint256)').hash;
  const stale = fn('src/Edited.sol', 'add(uint256)').hash;
  const p = lp(
    { entries: { [good]: { firstRead: 'R1', firstReaderThread: 'T1', reviewer: 'V1', commit: 'abcdef1', ...made('Original', 'firstRead', 'reviewer') }, [stale]: { firstRead: 'R1', firstReaderThread: 'T1', reviewer: 'V1', commit: 'abcdef1' } } },
    () => at,
  );
  assert.equal(p.length, 1);
  assert.match(p[0], /matches no declaration at abcdef1/);
  const unknown = lp({ entries: { [good]: { firstRead: 'R1', firstReaderThread: 'T1', commit: 'deadbee' } } }, () => {
    throw new Error('unknown revision');
  });
  assert.match(unknown[0], /cannot be read/);
});

test('entry check: a reader mark by the thread that wrote the fix is refused (design §10.11)', () => {
  const good = fn('src/Original.sol', 'add(uint256)').hash;
  const at = decls('src/Original.sol');
  const p = lp({ entries: { [good]: { firstRead: 'R1', firstReaderThread: 't-a', fixThread: 't-a', commit: 'abcdef1' } } }, () => at);
  assert.match(p[0], /thread that wrote the fix/);
});

test('entry check: a reader mark that names no thread is refused', () => {
  const good = fn('src/Original.sol', 'add(uint256)').hash;
  const e = { firstRead: 'R1', commit: 'abcdef1', ...made('Original', 'firstRead') };
  assert.match(lp({ entries: { [good]: e } }, () => decls('src/Original.sol')).join(), /a first security read names no thread/);
  assert.deepEqual(lp({ entries: { [good]: { ...e, firstReaderThread: 't-a' } } }, () => decls('src/Original.sol')), []);
});

test('entry check: a second security read recorded while the latest planted-fault run has a miss is refused (design §10.13)', () => {
  const good = fn('src/Original.sol', 'add(uint256)').hash;
  const at = decls('src/Original.sol');
  const ledger = {
    plantedRuns: [{ id: 'P1', at: '2026-11-22T00:00:00Z', missed: 1 }],
    entries: { [good]: { secondRead: 'Q2', secondReaderThread: 't-b', commit: 'abcdef1', secondReadAt: '2026-11-23T00:00:00Z' } },
  };
  assert.match(lp(ledger, () => at)[0], /planted-fault run \(P1\) has a miss/);
});

test('entry check: a second security read has a date of its own, and never comes before a run caught in full (§10.11, §10.13)', () => {
  const good = fn('src/Original.sol', 'add(uint256)').hash;
  const at = decls('src/Original.sol');
  const miss = { id: 'P1', at: '2026-11-22T00:00:00Z', missed: 1 };
  const both = { firstRead: 'R1', firstReaderThread: 't-a', secondRead: 'Q1', secondReaderThread: 't-b', commit: 'abcdef1', ...made('Original', 'firstRead', 'secondRead') };
  const p = (plantedRuns, e = {}) => lp({ plantedRuns, entries: { [good]: { ...both, ...e } } }, () => at).join('\n');
  assert.equal(p([CAUGHT], { secondReadAt: READ_AT }), '');
  assert.match(p([CAUGHT]), /carries no date of its own/);
  assert.match(p([CAUGHT], { secondReadAt: '2026-11-10' }), /carries no date of its own/, 'a day alone does not say before or after a run');
  assert.match(p([CAUGHT], { recordedAt: READ_AT }), /unknown field recordedAt[^]*carries no date of its own/, "one date for the whole entry is not the second read's");
  // An old first read with a later second read, while the latest run has a miss.
  assert.match(p([CAUGHT, miss], { secondReadAt: '2026-11-23T00:00:00Z' }), /P1\) has a miss/);
  assert.match(p([CAUGHT, miss], { secondReadAt: '2026-11-21T00:00:00Z' }), /P1\) has a miss/, 'made since the last full catch: that read goes too');
  assert.equal(p([{ ...CAUGHT, at: '2026-11-15T00:00:00Z' }, miss], { secondReadAt: READ_AT }), '', 'made before the last full catch: kept');
  assert.match(p([], { secondReadAt: READ_AT }), /before any planted-fault run caught in full is recorded/);
  assert.match(p([miss], { secondReadAt: READ_AT }), /before any planted-fault run caught in full is recorded/);
  assert.match(p([miss, CAUGHT], { secondReadAt: READ_AT }), /P0: is not later than the run before it/);
  // The first read alone waits for no run and needs no date.
  assert.deepEqual(lp({ plantedRuns: [], entries: { [good]: { firstRead: 'R1', firstReaderThread: 't-a', commit: 'abcdef1', ...made('Original', 'firstRead') } } }, () => at), []);
});

test('entry check: the second security read is another thread\'s, or the outside reviewer\'s own, and never the fix\'s writer (§2)', () => {
  const good = fn('src/Original.sol', 'add(uint256)').hash;
  const p = (e) => lp({ entries: { [good]: { firstRead: 'R1', firstReaderThread: 't-a', secondRead: 'Q1', secondReadAt: READ_AT, commit: 'abcdef1', ...made('Original', 'firstRead', 'secondRead'), ...e } } }, () => decls('src/Original.sol')).join('\n');
  assert.equal(p({ secondReaderThread: 't-b' }), '');
  assert.equal(p({ secondReadBy: 'outside-reviewer' }), '', 'its security pass counts once it has finished');
  assert.match(p({ secondReaderThread: 't-a' }), /second security read was made by the thread that made the first/);
  assert.match(p({ secondReaderThread: 't-b', fixThread: 't-b' }), /second security read was made by the thread that wrote the fix/);
  assert.match(p({}), /names the thread that made it, or the outside reviewer's/);
  assert.match(p({ secondReaderThread: 't-b', secondReadBy: 'outside-reviewer' }), /never both/);
  assert.match(p({ secondReadBy: 'someone' }), /secondReadBy is only ever/);
  assert.match(p({ secondReaderThread: 't-b', crossReview: 'X1', crossReviewThread: 't-b', ...made('Original', 'firstRead', 'secondRead', 'crossReview') }), /cross review was made by a thread that read the same code/);
});

test('parts: two threads may take turns as first and second reader of different parts, never of the same fields', () => {
  const ledger = (secondOfB) => {
    const [a, ea] = part(BIG, 1, 2, ONCE);
    const [b, eb] = part(BIG, 3, 5, ONCE);
    return lp({ entries: { [a]: { ...ea, firstReaderThread: 'T1', secondReaderThread: 'T2' }, [b]: { ...eb, firstReaderThread: 'T2', secondReaderThread: secondOfB } } }, () => BEFORE).join('\n');
  };
  assert.equal(ledger('T1'), '');
  assert.match(ledger('T2'), /second security read was made by the thread that made the first/);
  // A part cut elsewhere, at another limit, still holds some of the same fields.
  const [a, ea] = part(BIG, 1, 3, ['firstRead']);
  const [b, eb] = part(BIG, 3, 5, ['secondRead']);
  assert.match(lp({ entries: { [a]: ea, [b]: { ...eb, secondReaderThread: 'T1' } } }, () => BEFORE).join('\n'), /made by the thread that made the first/);
});

test('the limit counts a file\'s lines as they stand: every line once, comments, imports and blank lines included (§3.2)', () => {
  for (const [path, list] of [['src/Lib.sol', BEFORE.filter((d) => d.path === 'src/Lib.sol')], ['src/Code.sol', BEFORE.filter((d) => d.path === 'src/Code.sol')]]) {
    const total = readFileSync(join(HERE, 'fixtures', 'declaration-hash', 'before', path), 'utf8').replace(/\n$/, '').split('\n').length;
    assert.equal(linesIn(list), total, path);
    assert.equal(linesIn([...list, ...list]), total, 'text listed for two meanings counts once');
  }
});

test('unit: a file that fits the limit stays in one slice, and a library that fits is not cut at its types (§3.2)', () => {
  const g = graph(join(HERE, 'fixtures', 'declaration-hash', 'before'), []);
  const at = (limit, name) => deriveUnit(name, { ...g, ledger: { entries: {} }, limit }).slices;
  const whole = at(1000, 'LibStore');
  assert.equal(whole.length, 1, 'types and functions together');
  assert.equal(at(whole[0].lines, 'LibStore').length, 1, 'exactly at the limit still fits');
  assert.ok(at(whole[0].lines - 1, 'LibStore').length > 1, 'one line over is cut');
  // Two files that do not fit together are cut between them, not inside one.
  const facet = graph();
  const [all] = deriveUnit('AFacet', { ...facet, ledger: { entries: {} } }).slices;
  const paths = [...new Set(all.declarations.map((d) => d.path))];
  for (const limit of [all.lines - 1]) {
    for (const p of paths) {
      const own = linesIn(all.declarations.filter((d) => d.path === p));
      if (own > limit) continue;
      assert.equal(deriveUnit('AFacet', { ...facet, ledger: { entries: {} }, limit }).slices.filter((s) => s.declarations.some((d) => d.path === p)).length, 1, p);
    }
  }
});

test('entry check: the ledger holds marks only, never a finding', () => {
  const good = fn('src/Original.sol', 'add(uint256)').hash;
  const p = lp({ entries: { [good]: { firstRead: 'R1', firstReaderThread: 'T1', commit: 'abcdef1', finding: 'x' } } }, () => decls('src/Original.sol'));
  assert.match(p[0], /unknown field finding/);
});

// ─── The unit tool, the ladder and the review repository (design §10.2–3, §10.9, §10.12–14, §10.16) ──

import {
  applyPlantedRun,
  baseFiles,
  locateInHead,
  makeReviewBranches,
  openProblems,
  reviewBranchNames,
  readSliceRecord,
  unitFromRecord,
  copiedFrom,
  requireReviewableSlice,
  sourcesDifferFromTree,
  leaseArgs,
  fileLevelOwner,
  fileLevelDeclarations,
  reviewDescription,
  descriptionProblems,
  buildDeclarations,
  copyProblems,
  strippedCopyProblems,
  deriveUnit,
  describeSlice,
  isReviewOnlyBase,
  plantedRunDue,
  reviewPrProblems,
  strayBranches,
} from '../../../contracts/script/review-coverage.mjs';
import { makeContext, reach, walk } from '../../../contracts/script/refactor-reports.mjs';

// The refactor-reports fixture is a FULL build AST (with references), which
// the unit tool's call graph needs.
const RR = join(HERE, 'fixtures', 'refactor-reports');
function graph(root = RR, facets = ['AFacet', 'BFacet']) {
  const units = Object.values(JSON.parse(readFileSync(join(root, 'ast.json'), 'utf8')).units);
  const ctx = makeContext(units, facets);
  const pathOf = new Map();
  for (const u of units) for (const n of u.nodes ?? []) if (n.nodeType === 'ContractDefinition') pathOf.set(n.id, u.absolutePath);
  ctx.pathOf = (id) => pathOf.get(id);
  const decls = buildDeclarations(units, (p) => readFileSync(join(root, p)));
  return { ctx, reachFn: reach, walk, decls };
}

test('unit: the facet with the library functions its code reaches, not what it reaches through the Diamond (design §10.2)', () => {
  const g = graph();
  const u = deriveUnit('AFacet', { ...g, ledger: { entries: {} } });
  const labels = u.slices.flatMap((s) => s.declarations.map((d) => d.label));
  assert.ok(labels.includes('AFacet (header)'));
  assert.ok(labels.includes('AFacet.emitsThroughLibrary()'));
  assert.ok(labels.includes('LibLoud.did()'), 'a library function the facet calls is in its unit');
  assert.ok(!labels.some((l) => l.startsWith('BFacet.')), 'a facet reached by a self-call is its own unit');
});

test('unit: covered declarations are dropped, and a shared library is left to its own slices', () => {
  const g = graph();
  const did = [...g.decls.byKey.values()].find((d) => d.label === 'LibLoud.did()');
  const covered = deriveUnit('AFacet', { ...g, ledger: { entries: { [did.hash]: { firstRead: 'R1', secondRead: 'Q1', reviewer: 'V1', commit: 'abcdef1' } } } });
  assert.equal(covered.dropped, 1);
  assert.ok(!covered.slices.flatMap((s) => s.declarations).some((d) => d.label === 'LibLoud.did()'));
  const shared = deriveUnit('AFacet', { ...g, ledger: { entries: {} }, shared: ['LibLoud'] });
  assert.ok(!shared.slices.flatMap((s) => s.declarations).some((d) => d.label === 'LibLoud.did()'));
});

test('unit: over the limit it splits into slices of whole declarations, in order', () => {
  const g = graph();
  const whole = deriveUnit('AFacet', { ...g, ledger: { entries: {} } });
  const sliced = deriveUnit('AFacet', { ...g, ledger: { entries: {} }, limit: 20 });
  assert.equal(whole.slices.length, 1);
  assert.ok(sliced.slices.length > 1);
  assert.deepEqual(
    sliced.slices.flatMap((s) => s.declarations.map((d) => d.label)),
    whole.slices[0].declarations.map((d) => d.label),
    'slicing keeps every declaration whole, once, in the same order',
  );
  for (const s of sliced.slices) assert.ok(s.lines <= 20 || s.oversize);
});

test('unit: the description lists each declaration with its lines, what it calls outside and who calls it', () => {
  const g = graph();
  const u = deriveUnit('AFacet', { ...g, ledger: { entries: {} }, shared: ['LibLoud'] });
  const text = describeSlice(u, 0, g);
  assert.match(text, /`src\/Fixture\.sol:\d+-\d+` AFacet\.emitsThroughLibrary\(\)/);
  assert.match(text, /calls outside the unit: LibLoud\.did\(\)/);
  assert.match(text, /BFacet\.loud \(through the Diamond\)/);
  assert.match(text, /AFacet\._bubble\(bytes\)\n  - called by: [^\n]*src\/Fixture\.sol:AFacet\.viaKeccakConstant\(\)/);
  assert.match(text, /AFacet\.viaKeccakConstant\(\)\n  - calls outside the unit: BFacet\.loud \(through the Diamond\)/, "a selector constant is followed like a selector member");
});

test('unit: a helper called in a modifier argument is a call the description lists', () => {
  const g = graph();
  const u = deriveUnit('EntryFacet', { ...g, ledger: { entries: {} }, shared: ['LibArg'] });
  const text = describeSlice(u, 0, g);
  assert.match(text, /EntryFacet\.guarded\(\)\n  - calls outside the unit: [^\n]*LibArg\.prepare\(\)/);
});

test('unit: a virtual call in inherited code resolves to the unit contract\'s override, as reach does', () => {
  const g = graph();
  const u = deriveUnit('LeftFacet', { ...g, ledger: { entries: {} }, limit: 4 });
  const text = u.slices.map((_, i) => describeSlice(u, i, g)).join('\n');
  assert.match(text, /LeftFacet\.hook\(\)\n  - called by: [^\n]*DispatchBase\.common\(\)/, 'the override is called by the base helper');
});

test('open: the base and head are the pair cut for the slice, and their diff is the slice\'s files', () => {
  const { head, base } = reviewBranchNames('AFacet', 2);
  const ok = { base, head, unitName: 'AFacet', slice: 2, changed: ['contracts/src/A.sol'], slicePaths: ['contracts/src/A.sol'] };
  assert.deepEqual(openProblems(ok), []);
  assert.match(openProblems({ ...ok, base: 'claude/review-other-base' }).join('\n'), /is not claude\/review-afacet-2-base/);
  assert.match(openProblems({ ...ok, changed: ['contracts/src/Fix.sol'] }).join('\n'), /outside the slice: contracts\/src\/Fix\.sol[\s\S]*would not show the slice's files/);
});

test('base files: the head with the unit\'s declarations cut out, nothing else', () => {
  const head = Buffer.from('aaaXXXbbbYYYccc');
  const out = baseFiles({ 'f.sol': head }, [
    { path: 'f.sol', start: 3, end: 6 },
    { path: 'f.sol', start: 9, end: 12 },
  ]);
  assert.equal(out['f.sol'].toString(), 'aaabbbccc');
});

test('a merged fix moves offsets: each slice declaration is found again in the head and cut there', () => {
  const file = 'src/Original.sol';
  const pinned = readFileSync(join(FIXTURE, file));
  const slice = decls(file).filter((d) => d.label === 'Original.add(uint256)');
  // The fix adds lines above the declaration: every offset moves by `k`.
  const pad = '// a fix above\n// and another line\n';
  const k = Buffer.byteLength(pad);
  const shifted = JSON.parse(JSON.stringify(UNITS[file]).replace(/"src":"(\d+):/g, (_, a) => `"src":"${Number(a) + k}:`));
  const head = Buffer.concat([Buffer.from(pad), pinned]);
  const [found] = locateInHead(slice, { [file]: head }, () => new Map([[file, shifted]]));
  assert.equal(found.start, slice[0].start + k);
  assert.equal(head.subarray(found.start, found.end).toString(), pinned.subarray(slice[0].start, slice[0].end).toString());
  const cut = baseFiles({ [file]: head }, [found])[file].toString();
  assert.ok(cut.startsWith(pad) && !cut.includes('function add('), 'the declaration is cut, the fix kept');
  assert.throws(() => locateInHead([{ ...slice[0], label: 'Original.gone()' }], { [file]: head }, () => new Map([[file, shifted]])), /no longer matches the head/);
});

test('a review-only description is the generated one: slice then checklist; any other text is refused (§10.19)', () => {
  const body = reviewDescription('Review unit U, slice 1 of 1', '### Cross-cutting rules (from the rules file)\n\n- **R1**: a rule');
  assert.match(body, /slice 1 of 1\n\n### Cross-cutting rules/);
  assert.deepEqual(descriptionProblems(`${body}  \n\n`, body), [], 'trailing spaces aside');
  assert.match(descriptionProblems(body.replace('a rule', 'no rule'), body)[0], /differs from the generated one at line 5/);
  assert.match(descriptionProblems('Review unit U, slice 1 of 1', body)[0], /line 2/, 'a description without the checklist is refused');
});

test('review-only pull requests: recognised by the base name; never against main; head and base checked (design §10.3, §10.9)', () => {
  assert.equal(isReviewOnlyBase('main'), false);
  assert.equal(isReviewOnlyBase('claude/planted-1-base'), false, 'a planted-fault base is not review-only');
  assert.equal(isReviewOnlyBase('claude/review-profilefacet-1-base'), true);
  const diff = (a, b) => ({ 'pin|head': ['contracts/src/Fix.sol'], 'head|base': ['contracts/src/Unit.sol'] })[`${a}|${b}`] ?? [];
  const ok = { base: 'claude/review-u-1-base', head: 'claude/review-u-1-head', pinned: 'pin', headTree: 'head', baseTree: 'base', unitPaths: ['contracts/src/Unit.sol'], fixPaths: ['contracts/src/Fix.sol'], diff };
  assert.deepEqual(reviewPrProblems(ok), []);
  assert.match(reviewPrProblems({ ...ok, base: 'main' })[0], /never opened against main/);
  assert.match(reviewPrProblems({ ...ok, fixPaths: [] }).join(), /outside the unit's fix branch/);
  assert.match(reviewPrProblems({ ...ok, unitPaths: [] }).join(), /outside the unit's files/);
});

test('ladder: a miss steps down and removes second security reads since the last full catch (design §10.13)', () => {
  const ledger = {
    sizeLimit: { lines: 1500, setBy: 'P1' },
    plantedRuns: [{ id: 'P1', at: '2026-11-20T00:00:00Z', size: 1500, planted: 3, missed: 0 }],
    entries: {
      a: { firstRead: 'R1', secondRead: 'Q1', reviewer: 'V1', commit: 'abcdef1', secondReadAt: '2026-11-19T00:00:00Z' },
      b: { firstRead: 'R2', secondRead: 'Q2', secondReaderThread: 't-b', reviewer: 'V2', contracts: { firstRead: 'A', secondRead: 'A' }, commit: 'abcdef1', secondReadAt: '2026-11-21T00:00:00Z' },
      c: { secondRead: 'Q3', secondReadBy: 'outside-reviewer', commit: 'abcdef1', secondReadAt: '2026-11-21T00:00:00Z' },
    },
  };
  const r = applyPlantedRun(ledger, { id: 'P2', at: '2026-11-22T00:00:00Z', size: 1500, planted: 4, missed: 1, missingRule: 1 });
  assert.deepEqual(r.ledger.sizeLimit, { lines: 1000, setBy: 'P2' });
  assert.deepEqual(r.reReview, ['Q2', 'Q3']);
  assert.equal(r.ledger.entries.a.secondRead, 'Q1', 'converged before the last full catch: kept');
  assert.deepEqual(r.ledger.entries.b, { firstRead: 'R2', reviewer: 'V2', contracts: { firstRead: 'A' }, commit: 'abcdef1' }, 'only the second read and what names it go');
  assert.equal(r.ledger.entries.c, undefined, 'an entry left with no mark is removed');
  assert.equal(ledger.entries.b.secondRead, 'Q2', 'pure: the input is unchanged');
});

test('ladder: a step up needs two qualifying runs AT the next rung, provisional in between (§2.3, §10.20)', () => {
  const base = { sizeLimit: { lines: 1000, setBy: 'P0' }, plantedRuns: [], entries: {} };
  const half = { lenses: ['funds', 'access', 'reentry'], depths: ['single', 'pair'] };
  const rest = { lenses: ['upgrade', 'offchain'], depths: ['library'] };
  const r = (l, run) => applyPlantedRun(l, { at: `2026-11-2${(l.plantedRuns ?? []).length}T00:00:00Z`, planted: 3, missed: 0, missingRule: 1, ...half, ...run });
  assert.equal(r(base, { id: 'P1', size: 1000 }).ledger.sizeLimit.lines, 1000, 'a full catch at the current size does not step up');
  assert.equal(r(base, { id: 'P1', size: 2000 }).ledger.sizeLimit.lines, 1000, 'two rungs up is not the next rung');
  assert.equal(r(base, { id: 'P1', size: 1500, missingRule: 0 }).ledger.sizeLimit.lines, 1000, 'no missing-rule fault: does not count');
  const one = r(base, { id: 'P1', size: 1500 }).ledger;
  assert.deepEqual(one.sizeLimit, { lines: 1500, setBy: 'P1', provisional: true });
  assert.equal(r(one, { id: 'P2', size: 1500, ...half }).ledger.sizeLimit.provisional, true, 'the two runs do not cover every lens and depth');
  assert.equal(r(one, { id: 'P2', size: 1500, ...rest, missingRule: 0 }).ledger.sizeLimit.provisional, true, 'the second run needs a missing-rule fault too');
  assert.deepEqual(r(one, { id: 'P2', size: 1500, ...rest }).ledger.sizeLimit, { lines: 1500, setBy: 'P2', confirmedBy: ['P1', 'P2'] });
  assert.equal(r(one, { id: 'P2', size: 2000, ...rest }).ledger.sizeLimit.lines, 1500, 'no step from a provisional rung');
  const miss = applyPlantedRun(one, { id: 'P2', at: '2026-11-22T00:00:00Z', size: 1500, planted: 3, missed: 1, missingRule: 1 }).ledger;
  assert.deepEqual(miss.sizeLimit, { lines: 1000, setBy: 'P2' }, 'a miss at a provisional rung steps down');
  assert.throws(() => applyPlantedRun(base, { id: 'P1', at: '2026-11-21T00:00:00Z', size: 1500, planted: 2, missed: 3, missingRule: 0 }));
  assert.throws(() => applyPlantedRun(base, { id: 'P1', at: '2026-11-21T00:00:00Z', size: 1500, planted: 2, missed: 0 }), /missing-rule/);
  assert.throws(() => applyPlantedRun(one, { id: 'P1', at: '2026-11-21T00:00:00Z', size: 1500, planted: 3, missed: 0, missingRule: 1 }), /already recorded/, 'a retried record does not count twice');
  assert.throws(() => applyPlantedRun(one, { id: 'P2', at: 'yesterday', size: 1500, planted: 3, missed: 0, missingRule: 1 }), /UTC date and time/);
  assert.throws(() => applyPlantedRun(one, { id: 'P2', at: '2026-11-19T00:00:00Z', size: 1500, planted: 3, missed: 0, missingRule: 1 }), /recorded in order/);
  assert.throws(() => r(base, { id: 'P1', size: 1500, lenses: ['speed'] }), /unknown lens/);
});

test('the planted-fault run repeats after ten units had their second read', () => {
  const entries = Object.fromEntries([...Array(10).keys()].map((i) => [`h${i}`, { secondRead: `Q${i}`, commit: 'abcdef1', secondReadAt: '2026-11-23T00:00:00Z' }]));
  const ledger = { plantedRuns: [{ id: 'P1', at: '2026-11-22T00:00:00Z', size: 1000, planted: 3, missed: 0 }], entries };
  assert.equal(plantedRunDue(ledger).due, true);
  entries.h9.secondReadAt = '2026-11-21T00:00:00Z';
  assert.equal(plantedRunDue(ledger).due, false, 'read before the last run');
  delete entries.h9.secondReadAt;
  assert.equal(plantedRunDue(ledger).due, true, 'with no date it counts');
  delete entries.h9;
  assert.equal(plantedRunDue(ledger).due, false);
});

test('stray branches: review and planted branches with no open pull request are listed (design §10.14)', () => {
  const branches = ['main', 'claude/review-a-1-base', 'claude/review-a-1-head', 'claude/review-b-1-base', 'claude/planted-3-base', 'feature'];
  const open = [{ base: 'claude/review-a-1-base', head: 'claude/review-a-1-head' }];
  assert.deepEqual(strayBranches(branches, open), ['claude/planted-3-base', 'claude/review-b-1-base']);
});

test('the one-way copy refuses with workflows on, with no answer, or towards this repository (design §10.16)', () => {
  const commit = 'a'.repeat(40);
  assert.deepEqual(copyProblems({ actions: { enabled: false }, commit, repo: 'vaipakam/review' }), []);
  assert.match(copyProblems({ actions: { enabled: true }, commit, repo: 'vaipakam/review' })[0], /workflows are enabled/);
  assert.match(copyProblems({ actions: null, commit, repo: 'vaipakam/review' })[0], /no answer/);
  assert.match(copyProblems({ actions: { enabled: false }, commit, repo: 'vaipakam/vaipakam' })[0], /never this one/);
  assert.match(copyProblems({ actions: { enabled: false }, commit: 'abc', repo: 'vaipakam/review' })[0], /full pinned commit/);
});

test('copy: it differs from the pinned commit by exactly the workflow files and the dependency-update config, each left out (#3944)', () => {
  const pinnedPaths = ['contracts/src/A.sol', '.github/workflows/ci.yml', '.github/workflows/x.yml', '.github/dependabot.yml', '.github/LABELS.md'];
  const del = (path) => ({ status: 'D', path });
  const good = [del('.github/workflows/ci.yml'), del('.github/workflows/x.yml'), del('.github/dependabot.yml')];
  assert.deepEqual(strippedCopyProblems({ diff: good, pinnedPaths }), []);
  assert.match(strippedCopyProblems({ diff: good.slice(1), pinnedPaths })[0], /still carries \.github\/workflows\/ci\.yml/);
  assert.match(strippedCopyProblems({ diff: [...good, { status: 'M', path: 'contracts/src/A.sol' }], pinnedPaths })[0], /not a stripped path/);
  assert.match(strippedCopyProblems({ diff: [...good, del('.github/LABELS.md')], pinnedPaths })[0], /LABELS\.md, which is not a stripped path/);
  assert.match(strippedCopyProblems({ diff: [...good.slice(0, 2), { status: 'M', path: '.github/dependabot.yml' }], pinnedPaths })[0], /changes \.github\/dependabot\.yml instead of leaving it out/);
});

function historyFreeCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'rc-branches-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@invalid', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  g('init', '-q', '-b', 'main');
  const file = 'src/Original.sol';
  mkdirSync(join(dir, 'contracts', 'src'), { recursive: true });
  mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(dir, 'contracts', file), readFileSync(join(FIXTURE, file)));
  // A trailing blank line: the fix's patch then ends in a blank context line,
  // which a trimmed patch would corrupt.
  writeFileSync(join(dir, 'contracts', 'src', 'Other.sol'), '// other\n\n');
  writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), 'on: push\n');
  g('add', '-A');
  g('commit', '-q', '-m', 'production');
  const production = g('rev-parse', 'HEAD');
  // The fix, on production: touches another file and the workflows (which the copy never carries).
  g('checkout', '-q', '-b', 'fix');
  writeFileSync(join(dir, 'contracts', 'src', 'Other.sol'), '// other, fixed\n\n');
  writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), 'on: pull_request\n');
  g('commit', '-q', '-am', 'fix');
  // The copy: a root commit of the production tree without the workflows.
  g('checkout', '-q', 'main');
  g('rm', '-q', '-r', '--cached', '.github/workflows');
  const tree = g('write-tree');
  g('reset', '-q');
  const copy = g('commit-tree', tree, '-m', `Review copy of ${production}, without workflows`);
  assert.equal(copiedFrom(`Review copy of ${production}, without workflows`), production);
  const slice = decls(file).filter((d) => d.label === 'Original.add(uint256)');
  return { dir, g, file, copy, slice };
}

test('review branches on a history-free copy: the fix is transplanted, the base is the head\'s parent line, the head restores the reviewed tree (§3, §5)', () => {
  const { dir, g, file, copy, slice } = historyFreeCopy();
  const unit = { name: 'Original', slices: [{ declarations: slice }] };
  const r = makeReviewBranches({ clone: dir, unit, slice: 0, pinned: copy, fix: 'fix', parse: () => new Map([[file, UNITS[file]]]) });
  assert.deepEqual(r.problems, []);
  g('merge-base', '--is-ancestor', r.base, r.head);
  assert.deepEqual(g('diff', '--name-only', `${r.base}...${r.head}`).split('\n'), [`contracts/${file}`], 'the pull request shows the unit file only');
  assert.match(g('diff', `${r.base}...${r.head}`), /\+\s*function add\(/);
  assert.equal(g('show', `${r.head}:contracts/src/Other.sol`), '// other, fixed', 'the fix is in the reviewed tree');
  assert.throws(() => g('show', `${r.head}:.github/workflows/ci.yml`), 'the stripped paths stay stripped');
  // The head records the slice it was cut for; `open` describes that record.
  const record = readSliceRecord(g('log', '-1', '--format=%B', r.head));
  assert.deepEqual(record.members, [[file, 'Original.add(uint256)']]);
  assert.equal(record.slice, 1);
});

test('open describes the slice the head recorded, not one derived again from a fixed tree (§3.2)', () => {
  const list = decls('src/Original.sol').map((d) => ({ ...d, lineStart: 1, lineEnd: 3 }));
  const byPath = new Map([['src/Original.sol', list]]);
  const record = { unit: 'Original', slice: 1, of: 2, limit: 6, members: [['src/Original.sol', 'Original.add(uint256)']] };
  const u = unitFromRecord(record, { unit: 'Original', slice: 1 }, { byPath });
  assert.equal(u.slices.length, 2);
  assert.deepEqual(u.slices[0].declarations.map((d) => d.label), ['Original.add(uint256)'], 'exactly the recorded members, whatever a fresh partition would give');
  assert.throws(() => unitFromRecord(record, { unit: 'Original', slice: 2 }, { byPath }), /cut for Original slice 1/);
  assert.throws(() => unitFromRecord({ ...record, members: [['src/Original.sol', 'Original.gone()']] }, { unit: 'Original', slice: 1 }, { byPath }), /does not match its sources: .*not found/);
  assert.equal(readSliceRecord('Review head\n\nno record'), undefined);
});

test('the size limit holds on the reviewed tree: a slice the fix makes too long is refused (§3.2)', () => {
  const { dir, file, copy, slice } = historyFreeCopy();
  const unit = { name: 'Original', limit: 1, slices: [{ declarations: slice }] };
  assert.throws(() => makeReviewBranches({ clone: dir, unit, slice: 0, pinned: copy, fix: 'fix', parse: () => new Map([[file, UNITS[file]]]) }), /lines in the reviewed tree, over the 1-line limit/);
});

test('open: the workspace\'s sources are compared with the head, changed, missing and extra files named', () => {
  const { dir, g } = historyFreeCopy();
  const ws = mkdtempSync(join(tmpdir(), 'rc-ws-'));
  mkdirSync(join(ws, 'src'), { recursive: true });
  for (const p of ['src/Original.sol', 'src/Other.sol']) writeFileSync(join(ws, p), execFileSync('git', ['show', `main:contracts/${p}`], { cwd: dir }));
  assert.deepEqual(sourcesDifferFromTree(dir, 'main', ws), []);
  writeFileSync(join(ws, 'src', 'Other.sol'), '// changed\n');
  writeFileSync(join(ws, 'src', 'New.sol'), '// new\n');
  assert.deepEqual(sourcesDifferFromTree(dir, 'main', ws), ['src/New.sol', 'src/Other.sol']);
  assert.deepEqual(sourcesDifferFromTree(dir, 'fix', ws).includes('src/Original.sol'), false);
  void g;
});

test('a re-cut slice replaces its pushed branches, but only over the tips seen now (§3.3 step 4)', () => {
  const { dir, file, copy, slice } = historyFreeCopy();
  const remote = mkdtempSync(join(tmpdir(), 'rc-remote-'));
  execFileSync('git', ['init', '-q', '--bare'], { cwd: remote });
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: dir });
  const unit = { name: 'Original', slices: [{ declarations: slice }] };
  const push = (r) => execFileSync('git', ['push', '-q', ...leaseArgs(dir, [r.head, r.base]), 'origin', r.head, r.base], { cwd: dir, stdio: 'pipe' });
  push(makeReviewBranches({ clone: dir, unit, slice: 0, pinned: copy, parse: () => new Map([[file, UNITS[file]]]) }));
  const again = makeReviewBranches({ clone: dir, unit, slice: 0, pinned: copy, fix: 'fix', parse: () => new Map([[file, UNITS[file]]]) });
  assert.doesNotThrow(() => push(again), 'the re-cut branches replace the old ones');
  assert.deepEqual(leaseArgs(dir, ['x'], () => ''), ['--force-with-lease=refs/heads/x:'], 'a branch not yet pushed must not exist');
});

test('file-level declarations go with the first non-interface contract in their file, or make the file a unit of its own', () => {
  const list = [
    { path: 'src/A.sol', kind: 'StructDefinition', contract: null, label: 'S', start: 0 },
    { path: 'src/A.sol', kind: 'ContractDefinition', contract: null, contractKind: 'interface', label: 'IA (header)', start: 10 },
    { path: 'src/A.sol', kind: 'ContractDefinition', contract: null, contractKind: 'library', label: 'LibA (header)', start: 20 },
    { path: 'src/T.sol', kind: 'StructDefinition', contract: null, label: 'T', start: 0 },
  ];
  const decls = { byPath: new Map([['src/A.sol', list.slice(0, 3)], ['src/T.sol', list.slice(3)]]) };
  assert.equal(fileLevelOwner(decls, 'src/A.sol'), 'LibA');
  assert.equal(fileLevelOwner(decls, 'src/T.sol'), undefined);
  assert.deepEqual(fileLevelDeclarations(decls, 'src/A.sol').map((d) => d.label), ['S']);
  const g = graph();
  assert.throws(() => deriveUnit('src/Nope.sol', { ...g, ledger: { entries: {} } }), /no source file/);
});

test('a slice of one declaration over the limit is refused, never reviewed whole (§3.2)', () => {
  const big = { name: 'L', limit: 1000, slices: [{ lines: 1200, oversize: true, declarations: [{ path: 'src/L.sol', label: 'L.f()', kind: 'FunctionDefinition' }] }, { lines: 10, oversize: false, declarations: [] }] };
  assert.throws(() => requireReviewableSlice(big, 0), /split it in the source/);
  assert.doesNotThrow(() => requireReviewableSlice(big, 1));
});

// ─── The dependency-aware hash (#4007, design §2.1) and struct parts (#4008, §3.2) ──

const tree = (name, edit = (text) => text) => {
  const root = join(HERE, 'fixtures', 'declaration-hash', name);
  return unitDeclarations(Object.values(JSON.parse(readFileSync(join(root, 'ast.json'), 'utf8')).units), (p) => Buffer.from(edit(readFileSync(join(root, p), 'utf8'))));
};
const BEFORE = tree('before');
const EDITED = tree('edited');
const MOVED = tree('moved');
const at = (list, label) => {
  const found = list.filter((d) => d.label === label);
  assert.equal(found.length, 1, `one ${label}`);
  return found[0];
};
/** The hash a declaration has in one contract. */
const hashIn = (list, label, contract) => at(list, label).hashes.find((h) => h.contracts.includes(contract)).hash;

test('hash: an edit to a modifier changes every function that names it and no function that does not (§10.1)', () => {
  assert.notEqual(hashIn(EDITED, 'Guarded.authorize(address)', 'Two'), hashIn(BEFORE, 'Guarded.authorize(address)', 'Two'));
  assert.equal(hashIn(EDITED, 'Guarded.plain(uint256)', 'Two'), hashIn(BEFORE, 'Guarded.plain(uint256)', 'Two'));
  assert.equal(hashIn(EDITED, 'Guarded.isOpen()', 'Two'), hashIn(BEFORE, 'Guarded.isOpen()', 'Two'));
  assert.equal(hashIn(EDITED, 'Three.authorize(address)', 'Three'), hashIn(BEFORE, 'Three.authorize(address)', 'Three'), 'another contract\'s modifier of the same name');
});

test('hash: an edited constant, and a function bound by `using`, change the code that names them', () => {
  assert.notEqual(hashIn(EDITED, 'Guarded.step(uint256)', 'Two'), hashIn(BEFORE, 'Guarded.step(uint256)', 'Two'));
  assert.notEqual(hashIn(EDITED, 'Guarded.bound(uint256)', 'Two'), hashIn(BEFORE, 'Guarded.bound(uint256)', 'Two'));
});

test('hash: the same text behind two different modifiers is two items (§10.1)', () => {
  assert.notEqual(hashIn(BEFORE, 'Guarded.authorize(address)', 'Two'), hashIn(BEFORE, 'Three.authorize(address)', 'Three'));
});

test('hash: inherited code has one hash per contract whose override differs, and one where none does (§10.1)', () => {
  const open = at(BEFORE, 'Guarded.isOpen()');
  assert.deepEqual(open.hashes.map((h) => h.contracts), [['One'], ['Two']]);
  assert.deepEqual(at(BEFORE, 'Guarded.authorize(address)').hashes.map((h) => h.contracts), [['One', 'Two']]);
  assert.equal(piecesOf(open, 1000).length, 2, 'each meaning owes its own marks');
  // A mark on one meaning is not a mark on the other.
  const r = buildReport(BEFORE, { entries: { [hashIn(BEFORE, 'Guarded.isOpen()', 'One')]: { firstRead: 'R1' } } }, {});
  const rows = r.uncovered.filter((u) => u.declaration.endsWith(':Guarded.isOpen()'));
  assert.deepEqual(rows.map((u) => [u.contracts[0], u.marks.firstRead]), [['One', true], ['Two', false]]);
});

test('hash: an edit to code the pass leaves out reaches the code that uses it, and no other (§2.1)', () => {
  const changed = (label, c) => hashIn(EDITED, label, c) !== hashIn(BEFORE, label, c);
  // An interface as a type; its function; a library's struct, by a field; its function, by its full name; a base.
  for (const f of ['feed', 'typed()', 'called()', 'field()', 'byLibrary(uint256)']) assert.ok(changed(`Uses.${f}`, 'Uses'), f);
  assert.ok(changed('Inherits (header)', 'Inherits'), 'a base the pass leaves out');
  for (const [l, c] of [['Uses.quiet(IQuiet)', 'Uses'], ['Uses (header)', 'Uses'], ['Inherits.other()', 'Inherits'], ['Inherits._seen()', 'Inherits']]) assert.ok(!changed(l, c), l);
});

test('hash: `this.f()` leads to what answers the call in each contract, a public variable\'s getter included (§2.1)', () => {
  // `limit` is declared by the abstract contract, `cap` by an interface.
  for (const f of ['twice', 'half']) {
    const label = `Limited.${f}()`;
    assert.deepEqual(at(BEFORE, label).hashes.map((h) => h.contracts), [['Large'], ['Small']], label);
    assert.notEqual(hashIn(EDITED, label, 'Small'), hashIn(BEFORE, label, 'Small'), `${label}: Small's variable changed`);
    assert.equal(hashIn(EDITED, label, 'Large'), hashIn(BEFORE, label, 'Large'), label);
  }
});

test('hash: `LibX.f` folds in nothing; a library an import renamed folds in which library it is (§2.1)', () => {
  assert.notEqual(hashIn(EDITED, 'LibX.f(uint256)', 'LibX'), hashIn(BEFORE, 'LibX.f(uint256)', 'LibX'), 'the library function itself changed');
  assert.equal(hashIn(EDITED, 'Four.named(uint256)', 'Four'), hashIn(BEFORE, 'Four.named(uint256)', 'Four'));
  assert.notEqual(hashIn(EDITED, 'Four.renamed(uint256)', 'Four'), hashIn(BEFORE, 'Four.renamed(uint256)', 'Four'), 'X is now another library, with the same text around it');
});

test('hash: what a declaration calls by its full name is answered apart, by the text called (§9.1)', () => {
  const relied = (list, label) => at(list, label).relied;
  assert.notEqual(relied(EDITED, 'Four.named(uint256)'), relied(BEFORE, 'Four.named(uint256)'), 'LibX.f was edited');
  assert.match(relied(BEFORE, 'Four.named(uint256)'), /^[0-9a-f]{64}$/);
  assert.equal(relied(BEFORE, 'LibX.f(uint256)'), null);
  // `LibX.f(LibY.f(x))` with the two bodies swapped: the same texts, each under the other's name.
  const swapped = tree('before', (text) => text.replace(/x \+ ([79]);/g, (_, n) => `x + ${n === '7' ? 9 : 7};`));
  assert.notEqual(relied(swapped, 'Both.chain(uint256)'), relied(BEFORE, 'Both.chain(uint256)'), 'the swap changes what the caller does');
});

test('hash: code moved to another file, with what it names unchanged, keeps its hash (§10.1)', () => {
  for (const label of ['authorize(address)', 'isOpen()', 'step(uint256)', 'bound(uint256)', 'plain(uint256)', 'modifier onlyOwner()']) {
    assert.equal(hashIn(MOVED, `Guarded.${label}`, 'Facet'), hashIn(BEFORE, `Guarded.${label}`, 'Two'), label);
  }
});

test('hash: functions that call each other change together, and stay two items', () => {
  const h = (list, f) => hashIn(list, `LibLoop.${f}(uint256)`, 'LibLoop');
  assert.notEqual(h(EDITED, 'odd'), h(BEFORE, 'odd'));
  assert.notEqual(h(EDITED, 'even'), h(BEFORE, 'even'), 'even calls the edited odd');
  assert.notEqual(h(BEFORE, 'even'), h(BEFORE, 'odd'));
});

test('hash: the report lists every place a reviewed hash sits', () => {
  const d = at(BEFORE, 'Guarded.plain(uint256)');
  const r = buildReport(BEFORE, { entries: { [d.hash]: { firstRead: 'R1', ...made('One', 'firstRead') } } }, {});
  assert.deepEqual(r.places.map((p) => [p.reviewedIn.firstRead, p.at.map((x) => x.contract)]), [['One', ['One', 'Two']]]);
});

test('entry check: each mark names a contract that carries the code at the commit', () => {
  const h = hashIn(BEFORE, 'Guarded.isOpen()', 'One');
  const p = (e) => lp({ entries: { [h]: { firstRead: 'R1', firstReaderThread: 'T1', commit: 'abcdef1', ...e } } }, () => BEFORE);
  assert.deepEqual(p(made('One', 'firstRead')), []);
  assert.match(p({})[0], /firstRead mark names no contract/);
  assert.match(p(made('Two', 'firstRead'))[0], /Two does not carry it/, 'the other meaning');
});

test('unit: a declaration with several meanings is listed for each, cut once, and read back as recorded (§2.1, §3.2)', () => {
  const root = join(HERE, 'fixtures', 'declaration-hash', 'before');
  const g = graph(root, []);
  const files = Object.fromEntries(['src/Code.sol', 'src/Lib.sol'].map((p) => [p, readFileSync(join(root, p))]));
  const members = (name) => deriveUnit(name, { ...g, ledger: { entries: {} } }).slices[0].declarations;
  const meanings = (list) => list.filter((d) => d.label === 'Guarded.isOpen()').map((d) => d.contracts);
  const record = (name, list) => ({ unit: name, slice: 1, of: 1, limit: 1000, members: JSON.parse(JSON.stringify(list.map((d) => [d.path, d.label, d.contracts]))) });
  for (const [name, expected] of [['Guarded', [['One'], ['Two']]], ['One', [['One']]]]) {
    const list = members(name);
    assert.deepEqual(meanings(list), expected);
    const once = list.filter((d, i) => list.findIndex((x) => x.start === d.start && x.path === d.path) === i);
    assert.deepEqual(baseFiles(files, list), baseFiles(files, once), `${name}: each span cut once`);
    const u = unitFromRecord(record(name, list), { unit: name, slice: 1 }, g.decls);
    assert.deepEqual(u.slices[0].declarations.map((d) => [d.label, d.hash]), list.map((d) => [d.label, d.hash]));
    for (const c of expected) assert.match(describeSlice(u, 0, g), new RegExp(`Guarded\\.isOpen\\(\\)\\n  - as it means in: ${c[0]}\\n`));
  }
  // The recorded contracts no longer share one meaning: derive the unit again.
  const split = { ...record('One', []), members: [['src/Code.sol', 'Guarded.isOpen()', ['One', 'Two']]] };
  assert.throws(() => unitFromRecord(split, { unit: 'One', slice: 1 }, g.decls), /Guarded\.isOpen\(\) \(not unique\)/);
});

const BIG = at(BEFORE, 'LibStore.Big');

test('parts: a struct over the limit is cut at its fields, in order, whole and once, each part inside the limit (§3.2)', () => {
  assert.equal(partsOf(BIG, 1000).length, 1);
  const parts = partsOf(BIG, 5);
  assert.deepEqual(parts.map((p) => p.range), [[1, 2], [3, 4], [5, 5]]);
  assert.ok(parts.length > 1 && parts.every((p) => p.lines <= 5 && p.of === BIG.hash));
  assert.equal(parts[0].start, BIG.start);
  assert.equal(parts.at(-1).end, BIG.end);
  assert.equal(parts.reduce((a, p) => a + p.lines, 0), BIG.lines, 'the parts hold the struct\'s lines once, the comment above it included');
  for (let i = 1; i < parts.length; i++) {
    assert.equal(parts[i].start, parts[i - 1].end);
    assert.equal(parts[i].range[0], parts[i - 1].range[1] + 1);
  }
  assert.equal(new Set(parts.map((p) => p.hash)).size, parts.length);
  const src = readFileSync(join(HERE, 'fixtures', 'declaration-hash', 'before', BIG.path));
  assert.match(src.subarray(parts[0].start, parts[0].end).toString(), /uint256 b; \/\/ beside b\n$/, 'a comment beside a field stays with it');
});

const part = (d, first, last, marks) => [partHash(d.hash, first, last), { of: d.hash, fields: [first, last], commit: 'abcdef1', firstReaderThread: 'T1', secondReaderThread: 'T9', secondReadAt: READ_AT, ...Object.fromEntries(marks.map((m) => [m, 'R1'])), ...made('LibStore', ...marks) }];
const ONCE = ['firstRead', 'secondRead', 'reviewer', 'specification']; // every mark a part can carry
/** The closing read of the whole struct: one entry, on the struct itself. */
const closing = (d, thread = 'X1') => [d.hash, { crossReview: 'C1', crossReviewThread: thread, commit: 'abcdef1', ...made('LibStore', 'crossReview') }];

test('parts: not covered while any part lacks a mark, nor after an edit to any field (§10.34)', () => {
  const ledger = (entries) => ({ sizeLimit: { lines: 5 }, entries: Object.fromEntries(entries) });
  const rows = (list, l) => buildReport(list, l, {}).uncovered.filter((u) => u.declaration.includes(':LibStore.Big'));
  const count = partsOf(BIG, 5).length;
  assert.equal(rows(BEFORE, ledger([])).length, count, 'the report counts the parts');
  assert.equal(rows(BEFORE, ledger([part(BIG, 1, 2, ONCE), closing(BIG)])).length, count - 1);
  assert.ok(rows(BEFORE, ledger([part(BIG, 1, 2, ONCE), part(BIG, 3, 5, ONCE.slice(0, 3)), closing(BIG)])).length > 0, 'one mark missing');
  const all = ledger([part(BIG, 1, 2, ONCE), part(BIG, 3, 5, ONCE), closing(BIG)]);
  assert.deepEqual(rows(BEFORE, all), []);
  assert.equal(rows(EDITED, all).length, count, 'an edit to one field takes every part\'s marks');
});

test('parts: the cross review is one closing read of the whole, never put together from parts (§3.2)', () => {
  const five = [...ONCE, 'crossReview'];
  const parts = [part(BIG, 1, 2, five), part(BIG, 3, 5, five)];
  const marks = marksReader(Object.fromEntries(parts));
  for (const p of partsOf(BIG, 5)) assert.equal(marks(p).crossReview, false, p.label);
  const p = (...entries) => lp({ entries: Object.fromEntries(entries) }, () => BEFORE).join('\n');
  assert.match(p([parts[0][0], { ...parts[0][1], crossReviewThread: 'X1' }]), /cross-review mark on a part/);
  const read = (first, last, thread) => { const [k, e] = part(BIG, first, last, ONCE); return [k, { ...e, firstReaderThread: thread }]; };
  assert.equal(p(read(1, 2, 'T1'), read(3, 5, 'T2'), closing(BIG)), '');
  assert.match(p(read(1, 2, 'T1'), read(3, 5, 'T2'), closing(BIG, 'T2')), /made by a thread that read the same code in its first review/);
  const [k, fixed] = read(1, 2, 'T1');
  assert.match(p([k, { ...fixed, fixThread: 'X1' }], read(3, 5, 'T2'), closing(BIG)), /cross review was made by the thread that wrote the fix/, 'a fix in any part counts against the read of the whole');
});

test('parts: a writer named on any entry of the same fields reads none of them', () => {
  const said = (...entries) => lp({ entries: Object.fromEntries(entries) }, () => BEFORE).join('\n');
  const wrote = ([k, e], thread) => [k, { ...e, fixThread: thread }];
  const by = ([k, e], key, thread) => [k, { ...e, [key]: thread }];
  const reads = [['firstReaderThread', /first security read was made by the thread that wrote the fix/], ['secondReaderThread', /second security read was made by the thread that wrote the fix/]];
  for (const [key, refused] of reads) {
    assert.match(said(wrote(closing(BIG), 'w'), by(part(BIG, 1, 2, ONCE), key, 'w')), refused, `${key}: the writer on the whole, the read on a part`);
    assert.match(said(wrote(part(BIG, 1, 3, ONCE), 'w'), by(part(BIG, 3, 5, ONCE), key, 'w')), refused, `${key}: two parts that share a field`);
    const whole = [BIG.hash, { ...part(BIG, 1, 2, ONCE)[1], of: undefined, fields: undefined, [key]: 'w' }];
    assert.match(said(wrote(part(BIG, 1, 2, ONCE), 'w'), whole), refused, `${key}: the writer on a part, the read of the whole`);
    assert.doesNotMatch(said(wrote(part(BIG, 1, 2, ONCE), 'w'), by(part(BIG, 3, 5, ONCE), key, 'w')), /wrote the fix/, `${key}: other fields are another piece of code`);
  }
});

test('parts: marks outlive a change of the size limit', () => {
  const entries = Object.fromEntries([part(BIG, 1, 2, ONCE), part(BIG, 3, 5, ONCE), closing(BIG)]);
  const marks = marksReader(entries);
  for (const limit of [1000, 7, 3]) for (const p of partsOf(BIG, limit)) assert.ok(marks(p).firstRead && marks(p).crossReview, `${limit}: ${p.label}`);
});

test('parts: an entry that is not a run of the struct\'s fields is refused', () => {
  const p = (key, e) => lp({ entries: { [key]: e } }, () => BEFORE);
  const [key, e] = part(BIG, 1, 2, ['firstRead']);
  assert.deepEqual(p(key, e), []);
  assert.match(p(key, { ...e, fields: [1, 3] })[0], /not a run of fields/);
  assert.match(p(...part(BIG, 4, 9, ['firstRead']))[0], /not a run of fields/);
  assert.match(p(key, { ...e, of: undefined })[0], /not a run of fields/);
});

test('parts: a head records a part by name, and it is found and cut again there', () => {
  const [first] = partsOf(BIG, 5);
  const byPath = new Map([[BIG.path, BEFORE.filter((d) => d.path === BIG.path)]]);
  const u = unitFromRecord({ unit: 'LibStore', slice: 1, of: 2, limit: 5, members: [[first.path, first.label]] }, { unit: 'LibStore', slice: 1 }, { byPath });
  assert.deepEqual(u.slices[0].declarations.map((d) => [d.start, d.end]), [[first.start, first.end]]);
});

test('a coverage report names the code it counted: the files on disk and the commit agree only when they are the same', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-identity-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
  const put = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git('init', '-q');
  put('contracts/src/A.sol', 'contract A {}\n');
  put('contracts/src/lib/B é.sol', 'contract B {}\n');
  put('contracts/review-coverage/accepted.json', '{}\n');
  put('README.md', 'one\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  const first = commitId(dir);
  assert.match(first, /^[0-9a-f]{40}$/);
  const counted = countedAt(dir, first);
  assert.equal(countedOnDisk(dir), counted);

  for (const [path, before] of [['contracts/src/A.sol', 'contract A {}\n'], ['contracts/review-coverage/accepted.json', '{}\n']]) {
    put(path, 'changed\n');
    assert.notEqual(countedOnDisk(dir), counted, `an edited ${path} is other code`);
    put(path, before);
  }
  assert.equal(countedOnDisk(dir), counted);
  put('README.md', 'two\n');
  assert.equal(countedOnDisk(dir), counted, 'a file nobody counts');
  put('contracts/src/C.sol', 'contract C {}\n');
  assert.notEqual(countedOnDisk(dir), counted, 'a file more is other code');
  git('add', '-A');
  git('commit', '-q', '-m', 'two');
  assert.equal(countedAt(dir, commitId(dir)), countedOnDisk(dir));
  assert.equal(countedAt(dir, first), counted, 'an older commit is read as it was');
  assert.equal(commitId(dir, 'f'.repeat(40)), null);
  assert.equal(countedAt(dir, 'f'.repeat(40)), null);
});

test('no evidence is written from inputs that are not the commit, a linked library included', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-inputs-'));
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...a], { cwd, encoding: 'utf8', stdio: 'pipe' });
  const put = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  put('linked/L.sol', 'library L {}\n');
  git(join(dir, 'linked'), 'init', '-q');
  git(join(dir, 'linked'), 'add', '-A');
  git(join(dir, 'linked'), 'commit', '-q', '-m', 'one');
  const top = join(dir, 'top');
  put('top/contracts/src/A.sol', 'contract A {}\n');
  put('top/contracts/review-coverage/ledger.json', '{}\n');
  put('top/contracts/remappings.txt', 'a/=lib/a/\n');
  put('top/contracts/lib/kept/K.sol', 'library K {}\n');
  git(top, 'init', '-q');
  git(top, 'submodule', 'add', '-q', join(dir, 'linked'), 'contracts/lib/linked');
  git(top, 'add', '-A');
  git(top, 'commit', '-q', '-m', 'one');
  assert.deepEqual(uncommitted(top), []);
  for (const path of ['contracts/src/A.sol', 'contracts/remappings.txt', 'contracts/lib/kept/K.sol', 'contracts/lib/linked/L.sol', 'contracts/review-coverage/ledger.json']) {
    const file = join(top, path);
    const before = readFileSync(file);
    writeFileSync(file, 'changed\n');
    assert.equal(uncommitted(top).length, 1, path);
    writeFileSync(file, before);
    assert.deepEqual(uncommitted(top), [], path);
  }
  put('top/contracts/lib/linked/New.sol', 'library N {}\n');
  assert.equal(uncommitted(top).length, 1, 'a file added to a linked library');
  git(join(top, 'contracts/lib/linked'), 'add', '-A');
  git(join(top, 'contracts/lib/linked'), 'commit', '-q', '-m', 'two');
  assert.equal(uncommitted(top).length, 1, 'a linked library at another commit');
});
