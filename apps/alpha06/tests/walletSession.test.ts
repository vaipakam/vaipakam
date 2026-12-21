import { encodeFunctionData, keccak256, parseAbi, stringToHex } from 'viem'
import { confirmed, confirmations } from '../src/confirmations.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createWalletSession } from '../src/walletSession.ts'

const address = '0x1111111111111111111111111111111111111111' as const
function fixture(account = address as string, chain = '0x14a34') {
  const methods: string[] = []
  const raw = {
    async request({ method }: { method: string }) {
      assert.equal(this, raw)
      methods.push(method)
      if (method === 'eth_chainId') return chain
      if (method === 'eth_accounts') return [account]
      return '0x123'
    },
  }
  const connection = { address, chainId: 84532, connector: { uid: 'test', getProvider: async () => raw } }
  return { connection, raw, methods }
}

test('only the selected provider receives requests, even after reconnecting the same account', async () => {
  const session = createWalletSession()
  const a = fixture(),
    b = fixture()
  await session.select(a.connection)
  const first = session.snapshot().provider!
  await session.select(b.connection)
  await assert.rejects(first.request({ method: 'eth_blockNumber' }), /Wallet changed/)
  const second = session.snapshot().provider!
  assert.equal(await second.request({ method: 'eth_blockNumber' }), '0x123')
  assert.deepEqual(a.methods, ['eth_chainId', 'eth_accounts'])
  assert.equal(b.methods.at(-1), 'eth_blockNumber')
  await session.select()
  await session.select(b.connection)
  await assert.rejects(second.request({ method: 'eth_blockNumber' }), /Wallet changed/)
  assert.equal(session.snapshot().generation, 2)
})

test('wrong network, inconsistent provider and failed connection cannot expose an account', async () => {
  const session = createWalletSession()
  const { connection, methods } = fixture()
  await session.select({ ...connection, chainId: 1 })
  assert.equal(session.snapshot().status, 'switch')
  assert.deepEqual(methods, [])
  for (const invalid of [fixture('0xabc'), fixture(address, '0x1')]) {
    await session.select(invalid.connection)
    assert.equal(session.snapshot().status, 'failed')
    assert.equal(session.snapshot().account, undefined)
  }
  await session.select({
    ...connection,
    connector: {
      uid: 'error',
      getProvider: async () => {
        throw Error()
      },
    },
  })
  assert.equal(session.snapshot().status, 'failed')
  await session.select(connection)
  assert.equal(session.snapshot().account, address)
})

test('late connector resolution cannot undo a disconnect or replace another selection', async () => {
  for (const replacement of [undefined, fixture().connection]) {
    const session = createWalletSession()
    const { connection, raw, methods } = fixture()
    const deferred = Promise.withResolvers<typeof raw>()
    const pending = session.select({ ...connection, connector: { uid: 'slow', getProvider: () => deferred.promise } })
    await session.select(replacement)
    const expected = session.snapshot()
    deferred.resolve(raw)
    await pending
    assert.equal(session.snapshot(), expected)
    assert.deepEqual(methods, [])
  }
})

test('only a verified Safe gets the app disconnect menu, cleared when the session ends', async () => {
  const session = createWalletSession()
  const { connection } = fixture()
  const safe = { ...connection, connector: { ...connection.connector, type: 'safe' } }
  await session.select({ ...safe, chainId: 1 })
  assert.ok(!session.snapshot().safe)
  await session.select(safe)
  assert.equal(session.snapshot().safe, true)
  await session.select()
  assert.ok(!session.snapshot().safe)
  await session.select(connection)
  assert.equal(session.snapshot().safe, false)
})

test('Safe receipts require the matching execution and retain the indexed chain hash', async () => {
  const session = createWalletSession()
  const hash = ('0x' + 'ab'.repeat(32)) as `0x${string}`
  const chainHash = '0x' + 'cd'.repeat(32)
  const target = '0x2222222222222222222222222222222222222222'
  const executor = '0x3333333333333333333333333333333333333333'
  const success = keccak256(stringToHex('ExecutionSuccess(bytes32,uint256)'))
  const failure = keccak256(stringToHex('ExecutionFailure(bytes32,uint256)'))
  const event = { address, topics: [success, hash], data: '0x' + '00'.repeat(32), transactionHash: chainHash }
  const outer = {
    from: executor,
    to: address,
    transactionHash: hash,
    status: '0x1',
    blockHash: chainHash,
    logs: [event],
  }
  let receipt = outer
  const input = encodeFunctionData({
    abi: parseAbi([
      'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)',
    ]),
    args: [target, 0n, '0x', 0, 0n, 0n, 0n, executor, executor, '0x'],
  })
  const raw = {
    async request({ method }: { method: string }) {
      if (method === 'eth_chainId') return '0x14a34'
      if (method === 'eth_accounts') return [address]
      if (method === 'eth_getTransactionByHash') return { input, to: address, blockHash: chainHash }
      return receipt
    },
  }
  const connector = { uid: 'test', id: 'safe', type: 'injected', getProvider: async () => raw }
  const read = () => session.snapshot().provider!.request({ method: 'eth_getTransactionReceipt', params: [hash] })
  await session.select({ address, chainId: 84532, connector })
  assert.equal(await read(), outer)
  await session.select({ address, chainId: 84532, connector: { ...connector, type: 'safe' } })
  const result = (await read())!
  assert.equal(result.from, address)
  assert.equal(result.to, target)
  assert.equal(result.status, '0x1')
  const mined = { ...result, status: 'success' as const, blockNumber: 1n, logs: [{ transactionHash: chainHash }] }
  confirmed(address, executor, hash, mined, 'claimBatch')
  assert.equal(confirmations(address), undefined)
  confirmed(address, target, hash, mined, 'claimBatch')
  assert.equal(confirmations(address)?.[0].hash, chainHash)
  receipt = { ...outer, logs: [{ ...event, topics: [success], data: hash + event.data.slice(2) }] }
  assert.equal((await read())!.status, '0x1')
  receipt = { ...outer, logs: [{ ...event, topics: [failure, hash] }] }
  assert.equal((await read())!.status, '0x0')
  receipt = { ...outer, status: '0x0', logs: [] }
  assert.equal((await read())!.status, '0x0')
  for (const invalid of [
    { to: executor },
    { logs: [] },
    { logs: [{ ...event, address: executor }] },
    { logs: [{ ...event, topics: [success, chainHash] }] },
  ]) {
    receipt = { ...outer, ...invalid }
    await assert.rejects(read(), /verify Safe execution/)
  }
})

import { pendingReview } from '../src/walletSession.ts'
test('only resume the same order after connection and current terms, discard abandoned reviews', () => {
  const order = { path: '#/orders', until: 200 }
  const ready = {
    path: order.path,
    now: 100,
    open: false,
    pending: false,
    status: 'ready' as const,
    terms: true,
    account: address,
  }
  assert.equal(pendingReview(order, ready), 'review')
  assert.equal(pendingReview(order, { ...ready, terms: false }), 'wait')
  assert.equal(pendingReview(order, { ...ready, status: 'checking' }), 'wait')
  assert.equal(pendingReview(order, { ...ready, open: true }), 'wait')
  assert.equal(pendingReview(order, { ...ready, status: 'idle', pending: true }), 'wait')
  assert.equal(pendingReview(order, { ...ready, status: 'idle', account: undefined }), 'discard')
  assert.equal(pendingReview(order, { ...ready, path: '#/portfolio' }), 'discard')
  assert.equal(pendingReview(order, { ...ready, now: order.until }), 'discard')
})

test('even a multichain connector needs an explicit switch and a verified active account', async () => {
  for (const type of ['injected', 'walletConnect']) {
    const session = createWalletSession()
    const { connection, methods } = fixture()
    await session.select({ ...connection, chainId: 97, connector: { ...connection.connector, type } })
    assert.equal(session.snapshot().status, 'switch')
    assert.equal(session.snapshot().provider, undefined)
    assert.deepEqual(methods, [])
  }
})

test('recheck wallet network, sender and signing domain before each prompt', async () => {
  const session = createWalletSession()
  const { connection, methods, raw } = fixture()
  await session.select(connection)
  const p = session.snapshot().provider!
  const tx = { method: 'eth_sendTransaction', params: [{ from: address, to: address }] } as const
  await assert.rejects(p.request({ method: 'personal_sign', params: ['0x01', '0x2222222222222222222222222222222222222222'] }), /Unexpected/)
  await assert.rejects(p.request({ ...tx, params: [{ from: address, chainId: '0x61' }] }), /Unexpected/)
  await assert.rejects(
    p.request({ method: 'eth_signTypedData_v4', params: [address, '{"domain":{"chainId":97}}'] }),
    /Unexpected/,
  )
  assert.equal(await p.request(tx), '0x123')
  const original = raw.request.bind(raw)
  raw.request = async (req) => (req.method === 'eth_chainId' ? '0x61' : original(req))
  await assert.rejects(p.request(tx), /changed/)
  assert.equal(session.snapshot().status, 'switch')
  assert.equal(methods.filter((m) => m === 'eth_sendTransaction').length, 1)
  assert.equal(methods.includes('eth_signTypedData_v4'), false)
  // The connector still reports the original chain and emits no event.
  raw.request = original
  await session.select(connection)
  assert.equal(session.snapshot().status, 'ready')
  await assert.rejects(p.request(tx), /Wallet changed/)
  assert.equal(methods.filter((m) => m === 'eth_sendTransaction').length, 1)
})
