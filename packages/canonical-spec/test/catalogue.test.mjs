// The test catalogue and the tags (#3948, CanonicalSpecDesign §10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFile, readPartyEntry, readRefusedFor } from '../src/parse.mjs';
import { catalogue, dimensionValues, obligationId, otherCallers, renderDomain, routes, rowKeys, slug, testsOwed } from '../src/catalogue.mjs';
import { checkTags, findSolc, gapReport, readScripts, readSolidity, resolveRuns } from '../src/tags.mjs';
import { main as catalogueMain, readFolder } from '../bin/catalogue.mjs';
import { specIndex } from '../bin/tags.mjs';
import { tracePages } from '../src/trace.mjs';

const STMT = (id, kind, parts, owed = `the defaults for a ${kind}.`) => `### ${id} · ${kind}

**Who:** the vault's owner.
**When:** it applies.

The outcome.

${parts}- **Tests owed:** ${owed}
`;

const MODEL = `### Model: a lien

**States:**

- None (start): nothing.
- Bound: bound.
- Released (end): ended.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| None | Bind | The owner | VLT-001 | Bound |
| Bound | Pay the other side | A repayment | VLT-001, VLT-003 | Bound |
| Bound | Release | The owner | VLT-001 | Released |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Bind | A second binding, VLT-002 |
| Pay the other side | Beyond the lien, VLT-002 |
| Release | By anyone else, VLT-002 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| The kind of lien | An offer's; a loan's | VLT-001 |
| The price | Vouched for; none | VLT-001 |
`;

const SPEC = [
  STMT('VLT-001', 'rule', ''),
  STMT('VLT-002', 'refusal', '- **Refused as:** a second binding.\n'),
  STMT('VLT-003', 'fund movement', '- **From:** a.\n- **To:** b.\n- **Comes to rest in:** the vault.\n- **Amount:** all.\n- **Rounding:** down.\n'),
  STMT('VLT-004', 'never', '- **Against:** VLT-T01, VLT-T02.\n- **Watch:** an event.\n', 'the defaults for a never, on every step.'),
  STMT('VLT-005', 'setting', '- **Parameter:** PRM-001.\n'),
  STMT('VLT-006', 'rule', '', 'one functional test for each way a loan opens.'),
  MODEL,
].join('\n');

const parsed = () => [parseFile('docs/CanonicalSpec/vault.md', SPEC)];
const ids = () => [...catalogue(parsed()).values()].flatMap((d) => [...d.statements, ...d.models].flatMap((x) => x.obligations)).map(obligationId);

test('helpers: slug, Tests owed, dimension values', () => {
  assert.equal(slug('Pay the other side'), 'pay-the-other-side');
  assert.equal(slug("A lien's state"), 'liens-state');
  assert.deepEqual(testsOwed({ parts: { 'Tests owed': 'the defaults for a rule, and a path where the amount is not returned.' } }), { defaults: true, extra: 'a path where the amount is not returned' });
  assert.deepEqual(testsOwed({ parts: { 'Tests owed': 'the defaults for an always possible.' } }), { defaults: true, extra: '' });
  assert.deepEqual(testsOwed({ parts: { 'Tests owed': 'the defaults for a rule (APP owed: the tests of each surface).' } }), { defaults: true, extra: '(APP owed: the tests of each surface)' });
  assert.deepEqual(testsOwed({ parts: { 'Tests owed': 'one functional test for each way a loan opens.' } }), { defaults: false, extra: 'one functional test for each way a loan opens' });
  assert.deepEqual(dimensionValues("An open offer's, a loan's collateral, a rental's prepayment"), ["An open offer's", "a loan's collateral", "a rental's prepayment"]);
  assert.deepEqual(dimensionValues('Vouched for by the guard; not vouched for; none'), ['Vouched for by the guard', 'not vouched for', 'none']);
});

test('[test 7] each kind owes its defaults, keyed by the model steps that cite it', () => {
  const all = ids();
  // A rule owes a unit and a functional test, and a process step for each model step it guards.
  for (const o of ['VLT-001 unit', 'VLT-001 functional', 'VLT-001 process lien.bind', 'VLT-001 process lien.pay-the-other-side', 'VLT-001 process lien.release']) assert.ok(all.includes(o), o);
  // A refusal owes one functional test for each refusal out of state it gives.
  for (const o of ['VLT-002 functional lien.none.bind', 'VLT-002 functional lien.bound.release']) assert.ok(all.includes(o), o);
  assert.ok(!all.includes('VLT-002 functional'), 'a refusal cited by the model owes its steps, not a bare test');
  // A fund movement owes limits, rounding, a worked example and a balance check on each step.
  for (const o of ['VLT-003 unit limits', 'VLT-003 unit rounding', 'VLT-003 example', 'VLT-003 balance lien.pay-the-other-side']) assert.ok(all.includes(o), o);
  // A never owes an invariant and one abuse case for each threat; the extra text is one more obligation.
  for (const o of ['VLT-004 invariant', 'VLT-004 abuse VLT-T01', 'VLT-004 abuse VLT-T02', 'VLT-004 extra']) assert.ok(all.includes(o), o);
  // A setting owes each bound and one step past it, the delay and the deployed value.
  for (const o of ['VLT-005 unit at-low', 'VLT-005 unit past-high', 'VLT-005 functional delay', 'VLT-005 deploy value']) assert.ok(all.includes(o), o);
  // Tests owed that does not name the defaults owes its own text alone.
  assert.deepEqual(all.filter((o) => o.startsWith('VLT-006')), ['VLT-006 extra']);
});

test('[test 8] a model owes every step, every refusal out of state, every pair, every route and its dimensions', () => {
  const all = ids();
  assert.ok(all.includes('model:lien step none.bind'));
  assert.ok(all.includes('model:lien refused released.bind'), 'a step from a state that does not allow it');
  assert.ok(all.includes('model:lien refused none.release'));
  assert.ok(!all.includes('model:lien refused none.bind'), 'an allowed step is not a refusal');
  assert.ok(all.includes('model:lien pair none.bind>bound.release'));
  assert.ok(all.includes('model:lien route none.bind>bound.release'));
  // The repayment moves funds (VLT-003 is a fund movement): every value of every dimension on it.
  assert.ok(all.includes('model:lien dimension bound.pay-the-other-side.kind-of-lien=offers'));
  assert.ok(all.includes('model:lien dimension bound.pay-the-other-side.price=none'));
  // Each other step: every pair of values of two dimensions, at least once, keyed by the step.
  assert.ok(all.includes('model:lien dimension-pair none.bind.kind-of-lien=loans,price=vouched-for'));
  assert.ok(all.includes('model:lien dimension-pair bound.release.kind-of-lien=loans,price=vouched-for'));
  assert.ok(!all.some((o) => /dimension-pair bound\.pay-the-other-side\./.test(o)), 'a fund movement owes every value instead');
});

test('obligation ids are unique and stable: same specification, same page, byte for byte', () => {
  const all = ids();
  assert.equal(new Set(all).size, all.length);
  const [d] = [...catalogue(parsed()).values()];
  assert.equal(renderDomain(d, 'vault'), renderDomain([...catalogue(parsed()).values()][0], 'vault'));
});

test('a refusal that names the state it is refused from owes its test from that state alone', () => {
  // "while one is bound" is the state itself: the step runs from None, and the
  // refusal is met from Bound, which no row of that step runs from.
  const spec = SPEC.replace('| Bind | A second binding, VLT-002 |', '| Bind | From Bound: while one is bound, VLT-002 |');
  const all = [...catalogue([parseFile('docs/CanonicalSpec/vault.md', spec)]).values()]
    .flatMap((d) => [...d.statements, ...d.models].flatMap((x) => x.obligations))
    .map(obligationId);
  assert.ok(all.includes('VLT-002 functional lien.bound.bind'), 'keyed from the state it names');
  assert.ok(!all.includes('VLT-002 functional lien.none.bind'), 'not from the state the step runs from');
  // The other rows, which name no state, keep the states their steps run from.
  assert.ok(all.includes('VLT-002 functional lien.bound.release'));
});

test('a statement cited by two models owes a joint path', () => {
  const second = MODEL.replace('### Model: a lien', '### Model: a vault').replaceAll('VLT-002', 'VLT-001');
  const all = [...catalogue([parseFile('docs/CanonicalSpec/vault.md', `${SPEC}\n${second}`)]).values()]
    .flatMap((d) => d.statements.flatMap((x) => x.obligations))
    .map(obligationId);
  assert.ok(all.includes('VLT-001 process joint.lien+vault'));
  assert.ok(!all.some((o) => o.startsWith('VLT-002') && o.includes('joint')), 'one model, no joint path');
});

test('[test 9] the committed catalogue is refused when stale, and accepted once written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'catalogue-'));
  const folder = join(dir, 'spec');
  mkdirSync(folder);
  writeFileSync(join(folder, 'vault.md'), SPEC);
  const out = join(folder, 'catalogue');
  const quiet = (fn) => {
    const e = console.error;
    const l = console.log;
    console.error = () => {};
    console.log = () => {};
    try {
      return fn();
    } finally {
      console.error = e;
      console.log = l;
    }
  };
  assert.equal(quiet(() => catalogueMain([], { folder, out })), 1, 'no catalogue yet');
  assert.equal(quiet(() => catalogueMain(['--write'], { folder, out })), 0);
  assert.equal(quiet(() => catalogueMain([], { folder, out })), 0);
  writeFileSync(join(folder, 'vault.md'), SPEC.replace('| Bound | Release | The owner | VLT-001 | Released |', '| Bound | Release | The owner | VLT-001, VLT-003 | Released |'));
  assert.equal(quiet(() => catalogueMain([], { folder, out })), 1, 'a model change makes it stale');
  writeFileSync(join(out, 'old.md'), 'x');
  assert.equal(quiet(() => catalogueMain(['--write'], { folder, out })), 0);
  assert.equal(quiet(() => catalogueMain([], { folder, out })), 1, 'a page no domain makes is stale');
});

test('[test 17] tags: a tag must name an obligation the catalogue lists, or in code a statement', () => {
  const index = specIndex(parsed());
  index.retired.add('VLT-010');
  const tag = (words, file = 'contracts/test/X.t.sol', on = 'function') => ({ file, line: 1, on, name: 'test_x', contract: 'X', visibility: 'public', words: (() => { const w = words.split(' '); return { id: w[0] ?? '', kind: w[1] ?? '', key: w.slice(2).join(' '), extra: w.length > 3 }; })() });
  const errs = (t) => checkTags([t], index).map((e) => e.message);
  assert.deepEqual(errs(tag('VLT-002 functional lien.none.bind')), []);
  assert.deepEqual(errs(tag('VLT-001 unit')), [], 'an empty key where the kind owes one test');
  assert.match(errs(tag('VLT-002 functional'))[0], /matches no obligation/, 'no key where the kind owes several');
  assert.match(errs(tag('VLT-002 functional lien.nothing'))[0], /matches no obligation/);
  assert.match(errs(tag('VLT-099 unit'))[0], /does not exist/);
  assert.match(errs(tag('VLT-010 unit'))[0], /retired/);
  assert.match(errs(tag('VLT-950 unit'))[0], /held statement/);
  assert.match(errs(tag('VLT-001'))[0], /a test names the obligation/);
  assert.deepEqual(errs(tag('model:lien refused released.bind')), []);
  assert.match(errs(tag('model:pin step x'))[0], /does not exist/);
  // In code a tag names the statement alone.
  assert.deepEqual(errs(tag('VLT-001', 'contracts/src/facets/X.sol')), []);
  assert.match(errs(tag('VLT-001 unit', 'contracts/src/facets/X.sol'))[0], /by its id alone/);
  // A script test's title.
  assert.deepEqual(errs(tag('VLT-003 unit rounding', 'apps/app/src/x.test.ts', 'test')), []);
});

test('the script reader takes tags at the start of test titles and refuses a stray one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tags-'));
  writeFileSync(join(dir, 'a.test.ts'), [
    "it('[VLT-001 unit] [VLT-003 unit rounding] rounds down', () => {});",
    'test.skip(`[VLT-002 functional lien.none.bind] refuses`, () => {});',
    "describe('[VLT-001 unit] a group', () => {});",
    "const x = '[VLT-001 unit]';",
    "it.each([[0, 'a)'], [1, '[b]']])('[VLT-001 unit] handles %s', (n) => {});",
    'test.concurrent.each`\n  a | b\n`(\'[VLT-001 functional] table $a\', () => {});',
    "// it('[VLT-001 unit] commented out', () => {});",
    "const quoted = \"it('[VLT-001 unit] in a string')\"; const re = /it\\('/; it('[VLT-003 unit rounding] after a regex', () => {});",
    "test.describe('[VLT-001 unit] a suite', () => {}); test.step('[VLT-001 unit] a step', () => {});",
    "it.skipIf(process.env.CI)('[VLT-001 functional] owner\\'s skip', () => {});",
  ].join('\n'));
  const { tags, errors } = readScripts(dir, ['a.test.ts']);
  assert.deepEqual(tags.map((t) => [t.line, `${t.words.id} ${t.words.kind} ${t.words.key}`.trim()]), [[1, 'VLT-001 unit'], [1, 'VLT-003 unit rounding'], [2, 'VLT-002 functional lien.none.bind'], [5, 'VLT-001 unit'], [8, 'VLT-001 functional'], [10, 'VLT-003 unit rounding'], [12, 'VLT-001 functional']]);
  assert.equal(tags[6].name, "[VLT-001 functional] owner's skip", 'a title is matched as the runner reports it, escapes decoded');
  assert.equal(tags[3].name, '[VLT-001 unit] handles %s', 'a tag keeps its test title');
  assert.deepEqual(errors.map((e) => e.line), [3, 4, 9, 10, 11, 11], 'a tag in a comment, a string, a suite or a step is no test');
});

test('the Solidity reader takes tags from the syntax tree and refuses one on nothing', { skip: !findSolc() && 'no solc 0.8.29 here' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'tags-sol-'));
  mkdirSync(join(dir, 'contracts/test'), { recursive: true });
  writeFileSync(join(dir, 'contracts/test/X.t.sol'), `// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;
import {Test} from "forge-std/Test.sol";
/// @custom:spec VLT-001 unit
contract X is Test {
    /// @notice Binds.
    /// @custom:spec VLT-002 functional lien.none.bind
    /// @custom:spec VLT-001 functional
    function test_bind() public {}

    /**
     * @custom:spec VLT-003 unit rounding
     */
    function test_round() public {}

    /// @custom:spec VLT-001
    error Nope();

    function test_plain() public {}
}
`);
  const { tags, errors } = readSolidity(dir, ['contracts/test/X.t.sol']);
  assert.deepEqual(tags.map((t) => [t.line, t.on, t.name, `${t.words.id} ${t.words.kind} ${t.words.key}`.trim()]), [
    [7, 'function', 'test_bind', 'VLT-002 functional lien.none.bind'],
    [8, 'function', 'test_bind', 'VLT-001 functional'],
    [12, 'function', 'test_round', 'VLT-003 unit rounding'],
    [16, 'error', 'Nope', 'VLT-001'],
  ]);
  assert.deepEqual(errors.map((e) => e.line), [4], 'the tag on the contract is on no function');
});

test('the gap report lists every obligation with the tests that carry it, and the open ones', () => {
  const index = specIndex(parsed());
  const tags = [{ file: 'contracts/test/X.t.sol', line: 7, on: 'function', name: 'test_bind', contract: 'X', words: { id: 'VLT-002', kind: 'functional', key: 'lien.none.bind' } }];
  const r = gapReport(index.obligations, tags);
  // A refusal that lists no parties shows its tests but never counts as carried.
  assert.match(r, /0 of \d+ obligations carry at least one test/);
  assert.match(r, /\| `VLT-002 functional lien.none.bind` \| contracts\/test\/X.t.sol:7 X.test_bind \(\*\*parties not split\*\*\) \|/);
  assert.match(r, /\| `VLT-002 functional lien.bound.release` \| \*\*none\*\* \(\*\*parties not split\*\*\) \|/);
});

test('[test 39] a refusal listing its parties owes one test from each state for each party', () => {
  const spec = SPEC.replace('- **Refused as:** a second binding.\n', '- **Refused as:** a second binding.\n- **Refused for:** a stranger; a flagged owner.\n');
  const p = [parseFile('docs/CanonicalSpec/vault.md', spec)];
  assert.deepEqual(p[0].errors ?? [], []);
  const index = specIndex(p);
  const own = index.obligations.filter((o) => o.id === 'VLT-002').map(obligationId);
  for (const o of ['VLT-002 functional lien.none.bind.stranger', 'VLT-002 functional lien.none.bind.flagged-owner', 'VLT-002 functional lien.bound.release.stranger']) assert.ok(own.includes(o), o);
  assert.ok(!own.some((o) => /lien\.none\.bind$/.test(o)), 'no row without its party');
  const r = gapReport(index.obligations, [{ file: 'contracts/test/X.t.sol', line: 7, on: 'function', name: 'test_bind', contract: 'X', words: { id: 'VLT-002', kind: 'functional', key: 'lien.none.bind.stranger' } }]);
  assert.match(r, /1 of \d+ obligations carry at least one test/);
  assert.match(r, /\| `VLT-002 functional lien.none.bind.flagged-owner` \| \*\*none\*\* \|/);
  // The field belongs on a refusal alone.
  const wrong = parseFile('docs/CanonicalSpec/vault.md', SPEC.replace('**Tests owed:** the defaults for a rule', '**Refused for:** a stranger.\n- **Tests owed:** the defaults for a rule'));
  assert.ok((wrong.errors ?? []).some((e) => /belongs on a refusal/.test(e.message ?? e)), 'Refused for on a rule is refused');
});

test('the folder as committed: its catalogue is current', () => {
  const quiet = console.log;
  console.log = () => {};
  try {
    assert.equal(catalogueMain([]), 0, 'run node packages/canonical-spec/bin/catalogue.mjs --write');
  } finally {
    console.log = quiet;
  }
  assert.ok(readFolder().length > 0);
  assert.ok(readFileSync(new URL('../../../docs/CanonicalSpec/catalogue/vault.md', import.meta.url), 'utf8').includes('Generated by packages/canonical-spec/bin/catalogue.mjs'));
});

test('[test 39] a refusal owes one test from each state its step runs from', () => {
  const twoStates = MODEL.replace('| Bound | Release | The owner | VLT-001 | Released |', '| Bound | Release | The owner | VLT-001 | Released |\n| None | Release | The owner | VLT-001 | Released |');
  const all = [...catalogue([parseFile('docs/CanonicalSpec/vault.md', SPEC.replace(MODEL, twoStates))]).values()]
    .flatMap((d) => d.statements.flatMap((x) => x.obligations))
    .map(obligationId)
    .filter((o) => o.startsWith('VLT-002'));
  assert.ok(all.includes('VLT-002 functional lien.bound.release'));
  assert.ok(all.includes('VLT-002 functional lien.none.release'));
  assert.ok(!all.includes('VLT-002 functional lien.release'), 'no one row standing for both states');
});

test('the Solidity reader places tags and spans by character, past non-ASCII text', { skip: !findSolc() && 'no solc 0.8.29 here' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'tags-utf8-'));
  mkdirSync(join(dir, 'contracts/src'), { recursive: true });
  writeFileSync(join(dir, 'contracts/src/F.sol'), `// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;
// ─── a divider ─── and a ✓ ───
contract F {
    /// @custom:spec VLT-001 — the rule
    function f() external pure returns (uint256) {
        return 1;
    }
}
`);
  const { tags, errors } = readSolidity(dir, ['contracts/src/F.sol']);
  assert.deepEqual(errors, []);
  assert.deepEqual(tags.map((t) => [t.line, t.name, t.span, t.words.id]), [[5, 'f', [6, 8], 'VLT-001']]);
});

test('two rows sharing a state and a step keep distinct keys in every obligation that names a row', () => {
  const twoCallers = MODEL.replace('| None | Bind | The owner | VLT-001 | Bound |', '| None | Bind | The owner | VLT-001 | Bound |\n| None | Bind | A signer | VLT-001, VLT-003 | Bound |');
  const all = [...catalogue([parseFile('docs/CanonicalSpec/vault.md', SPEC.replace(MODEL, twoCallers))]).values()]
    .flatMap((d) => d.models.flatMap((x) => x.obligations))
    .map(obligationId);
  assert.equal(new Set(all).size, all.length, 'no obligation listed twice');
  for (const o of ['model:lien step none.bind.owner', 'model:lien step none.bind.signer', 'model:lien pair none.bind.owner>bound.release', 'model:lien pair none.bind.signer>bound.release', 'model:lien route none.bind.signer>bound.release']) assert.ok(all.includes(o), o);
  assert.ok(!all.includes('model:lien step none.bind'), 'no bare key standing for both rows');
  assert.deepEqual([...rowKeys([{ From: 'A', Step: 'S', Who: 'X', 'Guarded by': 'VLT-001' }, { From: 'A', Step: 'S', Who: 'X', 'Guarded by': 'VLT-002' }]).values()], ['a.s.x.vlt-001', 'a.s.x.vlt-002']);
});

test('a model with more routes than the limit is refused, not cut short', () => {
  // Thirteen steps in a row, each with two ways through: 8,192 routes.
  const steps = [];
  for (let i = 0; i < 13; i++) for (const w of ['A', 'B']) steps.push({ From: `S${i}`, Step: `go ${w}`, Who: 'x', 'Guarded by': '', To: `S${i + 1}` });
  const m = { name: 'wide', file: 'f.md', line: 1, start: 'S0', ends: ["S13"], steps };
  assert.throws(() => routes(m), /more than 5000 routes/);
  assert.equal(routes(m, 10000).length, 8192);
});

const GLOSSARY = `# Glossary

## Parties

| Short name | Party | Means |
| --- | --- | --- |
| owner | a vault's owner | the wallet the vault belongs to |
| signer | a signer | a wallet the owner named to act |
| stranger | a stranger | anyone else |

## Party qualifiers

| Qualifier | Means |
| --- | --- |
| flagged | screened as sanctioned |
`;

test('with the glossary party list: refusals keyed by its entries, authorities split by the other parties, unknown names refused', async () => {
  const { checkSpec } = await import('../src/check.mjs');
  const spec = SPEC
    .replace('- **Refused as:** a second binding.\n', '- **Refused as:** a second binding.\n- **Refused for:** stranger; flagged owner.\n');
  const auth = STMT('VLT-007', 'authority', '- **Held by:** the owner.\n- **Changed by:** nobody.\n');
  const parsedWith = (s) => [parseFile('docs/CanonicalSpec/vault.md', `${s}\n${auth}`), parseFile('docs/CanonicalSpec/glossary.md', GLOSSARY)];
  const own = (p, id) => [...catalogue(p).values()].flatMap((d) => d.statements.flatMap((x) => x.obligations)).filter((o) => o.id === id).map(obligationId);
  const p = parsedWith(spec);
  assert.ok(own(p, 'VLT-002').includes('VLT-002 functional lien.none.bind.flagged-owner'));
  assert.ok(own(p, 'VLT-002').includes('VLT-002 functional lien.none.bind.stranger'));
  assert.deepEqual(own(p, 'VLT-007').filter((o) => o.includes('other-caller')).sort(), ['VLT-007 functional other-caller.signer', 'VLT-007 functional other-caller.stranger']);
  const party = (ps) => checkSpec(ps).filter((f) => f.rule === 'party').map((f) => f.message);
  assert.deepEqual(party(p), []);
  const bad = party(parsedWith(spec.replace('stranger; flagged owner', 'alien; noisy owner')));
  assert.equal(bad.length, 2);
  assert.match(bad[0], /"alien" is not a party in the glossary/);
  assert.match(bad[1], /"noisy" is not a party qualifier in the glossary/);
  // Without the glossary list, authorities keep one other-caller and nothing is refused.
  const bare = [parseFile('docs/CanonicalSpec/vault.md', `${spec}\n${auth}`)];
  assert.deepEqual(own(bare, 'VLT-007').filter((o) => o.includes('other-caller')), ['VLT-007 functional other-caller']);
  assert.deepEqual(party([parseFile('docs/CanonicalSpec/vault.md', spec.replace('stranger; flagged owner', 'alien'))]), []);
});

test('a Solidity tag sits on a test forge runs: never on an error, a helper or a test nothing inherits', { skip: !findSolc() && 'no solc 0.8.29 here' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'spec-runs-'));
  mkdirSync(join(dir, 'contracts/test'), { recursive: true });
  writeFileSync(join(dir, 'contracts/test/Base.t.sol'), `// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;
abstract contract GateBase {
    /// @custom:spec VLT-001 unit
    function test_gate() public {}
    /// @custom:spec VLT-001 unit
    function _helper() internal {}
    /// @custom:spec VLT-001 unit
    function setUp() public {}
    /// @custom:spec VLT-001
    error Nope();
}
abstract contract Orphan {
    /// @custom:spec VLT-001 unit
    function test_orphan() public {}
}
`);
  writeFileSync(join(dir, 'contracts/test/Gate.t.sol'), `// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;
import {GateBase} from "./Base.t.sol";
abstract contract Middle is GateBase {}
contract GateTest is Middle {}
contract GatePreTest is GateBase {}
`);
  const head = readSolidity(dir, ['contracts/test/Base.t.sol']);
  const rest = readSolidity(dir, ['contracts/test/Gate.t.sol']);
  resolveRuns(head.tags, [...head.contracts, ...rest.contracts]);
  const gate = head.tags.find((t) => t.name === 'test_gate');
  assert.deepEqual(gate.runs, [{ contract: 'GatePreTest', file: 'contracts/test/Gate.t.sol' }, { contract: 'GateTest', file: 'contracts/test/Gate.t.sol' }]);
  const index = specIndex(parsed());
  const msgs = checkTags(head.tags, index).map((e) => [e.line, e.message]);
  assert.deepEqual(msgs.map(([l]) => l), [6, 8, 10, 14]);
  assert.match(msgs[0][1], /_helper is a helper, not a test/);
  assert.match(msgs[1][1], /setUp is a helper, not a test/);
  assert.match(msgs[2][1], /an error in a test file is not a test/);
  assert.match(msgs[3][1], /no contract that runs inherits Orphan/);
});

test('an inherited test passes only when every contract that runs it passed', () => {
  const t = { file: 'contracts/test/Base.t.sol', line: 4, on: 'function', name: 'test_gate', contract: 'GateBase', visibility: 'public', runs: [{ contract: 'A', file: 'f' }, { contract: 'B', file: 'f' }], words: { id: 'VLT-001', kind: 'unit', key: '' } };
  const index = specIndex(parsed());
  const statements = parsed()[0].statements.filter((s) => s.id === 'VLT-001');
  const page = (results) => tracePages({ statements, obligations: index.obligations, tags: [t], results: new Map(results) })['VLT-001.md'];
  assert.match(page([['A.test_gate', 'passed'], ['B.test_gate', 'passed']]), /GateBase\.test_gate \| passed \|/);
  assert.match(page([['A.test_gate', 'passed'], ['B.test_gate', 'failed']]), /\| failed \|/);
  assert.match(page([['A.test_gate', 'passed'], ['C.x', 'passed']]), /\| not run \|/, 'one run not reported');
  assert.match(page([['GateBase.test_gate', 'passed'], ['C.x', 'passed']]), /\| not run \|/, 'never under the abstract base');
});

test('other callers: the longest name is read first, and a side\'s lender or borrower is its holder', () => {
  const parties = ['owner|a vault\'s owner', 'guard-owner|the guard\'s owner', 'guard-guardian|the guard\'s guardian', 'holder|a position\'s holder', 'lender|the lender', 'borrower|the borrower', 'stranger|a stranger']
    .map((r) => { const [short, party] = r.split('|'); return { short, party }; });
  const others = (held) => otherCallers({ parts: { 'Held by': held } }, parties);
  assert.deepEqual(others("the guard's owner."), ['owner', 'guard-guardian', 'holder', 'lender', 'borrower', 'stranger']);
  assert.deepEqual(others('the lender.'), ['owner', 'guard-owner', 'guard-guardian', 'borrower', 'stranger']);
  assert.deepEqual(others("the holder of the borrower's position."), ['owner', 'guard-owner', 'guard-guardian', 'lender', 'stranger']);
  assert.equal(others('nobody.'), null);
});

test('with the glossary party list: "guardian" names its record, and a signer that waits is a nominee', async () => {
  const { checkSpec } = await import('../src/check.mjs');
  const withText = (t) => [parseFile('docs/CanonicalSpec/vault.md', SPEC.replace('a second binding.', `a second binding. ${t}`)), parseFile('docs/CanonicalSpec/glossary.md', GLOSSARY)];
  const party = (t) => checkSpec(withText(t)).filter((f) => f.rule === 'party' && !/needs a \*\*Refused for:\*\* line/.test(f.message)).map((f) => f.message);
  assert.deepEqual(party("The guard's guardian and the register's guardian may pause."), []);
  assert.match(party('The guardian may pause.')[0], /"guardian" names no record/);
  assert.deepEqual(party("The guard's guardian may pause; the guardian may lift it."), [], 'once named, the bare word follows');
  assert.deepEqual(party("The guard's owner, and its guardian, may pause; the guardian may lift it."), [], '"its guardian" after the record names it');
  assert.match(party('Its guardian may pause.')[0], /names no record/);
  assert.match(party("The guardian may pause, as the guard's guardian may.")[0], /names no record/, 'the bare word before the named one');
  assert.match(party('A waiting signer may not act.')[0], /write "nominee"/);
});

test('a caller is named only with a qualifier, and is no other caller of its own', () => {
  const g = { parties: [{ short: 'owner', party: "a vault's owner" }, { short: 'caller', party: 'a caller' }, { short: 'sender', party: 'a sender' }, { short: 'stranger', party: 'a stranger' }], qualifiers: [{ qualifier: 'flagged' }] };
  assert.match(readPartyEntry('caller', g).error, /only with a qualifier/);
  assert.equal(readPartyEntry('flagged caller', g).key, 'flagged-caller');
  assert.deepEqual(otherCallers({ parts: { 'Held by': 'the owner.' } }, g.parties), ['sender', 'stranger']);
});

test('"Refused for: anyone." is a refusal that does not turn on who asks: no party key, not marked unsplit, and only as the sole entry', async () => {
  const { checkSpec } = await import('../src/check.mjs');
  const withFor = (f) => [parseFile('docs/CanonicalSpec/vault.md', SPEC.replace('- **Refused as:** a second binding.\n', `- **Refused as:** a second binding.\n- **Refused for:** ${f}\n`)), parseFile('docs/CanonicalSpec/glossary.md', GLOSSARY)];
  const own = (p) => [...catalogue(p).values()].flatMap((d) => d.statements.flatMap((x) => x.obligations)).filter((o) => o.id === 'VLT-002');
  const os = own(withFor('anyone.'));
  assert.ok(os.some((o) => obligationId(o) === 'VLT-002 functional lien.none.bind'));
  assert.ok(os.every((o) => !/parties not split/.test(o.note)));
  const party = (f) => checkSpec(withFor(f)).filter((x) => x.rule === 'party').map((x) => x.message);
  assert.deepEqual(party('anyone.'), []);
  assert.match(party('anyone; stranger.')[0], /sole entry/);
});

test('once the glossary lists parties, a refusal without "Refused for:" is refused; without a glossary it is not', async () => {
  const { checkSpec } = await import('../src/check.mjs');
  const missing = (p) => checkSpec(p).filter((x) => x.rule === 'party' && /needs a \*\*Refused for:\*\* line/.test(x.message));
  const vault = parseFile('docs/CanonicalSpec/vault.md', SPEC);
  assert.equal(missing([vault, parseFile('docs/CanonicalSpec/glossary.md', GLOSSARY)]).length, 1);
  assert.match(missing([vault, parseFile('docs/CanonicalSpec/glossary.md', GLOSSARY)])[0].message, /^VLT-002:/);
  assert.equal(missing([vault]).length, 0);
  const listed = parseFile('docs/CanonicalSpec/vault.md', SPEC.replace('- **Refused as:** a second binding.\n', '- **Refused as:** a second binding.\n- **Refused for:** anyone.\n'));
  assert.equal(missing([listed, parseFile('docs/CanonicalSpec/glossary.md', GLOSSARY)]).length, 0);
});

test('with "Role on": other callers are the parties whose role is on the same thing, and a stranger', () => {
  const p = (short, party, roleOn) => ({ short, party, roleOn });
  const parties = [p('owner', "a vault's owner", 'account'), p('signer', 'a signer', 'account'), p('holder', "a position's holder", 'position'), p('lender', 'the lender', 'position'), p('borrower', 'the borrower', 'position'), p('guard-owner', "the guard's owner", 'price guard'), p('caller', 'a caller', 'any'), p('sender', 'a sender', 'any'), p('stranger', 'a stranger', 'any')];
  const others = (held) => otherCallers({ parts: { 'Held by': held } }, parties);
  assert.deepEqual(others('the owner.'), ['signer', 'stranger']);
  assert.deepEqual(others('the lender.'), ['borrower', 'stranger']);
  assert.deepEqual(others("the guard's owner."), ['stranger']);
});

test('an always-possible statement\'s path and functional obligations are listed but never counted until its cases are split', () => {
  const tags = [{ file: 'contracts/test/X.t.sol', line: 1, on: 'function', name: 'test_x', contract: 'X', words: { id: 'VLT-050', kind: 'functional', key: '' } }];
  const obligations = [{ id: 'VLT-050', kind: 'functional', key: '', note: 'from each … ; states and conditions not split', file: 'v.md', line: 1 }];
  const r = gapReport(obligations, tags);
  assert.match(r, /0 of 1 obligations carry at least one test/);
  assert.match(r, /\(\*\*states and conditions not split\*\*\)/);
});

const GLOSSARY_4 = `# Glossary

## Parties

| Short name | Party | Role on | Means |
| --- | --- | --- | --- |
| owner | a vault's owner | account | the owner |
| signer | a signer | account | a signer |
| genuine-vault | a genuine vault | platform | a vault |
| keeper | the keeper | platform | the keeper |
| caller | a caller | any | whoever sends |
| stranger | a stranger | any | anyone else |

## Party qualifiers

| Qualifier | Used with | Means |
| --- | --- | --- |
| flagged | any party | screened |
| waiting | owner | waits |
| former | owner, signer | held it once |
| other | genuine-vault | another one |

## Conditions

| Short name | Condition | Means |
| --- | --- | --- |
| running | running | no pause |
| paused | the platform's pause | paused |
`;

test('glossary draft 4: "anyone but" expands from Role on, qualifiers keep to their parties, conditions key Holds through', async () => {
  const { checkSpec } = await import('../src/check.mjs');
  const g = { parties: [], qualifiers: [], conditions: [] };
  const { glossaryOf } = await import('../src/parse.mjs');
  Object.assign(g, glossaryOf([parseFile('docs/CanonicalSpec/glossary.md', GLOSSARY_4)]));
  assert.deepEqual(readRefusedFor('anyone but owner; owner.', g).keys, ['signer', 'waiting-owner', 'former-owner', 'former-signer', 'stranger', 'owner']);
  assert.deepEqual(readRefusedFor('anyone but owner, genuine-vault; other genuine-vault.', g).keys, ['signer', 'waiting-owner', 'former-owner', 'former-signer', 'stranger', 'other-genuine-vault']);
  assert.match(readRefusedFor('waiting signer.', g).errors[0], /"waiting" is not used with signer/);
  assert.match(readRefusedFor('anyone but alien.', g).errors[0], /"alien"/);
  assert.match(readRefusedFor('anyone but caller, owner.', g).errors[0], /first party, caller, has no role/);
  assert.match(readRefusedFor('anyone; owner.', g).errors[0], /sole entry/);
  // Holds through, on an always possible statement.
  const always = `### VLT-050 · always possible

**Who:** a vault's owner.
**When:** always.

The owner can withdraw.

- **From:** a vault that is open.
- **By:** withdraw.
- **Except under:** nothing.
- **Holds through:** running; paused.
- **Tests owed:** the defaults for an always possible.
`;
  const files = (t) => [parseFile('docs/CanonicalSpec/vault.md', `${SPEC}\n${t}`), parseFile('docs/CanonicalSpec/glossary.md', GLOSSARY_4)];
  const os = [...catalogue(files(always)).values()].flatMap((d) => d.statements.flatMap((x) => x.obligations)).filter((o) => o.id === 'VLT-050');
  assert.deepEqual(os.filter((o) => o.kind !== 'walk').map((o) => `${o.kind} ${o.key}`), ['path running', 'path paused', 'functional running', 'functional paused']);
  assert.ok(os.filter((o) => o.kind !== 'walk').every((o) => /states not split/.test(o.note)));
  const party = (t) => checkSpec(files(t)).filter((f) => f.rule === 'party' && !/needs a \*\*Refused for:\*\* line/.test(f.message)).map((f) => f.message);
  assert.deepEqual(party(always), []);
  assert.match(party(always.replace('running; paused', 'running; anything'))[0], /"anything" is not a condition/);
  // A bracket names the step that holds through the condition; the key is the condition alone.
  const bracket = [...catalogue(files(always.replace('running; paused', 'running; paused (a repayment)'))).values()].flatMap((d) => d.statements.flatMap((x) => x.obligations)).filter((o) => o.id === 'VLT-050' && o.kind === 'functional');
  assert.deepEqual(bracket.map((o) => o.key), ['running', 'paused']);
  assert.match(bracket[1].note, /through paused by a repayment/);
  assert.deepEqual(party(always.replace('running; paused', 'running; paused (a repayment)')), []);
});

test('a model in a file of its own belongs to the domain its guards come from', () => {
  const model = MODEL.replace('### Model: a lien', '### Model: a lien apart');
  const p = [parseFile('docs/CanonicalSpec/vault.md', SPEC.replace(MODEL, '')), parseFile('docs/CanonicalSpec/vault-models.md', model)];
  const c = catalogue(p);
  assert.ok(!c.has('UNKNOWN'));
  assert.ok(c.get('VLT').models.some((x) => x.model.name.includes('apart')));
});

test('a model citing a range owes each statement in it its own state-keyed obligations', async () => {
  const { citedIds } = await import('../src/parse.mjs');
  assert.deepEqual(citedIds('VLT-302 to VLT-304, and PRM-001; PLT-040'), ['VLT-302', 'VLT-303', 'VLT-304', 'PLT-040']);
  assert.deepEqual(citedIds('VLT-306 to VLT-302'), ['VLT-306', 'VLT-302'], 'a backward range is its two ids');
  assert.deepEqual(citedIds('VLT-410, VLT-412 to VLT-414'), ['VLT-410', 'VLT-412', 'VLT-413', 'VLT-414'], 'in the order the text cites them, a range expanded in place');
  assert.deepEqual(citedIds('VLT-413, VLT-412 to VLT-414'), ['VLT-413', 'VLT-412', 'VLT-414'], 'an id cited twice stays where it was first cited');
  const spec = `${SPEC.replace('| Bind | A second binding, VLT-002 |', '| Bind | A second binding, VLT-002 to VLT-008 |')}\n${STMT('VLT-008', 'refusal', '- **Refused as:** a third binding.\n')}`;
  assert.notEqual(spec, `${SPEC}\n${STMT('VLT-008', 'refusal', '- **Refused as:** a third binding.\n')}`, 'the fixture cites a range');
  const os = [...catalogue([parseFile('docs/CanonicalSpec/vault.md', spec)]).values()].flatMap((d) => d.statements.flatMap((x) => x.obligations)).filter((o) => o.id === 'VLT-008').map(obligationId);
  assert.deepEqual(os, ['VLT-008 functional lien.none.bind']);
});

test('a model row scopes a refusal\'s parties to its own step, and the check refuses a party the statement does not list', async () => {
  const { checkSpec } = await import('../src/check.mjs');
  const spec = SPEC
    .replace('- **Refused as:** a second binding.\n', '- **Refused as:** a second binding.\n- **Refused for:** stranger; flagged owner; signer.\n')
    .replace('| Bind | A second binding, VLT-002 |', '| Bind | A second binding, VLT-002 for flagged owner; signer |');
  const parsedWith = (s) => [parseFile('docs/CanonicalSpec/vault.md', s), parseFile('docs/CanonicalSpec/glossary.md', GLOSSARY)];
  const own = (p) => [...catalogue(p).values()].flatMap((d) => d.statements.flatMap((x) => x.obligations)).filter((o) => o.id === 'VLT-002').map(obligationId);
  const p = parsedWith(spec);
  const bind = own(p).filter((o) => o.includes('.bind.')).sort();
  assert.deepEqual(bind, ['VLT-002 functional lien.none.bind.flagged-owner', 'VLT-002 functional lien.none.bind.signer']);
  // A row that scopes nothing keeps the statement's whole list.
  // …and a party every row scopes out still owes a test of its own.
  const all = spec.replace('| Pay the other side | Beyond the lien, VLT-002 |', '| Pay the other side | Beyond the lien, VLT-002 for signer |').replace('| Release | By anyone else, VLT-002 |', '| Release | By anyone else, VLT-002 for signer |');
  assert.ok(own(parsedWith(all)).includes('VLT-002 functional stranger'));
  assert.ok(!own(p).includes('VLT-002 functional stranger'));
  assert.ok(own(p).includes('VLT-002 functional lien.bound.release.stranger'));
  const party = (ps) => checkSpec(ps).filter((f) => f.rule === 'party').map((f) => f.message);
  assert.deepEqual(party(p), []);
  const bad = party(parsedWith(spec.replace('VLT-002 for flagged owner; signer', 'VLT-002 for flagged signer; alien')));
  assert.equal(bad.length, 2);
  assert.match(bad[0], /scopes VLT-002 to "flagged signer", which is not in its \*\*Refused for:\*\*/);
  assert.match(bad[1], /"alien" is not a party in the glossary/);
});

test('a place where a party cannot exist drops its refusal tests there and owes one test per row (owner decision 2026-12-09)', async () => {
  const { checkSpec } = await import('../src/check.mjs');
  const spec = `${SPEC.replace('- **Refused as:** a second binding.\n', '- **Refused as:** a second binding.\n- **Refused for:** stranger; flagged owner; signer.\n')}\n${STMT('VLT-008', 'refusal', '- **Refused as:** a third binding.\n- **Refused for:** stranger; signer.\n')}`;
  const table = (rows) => `${GLOSSARY}\n## Where a party cannot exist\n\n| Where | Cannot be | Ruled out by |\n| --- | --- | --- |\n${rows.map((r) => `| ${r.join(' | ')} |`).join('\n')}\n`;
  const ROWS = [
    ['a lien: Bound', 'signer', 'A bound lien has no signer (VLT-001)'],
    ['a lien: None, Bind', 'flagged owner', 'No flagged owner binds (VLT-006, VLT-001)'],
    ['VLT-008', 'signer', 'No signer is there (VLT-001)'],
  ];
  const files = (rows) => [parseFile('docs/CanonicalSpec/vault.md', spec), parseFile('docs/CanonicalSpec/glossary.md', table(rows))];
  const all = (p) => [...catalogue(p).values()].flatMap((d) => d.statements.flatMap((x) => x.obligations)).map(obligationId);
  const before = all([parseFile('docs/CanonicalSpec/vault.md', spec), parseFile('docs/CanonicalSpec/glossary.md', GLOSSARY)]);
  const after = all(files(ROWS));
  // A state drops the party on every step refused from it; a state and a step, on that step alone.
  const gone = before.filter((o) => !after.includes(o)).sort();
  assert.deepEqual(gone, [
    'VLT-002 functional lien.bound.pay-the-other-side.signer',
    'VLT-002 functional lien.bound.release.signer',
    'VLT-002 functional lien.none.bind.flagged-owner',
    'VLT-008 functional signer',
  ]);
  assert.ok(after.includes('VLT-002 functional lien.none.bind.signer'), 'the party stays owed in a state the rows do not name');
  assert.ok(after.includes('VLT-002 functional lien.bound.release.flagged-owner'), 'and on a step the row does not name');
  // One test per row, owed by the first statement the row cites.
  const added = after.filter((o) => !before.includes(o)).sort();
  assert.deepEqual(added, ['VLT-001 cannot lien.bound.signer', 'VLT-001 cannot vlt-008.signer', 'VLT-006 cannot lien.none.bind.flagged-owner']);
  const note = [...catalogue(files(ROWS)).values()].flatMap((d) => d.statements.flatMap((x) => x.obligations)).find((o) => o.kind === 'cannot' && o.id === 'VLT-006').note;
  assert.match(note, /^no flagged-owner can be brought into being here \(VLT-006, VLT-001\)$/);
  // The check: every row resolves, and every party it names rules out a test.
  const found = (rows) => checkSpec(files(rows)).filter((f) => f.rule === 'impossible').map((f) => f.message);
  assert.deepEqual(found(ROWS), []);
  const bad = (row) => found([...ROWS, row]);
  assert.match(bad(['a lien: Released', 'signer', '(VLT-001)'])[0], /no refusal owes a test for signer there/);
  assert.match(bad(['an allowance: Open', 'signer', '(VLT-001)'])[0], /names no model/);
  assert.match(bad(['a lien: Gone', 'signer', '(VLT-001)'])[0], /has no state "Gone"/);
  assert.match(bad(['a lien: Bound, Fly', 'stranger', '(VLT-001)'])[0], /has no step "Fly"/);
  assert.match(bad(['a lien: Bound', 'alien', '(VLT-001)'])[0], /"alien" is not a party in the glossary/);
  assert.match(bad(['a lien: Bound', 'stranger', 'nothing cited'])[0], /cites no statement/);
  assert.match(bad(['a lien: Bound', 'stranger', '(VLT-077)'])[0], /cites VLT-077, which does not exist/);
  assert.ok(bad(['a lien: Bound', 'stranger', '(VLT-950)']).some((m) => /reserved id/.test(m)));
  assert.match(bad(['VLT-001', 'signer', '(VLT-001)'])[0], /is a rule; a place by id is a refusal/);
  assert.match(bad(['VLT-002', 'stranger', '(VLT-001)'])[0], /VLT-002 is cited by the model "a lien"; name the place as "<model>: <state>" there/);
  // The row's test is owed by the statement the text cites first, a later range notwithstanding.
  const ranged = all(files([...ROWS, ['a lien: Bound', 'stranger', 'No stranger is there (VLT-006, VLT-001 to VLT-002)']]));
  assert.ok(ranged.includes('VLT-006 cannot lien.bound.stranger'), 'owed by VLT-006, the first cited');
  assert.ok(!ranged.some((o) => o.endsWith(' cannot lien.bound.stranger') && !o.startsWith('VLT-006 ')));
  assert.match(bad(['a lien: Bound', 'signer', '(VLT-001)'])[0], /signer is named twice for this place/);
  // No table: nothing dropped, nothing added.
  assert.deepEqual(before.filter((o) => o.includes(' cannot ')), []);
});
