// The fork scenarios sign an offer and an acceptance with every field the
// checked-in ABIs name (`contracts/script/fork-scenarios/lib/terms.mjs`).
// The scenarios need a fork node, so CI never runs them; this holds the part
// that goes out of date with a struct change.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeAbiParameters, encodeFunctionData, encodeFunctionResult, decodeFunctionData, decodeFunctionResult, hashTypedData } from 'viem';
import { readComposedAbi } from './build-diamond-abi.mjs';
import {
  CHAIN_ASSIGNED_AT_CREATION, STATED_BY_SCENARIO, acceptFields, acceptValues, creationClock, loanFields, namedStep, offerFields, offerValues,
  openingStamps, requireEveryField, stakeOf, termsFromOffer,
} from '../../../contracts/script/fork-scenarios/lib/terms.mjs';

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

const live = {
  treasuryFeeBps: 200, openingFeeBps: 20, fallbackLenderBonusBps: 300, fallbackTreasuryBps: 200, handlingFeeBps: 200,
  rewardBaseBps: 600, rewardMostBps: 300, rewardAssetCapBps: 0, matchFeeBps: 100, graceSchedule: 1,
  healthFloor: 1_500_000_000_000_000_000n, tier: 2, lendingTier: 3, collateralCloseOutTier: 2, tierDiscountsBps: [700, 600, 500],
};

test('a new loan has every recorded field stated in exactly one place', () => {
  const stated = [
    ...CHAIN_ASSIGNED_AT_CREATION, ...STATED_BY_SCENARIO, ...Object.keys(termsFromOffer(offerValues(ctx))),
    ...Object.keys(creationClock({ at: 1n, offerId: 1n, durationDays: 30n, acceptor: address(3) })), ...Object.keys(openingStamps(live)),
  ];
  assert.deepEqual(stated.sort(), loanFields(readComposedAbi('LoanFacet', ABIS)).sort());
});

test('the opening stamps record the match fee plus one and the lower tier of the pair', () => {
  assert.equal(openingStamps(live).matchFeeBpsPlusOne, 101n);
  const discount = (o) => { const s = openingStamps({ ...live, ...o }); return [s.liqDiscountTierAtInit, s.liqDiscountBpsAtInit]; };
  assert.deepEqual(discount({}), [2, 600]);
  assert.deepEqual(discount({ lendingTier: 1 }), [1, 700]);
  assert.deepEqual(discount({ tier: 0 }), [0, 0], 'a loan whose own tier is none takes no discount');
  assert.deepEqual(discount({ collateralCloseOutTier: 0 }), [0, 0]);
});

test('an offer commits to exactly what posting it sets aside', () => {
  const [lending, collateral, prepay] = [address(1), address(2), address(6)];
  const base = {
    offerType: 1, assetType: 0, collateralAssetType: 0, lendingAsset: lending, collateralAsset: collateral, prepayAsset: prepay, durationDays: 30n,
    amount: 100n, amountMax: 150n, collateralAmount: 20n, collateralAmountMax: 25n, tokenId: 7n, quantity: 3n, collateralTokenId: 9n, collateralQuantity: 4n,
  };
  const stake = (o, carryOver = false) => stakeOf({ ...base, ...o }, { carryOver, rentalBufferBps: 500n });
  assert.deepEqual(stake({ offerType: 0 }), [lending, 0n, 150n]);
  assert.deepEqual(stake({ offerType: 0, amountMax: 0n }), [lending, 0n, 100n]);
  assert.deepEqual(stake({ offerType: 0, assetType: 1 }), [lending, 7n, 1n]);
  assert.deepEqual(stake({ offerType: 0, assetType: 2 }), [lending, 7n, 3n]);
  assert.deepEqual(stake({ assetType: 1 }), [prepay, 0n, 3150n], 'a rental sets aside its days and the buffer');
  assert.deepEqual(stake({}), [collateral, 0n, 25n]);
  assert.deepEqual(stake({ collateralAmountMax: 0n }), [collateral, 0n, 20n]);
  assert.deepEqual(stake({ collateralAssetType: 1 }), [collateral, 9n, 1n]);
  assert.deepEqual(stake({ collateralAssetType: 2 }), [collateral, 9n, 4n]);
  // A carry-over request sets nothing aside, whatever its collateral is.
  assert.deepEqual(stake({}, true), [collateral, 0n, 0n]);
  assert.deepEqual(stake({ collateralAssetType: 1 }, true), [collateral, 9n, 0n]);
  assert.deepEqual(stake({ collateralAssetType: 2 }, true), [collateral, 9n, 0n]);
});

test('a step adding money names the settings version once there is one', () => {
  const vaultFactoryAbi = readComposedAbi('VaultFactoryFacet', ABIS);
  const multicallAbi = readComposedAbi('MulticallFacet', ABIS);
  const args = [offerValues(ctx), 1n, { proof: 0, nonce: 1n, deadline: 2n, sig: '0x' }];
  const step = (version) => namedStep({ codec: { decodeFunctionResult, encodeFunctionData }, version, owner: address(4), vaultFactoryAbi, multicallAbi, facetAbi: createAbi, functionName: 'createOffer', args });
  const direct = step(0n);
  assert.deepEqual([direct.functionName, direct.args, direct.result('0x01')], ['createOffer', args, '0x01']);

  const named = step(2n);
  assert.equal(named.functionName, 'multicall');
  const [calls] = decodeFunctionData({ abi: multicallAbi, data: encodeFunctionData(named) }).args;
  assert.deepEqual(calls.map((c) => c.allowFailure), [false, false]);
  assert.deepEqual(decodeFunctionData({ abi: vaultFactoryAbi, data: calls[0].callData }), { functionName: 'nameSettingsVersion', args: [address(4), 2n] });
  assert.equal(calls[1].callData, encodeFunctionData({ abi: createAbi, functionName: 'createOffer', args }));
  const stepResult = encodeFunctionResult({ abi: createAbi, functionName: 'createOffer', result: 41n });
  const data = encodeFunctionResult({ abi: multicallAbi, functionName: 'multicall', result: [{ success: true, returnData: '0x' }, { success: true, returnData: stepResult }] });
  assert.equal(decodeFunctionResult({ abi: createAbi, functionName: 'createOffer', data: named.result(data) }), 41n);
});
