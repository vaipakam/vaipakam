import { confirmations } from './confirmations.ts'
import { exact, pct, short } from './model.ts'
import type { Holding } from './protocol.ts'

export function Lender({ address }: {address?:string}) {
  return <span>Lender {address ? <abbr title={address}>{short(address)}</abbr> : 'unavailable'}</span>
}

export function PartTerms({ loan }: {loan: Holding}) {
  return <span className="partTerms">
    <Lender address={loan.lender}/> · {exact(loan.principal)} {loan.pair.coin} principal · {pct(loan.rate)} APR · {loan.days ? loan.days+' days':'Term unavailable'}
  </span>
}

export function OpenedLoans({account, hash}: {account:string;hash?:string}) {
  const opened = confirmations(account)?.find(r=>r.submission===hash)?.opened
  if (!opened?.length) return <p>Opening details unavailable. See the receipt and Portfolio.</p>
  return <section aria-label="Confirmed loans">
    {opened.map(l=><div key={String(l.loanId)} className="fundFlow">
      <strong>Loan #{String(l.loanId)} · {l.coin ? exact(l.principal)+' '+l.coin : 'Asset unavailable'}</strong>
      <span>Lender · {l.lender}</span>
      {l.sourceKind !== undefined && <span>Source · {['Accepted offer','Matched offer','Auto-lend slot','Signed offer','Collection offer','Rate auction'][l.sourceKind] ?? 'Opened another way'}</span>}
      <span>{l.rate === undefined ? 'APR unavailable' : pct(Number(l.rate))+' APR'} · {l.days ? String(l.days)+' days':'Term unavailable'}</span>
    </div>)}
  </section>
}
