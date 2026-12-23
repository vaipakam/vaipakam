import test from 'node:test'
import assert from 'node:assert/strict'
import { comparisonTerm, postedLenders, forTerm, shorterConsent } from '../src/termComparison.ts'
import type { Quote } from '../src/model.ts'

const owner = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const base: Quote = {
  pair: 'a-b',
  id: 1,
  lender: true,
  owner,
  filled: false,
  open: 10n,
  direct: 10n,
  collateral: 1n,
  rate: 510,
  days: 7,
  expiry: 0,
  pro: true,
  partial: true,
}

test('a UTC date stays constant across the local day and loses one day at midnight', () => {
  const now = Date.parse('2026-12-23T23:59:59Z') / 1000
  const t = comparisonTerm('2026-12-30', now, 7)!
  assert.equal(t.termDays, 7)
  // The book can still hold yesterday's capacity while the comparison clock crosses midnight.
  assert.equal(comparisonTerm('2026-12-30', now + 1, 7), undefined)
  assert.equal(t.changesAt, BigInt(now + 1))
  assert.equal(comparisonTerm('2026-12-30', now + 1, 6)?.termDays, 6)
  assert.equal(comparisonTerm('2026-12-24', now, 1)?.termDays, 1)
  assert.equal(comparisonTerm('2026-12-24', now + 1, 0), undefined)
  assert.equal(comparisonTerm('2027-02-29', now, 1), undefined)
})

test('one snapshot excludes own, duplicate, expired and other-market offers and uses remaining amounts', () => {
  const rows = postedLenders(
    [
      base,
      base,
      { ...base, id: 2, expiry: 90 },
      { ...base, id: 3, pair: 'b-c' },
      { ...base, id: 4, network: 97 },
      { ...base, id: 5, lender: false },
      { ...base, id: 6, filled: true, open: 2n },
    ],
    base.pair,
    90,
  )
  assert.deepEqual(
    rows.map((o) => o.id),
    [1, 6],
  )
  assert.equal(forTerm(rows, 7, new Map()).exact, 12n)
  assert.equal(postedLenders(rows, base.pair, 90, owner.toUpperCase()).length, 0)
})

test('changing the term moves only eligible amounts, with full-term consent independent of pro-rata', () => {
  const rows = [
    base,
    { ...base, id: 2, days: 9 },
    { ...base, id: 3, pro: false },
    { ...base, id: 4, pro: false, days: 8 },
  ]
  assert.deepEqual(forTerm(rows, 7, new Map()), {
    exact: 10n,
    shorter: 10n,
    full: 10n,
    flexible: 0n,
    unknown: 1,
  })
  assert.deepEqual(
    forTerm(
      rows,
      6,
      new Map([
        [3, false],
        [4, true],
      ]),
    ),
    { exact: 0n, shorter: 20n, full: 0n, flexible: 10n, unknown: 0 },
  )
  assert.equal(forTerm(rows, 9, new Map([[4, true]])).flexible, 0n)
})

test('only a matching live lender detail can confirm the shorter-term flag', () => {
  const q = { ...base, pro: false }
  const o: Parameters<typeof shorterConsent>[1] = {
    id: 1n,
    creator: owner,
    lendingAsset: '0xaa',
    collateralAsset: '0xbb',
    offerType: 0,
    accepted: false,
    durationDays: 7n,
    useFullTermInterest: true,
    amountMax: 12n,
    amountFilled: 2n,
    dueBy: 0n,
    lifecycleFlex: 4,
    expiresAt: 0n,
  }
  const check = (change: Partial<typeof o>) => shorterConsent(q, { ...o, ...change }, '0xaa', '0xbb', 55n)
  assert.equal(check({}), true)
  assert.equal(check({ lifecycleFlex: 2 }), false)
  assert.equal(check({ amountFilled: 3n }), undefined)
  assert.equal(check({ id: 2n }), undefined)
  assert.equal(check({ accepted: true }), undefined)
  assert.equal(check({ lifecycleFlex: undefined }), undefined)
})
