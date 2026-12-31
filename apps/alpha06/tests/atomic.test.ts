import test from 'node:test'
import assert from 'node:assert/strict'
import { atomicOrders, routeGas, strictCalls } from '../src/atomicPlan.ts'
import { changedRows } from '../src/marketChanges.ts'
import { confirmed, confirmations } from '../src/confirmations.ts'
import type { Quote } from '../src/model.ts'

const a = { id: 44, lender: true, pro: true, partial: true, pair: 'mUSDC-mWETH', direct: 13n, collateral: 13n } as Quote
const b = { ...a, id: 45, direct: 17n, collateral: 17n }
test('exact aggregate collateral, never allow a failed acceptance', () => {
  assert.equal(atomicOrders([a, b]), 30n)
  assert.deepEqual(strictCalls(['0x01', '0x02']), [
    { callData: '0x01', allowFailure: false },
    { callData: '0x02', allowFailure: false },
  ])
})
test('reject duplicate orders, incompatible terms, mixed markets and unsupported lengths', () => {
  for (const orders of [
    [a],
    [a, a],
    [a, b, a, b],
    [a, { ...b, pair: 'other' }],
    [a, { ...b, partial: false }],
    [a, { ...b, pro: false }],
    [a, { ...b, lender: false }],
  ])
    assert.throws(() => atomicOrders(orders))
})
test('reserve gas headroom under both chain and block limits', () => {
  assert.equal(routeGas(13000000n, 30000000n), 14950000n)
  assert.throws(() => routeGas(15000000n, 30000000n))
  assert.equal(routeGas(15000000n, 30000000n, 421614), 17250000n)
  assert.throws(() => routeGas(28000000n, 60000000n, 421614))
  assert.throws(() => routeGas(15000000n, 60000000n, 97))
  assert.throws(() => routeGas(13000000n, 14000000n))
})
test('a single verified transaction refreshes both orders', () => {
  const hash = '0x' + 'a'.repeat(64)
  const r = { transactionHash: hash, from: '0x1234', to: '0x5678', status: 'success', blockNumber: 9n } as const
  confirmed(r.from, r.to, hash, r, 'atomicBorrow', [44n, 45n])
  const rows = confirmations(r.from)!
  assert.equal(rows.length, 1)
  assert.deepEqual(changedRows(rows, Date.now()), [
    { kind: 'order', id: 44n },
    { kind: 'order', id: 45n },
  ])
})

import { executionFee } from '../src/atomicPlan.ts'
test('execution estimate separates the data charge and handles an unavailable price', () => {
  assert.match(executionFee(1000000n, 1000000000n), /0.001000 ETH.*Excludes data/)
  assert.match(executionFee(1000000n), /wallet/)
})
test('lender batches total principal and reject used or mixed requests', () => {
  const first = {...a, lender:false, collateral:1n}
  const second = {...b,lender:false, collateral:2n}
  assert.equal(atomicOrders([first,second],true),30n)
  assert.throws(()=>atomicOrders([first,b],true))
  assert.throws(()=>atomicOrders([first,{...second,filled:true}],true))
})
