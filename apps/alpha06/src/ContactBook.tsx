import { Help } from './help/Guide.tsx'
import { useState, useEffect } from 'react'
import type { Address, EIP1193Provider } from 'viem'
import { Dialog } from "./ui.tsx"
import { findContacts, address, editContact, type EditBook, listId, verifyList, type Book, type SignedList } from './contacts.ts'
import { WalletLists } from './WalletLists.tsx'
import { short } from './model.ts'

export function download(data: string, file: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
  a.download = file
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
}
export type Run = (action: () => Promise<string>) => void
export function ContactBook({
  fragment,
  a,
  p,
  book,
  save,
  choose,
  run,
}: {
  fragment?: string
  a: Address
  p: EIP1193Provider
  book: Book
  save: (edit: EditBook) => Promise<void>
  choose: (a: Address) => void
  run: Run
}) {
  const [name, nick] = useState(''),
    [wallet, edit] = useState('')
  // Keep the edit baseline even when a storage event replaces the live book.
  const [query, search] = useState('')
  const [removal, review] = useState<{ book: Book; wallet: Address; name: string }>()
  const matches = findContacts(book.contacts, query)
  const [original, begin] = useState<Book>()

  function resetContact() {
    begin(undefined)
    nick('')
    edit('')
  }
  const owner = address(a)
  return (
    <>
      <h2>Contacts<Help topic="private/lists"/></h2>
      <p>
        Saved in this browser for this wallet. Clearing site data removes them. Only nicknames you include in a signed
        list are shared.
      </p>
      <div className="privGrid">
        <label>
          Nickname
          <input maxLength={48} value={name} onChange={(e) => nick(e.target.value)} />
        </label>
        <label>
          Wallet address
          <input readOnly={!!original} value={wallet} onChange={(e) => edit(e.target.value.trim())} placeholder="0x…" />
        </label>
      </div>
      <button
        className="primary"
        disabled={!wallet || !name}
        onClick={() =>
          run(async () => {
            if (!original && book.contacts.some((c) => c.wallet.toLowerCase() === wallet.toLowerCase()))
              throw Error('This address is already saved. Choose Edit nickname to rename it.')
            await save(editContact(original ?? { contacts: [], lists: [], sent: [] }, wallet, name))
            resetContact()
            search('')
            return 'Contact saved.'
          })
        }
      >
        Save contact
      </button>
      {original && <button onClick={resetContact}>Discard edit</button>}
      {book.contacts.length > 0 && <label>Find contacts
        <input type="search" value={query} onChange={e=>search(e.target.value)} placeholder="Nickname or address" />
      </label>}
      {book.contacts.length > 0 && !matches.length && <p role="status">No contacts match.</p>}
      {matches.map((c) => (
        <div key={c.wallet} className="privRow">
          <strong><bdi>{c.name}</bdi></strong> <bdi dir="ltr">{c.wallet}</bdi>
          <div className="privActions">
            <button onClick={() => choose(c.wallet)}>Use address</button>
            <button
              onClick={() => {
                begin(book)
                edit(c.wallet)
                nick(c.name)
              }}
            >
              Edit nickname
            </button>
            <button onClick={() => review({book, ...c})}>Remove</button>
          </div>
        </div>
      ))}
      {removal && <Dialog title="Remove this contact?" close={()=>review(undefined)}>
        <p><strong><bdi>{removal.name}</bdi></strong></p>
        <p style={{overflowWrap:'anywhere'}} dir="ltr">{removal.wallet}</p>
        <p>This removes the nickname from this browser. Existing offers and signed wallet lists stay unchanged.</p>
        <div className="privActions">
          <button onClick={()=>review(undefined)}>Keep contact</button>
          <button onClick={()=>{
            review(undefined)
            run(async () => {
              await save(editContact(removal.book, removal.wallet))
              if (wallet.toLowerCase() === removal.wallet.toLowerCase()) resetContact()
              search('')
              return 'Contact removed. Existing offers and exported lists are unchanged.'
            })
          }}>Remove contact</button>
        </div>
      </Dialog>}
      <WalletLists
        fragment={fragment}
        owner={owner}
        p={p}
        book={book}
        save={save}
        run={run}
        choose={choose}
        download={download}
        older={(start) =>
          book.lists.map((s) => (
            <Saved key={s.signature} s={s} p={p} choose={choose} owner={owner} edit={() => start(s.list)} />
          ))
        }
      />
    </>
  )
}

function Metadata({ s }: { s: SignedList }) {
  return (
    <p>
      List ID · {listId(s.list)}
      <br />
      {s.list.issuedAt
        ? 'Issued ' + new Date(1000 * s.list.issuedAt).toLocaleString()
        : 'Earlier signing format · issue time unavailable'}
    </p>
  )
}
function Saved({
  s,
  owner,
  p,
  choose,
  edit,
}: {
  s: SignedList
  owner: Address
  p: EIP1193Provider
  choose: (w: Address) => void
  edit: () => void
}) {
  const [open, set] = useState(false)
  const [valid, show] = useState<SignedList>()
  const [error, fail] = useState(false)
  useEffect(() => {
    let live = true
    show(undefined)
    fail(false)
    if (open && p)
      void verifyList(JSON.stringify(s), p)
        .then((x) => {
          if (live) show(x)
        })
        .catch(() => {
          if (live) fail(true)
        })
    return () => {
      live = false
    }
  }, [s, open, p])
  return (
    <details className="privRow" onToggle={(e) => set(e.currentTarget.open)}>
      <summary>
        Older format · {s.list.name} · v{s.list.version} · {short(s.list.owner)}
      </summary>
      {!valid ? (
        <p>
          {error ? 'Unverified. Check the signing wallet on Base Sepolia and reopen the list.' : 'Checking signature…'}
        </p>
      ) : (
        <>
          <p>Signed by {valid.list.owner}</p>
          <Metadata s={valid} />
          {valid.list.wallets.map((w) => (
            <button key={w} onClick={() => choose(w)}>
              {w}
            </button>
          ))}
          <div className="privActions">
            <p>Read-only. Reissuing creates a separate list at version 1. The original stays here.</p>
            {valid.list.owner === owner && <button onClick={edit}>Reissue list</button>}
          </div>
        </>
      )}
    </details>
  )
}
