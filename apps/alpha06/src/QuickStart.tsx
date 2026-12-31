import { useContext, useState, useEffect, lazy, Suspense } from 'react'
import type { Address } from 'viem'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { network } from './chains.ts'
import { Badge } from './Networks.tsx'
import { pairs, type Feed } from './model.ts'
import type { Trade } from './protocol.ts'
import { busyPairs } from './quickMatch.ts'
import { quickWords } from './quickWords.ts'
import type { HomeSearch } from './orderLimits.ts'
import './quick.css'

const SimpleOrder = lazy(() => import('./SimpleOrder.tsx'))

export type Props = {
  previous?: HomeSearch
  advanced: (search: HomeSearch) => void
  feed?: Feed
  account?: Address
  review: (trade: Trade) => void
  connect: () => void
}

export function QuickStart(props: Props) {
  const t = useDisplayText()
  const words = quickWords[useContext(DisplayLanguage)]
  const [lend, side] = useState(props.previous?.lend ?? true)
  const [id, choose] = useState(props.previous?.pair.id ?? '')
  const [time, tick] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 10000)
    return () => clearInterval(timer)
  }, [])
  const ranked = busyPairs(pairs, props.feed?.orders ?? [], time / 1000)
  const pair = pairs.find((p) => p.id === id)
  return (
    <section className="panel quick">
      <div className="quickHead">
        <div className="switch">
          {[true, false].map((value) => (
            <button key={String(value)} aria-pressed={lend === value} onClick={() => side(value)}>
              {t(value ? 'Lend' : 'Borrow')}
            </button>
          ))}
        </div>
        <Badge id={network.id} />
      </div>
      <label>
        {words[0]}
        <select value={id} onChange={(e) => choose(e.target.value)}>
          <option value="">{words[1]}</option>
          {ranked.map(({ pair: p, count }) => (
            <option key={p.id} value={p.id}>
              {p.coin} / {p.pledge}
              {props.feed ? ' · ' + count : ''}
            </option>
          ))}
        </select>
      </label>
      {pair && (
        <Suspense fallback={<p role="status">{t('Loading…')}</p>}>
          <SimpleOrder key={pair.id + String(lend)} {...props} pair={pair} lend={lend} time={time} />
        </Suspense>
      )}
      <div className="quickFoot">
        <a href={'#/markets/' + (pair ? pair.id + (lend ? '/lend' : '/borrow') : lend ? 'lend' : 'borrow')}>
          {words[2]} →
        </a>
        <a href="#/markets/rent">{t('NFT rentals')} →</a>
      </div>
    </section>
  )
}
