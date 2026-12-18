import test from 'node:test'
import assert from 'node:assert/strict'
import { matches, deadline, health, openingLimit, openSlot } from '../src/planning.ts'
const base = {
  id: 1,
  pair: 'mWETH-tLIQ',
  owner: 'abc',
  lender: true,
  filled: false,
  open: 5n,
  direct: 5n,
  collateral: 10n,
  pro: true,
  partial: true,
  rate: 300,
  days: 30,
  expiry: 50,
}
const prefs = { lend: false, pair: base.pair, account: 'DEF', amount: 5n, collateral: 10n, apr: 400, days: 30 }
test('borrowers get exact amounts and enough time, cheaper first', () => {
  const rows = [
    base,
    { ...base, id: 2, days: 45, rate: 250 },
    ...[
      { expiry: 10 },
      { days: 29 },
      { collateral: 11n },
      { rate: 401 },
      { direct: 4n },
      { filled: true },
      { owner: 'def' },
      { partial: false },
      { pro: false },
      { pair: 'different' },
    ].map((x) => ({ ...base, ...x, id: 3 })),
  ]
  assert.deepEqual(
    matches(rows, prefs, 10).map((x) => x.id),
    [2, 1],
  )
})
test('lenders get only requests inside their limits, higher returns first', () => {
  const o = { ...base, lender: false }
  const rows = [
    o,
    { ...o, id: 2, days: 15, rate: 500, direct: 3n },
    ...[{ days: 31 }, { collateral: 9n }, { rate: 299 }, { direct: 6n, open: 6n }].map((x) => ({ ...o, ...x, id: 3 })),
  ]
  assert.deepEqual(
    matches(rows, { ...prefs, lend: true, apr: 300 }, 10).map((x) => x.id),
    [2, 1],
  )
})
test('a health read failure cannot signal safety', () => {
  assert.equal(health(), 'Health unavailable')
  assert.equal(health(10n ** 18n - 1n), 'Liquidation risk')
  assert.equal(health(10n ** 18n), 'Low buffer')
  assert.equal(health(12n * 10n ** 17n), 'Above alert level')
})
test('deadline alerts follow block time and include the three-day boundary', () => {
  assert.equal(deadline(0n, 100n), 'Deadline unavailable')
  assert.equal(deadline(100n, 100n), 'Due now or overdue')
  assert.equal(deadline(100n + 3n * 86400n, 100n), 'Due within 3 days')
  assert.equal(deadline(101n + 3n * 86400n, 100n), '')
})
test('shared rules use only open slots', () => {
  assert.equal(openSlot([0, 1, 3]), 2)
  assert.equal(openSlot([0, 1, 2, 3, 4, 5, 6, 7]), undefined)
})
test('opening limits reflect the tighter health or exposure ceiling', () => {
  const tier = [8000n, 8500n, 9000n],
    min = 15n * 10n ** 17n
  assert.equal(openingLimit(6000n, 1, tier, false, min), 5333)
  assert.equal(openingLimit(4500n, 1, tier, false, min), 4500)
  assert.equal(openingLimit(6000n, 1, tier, true, min), 6000)
  assert.equal(openingLimit(6000n, 0, tier, true, min), 0)
})

import { outstanding, upcoming, ownerRoute } from '../src/planning.ts'
test('fallback remains debt until settlement', () => {
  assert.deepEqual([0, 1, 2, 3, 4].filter(outstanding), [0, 4])
})
test('keep known deadlines even if one view failed', () => {
  assert.equal(upcoming({ checkpoint: 30n }), 30n)
  assert.equal(upcoming({ checkpoint: 0n, due: 60n }), 60n)
  assert.equal(upcoming({ due: 60n }), 60n)
  assert.equal(upcoming({ checkpoint: 90n, due: 60n }), 60n)
})
test('protected payout queues unless full or locked', () => {
  assert.equal(ownerRoute(true, false, 15), 'queue')
  assert.equal(ownerRoute(true, false, 16), 'vault')
  assert.equal(ownerRoute(true, true, 0), 'vault')
  assert.equal(ownerRoute(false, false, 0), 'wallet')
})
import { stopNotice } from '../src/planning.ts'
test('collateral stops name the asset and missing records are never treated as clear', () => {
  assert.match(stopNotice('tLIQ', true), /tLIQ.*stopped until/)
  assert.match(stopNotice('mUSDC', undefined), /unavailable for mUSDC/)
  assert.equal(stopNotice('tLIQ', false), '')
})
