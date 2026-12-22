import test from 'node:test'
import assert from 'node:assert/strict'
import { accountNotices } from '../src/accountNotices.ts'

const address = '0x' + 'a'.repeat(40)
const newAddr = '0x9011' + '1'.repeat(32) + '1ddd'
const row = { id: 1, kind: 'protection_changed', createdAt: 123, blockNumber: 17,
  data: { role: 3, step: 'protection_role', newAddr } }
const page = { address, chainId: 84532, notifications: [row], nextBefore: null }
const read = (data: unknown) => accountNotices(data, address, 84532)

test('account control history validates wallet, chain and role data', () => {
  assert.deepEqual(read(page).rows, [{ id: 1, control: true, recovery: true, at: 123000, block: 17, detail: 'Recovery address update · 0x9011…1ddd' }])
  assert.throws(() => read({ ...page, address: newAddr }))
  assert.throws(() => read({ ...page, chainId: 97 }))
  assert.throws(() => read({ ...page, notifications: null }))
  const change = (data: unknown) => read({ ...page, notifications: [{ ...row, data }] }).rows[0].detail
  assert.equal(change({ ...row.data, oldAddr: address }), 'Recovery address update · 0xaaaa…aaaa → 0x9011…1ddd')
  assert.equal(change({ ...row.data, oldAddr: address, newAddr: undefined }), 'Recovery address update · 0xaaaa…aaaa')
  assert.match(change({ ...row.data, role: 1, oldAddr: address }), /changed from/)
  assert.match(change({ ...row.data, role: 1, oldAddr: address, newAddr: undefined }), /removed/)
  for (const data of [null, { ...row.data, role: 9 }, { ...row.data, oldAddr: 'broken' }, { ...row.data, newAddr: 'x' }])
    assert.equal(change(data), 'Change details unavailable')
})

test('separate access records from loan notifications and keep sample limits visible', () => {
  const result = read({ ...page, nextBefore: '123', notifications: [
    row, row, {kind:'loan_matched'}, {kind:'protection_lowered', id:2, data:{step:'protected_mode_off'}},
  ] })
  assert.equal(result.more, true)
  assert.equal(result.rows.length, 2)
  assert.equal(result.rows[1].detail, 'Protected mode switched off')
  assert.equal(result.rows[1].at, undefined)
})

test('pair and tier records show the original start time without inferring activation', () => {
  for (const step of ['asset_access_raised', 'illiquid_pair_consent']) {
    const notice = (usableFrom: unknown) => read({ ...page, notifications: [
      { id: 2, kind: 'protection_lowered', data: { step, usableFrom } },
    ] }).rows[0].detail
    assert.match(notice(1797406678), /Recorded start time .*2026/)
    assert.doesNotMatch(notice(1797406678), /increased|active now/i)
    assert.match(notice(0), /No delay recorded/)
    for (const v of [undefined, -1, '1', Number.MAX_SAFE_INTEGER]) assert.match(notice(v), /Start time unavailable/)
  }
})
