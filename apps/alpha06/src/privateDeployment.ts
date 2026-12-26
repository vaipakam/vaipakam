import type { Address } from 'viem'

// Links made before explicit tagging all originated on this deployment.
// Never infer a legacy link's domain from the currently connected wallet.
export const originalDiamond: Address = '0x8dfc4E2cb6e68A7427a165E16496cd9e7E4cD66B'
export const offerDomain = (contract: Address, chainId:number=84532) =>
  ({ name: 'Vaipakam SignedOffer', version: '1', chainId, verifyingContract: contract }) as const
export const original = { domain: offerDomain(originalDiamond), since: 1797343710 }
export type Deployment = typeof original
export function deployment(contract: Address, date: string, chainId=84532): Deployment {
  return { domain: offerDomain(contract,chainId), since: /^\d+-unix$/.test(date) ? Number(date.split('-')[0]) : 0 }
}
export const obsolete =
  'This offer belongs to an earlier deployment. Its signature is void. Ask the lender for a new offer.'
export function linkState(tag: Deployment | undefined, current: Deployment) {
  const { domain: d, since } = tag === undefined ? original : tag
  const active = current.domain
  if (
    !d ||
    d.chainId !== active.chainId ||
    d.name !== active.name ||
    typeof d.version !== 'string' ||
    !/^0x[\da-f]{40}$/i.test(d.verifyingContract)
  )
    return 'unknown'
  if (d.verifyingContract.toLowerCase() === active.verifyingContract.toLowerCase() && d.version === active.version)
    return 'current'
  // An older tab must never prune records created by a newer release.
  return Number.isSafeInteger(since) && since > 0 && Number.isSafeInteger(current.since) && since < current.since
    ? 'retired'
    : 'unknown'
}
export function prune(sent: string[], current: Deployment) {
  return sent.filter((raw) => {
    try {
      if (raw.length > 25000) return true
      const link = JSON.parse(atob(raw))
      return !link.offer || !link.signature || linkState(link.deployment, current) !== 'retired'
    } catch {
      return true
    }
  })
}
