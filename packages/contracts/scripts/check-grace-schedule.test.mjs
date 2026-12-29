// Tests for contracts/script/check-grace-schedule.mjs.
//
// Hand-built AST nodes in the shape solc emits, as in the loan-terms writer
// check's tests, which share the walk.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED,
  HOME,
  WRITER,
  currentSites,
  numberWriteSites,
  verdict,
} from '../../../contracts/script/check-grace-schedule.mjs';

const LOAN_PTR = 'struct LibVaipakam.Loan storage pointer';
const member = (memberName, name, typeString = LOAN_PTR) => ({
  nodeType: 'MemberAccess',
  memberName,
  expression: { nodeType: 'Identifier', name, typeDescriptions: { typeString } },
  typeDescriptions: { typeString: 'uint32' },
  src: '0:1:0',
});
const lib = (name) => member(name, 'LibGraceSchedule', 'type(library LibGraceSchedule)');
const call = (expression, ...args) => ({ nodeType: 'FunctionCall', expression, arguments: args, src: '0:1:0' });
const term = { nodeType: 'Identifier', name: 'term' };
const record = { nodeType: 'Assignment', operator: '=', leftHandSide: member('graceSchedule', 'loan'), src: '0:1:0' };

function unit(site, statements) {
  const [path, name] = site.split(':');
  const [contract, fn] = name.split('.');
  return {
    nodeType: 'SourceUnit',
    absolutePath: path,
    nodes: [
      {
        nodeType: 'ContractDefinition',
        name: contract,
        nodes: [{ nodeType: 'FunctionDefinition', kind: 'function', name: fn, body: { nodeType: 'Block', statements } }],
      },
    ],
  };
}

const X = 'src/facets/X.sol:X.f';
const listed = [...ALLOWED.keys()].map((site) =>
  unit(site, site === WRITER ? [call(lib('current')), record] : [call(lib('current'))]),
);
const problems = (units) => verdict(currentSites(units), numberWriteSites(units));

test("the listed sites pass, and so does a look-up by the loan's own number", () => {
  assert.deepEqual(problems([...listed, unit(X, [call(lib('period'), term, member('graceSchedule', 'loan'))])]), []);
});

test('any other schedule at an unlisted site fails: asked, read, a constant or a variable', () => {
  const number = { nodeType: 'Literal', value: '0' };
  const local = { nodeType: 'Identifier', name: 'number' };
  for (const node of [
    call(lib('current')),
    member('graceScheduleCurrent', 's', 'struct LibVaipakam.Storage storage pointer'),
    call(lib('period'), term, number),
    call(lib('period'), term, local),
  ]) {
    const found = problems([...listed, unit(X, [node])]);
    assert.equal(found.length, 1);
    assert.ok(found[0].startsWith(X), found[0]);
  }
});

test('the library itself is not a site', () => {
  assert.deepEqual(problems([...listed, unit(`${HOME}:LibGraceSchedule.current`, [call(lib('current'))])]), []);
});

test("a second write of a loan's number fails, and so does a missing one", () => {
  assert.ok(problems([...listed, unit(X, [record])]).some((p) => p.startsWith(X) && p.includes('written once')));
  assert.ok(problems(listed.filter((u) => u.absolutePath !== 'src/facets/LoanFacet.sol')).some((p) => p.includes('does not record')));
});

test('a stale entry fails', () => {
  assert.ok(problems(listed.slice(0, -1)).some((p) => p.includes('remove the entry')));
});
