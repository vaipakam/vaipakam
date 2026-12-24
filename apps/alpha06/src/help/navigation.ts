import { searchTopics, topicIds, type Topic } from './topics.ts'

export const sections: Record<string,string> = {
  start:'Getting started', markets:'Markets', borrowing:'Borrowing', lending:'Lending',
  portfolio:'Portfolio and vault', automation:'Automation', settings:'Settings and alerts',
  private:'Private offers', nfts:'NFTs and rentals',
}
export const glossary: [Topic,string,string,string][] = [
  ['markets/interest','APR','The fixed annual rate used to calculate interest.','annual percentage rate'],
  ['markets/ltv','LTV','The loan amount as a percentage of the collateral value.','loan to value'],
  ['portfolio/vault','Vault','Your account on a network where available and reserved assets are recorded.','balance'],
  ['portfolio/deadlines','Maturity','The time when payment is due.','due date deadline'],
  ['borrowing/repayment','Repayment','A payment towards an outstanding loan.','pay back payoff'],
  ['portfolio/claims','Claim','The step that makes eligible proceeds available in the position holder’s vault.','claimable proceeds'],
  ['automation/reserves','Reserve','Funds set aside for a borrowing.','reserved funds'],
  ['private/lists','Wallet list','Signed addresses and suggested nicknames for choosing a recipient.','address book contacts'],
  ['settings/channels','Notifications','Optional alerts for supported events.','telegram messages'],
]
export function terms(query: string) {
  const words = query.toLowerCase().trim().split(/\s+/)
  return glossary.filter(row=>words.every(w=>row.slice(1).join(' ').toLowerCase().includes(w)))
}
export function results(query: string) {
  return [...new Set([...searchTopics(query), ...terms(query).map(([id])=>id)])]
}
export function related(current: Topic) {
  return topicIds.filter(id=>id!==current && id.split('/')[0]===current.split('/')[0]).slice(0,3)
}
