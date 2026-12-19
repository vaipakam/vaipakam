import { requireWalletSelection } from './explicitWallet.ts'
import { WalletContext } from './walletContext.ts'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ConnectKitProvider, getDefaultConfig, useModal } from 'connectkit'
import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { createConfig, http, useAccount, useConnect, useDisconnect, useSwitchChain, WagmiProvider } from 'wagmi'
import { getAccount, reconnect, watchAccount } from 'wagmi/actions'
import { baseSepolia } from 'wagmi/chains'
import { coinbaseWallet, injected, safe, walletConnect } from 'wagmi/connectors'
import { createWalletSession } from './walletSession.ts'

const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim() || ''
const appName = 'Vaipakam'
const appUrl = location.origin
const appIcon = appUrl + '/mark.svg'
const appDescription = 'Fixed-rate lending and borrowing on Base Sepolia.'
const framed = window.parent !== window
const config = createConfig(
  getDefaultConfig({
    appName,
    appUrl,
    appIcon,
    appDescription,
    chains: [baseSepolia],
    transports: { [baseSepolia.id]: http() },
    walletConnectProjectId: projectId,
    enableAaveAccount: false,
    ssr: false,
    connectors: [
      // EIP-6963 supplies named extensions. Keep a fallback for legacy browsers,
      // without listening twice to the same injected MetaMask provider.
      ...('ethereum' in window ? [injected()] : projectId ? [injected({ target: 'metaMask' })] : []),
      coinbaseWallet({ appName, appLogoUrl: appIcon, preference: { options: 'all', telemetry: false } }),
      ...(projectId
        ? [
            walletConnect({
              projectId,
              showQrModal: false,
              telemetryEnabled: false,
              metadata: {
                name: appName,
                url: appUrl,
                icons: [appIcon],
                description: appDescription,
                redirect: { universal: appUrl },
              },
            }),
          ]
        : []),
      ...(framed
        ? [safe({ allowedDomains: [/^https:\/\/app\.safe\.global$/], shimDisconnect: true, unstable_getInfoTimeout: 3000 })]
        : []),
    ],
  }),
)
requireWalletSelection(config)
const host = framed ? config.connectors.find((connector) => connector.type === 'safe') : undefined
const queryClient = new QueryClient()
const session = createWalletSession()
function selectWallet(account = getAccount(config)) {
  void session.select(account.status === 'connected' && account.connector && account.address ? account : undefined)
}
watchAccount(config, {
  onChange(next, previous) {
    if (
      next.status !== previous.status ||
      next.address !== previous.address ||
      next.chainId !== previous.chainId ||
      next.connector?.uid !== previous.connector?.uid
    )
      selectWallet(next)
  },
})
selectWallet()

// Keep the explicit-connect boundary above theme and wallet updates. Wagmi
// clears hydrated connections on render when reconnectOnMount is disabled.
export function WalletRoot({ children }: { children: ReactNode }) {
  return (
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  )
}

export function WalletPicker({ light, children }: { light: boolean; children: ReactNode }) {
  // Only the official Safe parent can answer the SDK handshake. Reconnect
  // checks Safe's disconnect shim and never probes an extension here.
  useEffect(() => {
    if (host) void reconnect(config, { connectors: [host] })
  }, [])
  const { generation, provider } = useSyncExternalStore(session.subscribe, session.snapshot)
  return (
    <ConnectKitProvider
      key={generation}
      mode={light ? 'light' : 'dark'}
      options={{
        initialChainId: baseSepolia.id,
        walletConnectName: 'WalletConnect',
        hideBalance: true,
        disclaimer: projectId ? undefined : (
          <span>WalletConnect pairing is unavailable. Use a browser wallet on Base Sepolia or choose Coinbase Wallet.</span>
        ),
      }}
    >
      <WalletContext.Provider value={provider}>
        {children}
      </WalletContext.Provider>
    </ConnectKitProvider>
  )
}

export function useWallet() {
  const { account, status, safe } = useSyncExternalStore(session.subscribe, session.snapshot)
  const { setOpen } = useModal()
  const { disconnect } = useDisconnect()
  const { isConnecting, isReconnecting } = useAccount()
  const joiningHost = !!host && (isConnecting || isReconnecting)
  const { connect: choose, isPending: opening, error: openError } = useConnect()
  // ConnectKit's Safe tile starts mobile pairing. Inside Safe the user
  // explicitly connects the host account through the origin-checked SDK.
  const { switchChain, isPending, error } = useSwitchChain()
  function connect() {
    if (isPending || opening || joiningHost || status === 'checking') return
    if (status === 'switch') switchChain({ chainId: baseSepolia.id })
    else if (status === 'failed') selectWallet()
    else if (host && !account) choose({ connector: host })
    else setOpen(true)
  }
  return { account, status, safe, connect, disconnect, isPending: isPending || opening || joiningHost, error, openError }
}
