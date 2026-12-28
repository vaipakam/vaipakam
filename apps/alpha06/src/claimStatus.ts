import { parseAbi, toFunctionSelector, zeroAddress } from 'viem'
import type { Position } from './protocol.ts'

const abi = parseAbi([
  'function facetAddress(bytes4) view returns (address)',
  'function claimRunEnabled() view returns (bool)',
  'function getClaimRunConsent(uint256,bool) view returns (address,bool)',
])
const required = ['claimRunEnabled()', 'getClaimRunConsent(uint256,bool)', 'runClaim(uint256,bool)']

export function claimReason(installed?: boolean, enabled?: boolean, consent?: readonly [string, boolean], account?: string) {
  if (installed === false) return 'claimUnavailable'
  if (installed && enabled === false) return 'claimDisabled'
  if (installed && enabled && consent) {
    if (!consent[1]) return 'claimInactive'
    if (account && consent[0].toLowerCase() === account.toLowerCase()) return 'claimAuthorized'
  }
  return 'claimUnverified'
}

// Permission alone says nothing about keeper attempts or settlement.
export async function claimStatus(p: Position) {
  try {
    const { clients, diamond } = await import('./protocol.ts')
    const { client, guard, latest } = clients(p.provider, p.account)
    await guard()
    const { number: blockNumber } = await latest()
    const base = { address: diamond, blockNumber, abi }
    const facets = await Promise.all(required.map(signature => client.readContract({
      ...base, functionName: 'facetAddress', args: [toFunctionSelector(signature)],
    })))
    const installed = !facets.includes(zeroAddress)
    const enabled = installed && await client.readContract({ ...base, functionName: 'claimRunEnabled' })
    const consent = enabled ? await client.readContract({
      ...base, functionName: 'getClaimRunConsent', args: [BigInt(p.id), p.borrower],
    }) : undefined
    await guard()
    return claimReason(installed, enabled, consent, p.account)
  } catch { return claimReason() }
}
