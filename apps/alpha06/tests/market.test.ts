import test from 'node:test'
import assert from 'node:assert/strict'
import { scan, cache } from '../feed.mjs'
import { parse, exact, fees, weighted, quote, assets } from '../src/model.ts'

test('500 concurrent visitors share a scan including subsequent pages', async () => {
  let calls = 0
  const request = async (url: string) => {
    calls++
    const before = Number(new URL(url).searchParams.get('before') || 801)
    return Response.json({
      chainId: 84532, ingest: {chainId: 84532, replaying: false},
      offers: Array.from({ length: 200 }, (_, i) => ({ offerId: before - 1 - i })),
      nextBefore: before > 201 ? before - 200 : null,
    })
  }
  const get = cache(async () => ({ offers: await scan('offers/active', 'offers', request) }))
  const users = await Promise.all(Array.from({ length: 500 }, get))
  assert.equal(calls, 4)
  assert.ok(users.every((x) => x.offers.length === 800 && x.offers.at(-1).offerId === 1))
  assert.equal((await get()).offers.length, 800)
  assert.equal(calls, 4)
})
test('a page failure cannot publish a partial market and the next read can recover', async () => {
  let fail = true
  const get = cache(async () => ({
    offers: await scan('offers/active', 'offers', async (url) =>
      url.includes('before') && fail
        ? new Response(null, { status: 503 })
        : Response.json({ chainId: 84532, ingest: {chainId: 84532, replaying: false}, offers: [{ offerId: 1 }], nextBefore: fail ? 1 : null }),
    ),
  }))
  await assert.rejects(get())
  fail = false
  assert.equal((await get()).offers.length, 1)
})
test('amounts are exact including test stablecoins and invalid precision is refused', () => {
  assert.equal(parse('1.23'), 1230000000000000000n)
  assert.equal(exact(1000000000000000001n), '1.000000000000000001')
  for (const bad of ['1.234', '1e2', '0x1', '-2', '1,25']) assert.equal(parse(bad, 2), 0n)
})
test('opening fees use the initial period and annual excess', () => {
  const f = [20n, 30n, 80n]
  assert.equal(fees(300000n, 15, f), 300n)
  assert.equal(fees(300000n, 395, f), 3000n)
})
test('weight by original principal and distinguish empty history', () => {
  assert.equal(weighted([]), null)
  assert.equal(
    weighted([
      { initPrincipal: '100', initDurationDays: 3, initRateBps: 200 },
      { initPrincipal: '300', initDurationDays: 3, initRateBps: 400 },
    ]),
    350,
  )
})
test('direct principal uses role-specific endpoint, excludes stale and unrelated listings', () => {
  const row = {
    chainId: 84532,
    offerId: 1,
    assetType: 0,
    collateralAssetType: 0,
    lendingAsset: assets.mWETH,
    collateralAsset: assets.mUSDC,
    offerType: 0,
    status: 'active',
    amount: '3',
    amountMax: '9',
    amountFilled: '0',
    collateralAmount: '15',
    makerTerms: { state: 'current' },
  }
  assert.equal(quote(row, 10)?.direct, 9n)
  assert.equal(quote({ ...row, dueBy: 0, offerType: 1 }, 10)?.direct, 3n)
  for (const extra of [
    { makerTerms: null },
    { expiresAt: 9 },
    { chainId: 1 },
    { amountFilled: '9' },
    { takeoverLoanId: 7 },
    { assetType: 1 },
  ])
    assert.equal(quote({ ...row, ...extra }, 10), undefined)
})

test('unconfirmed openings cannot dilute the chart', () => {
  assert.equal(weighted([{ initPrincipal: null, initDurationDays: 7, initRateBps: 100 }]), null)
  assert.equal(
    weighted([
      { initPrincipal: '3', initRateBps: null, initDurationDays: 7 },
      { initPrincipal: '1', initRateBps: 450, initDurationDays: 14 },
    ]),
    450,
  )
})

test('history stays bounded as settled loans accumulate', async () => {
  let calls = 0
  const loans = await scan('loans/recent', 'loans', async () => {
    calls++
    return Response.json({ chainId: 84532, ingest: {chainId: 84532, replaying: false}, loans: [{ loanId: 5001 }], nextBefore: 5001 })
  })
  assert.equal(calls, 1)
  assert.equal(loans[0].loanId, 5001)
})

import { assetMatch, recordMarket, marketMatches, readMarketPreference, persistMarketPreference } from '../src/marketPreferences.ts'
test('market discovery matches multiple fields and tolerates unavailable browser storage', () => {
  assert.ok(marketMatches('arb mUSDC / tliq', ['Arbitrum Sepolia', 'mUSDC-tLIQ']))
  assert.equal(marketMatches('base 0x23', ['Base','0x12']), false)
  assert.deepEqual(readMarketPreference('watch'), [])
  assert.equal(persistMarketPreference('watch',['pair']), false)
})

test('asset filters are directional and combine with each other', () => {
  const pair = {coin:'mUSDC', pledge:'mWETH'}
  assert.ok(assetMatch(pair,'',''))
  assert.ok(assetMatch(pair,'mUSDC',''))
  assert.ok(assetMatch(pair,'','mWETH'))
  assert.ok(assetMatch(pair,'mUSDC','mWETH'))
  assert.ok(!assetMatch(pair,'mWETH','mUSDC'))
  assert.ok(!assetMatch(pair,'mUSDC','tLIQ'))
})

test('sort and watchlist persist separately from ten network-specific recent pairs', () => {
  const storage = () => {
    const map = new Map<string,string>()
    return { getItem:(k:string)=>map.get(k), setItem:(k:string,v:string)=>map.set(k,v) }
  }
  const keys = ['sessionStorage','localStorage'] as const
  const prior = keys.map(k=>Object.getOwnPropertyDescriptor(globalThis,k))
  try {
    for (const key of keys) Object.defineProperty(globalThis,key,{configurable:true,value:storage()})
    const pair = 'mUSDC-mWETH', other = '97:'+pair
    assert.ok(persistMarketPreference('watch',[pair,other]))
    assert.ok(persistMarketPreference('alpha06:sort',['Recent loans']))
    for(let i=0;i<12;i++) recordMarket('pair'+i)
    recordMarket(pair)
    recordMarket(other)
    recordMarket(pair)
    const list = readMarketPreference('alpha06:opened')
    assert.equal(list.length,10)
    assert.equal(new Set(list).size,10)
    assert.deepEqual(list.slice(0,3), [pair,other,'pair11'])
    assert.equal(list.at(-1),'pair4')
    assert.equal(localStorage.getItem('alpha06:opened'), undefined)
    assert.deepEqual(readMarketPreference('watch'),[pair,other])
    assert.deepEqual(readMarketPreference('alpha06:sort'),['Recent loans'])
  } finally {
    keys.forEach((k,i)=>{
      const descriptor = prior[i]
      if (descriptor) Object.defineProperty(globalThis,k,descriptor)
      else Reflect.deleteProperty(globalThis,k)
    })
  }
})

import { proxyFor, transportFailure, firstActivityPage, IndexUnavailable } from '../src/readRecovery.ts'

test('public risk fallback stays on testnets and only retries transport failures', () => {
  for (const chain of [84532,421614,97]) assert.equal(proxyFor(chain), 'https://rpc.vaipakam.com/rpc/'+chain)
  for (const chain of [1,8453,42161,56,31337]) assert.equal(proxyFor(chain), undefined)
  const failed = Object.assign(Error(), {name:'HttpRequestError',status:503})
  assert.ok(transportFailure(Error('read', { cause:failed })))
  assert.equal(transportFailure(Object.assign(failed,{status:403})),false)
  assert.equal(transportFailure(Error('wrong chain')),false)
  assert.equal(transportFailure(Object.assign(Error(),{name:'ContractFunctionRevertedError'})),false)
})

test('retry first activity read just once, with cancellation and explicit refusals preserved', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  let calls=0
  const c=new AbortController()
  const read=async()=>{calls++;return new Response(null,{status:503})}
  const result=firstActivityPage(read,c.signal)
  for(let i=0;i<6;i++) await Promise.resolve()
  t.mock.timers.tick(5100)
  await assert.rejects(result,IndexUnavailable)
  assert.equal(calls,2)
  await assert.rejects(firstActivityPage(async()=>{throw Error('Index catching up')},c.signal),/catching up/)
  await assert.rejects(firstActivityPage(async()=>new Response(null,{status:429}),c.signal),{status:429})
  for (const error of [new IndexUnavailable(502), new TypeError('connection lost')]) {
    let tries = 0
    const retried = firstActivityPage(async()=>{
      if (tries++) return Response.json({events:[]})
      if (error instanceof IndexUnavailable) throw error
      return {ok:true, json: async()=>{throw error}} as unknown as Response
    }, c.signal)
    for(let i=0;i<6;i++) await Promise.resolve()
    t.mock.timers.tick(5100)
    assert.deepEqual(await retried, {events:[]})
    assert.equal(tries,2)
  }
  const aborted=firstActivityPage(read,c.signal)
  await Promise.resolve()
  c.abort()
  await assert.rejects(aborted,{name:'AbortError'})
  t.mock.timers.tick(6000)
  assert.equal(calls,3)
})
