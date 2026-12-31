import { useContext, useEffect, useState } from 'react'
import type { Address, EIP1193Provider } from 'viem'
import { useWalletProvider } from './walletContext.ts'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { exact, pct, short, type Pair } from './model.ts'
import { homeFundingBook } from './automatic.ts'
import { fundingOptions, potentialFunding, type FundingBook } from './homeFunding.ts'
import { fundingWords } from './fundingWords.ts'
import { Help } from './help/Guide.tsx'

type Props = Parameters<typeof fundingOptions>[1] & { pair: Pair; time: number }

export default function HomeFunding({ pair, time, ...draft }: Props) {
  const { account } = draft
  const provider = useWalletProvider()
  const t = useDisplayText()
  const w = fundingWords[useContext(DisplayLanguage)]
  const [revision, retry] = useState(0)
  const [snapshot, set] = useState<{
    provider: EIP1193Provider
    account: Address
    pair: Pair
    book: FundingBook | null
  }>()
  useEffect(() => {
    let controller: AbortController | undefined
    async function reload() {
      controller?.abort()
      set(undefined)
      if (!provider || document.hidden) return
      controller = new AbortController()
      const { signal } = controller
      const timeout = setTimeout(() => {
        controller?.abort()
        set({ provider, account, pair, book: null })
      }, 15000)
      signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
      const book = await homeFundingBook(pair, account, provider, signal).catch(() => null)
      clearTimeout(timeout)
      if (!signal.aborted) set({ provider, account, pair, book })
    }
    void reload()
    const timer = setInterval(reload, 60000)
    window.addEventListener('market-change', reload)
    document.addEventListener('visibilitychange', reload)
    return () => {
      clearInterval(timer)
      controller?.abort()
      window.removeEventListener('market-change', reload)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [provider, account, pair, revision])
  const current = !provider
    ? null
    : snapshot?.account === account && snapshot.provider === provider && snapshot.pair === pair
      ? snapshot.book
      : undefined
  const book = current && Math.abs(time / 1000 - Number(current.timestamp)) > 120 ? null : current
  const rows = book ? fundingOptions(book, draft) : []
  return (
    <section className="homeFunding">
      <div className="quickHead">
        <h3>
          Auto-lend <Help topic="lending/auto-lend" />
        </h3>
        <button type="button" onClick={() => retry((n) => n + 1)} disabled={book === undefined}>
          {t('Refresh')}
        </button>
      </div>
      <small role="status">
        {book === undefined ? (
          t('Loading…')
        ) : !book ? (
          w[4]
        ) : (
          <>
            {rows.length ? w[0] : w[2]} · {new Date(Number(book.timestamp) * 1000).toLocaleTimeString()}
            {book.limited && <> · {w[3]}</>}
          </>
        )}
      </small>
      {rows.length > 0 && (
        <>
          <div className="fundingTotal">
            <small>{w[6]}</small>
            <strong dir="ltr">{exact(potentialFunding(rows, draft.amount))} / {exact(draft.amount)} {pair.coin}</strong>
          </div>
          <ul>
            {rows.map((row) => (
              <li key={row.owner}>
                <div>
                  <strong>
                    <bdi>
                      {exact(row.size)} {pair.coin}
                    </bdi>
                  </strong>
                  <small>
                    <bdi dir="ltr">
                      {short(row.owner)} · #{row.slot + 1}
                    </bdi>
                  </small>
                </div>
                <div>
                  <b dir="ltr">{pct(row.rate)}</b>
                  <small>{w[5]}</small>
                </div>
              </li>
            ))}
          </ul>
          <small>{w[1]}</small>
        </>
      )}
    </section>
  )
}
