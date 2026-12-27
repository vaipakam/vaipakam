import assert from 'node:assert/strict'
import test from 'node:test'
import { assets, type Feed } from '../src/model.ts'
import type { Offer } from '../src/protocol.ts'
import { changedRows, checkedQuote, mergeMarket, type Snapshot } from '../src/marketChanges.ts'

const offer = {
  id: 36n,
  creator: '0x123',
  offerType: 1,
  dueBy: 0n,
  assetType: 0,
  collateralAssetType: 0,
  lendingAsset: assets.mUSDC,
  collateralAsset: assets.mWETH,
  amount: 120n,
  amountMax: 120n,
  amountFilled: 10n,
  collateralAmount: 1n,
  interestRateBps: 525n,
  interestRateBpsMax: 525n,
  durationDays: 2n,
  expiresAt: 100n,
  allowsPartialRepay: true,
  useFullTermInterest: false,
} as Offer
const q = checkedQuote(36n, offer, true, 0n, 1n)!
test('local order reads respect current eligibility, fill amount and exclusions', () => {
  assert.equal(q.open, 110n)
  assert.equal(q.lender, false)
  for (const extra of [
    { id: 37n },
    { accepted: true },
    { amountFilled: 120n },
    { refinanceTargetLoanId: 1n },
    { linkKind: 1 },
    { expiresAt: 1n },
    { assetType: 1 },
    { periodicInterestCadence: 1 },
  ])
    assert.equal(checkedQuote(36n, { ...offer, ...extra }, true, 0n, 1n), undefined)
  assert.equal(checkedQuote(36n, offer, false, 0n, 1n), undefined)
  assert.equal(checkedQuote(36n, offer, true, 8n, 1n), undefined)
})
test('wallet rows replace stale orders by ID, hide removed or uncertain offers and preserve opening history', () => {
  const change = { kind: 'order', id: 36n } as const
  const entries = [
    { at: 0, change },
    { at: 1, change },
    { at: 1, change: { kind: 'loan' as const, id: 17n } },
  ]
  const changes = changedRows(entries, 2)
  assert.equal(changes.length, 2)
  assert.deepEqual(changedRows(entries, 600001), [])
  const feed = {
    time: 1,
    orders: [
      { ...q, id: 12 },
      { ...q, open: 120n },
    ],
    loans: [{ loanId: 17, status: 'active', initPrincipal: '120' }],
  } as Feed
  const snapshot: Snapshot = { block: 99n, orders: new Map([[36, q]]), statuses: new Map([[17, 'repaid']]) }
  const result = mergeMarket(feed, changes, snapshot)
  assert.deepEqual(
    result.orders.map((x) => x.open),
    [110n, 110n],
  )
  assert.equal(result.loans[0].status, 'repaid')
  assert.equal(result.loans[0].initPrincipal, '120')
  assert.equal(feed.loans[0].status, 'active')
  // Replacing the pending window after a payoff must not resurrect Active.
  assert.equal(mergeMarket(feed, changes).loans[0].status, 'Updating…')
  assert.equal(mergeMarket(feed, changes, undefined, true).loans[0].status, 'Unverified')
  assert.equal(mergeMarket(feed, changes, { ...snapshot, statuses: new Map() }).loans[0].status, 'Unverified')
  assert.equal(mergeMarket(feed, [change]).loans[0].status, 'active')
  assert.deepEqual(
    mergeMarket(feed, changes).orders.map((x) => x.id),
    [12],
  )
  assert.deepEqual(mergeMarket({ ...feed, orders: [] }, changes, snapshot).orders, [q])
})

test('confirmed openings appear before indexing and reconcile once by id', () => {
  const change = {kind: 'loan' as const, id: 3n, opening: {block: 7n,principal: 8n}}
  const changed = changedRows([{at:2,change:{kind:'loan',id:3n}},{at:1,changes:[change]}],3)
  assert.deepEqual(changed,[change])
  const snap:Snapshot = {block:9n,orders:new Map(),statuses:new Map([[3,'repaid']]),opened:[{loanId:3,status:'active',initPrincipal:'8'} as Feed['loans'][number]]}
  const feed = mergeMarket({orders:[],loans:[],time:0},changed,snap)
  assert.equal(feed.loans[0].status,'repaid')
  assert.equal(mergeMarket(feed,changed,snap).loans.length,1)
  snap.opened = [2, 5, 3, 5].map(loanId => ({ ...feed.loans[0], loanId }))
  assert.deepEqual(mergeMarket(feed, changed, snap).loans.map(l => l.loanId), [5, 3, 2])
})
