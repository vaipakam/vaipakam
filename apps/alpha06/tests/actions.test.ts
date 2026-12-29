import test from 'node:test'
import assert from 'node:assert/strict'
import { walletActions, paymentState } from '../src/actions.ts'
import { personalEvents, transactions, type WalletPage } from '../src/activity.ts'
import type { Holding, HeldOffer } from '../src/protocol.ts'

const loan = {
  id: 15,
  collateral: 1n,
  borrower: true,
  status: 0,
  checkpoint: 0n,
  due: 500000n,
  hf: 2000000000000000000n,
  pending: false,
  paymentState: null,
} as Holding
test('reminders follow chain time and resolve when a loan closes', () => {
  const check = (time: bigint) => walletActions([loan], [], time).actions
  assert.equal(check(1n).length, 0)
  assert.equal(check(250000n).length, 1)
  assert.deepEqual(check(250000n), check(250000n))
  assert.notEqual(check(250000n)[0].key, check(500000n)[0].key)
  assert.deepEqual(walletActions([{ ...loan, status: 1 }], [], 500000n).actions, [])
})
test('urgent actions come before claims and expired orders, missing data never adds an action', () => {
  const result = walletActions(
    [
      { ...loan, hf: 1n },
      { ...loan, id: 16, status: 1, pending: true },
      { ...loan, id: 17, hf: undefined },
    ],
    [{ id: 22, expired: true } as HeldOffer],
    1n,
  )
  assert.deepEqual(
    result.actions.map((a) => a.title),
    ['Liquidation risk', 'Claim borrower funds', 'Expired order · review cancellation'],
  )
  assert.equal(result.unknown.length, 1)
})
test('payment checks use only the current loan in a shared plan, only borrowers can act on them', () => {
  const blocked = paymentState([[], [{ loanId: 15n, instruction: 3, reason: 3 }]], 15n)
  assert.match(blocked!, /reserve too low/)
  assert.equal(paymentState([[], [{ loanId: 16n, instruction: 3, reason: 3 }]], 15n), null)
  assert.equal(walletActions([{ ...loan, paymentState: blocked }], [], 1n).actions[0].automation, true)
  assert.equal(walletActions([{ ...loan, paymentState: blocked, borrower: false, held: 0n }], [], 1n).actions.length, 0)
  assert.equal(walletActions([{ ...loan, paymentState: paymentState([[], []], 15n) }], [], 1n).actions.length, 0)
})
test('a receipt spanning pages appears once, failure history does not contribute to the count', () => {
  const event = {
    kind: 'OfferAccepted',
    loanId: 15,
    offerId: 35,
    chainId: 84532,
    blockAt: 55,
    txHash: '0x' + 'a'.repeat(64),
    logIndex: 1,
  }
  const page: WalletPage = { wallet: '0xABC', chainId: 84532, events: [event], walletComplete: true, nextBefore: null }
  const more = { ...page, events: [{ ...event, kind: 'LoanRefinanced', logIndex: 2 }] }
  const added = { ...page, events: [{ ...event, kind: 'BorrowingLoanAdded', logIndex: 3 }] }
  const membership = personalEvents(added, page.wallet)
  assert.equal(membership[0].title, 'Loan added to borrowing')
  assert.equal(membership[0].subject, 'Loan #15')
  const entry = personalEvents(page, '0xabc')
  assert.equal(transactions([...membership, ...entry])[0].title, 'Order accepted')
  const rows = transactions([...entry, ...entry, ...personalEvents(more, '0xabc')])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].events.length, 2)
  assert.equal(rows[0].title, 'Loan refinanced')
  assert.equal(
    personalEvents(
      { ...page, events: [{ ...event, kind: 'StandingInstructionAttemptFailed', args: { instruction: 3 } }] },
      page.wallet,
    )[0].title,
    'Automatic payment failed',
  )
  const remote = {...page,chainId:97,events:[{...event,chainId:97}]}
  assert.equal(personalEvents(remote, page.wallet, 97).length, 1)
  assert.throws(() => personalEvents(remote, page.wallet, 421614))
  assert.throws(() => personalEvents({...remote, events:page.events},page.wallet,97))
  assert.throws(() => personalEvents(page, '0xdef'))
  assert.throws(() => personalEvents({ ...page, chainId: 1 }, page.wallet))
})
test('a terminal default heads the transaction even when another log appears first', () => {
  for (const [kind, title] of [
    ['LoanDefaulted', 'Loan defaulted'],
    ['FallbackFinishedInKind', 'Default settled in collateral'],
  ]) {
    const events = ['LenderPaymentHeld', kind].map((kind, logIndex) => ({
      kind,
      logIndex,
      loanId: 12,
      offerId: null,
      chainId: 84532,
      blockAt: 55,
      txHash: '0x' + 'b'.repeat(64),
    }))
    const page: WalletPage = { wallet: '0xABC', chainId: 84532, events, walletComplete: true, nextBefore: null }
    const rows = transactions(personalEvents(page, page.wallet))
    assert.equal(rows[0].title, title)
    assert.equal(rows[0].events.length, 2)
  }
})
test('renewal and recovery take precedence over secondary events in either order', () => {
  for (const [kind, title] of [
    ['LoanExtended', 'Loan renewed'],
    ['LoanTermsChanged', 'Loan terms changed'],
    ['LoanCuredFromFallback', 'Loan restored from fallback'],
  ]) {
    const events = ['CollateralAdded', kind].map((kind, logIndex) => ({
      kind,
      logIndex,
      loanId: 18,
      offerId: null,
      chainId: 84532,
      blockAt: 55,
      txHash: '0x' + 'c'.repeat(64),
    }))
    const page: WalletPage = { wallet: '0xABC', chainId: 84532, events, walletComplete: true, nextBefore: null }
    const entries = personalEvents(page, page.wallet)
    assert.equal(transactions(entries)[0].title, title)
    assert.equal(transactions(entries.reverse())[0].title, title)
  }
})

test('a partial payment adds a lender action until collected, then repayment replaces the reminder', () => {
  const lender = { ...loan, borrower: false, held: 10n, collect: true }
  const titles = (position: Holding) => walletActions([position], [], 250000n).actions.map((a) => a.title)
  assert.deepEqual(titles(lender), [...titles(loan), 'Collect held payment'])
  assert.deepEqual(titles({ ...lender, held: 0n }), titles(loan))
  assert.deepEqual(titles({ ...lender, status: 1, pending: true }), ['Claim loan payout'])
  assert.deepEqual(titles({ ...loan, status: 1, pending: true }), ['Claim borrower funds'])
  assert.deepEqual(titles({ ...loan, status: 1 }), [])
})

test('include wallet-only terms and withdrawal requests without claiming delivery', () => {
  const events = ['TermsAccepted', 'VaultWithdrawRequested', 'VaultOutflow', 'Unknown'].map((kind, logIndex) => ({
    kind,
    logIndex,
    loanId: null,
    offerId: null,
    chainId: 84532,
    blockAt: 55,
    txHash: '0x' + 'a'.repeat(64),
  }))
  const page = { wallet: '0xabc', chainId: 84532, events, walletComplete: true, nextBefore: null }
  assert.deepEqual(
    personalEvents(page, page.wallet).map((e) => e.title),
    ['Terms accepted', 'Vault withdrawal requested', 'Vault balance updated'],
  )
  assert.throws(() => personalEvents(page, '0xdef'))
})

test('reserve warning routes to automation and resolves after funding', () => {
  const group = { ...loan, reserveGroup: 3n, reserveLow: true }
  assert.ok(walletActions([group], [], 1n).actions[0].automation)
  assert.equal(walletActions([{ ...group, reserveLow: false }], [], 1n).actions.length, 0)
})

test('reserve repayments remain visible with other settlement events', () => {
  const events = ['RepaymentLegsFromReserve', 'LoanRepaid'].map((kind, logIndex) => ({
    kind,
    logIndex,
    loanId: 1,
    offerId: null,
    chainId: 84532,
    blockAt: 55,
    txHash: '0x' + 'a'.repeat(64),
  }))
  const page = { wallet: '0xabc', chainId: 84532, events, walletComplete: true, nextBefore: null }
  const rows = transactions(personalEvents(page, page.wallet))
  assert.equal(rows.length, 1)
  assert.ok(rows[0].events.some((e) => e.title === 'Repayment from reserve'))
})

import { borrowings, sameMembers } from '../src/borrowings.ts'
test('verified borrowing has one earliest payment, independent health alerts and no cross-group netting', () => {
  const a = { ...loan, principal: 100n, payoff: 103n, rate: 500, borrowingId: 5n }
  const b = { ...a, id: 16, principal: 300n, payoff: 310n, rate: 700, checkpoint: 490000n, hf: 1n }
  const c = { ...a, id: 17, borrowingId: 6n, payoff: undefined }
  const [first, second] = borrowings([a, b, c])
  assert.equal(first.principal, 400n)
  assert.equal(first.collateral, 2n)
  assert.equal(second.reserve, undefined)
  assert.equal(borrowings([{ ...a, reserveGroup: 5n }, b])[0].topUpsEnabled, undefined)
  assert.equal(borrowings([{ ...a, reserveGroup: 5n, topUpsEnabled: false }, b])[0].topUpsEnabled, false)
  assert.deepEqual(borrowings([{ ...a, reserveGroup: 5n, estimate: {target: 4n, gap: 2n} },b])[0].reserve, {target:4n,gap:2n})
  assert.equal(first.apr, 650)
  assert.equal(first.payoff, 413n)
  assert.equal(second.payoff, undefined)
  const { actions } = walletActions([a, b, c], [], 480000n)
  assert.deepEqual(
    actions.filter((x) => x.at).map((x) => x.target.id),
    [16, 17],
  )
  assert.equal(actions.length, 3)
  assert.ok(sameMembers([a, b], [16n, 15n]))
  assert.ok(!sameMembers([a, b], [16n, 16n]))
  assert.ok(!sameMembers([a, b], [16n, 15n, 17n]))
  assert.equal(
    borrowings([
      { ...a, borrower: false },
      { ...b, status: 1 },
    ]).length,
    0,
  )
})

test('group reminder carries every part and rounds the weighted APR like the offer review', () => {
  const a = { ...loan, borrowingId: 4n, principal: 11n, rate: 490 }
  const b = { ...a, id: 16, principal: 13n, rate: 510, due: loan.due! + 86400n }
  const { actions } = walletActions([b, a], [], 480000n)
  assert.equal(actions.length, 1)
  assert.equal(actions[0].group?.principal, 24n)
  assert.equal(actions[0].group?.apr, 501)
  assert.deepEqual(
    actions[0].group?.parts.map((l) => l.id),
    [15, 16],
  )
  assert.equal(actions[0].target.id, 15)
  assert.equal(walletActions([a, { ...b, borrowingId: undefined }], [], 480000n).actions.length, 2)
})

import { knownZero, orderMatches, positionMatches } from '../src/accountFilters.ts'

test('account filters narrow by asset, role, status or number and clear without changing the source', () => {
  const item = { id: 54, pair: { id: 'mUSDC-mWETH' } }
  const loan = { ...item, borrower: true, status: 1 }
  const order = { ...item, lender: true, expired: false }
  assert.ok(positionMatches(loan, true, 'borrow #54 mUsdc claim'))
  assert.ok(!positionMatches(loan, false, 'claim'))
  assert.ok(!positionMatches(loan, true, 'active'))
  assert.ok(orderMatches(order, 'lend #54 weth'))
  assert.ok(!orderMatches(order, 'expired'))
  assert.ok(!orderMatches(order, 'borrow'))
  assert.ok(positionMatches(loan, false, '  ') && orderMatches(order, ''))
})

test('only known zero asset balances can be hidden', () => {
  const empty = { coin: 'mUSDC', free: 0n, wallet: 0n, reserved: 0n }
  assert.ok(knownZero(empty, []))
  assert.ok(!knownZero(empty))
  assert.ok(!knownZero({ ...empty, reserved: undefined }, []))
  for (const key of ['free', 'wallet', 'reserved']) assert.ok(!knownZero({ ...empty, [key]: 1n }, []))
  assert.ok(!knownZero(empty, [{ coin: empty.coin, amount: 1n }]))
})

test('a refreshed wallet-only Terms receipt keeps one timestamp and explorer hash', () => {
  const event = {kind:'TermsAccepted', logIndex:0, chainId:84532, blockAt:1798459354,
    txHash:'0x'+'a'.repeat(64), loanId:null, offerId:null}
  const page: WalletPage = {wallet:'0xabc', chainId:84532, walletComplete:true, events:[event], nextBefore:null}
  const entries = personalEvents(page, page.wallet)
  const rows = transactions([...entries, ...entries])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].subject, 'Wallet')
  assert.equal(rows[0].title, 'Terms accepted')
  assert.equal(rows[0].hash, event.txHash)
  assert.equal(rows[0].at, event.blockAt)
  assert.throws(() => personalEvents({...page, events:[{...event, txHash:'0x'}]}, page.wallet))
})

test('claim runs explain only an earlier release for the same loan, side and block across pages', () => {
  const wallet = '0x' + '1'.repeat(40)
  const runner = '0x' + '2'.repeat(40)
  const event = {
    chainId: 84532, loanId: 7, offerId: null, blockAt: 35, blockNumber: 200, logIndex: 6,
    txHash: '0x' + 'a'.repeat(64), kind: 'ClaimRunFor',
    args: { holder: wallet, runner, borrowerSide: false, loanId: '7' },
  }
  const page = (events: WalletPage['events']) => personalEvents({
    chainId: 84532, wallet, events, walletComplete: true, nextBefore: null,
  }, wallet)
  const claim = { ...event, kind: 'LenderFundsClaimed', logIndex: 4, args: { loanId: '7' } }
  const run = page([event])
  assert.equal(transactions(run)[0].title, 'Automatic claim recorded')
  const rows = transactions([...run, ...run, ...page([claim])])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].events.length, 2)
  assert.equal(rows[0].title, 'Funds released in the vault')
  assert.equal(rows[0].subject, 'Loan #7 · Lender')
  assert.equal(transactions(run)[0].title, 'Automatic claim recorded')
  for (const override of [{loanId: 8}, {blockNumber: 201}, {logIndex: 7}, {kind: 'BorrowerFundsClaimed'},
    {txHash: '0x' + 'b'.repeat(64)}, {args: {loanId: '8'}}]) {
    const other = transactions([...run, ...page([{...claim, ...override}])])
    assert.ok(other.every(row => row.events.every(e => e.title !== 'Funds released in the vault')))
  }
  const grant = { ...event, kind: 'ClaimRunConsentSet', args: { by: runner, holder: wallet, borrowerSide: true, allowed: true, loanId: '7' } }
  assert.equal(transactions(page([grant]))[0].title, 'Automatic claim permission granted')
  const revoke = { ...grant, args: {...grant.args, allowed: false} }
  assert.equal(transactions(page([revoke]))[0].title, 'Automatic claim permission revoked')
  assert.equal(transactions(page([revoke]), 'es')[0].subject, 'Préstamo #7 · Prestatario')
  assert.deepEqual(page([{...grant, args: event.args}, {...event, args: {...event.args, runner: 'bad'}}]), [])
})
