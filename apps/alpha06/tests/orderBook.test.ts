import test from 'node:test'
import assert from 'node:assert/strict'
import { suggestedFill, orderBounds, ladder } from '../src/orderBook.ts'
import type { Trade } from '../src/protocol.ts'
import type { Quote } from '../src/model.ts'
const base = { amount: 120n, collateral: 11n, rate: 525, lend: false } as Trade
test('partial orders respect the token floor and round the borrower pledge up', () => {
  assert.equal(suggestedFill(121n, 1n), 31n)
  assert.equal(suggestedFill(120n, 50n), 50n)
  assert.deepEqual(orderBounds({ ...base, limit: true, minimum: 30n }), {
    amount: 30n,
    amountMax: 120n,
    collateralAmount: 3n,
    collateralAmountMax: 11n,
    fillMode: 0,
    interestRateBps: 0n,
    interestRateBpsMax: 525n,
  })
})
test('lenders set a floor and state collateral for full size', () => {
  assert.deepEqual(orderBounds({ ...base, lend: true, limit: true, minimum: 30n }), {
    amount: 30n,
    amountMax: 120n,
    collateralAmount: 11n,
    collateralAmountMax: 11n,
    fillMode: 0,
    interestRateBps: 525n,
    interestRateBpsMax: 10000n,
  })
})
test('exact orders stay exact and ranges cannot leak into refinancing or direct takes', () => {
  assert.deepEqual(orderBounds(base), {
    amount: 120n,
    amountMax: 120n,
    collateralAmount: 11n,
    collateralAmountMax: 11n,
    fillMode: 1,
    interestRateBps: 525n,
    interestRateBpsMax: 525n,
  })
  for (const minimum of [0n, -1n, 121n]) assert.throws(() => orderBounds({ ...base, minimum }))
  assert.throws(() => orderBounds({ ...base, limit: true, refinance: 4n }))
  assert.throws(() => orderBounds({ ...base, take: {} as Quote, minimum: 30n }))
})
test('APR groups keep estimates out of cumulative direct amounts and sort by side', () => {
  const rows = [530, 511, 510].map((rate) => ({ rate, direct: 5n, open: 100n }) as Quote)
  const floors = [
    { rateBps: 512, amount: '17', atLeast: true },
    { rateBps: 501, amount: '23', atLeast: false },
  ]
  const book = ladder(rows, floors, false, 10)
  assert.deepEqual(
    book.map((g) => [g.low, g.high, g.auto, g.direct, g.cumulative]),
    [
      [501, 501, 23n, 0n, 0n],
      [510, 512, 17n, 10n, 10n],
      [530, 530, 0n, 5n, 15n],
    ],
  )
  assert.deepEqual(
    ladder(rows, floors, true, 1).map((g) => [g.low, g.auto, g.cumulative]),
    [
      [530, 0n, 5n],
      [511, 0n, 10n],
      [510, 0n, 15n],
    ],
  )
})
