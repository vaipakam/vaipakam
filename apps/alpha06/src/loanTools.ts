export type Purpose = 'Full repayment' | 'Partial repayment' | 'Interest only' | 'Add collateral'
export type Source = 'Wallet' | 'Vault'
export function loanCall(purpose: Purpose, source: Source, id: bigint, amount: bigint) {
  const vault = source === 'Vault'
  if (purpose === 'Full repayment') return { functionName: vault ? 'repayLoanFromVault' : 'repayLoan', args: [id] }
  if (amount <= 0n) throw Error('Enter a positive amount.')
  if (purpose === 'Interest only' && vault) throw Error('Interest payments use the wallet.')
  const name =
    purpose === 'Interest only' ? 'payInterest' : purpose === 'Add collateral' ? 'addCollateral' : 'repayPartial'
  return { functionName: name + (vault ? 'FromVault' : ''), args: [id, amount] }
}
// Indicative only. The contract rounds the two oracle conversions separately.
export function projectedHealth(hf: bigint | undefined, current: bigint, extra: bigint) {
  if (hf === undefined || current <= 0n || extra < 0n || hf === (1n << 256n) - 1n) return
  return (hf * (current + extra)) / current
}

export function paymentStep(purpose: Purpose, approval: boolean, source: Source) {
  const action = {
    'Partial repayment': 'Repay part of the loan',
    'Full repayment': 'Repay the loan in full',
    'Interest only': 'Pay interest',
    'Add collateral': 'Add collateral',
  }[purpose]
  if (source === 'Vault') return action + ' from your vault'
  return approval ? 'Step 1 of 2 · Approve the token amount' : 'Step 2 of 2 · ' + action
}

export function repaymentWindow(at: bigint, maturity: bigint, end: bigint) {
  if (maturity <= 0n || end < maturity) return 'Deadline unavailable'
  if (at > end) return 'Grace ended'
  if (at > maturity) return 'In grace'
  return 'In term'
}
