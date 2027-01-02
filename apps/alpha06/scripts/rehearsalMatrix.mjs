// Each browser run has its own snapshot. Count a case only after rollback.
const roles = {
  freshCompare: ['lender','borrower'],
  freshBudget: ['lender'],
  freshCombination: ['lender','borrower'],
  freshRuleBook: ['lender','borrower'],
  freshVaultFunding: ['lender','borrower'],
  freshApproval: ['lender','borrower'],
  freshTerms: ['lender','borrower'],
  freshHomeLend:['lender'], freshHomeBorrow:['borrower'],
  freshDated: ['lender'], freshLend: ['lender'], freshBorrow: ['borrower'], freshPosition: ['borrower'],
  freshHandover:['borrower'], freshHandoverLender:['lender'],
  freshLenderManage: ['lender'], freshRelease: ['borrower'], freshSlotSale: ['lender'],
  freshDeadlines: ['borrower','lender'], freshAfterGrace: ['borrower','lender'],
  freshFunding: ['lender','borrower'], freshInstant: ['borrower'], freshClaim: ['lender'],
}
export const requiredCases = Object.entries(roles).flatMap(([stage, sides]) =>
  sides.flatMap(side => ['light','dark'].flatMap(theme =>
    [390,1366].map(width => [stage,side,width,theme].join('-')))))

export function verifyCases(completed) {
  const counts = new Set(completed)
  const missing = requiredCases.filter(key => !counts.has(key))
  if (missing.length || completed.length !== requiredCases.length)
    throw Error('Incomplete rehearsal. Missing or repeated cases: ' + missing.join(', '))
  return completed.length
}
