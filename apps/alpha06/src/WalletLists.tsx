import { Help } from './help/Guide.tsx'
import { useState, useEffect, type ReactNode } from 'react'
import { ListImport } from './ListImport.tsx'
import {
  listFragment,
  listFileText,
  sharedListTypedData,
  type SignedList,
  type ListWallet,
} from '@vaipakam/wallet-lists'
import type { Address, EIP1193Provider } from 'viem'
import type { Book, Directory, EditBook } from './contacts.ts'
import type { Run } from './ContactBook.tsx'
import { clients } from './protocol.ts'
import { short } from './model.ts'
import { draft, reissue, revision, saveRevision, verified } from './listModel.ts'

export type ListProps = {
  fragment?: string
  owner: Address
  p: EIP1193Provider
  book: Book
  save: (edit: EditBook) => Promise<void>
  run: Run
  choose: (w: Address) => void
  download: (data: string, file: string) => void
  older: (start: (list: Directory) => void) => ReactNode
}
export function WalletLists(props: ListProps) {
  const { owner, p, book, save, run, download, older } = props
  const [prior, update] = useState<SignedList>()
  const [title, rename] = useState('')
  const [picked, pick] = useState<ListWallet[]>([])
  const [legacy, setLegacy] = useState(false)
  function start(s?: SignedList, old?: Directory) {
    update(s)
    setLegacy(!!old)
    rename(s?.list.name ?? old?.name ?? '')
    pick(s?.list.wallets ?? (old ? reissue(owner, old, book) : []))
    if (s || old) document.getElementById('list-editor')?.scrollIntoView()
  }
  return (
    <>
      <h2>Signed wallet lists<Help topic="private/lists"/></h2>
      <p>
        Anyone with the link or file can see the list name, addresses and nicknames. Lists help you choose a recipient.
        They grant no spending rights and cannot change an offer.
      </p>
      <ListImport {...props} />
      {older((old) => start(undefined, old))}
      {book.shared?.map((s) => (
        <SavedList
          key={s.list.owner + s.list.listId + s.list.version + s.signature}
          {...props}
          s={s}
          edit={() => start(s)}
        />
      ))}
      <h3 id="list-editor">{legacy ? 'Reissue as a new list' : prior ? 'Update your list' : 'Create a list'}</h3>
      {(legacy || prior) && <button onClick={() => start()}>Discard list changes</button>}
      <label>
        List name
        <input maxLength={60} value={title} onChange={(e) => rename(e.target.value)} />
      </label>
      <p>Choose up to 256 wallets. Review the names you share. Editing them here keeps your contacts unchanged.</p>
      {[
        ...new Set([...book.contacts.map((c) => c.wallet).filter((w) => w !== owner), ...picked.map((w) => w.wallet)]),
      ].map((wallet) => {
        const entry = picked.find((w) => w.wallet === wallet)
        const nickname = book.contacts.find((c) => c.wallet === wallet)?.name ?? ''
        return (
          <div key={wallet}>
            <label className="privCheck">
              <input
                type="checkbox"
                checked={!!entry}
                onChange={(e) =>
                  pick(e.target.checked ? [...picked, { wallet, nickname }] : picked.filter((w) => w.wallet !== wallet))
                }
              />
              <span>
                {nickname} {wallet}
              </span>
            </label>
            {entry && (
              <label>
                Shared nickname · 1–40 characters
                <input
                  maxLength={40}
                  value={entry.nickname}
                  onChange={(e) => pick(picked.map((w) => (w === entry ? { wallet, nickname: e.target.value } : w)))}
                />
              </label>
            )}
          </div>
        )
      })}
      <button
        className="primary"
        disabled={
          !title || !picked.length || picked.length > 256 || picked.some((w) => !w.nickname || w.nickname.length > 40)
        }
        onClick={() =>
          run(async () => {
            const list = draft(owner, title, picked, prior?.list)
            if (revision(book, list)?.signature !== prior?.signature)
              throw Error('Open the latest list before signing.')
            const { client, guard, wallet } = clients(p, owner)
            await guard()
            const signature = await wallet.signTypedData(sharedListTypedData(list))
            await guard()
            const s = await verified({ list, signature }, client)
            await save((latest) => saveRevision(latest, s, prior))
            download(listFileText(s), 'wallet-list.json')
            start()
            return 'List signed and saved. Share the new version with your recipients.'
          })
        }
      >
        Sign and export v{(prior?.list.version ?? 0) + 1} · {picked.length}/256
      </button>
    </>
  )
}

function SavedList({
  s,
  owner,
  p,
  edit,
  choose,
  download,
  book,
  run,
}: ListProps & { s: SignedList; edit: () => void }) {
  const [open, toggle] = useState(false)
  const [valid, set] = useState<SignedList | null>()
  useEffect(() => {
    let live = true
    set(undefined)
    if (open) {
      const { client, guard } = clients(p, owner)
      void guard()
        .then(() => verified(s, client))
        .then((x) => {
          if (live) set(x)
        })
        .catch(() => {
          if (live) set(null)
        })
    }
    return () => {
      live = false
    }
  }, [s, open, p, owner])
  return (
    <details className="privRow" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>
        {s.list.name} · v{s.list.version} · {short(s.list.owner)}
      </summary>
      {!valid ? (
        <p>{valid === null ? 'Unverified. Check your network and reopen the list.' : 'Checking signature…'}</p>
      ) : (
        <>
          <p>Signed by {valid.list.owner}</p>
          <p>
            List ID · {valid.list.listId} <br />
            Issued {new Date(valid.list.issuedAt * 1000).toLocaleString()}
          </p>
          {valid.list.wallets.map(({ wallet, nickname }) => (
            <div key={wallet}>
              <button onClick={() => choose(wallet)}>
                {book.contacts.find((c) => c.wallet === wallet)?.name ?? nickname} · {wallet}
              </button>
            </div>
          ))}
          <div className="privActions">
            <button onClick={() => download(listFileText(valid), 'wallet-list.json')}>Export file</button>
            <button
              onClick={() =>
                run(async () => {
                  if (new TextEncoder().encode(JSON.stringify({ v: 1, ...valid })).length > 65536)
                    throw Error('This list is too large for a link. Export the file instead.')
                  const fragment = await listFragment(valid)
                  await navigator.clipboard.writeText(location.origin + '/?network=84532#' + fragment)
                  return 'Link copied. Anyone with it can read the names and addresses.'
                })
              }
            >
              Copy list link
            </button>
            {valid.list.owner === owner && <button onClick={edit}>Edit list</button>}
          </div>
        </>
      )}
    </details>
  )
}
