import test from 'node:test'
import assert from 'node:assert/strict'
import { schedule, usable, durationLabel, localCutoff, timeRemaining } from '../src/calendar.ts'
const day = 86400n
test('all fills before the exclusive UTC cutoff mature on the selected leap day', () => {
  const s = schedule('2028-02-29', 3)!
  const start = BigInt(Date.parse('2028-02-26T00:00:00Z') / 1000)
  assert.equal(s.cutoff, start + day)
  for (const fill of [start, start + 1n, start + day - 1n]) {
    assert.ok(usable(s, 3, fill, 0n))
    assert.equal(new Date(Number(fill + 3n * day) * 1000).toISOString().slice(0, 10), s.due)
  }
  assert.ok(!usable(s, 3, s.cutoff, 0n))
  assert.ok(!usable(s, 3, start - 1n, 0n))
  assert.ok(!usable({ ...s, cutoff: s.cutoff + 1n }, 3, start, 0n))
})
test('a custom funding cutoff must leave time for terms to age', () => {
  const s = schedule('2027-03-15', 1, '14:30')!
  assert.equal(s.cutoff, BigInt(Date.parse('2027-03-14T14:30:00Z') / 1000))
  assert.ok(!usable(s, 1, s.cutoff - 30n, 30n))
  assert.ok(usable(s, 1, s.cutoff - 31n, 30n))
  assert.equal(schedule('2027-02-29', 1), undefined)
  assert.equal(schedule('2027-03-15', 1, '24:30'), undefined)
  assert.equal(schedule('2027-03-15', 366), undefined)
})

import { repaymentDays, reminder } from '../src/calendar.ts'
test('UTC calendar keeps individual deadlines and excludes closed or lending positions', () => {
  const l = { borrower: true, status: 0, id: 8, due: day + 2n }
  const days = repaymentDays([
    l,
    { ...l, id: 7, due: day },
    { ...l, id: 4, borrower: false },
    { ...l, id: 6, status: 1 },
  ])
  assert.deepEqual(
    days.map((d) => d.rows.map((x) => x.id)),
    [[7, 8]],
  )
  assert.match(reminder(8, l.due, 1n), /DTSTART:19700102T000002Z\r\n/)
})

test('date summary uses localized units and keeps the UTC cutoff separate from its local display', () => {
  assert.equal(durationLabel('en', 1), '1 day')
  assert.equal(durationLabel('en', 2), '2 days')
  assert.equal(durationLabel('de', 1, 'minute'), '1 Minute')
  assert.equal(timeRemaining('en', 7 * 3600), '7 hours')
  assert.equal(timeRemaining('en', 3601), '1 hour 1 minute')
  assert.equal(timeRemaining('en', 0.5), '1 minute')
  const selected = schedule('2026-12-30', 7, '19:00')!
  assert.equal(new Date(Number(selected.cutoff) * 1000).toISOString(), '2026-12-23T19:00:00.000Z')
  assert.ok(usable(selected, 7, selected.cutoff - 1n, 0n))
  assert.ok(!usable(selected, 7, selected.cutoff, 0n))
  assert.notEqual(localCutoff('en', selected.cutoff), localCutoff('ja', selected.cutoff))
})

test('a lender cutoff caps direct and shorter loans across UTC year end', () => {
  const offer = schedule('2027-01-02', 3)!
  const last = BigInt(Date.parse('2027-01-02T23:59:59Z') / 1000)
  assert.equal(offer.cutoff - 1n + 3n * day, last)
  assert.ok(offer.cutoff - 1n + day < last)
  assert.ok(!usable(offer, 3, offer.cutoff - 30n, 30n))
  assert.ok(!usable(offer, 3, offer.cutoff, 0n))
})
