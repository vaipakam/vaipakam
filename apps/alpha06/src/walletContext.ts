import { createContext, useContext } from 'react'
import type { EIP1193Provider } from 'viem'

export const WalletContext = createContext<EIP1193Provider | undefined>(undefined)
export const useWalletProvider = () => useContext(WalletContext)
