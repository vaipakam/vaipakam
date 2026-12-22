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
test('payment checks do not imply recovery alert coverage', () => {
  const row = {
    pass: 'protectedAccount',
    step: 'owner alerts',
    observedAt: 100,
    diamond: '0xABC',
    armed: true,
    running: true,
  }
  const read = (steps: unknown[]) => observation({ steps, chainId: 84532 }, '0xabc', 'owner alerts', 1000)
  assert.equal(read([{ ...row, pass: 'standingInstructions', step: 'payments' }]), undefined)
  assert.deepEqual(read([row]), { scanned: true, at: 100 })
  assert.equal(read([{ ...row, observedAt: 99 }]), undefined)
})

import { protectionAdvice } from '../src/keeperScans.ts'
test('a network scan never implies an executed top-up', () => {
  const scan = {scanned:true, at:900}
  assert.match(protectionAdvice(scan, 1, 0), /Refresh/)
  assert.match(protectionAdvice(scan, 0, 1), /skipped/)
  assert.match(protectionAdvice(undefined, 0, 0), /liquidated/)
  assert.match(protectionAdvice(scan, 0, 0), /No top-up is planned/)
})

import { report } from '../scripts/keeper-report.mjs'
test('a stopped standby is expected and the report excludes raw journal details', () => {
  const data = report('standby', () => 'a'.repeat(40), (cmd: string) => cmd === 'journalctl'
    ? JSON.stringify({__REALTIME_TIMESTAMP:'1000000',MESSAGE:'[keeper] standingInstructions chain=84532 named=1 ran=none refused=private'})
    : 'inactive')
  assert.equal(data.kitMatches, true)
  assert.equal(data.expectedServiceState, true)
  assert.equal(data.lastException.category, 'refused')
  assert.equal(data.lastExecution, null)
  assert.equal(JSON.stringify(data).includes('private'), false)
  assert.equal(report('primary', () => null, () => null).expectedServiceState, false)
})
test('a failed pass replaces the prior exception without disclosing its message', () => {
  const data = report('primary', () => null, (cmd: string) => cmd === 'journalctl'
    ? JSON.stringify({__REALTIME_TIMESTAMP:'2000000',MESSAGE:'[keeper] standingInstructions chain=84532 failed: private'})
    : 'active')
  assert.equal(data.lastException.category, 'failed')
  assert.equal(data.lastScan, null)
})

test('reinvestment requires its own matching deployment scan and separates disabled from unavailable', () => {
  const row = { pass: 'matcher', step: 'roll', observedAt: 200, diamond: '0xabc', armed: false, running: false }
  const read = (change = {}) => observation({ chainId: 84532, steps: [{ ...row, ...change }] }, '0xabc', 'roll', 1000)
  assert.deepEqual(read(), { scanned: false, at: 200 })
  assert.deepEqual(read({ armed: true, running: true }), { scanned: true, at: 200 })
  for (const change of [{ pass: 'standingInstructions' }, { step: 'topUp' }, { observedAt: 1 }, { diamond: '0xother' }])
    assert.equal(read(change), undefined)
})
