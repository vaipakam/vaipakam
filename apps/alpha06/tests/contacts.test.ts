import test from 'node:test'
import assert from 'node:assert/strict'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { zeroAddress } from 'viem'
import { contact, directory, importList, listData, verifyList, type Book } from '../src/contacts.ts'

const empty: Book = { contacts: [], lists: [], sent: [] }
const owner = privateKeyToAccount(generatePrivateKey()),
  other = privateKeyToAccount(generatePrivateKey())
test('device contacts match by address and reject invalid wallets and misleading names', () => {
  const original = contact(empty, 'Alice', owner.address)
  assert.equal(contact(original, 'Updated', owner.address.toLowerCase()).contacts.length, 1)
  assert.throws(() => contact(empty, 'Alice', zeroAddress))
  assert.throws(() => contact(empty, 'Alice\u202e', owner.address))
  assert.throws(() => directory(owner.address, 'Team', 1, [owner.address, owner.address.toLowerCase()]))
  assert.throws(() => directory(owner.address, 'Team', 1, Array(257).fill(other.address)))
})
test('only the list signer can issue a new version under their own identity', async () => {
  const list = directory(owner.address, 'Friends', 1, [other.address])
  const sign = async (version: number) => {
    const l = { ...list, version }
    return JSON.stringify({ list: l, signature: await owner.signTypedData(listData(l, zeroAddress)) })
  }
  const raw = await sign(1)
  const first = await verifyList(raw, zeroAddress)
  const book = importList(empty, first)
  const forged = { ...list, version: 2 }
  await assert.rejects(
    verifyList(
      JSON.stringify({ list: forged, signature: await other.signTypedData(listData(forged, zeroAddress)) }),
      zeroAddress,
    ),
  )
  await assert.rejects(verifyList(raw, other.address))
  const newer = importList(book, await verifyList(await sign(2), zeroAddress))
  assert.equal(newer.lists.length, 1)
  assert.throws(() => importList(newer, first))
})

test('contract owner signatures accept only the ERC-1271 result on the intended network', async () => {
  const list = directory(owner.address, 'Recipients', 1, [other.address])
  const raw = JSON.stringify({ list, signature: '0x1234' })
  const rpc = (magic: string, chain = '0x14a34') =>
    ({
      request: async ({ method }: { method: string }) => {
        if (method === 'eth_chainId') return chain
        if (method === 'eth_getCode') return '0x1234'
        if (method === 'eth_call') return magic.padEnd(66, '0')
        throw Error('Unexpected RPC')
      },
    }) as import('viem').EIP1193Provider
  assert.deepEqual((await verifyList(raw, zeroAddress, rpc('0x1626ba7e'))).list, list)
  await assert.rejects(verifyList(raw, zeroAddress, rpc('0xffffffff')), /Invalid list signature/)
  await assert.rejects(verifyList(raw, zeroAddress, rpc('0x1626ba7e', '0x1')), /Cannot verify/)
})
