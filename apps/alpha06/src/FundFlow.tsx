import { Help } from './help/Guide.tsx'
import { network } from './chains.ts'

// Amounts and destinations come from the transaction being reviewed.
// Keep permissions separate from the later action they allow.
export function FundFlow({ from, to, amount, effect }: {
  from: string
  to: string
  amount: string
  effect: string
}) {
  return <section className="fundFlow" aria-label="Movement of funds">
    <small>{network.name} · Network fees may apply separately<Help topic="start/movements"/></small>
    <strong>{amount}</strong>
    <span>{from} → {to}</span>
    <small>{effect}</small>
  </section>
}
