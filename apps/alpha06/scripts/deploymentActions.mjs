// Shared by the read-only network checks and the two local Anvil checks.
// A registered selector does not establish the version, switches or execution result.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { isAddress, toFunctionSelector, zeroAddress } from 'viem'

const deployments = createRequire(import.meta.url).resolve('@vaipakam/contracts/deployments.json')
export const diamondAbi = JSON.parse(readFileSync(new URL('./diamondAbi.json', pathToFileURL(deployments)), 'utf8'))
export const actions = [
  'createOffer', 'acceptOffer', 'acceptSignedOffer', 'cancelSignedOffer',
  'borrowInstant', 'addLendingBalance', 'fundBorrowingReserve',
  'settingsVersion', 'nameSettingsVersion', 'withdrawFromVault', 'withdrawLendingBalance',
  'newLoanFigures', 'getOpeningStamp', 'previewPartialRepay', 'isSignedOfferEnded',
]

export async function registeredActions(client, address, blockNumber, abi = diamondAbi) {
  if (typeof blockNumber !== 'bigint' || blockNumber < 0n) throw Error('Expected a pinned block')
  return Object.fromEntries(await Promise.all(actions.map(async name => {
    const candidates = abi.filter(item => item.type === 'function' && item.name === name)
    if (candidates.length !== 1) return [name, undefined]
    try {
      const facet = await client.readContract({
        address, blockNumber, abi: diamondAbi, functionName: 'facetAddress',
        args: [toFunctionSelector(candidates[0])],
      })
      if (isAddress(facet)) return [name, facet !== zeroAddress]
    } catch { /* Preserve results for the other actions. Never print raw RPC errors. */ }
    return [name, undefined]
  })))
}

export function registrationReport(selectors) {
  const missing = actions.filter(name => selectors[name] === false)
  const unknown = actions.filter(name => selectors[name] !== true && selectors[name] !== false)
  const registered = actions.length - missing.length - unknown.length
  return {
    complete: registered === actions.length,
    summary: [
      'Wave 10 selectors registered ' + registered + '/' + actions.length,
      missing.length && 'Missing — ' + missing.join(', '),
      unknown.length && 'Unknown — ' + unknown.join(', '),
    ].filter(Boolean).join(' · '),
  }
}
