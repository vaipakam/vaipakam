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
export type Directory = { owner: Address; name: string; version: number; wallets: Address[] }
export type SignedList = { list: Directory; signature: Hex }
export type Book = { contacts: Contact[]; lists: SignedList[]; sent: string[] }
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
export function directory(owner: string, name: string, version: number, wallets: string[]): Directory {
  if (
    !Array.isArray(wallets) ||
    !wallets.length ||
    wallets.length > 256 ||
    !Number.isSafeInteger(version) ||
    version < 1
  )
    throw Error('Choose 1–256 wallets and a valid version.')
  const normalized = wallets.map(address)
  if (new Set(normalized).size !== normalized.length) throw Error('Remove duplicate addresses.')
  return { owner: address(owner), name: label(name), version, wallets: normalized }
}
export function listData(list: Directory, contract: Address) {
  return {
    domain: { name: 'Vaipakam Wallet List', version: '1', chainId: 84532, verifyingContract: contract },
    types: {
      WalletList: [
        { name: 'owner', type: 'address' },
        { name: 'name', type: 'string' },
        { name: 'version', type: 'uint64' },
        { name: 'wallets', type: 'address[]' },
      ],
    },
    primaryType: 'WalletList',
    message: { ...list, version: BigInt(list.version) },
  } as const
}
export async function verifyList(raw: string, contract: Address, provider?: EIP1193Provider) {
  if (raw.length > 32000) throw Error('List too large.')
  const { list: l, signature } = JSON.parse(raw)
  const list = directory(l.owner, l.name, l.version, l.wallets)
  if (!(await signedBy(list.owner, hashTypedData(listData(list, contract)), signature, provider)))
    throw Error('Invalid list signature.')
  return { list, signature } as SignedList
}
export function importList(book: Book, s: SignedList) {
  const { owner, name, version } = s.list
  const other = book.lists.filter((x) => x.list.owner !== owner || x.list.name !== name)
  if (book.lists.some((x) => x.list.owner === owner && x.list.name === name && x.list.version >= version))
    throw Error('This version or a newer one is already saved.')
  return { ...book, lists: [s, ...other] }
}
