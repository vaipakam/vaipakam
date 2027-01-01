import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validFields, configured, agent, answer, events, markerChoice } from '../src/channels.ts'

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

import {
  draftLtvLabel,
  draftMetrics,
  scale,
  orderLower,
  openingRange,
  afterFall,
  targetAmount,
  positionAmount,
  positionEstimate,
  thresholdPrice,
  openingHealth,
} from '../src/ltv.ts'
const feeds = { debt: [100000000n, 8], pledge: [2000n * scale, 18] } as const
test('the slider minimum is conditional on order size, not a protocol minimum LTV', () => {
  assert.equal(orderLower(feeds, 0n, scale), 1n)
  assert.equal(orderLower(feeds, 10n * scale, scale), 50n)
  assert.equal(orderLower(feeds, 10n * scale + 1n, scale), 51n)
  assert.equal(openingRange(7500n, 8000, false, (125n * scale) / 100n)?.upper, 6400n)
  assert.equal(openingRange(7000n, 8000, true, 0n)?.upper, 7000n)
  assert.equal(openingRange(7000n, 0, true, 0n), undefined)
  assert.equal(openingRange(0n, 8000, true, 0n)?.upper, 0n)
  assert.equal(openingRange(7000n, 8000, false, 0n), undefined)
})
test('the LTV target rounds debt down and collateral up for independent feed scales', () => {
  const p = { debt: [33n, 1], pledge: [71n, 1] } as const
  for (const bps of [1n, 2312n, 5000n, 9999n]) {
    const a = targetAmount(p, false, scale, bps)!
    const c = targetAmount(p, true, scale, bps)!
    const fits = (x: bigint, y: bigint) => {
      const m = draftMetrics(p, x, y, 8000)!
      return m.debt * 10000n <= m.value * bps
    }
    assert.ok(fits(a, scale) && !fits(a + 1n, scale))
    assert.ok(fits(scale, c) && !fits(scale, c - 1n))
  }
  for (const bps of [0n, 10001n]) assert.equal(targetAmount(p, true, scale, bps), undefined)
  assert.equal(targetAmount({ ...p, debt: [0n, 1] }, false, scale, 5000n), undefined)
  assert.equal(draftMetrics(p, scale, 0n, 8000), undefined)
})
test('each opening health uses its own rounded debt and collateral value', async () => {
  assert.equal(
    await openingHealth(async (_, asset) => (asset === 'c' ? 2000n : 1000n), 'a', 1n, 'c', 1n, 8000),
    (16n * scale) / 10n,
  )
  assert.equal(
    await openingHealth(
      async () => {
        throw Error()
      },
      'a',
      1n,
      'c',
      1n,
      8000,
    ),
    undefined,
  )
  assert.equal(thresholdPrice(1000n * scale, scale, 8000), 1250n * scale)
  assert.equal(afterFall(feeds, 1000n * scale, scale, 8000, 20)?.hf, (128n * scale) / 100n)
  assert.equal(afterFall(feeds, 1200n * scale, scale, 8000, 30)!.hf < scale, true)
})
test('health edits never convert partial repayment into full repayment', () => {
  for (const adding of [false, true]) {
    const n = positionAmount(adding, scale, 100n, (15n * scale) / 10n)!
    assert.equal(n, adding ? 50n : 34n)
    assert.ok(positionEstimate(adding, scale, 100n, n)! >= (15n * scale) / 10n)
    assert.equal(positionAmount(adding, scale, 100n, scale), undefined)
  }
  assert.equal(positionAmount(false, scale, 1n, 2n * scale), undefined)
})

import { riskBand } from '../src/ltv.ts'
test('the warning band is ten percentage points and over-cap drafts stay visible', () => {
  assert.equal(riskBand(undefined, 6000), 'empty')
  assert.equal(riskBand(4999, 6000), 'below')
  assert.equal(riskBand(5000, 6000), 'near')
  assert.equal(riskBand(6000, 6000), 'near')
  assert.equal(riskBand(6001, 6000), 'over')
  assert.equal(riskBand(11000, 6000), 'over')
  assert.equal(riskBand(100, 500), 'near')
  const m = draftMetrics(feeds, 1200n * scale + 1n, scale, 9000)!
  assert.equal(draftLtvLabel(m.target), '60.01%')
  for (const delta of [-1n, 0n]) {
    const edge = draftMetrics(feeds, 1200n * scale + delta, scale, 9000)!
    assert.equal(draftLtvLabel(edge.target), '60.00%')
    assert.equal(riskBand(Number(edge.target), 6000), 'near')
  }
  assert.equal(draftLtvLabel(draftMetrics(feeds, 1n, scale, 9000)!.target), '0.01%')
  assert.equal(draftLtvLabel(10000000000000000001n), '100000000000000000.01%')
  assert.equal(riskBand(Number(m.target), 6000), 'over')
})

test('an opening at the cap also satisfies the separately rounded health floor', () => {
  const p = { debt: [1n, 0], pledge: [1n, 0] } as const
  const bounds = { line: 9000, required: (15n * scale) / 10n }
  assert.equal(targetAmount(p, true, 1n, 6000n, bounds), 3n)
  assert.equal(targetAmount(p, false, 2n, 6000n, bounds), undefined)
  assert.equal(targetAmount(p, false, 3n, 6000n, bounds), 1n)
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

import { preferenceResult } from '../src/alertPreferences.ts'

test('preference saves require a matching service response and distinguish refusals from a lost reply', () => {
  assert.equal(preferenceResult(200, {ok:true}), 'saved')
  assert.equal(preferenceResult(200, {ok:true,push:'unchanged'}), 'saved')
  for (const [code,error,expected] of [
    [400,'invalid-json','invalid'], [400,'invalid-payload','invalid'], [413,'body-too-large','invalid'],
    [400,'chain-not-configured','network'], [400,'verification_failed','expired'],
    [401,'signature-required','signature'], [401,'verification_failed','signature'],
    [409,'request-superseded','superseded'], [409,'request-already-used','repeat'],
    [409,'push-unavailable','push'], [429,'rate-limited','limited'], [429,'verification_failed','limited'],
    [503,'verification-unavailable','unverified'], [503,'order-unavailable','unavailable'],
    [503,'outflow-unavailable','unavailable'], [503,'optout-unavailable','unavailable'],
    [503,'rate-limit-binding-missing','unavailable'], [503,'rate-limit-unavailable','unavailable'],
  ] as const) {
    assert.equal(preferenceResult(code, {error,reason:'not display copy'}),expected)
    assert.equal(preferenceResult(502,{error}), 'unknown')
    assert.equal(preferenceResult(code,{ok:true,error}), 'unknown')
  }
  for (const body of [undefined,null,[],{},'OK',{ok:'true'},{ok:true,error:'oops'}]) {
    assert.equal(preferenceResult(200,body),'unknown')
  }
  assert.equal(preferenceResult(202,{ok:true}),'unknown')
  assert.equal(preferenceResult(409,{error:['request-superseded']}),'unknown')
  assert.equal(preferenceResult(503,{error:'unexpected'}),'unknown')
})

test('a protected save reports all pending changes, including earlier ones, separately from applied fields', () => {
  const mixed = {ok:true, saved:['health-levels','due-date-reminders'], waiting:{
    fields:['health-levels','push','vault-outflow-default'], effective_at:1900000000,
  }}
  assert.deepEqual(preferenceResult(200,mixed), {
    pending:['health-levels','push','vault-outflow-default'], effectiveAt:1900000000, applied:['due-date-reminders'],
  })
  assert.deepEqual(preferenceResult(200,{ok:true,waiting:{fields:['vault-outflow'],effective_at:null}}),
    {pending:['vault-outflow'],effectiveAt:null,applied:[]})
  assert.equal(preferenceResult(200,{ok:true,waiting:null}), 'saved')
  for (const waiting of [false, {}, {fields:[]}, {fields:['unexpected']}, {fields:['push'],effective_at:1e14}]) {
    assert.equal(preferenceResult(200,{ok:true,waiting}), 'unknown')
  }
  assert.equal(preferenceResult(503,{error:'protection-unknown'}),'protection')
  assert.equal(preferenceResult(500,{error:'protection-unknown'}),'unknown')
})

import { preferenceLabels } from '../src/preferenceLabels.ts'

test('all alert editor labels and receipt fragments have a translation in each supported language', () => {
  for (const [en, row] of Object.entries(preferenceLabels)) {
    assert.equal(row.en, en)
    assert.equal(Object.keys(row).length, 10)
    for (const label of Object.values(row)) assert.ok(label.trim())
  }
  for (const key of ['es','fr','de','ta','hi','zh','ja','ko','ar'] as const) {
    const {Warning,Alert,Critical,On,Off,Default} = preferenceLabels
    assert.equal(new Set([Warning[key], Alert[key], Critical[key]]).size, 3)
    assert.equal(new Set([On[key],Off[key],Default[key]]).size, 3)
  }
})

import { ltvChoices } from '../src/ltv.ts'
test('lender choices stay under the opening cap and cover rounding at tiny caps', () => {
  for (const cap of [0, 1, -2, 1.1, NaN, 10001]) assert.deepEqual(ltvChoices(cap), [])
  assert.deepEqual(ltvChoices(2), [1])
  assert.deepEqual(ltvChoices(7000), [3500, 5250, 6300])
  for (let cap = 2; cap <= 10000; cap++) {
    const choices = ltvChoices(cap)
    assert.ok(choices.every((x, i) => x > (choices[i-1] ?? 0) && x < cap && Number.isInteger(x)))
  }
})

test('near the opening cap a lender target uses the smallest sufficient pledge across feed scales', () => {
  const bounds = { required: 1100000000000000000n, line: 8000 }
  const cap = openingRange(7300n, bounds.line, false, bounds.required)!.upper
  assert.equal(cap, 7272n)
  for (const debt of [1n, scale - 1n, scale, scale + 1n, 37n * scale + 11n]) {
    for (const bps of [cap - 1n, cap]) {
      const prices = { debt: [100000001n, 8], pledge: [1999123n, 3] } as const
      const pledge = targetAmount(prices, true, debt, bps, bounds)!
      const fits = (n: bigint) => {
        const view = draftMetrics(prices, debt, n, bounds.line)
        return !!view && view.target <= bps && view.hf >= bounds.required
      }
      assert.ok(fits(pledge))
      assert.ok(!fits(pledge - 1n))
    }
  }
})

import { individualLimit } from '../src/sharedFunding.ts'

test('Auto-lend rules share the deposit and retain individual protocol bounds', () => {
  const first = { maxExposure: 120n, livePrincipal: 20n, minFillAmount: 10n, couldFill: 100n }
  const second = { ...first, livePrincipal: 30n, couldFill: 90n }
  assert.deepEqual([first, second].map(r => individualLimit(100n, r)), [100n, 90n])
  assert.equal(individualLimit(99n, first), undefined)
  assert.equal(individualLimit(100n, { ...second, couldFill: 91n }), undefined)
  assert.equal(individualLimit(100n, { ...first, couldFill: 9n }), undefined)
  assert.equal(individualLimit(100n, { ...first, couldFill: undefined }), undefined)
  assert.equal(individualLimit(100n, { ...first, couldFill: 0n }), 0n)
  assert.equal(individualLimit(0n, { ...first, couldFill: 0n }), 0n)
})

test('the lender pledge is the smallest amount satisfying both caps at unequal oracle scales', () => {
  for (const prices of [
    { debt: [123456789n, 8], pledge: [314159n, 3] },
    { debt: [913n, 1], pledge: [73n, 6] },
  ] as const) {
    for (const line of [7500, 8999]) {
      const bounds = { line, required: 15n * scale / 10n }
      const ceiling = openingRange(7000n, line, false, bounds.required)!.upper
      for (const bps of [ceiling - 1n, ceiling]) {
        for (const principal of [1n, scale - 1n, scale, scale + 1n, 100000n * scale]) {
          const pledge = targetAmount(prices, true, principal, bps, bounds)!
          const fits = (amount: bigint) => {
            const m = draftMetrics(prices, principal, amount, line)
            return !!m && m.target <= bps && m.hf >= bounds.required
          }
          assert.ok(fits(pledge))
          assert.ok(!fits(pledge - 1n))
        }
      }
    }
  }
})
