import test from 'node:test'
import assert from 'node:assert/strict'
import {
  comparisonTerm,
  termSnapshot,
  postedSide,
  termChoices,
  timeBased,
  postedLenders,
  forTerm,
  shorterConsent,
} from '../src/termComparison.ts'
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

test('one time-based snapshot exposes changes without adding alternative dates', () => {
  const rows = [
    base,
    { ...base, days: 10, open: 20n },
    { ...base, days: 6, open: 50n },
    { ...base, days: 8, pro: false },
  ]
  assert.deepEqual(termChoices([base], 7), [6, 7, 8])
  assert.deepEqual(termChoices([], 0), [])
  assert.deepEqual(termChoices([], 365), [364, 365])
  assert.deepEqual(termChoices([], 1), [1, 2])
  assert.deepEqual(termChoices(rows, 0), [6, 7, 10])
  assert.deepEqual(termChoices(rows, 8), [7, 8, 10])
  assert.deepEqual(termChoices(rows, 1), [1, 6])
  assert.deepEqual(termChoices(rows, 365), [10, 365])
  assert.deepEqual(
    termChoices(rows, 7).map((d) => timeBased(rows, d).total),
    [80n, 30n, 20n],
  )
})

test('dated and fixed requests share one lender view and reprice no direct terms at midnight', () => {
  const now = Date.parse('2026-12-23T23:59:59Z') / 1000
  const request = { ...base, lender: false, minimumFill: 4n }
  const dated = { ...request, id: 2, days: 59, dueBy: now + 7 * 86400, expiry: now + 6 * 86400 }
  const orders = [
    request,
    dated,
    dated,
    base,
    { ...request, id: 3, network: 97 },
    { ...request, id: 4, minimumFill: 11n },
  ]
  const at = (t: number) => postedSide(orders, base.pair, t, false)
  assert.equal(timeBased(at(now), 6).total, 0n)
  assert.equal(timeBased(at(now + 1), 6).total, 10n)
  assert.equal(timeBased(at(now + 1), 7).total, 20n)
  assert.equal(timeBased(at(dated.expiry), 7).total, 10n)
  assert.equal(dated.days, 59)
  assert.deepEqual(postedSide(orders, base.pair, now, false, owner), [])
})

test('range overlap is per order and respects posted APR direction, minimum and missing data', () => {
  const draft = { amount: 10n, minimum: 4n, rate: 510 }
  const row = { ...base, minimumFill: 4n }
  const rows = [
    row,
    { ...row, open: 3n },
    { ...row, minimumFill: 11n, open: 15n },
    { ...row, rate: 511 },
    base,
  ]
  assert.equal(timeBased(rows, 7, draft).fits, 1)
  assert.equal(timeBased(rows, 7, draft).unchecked, 1)
  assert.equal(
    timeBased(
      rows.map((o) => ({ ...o, lender: false })),
      7,
      draft,
    ).fits,
    2,
  )
  assert.equal(timeBased([{ ...row, open: 5n }], 7, { ...draft, minimum: 10n }).fits, 0)
})

test('the ticket and book share registered amounts, without guessing a missing snapshot time', () => {
  const now = Date.UTC(2026, 11, 23)
  const draft = { amount: 12n, minimum: 3n, rate: 510 }
  const order = { ...base, minimumFill: 5n }
  const view = termSnapshot(
    [order, order, { ...order, id: 2, open: 12n }],
    base.pair,
    now,
    undefined,
    false,
    7,
    draft,
    now,
  )
  assert.equal(view.total, 22n)
  assert.equal(view.fits, 2)
  assert.equal(view.whole, 1)
  assert.equal(view.stamp, '2026-12-23 00:00:00 UTC')
  assert.equal(termSnapshot([], base.pair, now, undefined, false, 7, draft, 0).stamp, undefined)
})

test('explain one mismatch per order and keep incomplete orders separate', () => {
  const row = { ...base, minimumFill: 3n }
  for (const lender of [true, false]) {
    const rows = [
      row, { ...row, days: lender ? 6 : 8, rate: 0 }, { ...row, pro: false },
      { ...row, open: 3n }, { ...row, open: 21n, minimumFill: 20n },
      { ...row, rate: lender ? 511 : 509 }, base,
    ].map(o => ({ ...o, lender }))
    const stats = timeBased(rows, 7, { amount: 10n, minimum: 4n, rate: 510 })
    assert.deepEqual(stats.excluded, { termMismatch: 2, sizeMismatch: 2, rateMismatch: 1 })
    assert.equal(stats.unchecked, 1)
    assert.equal(stats.fits, 1)
    assert.equal(stats.whole, 1)
  }
})

test('smaller orders count once within size mismatches in either direction', () => {
  const now = Date.UTC(2026, 11, 23)
  for (const lend of [true, false]) {
    const row = { ...base, owner: '0x' + 'b'.repeat(40), lender: !lend, minimumFill: 1n, open: 9n }
    const orders = [
      row, row, { ...row, id: 2, open: 10n }, { ...row, id: 3, open: 4n },
      { ...row, id: 4, rate: lend ? 509 : 511 }, { ...row, id: 5, minimumFill: undefined },
      { ...row, id: 6, pro: false }, { ...row, id: 7, owner },
      { ...row, id: 8, open: 21n, minimumFill: 21n },
    ]
    const inspect = (minimum: bigint) => termSnapshot(orders, base.pair, now, owner, lend, 7,
      { amount: 20n, minimum, rate: 510 }, now)
    const initial = inspect(10n)
    assert.equal(initial.fits, 1)
    assert.equal(initial.excluded.sizeMismatch, 5)
    assert.equal(initial.smaller, 2)
    assert.equal(initial.largestSmaller, 9n)
    assert.equal(inspect(9n).largestSmaller, 4n)
    assert.equal(inspect(4n).smaller, 0)
    assert.equal(inspect(4n).fits, 3)
  }
})
