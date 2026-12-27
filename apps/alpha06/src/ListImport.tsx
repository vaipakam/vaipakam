import { useState } from 'react'
import { parseListFragment, readListFile, type SignedList } from '@vaipakam/wallet-lists'
import { checked, revision, saveRevision, suggestion, verified } from './listModel.ts'
import { clients } from './protocol.ts'
import type { ListProps } from './WalletLists.tsx'

export function ListImport({ book, owner, p, save, run, fragment }: ListProps) {
  const [link, setLink] = useState(fragment ?? '')
  const [review, set] = useState<{ s: SignedList; prior?: SignedList }>()
  const [error, fail] = useState('')
  const before = review?.prior?.list.wallets ?? []
  const after = review?.s.list.wallets ?? []
  const removed = before.filter((w) => !after.some((x) => x.wallet === w.wallet))
  async function verify(s: SignedList) {
    const { guard, client } = clients(p, owner)
    await guard()
    const signed = await verified(s, client)
    await guard()
    return signed
  }
  function inspect(file?: File) {
    set(undefined)
    fail('')
    run(async () => {
      try {
        if (file && file.size > 131072) throw Error('List file exceeds 128 KB.')
        const hash = link.slice(link.indexOf('#') + 1)
        if (!file && hash.length > 90000) throw Error('Link too large. Ask for a file.')
        const s = await verify(checked(file ? readListFile(await file.text()) : await parseListFragment(hash)))
        const prior = revision(book, s.list)
        if (prior && prior.list.version >= s.list.version) throw Error('This version or a newer one is already saved.')
        set({ s, prior })
        return 'Check the owner and addresses before saving.'
      } catch (e) {
        const message =
          e instanceof Error && e.constructor === Error && e.message.length < 145
            ? e.message
            : 'Unverified. Check the file, wallet and network.'
        fail(message)
        return message
      }
    })
  }
  return (
    <div className="privRow">
      <strong>Import a wallet list</strong>
      <p>Check the signer before saving. Smart accounts are checked on Base Sepolia.</p>
      <label>
        List link
        <input
          value={link}
          placeholder="Paste a shared link"
          onChange={(e) => {
            setLink(e.target.value)
            set(undefined)
            fail('')
          }}
        />
      </label>
      <button disabled={!link} onClick={() => inspect()}>
        Review link
      </button>
      <label>
        Import signed list
        <input
          type="file"
          accept=".json"
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) inspect(f)
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      {review && (
        <>
          <h3>
            {review.s.list.name} · Version {review.s.list.version}
          </h3>
          <p>Signed by {review.s.list.owner}</p>
          <p>List ID · {review.s.list.listId}</p>
          {review.prior && (
            <p>
              Replaces {review.prior.list.name} v{review.prior.list.version}. Removed wallets stay in your contacts.
            </p>
          )}
          <p>
            {after.length} {after.length === 1 ? 'wallet' : 'wallets'} · {after.filter(w => !before.some(b => b.wallet === w.wallet)).length} added
            {' · '}{removed.length} removed
            {' · '}{after.filter(w => before.some(b => b.wallet === w.wallet && b.nickname !== w.nickname)).length} renamed
          </p>
          {after.map(({ wallet, nickname }) => {
            const old = before.find((w) => w.wallet === wallet)
            return (
              <p key={wallet}>
                <strong>
                  {old ? (old.nickname === nickname ? 'Unchanged' : 'Renamed from ' + old.nickname) : 'Added'} ·{' '}
                  {nickname}
                </strong>
                <br />
                {wallet}
                <br />
                {suggestion(book, wallet, owner)}
              </p>
            )
          })}
          {removed.map((w) => (
            <p key={w.wallet}>
              Removed · {w.nickname}
              <br />
              {w.wallet}
            </p>
          ))}
          <p>New contacts use the suggested nickname. Your saved names stay unchanged.</p>
          <button
            className="primary"
            onClick={() =>
              run(async () => {
                const s = await verify(review.s)
                await save((latest) => saveRevision(latest, s, review.prior, owner, book))
                set(undefined)
                setLink('')
                return 'List saved.'
              })
            }
          >
            Save list and new contacts
          </button>
          <button onClick={() => set(undefined)}>Cancel import</button>
        </>
      )}
    </div>
  )
}
