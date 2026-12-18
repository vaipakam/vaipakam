import test from 'node:test'
import assert from 'node:assert/strict'
import { observation } from '../src/keeperScans.ts'

test('only a single recent matching deployment and exact step may report a scan', () => {
  const row = {
    pass: 'standingInstructions',
    step: 'topUp',
    observedAt: 100,
    diamond: '0xABC',
    armed: true,
    running: true,
  }
  const read = (steps: unknown[], chainId = 84532) => observation({ steps, chainId }, '0xabc', 'topUp', 1000)
  assert.deepEqual(read([row]), { scanned: true, at: 100 })
  assert.deepEqual(read([{ ...row, armed: false, running: false }]), { scanned: false, at: 100 })
  for (const change of [
    { pass: 'matcher' },
    { step: 'payments' },
    { observedAt: 99 },
    { observedAt: 1001 },
    { diamond: '0xother' },
    { running: false },
    { armed: 'true' },
  ])
    assert.equal(read([{ ...row, ...change }]), undefined)
  assert.equal(read([row, row]), undefined)
  assert.equal(read([row], 1), undefined)
  assert.equal(read([]), undefined)
  assert.equal(observation(null, '0xabc', 'extend', 1000), undefined)
})
