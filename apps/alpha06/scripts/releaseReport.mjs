import { verifyCases } from './rehearsalMatrix.mjs'
export function evidence(log) {
  const lines=log.split(/\r?\n/)
  const cases=lines.filter(line=>line.startsWith('Rehearsal passed ')).map(line=>line.slice(17))
  verifyCases(cases)
  const checks=['Post, accept and both positions verified','Verified collateral release to borrower vault',
    'Verified claim retained after refused withdrawal','Verified separate claim and withdrawal receipts',
    'Verified renewal and holder restrictions','Verified post-grace collateral and closed repayment',
    'Verified funded slot discovery and third-party instructed sale','Verified advance, partial payment and capped payoff',
    'Reserve confirmed','Private cancellation and fill verified','Lending balance confirmed','Instant borrowing confirmed','Verified due-by rollover, refusal and expired cancellation',
    'Verified cross-day signature refused before submission']
  for(const check of checks)if(!lines.includes(check))throw Error('Missing evidence for '+check)
  // Submitted hashes on the local fork may disappear when a snapshot is reverted.
  const submitted=[...new Set(lines.flatMap(line=>line.match(/^Waiting for confirmation(?:…)? (0x[a-fA-F0-9]{64})$/)?.slice(1)??[]))]
  if(!submitted.length)throw Error('Missing transaction evidence')
  return {cases,checks,submitted}
}
