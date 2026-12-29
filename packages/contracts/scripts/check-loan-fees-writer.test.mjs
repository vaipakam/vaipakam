// Tests for contracts/script/check-loan-fees-writer.mjs (#4525).
//
// Hand-built AST nodes in the shape solc emits, as in the loan-terms writer
// check's tests, which share the walk.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CALLERS, LEVEL_HOME, LOAN_HOME, problemsIn } from '../../../contracts/script/check-loan-fees-writer.mjs';

const LOAN = 'struct LibVaipakam.Loan storage pointer';
const STORAGE = 'struct LibVaipakam.Storage storage pointer';

const member = (memberName, typeString, name = 'x') => ({
  nodeType: 'MemberAccess',
  memberName,
  src: '0:1:0',
  expression: { nodeType: 'Identifier', name, typeDescriptions: { typeString } },
  typeDescriptions: { typeString: 'uint16' },
});
const assign = (leftHandSide) => ({ nodeType: 'Assignment', operator: '=', leftHandSide, src: '0:1:0' });
const call = (fn) => ({ nodeType: 'FunctionCall', expression: member(fn, 'type(library LibLoanFees)', 'LibLoanFees'), arguments: [] });
const unit = (path, statements) => ({
  nodeType: 'SourceUnit',
  absolutePath: path,
  nodes: [
    {
      nodeType: 'ContractDefinition',
      name: 'X',
      nodes: [{ nodeType: 'FunctionDefinition', kind: 'function', name: 'f', body: { nodeType: 'Block', statements } }],
    },
  ],
});

/** Every listed caller, calling. */
const listed = Object.entries(CALLERS).flatMap(([fn, list]) => list.map((c) => unit(c.site, [call(fn)])));

test('the listed callers alone pass, and the two homes may touch their own stores', () => {
  const homes = [unit(LOAN_HOME, [assign(member('treasuryFeeBps', LOAN))]), unit(LEVEL_HOME, [member('feeLevels', STORAGE)])];
  assert.deepEqual(problemsIn([...listed, ...homes]), []);
});

test("a write to a loan's fee record outside the library fails; a read and a memory copy do not", () => {
  const bad = problemsIn([...listed, unit('src/facets/X.sol', [assign(member('rewardMostBps', LOAN))])]);
  assert.equal(bad.length, 1);
  assert.match(bad[0], /src\/facets\/X\.sol:X\.f/);
  const ok = [member('treasuryFeeBps', LOAN), assign(member('treasuryFeeBps', 'struct LibVaipakam.Loan memory'))];
  assert.deepEqual(problemsIn([...listed, unit('src/facets/X.sol', ok)]), []);
});

test('naming a stored fee level outside its library fails, a read included', () => {
  for (const f of ['feeLevels', 'assetRewardCap', 'discountTable']) {
    assert.equal(problemsIn([...listed, unit('src/facets/X.sol', [member(f, STORAGE)])]).length, 1, f);
  }
});

test('an unlisted caller of a writer fails, and a listed one that stopped calling fails', () => {
  assert.match(problemsIn([...listed, unit('src/facets/X.sol', [call('replaceAssetLimit')])])[0], /not listed/);
  assert.match(problemsIn(listed.slice(1))[0], /does not call it any more/);
});
