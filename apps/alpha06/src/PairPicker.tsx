import { ruleText } from './ruleCopy.ts'
import { useContext, useState, useRef, useLayoutEffect } from 'react'
import { Check, ChevronDown, Search, X } from 'lucide-react'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { Dialog, Identity } from './ui.tsx'
import type { Pair } from './model.ts'
import { quickWords } from './quickWords.ts'

type Props = {
  rows: { pair: Pair; count: number }[]
  selected?: Pair
  loaded: boolean
  choose: (id: string) => void
}

export function PairPicker({ rows, selected, loaded, choose }: Props) {
  const t = useDisplayText()
  const locale = useContext(DisplayLanguage)
  const [label, title] = quickWords[locale]
  const [open, show] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => { if (open) field.current?.focus() }, [open])
  const [query, search] = useState('')
  const text = query.trim().toLowerCase()
  const terms = text.split(/\s+/)
  const matches = rows.filter(({ pair }) => {
    if (/[/-]/.test(text)) return pair.id.toLowerCase().includes(text.replace(/\s/g, '').replace('/', '-'))
    return terms.every(term => pair.id.toLowerCase().includes(term))
  })
  function close() {
    show(false)
    search('')
  }
  return (
    <div className="pairPicker">
      <button className="pairTrigger" aria-haspopup="dialog" aria-expanded={open} onClick={() => show(true)}>
        <span>
          <small>{t('Loan asset')} / {t('Collateral asset')}</small>
          {selected ? <bdi dir="ltr"><Identity pair={selected} /></bdi> : <strong>{title}</strong>}
        </span>
        <ChevronDown />
      </button>
      {open && (
        <Dialog topic="markets/pair" title={title} close={close}>
          <div className="pairSearch">
            <Search aria-hidden />
            <input type="search" ref={field} aria-label={t('Search markets')} placeholder={t('Search markets')}
              value={query} onChange={e => search(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  e.currentTarget.closest('dialog')?.querySelector<HTMLButtonElement>('.pairOptions button')?.focus()
                }
              }} />
          </div>
          <small className="pairLegend">{label}</small>
          <div className="pairOptions" onKeyDown={e => {
            if (!(e.target instanceof HTMLButtonElement)) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const next = e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling
              if (next instanceof HTMLButtonElement) next.focus()
              else if (e.key === 'ArrowUp') e.currentTarget.closest('dialog')?.querySelector('input')?.focus()
            }
          }}>
            {matches.map(({pair, count}) => (
              <button key={pair.id} aria-pressed={selected?.id === pair.id}
                onClick={() => { choose(pair.id); close() }}>
                <bdi dir="ltr"><Identity pair={pair} /></bdi>
                {selected?.id === pair.id && <Check aria-hidden />}
                {loaded && <span className="pairCount" data-empty={!count} aria-label={t('Open orders') + ' · ' + count}>{count}</span>}
              </button>
            ))}
            {!matches.length && <p role="status">{t('No matching markets.')}</p>}
          </div>
          {!loaded && <small role="status">{t('Waiting for market data')}</small>}
          {selected && <button className="clearPair" onClick={() => { choose(''); close() }}><X />{ruleText(locale)('Clear')}</button>}
        </Dialog>
      )}
    </div>
  )
}
