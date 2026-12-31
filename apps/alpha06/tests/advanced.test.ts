import test from 'node:test'
import assert from 'node:assert/strict'
import { zeroAddress, hashTypedData } from 'viem'
import { assets } from '../src/model.ts'
import { requestWindow, saleLimit, readyPermit, permitTypes, permit2, type Payoff } from '../src/conversion.ts'
const day = 86400n
test('request expiry respects term, grace and the two-day listing limit', () => {
  const now = 10n * day
  assert.equal(requestWindow('365', now + 370n * day, now, now + 3n * day), now + 2n * day)
  assert.equal(requestWindow('1', now + 4n * day, now, now + day), now + day)
  assert.equal(requestWindow('3', now + 4n * day, now, now + 5n * day), now + day)
  for (const term of ['0', '1.5', '366', '-1', '4'])
    assert.equal(requestWindow(term, now + 4n * day + 600n, now, now + 5n * day), undefined)
})
test('sale buffer rounds up and never exceeds pledged collateral', () => {
  assert.equal(saleLimit(101n, 110n), 103n)
  assert.equal(saleLimit(101n, 102n), 102n)
})
test('payoff requires a current signature for the correct owner with enough capacity', () => {
  const p: Payoff = [assets.mUSDC, 10n, 0n, 2n, 3n, assets.tLIQ, 2n, 1n, 20n, false, true]
  assert.ok(!readyPermit(Object.assign([...p] as Payoff, { 10: false }), assets.tLIQ, 19n))
  assert.ok(readyPermit(p, assets.tLIQ, 19n))
  assert.ok(!readyPermit(p, assets.tLIQ, 20n))
  assert.ok(!readyPermit(p, assets.mUSDC, 19n))
  for (const update of [{ 6: 1n }, { 9: true }, { 1: 0n }])
    assert.ok(!readyPermit(Object.assign([...p] as Payoff, update), assets.tLIQ, 19n))
  assert.ok(readyPermit(Object.assign([...p] as Payoff, { 3: 0n, 5: zeroAddress }), assets.tLIQ, 19n))
})
test('the Permit2 signature binds the replacement request and original loan', () => {
  const digest = (loanId: bigint, offerId: bigint) =>
    hashTypedData({
      domain: { name: 'Permit2', chainId: 84532, verifyingContract: permit2 },
      types: permitTypes,
      primaryType: 'PermitWitnessTransferFrom',
      message: {
        permitted: { token: assets.mUSDC, amount: 5n },
        spender: assets.tLIQ,
        nonce: 1n,
        deadline: 9n,
        witness: { loanId, offerId },
      },
    })
  assert.notEqual(digest(1n, 2n), digest(2n, 2n))
  assert.notEqual(digest(1n, 2n), digest(1n, 3n))
})

import { currentRequest } from '../src/conversion.ts'
test('deleted requests allow replacement but expired records still need cancellation', () => {
  assert.deepEqual(currentRequest(35n, false, { id: 0n }), { offerId: 0n, offer: undefined })
  assert.equal(currentRequest(35n, false, { id: 35n }).offerId, 35n)
  assert.throws(() => currentRequest(35n, true, { id: 0n }))
  assert.throws(() => currentRequest(35n, false, { id: 36n }))
})
test('an inactive request on a moved position no longer blocks replacement', () => {
  const stored = { id: 35n }
  assert.deepEqual(currentRequest(35n, false, stored, true), { offerId: 0n, offer: undefined })
  assert.equal(currentRequest(35n, false, stored, false).offer, stored)
  assert.equal(currentRequest(35n, true, stored, true).offer, stored)
})

import { coversHandover } from '../src/handover.ts'
test('handover compares live token amounts or ERC-1155 units and refuses unique collateral', () => {
  const base = {collateralAssetType:0,collateralAsset:'0x1234' as const,collateralAmount:4n,collateralTokenId:2n,collateralQuantity:5n}
  assert.ok(coversHandover(base,base))
  assert.ok(!coversHandover({...base,collateralAmount:5n},base))
  assert.ok(!coversHandover(base,{...base,collateralAsset:'0x2345'}))
  const units = {...base,collateralAssetType:2}
  assert.ok(coversHandover(units,{...units,collateralAmount:0n,collateralQuantity:6n}))
  assert.ok(!coversHandover(units,{...units,collateralTokenId:1n}))
  assert.ok(!coversHandover(units,{...units,collateralQuantity:4n}))
  for (const collateralAssetType of [1,3]) {
    const pledge = {...base,collateralAssetType}
    assert.ok(!coversHandover(pledge,pledge))
  }
})

import { rentalMatches } from '../src/rental.ts'
test('rental preview must confirm daily price without interest or collateral', () => {
  const ok = {errorCode: 0, effectivePrincipal: 2n, interestRateBps: 0n, collateralAmount: 0n}
  assert.ok(rentalMatches(ok, 2n))
  for (const value of [undefined, {...ok,errorCode:23}, {...ok,effectivePrincipal:6n},
    {...ok,interestRateBps:1n}, {...ok,collateralAmount:1n}]) assert.equal(rentalMatches(value,2n),false)
})

import { canStartTransfer, declined, orderDeadline } from '../src/boundOrder.ts'

test('a protected order can outlast the initial review but never outlast an earlier offer cutoff', () => {
  assert.equal(orderDeadline(100n, 0n), 1300n)
  assert.equal(orderDeadline(100n, 800n), 800n)
  assert.equal(canStartTransfer(100n, 400n, 700n), true)
  assert.equal(canStartTransfer(100n, 401n, 1300n), false)
  assert.equal(canStartTransfer(100n, 400n, 699n), false)
  assert.equal(canStartTransfer(100n, 99n, 1300n), false)
  assert.equal(declined({cause:{code:4001}}), true)
  assert.equal(declined({code:-32002}), false)
  assert.equal(declined(new Error('User rejected request')), false)
})
