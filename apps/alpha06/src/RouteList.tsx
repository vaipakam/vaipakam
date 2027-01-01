import { useContext } from 'react'
import { DisplayLanguage } from './displayContext.ts'
import { useTransactionText } from './transactionContext.ts'
import { matchText } from './matchText.ts'
import { number, units, exact, pct, type Pair } from './model.ts'
import { Help } from './help/Guide.tsx'
import './routes.css'

export type Option = { id: string; label: string; count: number; apr: number; cost: bigint; fee: bigint; collateral: bigint }

export function RouteList({ rows, pair, active, select, disabled }: {
  rows: Option[]; pair: Pair; active: string; select: (id: string) => void; disabled?: boolean
}) {
  const msg = matchText(useContext(DisplayLanguage))
  const tx = useTransactionText()
  const value = (n: bigint) => {
    const rounded = number(units(n))
    return (rounded.replaceAll(',', '') === exact(n) ? rounded : '≈ ' + rounded)
  }
  return <section>
    <div><strong>{tx('Total estimated cost')} · {pair.coin}</strong> <Help topic="borrowing/weighted"/></div>
    <small>{msg('routeScope')}</small>
    <div className="routeList">{rows.map(row => (
      <button type="button" disabled={disabled} key={row.id} aria-pressed={active === row.id}
        onClick={() => select(row.id)}>
        <strong>{active === row.id && <span aria-hidden>✓ </span>}{row.label}</strong>
        <bdi dir="ltr">{value(row.cost)}</bdi>
        <small>{msg('loanCount')} · {row.count} · <bdi dir="ltr">{pct(row.apr)} APR</bdi></small>
        <small>{tx('Opening fees')} · <bdi dir="ltr">{value(row.fee)}</bdi></small>
        <small>{tx('Collateral')} · <bdi dir="ltr">{value(row.collateral)} {pair.pledge}</bdi></small>
      </button>
    ))}</div>
  </section>
}
