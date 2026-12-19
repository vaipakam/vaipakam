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

import { preview as previewRefill } from '../src/refill.ts'
test('refills respect free funds, outstanding daily usage, expiry and the shared floor', () => {
  const l = { trigger: 5n, target: 10n, keep: 4n, maximum: 4n, daily: 6n, expires: 99n }
  const v = {
    limits: l,
    spendable: 9n,
    reserved: 3n,
    spent: 3n,
    amount: 0n,
    next: 0n,
    live: true,
    sharedDaily: 6n,
    sharedKeep: 4n,
  }
  assert.equal(previewRefill(l, v, 10n), 3n)
  assert.equal(previewRefill(l, v, 10n, true), 0n)
  assert.equal(previewRefill(l, { ...v, reserved: 0n }, 10n, true), 3n)
  assert.equal(previewRefill(l, { ...v, next: 20n }, 10n), 0n)
  assert.equal(previewRefill(l, { ...v, spent: 6n }, 10n), 0n)
  assert.equal(previewRefill(l, { ...v, spendable: 4n }, 10n), 0n)
  assert.equal(previewRefill(l, v, 99n), null)
  assert.equal(previewRefill({ ...l, keep: 0n }, v, 10n), null)
})
