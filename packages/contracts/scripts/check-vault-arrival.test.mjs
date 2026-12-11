// Tests for contracts/script/check-vault-arrival.mjs (#2624).
//
// Hand-built AST nodes in the shape solc emits, as in the lender-side writer
// check's tests, which share the walk.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOME, recordSites, verdict } from '../../../contracts/script/check-vault-arrival.mjs';

const lib = (name) => ({ nodeType: 'Identifier', name, typeDescriptions: { typeString: `type(library ${name})` } });
const callMember = (on, memberName) => ({
  nodeType: 'FunctionCall',
  expression: { nodeType: 'MemberAccess', memberName, expression: on },
  arguments: [],
  src: '0:1:0',
});
const callIdent = (name) => ({ nodeType: 'FunctionCall', expression: { nodeType: 'Identifier', name }, arguments: [], src: '0:1:0' });

function unit(path, statements, contract = 'X', fn = 'f') {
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

const counts = (units) => Object.fromEntries([...recordSites(units)].map(([k, s]) => [k, s.calls]));

test('a call to the record by library member or by bare name counts; other calls do not', () => {
  const u = unit('src/facets/X.sol', [
    callMember(lib('LibVaipakam'), 'recordVaultDeposit'),
    callIdent('recordVaultDeposit'),
    callMember(lib('LibVaipakam'), 'recordVaultWithdraw'),
    callMember(lib('LibVaultArrival'), 'heldExact'),
  ]);
  assert.deepEqual(counts([u]), { 'src/facets/X.sol:X.f': 2 });
});

test('a call through a `using` alias on any expression counts', () => {
  const u = unit('src/facets/X.sol', [callMember({ nodeType: 'Identifier', name: 's' }, 'recordVaultDeposit')]);
  assert.deepEqual(counts([u]), { 'src/facets/X.sol:X.f': 1 });
});

test('the home library and sources outside src/ are not counted', () => {
  assert.deepEqual(counts([unit(HOME, [callMember(lib('LibVaipakam'), 'recordVaultDeposit')])]), {});
  assert.deepEqual(counts([unit('test/T.sol', [callMember(lib('LibVaipakam'), 'recordVaultDeposit')])]), {});
});

test('an unlisted site fails, a changed count fails, a stale entry fails, a listed one passes', () => {
  const sites = recordSites([unit('src/facets/X.sol', [callMember(lib('LibVaipakam'), 'recordVaultDeposit')])]);
  assert.ok(verdict(sites, []).some((p) => p.includes('src/facets/X.sol:X.f') && p.includes('outside LibVaultArrival')));
  assert.ok(verdict(sites, [{ site: 'src/facets/X.sol:X.f', calls: 2 }]).some((p) => p.includes('a changed count')));
  assert.ok(
    verdict(new Map(), [{ site: 'src/facets/X.sol:X.f', calls: 1 }]).some((p) => p.includes('remove the entry')),
  );
  assert.deepEqual(verdict(sites, [{ site: 'src/facets/X.sol:X.f', calls: 1 }]), []);
});
