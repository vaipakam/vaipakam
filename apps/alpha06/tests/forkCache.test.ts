import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { forkCache, fixture, candidate } from '../scripts/forkCache.mjs'

const hour = 3600000
const address = '0x' + '12'.repeat(20)
const request = (id = 1, height = fixture.number) => ({
  jsonrpc: '2.0',
  method: 'eth_getCode',
  id,
  params: [address, height],
})
function harness(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'alpha06-cache-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const state = {
    time: 100 * hour,
    chain: '0x14a34',
    head: { ...fixture },
    result: '0xab',
    error: false,
    finalized: 0,
    age: 0,
  }
  const open = (recent = false, chain = 84532, evaluate = false) =>
    forkCache({
      chain,
      recent,
      evaluate,
      root,
      now: () => state.time,
      read: async ({ method, params, id }) => {
        const base = { id, jsonrpc: '2.0' }
        if (method === 'eth_chainId') return { ...base, result: state.chain }
        if (method === 'eth_getBlockByNumber') {
          if (params[0] === 'finalized') state.finalized++
          return {
            ...base,
            result: { ...state.head, timestamp: '0x' + Math.floor((state.time - state.age) / 1000).toString(16) },
          }
        }
        return state.error ? { ...base, error: { code: -1 } } : { ...base, result: state.result }
      },
    })
  return { state, open, root }
}
test('pinned reads survive restart and six hours, with the current request ID', async (t) => {
  const { open, state, root } = harness(t)
  let cache = await open()
  await cache.relay(request())
  await cache.verify()
  cache.close()
  state.time += 24 * hour
  cache = await open()
  const [a, b] = await cache.relay([request(10), request(20)])
  assert.deepEqual([a.id, b.id, a.result, cache.stats.hits], [10, 20, '0xab', 2])
  cache.close()
  const db = new DatabaseSync(join(root, '84532-v1.sqlite'))
  db.exec("UPDATE reads SET result='0xaa'")
  db.close()
  cache = await open()
  assert.equal((await cache.relay(request())).result, '0xab')
  assert.equal(cache.stats.hits, 0)
  cache.close()
})
test('recent state refreshes exactly at six hours, and immediately on hash change or clock rollback', async (t) => {
  const { open, state } = harness(t)
  state.head = { number: '0x999', hash: '0x' + 'ab'.repeat(32) }
  let cache = await open(true)
  await cache.relay(request(1, '0x999'))
  await cache.verify()
  cache.close()
  state.time += 6 * hour - 1
  cache = await open(true)
  await cache.relay(request(2, '0x999'))
  assert.equal(cache.stats.hits, 1)
  assert.equal(state.finalized, 1)
  cache.close()
  state.time++
  ;(await open(true)).close()
  assert.equal(state.finalized, 2)
  state.head.hash = '0x' + 'cd'.repeat(32)
  cache = await open(true)
  await cache.relay(request(3, '0x999'))
  assert.equal(cache.stats.hits, 0)
  assert.equal(state.finalized, 3)
  cache.close()
  state.time--
  ;(await open(true)).close()
  assert.equal(state.finalized, 4)
})
test('wrong network, stale finalized head and fork changes fail closed', async (t) => {
  const { open, state } = harness(t)
  state.chain = '0x1'
  await assert.rejects(open(), /Base Sepolia/)
  state.chain = '0x14a34'
  state.age = 6 * hour
  await assert.rejects(open(true), /stale/)
  const cache = await open()
  await cache.relay(request())
  state.head.hash = '0x' + '34'.repeat(32)
  await assert.rejects(cache.verify(), /changed/)
  cache.close()
  await assert.rejects(open(), /identity/)
  state.head = { ...fixture }
  const retry = await open()
  await retry.relay(request())
  assert.equal(retry.stats.hits, 0)
  retry.close()
})
test('mutable tags, malformed values and failures never persist, mixed write batches are refused before forwarding', async (t) => {
  const { open, state } = harness(t)
  const cache = await open()
  await assert.rejects(cache.relay([request(), { method: 'eth_sendTransaction' }]), /read-only/)
  assert.equal(cache.stats.upstream, 3)
  state.error = true
  await cache.relay(request())
  state.error = false
  state.result = '0xf'
  await cache.relay(request())
  state.result = '0xab'
  for (const tag of ['latest', 'pending', '0x123']) {
    await cache.relay(request(1, tag))
    await cache.relay(request(2, tag))
  }
  assert.equal((await cache.relay(request())).result, '0xab')
  assert.equal(cache.stats.hits, 0)
  cache.close()
})

test('recent caches stay isolated even at identical heights and hashes', async (t) => {
  const { open, state } = harness(t)
  await assert.rejects(open(true, 97), /Expected archive/)
  for (const chain of [97, 421614, 84532]) {
    state.chain = '0x' + chain.toString(16)
    state.result = chain === 97 ? '0xff' : '0xab'
    const c = await open(true, chain)
    assert.equal((await c.relay(request())).result, state.result)
    assert.equal(c.stats.hits, 0)
    await c.verify()
    c.close()
  }
  state.chain = '0x61'
  const reopened = await open(true, 97)
  assert.equal((await reopened.relay(request())).result, '0xff')
  assert.equal(reopened.stats.hits, 1)
  reopened.close()
  await assert.rejects(open(false, 97), /Unsupported/)
  await assert.rejects(open(true, 1), /Unsupported/)
})

test('Anvil hash selectors reuse only the verified fork across versions', async (t) => {
  const { open, state } = harness(t)
  const hash = { blockHash: fixture.hash }
  const storage = (ref: unknown) => ({ ...request(), method: 'eth_getStorageAt', params: [address, '0x0', ref] })
  let cache = await open()
  await cache.relay(request())
  state.result = '0x' + 'ab'.repeat(32)
  await cache.relay(storage(hash))
  await cache.verify()
  cache.close()

  cache = await open()
  state.error = true
  assert.equal((await cache.relay(storage(fixture.number))).result, state.result)
  assert.equal((await cache.relay({ ...request(), params: [address, hash] })).result, '0xab')
  for (const ref of [{ blockHash: state.result }, { ...hash, requireCanonical: true }, { ...hash, blockNumber: fixture.number }]) {
    assert.ok((await cache.relay(storage(ref))).error)
  }
  assert.equal(cache.stats.hits, 2)
  cache.close()
})

test('pinned and evaluation runs enforce finality and identity through restoration', async t => {
  const { state, open } = harness(t)
  await assert.rejects(open(true, 84532, true), /separate/)
  await assert.rejects(open(false, 97, true), /Unsupported/)
  for (const evaluate of [false, true]) {
    const pin = evaluate ? candidate : fixture
    const start = () => open(false, 84532, evaluate)
    state.head = { ...pin, number: '0x1' }
    await assert.rejects(start(), /not finalized/)
    const mismatch = { ...pin, hash: '0x' + 'ab'.repeat(32) }
    state.head = mismatch
    await assert.rejects(start(), /identity/)
    state.head = { ...pin }
    const cache = await start()
    assert.equal(cache.block.hash, pin.hash)
    state.head = mismatch
    await assert.rejects(cache.verify(), /block changed/)
    cache.close()
  }
})

import { requiredForkStages, verifyForkStages } from '../scripts/forkStages.ts'
test('browser regression needs both roles, settlement and all other stages exactly once', () => {
  verifyForkStages(requiredForkStages)
  for (const stage of requiredForkStages)
    assert.throws(() => verifyForkStages(requiredForkStages.filter(s => s !== stage)), /Incomplete/)
  assert.throws(() => verifyForkStages([...requiredForkStages, 'claim']), /repeated/)
})
