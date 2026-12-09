// Tests for contracts/script/check-test-proxy-deploy.mjs (#2789, #4314).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXEMPT,
  PROXIES,
  staleExemptions,
  findingsIn,
  newTypeName,
  testSources,
  verdict,
} from '../../../contracts/script/check-test-proxy-deploy.mjs';

const newOf = (name) => ({
  nodeType: 'NewExpression',
  src: '0:1:0',
  typeName: { nodeType: 'UserDefinedTypeName', pathNode: { nodeType: 'IdentifierPath', name } },
});
const call = (expression, args = []) => ({ nodeType: 'FunctionCall', expression, arguments: args, src: '0:1:0' });
const unit = (...statements) => ({ nodeType: 'SourceUnit', nodes: [{ nodeType: 'Block', statements }] });

test('new ERC1967Proxy in a test is a finding', () => {
  const f = findingsIn('test/X.t.sol', unit(call(newOf('ERC1967Proxy'))));
  assert.equal(f.length, 1);
  assert.match(f[0].what, /new ERC1967Proxy/);
});

test('every listed proxy is a finding, also under a qualified name', () => {
  for (const name of PROXIES) {
    assert.equal(findingsIn('test/X.t.sol', unit(call(newOf(name)))).length, 1, name);
    assert.equal(findingsIn('test/X.t.sol', unit(call(newOf(`Lib.${name}`)))).length, 1, `Lib.${name}`);
  }
});

test('new of another contract, a new bytes array and the artifact deploy are not findings', () => {
  const bytesNew = { nodeType: 'NewExpression', typeName: { nodeType: 'ArrayTypeName' }, src: '0:1:0' };
  const artifact = call({ nodeType: 'MemberAccess', memberName: 'deploy', expression: { nodeType: 'Identifier', name: 'ArtifactDeploy' } });
  assert.equal(findingsIn('test/X.t.sol', unit(call(newOf('ERC20Mock')), call(bytesNew), artifact)).length, 0);
  assert.equal(newTypeName(bytesNew), undefined);
});

test('a finding names its line', () => {
  const ast = unit({ ...newOf('ERC1967Proxy'), src: '6:1:0' });
  const f = findingsIn('test/X.t.sol', ast, 'a\nb\nc\nd');
  assert.equal(f[0].line, 4);
});

test('verdict walks every file', () => {
  const asts = new Map([
    ['test/A.t.sol', unit(call(newOf('ERC1967Proxy')))],
    ['test/sub/B.t.sol', unit(call(newOf('TransparentUpgradeableProxy')))],
    ['test/C.t.sol', unit()],
  ]);
  assert.deepEqual(
    verdict(asts).map((f) => f.path),
    ['test/A.t.sol', 'test/sub/B.t.sol'],
  );
});

test('the test tree is found, subdirectories included', () => {
  const files = testSources();
  assert.ok(files.includes('test/SetupTest.t.sol'));
  assert.ok(files.some((f) => f.startsWith('test/invariants/')));
});

test('an exempt file is skipped, and every exemption names a test file with a reason', () => {
  const bad = unit(call(newOf('ERC1967Proxy')));
  assert.equal(verdict(new Map(EXEMPT.map((e) => [e.path, bad]))).length, 0);
  assert.deepEqual(staleExemptions(testSources()), []);
  for (const e of EXEMPT) assert.ok(e.reason.length > 20, e.path);
  assert.equal(staleExemptions([]).length, EXEMPT.length);
});
