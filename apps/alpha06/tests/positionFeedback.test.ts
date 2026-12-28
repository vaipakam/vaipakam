import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toFunctionSelector } from 'viem'
import { cancelWait, holderWait, secondsLeft } from '../src/positionFeedback.ts'

test('only an actual cooldown refusal starts a clock during the first five minutes', () => {
  const error = { cause: { data: toFunctionSelector('CancelCooldownActive()') } }
  assert.equal(cancelWait(error, 10n, 309n), 310n)
  for (const at of [9n, 310n, 311n]) assert.equal(cancelWait(error, 10n, at), undefined)
  assert.equal(cancelWait(error, 0n, 1n), undefined)
  assert.equal(cancelWait(Error('CancelCooldownActive'), 10n, 11n), undefined)
  assert.equal(secondsLeft(310n, 300n, 1200), 9)
  assert.equal(secondsLeft(310n, 300n, 12000), 0)
})

test('a missing holder read is distinct from an open step, lock and a new holder delay', () => {
  assert.equal(holderWait([0, 0n], 1n), undefined)
  assert.match(holderWait(undefined, 1n)!, /timing unavailable/)
  assert.match(holderWait([1, 0n], 1n)!, /locked/)
  assert.match(holderWait([2, 2n], 1n)!, /New holder/)
  assert.match(holderWait([2, 1n], 1n)!, /recheck/)
  assert.match(holderWait([3, 1n], 1n)!, /recheck/)
})
