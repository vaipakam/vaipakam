// The contract reports each slot against the same balance at one block.
// A positive limit says nothing about price checks or matching eligibility.
export function individualLimit(balance: bigint, rule: {
  maxExposure: bigint
  livePrincipal: bigint
  minFillAmount: bigint
  couldFill?: bigint
}) {
  const { maxExposure, livePrincipal, minFillAmount, couldFill } = rule
  if (typeof couldFill !== 'bigint' || couldFill < 0n || couldFill > balance ||
      (couldFill > 0n && (couldFill < minFillAmount || couldFill + livePrincipal > maxExposure)))
    return undefined
  return couldFill
}
