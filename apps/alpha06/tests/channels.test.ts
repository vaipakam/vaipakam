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
  const code = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const link = 'https://t.me/VaipakamBot?start=' + code
  assert.equal(answer('link', 97, { ok: true, bot_url: link, code }).link, link)
  for (const bot_url of [link.replace('VaipakamBot', 'VaipakamLabsBot'), link.replace('VaipakamBot', 'OtherBot'), link + 'x', link + '&a=x', link.replace('me/', 'me.example/'), undefined])
    assert.throws(() => answer('link', 97, { ok: true, bot_url, code }))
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

test('only a valid testnet handshake with a null URL can use the pinned bot fallback', () => {
  const code = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const valid = { ok: true, bot_url: null, code }
  for (const id of [84532, 97, 421614]) {
    const result = answer('link', id, valid)
    assert.equal(result.link, 'https://t.me/VaipakamBot?start=' + code)
    assert.match(result.text, /Link pending/)
    assert.ok(!result.text.includes(code))
  }
  for (const invalid of [undefined, null, '0'.repeat(24), code + 'A', code.slice(1), code + '&x=1'])
    assert.equal(answer('link', 84532, { ...valid, code: invalid }).link, undefined)
  assert.equal(answer('link', 1, valid).link, undefined)
  assert.throws(() => answer('link', 84532, { ...valid, ok: false }))
  assert.throws(() => answer('link', 84532, { ...valid, bot_url: 'https://t.me/VaipakamBot?start='+'A'.repeat(24) }))
})

import { alertChange, preferenceFields, vaultAvailability } from '../src/alertPreferences.ts'

test('alert edits preserve omitted settings, including explicit false and the protected default', () => {
  assert.deepEqual(preferenceFields(alertChange([], 'unchanged', 'unchanged')!), {})
  assert.deepEqual(preferenceFields(alertChange([], 'off', 'unchanged')!), {notify_maturity_approaching: false})
  assert.deepEqual(preferenceFields(alertChange([], 'unchanged', 'off')!), {notify_vault_outflow: false})
  assert.deepEqual(preferenceFields(alertChange([], 'on', 'default')!), {notify_maturity_approaching: true, notify_vault_outflow: null})
  assert.deepEqual(preferenceFields(alertChange(['2.0','1.5','1.01'], 'unchanged', 'on')!), {
    warn_hf: 2, alert_hf: 1.5, critical_hf: 1.01, notify_vault_outflow: true,
  })
})
test('invalid or partial health levels block the entire edit', () => {
  for (const levels of [['2','',''], ['1.5','1.5','1.1'], ['3','2','1'], ['3','2','1.9999999999999999999'],
    ['3','2','1.0000000000000001'], ['1e3','2','1.1'], ['Infinity','2','1.1'], ['2','1.5','1.6']])
    assert.equal(alertChange(levels, 'on', 'default'), undefined)
})
test('vault sending status is separate from storage support', () => {
  const fields = ['vault-outflow']
  assert.equal(vaultAvailability({fields: []}), 'absent')
  assert.equal(vaultAvailability({fields}), 'unknown')
  assert.equal(vaultAvailability({fields, sending: {'vault-outflow': false}}), 'disabled')
  assert.equal(vaultAvailability({fields, sending: {'vault-outflow': true}}), 'enabled')
})
