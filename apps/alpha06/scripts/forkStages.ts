// Only count browser visits after the receipt/state check and snapshot rollback.
export const requiredForkStages = [
  'nftLend', 'rentalRequest', 'nftRequest', 'rentalListing', 'pledger', 'nftLender', 'renter', 'rentalOwner',
  'welcome', 'privateOffer', 'post', 'createRule', 'datedRule', 'request', 'atomic', 'sell', 'grace', 'elapsed', 'overdue',
  'lender', 'groupPayment', 'reserves', 'limits', 'marketAccess', 'positions', 'backup', 'recovery', 'refinance',
  'vault', 'release', 'instruction', 'listing', 'rules', 'mixed', 'instant', 'returns', 'shortfall', 'repay',
  'payoff', 'claim',
]
export function verifyForkStages(completed: string[]) {
  const unique = new Set(completed)
  const missing = requiredForkStages.filter(stage => !unique.has(stage))
  if (missing.length || completed.length !== unique.size || completed.length !== requiredForkStages.length)
    throw Error('Incomplete or repeated fork scenarios. Missing: ' + missing.join(', '))
}
