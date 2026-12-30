// Tests for contracts/script/check-carried-entries.mjs (#3851).
//
// Hand-built AST nodes in the shape solc emits.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CARRIED_FILE,
  carriedEntries,
  isDiamondGate,
  loanOpeners,
  namesCarried,
  openersVerdict,
  verdict,
} from '../../../contracts/script/check-carried-entries.mjs';

const msgSender = { nodeType: 'MemberAccess', memberName: 'sender', expression: { nodeType: 'Identifier', name: 'msg' } };
const addressThis = {
  nodeType: 'FunctionCall',
  kind: 'typeConversion',
  arguments: [{ nodeType: 'Identifier', name: 'this' }],
};
const revert = { nodeType: 'RevertStatement' };
const gate = (op = '!=', l = msgSender, r = addressThis, body = revert) => ({
  nodeType: 'IfStatement',
  condition: { nodeType: 'BinaryOperation', operator: op, leftExpression: l, rightExpression: r },
  trueBody: body,
});

let nextId = 1;
const param = (typeString) => ({ nodeType: 'VariableDeclaration', typeDescriptions: { typeString } });
function fn(name, typeStrings, statements, { visibility = 'external', modifiers = [] } = {}) {
  return {
    nodeType: 'FunctionDefinition',
    id: nextId++,
    kind: 'function',
    implemented: true,
    name,
    visibility,
    functionSelector: name,
    modifiers: modifiers.map((m) => ({ modifierName: { name: m } })),
    parameters: { parameters: typeStrings.map(param) },
    body: { nodeType: 'Block', statements },
  };
}
function contractUnit(path, name, fns) {
  const id = nextId++;
  return {
    nodeType: 'SourceUnit',
    absolutePath: path,
    nodes: [{ nodeType: 'ContractDefinition', id, name, linearizedBaseContracts: [id], nodes: fns }],
  };
}
const carriedUnit = {
  nodeType: 'SourceUnit',
  absolutePath: CARRIED_FILE,
  nodes: [
    {
      nodeType: 'ContractDefinition',
      id: nextId++,
      name: 'LibCarried',
      nodes: [{ nodeType: 'StructDefinition', canonicalName: 'LibCarried.Fill' }],
    },
  ],
};
const FILL = 'struct LibCarried.Fill calldata';
const OFFER = 'struct LibVaipakam.Offer calldata';

test('the gate is the first statement, in either operand order, braced or not', () => {
  assert.equal(isDiamondGate(gate()), true);
  assert.equal(isDiamondGate(gate('!=', addressThis, msgSender)), true);
  assert.equal(isDiamondGate(gate('!=', msgSender, addressThis, { nodeType: 'Block', statements: [revert] })), true);
  assert.equal(isDiamondGate(gate('==')), false);
  assert.equal(isDiamondGate(gate('!=', msgSender, { nodeType: 'Identifier', name: 'owner' })), false);
  assert.equal(isDiamondGate({ ...gate(), falseBody: revert }), false);
  assert.equal(isDiamondGate(gate('!=', msgSender, addressThis, { nodeType: 'ExpressionStatement' })), false);
});

test('a carried struct is named by its canonical name, arrays included', () => {
  const carried = new Set(['LibCarried.Fill']);
  assert.equal(namesCarried(FILL, carried), true);
  assert.equal(namesCarried('struct LibCarried.Fill[] memory', carried), true);
  assert.equal(namesCarried('struct LibOther.Fill calldata', carried), false);
  assert.equal(namesCarried('uint256', carried), false);
});

test('a Diamond-only entry passes; an open one, one gated late or behind a modifier fails', () => {
  const units = [
    carriedUnit,
    contractUnit('src/facets/A.sol', 'A', [
      fn('good', ['uint256', FILL], [gate()]),
      fn('goodOffer', [OFFER], [gate()], { modifiers: ['whenNotPaused'] }),
      fn('open', [FILL], [{ nodeType: 'ExpressionStatement' }]),
      fn('late', [OFFER], [{ nodeType: 'ExpressionStatement' }, gate()]),
      fn('modded', [FILL], [gate()], { modifiers: ['nonReentrant'] }),
      fn('internalOne', [FILL], [], { visibility: 'internal' }),
      fn('unrelated', ['uint256'], []),
    ]),
  ];
  const found = carriedEntries(units, ['A']);
  assert.deepEqual(
    found.entries.map((e) => [e.key, e.diamondOnly]),
    [
      ['A.good', true],
      ['A.goodOffer', true],
      ['A.open', false],
      ['A.late', false],
      ['A.modded', false],
    ],
  );
  const problems = verdict(found);
  assert.equal(problems.length, 3);
  assert.ok(problems.some((p) => p.includes('A.modded') && p.includes('nonReentrant')));
});

test('a missing carried file, a missing contract or no carried entry at all fails', () => {
  const none = carriedEntries([contractUnit('src/facets/B.sol', 'B', [fn('x', ['uint256'], [])])], ['B', 'Gone']);
  const problems = verdict(none);
  assert.ok(problems.some((p) => p.includes(CARRIED_FILE)));
  assert.ok(problems.some((p) => p.includes('Gone')));
  assert.ok(problems.some((p) => p.includes('keying has broken')));
});

const member = (memberName) => ({ nodeType: 'MemberAccess', memberName });
const accept = contractUnit('src/facets/OfferAcceptFacet.sol', 'OfferAcceptFacet', [fn('_initiateLoan', [], [member('initiateLoan')])]);
const creation = (asks) =>
  contractUnit('src/facets/LoanFacet.sol', 'LoanFacet', [fn('initiateLoan', [], asks ? [member('requireOpeningAssets')] : [])]);

test('loan creation has one caller and asks about its assets', () => {
  assert.deepEqual(openersVerdict(loanOpeners([accept, creation(true)])), []);
});

test('a second caller of loan creation is refused', () => {
  const other = contractUnit('src/facets/NewFacet.sol', 'NewFacet', [fn('open', [], [member('initiateLoan')])]);
  const problems = openersVerdict(loanOpeners([accept, creation(true), other]));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /NewFacet\.open calls LoanFacet\.initiateLoan/);
});

test('a loan creation that no longer asks, or a listed caller that no longer calls, is refused', () => {
  assert.match(openersVerdict(loanOpeners([accept, creation(false)]))[0], /does not ask requireOpeningAssets/);
  assert.match(openersVerdict(loanOpeners([creation(true)]))[0], /no longer calls it/);
});
