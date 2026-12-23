// Tests for contracts/script/check-sanctions-screens.mjs (PLT-065, VLT-173).
//
// Hand-built AST nodes in the shape solc emits, as in the loan-terms writer
// check's tests, which share the walk.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directReads, forgetfulReads, REGISTRY_SITES, screenSites, unscreenedRouteSenders, verdict } from '../../../contracts/script/check-sanctions-screens.mjs';

const libCall = (name) => ({
  nodeType: 'FunctionCall',
  src: '0:1:0',
  expression: { nodeType: 'MemberAccess', memberName: name, expression: { nodeType: 'Identifier', name: 'LibVaipakam' } },
  arguments: [],
});
const localCall = (name) => ({ nodeType: 'FunctionCall', src: '0:1:0', expression: { nodeType: 'Identifier', name }, arguments: [] });
const registryRead = () => ({ nodeType: 'MemberAccess', memberName: 'sanctionsConfirmedFlagged', src: '0:1:0', expression: { nodeType: 'Identifier', name: 's' } });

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

test('opening-rule calls are counted apart from lenient ones; other calls are ignored', () => {
  const f = screenSites([
    unit('src/facets/X.sol', 'X', 'open', [libCall('assertMayOpenScreen'), localCall('_openingBlocked'), libCall('other')]),
    unit('src/facets/X.sol', 'X', 'close', [libCall('_assertNotSanctioned'), libCall('isSanctionedAddress')]),
  ]);
  assert.equal(f.strict.get('src/facets/X.sol:X.open').count, 2);
  assert.equal(f.lenient.get('src/facets/X.sol:X.close').count, 2);
  assert.equal(f.lenient.has('src/facets/X.sol:X.open'), false);
});

test('an unlisted lenient read fails; a listed one with its count passes; a changed count, a stale entry and a missing reason fail', () => {
  const f = screenSites([unit('src/facets/X.sol', 'X', 'close', [libCall('_assertNotSanctioned')])]);
  const none = { strict: new Map(), lenient: new Map(), registry: new Map() };
  assert.ok(verdict(f, [], []).some((p) => p.includes('src/facets/X.sol:X.close') && p.includes('assertMayOpenScreen')));
  assert.deepEqual(verdict(f, [{ site: 'src/facets/X.sol:X.close', uses: 1, reason: 'a close-out' }], []), []);
  assert.ok(verdict(f, [{ site: 'src/facets/X.sol:X.close', uses: 2, reason: 'a close-out' }], []).some((p) => p.includes('found 1')));
  assert.ok(verdict(none, [{ site: 'src/facets/X.sol:X.close', uses: 1, reason: 'r' }], []).some((p) => p.includes('remove the entry')));
  assert.ok(verdict(f, [{ site: 'src/facets/X.sol:X.close', uses: 1, reason: ' ' }], []).some((p) => p.includes('without a reason')));
});

test('the registry is read only at its listed sites', () => {
  const bad = screenSites([unit('src/facets/X.sol', 'X', 'f', [registryRead()])]);
  assert.ok(verdict(bad, [], REGISTRY_SITES).some((p) => p.includes('src/facets/X.sol:X.f') && p.includes('confirmedFlagged')));
  const [file, rest] = REGISTRY_SITES[0].site.split(':');
  const [contract, fn] = rest.split('.');
  const ok = screenSites([unit(file, contract, fn, Array.from({ length: REGISTRY_SITES[0].uses }, registryRead))]);
  assert.deepEqual(verdict(ok, [], [REGISTRY_SITES[0]]), []);
  assert.ok(verdict(ok, [], REGISTRY_SITES).some((p) => p.includes('remove the entry')));
});

test('a step anyone may send on a route of its sender screens msg.sender; the holder\'s own step and a step with no route are not asked', () => {
  const screen = (name, of) => ({
    ...libCall(name),
    arguments: [{ nodeType: 'MemberAccess', memberName: of, expression: { nodeType: 'Identifier', name: of === 'sender' ? 'msg' : 'loan' } }],
  });
  const steps = {
    'X.close(uint256,struct:LibSwap.AdapterCall[])': { class: 'keeper' },
    'X.own(uint256,struct:LibSwap.AdapterCall[])': { class: 'user' },
    'X.finish(uint256)': { class: 'keeper' },
  };
  const at = (statements) => unscreenedRouteSenders([unit('src/facets/X.sol', 'X', 'close', statements)], steps);
  assert.deepEqual(at([screen('assertRecipientNotBarred', 'sender')]), { problems: [], count: 1 });
  assert.ok(at([]).problems[0].startsWith('X.close:'));
  assert.deepEqual(at([screen('_assertNotSanctioned', 'sender')]).problems, []);
  assert.ok(at([screen('sanctionsStatus', 'sender')]).problems[0].startsWith('X.close:'), 'a raw read is not enough');
  assert.ok(at([screen('assertRecipientNotBarred', 'borrower')]).problems[0].startsWith('X.close:'), 'screening a party is not screening the sender');
  assert.equal(unscreenedRouteSenders([], { 'X.finish(uint256)': { class: 'keeper' } }).problems.length, 1, 'an empty set is a fault');
});

test('the sender of a step anyone may send, and a reward, are never decided by a raw read', () => {
  const id = (name) => ({ nodeType: 'Identifier', name });
  const member = (of, name) => ({ nodeType: 'MemberAccess', memberName: name, expression: id(of) });
  const ask = (name, who) => ({ ...libCall(name), arguments: [who] });
  const steps = { 'X.close(uint256)': { class: 'keeper' }, 'X.own(uint256)': { class: 'user' } };
  const at = (fn, statements) => forgetfulReads([unit('src/facets/X.sol', 'X', fn, statements)], steps);
  const sender = member('msg', 'sender');
  for (const raw of ['sanctionsStatus', 'ownListRead']) {
    assert.ok(at('close', [ask(raw, sender)])[0].startsWith('X.close:'));
    assert.deepEqual(at('own', [ask(raw, sender)]), [], "a wallet's own step is not asked");
  }
  assert.deepEqual(at('close', [ask('assertRecipientNotBarred', sender), ask('_assertNotSanctioned', sender)]), []);
  for (const who of [id('matcher'), member('j', 'keeper'), id('integrator'), member('e', 'payout'), libCall('activeInviter')]) {
    assert.ok(at('_settle', [ask('sanctionsStatus', who)])[0].startsWith('X._settle:'));
    assert.deepEqual(at('_settle', [ask('isRecipientBarred', who)]), []);
    assert.deepEqual(at('previewClose', [ask('sanctionsStatus', who)]), [], 'a preview reports, it pays nobody');
  }
});

test("the list's questions are asked only by the one reader and the lists themselves", () => {
  const ask = (name) => [libCall(name)];
  for (const q of ['isSanctioned', 'listedByOwnList']) {
    assert.ok(directReads([unit('src/facets/X.sol', 'X', 'f', ask(q))])[0].startsWith('src/facets/X.sol:X.f:'));
    assert.deepEqual(directReads([unit('src/libraries/LibVaipakam.sol', 'LibVaipakam', '_screenAnswer', ask(q))]), []);
    assert.deepEqual(directReads([unit('src/compliance/L.sol', 'L', 'f', ask(q))]), []);
  }
});
