import test from 'node:test'
import assert from 'node:assert/strict'
import { validate, limits } from '../src/rules.ts'
test('only one maturity action, bounded lead and separated health levels', () => {
  const c = { triggerMinHf: 105n, triggerMaxHf: 145n, minMarginHf: 5n, targetMaxHf: 200n, topUpIntervalSeconds: 3600 }
  const r = { topUpTriggerHf: 105n, topUpTargetHf: 110n, repayAtDue: true, repayLeadSeconds: 86400, payInterest: false }
  assert.equal(validate(r, c, false), undefined)
  assert.ok(validate(r, c, true))
  for (const change of [
    { repayLeadSeconds: 86401 },
    { repayLeadSeconds: -1 },
    { topUpTargetHf: 109n },
    { topUpTriggerHf: 104n },
    { topUpTargetHf: 201n },
  ])
    assert.ok(validate({ ...r, ...change }, c, false))
})
test('renewals preserve zero consent, exact fee and UTC end date', () => {
  const d = '2030-01-01',
    t = BigInt(Date.parse(d + 'T23:59:59Z') / 1000)
  assert.deepEqual(limits('0', '5.25', d, '0.000000000000000001', t - 1n), {
    enabled: true,
    minRateBps: 0,
    maxRateBps: 525,
    maxNewExpiry: t,
    maxExtensionFee: 1n,
  })
  assert.equal(limits('0', '0', d, '0', t), undefined)
  for (const [a, b, f] of [
    ['', '5', '0'],
    ['5', '4', '0'],
    ['1', '100.01', '0'],
    ['1', '2', '-1'],
    ['0.001', '2', '0'],
  ])
    assert.equal(limits(a, b, d, f, 0n), undefined)
})

import { cushion } from '../src/rules.ts'
test('one reserve covers all members with per-loan rounding', () => {
  const rule = { topUpTriggerHf: 120n, topUpTargetHf: 150n }
  assert.deepEqual(cushion([5n, 5n], rule, 1n), { target: 4n, gap: 3n })
  assert.equal(cushion([5n, 5n], rule, 4n)?.gap, 0n)
  assert.equal(cushion([5n], rule, 0n)?.gap, 2n)
  assert.equal(cushion([5n], { ...rule, topUpTriggerHf: 0n }, 0n), undefined)
})
import { stressedHealth } from '../src/rules.ts'
test('price scenario does not assume a refill or infer missing prices', () => {
  assert.equal(stressedHealth(1100000000000000000n), 990000000000000000n)
  assert.equal(stressedHealth(undefined), undefined)
  assert.equal(stressedHealth(2n ** 256n - 1n), undefined)
})

import { refill } from '../src/rules.ts'
test('prepare only spendable wallet collateral and disclose any remaining gap', () => {
  assert.deepEqual(refill(5n, 8n), { deposit: 5n, remaining: 0n })
  assert.deepEqual(refill(5n, 2n), { deposit: 2n, remaining: 3n })
  assert.deepEqual(refill(5n, 0n), { deposit: 0n, remaining: 5n })
  assert.deepEqual(refill(0n, 9n), { deposit: 0n, remaining: 0n })
})
