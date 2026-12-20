import { useState } from 'react'
import type { Address, EIP1193Provider } from 'viem'
import {
  address,
  editContact,
  type EditBook,
  directory,
  importList,
  listData,
  verifyList,
  type Book,
  type SignedList,
} from './contacts.ts'
import { clients, diamond } from './protocol.ts'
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
  const prior = book.lists.find((x) => x.list.owner === owner && x.list.name === title.trim())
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
        it. It grants no spending rights.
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
                preview(await verifyList(await file.text(), diamond, p))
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
          {incoming.list.wallets.map((w) => (
            <div key={w}>{w}</div>
          ))}
          <button
            onClick={() =>
              run(async () => {
                await save((latest) => importList(latest, incoming))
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
        <details key={s.list.owner + s.list.name} className="privRow">
          <summary>
            {s.list.name} · v{s.list.version} · {short(s.list.owner)}
          </summary>
          <p>Signed by {s.list.owner}</p>
          {s.list.wallets.map((w) => (
            <button key={w} onClick={() => choose(w)}>
              {w}
            </button>
          ))}
          <div className="privActions">
            <button onClick={() => download(JSON.stringify(s), 'wallet-list.json')}>Export file</button>
            {s.list.owner === owner && (
              <button
                onClick={() => {
                  beginList(s)
                  rename(s.list.name)
                  pick(s.list.wallets)
                }}
              >
                Edit list
              </button>
            )}
          </div>
        </details>
      ))}
      <h3>Create or update a list</h3>
      <label>
        List name
        <input readOnly={!!editingList} value={title} maxLength={48} onChange={(e) => rename(e.target.value)} />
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
            const list = directory(owner, title, (prior?.list.version ?? 0) + 1, picked)
            const { guard, wallet } = clients(p, a)
            await guard()
            const signature = await wallet.signTypedData(listData(list, diamond))
            const signed = await verifyList(JSON.stringify({ list, signature }), diamond, p)
            await save((latest) => {
              if (
                latest.lists.find((x) => x.list.owner === owner && x.list.name === list.name)?.signature !==
                editingList?.signature
              )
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
