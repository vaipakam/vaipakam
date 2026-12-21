import {
  newListId,
  readList,
  readSignedList,
  checkListSignature,
  type SharedList,
  type SignedList,
  type ListWallet,
  type ListProblem,
} from '@vaipakam/wallet-lists'
import { looksAlike } from '@vaipakam/wallet-lists/lookalike'
import type { Address } from 'viem'
import type { Book, Directory } from './contacts.ts'

export function reissue(owner: Address, old: Directory, book: Book) {
  if (owner !== old.owner) throw Error('Only the owner can reissue this list.')
  return [...new Set(old.wallets)].map((wallet) => ({
    wallet,
    nickname: book.contacts.find((c) => c.wallet === wallet)?.name ?? '',
  }))
}

export function revision(book: Book, list: SharedList) {
  return book.shared?.find((x) => x.list.owner === list.owner && x.list.listId === list.listId)
}

const reasons: Record<ListProblem, string> = {
  malformed: 'Check the list format, addresses and names. Use single spaces with no leading or trailing spaces.',
  duplicate: 'Each wallet can appear only once.',
  ownerListed: 'Remove your own wallet before signing.',
  lookalike: 'Two addresses look alike. Check their first and last digits and remove one.',
  tooMany: 'Choose up to 256 wallets.',
  empty: 'Choose at least one wallet.',
  version: 'Unsupported wallet list format.',
}
function visible(list: SharedList | { problem: ListProblem }) {
  if ('problem' in list) throw Error(reasons[list.problem])
  if ([list.name, ...list.wallets.map((w) => w.nickname)].some((t) => /[\p{Cc}\p{Cf}]/u.test(t)))
    throw Error('Names must contain visible characters only.')
  return list
}
export function checked(result: SignedList | { problem: ListProblem }) {
  if ('problem' in result) throw Error(reasons[result.problem])
  visible(result.list)
  return result
}

export function draft(owner: Address, name: string, wallets: ListWallet[], prior?: SharedList) {
  if (prior && prior.owner !== owner) throw Error('Only the owner can update this list.')
  const list = {
    owner,
    name,
    wallets,
    listId: prior?.listId ?? newListId(),
    version: (prior?.version ?? 0) + 1,
    issuedAt: Math.floor(Date.now() / 1000),
  }
  return visible(readList(list))
}

export async function verified(s: SignedList, client: Parameters<typeof checkListSignature>[0]) {
  const parsed = checked(readSignedList({ ...s, v: 1 }))
  const status = await checkListSignature(client, parsed).catch(() => 'unverified')
  if (status !== 'valid') throw Error('Unverified list. Check the signature and the owner’s account on Base Sepolia.')
  return parsed
}

export function suggestion(book: Book, wallet: Address, reader: Address) {
  const local = book.contacts.find((c) => c.wallet === wallet)
  if (local) return 'Keep ' + local.name
  if (wallet === reader) return 'Your wallet · skipped'
  if (book.contacts.some((c) => looksAlike(c.wallet, wallet))) return 'Similar to a saved address · skipped'
  return 'Add contact'
}

// Commit under the wallet lock, against exactly the revision the reader saw.
export function saveRevision(latest: Book, s: SignedList, prior?: SignedList, reader?: Address, reviewed?: Book) {
  const current = revision(latest, s.list)
  if (current && current.list.version >= s.list.version) throw Error('This version or a newer one is already saved.')
  if (current?.signature !== prior?.signature || current?.list.version !== prior?.list.version)
    throw Error('The list changed. Review the latest version before saving.')
  const contacts = [...latest.contacts]
  if (reader)
    for (const { wallet, nickname } of s.list.wallets) {
      if (reviewed && suggestion(reviewed, wallet, reader) !== suggestion(latest, wallet, reader))
        throw Error('Contacts changed. Review the list again before saving.')
      if (suggestion(latest, wallet, reader) === 'Add contact') contacts.push({ wallet, name: nickname })
    }
  return { ...latest, contacts, shared: [s, ...(latest.shared ?? []).filter((x) => x !== current)] }
}
