import test from 'node:test'
import assert from 'node:assert/strict'
import { confirmed, confirmations, subscribe, unindexed } from '../src/confirmations.ts'
import { personalEvents, transactions } from '../src/activity.ts'

test('only matching successful protocol receipts update the signing wallet and reconcile by hash', () => {
  const from = '0xabc',
    to = '0x123',
    hash = '0x' + 'ab'.repeat(32)
  const receipt = {
    from,
    to,
    transactionHash: hash as `0x${string}`,
    blockNumber: 90n,
    status: 'success',
  } as const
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

test('mixed execution refreshes both loans and the consumed direct order', () => {
  const hash = ('0x' + 'ef'.repeat(32)) as `0x${string}`
  const receipt = {
    from: '0xaaa',
    to: '0xbbb',
    transactionHash: hash,
    blockNumber: 8n,
    status: 'success',
  } as const
  confirmed(receipt.from, receipt.to, hash, receipt, 'borrowInstant', [23n, 24n], [8n])
  assert.deepEqual(confirmations(receipt.from)?.[0].changes, [
    { kind: 'loan', id: 23n },
    { kind: 'loan', id: 24n },
    { kind: 'order', id: 8n },
  ])
})

test('vault funding stays visible once the indexer takes over from the local receipt', () => {
  const wallet = '0xabc123'
  const hash = ('0x' + '31'.repeat(32)) as `0x${string}`
  confirmed(wallet, '0x123', hash, {
    from: wallet, to: '0x123', status: 'success', transactionHash: hash, blockNumber: 7n,
  }, 'depositToVault')
  const local = confirmations(wallet)
  assert.equal(unindexed(local, [], Date.now())[0].title, 'Vault funded')
  for (const chainId of [84532, 421614, 97] as const) {
    const event = {
      kind: 'VaultDeposited', chainId, logIndex: 1, blockAt: 50, txHash: hash, offerId: null, loanId: null,
    }
    const indexed = personalEvents({
      wallet, chainId, events: [event, event], walletComplete: true, nextBefore: null,
    }, wallet, chainId)
    assert.deepEqual(transactions(indexed).map(row => row.title), ['Vault funded'])
    if (chainId === 84532) assert.deepEqual(unindexed(local, indexed, Date.now()), [])
  }
})

import {receiptRevision} from '../src/confirmations.ts'
test('a second transaction in the same block and late receipts invalidate stale balance reads',()=>{
 const high={hash:'0x1',block:11n}
 const other={hash:'0x2',block:11n}
 assert.notEqual(receiptRevision([high]),receiptRevision([high,other]))
 assert.notEqual(receiptRevision([high]),receiptRevision([high,{...other,block:10n}]))
 assert.equal(receiptRevision(undefined),receiptRevision([]))
})
