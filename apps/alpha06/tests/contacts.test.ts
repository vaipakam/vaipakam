import test from 'node:test'
import assert from 'node:assert/strict'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { zeroAddress } from 'viem'
import { contact, directory, listId, importList, listData, verifyList, type Book } from '../src/contacts.ts'

const empty: Book = { contacts: [], lists: [], sent: [] }
const owner = privateKeyToAccount(generatePrivateKey()),
  other = privateKeyToAccount(generatePrivateKey())
test('device contacts match by address and reject invalid wallets and misleading names', () => {
  const original = contact(empty, 'Alice', owner.address)
  assert.equal(contact(original, 'Updated', owner.address.toLowerCase()).contacts.length, 1)
  assert.throws(() => contact(empty, 'Alice', zeroAddress))
  assert.throws(() => contact(empty, 'Alice\u202e', owner.address))
  assert.deepEqual(directory(owner.address, 'Team', 1, [owner.address, owner.address.toLowerCase()]).wallets, [
    owner.address,
  ])
  assert.throws(() => directory(owner.address, 'Team', 1, Array(257).fill(other.address)))
})
test('only the list signer can issue a new version under their own identity', async () => {
  const list = directory(owner.address, 'Friends', 1, [other.address])
  const sign = async (version: number) => {
    const l = { ...list, version }
    return JSON.stringify({ list: l, signature: await owner.signTypedData(listData(l)) })
  }
  const raw = await sign(1)
  const first = await verifyList(raw)
  const book = importList(empty, first)
  const forged = { ...list, version: 2 }
  await assert.rejects(
    verifyList(JSON.stringify({ list: forged, signature: await other.signTypedData(listData(forged)) })),
  )
  assert.deepEqual(listData(list).domain, { name: 'Vaipakam Wallet List', version: '2' })
  assert.equal(listData(list).message.count, 1)
  await assert.rejects(
    verifyList(JSON.stringify({ ...JSON.parse(raw), list: { ...list, issuedAt: list.issuedAt + 1 } })),
  )
  const newer = importList(book, await verifyList(await sign(2)))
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
  assert.deepEqual((await verifyList(raw, rpc('0x1626ba7e'))).list, list)
  await assert.rejects(verifyList(raw, rpc('0xffffffff')), /Invalid list signature/)
  await assert.rejects(verifyList(raw, rpc('0x1626ba7e', '0x1')), /Cannot verify/)
})

import { editContact, remember } from '../src/contacts.ts'
test('independent edits merge even when another tab saves during signing', () => {
  const add = editContact(empty, owner.address, 'Lender')
  const concurrent = remember('second')(remember('first')(empty))
  const saved = remember('first')(add(concurrent))
  assert.deepEqual(saved.sent, ['first', 'second'])
  assert.equal(saved.contacts[0].name, 'Lender')
  assert.throws(() => editContact(empty, owner.address, 'Conflicting')(saved), /another tab/)
  assert.deepEqual(editContact(saved, owner.address)(saved).sent, saved.sent)
})

import { deployment, prune, original, linkState } from '../src/privateDeployment.ts'
import {
  progressAt,
  publicationAction,
  publicationEnabled,
  publicationReview,
  publicationPlan,
} from '../src/publication.ts'
test('renaming and reordering preserve identity while independent IDs coexist', () => {
  const list = directory(owner.address, 'A', 1, [owner.address, other.address])
  const newer = directory(owner.address, 'B', 2, [other.address, owner.address], list.id)
  assert.equal(listData(list).message.walletsHash, listData(newer).message.walletsHash)
  const first = importList(empty, { list, signature: '0x' })
  const second = importList(first, { list: newer, signature: '0x' })
  assert.equal(second.lists.length, 1)
  assert.throws(() => importList(second, { list, signature: '0x' }))
  assert.equal(
    importList(second, { list: directory(owner.address, 'B', 1, [owner.address]), signature: '0x' }).lists.length,
    2,
  )
})
test('a confirmed newer deployment retires old links only', () => {
  const fresh = deployment(owner.address, '1897343710-unix')
  const raw = (tag?: typeof original) => btoa(JSON.stringify({ offer: {}, signature: '0x1234', deployment: tag }))
  const links = [raw(), raw(original), raw(fresh), 'corrupt']
  assert.deepEqual(prune(links, fresh), links.slice(2))
  assert.deepEqual(prune(links, original), links)
  assert.equal(linkState(undefined, original), 'current')
  assert.equal(linkState(original, deployment(other.address, 'unknown')), 'unknown')
})
test('public eligibility alone cannot list anything or restore a withdrawal', () => {
  assert.equal(publicationEnabled, false)
  assert.equal(publicationReview(undefined).label, 'Private link only')
  assert.equal(publicationReview(123n).release, 123n)
  assert.match(publicationReview(123n, false).hint, /manually/)
  assert.equal(publicationPlan(undefined).scheduled, false)
  assert.equal(publicationPlan(123n).requiresConsent, true)
  assert.equal(publicationPlan(123n, false).scheduled, false)
  assert.equal(publicationAction('withdrawn').label, null)
  assert.match(publicationAction('scheduled').warning, /still accept/)
  assert.match(publicationAction('listed').warning, /Cancel on-chain/)
  assert.deepEqual(progressAt(100n, 60n, false, 32n), { ready: 32n, gap: 8n, remaining: 40n })
  assert.equal(progressAt(100n, 20n, true).remaining, 0n)
  assert.equal(progressAt(100n, 20n, false).gap, undefined)
  assert.throws(() => progressAt(1n, 2n, false))
})

test('an earlier signed file survives without re-signing and upgrades only under its owner', async () => {
  const list = { owner: owner.address, name: 'Earlier', version: 3, wallets: [other.address] }
  const signature = await owner.signTypedData({
    domain: {
      name: 'Vaipakam Wallet List',
      version: '1',
      chainId: 84532,
      verifyingContract: original.domain.verifyingContract,
    },
    primaryType: 'WalletList',
    types: {
      WalletList: [
        { name: 'owner', type: 'address' },
        { name: 'name', type: 'string' },
        { name: 'version', type: 'uint64' },
        { name: 'wallets', type: 'address[]' },
      ],
    },
    message: { ...list, version: 3n },
  })
  const earlier = await verifyList(JSON.stringify({ list, signature }))
  const next = directory(owner.address, 'Renamed', 4, list.wallets, listId(earlier.list))
  const changed = await verifyList(JSON.stringify({ list: next, signature: await owner.signTypedData(listData(next)) }))
  const saved = importList(importList(empty, earlier), changed)
  assert.equal(saved.lists.length, 1)
  assert.throws(() => importList(saved, earlier))
})

import { findContacts, editContact as removeContact } from '../src/contacts.ts'
test('contact search preserves storage order and removal checks the reviewed nickname', () => {
  const saved = contact(contact(empty,'Alice',owner.address),'Zoe',other.address)
  assert.deepEqual(findContacts(saved.contacts,'').map(c=>c.name),['Alice','Zoe'])
  assert.equal(saved.contacts[0].name,'Zoe')
  assert.equal(findContacts(saved.contacts,owner.address.toLowerCase())[0].name,'Alice')
  assert.equal(findContacts(saved.contacts,' MISSING ').length,0)
  const remove = removeContact(saved,owner.address)
  assert.equal(remove(saved).contacts.length,1)
  assert.throws(()=>remove(contact(saved,'Changed',owner.address)),/another tab/)
})

import { readFileSync } from 'node:fs'
import { toHex } from 'viem'
import { recipientSnapshot } from '../src/offerRecipients.ts'

test('recipient roots and individual proofs match the published OpenZeppelin fixtures', () => {
  const { trees } = JSON.parse(readFileSync(new URL('../../../contracts/test/fixtures/taker-list-trees.json', import.meta.url), 'utf8'))
  assert.deepEqual(trees.map((t: { count: number }) => t.count), [1, 2, 3, 256])
  for (const { count, root, members } of trees) {
    const wallets = Array.from({ length: count }, (_, i) => toHex(0x1000 + i, { size: 20 }))
    const snapshot = recipientSnapshot(owner.address, wallets)
    assert.equal(snapshot.root, root)
    assert.equal(recipientSnapshot(owner.address, [...wallets].reverse()).root, root)
    for (const { wallet, proof } of members) assert.deepEqual(snapshot.proofFor(wallet), proof)
    assert.equal(snapshot.proofFor(owner.address), undefined)
  }
})
test('a reviewed selection stays independent of directory edits and excludes the named recipient', () => {
  const first = other.address
  const listed = toHex(0x1000, { size: 20 })
  const selected = [first, listed]
  const frozen = recipientSnapshot(owner.address, selected, first.toLowerCase())
  selected.pop()
  assert.deepEqual(frozen.reviewedWallets(), [listed])
  assert.deepEqual(JSON.parse(JSON.stringify(frozen)), { root: frozen.root })
  assert.equal(frozen.proofFor(first), undefined)
  assert.deepEqual(frozen.proofFor(listed), [])
  for (const bad of [[], [first], [owner.address], [zeroAddress], ['invalid'], [listed, listed],
    Array.from({length:257}, (_, i) => toHex(1 + i, {size:20}))]) {
    assert.throws(() => recipientSnapshot(owner.address, bad, first))
  }
})
