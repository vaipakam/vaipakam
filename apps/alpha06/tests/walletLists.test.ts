import assert from 'node:assert/strict'
import test from 'node:test'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { getAddress, keccak256, toHex } from 'viem'
import {
  listFileText,
  listFragment,
  parseListFragment,
  readListFile,
  sharedListTypedData,
} from '@vaipakam/wallet-lists'
import { draft, checked, reissue, saveRevision, verified } from '../src/listModel.ts'
import { directory, type Book } from '../src/contacts.ts'

const owner = privateKeyToAccount(generatePrivateKey())
const reader = privateKeyToAccount(generatePrivateKey()).address
const wallets = Array.from({ length: 257 }, (_, i) => ({
  wallet: getAddress(keccak256(toHex(i)).slice(0, 42)),
  nickname: 'Contact ' + i,
}))
const empty: Book = { contacts: [], lists: [], sent: [] }
const sign = async (list: ReturnType<typeof draft>) => ({
  list,
  signature: await owner.signTypedData(sharedListTypedData(list)),
})
for (const count of [1, 3, 256])
  test('signed list file and raw deflate link with ' + count + ' wallets', async () => {
    const s = await sign(draft(owner.address, 'Lenders', wallets.slice(0, count)))
    assert.deepEqual(await verified(checked(readListFile(listFileText(s))), null), s)
    assert.throws(() => checked(readListFile(JSON.stringify({ v: 1, ...s }))))
    const fragment = await listFragment(s)
    assert.deepEqual(JSON.parse(inflateRawSync(Buffer.from(fragment.slice(2), 'base64url')).toString()), { v: 1, ...s })
    assert.deepEqual(await verified(checked(await parseListFragment('#' + fragment)), null), s)
  })
test('names and owner cannot be substituted and malformed links are refused', async () => {
  const s = await sign(draft(owner.address, 'Friends', wallets.slice(0, 1)))
  for (const change of [{ name: 'Visitors' }, { owner: reader }, { wallets: [{ ...wallets[0], nickname: 'Changed' }] }])
    await assert.rejects(verified({ ...s, list: { ...s.list, ...change } }, null), /Unverified/)
  const bomb = deflateRawSync(JSON.stringify({ v: 1, ...s }) + ' '.repeat(65537))
  assert.deepEqual(await parseListFragment('l=' + bomb.toString('base64url')), { problem: 'malformed' })
  for (const entries of [
    [],
    wallets,
    [wallets[0], wallets[0]],
    [{ wallet: owner.address, nickname: 'Me' }],
    [{ ...wallets[0], nickname: ' A' }],
  ])
    assert.throws(() => draft(owner.address, 'Contacts', entries))
})
test('reissue keeps old list, requires the owner and starts an unrelated history', async () => {
  const old = directory(owner.address, 'Earlier', 7, [wallets[0].wallet])
  const book = {
    ...empty,
    contacts: [{ name: 'Local', wallet: wallets[0].wallet }],
    lists: [{ list: old, signature: '0x01' as const }],
  }
  assert.throws(() => reissue(reader, old, book))
  const list = draft(owner.address, old.name, reissue(owner.address, old, book))
  assert.notEqual(list.listId, old.id)
  assert.equal(list.version, 1)
  assert.equal(list.wallets[0].nickname, 'Local')
  const saved = saveRevision(book, await sign(list))
  assert.deepEqual(saved.lists, book.lists)
})
test('review cannot overwrite a concurrent update, saved nicknames or other owners', async () => {
  const one = await sign(draft(owner.address, 'Friends', wallets.slice(0, 1)))
  const two = await sign(draft(owner.address, 'Renamed', wallets.slice(0, 2), one.list))
  const three = await sign(draft(owner.address, 'Again', wallets.slice(0, 3), two.list))
  const book = saveRevision(
    { ...empty, contacts: [{ wallet: wallets[0].wallet, name: 'Mine' }] },
    one,
    undefined,
    reader,
  )
  const next = saveRevision(book, two, one, reader)
  assert.deepEqual(
    next.contacts.map((c) => c.name),
    ['Mine', 'Contact 1'],
  )
  assert.throws(() => saveRevision(next, one), /already saved/)
  assert.throws(() => saveRevision(next, two), /already saved/)
  assert.throws(() => saveRevision(next, three, one), /changed/)
  assert.equal(saveRevision(next, { ...one, list: { ...one.list, owner: reader } }).shared.length, 2)
})
