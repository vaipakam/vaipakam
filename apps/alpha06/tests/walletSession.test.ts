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
  const a = fixture(), b = fixture()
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
  await session.select({ ...connection, connector: { uid: 'error', getProvider: async () => { throw Error() } } })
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
  const safe = { ...connection, connector: { ...connection.connector, id: 'safe' } }
  await session.select({ ...safe, chainId: 1 })
  assert.ok(!session.snapshot().safe)
  await session.select(safe)
  assert.equal(session.snapshot().safe, true)
  await session.select()
  assert.ok(!session.snapshot().safe)
  await session.select(connection)
  assert.equal(session.snapshot().safe, false)
})
