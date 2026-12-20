import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tokenSteps } from '../src/range.ts'
test('percentage steps keep exact token bounds and respect minimum fills', () => {
  const max = 120n * 10n ** 18n + 3n
  const steps = tokenSteps(max, 100n * 10n ** 18n)!
  assert.equal(steps.first, 84)
  assert.equal(steps.amount(100), max)
  for (let n = steps.first; n <= 100; n++) assert.equal(steps.position(steps.amount(n)), n)
  assert.equal(tokenSteps(0n), undefined)
  assert.equal(tokenSteps(10n, 11n), undefined)
})
test('a partial payment never selects full payoff or zero', () => {
  assert.equal(tokenSteps(1n, 1n, true), undefined)
  for (const max of [2n, 17n, 10n ** 18n]) {
    const s = tokenSteps(max, 1n, true)!
    for (let i = s.first; i <= s.last; i++) assert.ok(s.amount(i) > 0n && s.amount(i) < max)
  }
})
