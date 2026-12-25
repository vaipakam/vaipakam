import { useAdvancedText, useTransactionText } from './transactionContext.ts'
import { confirmations } from './confirmations.ts'
import { exact, pct, short } from './model.ts'
import type { Holding } from './protocol.ts'

export function Lender({ address }: {address?:string}) {
  const a = useAdvancedText()
  const txText = useTransactionText()
  return <span>{a('lender')} {address ? <abbr title={address}>{short(address)}</abbr> : txText('Unavailable')}</span>
}

export function PartTerms({ loan }: {loan: Holding}) {
  const a = useAdvancedText()
  const txText = useTransactionText()
  return <span className="partTerms">
    <Lender address={loan.lender}/> · {exact(loan.principal)} {loan.pair.coin} {a('principal')} · {pct(loan.rate)} APR · {loan.days ? loan.days+' '+txText('days'):txText('Term')+' · '+txText('Unavailable')}
  </span>
}

export function OpenedLoans({account, hash}: {account:string;hash?:string}) {
  const a = useAdvancedText()
  const txText = useTransactionText()
  const opened = confirmations(account)?.find(r=>r.submission===hash)?.opened
  if (!opened?.length) return <p>{txText('Unavailable')} · {txText('View receipt')} / Portfolio</p>
  return <section aria-label="Confirmed loans">
    {opened.map(l=><div key={String(l.loanId)} className="fundFlow">
      <strong>{a('loan')} #{String(l.loanId)} · {l.coin ? exact(l.principal)+' '+l.coin : txText('Unavailable')}</strong>
      <span>{a('lender')} · {l.lender}</span>
      {l.sourceKind !== undefined && <span>Source · {['Accepted offer','Matched offer','Auto-lend slot','Signed offer','Collection offer','Rate auction'][l.sourceKind] ?? 'Opened another way'}</span>}
      <span>{l.rate === undefined ? 'APR · '+txText('Unavailable') : pct(Number(l.rate))+' APR'} · {l.days ? String(l.days)+' '+txText('days'):txText('Term')+' · '+txText('Unavailable')}</span>
    </div>)}
  </section>
}
