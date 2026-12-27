// Tests for contracts/script/check-env-numbers.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findingsIn } from '../../../contracts/script/check-env-numbers.mjs';

const vm = (memberName, ...args) => call({ nodeType: 'MemberAccess', memberName, expression: { nodeType: 'Identifier', name: 'vm' } }, args);
const call = (expression, args = []) => ({ nodeType: 'FunctionCall', expression, arguments: args, src: '0:1:0' });
const cast = (name, arg) => call({ nodeType: 'ElementaryTypeNameExpression', typeName: { nodeType: 'ElementaryTypeName', name } }, [arg]);
const find = (node) => findingsIn('script/X.s.sol', { nodeType: 'SourceUnit', nodes: [node] });

test('a plain cast of an environment number is a finding', () => {
  assert.deepEqual(find(cast('uint32', vm('envUint'))).map((f) => f.to), ['uint32']);
  assert.equal(find(cast('uint64', vm('envOr'))).length, 1);
  assert.equal(find(cast('int24', vm('envInt'))).length, 1);
});

test('one with arithmetic around the read is a finding too', () => {
  const sum = { nodeType: 'BinaryOperation', leftExpression: vm('envOr'), rightExpression: { nodeType: 'Literal', kind: 'number' } };
  assert.equal(find(cast('uint64', sum)).length, 1);
});

test('SafeCast refuses the value but names no variable, so it is a finding', () => {
  assert.equal(find(call({ nodeType: 'MemberAccess', memberName: 'toUint32', expression: { nodeType: 'Identifier', name: 'SafeCast' } }, [vm('envUint')])).length, 1);
});

test('a full width read, and a cast of something else, are not', () => {
  assert.equal(find(cast('uint256', vm('envUint'))).length, 0);
  assert.equal(find(vm('envUint')).length, 0);
  assert.equal(find(cast('uint32', { nodeType: 'Identifier', name: 'x' })).length, 0);
  assert.equal(find(cast('uint160', vm('envAddress'))).length, 0);
});
