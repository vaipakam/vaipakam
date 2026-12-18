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
    return Response.json({ chainId: 84532, offers: [{ offerId: 1 }], loans: [{ loanId: 2 }] })
  })
  const first = await (await worker.fetch(new Request(endpoint))).json()
  assert.deepEqual(first.offers, [{ offerId: 1 }])
  assert.deepEqual(first.loans, [{ loanId: 2 }])
  assert.deepEqual(await (await worker.fetch(new Request(endpoint))).json(), first)
  assert.equal(calls, 2)
})

test('rejects other API paths, writes and partial feeds', async () => {
  const worker = marketWorker(async () => Response.json({ chainId: 84532, loans: [] }))
  assert.equal((await worker.fetch(new Request(endpoint + '/extra'))).status, 404)
  assert.equal((await worker.fetch(new Request(endpoint, { method: 'POST' }))).status, 405)
  const failed = await worker.fetch(new Request(endpoint))
  assert.equal(failed.status, 503)
  assert.equal(failed.headers.get('Cache-Control'), 'no-store')
})
