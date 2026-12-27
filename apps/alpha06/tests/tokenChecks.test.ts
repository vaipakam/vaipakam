import test from 'node:test'
import assert from 'node:assert/strict'
import { assess, contracts, screening } from '../screening.mjs'
import { marketWorker } from '../worker.mjs'
import { inspectToken, requireTokens, legs } from '../src/tokenChecks.ts'
import { assets } from '../src/model.ts'

test('partial data never clears a token or hides a known refusal', () => {
  for (const row of [undefined, {}, { is_honeypot: '0' }, { is_open_source: '1', is_proxy: '1' }])
    assert.equal(assess(row).status, 'unknown')
  for (const row of [
    { is_honeypot: '1' },
    { fake_token: { value: 1 } },
    { cannot_sell_all: 1 },
    { sell_tax: '0.51' },
    { transfer_tax: '0.00001' },

    { is_blacklisted: '1', transfer_pausable: '1' },
  ])
    assert.equal(assess(row).status, 'blocked')
  assert.equal(assess({ is_mintable: 1 }).warnings.length, 1)
})
test('report keys use only deployment contracts and never relay supplied addresses', async () => {
  const seen: string[] = []
  const [a, b, c] = contracts(84532)
  const worker = marketWorker(async (url: string) => {
    seen.push(url)
    if (url.endsWith('/asset_platforms')) return Response.json([{ chain_identifier: 84532, id: 'base-test' }])
    if (url.includes('/coins/')) return Response.json({ id: 'same-name', platforms: { 'base-test': a } })
    return Response.json({ code: 1, result: { [a]: { cannot_buy: '1' }, [b]: { is_proxy: '1' } } })
  })
  const query = async (id: number) =>
    worker.fetch(new Request('https://example.org/api/token-check?network=' + id + '&address=attacker'))
  assert.equal((await query(1)).status, 400)
  assert.equal(seen.length, 0)
  const { rows } = await (await query(84532)).json()
  assert.deepEqual(
    Object.keys(rows),
    Object.values(assets).map((x) => x.toLowerCase()),
  )
  assert.equal(rows[a].status, 'blocked')
  assert.equal(rows[a].listing, 'same-name')
  assert.equal(rows[b].listing, undefined)
  assert.equal(rows[c].status, 'unknown')
  await query(84532)
  assert.equal(seen.length, 6)
  assert(!seen.join('').includes('attacker'))
})
test('service failure and wrong platform keep listings unconfirmed', async () => {
  const screen = screening(async (url: string) => {
    if (url.endsWith('/asset_platforms')) return Response.json([{ chain_identifier: 1, id: 'wrong' }])
    throw Error()
  })
  const { rows } = await (await screen('/?network=97')).json()
  for (const a of contracts(97)) {
    assert.equal(rows[a].status, 'unknown')
    assert.equal(rows[a].listing, undefined)
  }
})
test('no wallet, wrong chain, missing code, altered code and wrong units cannot open exposure', async () => {
  assert.equal((await inspectToken('mUSDC')).ok, false)
  for (const [id, code, units] of [
    [1, '0x01', 18],
    [84532, '0x', 18],
    [84532, '0x01', 18],
    [84532, '0x01', 6],
  ]) {
    const provider = {
      request: async ({ method }) => (method === 'eth_chainId' ? id : method === 'eth_call' ? units : code),
    }
    await assert.rejects(requireTokens(['mUSDC'], provider), /Token check/)
  }
  assert.deepEqual(legs({ coin: 'mUSDC', pledge: 'mWETH', collectible: {} }), ['mUSDC'])
})

import { applyReport, tokenNotice } from '../src/tokenChecks.ts'
test('an outage does not clear a previous refusal and unrelated assets stay separate', () => {
  const bad = { status: 'blocked' as const, reasons: ['Selling restricted'], warnings: [] }
  applyReport('bad', bad)
  assert.equal(applyReport('another'), undefined)
  assert.equal(applyReport('bad')?.status, 'blocked')
  assert.equal(applyReport('bad', { status: 'unknown', reasons: [], warnings: [] })?.status, 'blocked')
  assert.equal(applyReport('bad', { status: 'checked', reasons: [], warnings: [] })?.status, 'checked')
  assert.equal(applyReport('bad'), undefined)
})

test('a completed report with no counterfeit match clears a resolved restriction', () => {
  const clear = {
    is_open_source: '1',
    is_honeypot: '0',
    cannot_sell_all: '0',
    cannot_buy: '0',
    owner_change_balance: '0',
    personal_slippage_modifiable: '0',
    selfdestruct: '0',
    hidden_owner: '0',
    can_take_back_ownership: '0',
    slippage_modifiable: '0',
    is_blacklisted: '0',
    is_whitelisted: '0',
    transfer_pausable: '0',
    is_mintable: '0',
    is_proxy: '0',
    is_anti_whale: '0',
    anti_whale_modifiable: '0',
    trading_cooldown: '0',
    external_call: '0',
    sell_tax: '0',
    buy_tax: '0',
    transfer_tax: '0',
  }
  for (const fake_token of [null, undefined, { value: 0 }]) {
    applyReport('resolved', assess({ ...clear, fake_token: { value: 1 } }))
    assert.equal(applyReport('resolved', assess({ ...clear, fake_token }))?.status, 'checked')
  }
  assert.equal(assess({ ...clear, fake_token: null, cannot_sell_all: null }).status, 'unknown')
})

test('changes in coverage, limits or cooldowns change what the user accepts', () => {
  const notice = (row?: ReturnType<typeof assess>) => tokenNotice([{ name: 'mUSDC', row }])
  assert.match(notice(), /Incomplete testnet report for mUSDC/)
  assert.equal(notice(), notice(assess({})))
  assert.equal(notice({ status: 'checked', warnings: [], reasons: [] }), '')
  for (const field of [
    'hidden_owner',
    'can_take_back_ownership',
    'owner_change_balance',
    'is_anti_whale',
    'anti_whale_modifiable',
    'trading_cooldown',
    'external_call',
  ]) {
    const flagged = assess({ [field]: '1' })
    assert.equal(flagged.warnings.length, 1)
    assert.notEqual(notice(flagged), notice())
  }
})

test('a signing check inside the cache window detects a new refusal without requesting market listings', async () => {
  let calls = 0
  const [a] = contracts(84532)
  const screen = screening(async (url: string) => {
    if (url.endsWith('/asset_platforms')) return Response.json([])
    calls++
    return Response.json({ code: 1, result: { [a]: { is_honeypot: calls > 1 ? '1' : '0' } } })
  })
  const read = async (suffix = '') => (await (await screen('/?network=84532' + suffix)).json()).rows[a]
  await read()
  await read()
  assert.equal(calls, 1)
  assert.equal((await read('&verify=1')).status, 'blocked')
  assert.equal(calls, 2)
  assert.equal((await read('&verify=1')).status, 'blocked')
  assert.equal(calls, 3)
})

test('testnet token identities are scoped to deployment and network', async () => {
  const { fingerprint } = await import('../src/tokenChecks.ts')
  for (const id of [84532, 421614, 97]) {
    for (const address of contracts(id)) {
      assert.match(fingerprint(id, address.toUpperCase()), /^0x[a-f0-9]{64}$/)
      assert.equal(fingerprint(1, address), undefined)
    }
  }
  assert.notEqual(fingerprint(97, contracts(97)[3]), fingerprint(421614, contracts(421614)[3]))
  // The three tokens of a deployment share one code. The previous deployment's have no identity here.
  for (const id of [84532, 421614, 97])
    assert.equal(new Set(contracts(id).slice(0, 3).map((x) => fingerprint(id, x))).size, 1)
  for (const [id, retired] of [
    [84532, '0x5fdb0ffa8c5e3af967e3219ad95c8ba7c929dc10'],
    [421614, '0x7373406f7d21ee2a8f53f8128d04cd0d4295e34c'],
    [97, '0x8f457b3a2dd0cdaefe3b5705909f7662e0cfe159'],
  ] as const)
    assert.equal(fingerprint(id, retired), undefined)
})
