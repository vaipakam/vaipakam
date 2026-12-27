import { useDisplayText } from './displayContext.ts'
import { Help } from './help/Guide.tsx'
import type { Network } from './chains.ts'
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { type Pair, type SymbolName, type Loan, number, pct, units, pairs } from './model.ts'

export function Token({ coin }: { coin: SymbolName }) {
  return (
    <svg className="token" viewBox="0 0 36 36" aria-hidden>
      <circle
        cx="18"
        cy="18"
        r="18"
        fill={{ WETH: '#383a55', mWETH: '#687ee9', tLIQ: '#137d72', mUSDC: '#2675cf' }[coin]}
      />
      {coin === 'mWETH' || coin === 'WETH' ? (
        <>
          <path fill="white" d="M18 4 10 18l8 5 8-5zM10 20l8 12 8-12-8 5z" />
          <path opacity=".28" d="M18 4v19l8-5zM18 25v7l8-12z" />
        </>
      ) : coin === 'tLIQ' ? (
        <path fill="#80ffe0" d="M18 5C14 12 9 16 9 22a9 9 0 0 0 18 0c0-6-5-10-9-17m-5 15q1 6 8 7-9 3-8-7" />
      ) : (
        <>
          <path d="M13 7a12 12 0 0 0 0 22M23 7a12 12 0 0 1 0 22" fill="none" stroke="white" strokeWidth="2" />
          <text x="18" y="25" fill="white" fontSize="20" textAnchor="middle">
            $
          </text>
        </>
      )}
    </svg>
  )
}
export function Identity({ pair }: { pair: Pair }) {
  return (
    <span className="identity">
      <span className="coins">
        <Token coin={pair.coin} />
        <Token coin={pair.pledge} />
      </span>
      <b>
        {pair.coin} <span>/</span> {pair.pledge}
      </b>
    </span>
  )
}
export function Wave() {
  return (
    <svg className="wave" viewBox="0 0 750 210" preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id="tide">
          <stop stopColor="#4aa4f6" stopOpacity="0" />
          <stop offset=".38" stopColor="#409fc8" />
          <stop offset=".78" stopColor="#65fada" />
          <stop offset="1" stopColor="#47c6bb" stopOpacity=".3" />
        </linearGradient>
      </defs>
      {Array.from({ length: 55 }, (_, i) => (
        <path
          key={i}
          fill="none"
          stroke="url(#tide)"
          strokeWidth=".9"
          opacity={0.8 - i / 95}
          d={`M0 ${175 + i} C170 ${-15 + i * 4},265 ${275 - i * 3},425 ${108 + i * 1.4} S610 ${40 + i * 4},800 ${105 - i * 2.6}`}
        />
      ))}
    </svg>
  )
}
export function Dialog({ title, close, children, topic }: { topic?: import('./help/topics.ts').Topic; title: string; close?: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close?.()
      }}
    >
      <div className="between">
        <h2>{title}{topic && <Help topic={topic}/>}</h2>
        <button type="button" className="icon" aria-label="Close" disabled={!close} onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function Pages<T>({ rows, render, size = 10 }: { rows: T[]; render: (slice: T[]) => ReactNode; size?: number }) {
  const [page, set] = useState(0)
  const t = useDisplayText()
  const last = Math.max(0, Math.ceil(rows.length / size) - 1),
    current = Math.min(last, page)
  const visible = useMemo(() => rows.slice(size * current, size * (current + 1)), [rows, size, current])
  return (
    <>
      {render(visible)}
      {last > 0 && (
        <footer className="between">
          <span>{t('Results')} · {rows.length} · {t('Page')} <bdi dir="ltr">{current + 1} / {last + 1}</bdi></span>
          <div className="row">
            <button type="button" aria-label={t('Previous')} disabled={!current} onClick={() => set(current - 1)}>
              <ChevronLeft />
            </button>
            <button type="button" aria-label={t('Next')} disabled={current === last} onClick={() => set(current + 1)}>
              <ChevronRight />
            </button>
          </div>
        </footer>
      )}
    </>
  )
}
export function History({ loans, market }: {
  loans: (Loan & {origin?: Network})[]
  market?: (origin: Network, pair: Pair) => ReactNode
}) {
  const text = useDisplayText()
  if (!loans.length) return <p className="empty">{text('No matching loans in recent history.')}</p>
  return (
    <Pages
      rows={loans}
      size={6}
      render={(slice) => (
        <div className="scroll">
          <table className="loanHistory">
            <thead>
              <tr>
                <th>Market</th>
                <th>Opening amount</th>
                <th>APR</th>
                <th>Term</th>
                <th>Opened</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {slice.map((l) => (
                <tr key={String(l.origin) + ":" + l.loanId}>
                  <td>
                    {market && l.origin ? market(l.origin, pairs.find(x => x.id === l.pair)!) :
                    <a href={'#/markets/' + l.pair}>
                      <Identity pair={pairs.find((x) => x.id === l.pair)!} />
                    </a>}
                  </td>
                  <td data-label="Opening amount">
                    {l.initPrincipal && /^[0-9]{1,78}$/.test(l.initPrincipal) ? number(units(BigInt(l.initPrincipal))) : 'Unknown'}
                  </td>
                  <td data-label="APR">{l.initRateBps == null ? 'Unknown' : pct(l.initRateBps)}</td>
                  <td data-label="Term">{l.initDurationDays ? l.initDurationDays + 'd' : 'Unknown'}</td>
                  <td data-label="Opened">{l.startTime ? new Date(l.startTime * 1000).toLocaleDateString() : 'Unknown'}</td>
                  <td data-label="Status">
                    #{l.loanId} · {l.status}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    />
  )
}

export function GateNotice() {
  return (
    <p role="alert" className="risk">
      Risk checks are off on this deployment. The protocol skips vault risk tiers, strict pair acknowledgements and
      high-risk pair consent.
    </p>
  )
}
