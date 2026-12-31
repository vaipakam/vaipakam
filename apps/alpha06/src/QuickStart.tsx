import { PairPicker } from './PairPicker.tsx'
import { useContext, useState, lazy, Suspense } from 'react'
import type { Address } from 'viem'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { network } from './chains.ts'
import { Badge } from './Networks.tsx'
import { pairs, type Feed } from './model.ts'
import type { Trade } from './protocol.ts'
import type { busyPairs } from './quickMatch.ts'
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

export function QuickStart({ time, ranked, ...props }: Props & { time: number; ranked: ReturnType<typeof busyPairs> }) {
  const t = useDisplayText()
  const words = quickWords[useContext(DisplayLanguage)]
  const [lend, side] = useState(props.previous?.lend ?? true)
  const [id, choose] = useState(props.previous?.pair.id ?? '')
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
      <PairPicker rows={ranked} loaded={!!props.feed} selected={pair} choose={choose} />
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
