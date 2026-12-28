import test from 'node:test'
import assert from 'node:assert/strict'
import { priceWait, matches, deadline, health, openingLimit, openSlot, ruleCapacity } from '../src/planning.ts'
const base = {
  id: 1,
  pair: 'mWETH-tLIQ',
  owner: 'abc',
  lender: true,
  filled: false,
  open: 5n,
  direct: 5n,
  collateral: 10n,
  pro: true,
  partial: true,
  rate: 300,
  days: 30,
  expiry: 50,
}
const prefs = { lend: false, pair: base.pair, account: 'DEF', amount: 5n, collateral: 10n, apr: 400, days: 30 }
test('borrowers get exact amounts and enough time, cheaper first', () => {
  const rows = [
    base,
    { ...base, id: 2, days: 45, rate: 250 },
    ...[
      { expiry: 10 },
      { days: 29 },
      { collateral: 11n },
      { rate: 401 },
      { direct: 4n },
      { filled: true },
      { owner: 'def' },
      { partial: false },
      { pro: false },
      { pair: 'different' },
    ].map((x) => ({ ...base, ...x, id: 3 })),
  ]
  assert.deepEqual(
    matches(rows, prefs, 10).map((x) => x.id),
    [2, 1],
  )
})
test('lenders get only requests inside their limits, higher returns first', () => {
  const o = { ...base, lender: false }
  const rows = [
    o,
    { ...o, id: 2, days: 15, rate: 500, direct: 3n },
    ...[{ days: 31 }, { collateral: 9n }, { rate: 299 }, { direct: 6n, open: 6n }].map((x) => ({ ...o, ...x, id: 3 })),
  ]
  assert.deepEqual(
    matches(rows, { ...prefs, lend: true, apr: 300 }, 10).map((x) => x.id),
    [2, 1],
  )
})
test('a health read failure cannot signal safety', () => {
  assert.equal(health(), 'Health unavailable')
  assert.equal(health(10n ** 18n - 1n), 'Liquidation risk')
  assert.equal(health(10n ** 18n), 'Low buffer')
  assert.equal(health(12n * 10n ** 17n), 'Above alert level')
})
test('deadline alerts follow block time and include the three-day boundary', () => {
  assert.equal(deadline(0n, 100n), 'Deadline unavailable')
  assert.equal(deadline(100n, 100n), 'Due now or overdue')
  assert.equal(deadline(100n + 3n * 86400n, 100n), 'Due within 3 days')
  assert.equal(deadline(101n + 3n * 86400n, 100n), '')
})
test('shared rules use only open slots', () => {
  assert.equal(openSlot([0, 1, 3]), 2)
  assert.equal(openSlot([0, 1, 2, 3, 4, 5, 6, 7]), undefined)
})
test('opening limits reflect the tighter health or exposure ceiling', () => {
  const tier = [8000n, 8500n, 9000n],
    min = 15n * 10n ** 17n
  assert.equal(openingLimit(6000n, 1, tier, false, min), 5333)
  assert.equal(openingLimit(4500n, 1, tier, false, min), 4500)
  assert.equal(openingLimit(6000n, 1, tier, true, min), 6000)
  assert.equal(openingLimit(6000n, 0, tier, true, min), 0)
})

import { outstanding, upcoming, ownerRoute } from '../src/planning.ts'
test('fallback remains debt until settlement', () => {
  assert.deepEqual([0, 1, 2, 3, 4].filter(outstanding), [0, 4])
})
test('keep known deadlines even if one view failed', () => {
  assert.equal(upcoming({ checkpoint: 30n }), 30n)
  assert.equal(upcoming({ checkpoint: 0n, due: 60n }), 60n)
  assert.equal(upcoming({ due: 60n }), 60n)
  assert.equal(upcoming({ checkpoint: 90n, due: 60n }), 60n)
})
test('protected payout queues unless full or locked', () => {
  assert.equal(ownerRoute(true, false, 15), 'queue')
  assert.equal(ownerRoute(true, false, 16), 'vault')
  assert.equal(ownerRoute(true, true, 0), 'vault')
  assert.equal(ownerRoute(false, false, 0), 'wallet')
})
import { stopNotice } from '../src/planning.ts'
test('collateral stops name the asset and missing records are never treated as clear', () => {
  assert.match(stopNotice('tLIQ', true), /tLIQ.*stopped until/)
  assert.match(stopNotice('mUSDC', undefined), /unavailable for mUSDC/)
  assert.equal(stopNotice('tLIQ', false), '')
})

import { depth, settlementDates, termDays, utcDate } from '../src/planning.ts'

test('one calendar of distinct UTC dates includes leap day and skips expired stops', () => {
  const now = Date.parse('2028-02-15T23:59:59Z')
  const stops = settlementDates(now)
  assert.equal(stops[0].date, '2028-02-20')
  assert.equal(stops[1].date, '2028-02-29')
  assert.equal(stops.filter((s) => s.date === '2028-12-31').length, 1)
  assert.equal(stops.find((s) => s.date === '2028-06-30')?.label, 'Half-year')
  assert.equal(termDays('2028-02-29', now), 14)
  assert.equal(termDays('', now), 0)
  for (const date of ['2028-02-30', '2028-02-15', utcDate(now, 366)]) assert.ok(Number.isNaN(termDays(date, now)))
  assert.equal(termDays(utcDate(now, 365), now), 365)
  assert.ok(stops.every((s, i) => termDays(s.date, now) > 0 && (!i || stops[i - 1].date < s.date)))
})

test('depth combines compatible terms only, using full direct amounts at each rate', () => {
  const posted = Array.from({ length: 600 }, (_, i) => ({
    ...base,
    id: i + 1,
    days: (i % 3) + 29,
    open: 10n,
    rate: i % 2 ? 400 : 300,
  }))
  const requests = posted.map((o) => ({ ...o, id: o.id + 600, lender: false }))
  const rows = [...posted, ...requests, { ...base, owner: 'def' }, { ...base, partial: false }]
  const borrow = depth(rows, base.pair, false, 30, 10, 'DEF')
  assert.deepEqual(
    borrow.map((l) => [l.rate, l.total]),
    [
      [300, 1000n],
      [400, 1000n],
    ],
  )
  assert.ok(borrow.every((l) => l.orders.every((o) => o.days >= 30 && o.lender)))
  const lend = depth(rows, base.pair, true, 30, 10)
  assert.deepEqual(
    lend.map((l) => [l.rate, l.total]),
    [
      [400, 1000n],
      [300, 1000n],
    ],
  )
  assert.ok(lend.every((l) => l.orders.every((o) => o.days <= 30 && !o.lender)))
  assert.equal(depth(rows, base.pair, true, 0, 10)[0].orders.length, 300)
  assert.equal(depth(rows, base.pair, true, 30, 50).length, 0)
})

test('only the next Sunday, mid-month and month-end plus distinct quarterly dates appear', () => {
  const dates = (now: string) => settlementDates(Date.parse(now)).map((s) => s.date)
  assert.deepEqual(dates('2026-12-18'), [
    '2026-12-20',
    '2026-12-31',
    '2027-01-15',
    '2027-03-31',
    '2027-06-30',
    '2027-09-30',
  ])
  assert.deepEqual(dates('2027-01-01'), [
    '2027-01-03',
    '2027-01-15',
    '2027-01-31',
    '2027-03-31',
    '2027-06-30',
    '2027-09-30',
    '2027-12-31',
  ])
})

test('Sunday is strictly in the future and does not repeat a milestone', () => {
  const weekend = settlementDates(Date.parse('2026-12-20T00:00:00Z'))
  assert.deepEqual(weekend[0], { date: '2026-12-27', label: 'Weekend' })
  const same = settlementDates(Date.parse('2027-01-30T23:58:00Z'))
  assert.deepEqual(same[0], { date: '2027-01-31', label: 'Month-end' })
  assert.equal(same.filter((s) => s.date === '2027-01-31').length, 1)
})

import { lendingWindow } from '../src/planning.ts'
test('a missing or expired date cannot turn on continuous lending', () => {
  const now = Date.parse('2027-01-01T16:00Z')
  for (const bad of ['', '2027-01-01', '2026-12-31', '2027-02-30'])
    assert.equal(lendingWindow(false, bad, '5', now), undefined)
  const until = BigInt(Date.parse('2027-01-15T23:59:59Z') / 1000)
  assert.deepEqual(lendingWindow(false, '2027-01-15', '', now), { continuous: false, days: 14, until })
  assert.deepEqual(lendingWindow(false, '2027-01-15', '7', now), { continuous: false, days: 7, until })
  assert.equal(lendingWindow(false, '2027-01-15', '15', now), undefined)
  for (const bad of ['', '0', '-1', '1.2', '1e2', '366']) assert.equal(lendingWindow(true, '', bad, now), undefined)
  assert.deepEqual(lendingWindow(true, '', '365', now), { continuous: true, days: 365, until: 0n })
})

import { exclusion } from '../src/planning.ts'
test('the first mismatch explains the same filters as the order list', () => {
  assert.equal(exclusion(base, prefs, 10), undefined)
  assert.equal(exclusion({ ...base, days: 29, rate: 999 }, prefs, 10), 'Term too short')
  assert.equal(exclusion({ ...base, rate: 401 }, prefs, 10), 'Above your maximum APR')
  assert.equal(exclusion({ ...base, collateral: 11n }, prefs, 10), 'Requires more collateral')
  assert.equal(exclusion({ ...base, owner: 'def' }, prefs, 10), 'Your own order')
})

import { alternatives } from '../src/planning.ts'
test('date alternatives group smaller offers, exclude own and expired liquidity', () => {
  const rows = [base, { ...base, id: 2, rate: 250 }, { ...base, id: 3, days: 29 }, { ...base, id: 4, owner: 'def' }]
  assert.deepEqual(alternatives(rows, { ...prefs, amount: 20n }, 10), [
    { days: 30, total: 10n, best: 250 },
    { days: 29, total: 5n, best: 300 },
  ])
  assert.deepEqual(alternatives(rows, prefs, 50), [])
})

import { smallerLoan } from '../src/planning.ts'
test('closest smaller loan respects all non-size constraints and prefers cheaper ties', () => {
  const q = { ...prefs, amount: 13n }
  const next = { ...base, direct: 12n, open: 12n }
  const bad = [
    { owner: 'def' },
    { expiry: 10 },
    { rate: 401 },
    { collateral: 11n },
    { days: 29 },
    { partial: false },
    { pro: false },
    { lender: false },
    { pair: 'other' },
    { filled: true },
  ]
  const invalid = bad.map((x) => ({ ...next, ...x }))
  assert.equal(smallerLoan(invalid, q, 10), undefined)
  assert.equal(smallerLoan([base, ...invalid, next, { ...next, id: 7, rate: 280 }], q, 10)?.id, 7)
  assert.equal(smallerLoan([next], prefs, 10), undefined)
  assert.equal(smallerLoan([next], { ...q, lend: true }, 10), undefined)
  assert.equal(matches([next], q, 10).length, 0)
})

test('Auto-lend shares the closing day limit across collateral and counts expired rules only for slots', () => {
  const day = 86400n
  const rules = [0n, 1n, 2n, 2n, 3n].map((d) => ({ lendUntil: d * day }))
  const check = (until: bigint) => ruleCapacity(rules, day, [6n, 2n], until)
  assert.deepEqual(check(4n * day).dates, ['1970-01-03', '1970-01-04'])
  assert.equal(check(4n * day).blocked, true)
  assert.equal(check(4n * day - 1n).blocked, false)
  assert.equal(check(0n).blocked, false)
  assert.equal(ruleCapacity(rules, day, [5n, 2n], 0n).blocked, true)
  assert.equal(ruleCapacity(rules, day, undefined, 4n * day).blocked, false)
})

test('Auto-lend distinguishes missing price hours from a failed read or unusable record', () => {
  const wait = (...rows: (bigint | undefined)[]) => priceWait(24n, 'USD', 'ETH', rows)
  const next = wait(1n, 1n, 0n, 1n, 1n, 0n)
  assert.match(next, /USD and ETH at 1970-01-01 22:00 UTC/)
  assert.match(next, /Both assets have records for the current hour.*1970-01-02 01:00 UTC/)
  const later = wait(1n, 0n, 1n, 0n, 1n, 1n)
  assert.match(later, /Missing USD at 1970-01-01 23:00 UTC.*still needs.*1970-01-02 02:00 UTC/)
  assert.match(wait(1n, 1n, 1n, 1n, 1n, 1n), /cannot use/)
  assert.match(wait(), /Waiting for usable/)
  assert.match(wait(1n, 1n, undefined, 1n, 1n, 0n), /Waiting for usable/)
})

import { directSearch } from '../src/planning.ts'
import { differenceLabels, matchLabels, matchText, preferenceNotes } from '../src/matchText.ts'
import { languages } from '../src/language.ts'
import { allocate } from '../src/routing.ts'

test('direct search counts one difference per opposite order without discarding combined legs', () => {
  const rows = [
    base, {...base, id:2, direct:3n}, {...base, id:3, direct:2n},
    {...base, id:4, days:20, rate:900}, {...base, id:5, lender:false}, {...base, id:6, pair:'other'},
  ]
  const q = {...prefs, collateral:20n}
  const {list, reasons, skipped, checked} = directSearch(rows, q,10)
  assert.deepEqual(list,matches(rows,q,10))
  assert.equal(checked,4)
  assert.equal(skipped,3)
  assert.deepEqual([...reasons],[['Different loan amount',2],['Term too short',1]])
  const smaller = rows.slice(1)
  assert.equal(directSearch(smaller,q,10).list.length,0)
  assert.equal(allocate(smaller,q,10,[0n,0n,0n])?.orders.length,2)
  const lender = directSearch(rows,{...q,lend:true,apr:301},10)
  assert.equal(lender.checked,1)
  assert.equal(lender.reasons.get('Below your minimum APR'),1)
  assert.equal(directSearch([],q,10).checked,0)
})
test('direct differences and ranking explanations are available in every display language', () => {
  for (const language of languages) {
    const msg=matchText(language)
    for (const row of Object.values(matchLabels)) assert.ok(row[language].trim())
    assert.equal(new Set(Object.values(preferenceNotes).map(msg)).size,3)
    assert.equal(new Set(Object.values(differenceLabels).map(msg)).size,11)
    assert.notEqual(msg('none'),msg('missing'))
    assert.notEqual(msg('noFees'),msg('noRoute'))
  }
})

test('one Auto-lend date can serve later shorter requests without adding another date slot', () => {
  const date = '2027-01-05'
  const first = lendingWindow(false, date, '', Date.parse('2027-01-01T12:00Z'))!
  const later = lendingWindow(false, date, '', Date.parse('2027-01-04T23:59:59Z'))!
  assert.equal(first.days, 4)
  assert.equal(later.days, 1)
  assert.equal(first.until, later.until)
  const rules = [{lendUntil:first.until}, {lendUntil:first.until - 5n}]
  const room = ruleCapacity(rules, first.until - 86400n, [8n,1n], later.until)
  assert.deepEqual(room.dates,[date])
  assert.equal(room.blocked, false)
  assert.equal(lendingWindow(false, date, '', Date.parse('2027-01-05T00:00Z')), undefined)
})
