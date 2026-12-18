import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeReads, reconcileReads } from '../src/alertReads.ts'
import { deadline } from '../src/planning.ts'

const empty = decodeReads(null)
test('marking one or all acknowledges only existing alerts across pages', () => {
  const ids = Array.from({ length: 14 }, (_, i) => 'match' + i)
  const one = reconcileReads(empty, ids, 1, ['match1', 'match20'])
  assert.deepEqual(one.ids, ['match1'])
  const all = reconcileReads(one, ids, 2, ids)
  assert.deepEqual(new Set(all.ids), new Set(ids))
  assert.deepEqual(decodeReads(JSON.stringify(all)), all)
  assert.equal(reconcileReads(all, [...ids, 'match20'], 3).ids.length, 14)
})
test('an overdue, rescheduled or recurring alert is unread', () => {
  const key = (at: bigint, now: bigint) => '15-true-' + deadline(at, now) + '-' + at
  const due = key(60n, 30n)
  const read = reconcileReads(empty, [due, 'low'], 30, [due, 'low'])
  assert.deepEqual(reconcileReads(read, [key(60n, 60n), 'critical'], 60).ids, [])
  assert.deepEqual(reconcileReads(read, [key(90n, 40n)], 40).ids, [])
  const resolved = reconcileReads(read, [], 50)
  assert.deepEqual(reconcileReads(resolved, ['low'], 55).ids, [])
})
test('a missing feed or older wallet snapshot cannot drop newer match reads', () => {
  const read = { ids: ['match:15:58', 'low'], time: 60 }
  assert.deepEqual(reconcileReads(read, [], 61).ids, ['match:15:58'])
  assert.deepEqual(reconcileReads(read, [], 59), read)
})
test('an older feed in a tab with a newer block preserves a read match until expiry', () => {
  const id = 'match:15:58'
  const read = reconcileReads(empty, [id], 60, [id])
  const secondTab = reconcileReads(read, ['low'], 61, ['low'])
  assert.deepEqual(secondTab.ids, [id, 'low'])
  assert.deepEqual(reconcileReads(secondTab, [], 58 + 86399).ids, [id])
  assert.deepEqual(reconcileReads(secondTab, [], 58 + 86400).ids, [])
})
test('malformed storage defaults to unread', () => {
  for (const data of ['{', '{}', '{"time":1,"ids":[null]}', '[]']) assert.deepEqual(decodeReads(data), empty)
})
