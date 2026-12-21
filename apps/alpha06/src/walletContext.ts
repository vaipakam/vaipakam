import { createContext, useContext } from 'react'
import type { EIP1193Provider } from 'viem'

export const WalletContext = createContext<EIP1193Provider | undefined>(undefined)
export const useWalletProvider = () => useContext(WalletContext)

export const SwitchTarget = createContext<string | undefined>(undefined)
export function WalletAction({ fallback = 'Connect wallet' }: { fallback?: string }) {
  const target = useContext(SwitchTarget)
  return target ? 'Switch to ' + target : fallback
}
