import type { SignedList as Shared } from '@vaipakam/wallet-lists'
import { originalDiamond } from './privateDeployment.ts'
import { encodeAbiParameters, keccak256, toHex } from 'viem'
import { signedBy } from './privateSignature.ts'
import { getAddress, isAddress, zeroAddress, hashTypedData, type EIP1193Provider, type Address, type Hex } from 'viem'

export function address(value: string) {
  if (typeof value !== 'string' || !isAddress(value) || value.toLowerCase() === zeroAddress)
    throw Error('Enter a valid wallet address.')
  return getAddress(value)
}
export function label(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 48 || /[\p{Cc}\p{Cf}]/u.test(value))
    throw Error('Use a name of 1–48 visible characters.')
  return value.trim()
}
export type Contact = { name: string; wallet: Address }
export type Directory = {
  id?: Hex
  issuedAt?: number
  owner: Address
  name: string
  version: number
  wallets: Address[]
}
export type SignedList = { list: Directory; signature: Hex }
export type Book = { contacts: Contact[]; lists: SignedList[]; shared?: Shared[]; sent: string[] }
const slot = (owner: Address) => 'alpha06.private.1.' + owner.toLowerCase()
export function loadBook(owner: Address): Book {
  const raw = localStorage.getItem(slot(owner))
  if (!raw) return { contacts: [], lists: [], sent: [] }
  const b = JSON.parse(raw)
  if (!Array.isArray(b.contacts) || !Array.isArray(b.lists) || !Array.isArray(b.sent))
    throw Error('Storage unavailable')
  return b
}
export type EditBook = (latest: Book) => Book
// Read under the wallet lock after signing. Each edit applies only its own
// record, so another tab's newly saved links survive even a long prompt.
export async function saveBook(owner: Address, edit: EditBook) {
  const write = () => {
    const book = edit(loadBook(owner))
    localStorage.setItem(slot(owner), JSON.stringify(book))
    return book
  }
  return globalThis.navigator?.locks ? navigator.locks.request(slot(owner), write) : write()
}
export function remember(raw: string): EditBook {
  return (latest) => ({ ...latest, sent: [raw, ...latest.sent.filter((x) => x !== raw)] })
}
export function editContact(previous: Book, value: string, name?: string): EditBook {
  const target = address(value)
  const find = (b: Book) => b.contacts.find((c) => c.wallet === target)?.name
  return (latest) => {
    if (find(previous) !== find(latest))
      throw Error('This contact changed in another tab. Check the new name before editing.')
    return name === undefined
      ? { ...latest, contacts: latest.contacts.filter((c) => c.wallet !== target) }
      : contact(latest, name, target)
  }
}
export function contact(book: Book, name: string, value: string) {
  const wallet = address(value)
  return { ...book, contacts: [{ name: label(name), wallet }, ...book.contacts.filter((c) => c.wallet !== wallet)] }
}
function base(owner: string, name: string, version: number, wallets: string[]) {
  if (
    !Array.isArray(wallets) ||
    !wallets.length ||
    wallets.length > 256 ||
    !Number.isSafeInteger(version) ||
    version < 1
  )
    throw Error('Choose 1–256 wallets and a valid version.')
  return { owner: address(owner), name: label(name), version, wallets: wallets.map(address) }
}
export function directory(
  owner: string,
  name: string,
  version: number,
  wallets: string[],
  id: Hex = toHex(crypto.getRandomValues(new Uint8Array(32))),
  issuedAt = Math.floor(Date.now() / 1000),
) {
  const list = base(owner, name, version, wallets)
  if (
    typeof id !== 'string' ||
    !/^0x[0-9a-f]{64}$/.test(id) ||
    !Number.isSafeInteger(issuedAt) ||
    issuedAt <= 0 ||
    issuedAt > 253402300799
  )
    throw Error('Invalid list ID or issue time.')
  const sorted = [...new Set(list.wallets.map((w) => w.toLowerCase()))].sort().map(address)
  return { ...list, wallets: sorted, id, issuedAt }
}
// The first upgrade of a v1 directory retains its identity and high-water mark.
export function listId(list: Directory) {
  return list.id ?? keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'string' }], [list.owner, list.name]))
}
export function sameList(a: Directory, b: Directory) {
  return a.owner === b.owner && listId(a) === listId(b)
}
export function listData(list: ReturnType<typeof directory>) {
  const walletsHash = keccak256(encodeAbiParameters([{ type: 'address[]' }], [list.wallets]))
  return {
    domain: { name: 'Vaipakam Wallet List', version: '2' },
    primaryType: 'VaipakamWalletDirectory',
    types: {
      VaipakamWalletDirectory: [
        { name: 'owner', type: 'address' },
        { name: 'listId', type: 'bytes32' },
        { name: 'name', type: 'string' },
        { name: 'version', type: 'uint64' },
        { name: 'count', type: 'uint16' },
        { name: 'walletsHash', type: 'bytes32' },
        { name: 'issuedAt', type: 'uint64' },
      ],
    },
    message: {
      owner: list.owner,
      listId: list.id,
      name: list.name,
      version: BigInt(list.version),
      count: list.wallets.length,
      walletsHash,
      issuedAt: BigInt(list.issuedAt),
    },
  } as const
}
function legacyDigest(list: Directory) {
  return hashTypedData({
    domain: { name: 'Vaipakam Wallet List', version: '1', chainId: 84532, verifyingContract: originalDiamond },
    primaryType: 'WalletList',
    types: {
      WalletList: [
        { name: 'owner', type: 'address' },
        { name: 'name', type: 'string' },
        { name: 'version', type: 'uint64' },
        { name: 'wallets', type: 'address[]' },
      ],
    },
    message: { ...list, version: BigInt(list.version) },
  })
}
export async function verifyList(raw: string, provider?: EIP1193Provider): Promise<SignedList> {
  if (raw.length > 32000) throw Error('List too large.')
  const { list: l, signature } = JSON.parse(raw)
  const legacy = l.id === undefined && l.issuedAt === undefined
  if (!legacy && (!l.id || !l.issuedAt)) throw Error('Incomplete list metadata.')
  const current = legacy ? undefined : directory(l.owner, l.name, l.version, l.wallets, l.id, l.issuedAt)
  const list = current ?? base(l.owner, l.name, l.version, l.wallets)
  const hash = current ? hashTypedData(listData(current)) : legacyDigest(list)
  if (!(await signedBy(list.owner, hash, signature, provider))) throw Error('Invalid list signature.')
  return { list, signature }
}
export function importList(book: Book, s: SignedList) {
  const prior = book.lists.filter((x) => sameList(x.list, s.list))
  if (prior.some((x) => x.list.version >= s.list.version || (!s.list.id && x.list.id)))
    throw Error('This version or a newer one is already saved.')
  return { ...book, lists: [s, ...book.lists.filter((x) => !sameList(x.list, s.list))] }
}

export function findContacts(contacts: Contact[], query: string) {
  const q = query.trim().toLowerCase()
  return contacts.filter(c => c.name.toLowerCase().includes(q) || c.wallet.toLowerCase().includes(q))
    .sort((a,b) => a.name.localeCompare(b.name) || a.wallet.localeCompare(b.wallet))
}
