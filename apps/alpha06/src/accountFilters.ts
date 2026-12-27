// Search operates on displayed inventory only. It never narrows the inventory
// used to calculate balances, claim eligibility or repayment amounts.
type Item = { id: number; pair: { id: string } }

function matches(text: string, query: string) {
  const label = text.toLowerCase()
  return query.trim().toLowerCase().split(/\s+/).every(word => label.includes(word))
}

export function positionMatches(
  loan: Item & { borrower: boolean; status: number },
  claimable: boolean,
  query: string,
) {
  const role = loan.borrower ? 'borrowing borrower' : 'lending lender'
  const status = loan.status === 0 ? 'active' : loan.status === 1 ? 'repaid' : ''
  return matches([loan.pair.id, '#' + loan.id, role, status, claimable ? 'claim' : ''].join(' '), query)
}

export function orderMatches(order: Item & { lender: boolean; expired: boolean }, query: string) {
  return matches([order.pair.id, '#' + order.id, order.lender ? 'lend' : 'borrow', order.expired ? 'expired' : ''].join(' '), query)
}

// Unknown reserves or claims must remain visible. A missing token in a
// complete claim summary means there is no payout for that asset.
export function knownZero(
  asset: { coin: string; wallet: bigint; reserved?: bigint; free: bigint },
  claims?: ReadonlyArray<{ coin: string; amount: bigint }>,
) {
  return asset.free === 0n && asset.wallet === 0n && asset.reserved === 0n &&
    claims !== undefined && !claims.some(c => c.coin === asset.coin && c.amount !== 0n)
}

// Batch rows omit dueBy. A failed or mismatched detail read must not enable a replacement draft.
export function expiredTerm(
  order: { id: number; tokenId: bigint },
  detail?: { id: bigint; positionTokenId: bigint; dueBy?: bigint },
) {
  if (!detail || detail.id !== BigInt(order.id) || detail.positionTokenId !== order.tokenId || detail.dueBy == null)
    return 'unknown'
  return detail.dueBy === 0n ? 'fixed' : 'dated'
}
