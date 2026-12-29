// The fork scenarios sign an offer and an acceptance with every field the
// checked-in ABIs name (`contracts/script/fork-scenarios/lib/terms.mjs`).
// The scenarios need a fork node, so CI never runs them; this holds the part
// that goes out of date with a struct change.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeAbiParameters, encodeFunctionData, decodeFunctionData, hashTypedData } from 'viem';
import { readComposedAbi } from './build-diamond-abi.mjs';
import { acceptFields, acceptValues, offerFields, offerValues, requireEveryField } from '../../../contracts/script/fork-scenarios/lib/terms.mjs';

const ABIS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/abis');
const createAbi = readComposedAbi('OfferCreateFacet', ABIS);
const acceptAbi = readComposedAbi('OfferAcceptFacet', ABIS);
const address = (n) => `0x${n.toString(16).padStart(40, '0')}`;
const ctx = { now: 1_800_000_000, mocks: { liquidToken: address(1), liquidToken2: address(2) } };
const party = { now: ctx.now, nonce: 1n, offerKey: `0x${'11'.repeat(32)}`, acceptor: address(3), creator: address(4), settingsVersion: 3n };

const encode = (fields, value) => encodeAbiParameters([{ type: 'tuple', components: fields }], [value]);
const digest = (name, fields, message) => hashTypedData({
  domain: { name: 'Vaipakam Vault', version: '1', chainId: 1, verifyingContract: address(5) },
  types: { [name]: fields }, primaryType: name, message,
});

test('the default offer and acceptance encode and sign with every ABI field stated', () => {
  const offer = requireEveryField('offer', offerFields(createAbi), offerValues(ctx));
  const terms = requireEveryField('acceptance', acceptFields(acceptAbi), acceptValues(party, offer));
  for (const [name, fields, value] of [['OfferPost', offerFields(createAbi), offer], ['Accept', acceptFields(acceptAbi), terms]]) {
    assert.match(encode(fields, value), /^0x/);
    assert.match(digest(name, fields, value), /^0x[0-9a-f]{64}$/);
    // Nothing stated that the contracts no longer have.
    assert.deepEqual(Object.keys(value).sort(), fields.map((f) => f.name).sort());
  }
});

test('the acceptance carries the offer\'s due-by date, and its own bounds', () => {
  const offer = offerValues(ctx, { dueBy: 1_800_500_000n, integrator: address(9), minLiquidationLtvBps: 7_000, maxLiqDiscountBps: 500 });
  const terms = acceptValues(party, offer);
  assert.equal(terms.dueBy, 1_800_500_000n);
  assert.equal(terms.settingsVersion, 3n, "the acceptor's own vault settings version");
  assert.deepEqual([terms.integrator, terms.minLiquidationLtvBps, terms.maxLiqDiscountBps], [address(0), 0, 10_000]);
  assert.equal(acceptValues(party, offer, { maxLiqDiscountBps: 400 }).maxLiqDiscountBps, 400);
  const data = encodeFunctionData({ abi: acceptAbi, functionName: 'acceptOffer', args: [1n, terms, '0x'] });
  assert.equal(decodeFunctionData({ abi: acceptAbi, data }).args[1].dueBy, 1_800_500_000n);
});

test('a field with no value is refused by name before anything is signed', () => {
  const fields = [...offerFields(createAbi), { name: 'newField', type: 'uint32' }];
  assert.throws(() => requireEveryField('offer', fields, offerValues(ctx)), /the offer states no value for newField \(uint32\)/);
  // An offer read from a deployment that has no such field.
  const { dueBy, ...old } = offerValues(ctx);
  assert.throws(() => requireEveryField('acceptance', acceptFields(acceptAbi), acceptValues(party, old)), /no value for dueBy \(uint64\)/);
});
