// Tests for contracts/script/check-intent-reads.mjs (#4537 A3d).
//
// Hand-built AST nodes in the shape solc emits, as in the writer checks' tests.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROUTE, intentReadSites, verdict } from '../../../contracts/script/check-intent-reads.mjs';

const STORAGE_PTR = 'struct LibVaipakam.Storage storage pointer';

const field = (memberName, typeString = STORAGE_PTR) => ({
  nodeType: 'MemberAccess',
  memberName,
  expression: { nodeType: 'Identifier', name: 's', typeDescriptions: { typeString } },
  typeDescriptions: { typeString: 'mapping' },
  src: '0:1:0',
});
const refusal = () => ({
  nodeType: 'FunctionCall',
  expression: {
    nodeType: 'MemberAccess',
    memberName: 'requirePairKey',
    expression: { nodeType: 'Identifier', name: 'LibBasketSlot' },
  },
  arguments: [],
});
const stmt = (expression) => ({ nodeType: 'ExpressionStatement', expression });

function unit(path, contract, fn, statements) {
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

const route = unit('src/libraries/LibVaipakam.sol', 'LibVaipakam', 'intentAt', [
  stmt(field('basketIntent')),
  stmt(field('lenderIntent')),
]);

test('the one route may read both records', () => {
  const sites = intentReadSites([route]);
  assert.ok(sites.pair.has(ROUTE));
  assert.deepEqual(verdict(sites, []), []);
});

test('an unlisted read of a pair slot fails', () => {
  const sites = intentReadSites([route, unit('src/libraries/LibX.sol', 'LibX', 'walk', [stmt(field('lenderIntent'))])]);
  assert.ok(verdict(sites, []).some((p) => p.includes('LibX.walk') && p.includes('intentAt')));
});

test('a listed entry that must refuse the basket key fails without the refusal, passes with it', () => {
  const entry = [{ site: 'src/facets/F.sol:F.set', reads: 1, refuses: true, reason: 'r' }];
  const without = intentReadSites([route, unit('src/facets/F.sol', 'F', 'set', [stmt(field('lenderIntent'))])]);
  assert.ok(verdict(without, entry)[0].includes('requirePairKey'));
  const withIt = intentReadSites([route, unit('src/facets/F.sol', 'F', 'set', [stmt(refusal()), stmt(field('lenderIntent'))])]);
  assert.deepEqual(verdict(withIt, entry), []);
});

test('a changed count and a stale entry fail', () => {
  const sites = intentReadSites([route, unit('src/facets/F.sol', 'F', 'g', [stmt(field('lenderIntent')), stmt(field('lenderIntent'))])]);
  assert.ok(verdict(sites, [{ site: 'src/facets/F.sol:F.g', reads: 1, reason: 'r' }])[0].includes('changed count'));
  assert.ok(verdict(intentReadSites([route]), [{ site: 'src/facets/G.sol:G.h', reads: 1, reason: 'r' }])[0].includes('remove the entry'));
});

test("a basket slot's records are named only by the route and BasketSlotFacet", () => {
  const home = unit('src/facets/BasketSlotFacet.sol', 'BasketSlotFacet', 'setBasketSlot', [stmt(field('basketIntentLegs'))]);
  assert.deepEqual(verdict(intentReadSites([route, home]), []), []);
  const elsewhere = unit('src/facets/F.sol', 'F', 'g', [stmt(field('basketIntent'))]);
  assert.ok(verdict(intentReadSites([route, elsewhere]), [])[0].includes('outside LibVaipakam.intentAt'));
});

test("other structs' same-named fields and code outside src/ are not counted", () => {
  const other = unit('src/facets/F.sol', 'F', 'g', [stmt(field('lenderIntent', 'struct LibX.Other storage pointer'))]);
  const testUnit = unit('test/T.sol', 'T', 'f', [stmt(field('lenderIntent'))]);
  assert.deepEqual(verdict(intentReadSites([route, other, testUnit]), []), []);
});
