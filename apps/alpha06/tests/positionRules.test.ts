import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buyer,
  orderedSources,
  instructionTimes,
  phase,
  settlementAmount,
  listingWindow,
} from '../src/positionRules.ts'
import { zeroAddress } from 'viem'
test('effective deadlines distinguish maturity, final grace second and uncompleted settlement', () => {
  assert.equal(phase(2n, 10n, 13n, 3n), 'In term')
  assert.equal(phase(3n, 10n, 13n, 3n), 'Near maturity')
  assert.equal(phase(10n, 10n, 13n), 'Due now')
  assert.equal(phase(11n, 10n, 13n), 'In grace')
  assert.equal(phase(13n, 10n, 13n), 'In grace')
  assert.equal(phase(14n, 10n, 13n), 'Grace ended')
  assert.throws(() => phase(1n, 3n, 2n))
})
test('sale listings clamp to maturity and refuse impossible windows', () => {
  assert.deepEqual(listingWindow('1', 1n, 3601n), { seconds: 3600n, expiry: 3601n })
  assert.equal(listingWindow('720', 1n, 4000n).expiry, 4000n)
  for (const v of ['0', '721', '1e1', '-1', '3.5']) assert.throws(() => listingWindow(v, 0n, 4000n))
  assert.throws(() => listingWindow('2', 1n, 3600n))
})
test('whole-position buyer input cannot cross source types', () => {
  const address = '0x2222222222222222222222222222222222222222'
  assert.deepEqual(buyer(1, '23', '5'), { kind: 1, offerId: 23n, slotOwner: zeroAddress, slot: 0 })
  for (const kind of [0, 2]) {
    assert.equal(buyer(kind, address, '0').slotOwner, address)
    for (const slot of ['', '256', '0.5', '-1']) assert.throws(() => buyer(kind, address, slot))
    assert.throws(() => buyer(kind, zeroAddress, '1'))
  }
  assert.throws(() => buyer(1, address, '1'))
  assert.throws(() => buyer(1, '0', '1'))
})
test('settlement holds the reviewed amount through interest drift and refuses a changed route', () => {
  assert.equal(settlementAmount(0n, 0n), 0n)
  assert.equal(settlementAmount(20000n, 20200n), 20002n)
  assert.equal(settlementAmount(20000n, 20001n), 20001n)
  assert.equal(settlementAmount(20001n, 20100n, 20002n), 20002n)
  assert.throws(() => settlementAmount(20003n, 20100n, 20002n))
  assert.throws(() => settlementAmount(0n, 0n, 20002n))
  assert.throws(() => settlementAmount(20000n, 20100n, 0n))
})

test('sale alternatives preserve order, exclude duplicates and stop at eight', () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ kind: 1, ref: String(i + 1), slot: '' }))
  assert.throws(() => orderedSources([]))
  assert.throws(() => orderedSources(rows))
  assert.throws(() => orderedSources([rows[0], rows[0]]))
  assert.deepEqual(
    orderedSources(rows.slice(0, 8)).map((s) => s.offerId),
    [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n],
  )
})
test('sale permission uses whole hours within maturity and 90 days', () => {
  assert.deepEqual(instructionTimes('0', '1', 10n, 3610n), { earliest: 0n, end: 3610n })
  assert.deepEqual(instructionTimes('1', '1', 10n, 7210n), { earliest: 3610n, end: 7210n })
  for (const [delay, hours] of [
    ['1', '2160'],
    ['0', '0'],
    ['', '1'],
    ['1', '1.5'],
  ])
    assert.throws(() => instructionTimes(delay, hours, 1n, 10000000n))
  assert.throws(() => instructionTimes('0', '1', 10n, 3609n))
})
