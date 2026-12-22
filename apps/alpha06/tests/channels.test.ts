import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validFields, configured, agent, answer, events, markerChoice } from '../src/channels.ts'
import { draftAmount } from '../src/ltv.ts'

test('alert controls require explicit opt-in, trusted endpoint and supported testnet', () => {
  for (const id of [84532, 97, 421614]) assert.equal(configured('true', agent, id), true)
  for (const flag of [undefined, 'false', true, '1']) assert.equal(configured(flag, agent, 97), false)
  assert.equal(configured('true', agent + '.example', 97), false)
  assert.equal(configured('true', agent, 1), false)
})
test('link, status, pending changes and phrase scope are never inferred from transport success', () => {
  const link = 'https://t.me/VaipakamBot?start=abc'
  assert.equal(answer('link', 97, { ok: true, bot_url: link, code: 'abc' }).link, link)
  for (const bot_url of [link.replace('VaipakamBot', 'VaipakamLabsBot'), link.replace('VaipakamBot', 'OtherBot'), link + 'x', link + '&a=x', link.replace('me/', 'me.example/'), undefined])
    assert.throws(() => answer('link', 97, { ok: true, bot_url, code: 'abc' }))
  const status = { ok: true, chain_id: 97, linked: true, pending: { kind: 'replace', effective_at: null } }
  assert.match(answer('status', 97, status).text, /replacement.*unknown/)
  assert.throws(() => answer('status', 84532, status))
  assert.throws(() => answer('status', 97, { ...status, linked: false }))
  assert.match(
    answer('unlink', 97, { ok: true, scope: 'wallet', pending: [{ chain_id: 97, effective_at: 1722222222 }] }).text,
    /all networks.*97/,
  )
  assert.match(answer('set', 97, { ok: true, scope: 'network' }).text, /this network/)
  assert.match(answer('test', 97, { ok: true }).text, /unconfirmed/)
  assert.throws(() => answer('test', 97, {}))
})
test('event history uses known labels and ignores repeated or malformed records', () => {
  const row = { kind: 'loan_matched', id: 5, createdAt: 1234 }
  assert.deepEqual(events([row, row, { ...row, id: 6, kind: 'other' }, { ...row, createdAt: null, id: 7 }]), [
    { label: 'Loan opened', id: 5, at: 1234000 },
  ])
})
test('draft LTV rounds collateral up and principal down and refuses unavailable bounds', () => {
  assert.equal(draftAmount(true, 3000n, 5000n, 10n, 100n), 17n)
  assert.equal(draftAmount(false, 3000n, 5000n, 10n, 101n), 60n)
  for (const target of [0n, 5001n]) assert.equal(draftAmount(false, target, 5000n, 10n, 100n), undefined)
  assert.equal(draftAmount(false, 3000n, 5000n, 10n, (1n << 256n) - 1n), undefined)
})
test('a marker choice is an id on the shared list or none, never another value (#4888)', () => {
  const ids = [1, 2, 3, 16]
  assert.equal(markerChoice('2', ids), 2)
  assert.equal(markerChoice('16', ids), 16)
  for (const v of ['0', '', '17', '-1', '2.0', '02', ' 2', '1e1', 'fox']) assert.equal(markerChoice(v, ids), 0, v)
})

test('service readiness rejects malformed field lists before showing controls', () => {
  assert.ok(validFields({fields:['vault-outflow']}))
  for (const value of [null, {}, {fields:[null]}, {fields:'unknown'}]) assert.equal(validFields(value), false)
})

test('an issued code without a bot URL stays private and does not confirm linking', () => {
  const code = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const result = answer('link', 84532, { ok: true, bot_url: null, code })
  assert.equal(result.link, undefined)
  assert.match(result.text, /did not provide a bot link/)
  assert.ok(!JSON.stringify(result).includes(code))
  assert.throws(() => answer('link', 84532, { ok: false, bot_url: null, code }))
})
