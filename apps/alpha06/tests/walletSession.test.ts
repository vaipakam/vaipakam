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

function multi(type: 'walletConnect' | 'injected') {
  const scope = 'eip155:84532'
  const permissions = { accounts: [scope + ':' + address], methods: ['eth_sendTransaction', 'eth_signTypedData_v4'] }
  const record = { expiry: Date.now() / 1000 + 60, namespaces: { eip155: permissions } }
  const prompts: string[] = []
  const state = { error: 0, account: address as string }
  function sign(chain: string) {
    prompts.push(chain)
    if (state.error) throw Object.assign(Error('Refused'), { code: state.error })
    return '0x1234'
  }
  const raw = {
    session: { topic: 'test' },
    signer: {
      client: {
        session: { get: () => record },
        request: ({ chainId, topic }: { chainId: string; topic: string }) => {
          assert.equal(topic, 'test')
          return sign(chainId)
        },
      },
    },
    async request({ method, params }: { method: string; params: { scope: string; request: { method: string } } }) {
      if (method === 'eth_chainId') return '0x61'
      if (method === 'eth_accounts') return [state.account]
      if (method === 'wallet_getSession' && type === 'injected') return { sessionScopes: { [scope]: permissions } }
      if (method === 'wallet_invokeMethod' && type === 'injected') {
        prompts.push(params.scope)
        return {
          scope: params.scope,
          result: {
            method: params.request.method,
            ...(state.error
              ? { error: { code: state.error, message: 'Refused' } }
              : { result: '0x' + 'ab'.repeat(32) }),
          },
        }
      }
      throw Error('Unexpected unscoped request')
    },
  }
  const session = createWalletSession(async () => async ({ method }) => {
    assert.equal(method, 'eth_chainId')
    return '0x14a34'
  })
  const connection = { address, chainId: 97, connector: { uid: type, type, getProvider: async () => raw } }
  return { session, connection, permissions, prompts, state, raw, record }
}

for (const type of ['injected', 'walletConnect'] as const) {
  test(type + ' routes only verified requests and never resends after rejection', async () => {
    const { session, connection, prompts, state, permissions } = multi(type)
    await session.select(connection)
    const p = session.snapshot().provider!
    assert.equal(session.snapshot().scoped, true)
    const tx = { method: 'eth_sendTransaction', params: [{ from: address, to: address }] } as const
    await assert.rejects(p.request({ ...tx, params: [{ from: address, chainId: '0x61' }] }), /Unexpected/)
    await assert.rejects(p.request({ method: 'eth_signTypedData_v4', params: [address, '{"domain":{"chainId":97}}'] }))
    assert.deepEqual(prompts, [])
    assert.equal(await p.request(tx), type === 'injected' ? '0x' + 'ab'.repeat(32) : '0x1234')
    state.error = 4001
    await assert.rejects(p.request({ method: 'eth_signTypedData_v4', params: [address, '{"domain":{}}'] }))
    assert.equal(session.snapshot().status, 'ready')
    permissions.accounts = []
    await assert.rejects(p.request(tx))
    assert.equal(session.snapshot().status, 'switch')
    assert.deepEqual(prompts, ['eip155:84532', 'eip155:84532'])
  })
  test(type + ' requires both methods, exact target account and verified reads', async () => {
    for (const modify of [
      (m: ReturnType<typeof multi>) => m.permissions.methods.pop(),
      (m: ReturnType<typeof multi>) => (m.permissions.accounts = ['eip155:97:' + address]),
      (m: ReturnType<typeof multi>) => (m.state.account = '0x2222222222222222222222222222222222222222'),
    ]) {
      const m = multi(type)
      modify(m)
      await m.session.select(m.connection)
      assert.equal(m.session.snapshot().status, 'switch')
      assert.equal(m.session.snapshot().provider, undefined)
    }
    const m = multi(type)
    const session = createWalletSession(async () => async () => '0x61')
    await session.select(m.connection)
    assert.equal(session.snapshot().status, 'switch')
  })
}
test('session replacement, expiry or refusal disables scoped signing', async () => {
  for (const reason of ['replaced', 'expired', 'unsupported']) {
    const m = multi('walletConnect')
    await m.session.select(m.connection)
    if (reason === 'expired') m.record.expiry = 0
    if (reason === 'replaced') m.raw.session.topic = 'other'
    if (reason === 'unsupported') m.state.error = 4901
    await assert.rejects(
      m.session.snapshot().provider!.request({ method: 'eth_sendTransaction', params: [{ from: address }] }),
    )
    assert.equal(m.session.snapshot().status, 'switch')
    assert.equal(m.prompts.length, reason === 'unsupported' ? 1 : 0)
  }
})
test('disconnect during a scoped permission check cannot dispatch a signature', async () => {
  const m = multi('injected')
  await m.session.select(m.connection)
  const provider = m.session.snapshot().provider!
  const pending = provider.request({ method: 'eth_sendTransaction', params: [{ from: address }] })
  await m.session.select()
  await assert.rejects(pending)
  assert.deepEqual(m.prompts, [])
  assert.equal(m.session.snapshot().status, 'idle')
})
test('namespace permissions require the target reference and a correctly scoped invocation result', async () => {
  for (const reference of ['97', '84532']) {
    const m = multi('injected')
    const original = m.raw.request.bind(m.raw)
    m.raw.request = async (args) => {
      if (args.method === 'wallet_getSession')
        return { sessionScopes: { eip155: { ...m.permissions, references: [reference] } } }
      if (args.method === 'wallet_invokeMethod')
        return { scope: 'eip155:97', result: { method: 'eth_signTypedData_v4', result: '0xabcd' } }
      return original(args)
    }
    await m.session.select(m.connection)
    assert.equal(m.session.snapshot().status, reference === '97' ? 'switch' : 'ready')
    if (reference === '84532')
      await assert.rejects(
        m.session.snapshot().provider!.request({
          method: 'eth_signTypedData_v4',
          params: [address, '{"domain":{}}'],
        }),
        /Unexpected wallet response/,
      )
  }
})
test('read transport failure restores manual switching, while a simulation revert keeps the session', async () => {
  const m = multi('injected')
  const session = createWalletSession(async () => async (args) => {
    if (args.method === 'eth_chainId') return '0x14a34'
    if (args.method === 'eth_call') throw Error('execution reverted')
    throw Object.assign(Error('offline'), { name: 'HttpRequestError' })
  })
  await session.select(m.connection)
  const p = session.snapshot().provider!
  await assert.rejects(p.request({ method: 'eth_call', params: [{}, 'latest'] }))
  assert.equal(session.snapshot().status, 'ready')
  await assert.rejects(p.request({ method: 'eth_blockNumber' }))
  assert.equal(session.snapshot().status, 'switch')
  assert.equal(session.snapshot().provider, undefined)
})

import { submissions, dismissReceipt, received } from '../src/awaitingReceipt.ts'
for (const status of ['0x0', '0x1'])
  test('recover a receipt after a scoped read failure and remount: ' + status, async () => {
    const m = multi('injected')
    const session = createWalletSession(async () => async ({ method }) => {
      if (method === 'eth_chainId') return '0x14a34'
      throw Object.assign(Error('offline'), { name: 'HttpRequestError' })
    })
    await session.select(m.connection)
    const p = session.snapshot().provider!
    const hash = await p.request({ method: 'eth_sendTransaction', params: [{ from: address }] })
    await assert.rejects(p.request({ method: 'eth_getTransactionReceipt', params: [hash] }))
    assert.equal(session.snapshot().status, 'switch')
    const remount = createWalletSession()
    const { connection, raw } = fixture()
    const original = raw.request.bind(raw)
    raw.request = async (args) =>
      args.method === 'eth_getTransactionReceipt'
        ? { transactionHash: hash, blockNumber: '0x2', status }
        : original(args)
    await remount.select(connection)
    assert.deepEqual(submissions(address), [{ hash }])
    assert.equal(submissions('0x2222222222222222222222222222222222222222').length, 0)
    received(address, hash, { transactionHash: '0x00', blockNumber: '0x1', status: '0x1' })
    assert.deepEqual(submissions(address), [{ hash }])
    await remount.snapshot().provider!.request({ method: 'eth_getTransactionReceipt', params: [hash] })
    assert.deepEqual(submissions(address), [{ hash, block: '2', outcome: status === '0x1' ? 'Succeeded' : 'Reverted' }])
    dismissReceipt(address, hash)
    assert.deepEqual(submissions(address), [])
  })

test('a throttled public endpoint can use a verified read backup without repeating wallet actions', async () => {
  const { verifiedReads } = await import('../src/scopedWallet.ts')
  const seen: string[] = []
  const read = await verifiedReads(
    84532,
    async ({ method }) => {
      if (method === 'eth_chainId') return '0x14a34'
      if (method === 'eth_call') throw Error('execution reverted')
      if (method === 'eth_getTransactionReceipt') return null
      throw Object.assign(Error('RPC error'), { code: -32007, details: '25/second request limit reached' })
    },
    async ({ method }) => {
      seen.push(method)
      return method === 'eth_chainId' ? '0x14a34' : '0x1'
    },
  )
  assert.deepEqual(await Promise.all([read({ method: 'eth_blockNumber' }), read({ method: 'eth_gasPrice' })]), [
    '0x1',
    '0x1',
  ])
  await assert.rejects(read({ method: 'eth_call' }), /reverted/)
  await assert.rejects(read({ method: 'eth_sendTransaction' }), /Unsupported/)
  assert.equal(await read({ method: 'eth_getTransactionReceipt' }), null)
  assert.deepEqual(seen, ['eth_chainId', 'eth_blockNumber', 'eth_gasPrice'])
  const wrong = await verifiedReads(
    84532,
    async ({ method }) => {
      if (method === 'eth_chainId') return '0x14a34'
      throw new TypeError('unreachable')
    },
    async () => '0x61',
  )
  await assert.rejects(wrong({ method: 'eth_call' }), /Unexpected network/)
})

test('80 concurrent market reads retain their response timeout while queued', async (t) => {
  const { targetReader } = await import('../src/scopedWallet.ts')
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    init?.signal?.throwIfAborted()
    const body = await new Request(input, init).json()
    assert.ok(Array.isArray(body) && body.length <= 8)
    return Response.json(
      body.map(({ id, method }) => {
        if (method === 'eth_call') calls++
        return { jsonrpc: '2.0', id, result: method === 'eth_chainId' ? '0x14a34' : '0x01' }
      }),
    )
  })
  const read = await targetReader(84532)
  const results = await Promise.all(
    Array.from({ length: 80 }, () => read({ method: 'eth_call', params: [{ to: address }, 'latest'] })),
  )
  assert.equal(calls, 80)
  assert.ok(results.every((value) => value === '0x01'))
})

test('a lagging public replica can retry a pinned call without changing its block', async () => {
  const { verifiedReads } = await import('../src/scopedWallet.ts')
  const call = { method: 'eth_call', params: [{ to: address }, '0x123'] }
  let attempts = 0
  let details = 'unsupported block number 291'
  const read = await verifiedReads(
    84532,
    async ({ method }) => {
      if (method === 'eth_chainId') return '0x14a34'
      throw Object.assign(Error('RPC failure'), { code: -32000, details })
    },
    async (args) => {
      if (args.method === 'eth_chainId') return '0x14a34'
      assert.deepEqual(args, call)
      attempts++
      return '0xaa'
    },
  )
  assert.equal(await read(call), '0xaa')
  details = 'execution reverted: unsupported block number 291'
  await assert.rejects(read(call), /RPC failure/)
  assert.equal(attempts, 1)
})
