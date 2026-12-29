// Tests for contracts/script/check-wallet-list-walks.mjs, over hand-built AST
// nodes in the shape solc emits.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walletLists, sites, problems } from '../../../contracts/script/check-wallet-list-walks.mjs';

const STORAGE = 'struct LibVaipakam.Storage storage pointer';
const typeName = (name) => ({ nodeType: 'ElementaryTypeName', name, typeDescriptions: { typeString: name } });
const mapping = (key, valueType) => ({ nodeType: 'Mapping', keyType: typeName(key), valueType });
const array = { nodeType: 'ArrayTypeName', baseType: typeName('uint256') };
const set = { nodeType: 'UserDefinedTypeName', typeDescriptions: { typeString: 'struct EnumerableSet.UintSet' } };

const storage = {
  nodeType: 'SourceUnit',
  absolutePath: 'src/libraries/LibVaipakam.sol',
  nodes: [
    {
      nodeType: 'StructDefinition',
      name: 'Storage',
      members: [
        { nodeType: 'VariableDeclaration', name: 'userLoanIds', typeName: mapping('address', array) },
        { nodeType: 'VariableDeclaration', name: 'waiting', typeName: mapping('address', mapping('uint64', set)) },
        { nodeType: 'VariableDeclaration', name: 'rowsOfLoan', typeName: mapping('uint256', array) },
        { nodeType: 'VariableDeclaration', name: 'balance', typeName: mapping('address', typeName('uint256')) },
      ],
    },
  ],
};
const field = (memberName) => ({
  nodeType: 'MemberAccess',
  memberName,
  expression: { nodeType: 'Identifier', name: 's', typeDescriptions: { typeString: STORAGE } },
});
const loop = { nodeType: 'ForStatement', body: { nodeType: 'Block', statements: [] } };
const unit = (statements, fn = {}) => ({
  nodeType: 'SourceUnit',
  absolutePath: 'src/facets/F.sol',
  nodes: [
    {
      nodeType: 'ContractDefinition',
      name: 'F',
      nodes: [
        {
          nodeType: 'FunctionDefinition',
          name: 'step',
          visibility: 'external',
          stateMutability: 'nonpayable',
          ...fn,
          body: { nodeType: 'Block', statements },
        },
      ],
    },
  ],
});
const SITE = 'src/facets/F.sol:F.step';

test('the lists are the arrays and sets kept for a wallet', () => {
  assert.deepEqual([...walletLists([storage])].sort(), ['userLoanIds', 'waiting']);
});

test('a step that loops over a wallet list is refused', () => {
  assert.equal(problems([storage, unit([field('userLoanIds'), loop])], []).length, 1);
});

test('copying a whole set out counts as a walk', () => {
  const values = { nodeType: 'MemberAccess', memberName: 'values', expression: field('waiting') };
  assert.ok(sites([storage, unit([values])]).has(SITE));
});

test('a step that only adds, or loops over something else, passes', () => {
  assert.deepEqual(problems([storage, unit([field('userLoanIds')])], []), []);
  assert.deepEqual(problems([storage, unit([field('rowsOfLoan'), loop])], []), []);
});

test('an external view may walk; an internal one may not', () => {
  const body = [field('userLoanIds'), loop];
  assert.deepEqual(problems([storage, unit(body, { stateMutability: 'view' })], []), []);
  assert.equal(problems([storage, unit(body, { stateMutability: 'view', visibility: 'internal' })], []).length, 1);
});

test('a listed site passes, and a listed site that is gone is refused', () => {
  const listed = [{ site: SITE, reason: 'at most three' }];
  assert.deepEqual(problems([storage, unit([field('userLoanIds'), loop])], listed), []);
  assert.equal(problems([storage, unit([])], listed).length, 1);
});
