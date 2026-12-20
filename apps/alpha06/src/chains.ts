import { baseSepolia, arbitrumSepolia, bscTestnet } from 'viem/chains'
import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }
export const chains = [baseSepolia, arbitrumSepolia, bscTestnet] as const
export type Network = (typeof chains)[number]['id']
export const configuredChain = (value: string | null) => chains.find((n) => String(n.id) === value)
const query = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('network')
// A network change loads a new document. Never hot-swap a chain underneath a draft or signature.
export const selected = configuredChain(query ?? import.meta.env?.VITE_DEFAULT_CHAIN_ID ?? '84532')
export const network = selected ?? baseSepolia
export const networkId = network.id
export function tokens(id: Network) {
  const { testnetMocks: m, weth } = deployments[id]
  return { mWETH: m.mWeth, tLIQ: m.liquidToken, mUSDC: m.liquidToken2, WETH: weth } as Record<
    'mWETH' | 'tLIQ' | 'mUSDC' | 'WETH',
    `0x${string}`
  >
}
export const destination = (id: Network, path: string) => '?network=' + id + '#/' + path
