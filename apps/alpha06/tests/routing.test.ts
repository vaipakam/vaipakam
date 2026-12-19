import test from 'node:test'
import assert from 'node:assert/strict'
import { allocate, routeStep, summarize } from '../src/routing.ts'
import { pairs } from '../src/model.ts'
const query = {
  lend: false,
  pair: pairs[0].id,
  account: 'alice',
  amount: 3000000n,
  collateral: 30n,
  days: 30,
  apr: 600,
}
const settings = [20n, 30n, 0n]
function offer(id: number, amount: number, rate = 500) {
  return {
    id,
    pair: query.pair,
    owner: 'lender' + id,
    lender: true,
    direct: BigInt(amount) * 100000n,
    open: BigInt(amount) * 100000n,
    collateral: BigInt(amount),
    pro: true,
    partial: true,
    filled: false,
    days: 30,
    rate,
    expiry: 200,
  }
}
const a = offer(1, 12, 475),
  b = offer(2, 18, 525)
test('plans exact principal with per-loan fees, weighted APR and separate reviews', () => {
  const p = allocate([a, b], query, 100, settings)!
  assert.equal(p.amount, query.amount)
  assert.equal(p.apr, 505)
  assert.equal(p.cost, 6000n + 4684n + 7767n)
  assert.equal(p.collateral, 30n)
  const t = routeStep(pairs[0], p.orders, 1)
  assert.equal(t.take, b)
  assert.equal(t.amount, b.direct)
  assert.equal(t.route?.index, 1)
})
test('enforces combined collateral, compatibility, direct eligibility and unique orders', () => {
  for (const patch of [
    { owner: 'ALICE' },
    { pair: 'other' },
    { days: 29 },
    { filled: true },
    { pro: false },
    { partial: false },
    { rate: 601 },
    { expiry: 100 },
    { lender: false },
    { id: 1 },
    { collateral: 19n },
  ]) {
    assert.equal(allocate([a, { ...b, ...patch }], query, 100, settings), undefined)
  }
  assert.equal(allocate([a, b], { ...query, account: undefined }, 100, settings), undefined)
  assert.equal(allocate([a, b], { ...query, amount: 2999999n }, 100, settings), undefined)
})
test('finds three legs when a greedy first offer strands a remainder, prefers one loan for equal cost', () => {
  const rows = [offer(1, 14, 200), offer(2, 10), offer(3, 10), offer(4, 10)]
  assert.deepEqual(
    allocate(rows, query, 100, settings)?.orders.map((o) => o.id),
    [2, 3, 4],
  )
  assert.equal(allocate([...rows, offer(5, 30)], query, 100, [0n, 30n, 0n])?.orders.length, 1)
})
test('compares total cost including longer terms and aggregates current principal', () => {
  const long = { ...offer(3, 30, 450), days: 100 }
  assert.equal(allocate([a, b, long], query, 100, settings)?.orders.length, 2)
  assert.deepEqual(
    summarize([
      { principal: 2n, rate: 500, collateral: 1n },
      { principal: 3n, rate: 550, collateral: 5n },
    ]),
    { amount: 5n, apr: 530, collateral: 6n },
  )
})
