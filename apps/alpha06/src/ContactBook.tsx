import { useState, useEffect } from 'react'
import type { Address, EIP1193Provider } from 'viem'
import {
  address,
  editContact,
  type EditBook,
  directory,
  importList,
  listData,
  listId,
  sameList,
  verifyList,
  type Book,
  type SignedList,
} from './contacts.ts'
import { clients } from './protocol.ts'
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
  a,
  p,
  book,
  save,
  choose,
  run,
}: {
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
  const [original, begin] = useState<Book>()
  const [editingList, beginList] = useState<SignedList>()
  function resetContact() {
    begin(undefined)
    nick('')
    edit('')
  }
  function resetList() {
    beginList(undefined)
    pick([])
    rename('')
  }
  const [title, rename] = useState(''),
    [picked, pick] = useState<Address[]>([])
  const [incoming, preview] = useState<SignedList>()
  const owner = address(a)
  const prior = editingList && book.lists.find((x) => sameList(x.list, editingList.list))
  return (
    <>
      <h2>Contacts</h2>
      <p>Saved in this browser for this wallet. Clearing site data removes them. Nicknames stay here.</p>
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
            return 'Contact saved.'
          })
        }
      >
        Save contact
      </button>
      {original && <button onClick={resetContact}>Discard edit</button>}
      {book.contacts.map((c) => (
        <div key={c.wallet} className="privRow">
          <strong>{c.name}</strong> {c.wallet}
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
            <button
              onClick={() =>
                run(async () => {
                  await save(editContact(book, c.wallet))
                  pick(picked.filter((x) => x !== c.wallet))
                  return 'Contact removed. Existing offers and exported lists are unchanged.'
                })
              }
            >
              Remove
            </button>
          </div>
        </div>
      ))}
      <h2>Signed wallet lists</h2>
      <p>
        Share addresses by file. Everyone with the file sees all included addresses. A signature confirms who published
        it. A list only helps you pick an address. It grants no spending rights and cannot change a signed offer. Smart
        account signatures are checked on Base Sepolia.
      </p>
      <label>
        Import signed list
        <input
          type="file"
          accept=".json"
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            preview(undefined)
            if (file)
              run(async () => {
                if (file.size > 32000) throw Error('List too large.')
                preview(await verifyList(await file.text(), p))
                return 'Verify the owner address before saving.'
              })
          }}
        />
      </label>
      {incoming && (
        <div className="privRow">
          <strong>
            {incoming.list.name} · Version {incoming.list.version}
          </strong>
          <p>Signed by {incoming.list.owner}</p>
          <Metadata s={incoming} />
          {book.lists.some((x) => sameList(x.list, incoming.list)) && (
            <p>This replaces the saved version of this list.</p>
          )}
          {incoming.list.wallets.map((w) => (
            <div key={w}>{w}</div>
          ))}
          <button
            onClick={() =>
              run(async () => {
                const verified = await verifyList(JSON.stringify(incoming), p)
                await save((latest) => importList(latest, verified))
                preview(undefined)
                return 'List saved.'
              })
            }
          >
            Import {incoming.list.wallets.length} wallets
          </button>
        </div>
      )}
      {book.lists.map((s) => (
        <Saved
          key={s.list.owner + listId(s.list) + s.signature}
          s={s}
          owner={owner}
          p={p}
          choose={choose}
          edit={() => {
            beginList(s)
            rename(s.list.name)
            pick(s.list.wallets)
          }}
        />
      ))}
      <h3>Create or update a list</h3>
      <label>
        List name
        <input value={title} maxLength={48} onChange={(e) => rename(e.target.value)} />
      </label>
      {editingList && <button onClick={resetList}>Discard list changes</button>}
      {[...new Set([...book.contacts.map((c) => c.wallet), ...picked])].map((w) => (
        <label key={w} className="privCheck">
          <input
            type="checkbox"
            checked={picked.includes(w)}
            onChange={(e) => pick(e.target.checked ? [...picked, w] : picked.filter((x) => x !== w))}
          />
          {book.contacts.find((c) => c.wallet === w)?.name} {w}
        </label>
      ))}
      <button
        disabled={!picked.length || picked.length > 256 || !title.trim()}
        onClick={() =>
          run(async () => {
            if (prior?.signature !== editingList?.signature)
              throw Error('A saved version exists. Open the latest list and choose Edit list.')
            const list = directory(
              owner,
              title,
              (prior?.list.version ?? 0) + 1,
              picked,
              editingList ? listId(editingList.list) : undefined,
            )
            const { guard, wallet } = clients(p, a)
            await guard()
            const signature = await wallet.signTypedData(listData(list))
            const signed = await verifyList(JSON.stringify({ list, signature }), p)
            await save((latest) => {
              if (latest.lists.find((x) => sameList(x.list, list))?.signature !== editingList?.signature)
                throw Error('The saved list changed. Reopen the latest version.')
              return importList(latest, signed)
            })
            download(JSON.stringify(signed), 'wallet-list.json')
            resetList()
            return 'List signed and saved. Export another copy at any time.'
          })
        }
      >
        Sign and export v{(prior?.list.version ?? 0) + 1} · {picked.length}/256
      </button>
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
        {s.list.name} · v{s.list.version} · {short(s.list.owner)}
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
            <button onClick={() => download(JSON.stringify(valid), 'wallet-list.json')}>Export file</button>
            {valid.list.owner === owner && <button onClick={edit}>Edit list</button>}
          </div>
        </>
      )}
    </details>
  )
}
