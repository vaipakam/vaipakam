import { useTransactionText } from './transactionContext.ts'
import { Help } from './help/Guide.tsx'
import { network } from './chains.ts'

// Amounts and destinations come from the transaction being reviewed.
// Keep permissions separate from the later action they allow.
export function FundFlow({ from, to, amount, effect, caption, announce }: {
  from: string
  to: string
  caption?: 'Total now' | 'At review' | 'Selected'
  amount: string
  effect: string
  announce?: boolean
}) {
  const txText = useTransactionText()
  return <section className="fundFlow" aria-label={txText('Movement of funds')}>
    <small>{network.name} · {txText('Network fees may apply separately')}<Help topic="start/movements"/></small>
    <strong>{caption && <>{txText(caption)} · </>}<bdi dir="ltr">{amount === 'Selected NFT' ? txText(amount) : amount}</bdi></strong>
    <span><bdi>{txText(from)}</bdi> <span className="flowArrow">→</span> <bdi>{txText(to)}</bdi></span>
    <small role={announce ? "status" : undefined}>{txText(effect)}</small>
  </section>
}
