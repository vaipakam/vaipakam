import test from 'node:test'
import assert from 'node:assert/strict'
import { confirmed, confirmations, subscribe, unindexed } from '../src/confirmations.ts'

test('only matching successful protocol receipts update the signing wallet and reconcile by hash', () => {
  const from = '0xabc',
    to = '0x123',
    hash = '0x' + 'ab'.repeat(32)
  const receipt = { from, to, transactionHash: hash as `0x${string}`, blockNumber: 90n, status: 'success' } as const
  let calls = 0
  const stop = subscribe(() => calls++)
  for (const other of [
    { from: '0xdef' },
    { to: '0x456' },
    { status: 'reverted' },
    { transactionHash: '0x1' },
  ] as const) {
    confirmed(from, to, hash, { ...receipt, ...other }, 'repayPartial', 17n)
  }
  assert.equal(calls, 0)
  confirmed(from, to, hash, receipt, 'repayPartial', 17n)
  stop()
  confirmed(from, to, hash, receipt, 'repayPartial', 17n)
  assert.equal(calls, 1)
  assert.equal(confirmations('0xdef'), undefined)
  const rows = confirmations('0xABC')
  assert.equal(rows?.length, 1)
  assert.equal(rows?.[0].title, 'Partial repayment · Loan #17')
  assert.equal(unindexed(rows, [], Date.now()).length, 1)
  assert.deepEqual(unindexed(rows, [{ hash: hash.toUpperCase() }], Date.now()), [])
  assert.deepEqual(unindexed(rows, [], Date.now() + 1800000), [])
})
