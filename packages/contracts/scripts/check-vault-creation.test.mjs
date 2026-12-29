// Tests for contracts/script/check-vault-creation.mjs (#4302).
//
// Hand-built AST nodes in the shape solc emits, as in the lender-side writer
// check's tests, which share the walk.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { problemsOf } from '../../../contracts/script/check-vault-creation.mjs';

const unit = (path, contract, fn, statements) => ({
  nodeType: 'SourceUnit',
  absolutePath: path,
  nodes: [
    {
      nodeType: 'ContractDefinition',
      name: contract,
      nodes: [{ nodeType: 'FunctionDefinition', kind: 'function', name: fn, body: { nodeType: 'Block', statements } }],
    },
  ],
});
const make = { nodeType: 'NewExpression', typeName: { pathNode: { name: 'BeaconProxy' } }, src: '0:1:0' };
const row = {
  nodeType: 'IndexAccess',
  baseExpression: { nodeType: 'MemberAccess', memberName: 'userVaipakamVaults', expression: { nodeType: 'Identifier', name: 's' } },
};
const write = { nodeType: 'Assignment', operator: '=', leftHandSide: row, rightHandSide: { nodeType: 'Identifier', name: 'v' }, src: '0:1:0' };
const read = { nodeType: 'Assignment', operator: '=', leftHandSide: { nodeType: 'Identifier', name: 'v' }, rightHandSide: row, src: '0:1:0' };
const ask = { nodeType: 'MemberAccess', memberName: 'getOrCreateUserVault', expression: { nodeType: 'Identifier', name: 'd' }, src: '0:1:0' };

const FACTORY = unit('src/facets/VaultFactoryFacet.sol', 'VaultFactoryFacet', 'getOrCreateUserVault', [make, write]);
const ROUTE = unit('src/libraries/LibFacet.sol', 'LibFacet', 'vaultOf', [ask]);
const run = (extra, callers = []) => problemsOf([FACTORY, ROUTE, ...extra], { callers });

test('the factory and the shared route pass, and so does a read of the vault map', () => {
  assert.deepEqual(run([unit('src/facets/X.sol', 'X', 'f', [read])]), []);
});

test('a second vault proxy, a second write and a direct ask are each refused', () => {
  const p = run([unit('src/facets/X.sol', 'X', 'f', [make, write, ask])]);
  assert.equal(p.length, 3);
  assert.match(p[0], /X\.f.*makes a vault proxy/);
  assert.match(p[1], /X\.f.*writes userVaipakamVaults/);
  assert.match(p[2], /X\.f.*asks getOrCreateUserVault directly/);
});

test('another function of the factory is outside too', () => {
  assert.equal(run([unit('src/facets/VaultFactoryFacet.sol', 'VaultFactoryFacet', 'other', [make])]).length, 1);
});

test('a listed caller passes, and a listed one that no longer asks is reported', () => {
  const callers = [{ site: 'src/A.sol:A.f', reason: 'its own vault' }];
  assert.deepEqual(run([unit('src/A.sol', 'A', 'f', [ask])], callers), []);
  assert.match(run([], callers)[0], /remove the entry/);
});

test('a build without the factory is not a pass, and tests are not read', () => {
  assert.match(problemsOf([ROUTE], { callers: [] })[0], /found 0/);
  assert.deepEqual(run([unit('test/X.sol', 'X', 'f', [make, write, ask])]), []);
});
