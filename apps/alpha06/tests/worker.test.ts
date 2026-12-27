import test from 'node:test'
import assert from 'node:assert/strict'
import { marketWorker } from '../worker.mjs'

const endpoint = 'https://example.com/api/market'

test('serves a complete Base Sepolia snapshot and reuses only completed data', async () => {
  let calls = 0
  const worker = marketWorker(async (url: string) => {
    calls++
    const target = new URL(url)
    assert.equal(target.host, 'indexer.vaipakam.com')
    assert.equal(target.searchParams.get('chainId'), '84532')
    return Response.json({ chainId: 84532, ingest: {chainId: 84532, replaying: false}, offers: [{ offerId: 1 }], loans: [{ loanId: 2 }] })
  })
  const first = await (await worker.fetch(new Request(endpoint))).json()
  assert.deepEqual(first.offers, [{ offerId: 1 }])
  assert.deepEqual(first.loans, [{ loanId: 2 }])
  assert.deepEqual(await (await worker.fetch(new Request(endpoint))).json(), first)
  assert.equal(calls, 2)
})

test('rejects other API paths, writes and partial feeds', async () => {
  const worker = marketWorker(async () => Response.json({ chainId: 84532, ingest: {chainId: 84532, replaying: false}, loans: [] }))
  assert.equal((await worker.fetch(new Request(endpoint + '/extra'))).status, 404)
  assert.equal((await worker.fetch(new Request(endpoint, { method: 'POST' }))).status, 405)
  const failed = await worker.fetch(new Request(endpoint))
  assert.equal(failed.status, 503)
  assert.equal(failed.headers.get('Cache-Control'), 'no-store')
})

test('market cache and current deployment are isolated across chains sharing order IDs', async () => {
  let calls = 0
  const worker = marketWorker(async (url: string) => {
    const chainId = Number(new URL(url).searchParams.get('chainId'))
    calls++
    return Response.json({ chainId, ingest: {chainId, replaying: false}, offers: [{ chainId, offerId: 1 }], loans: [] })
  })
  for (const id of [97, 84532, 421614, 97]) {
    const response = await worker.fetch(new Request(endpoint + '?network=' + id))
    assert.equal((await response.json()).offers[0].chainId, id)
  }
  assert.equal(calls, 6)
  assert.equal((await worker.fetch(new Request(endpoint + '?network=1'))).status, 400)
  assert.equal(calls, 6)
})
test('the remote directory trims NFT rows without contaminating the full cache', async()=>{
 const loan={loanId:1,chainId:97,startTime:100,initPrincipal:'100',initRateBps:0,initDurationDays:3}
 const worker=marketWorker(async()=>Response.json({chainId:97, ingest: {chainId: 97, replaying: false},offers:[{offerId:1,assetType:0,collateralAssetType:0},{offerId:2,assetType:1,collateralAssetType:0}],loans:[{...loan,lender:'omitted'}]}))
 const url=endpoint+'?network=97'
 const read=async(path:string)=>(await worker.fetch(new Request(path))).json()
 const compact=await read(url+'&view=directory')
 assert.equal(compact.offers.length,1)
 assert.deepEqual(compact.loans,[loan])
 assert.equal((await read(url)).offers.length,2)
})

test('partial or unknown replay pages never enter the market cache, including later pages', async () => {
  for (const ingest of [undefined, {chainId:84532,replaying:null}, {chainId:84532,replaying:true}, {chainId:97,replaying:false}]) {
    let ready=false
    const worker=marketWorker(async (url:string)=>{
      const later=new URL(url).searchParams.has('before')
      return Response.json({
        chainId:84532, ingest: {chainId: 84532, replaying: false},
        ingest:later && !ready ? ingest : {chainId:84532,replaying:false},
        offers:[{offerId:later?1:2}],loans:[],nextBefore:later?null:2,
      })
    })
    assert.equal((await worker.fetch(new Request(endpoint))).status,503)
    ready=true
    assert.equal((await (await worker.fetch(new Request(endpoint))).json()).offers.length,2)
  }
})
