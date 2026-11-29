// The trace pages and the pull-request check on tagged code (#3948, owner decision 2026-11-23).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFile } from '../src/parse.mjs';
import { diffRanges, reachedStatements, readResults, readVerdicts, tracePages } from '../src/trace.mjs';
import { findSolc } from '../src/tags.mjs';
import { specIndex, trackedFiles } from '../bin/tags.mjs';
import { writePages } from '../bin/trace.mjs';
import { main as prCheck, selection } from '../bin/pr-check.mjs';

const SPEC = `### VLT-001 · rule

**Who:** the vault's owner.
**When:** it applies.

The outcome.

- **Tests owed:** the defaults for a rule.

### VLT-002 · refusal

**Who:** anyone else.
**When:** they try.

It is refused.

- **Refused as:** not the owner.
- **Tests owed:** the defaults for a refusal.
`;

const parsed = () => [parseFile('docs/CanonicalSpec/vault.md', SPEC)];
const tag = (id, kind, key, extra = {}) => ({ file: 'contracts/test/X.t.sol', line: 3, on: 'function', name: 'test_x', contract: 'X', words: { id, kind, key }, ...extra });

test('results: forge JSON and JUnit XML', () => {
  const forge = readResults(JSON.stringify({ 'test/X.t.sol:X': { test_results: { 'test_x()': { status: 'Success' }, 'test_y()': { status: 'Failure' } } } }));
  assert.equal(forge.get('X.test_x'), 'passed');
  assert.equal(forge.get('X.test_y'), 'failed');
  const junit = readResults('<testsuites><testsuite><testcase name="[VLT-002 functional] refuses"/><testcase name="b &amp; c"><failure/></testcase><testcase name="s"><skipped/></testcase></testsuite></testsuites>');
  assert.equal(junit.get('[VLT-002 functional] refuses'), 'passed');
  assert.equal(junit.get('b & c'), 'failed');
  assert.equal(junit.get('s'), 'skipped');
  // One name run twice (two suites or projects): a failure is never hidden by a later pass.
  const twice = readResults('<testsuites><testsuite name="chromium"><testcase name="t"><failure/></testcase></testsuite><testsuite name="webkit"><testcase name="t"/></testsuite><testsuite><testcase name="u"><skipped/></testcase><testcase name="u"/></testsuite></testsuites>');
  assert.equal(twice.get('t'), 'failed');
  assert.equal(twice.get('u'), 'passed');
});

test('verdicts: a table or JSON', () => {
  assert.equal(readVerdicts('| Statement | Verdict |\n| --- | --- |\n| VLT-001 | holds |').get('VLT-001'), 'holds');
  assert.equal(readVerdicts('{"VLT-002":"differs"}').get('VLT-002'), 'differs');
});

test('a page per statement, an index and the reverse view; what a run lacks is said', () => {
  const index = specIndex(parsed());
  const statements = parsed()[0].statements;
  const tags = [tag('VLT-001', 'unit', ''), tag('VLT-001', '', '', { file: 'contracts/src/facets/F.sol', name: 'doIt', contract: 'F' }), { file: 'apps/app/src/a.test.ts', line: 1, on: 'test', name: '[VLT-002 functional] refuses', contract: null, words: { id: 'VLT-002', kind: 'functional', key: '' } }, { file: 'apps/app/src/a.test.ts', line: 2, on: 'test', name: '[VLT-002 functional] refuses again for %s', contract: null, words: { id: 'VLT-002', kind: 'functional', key: '' } }];
  const bare = tracePages({ statements, obligations: index.obligations, tags });
  assert.deepEqual(Object.keys(bare).sort(), ['VLT-001.md', 'VLT-002.md', 'code.md', 'index.md']);
  assert.match(bare['VLT-001.md'], /\| `VLT-001 unit` \| `contracts\/test\/X.t.sol:3` X.test_x \| not in this report \|/);
  assert.match(bare['VLT-001.md'], /\| `VLT-001 functional` \| \*\*none\*\* \|/);
  assert.match(bare['VLT-001.md'], /function `F.doIt` \| `contracts\/src\/facets\/F.sol:3`/);
  assert.match(bare['VLT-002.md'], /No function or error cites it yet/);
  assert.match(bare['VLT-002.md'], /Review: not in this report/);
  // The statement's parts are on its page, not only its body.
  assert.match(bare['VLT-002.md'], /- \*\*Refused as:\*\* not the owner\./);
  assert.match(bare['code.md'], /function `F.doIt` .* \[VLT-001\]\(VLT-001.md\)/);
  const withRun = tracePages({ statements, obligations: index.obligations, tags, results: new Map([['X.test_x', 'passed'], ['[VLT-002 functional] refuses', 'failed'], ['group > [VLT-002 functional] refuses again for 1', 'passed'], ['group > [VLT-002 functional] refuses again for 2', 'passed']]), verdicts: new Map([['VLT-001', 'holds']]) });
  assert.match(withRun['VLT-001.md'], /X.test_x \| passed \|/);
  assert.match(withRun['VLT-002.md'], /a.test.ts:1` \[VLT-002 functional\] refuses \| failed \|/);
  // Two tests carrying one obligation each get their own result; a templated title stands for its runs.
  assert.match(withRun['VLT-002.md'], /a.test.ts:2` \[VLT-002 functional\] refuses again for %s \| passed \|/);
  // The public page says only whether a statement was reviewed, never the verdict.
  assert.match(withRun['VLT-001.md'], /Review: reviewed\./);
  assert.match(withRun['VLT-002.md'], /Review: not reviewed\./);
  assert.ok(!Object.values(withRun).some((p) => p.includes('holds')), 'no verdict on a public page');
  assert.match(withRun['index.md'], /\| \[VLT-001\]\(VLT-001.md\) · rule \| 3 \| 1 \| 1 \| reviewed \|/);
  const priv = tracePages({ statements, obligations: index.obligations, tags, verdicts: new Map([['VLT-001', 'holds']]), private: true });
  assert.match(priv['VLT-001.md'], /Verdict: holds\./);
  // A held statement has no public page, and its id is left out of the reverse view.
  const held = { ...statements[0], id: 'VLT-901', held: true };
  const heldTag = tag('VLT-901', '', '', { file: 'contracts/src/facets/H.sol', name: 'hidden', contract: 'H' });
  const pub = tracePages({ statements: [...statements, held], obligations: index.obligations, tags: [...tags, heldTag] });
  assert.ok(!('VLT-901.md' in pub));
  assert.ok(!Object.values(pub).some((p) => p.includes('VLT-901')), 'no held id anywhere public');
  assert.ok('VLT-901.md' in tracePages({ statements: [...statements, held], obligations: index.obligations, tags: [...tags, heldTag], private: true }));
});

test('the trace command merges result files: a failure in one is never hidden by a pass in another', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-files-'));
  writeFileSync(join(dir, 'a.xml'), '<testsuites><testsuite><testcase name="[VLT-001 unit] runs"><failure/></testcase></testsuite></testsuites>');
  writeFileSync(join(dir, 'b.xml'), '<testsuites><testsuite><testcase name="[VLT-001 unit] runs"/></testsuite></testsuites>');
  const merged = new Map();
  readResults(readFileSync(join(dir, 'a.xml'), 'utf8'), merged);
  readResults(readFileSync(join(dir, 'b.xml'), 'utf8'), merged);
  assert.equal(merged.get('[VLT-001 unit] runs'), 'failed');
});

test('diff ranges and the statements a change reaches, on either side', () => {
  const ranges = diffRanges(['diff --git a/contracts/src/F.sol b/contracts/src/F.sol', '--- a/contracts/src/F.sol', '+++ b/contracts/src/F.sol', '@@ -10,2 +10,3 @@', '-x', '+y', '@@ -40 +41,0 @@', '-z'].join('\n'));
  assert.deepEqual(ranges['contracts/src/F.sol'], { added: [[10, 12]], removed: [[10, 11], [40, 40]] });
  const code = (id, span, name = 'f') => ({ file: 'contracts/src/F.sol', line: span[0] - 1, on: 'function', name, contract: 'F', span, words: { id, kind: '', key: '' } });
  const reached = reachedStatements(ranges, [code('VLT-001', [8, 11]), code('VLT-002', [20, 30], 'g')], [code('VLT-002', [38, 45], 'gone')]);
  assert.deepEqual([...reached.keys()].sort(), ['VLT-001', 'VLT-002']);
  assert.deepEqual(reachedStatements(ranges, [code('VLT-001', [20, 30])], []).size, 0, 'an untouched function reaches nothing');
});

test('the selection: the contract tests and the other tests that carry the reached statements', () => {
  const tags = [tag('VLT-001', 'unit', ''), tag('VLT-001', 'functional', '', { file: 'contracts/test/Y.t.sol', name: 'test_y' }), tag('VLT-002', 'functional', '', { name: 'test_z' }), { file: 'apps/a.test.ts', line: 4, on: 'test', name: '', contract: null, words: { id: 'VLT-001', kind: 'unit', key: '' } }, tag('VLT-001', '', '', { file: 'contracts/src/F.sol', name: 'f' })];
  assert.deepEqual(selection(tags, new Set(['VLT-001'])), { ids: ['VLT-001'], forgeMatchPath: '{test/X.t.sol,test/Y.t.sol}', forgeMatchTest: '^(test_x|test_y)\\(', scriptTests: ['apps/a.test.ts:4'] });
  assert.deepEqual(selection(tags, new Set()), { ids: [], forgeMatchPath: '', forgeMatchTest: '', scriptTests: [] });
});

test('the check refuses a change to tagged code whose statement the description does not name', { skip: !findSolc() && 'no solc 0.8.29 here' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-check-'));
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  git('init', '-q');
  mkdirSync(join(root, 'docs/CanonicalSpec'), { recursive: true });
  mkdirSync(join(root, 'contracts/src'), { recursive: true });
  mkdirSync(join(root, 'contracts/test'), { recursive: true });
  writeFileSync(join(root, 'docs/CanonicalSpec/vault.md'), SPEC);
  const src = (body) => `// SPDX-License-Identifier: BUSL-1.1\npragma solidity ^0.8.29;\ncontract F {\n    /// @custom:spec VLT-001\n    function f() external pure returns (uint256) {\n        return ${body};\n    }\n\n    function g() external pure {}\n}\n`;
  writeFileSync(join(root, 'contracts/src/F.sol'), src('1'));
  writeFileSync(join(root, 'contracts/test/FTest.t.sol'), '// SPDX-License-Identifier: BUSL-1.1\npragma solidity ^0.8.29;\ncontract FTest {\n    /// @custom:spec VLT-001 unit\n    function test_f() public {}\n}\n');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  const body = join(root, 'body.md');
  const sel = join(root, 'sel.json');
  const quiet = (fn) => {
    const [e, l] = [console.error, console.log];
    console.error = () => {};
    console.log = () => {};
    try {
      return fn();
    } finally {
      console.error = e;
      console.log = l;
    }
  };
  // An untagged function changes: nothing is reached.
  writeFileSync(join(root, 'contracts/src/F.sol'), src('1').replace('function g() external pure {}', 'function g() external pure { }'));
  writeFileSync(body, '## Statements\n\nNo behaviour change.\n');
  assert.equal(quiet(() => prCheck(['--base', base, '--body', body], { root })), 0);
  // The tagged function changes: its statement must be named.
  writeFileSync(join(root, 'contracts/src/F.sol'), src('2'));
  assert.equal(quiet(() => prCheck(['--base', base, '--body', body, '--selection', sel], { root })), 1);
  assert.deepEqual(JSON.parse(readFileSync(sel, 'utf8')), { ids: ['VLT-001'], forgeMatchPath: 'test/FTest.t.sol', forgeMatchTest: '^(test_f)\\(', scriptTests: [] });
  writeFileSync(body, '## Statements\n\nVLT-001.\n');
  assert.equal(quiet(() => prCheck(['--base', base, '--body', body], { root })), 0);
  // An id named only outside the section does not count.
  writeFileSync(body, 'Touches VLT-001.\n\n## Statements\n\nNo behaviour change.\n');
  assert.equal(quiet(() => prCheck(['--base', base, '--body', body], { root })), 1);
  // Removing the tagged function reaches it from the old side.
  writeFileSync(join(root, 'contracts/src/F.sol'), '// SPDX-License-Identifier: BUSL-1.1\npragma solidity ^0.8.29;\ncontract F {\n    function g() external pure {}\n}\n');
  assert.equal(quiet(() => prCheck(['--base', base, '--body', body], { root })), 1);
});

test('the trace output holds one run\'s pages: a public run removes a private run\'s pages, and a foreign directory is refused', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'spec-out-')), 'pages');
  assert.equal(writePages(out, { 'VLT-901.md': 'private', 'index.md': 'i' }, true), null);
  assert.equal(writePages(out, { 'index.md': 'public' }), null);
  assert.ok(!existsSync(join(out, 'VLT-901.md')), 'the held page is gone');
  assert.equal(readFileSync(join(out, 'index.md'), 'utf8'), 'public');
  const foreign = mkdtempSync(join(tmpdir(), 'spec-foreign-'));
  writeFileSync(join(foreign, 'keep.txt'), 'x');
  assert.match(writePages(foreign, { 'index.md': 'i' }), /not written by this tool/);
  assert.ok(existsSync(join(foreign, 'keep.txt')));
});

test('script tests are found by what they hold, whatever runner names them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spec-scripts-'));
  execFileSync('git', ['init', '-q', dir]);
  for (const [f, t] of [['apps/keeper/e2e/rehearsal/offchain.rehearsal.ts', "it('[VLT-001 unit] x', () => {});"], ['packages/protocol-e2e/scenarios/a.scenario.ts', "test('[VLT-001 unit] y', () => {});"], ['apps/app/src/plain.ts', 'export const x = 1;']]) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), t);
  }
  execFileSync('git', ['-C', dir, 'add', '-A']);
  assert.deepEqual(trackedFiles(dir).scripts.sort(), ['apps/keeper/e2e/rehearsal/offchain.rehearsal.ts', 'packages/protocol-e2e/scenarios/a.scenario.ts']);
});
