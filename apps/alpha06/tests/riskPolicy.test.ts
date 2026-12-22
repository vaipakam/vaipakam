import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tierAction, strictState, waitLabel } from '../src/riskPolicy.ts'

const state = { chosen: 2, effective: 1, now: 5n, unlock: 10n, accepted: 2n, version: 2n, strict: false, until: 10n }
test('avoid repeating pending raises and distinguish terms changes', () => {
  assert.equal(tierAction(state, 2), 'Pending')
  assert.equal(tierAction(state, 1), 'Keep current')
  assert.equal(tierAction(state, 0), 'Lower')
  assert.equal(tierAction({ ...state, version: 3n }, 2), 'Reconfirm')
  assert.equal(tierAction({ ...state, chosen: 1 }, 2), 'Raise')
  assert.equal(tierAction({ ...state, effective: 2 }, 2), 'Current')
  assert.throws(() => tierAction(state, 3))
})
test('a strict disable still applies until chain time reaches the exact expiry', () => {
  assert.equal(strictState(state), 'Turning off')
  assert.equal(strictState({ ...state, now: 10n }), 'Off')
  assert.equal(strictState({ ...state, strict: true }), 'On')
  assert.equal(waitLabel(0n), 'immediately')
  assert.equal(waitLabel(600n), 'after 10 min')
  assert.equal(waitLabel(61n), 'after 61 seconds')
})
