import { parseAbi, toFunctionSelector, zeroAddress } from 'viem'
import type { Position } from './protocol.ts'

const abi = parseAbi([
  'function facetAddress(bytes4) view returns (address)',
  'function claimRunEnabled() view returns (bool)',
  'function getClaimRunConsent(uint256,bool) view returns (address,bool)',
])
const required = ['claimRunEnabled()', 'getClaimRunConsent(uint256,bool)', 'runClaim(uint256,bool)']

export function claimReason(installed?: boolean, enabled?: boolean, consent?: boolean) {
  if (installed === false) return 'Automatic claims are unavailable on this deployment.'
  if (installed && enabled === false) return 'Automatic claims are switched off on this network.'
  if (installed && enabled && consent === false) return 'No active automatic claim permission for this position.'
  if (installed && enabled && consent) return 'Permission is active. Check for a completed claim before signing.'
  return 'Automatic claim status could not be verified.'
}

// Read only. A permission is not evidence of a keeper attempt or settlement.
export async function claimStatus(p: Position) {
  try {
    const { clients, diamond } = await import('./protocol.ts')
    const {client, guard, latest} = clients(p.provider,p.account)
    await guard()
    const {number:blockNumber} = await latest()
    const base = {address:diamond, blockNumber, abi}
    const facets = await Promise.all(required.map(signature => client.readContract({
      ...base, functionName:'facetAddress', args:[toFunctionSelector(signature)],
    })))
    if (facets.includes(zeroAddress)) return claimReason(false)
    const enabled = await client.readContract({...base,functionName:'claimRunEnabled'})
    if (!enabled) return claimReason(true,false)
    const [owner,active] = await client.readContract({
      ...base,functionName:'getClaimRunConsent',args:[BigInt(p.id),p.borrower],
    })
    await guard()
    return claimReason(true,true,active && p.account.toLowerCase() === owner.toLowerCase())
  } catch { return claimReason() }
}
