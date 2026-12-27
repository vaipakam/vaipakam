// Tests for contracts/script/check-in-place-change.mjs: a script that changes
// deployed code in place asks InPlaceChange.requireLocal first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHANGES, EXEMPT, HOME, shellFindingsIn, staleExemptions, verdict } from '../../../contracts/script/check-in-place-change.mjs';

const id = (name) => ({ nodeType: 'Identifier', name });
const member = (on, memberName) => ({ nodeType: 'MemberAccess', memberName, expression: typeof on === 'string' ? id(on) : on });
const call = (expression, ...args) => ({ nodeType: 'FunctionCall', expression, arguments: args });
const stmt = (expression) => ({ nodeType: 'ExpressionStatement', expression });
const str = (value) => ({ nodeType: 'Literal', kind: 'string', value });
const fn = (name, statements, over = {}) => ({ nodeType: 'FunctionDefinition', name, kind: 'function', visibility: 'external', modifiers: [], body: { nodeType: 'Block', statements }, ...over });
const contract = (name, nodes, over = {}) => ({ nodeType: 'ContractDefinition', name, contractKind: 'contract', baseContracts: [], nodes, ...over });
const base = (name) => ({ baseName: { name } });
const file = (path, ...nodes) => [path, { nodeType: 'SourceUnit', nodes }];
const run = (...files) => verdict(new Map(files), EXEMPT).findings.map((f) => `${f.path}: ${f.what}`);

const ask = stmt(call(member('InPlaceChange', 'requireLocal'), str('X')));
const cut = stmt(call(member(call(id('IDiamondCut'), id('diamond')), 'diamondCut'), id('cuts')));
const X = 'script/X.s.sol';

test('a cut without the rule is a finding; the rule first passes', () => {
  assert.equal(run(file(X, contract('X', [fn('run', [cut])]))).length, 1);
  assert.deepEqual(run(file(X, contract('X', [fn('run', [ask, cut])]))), []);
});

test('every kind of change is seen', () => {
  for (const name of CHANGES.keys()) {
    assert.equal(run(file(X, contract('X', [fn('run', [stmt(call(member('target', name)))])]))).length, 1, name);
  }
  assert.equal(run(file(X, contract('X', [fn('run', [stmt(call(id('send'), str('upgradeTo(address)')))])]))).length, 1, 'a signature');
  assert.equal(run(file(X, contract('X', [fn('run', [stmt(call(id('send'), { nodeType: 'Literal', kind: 'number', value: '0x1f931c1c' }))])]))).length, 1, 'a selector');
});

test('the rule after the change, or where it may not run, does not count', () => {
  assert.equal(run(file(X, contract('X', [fn('run', [cut, ask])]))).length, 1);
  const maybe = { nodeType: 'IfStatement', condition: id('flag'), trueBody: { nodeType: 'Block', statements: [ask] } };
  assert.equal(run(file(X, contract('X', [fn('run', [maybe, cut])]))).length, 1);
});

test('a change is followed through helpers, bases, modifiers and libraries', () => {
  const helper = fn('_go', [cut], { visibility: 'internal' });
  assert.equal(run(file(X, contract('X', [fn('run', [stmt(call(id('_go')))]), helper]))).length, 1);
  assert.equal(run(file('script/B.sol', contract('B', [helper])), file(X, contract('X', [fn('run', [stmt(call(id('_go')))])], { baseContracts: [base('B')] }))).length, 1);
  assert.equal(run(file('script/L.sol', contract('L', [helper], { contractKind: 'library' })), file(X, contract('X', [fn('run', [stmt(call(member('L', '_go')))])]))).length, 1);
  const mod = { nodeType: 'ModifierDefinition', name: 'm', body: { nodeType: 'Block', statements: [cut] } };
  assert.equal(run(file(X, contract('X', [mod, fn('run', [ask], { modifiers: [{ nodeType: 'ModifierInvocation', modifierName: { name: 'm' } }] })]))).length, 1);
});

test('a helper that opens with the rule guards its callers', () => {
  const helper = fn('_go', [ask, cut], { visibility: 'internal' });
  assert.deepEqual(run(file(X, contract('X', [fn('run', [stmt(call(id('_go')))]), helper]))), []);
});

test('reading which facet hosts diamondCut is not a change', () => {
  const read = stmt(call(member('loupe', 'facetAddress'), member(member('IDiamondCut', 'diamondCut'), 'selector')));
  assert.deepEqual(run(file(X, contract('X', [fn('run', [read])]))), []);
});

test('an exemption covers its contract, not one that inherits it', () => {
  const e = EXEMPT[0];
  assert.deepEqual(run(file(e.path, contract(e.contract, [fn('run', [cut])]))), []);
  assert.equal(run(file(e.path, contract(e.contract, [])), file(X, contract('X', [fn('run', [cut])], { baseContracts: [base(e.contract)] }))).length, 1);
  assert.equal(staleExemptions(new Map(), []).length, EXEMPT.length + 1, 'an exemption that names nothing is reported');
});

test('a shell script may not send a change itself; a comment is prose', () => {
  const f = shellFindingsIn('script/x.sh', "# diamondCut(...) in prose\ncast send \"$D\" 'upgradeToAndCall(address,bytes)' $A 0x\n");
  assert.equal(f.length, 1);
  assert.match(f[0].path, /script\/x\.sh:2/);
  assert.match(f[0].what, new RegExp(HOME.replaceAll('.', '\\.')));
});
