import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loanCall, projectedHealth } from '../src/loanTools.ts'
import { earnings, reinvestments, type Statement } from '../src/earnings.ts'
import { assets } from '../src/model.ts'
test('each funding source selects the matching contract route', () => {
  for (const [source, end] of [
    ['Vault', 'FromVault'],
    ['Wallet', ''],
  ] as const) {
    assert.deepEqual(loanCall('Full repayment', source, 11n, 0n), { functionName: 'repayLoan' + end, args: [11n] })
    assert.equal(loanCall('Partial repayment', source, 11n, 10n).functionName, 'repayPartial' + end)
    assert.equal(loanCall('Add collateral', source, 11n, 10n).functionName, 'addCollateral' + end)
  }
  assert.throws(() => loanCall('Interest only', 'Vault', 11n, 10n))
  assert.deepEqual(loanCall('Interest only', 'Wallet', 11n, 10n), { functionName: 'payInterest', args: [11n, 10n] })
  assert.throws(() => loanCall('Partial repayment', 'Wallet', 11n, 0n))
})
test('health estimate never invents a missing price', () => {
  assert.equal(projectedHealth(11n * 10n ** 17n, 10n, 2n), 132n * 10n ** 16n)
  assert.equal(projectedHealth(undefined, 10n, 2n), undefined)
  assert.equal(projectedHealth(3n, 0n, 2n), undefined)
})
test('lender income excludes principal, borrower payments and reinvestments', () => {
  const r = {
    chainId: 84532,
    loanId: 11,
    asset: assets.mUSDC,
    kind: 'Interest received',
    side: 'lender',
    direction: 'in',
    amount: '104',
    txHash: '0x' + 'ab'.repeat(32),
    at: 30,
  }
  const page: Statement = {
    address: 'abc',
    chainId: 84532,
    readThroughBlock: 32,
    marks: [],
    from: 1,
    to: 41,
    nextAfter: null,
    rows: [r, { ...r, kind: 'Principal returned' }, { ...r, side: 'borrower' }],
  }
  const { rows, loans } = earnings([page], 'ABC', 1, 41)
  assert.deepEqual(
    rows.map((x) => x.amount),
    [104n],
  )
  assert.throws(() => earnings([page], 'wrong', 1, 41))
  assert.throws(() => earnings([{ ...page, nextAfter: '1:3' }], 'abc', 1, 41))
  const rolls = reinvestments(
    {
      chainId: 84532,
      wallet: 'abc',
      walletComplete: true,
      events: [{ ...r, kind: 'HeldRecommittedToIntent', blockAt: 32, args: { owner: 'abc', amount: '94' } }],
    },
    'abc',
    loans,
  )
  assert.equal(rolls[0].amount, 94n)
  assert.equal(rolls[0].coin, 'mUSDC')
})

import { interestTotal } from '../src/earnings.ts'
test('former-holder receipts stay on their stated basis, uncertain amounts suppress the affected total', () => {
  const row = {
    chainId: 84532,
    loanId: 12,
    asset: assets.mUSDC,
    kind: 'Seller interest received',
    side: 'lender',
    direction: 'in',
    amount: '12',
    txHash: '0x' + 'cd'.repeat(32),
    at: 40,
  }
  const page: Statement = {
    address: 'abc',
    chainId: 84532,
    readThroughBlock: 33,
    marks: [],
    from: 1,
    to: 41,
    nextAfter: null,
    rows: [
      { ...row, rule: 'SellerInterestPaid.gross' },
      { ...row, rule: 'SellerInterestClaimClosed.paid', amount: '8' },
    ],
  }
  const { rows } = earnings([page], 'abc', 1, 41)
  assert.equal(interestTotal(rows, 'mUSDC', 'gross'), 12n)
  assert.equal(interestTotal(rows, 'mUSDC', 'sellerNet'), 8n)
  for (const mark of ['seller-share-open', 'holder-uncertain']) {
    const changed = earnings(
      [{ ...page, rows: [...page.rows, { ...row, kind: 'Interest received', markCodes: [mark] }] }],
      'abc',
      1,
      41,
    )
    assert.equal(interestTotal(changed.rows, 'mUSDC', 'gross'), undefined)
    assert.equal(interestTotal(changed.rows, 'mUSDC', 'sellerNet'), 8n)
  }
})

import { paymentStep } from '../src/loanTools.ts'
test('wallet payments distinguish approval from repayment while vault payments need one step', () => {
  assert.match(paymentStep('Partial repayment', true, 'Wallet'), /^Step 1 of 2 · Approve/)
  assert.match(paymentStep('Partial repayment', false, 'Wallet'), /^Step 2 of 2 · Repay part/)
  assert.equal(paymentStep('Full repayment', false, 'Vault'), 'Repay the loan in full from your vault')
})

import { repaymentWindow } from '../src/loanTools.ts'
test('effective grace runs through the final second and does not establish settlement',()=>{
  assert.equal(repaymentWindow(10n,10n,12n),'In term')
  assert.equal(repaymentWindow(12n,10n,12n),'In grace')
  assert.equal(repaymentWindow(13n,10n,12n),'Grace ended')
  assert.equal(repaymentWindow(13n,10n,0n),'Deadline unavailable')
})
