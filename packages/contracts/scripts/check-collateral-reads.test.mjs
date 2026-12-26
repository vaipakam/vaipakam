// Tests for contracts/script/check-collateral-reads.mjs and the basket leg
// record rule in check-loan-collateral-writer.mjs (#4537).
//
// Hand-built AST nodes in the shape solc emits, as in the writer checks' tests.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOME, collateralReadSites, verdict } from '../../../contracts/script/check-collateral-reads.mjs';
import { legRecordProblems } from '../../../contracts/script/check-loan-collateral-writer.mjs';

const LOAN_PTR = 'struct LibVaipakam.Loan storage pointer';
const LOAN_MEM = 'struct LibVaipakam.Loan memory';
const OFFER_CD = 'struct LibVaipakam.Offer calldata';
const PARAMS_CD = 'struct LibVaipakam.CreateOfferParams calldata';
const STORAGE_PTR = 'struct LibVaipakam.Storage storage pointer';

const member = (memberName, typeString = LOAN_PTR) => ({
  nodeType: 'MemberAccess',
  memberName,
  expression: { nodeType: 'Identifier', name: 'x', typeDescriptions: { typeString } },
  typeDescriptions: { typeString: 'uint256' },
  src: '0:1:0',
});
const assign = (leftHandSide, rightHandSide = { nodeType: 'Literal' }) => ({
  nodeType: 'Assignment',
  operator: '=',
  leftHandSide,
  rightHandSide,
  src: '0:1:0',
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

const reads = (u) => Object.fromEntries([...collateralReadSites([u])].map(([k, s]) => [k, s.reads]));

test('a read of any collateral field on a loan or offer, in storage, memory or calldata, is counted', () => {
  const u = unit('src/facets/X.sol', 'X', 'f', [
    stmt(member('collateralAsset')),
    stmt(member('collateralAmount', LOAN_MEM)),
    stmt(member('collateralAssetType', OFFER_CD)),
    stmt(member('collateralTokenId')),
    stmt(member('collateralQuantity')),
  ]);
  assert.deepEqual(reads(u), { 'src/facets/X.sol:X.f': 5 });
});

test('a write is not a read, but the value read on its right-hand side is', () => {
  const u = unit('src/facets/X.sol', 'X', 'f', [
    stmt(assign(member('collateralAmount', LOAN_MEM))),
    stmt(assign(member('principal'), member('collateralAmount'))),
    stmt({ nodeType: 'UnaryOperation', operator: 'delete', subExpression: member('collateralAsset') }),
  ]);
  assert.deepEqual(reads(u), { 'src/facets/X.sol:X.f': 1 });
});

test('a compound assignment or an increment uses the old value, so it is a read', () => {
  const offerMem = 'struct LibVaipakam.Offer memory';
  const step = (operator) => stmt({ nodeType: 'UnaryOperation', operator, subExpression: member('collateralAmount', offerMem) });
  const u = unit('src/facets/X.sol', 'X', 'f', [
    stmt({ ...assign(member('collateralAmount', LOAN_MEM)), operator: '+=' }),
    step('++'),
    step('--'),
  ]);
  assert.deepEqual(reads(u), { 'src/facets/X.sol:X.f': 3 });
  assert.equal(verdict(collateralReadSites([u])).length, 1);
});

test("other structs' same-named fields and other loan fields are not counted", () => {
  const u = unit('src/facets/X.sol', 'X', 'f', [stmt(member('collateralAsset', PARAMS_CD)), stmt(member('principal'))]);
  assert.deepEqual(reads(u), {});
});

test('the home library is not counted, and code outside src/ is not read', () => {
  assert.deepEqual(reads(unit(HOME, 'LibLoanCollateral', 'asset', [stmt(member('collateralAsset'))])), {});
  assert.deepEqual(reads(unit('test/T.sol', 'T', 'f', [stmt(member('collateralAsset'))])), {});
});

test('an unlisted site fails; a listed site with its count passes; a stale entry fails', () => {
  const sites = collateralReadSites([unit('src/facets/X.sol', 'X', 'f', [stmt(member('collateralAsset'))])]);
  assert.ok(verdict(sites).some((p) => p.includes('src/facets/X.sol:X.f') && p.includes('outside LibLoanCollateral')));
  assert.deepEqual(verdict(sites, [{ site: 'src/facets/X.sol:X.f', reads: 1, reason: 'r' }]), []);
  assert.ok(verdict(sites, [{ site: 'src/facets/X.sol:X.f', reads: 2, reason: 'r' }])[0].includes('changed count'));
  assert.ok(verdict(new Map(), [{ site: 'src/facets/Y.sol:Y.g', reads: 1, reason: 'r' }])[0].includes('remove the entry'));
});

test('the basket leg records may be named only in the library and the storage declaration', () => {
  const leg = (name) => member(name, STORAGE_PTR);
  const outside = unit('src/facets/X.sol', 'X', 'f', [stmt(leg('loanBasketLegs')), stmt(leg('offerBasketLegs'))]);
  assert.equal(legRecordProblems([outside]).length, 2);
  assert.deepEqual(legRecordProblems([unit(HOME, 'LibLoanCollateral', 'openBasket', [stmt(leg('loanBasketLegs'))])]), []);
  assert.deepEqual(legRecordProblems([unit('src/facets/X.sol', 'X', 'f', [stmt(leg('basketsEnabled'))])]), []);
});
