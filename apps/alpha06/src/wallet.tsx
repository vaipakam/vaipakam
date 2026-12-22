import {network} from './chains.ts'
import { requireWalletSelection, rememberWallet, savedChoice, restoreSelection } from './explicitWallet.ts'
import { WalletContext } from './walletContext.ts'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ConnectKitProvider, getDefaultConfig, useModal } from 'connectkit'
import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { createConfig, http, useAccount, useConnect, useDisconnect, useSwitchChain, WagmiProvider } from 'wagmi'
import { getAccount, reconnect, watchAccount } from 'wagmi/actions'
import {network as baseSepolia,chains} from './chains.ts'
import { coinbaseWallet, injected, safe, walletConnect } from 'wagmi/connectors'
import { createWalletSession } from './walletSession.ts'

const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim() || ''
const appName = 'Vaipakam'
const appUrl = location.origin
const appIcon = appUrl + '/mark.svg'
const appDescription = 'Fixed-rate lending and borrowing on ' + network.name + '.'
const framed = window.parent !== window
const config = createConfig(
  getDefaultConfig({
    appName,
    appUrl,
    appIcon,
    appDescription,
    chains,
    transports: { 84532:http(),421614:http(),97:http() },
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
// Tabs opened by another page may inherit an initial copy of tab storage.
if (!framed && window.opener && (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'navigate')
  rememberWallet()
let restoring = !framed && !!savedChoice()
function selectWallet(account = getAccount(config)) {
  if (restoring) return
  void session.select(account.status === 'connected' && account.connector && account.address ? account : undefined)
}
watchAccount(config, {
  onChange(next, previous) {
    if (!framed && !restoring && next.status === 'disconnected' && previous.status === 'connected') {
      rememberWallet()
    }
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
session.subscribe(() => {
  if (framed) return
  const state = session.snapshot()
  if (state.status === 'ready') {
    rememberWallet(getAccount(config).connector?.id, state.account)
  }
})

async function restore() {
  if (!restoring) return
  if (!(await restoreSelection(config))) rememberWallet()
  restoring = false
  selectWallet()
  // The final raw provider checks can also stall. Only expire this exact
  // verification, never a newer selection or an already active account.
  const pending = session.snapshot()
  if (pending.status === 'checking') window.setTimeout(() => {
    if (session.snapshot() !== pending) return
    const connector = getAccount(config).connector
    connector?.emitter.off('change', config._internal.events.change)
    connector?.emitter.off('disconnect', config._internal.events.disconnect)
    config.setState(s => ({ ...s, current: null, connections: new Map(), status: 'disconnected' }))
  }, 8000)
}

// Keep the explicit-connect boundary above theme and wallet updates. Wagmi
// clears hydrated connections on render when reconnectOnMount is disabled.
export function WalletRoot({ children }: { children: ReactNode }) {
  return (
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  )
}

let started = false
export function WalletPicker({ light, children }: { light: boolean; children: ReactNode }) {
  // Only the official Safe parent can answer the SDK handshake. Reconnect
  // checks Safe's disconnect shim and never probes an extension here.
  useEffect(() => {
    if (started) return
    started = true
    if (host) void reconnect(config, { connectors: [host] })
    else void restore()
  }, [])
  const { generation, provider } = useSyncExternalStore(session.subscribe, session.snapshot)
  return (
    <ConnectKitProvider
      key={generation}
      mode={light ? 'light' : 'dark'}
      options={{
        // Explicitly override the picker default so connecting never asks for a chain switch.
        initialChainId: undefined,
        walletConnectName: 'WalletConnect',
        hideBalance: true,
        disclaimer: projectId ? undefined : (
          <span>WalletConnect pairing is unavailable. Use a browser wallet on {network.name} or choose Coinbase Wallet.</span>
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
  const { open, setOpen } = useModal()
  const { disconnect } = useDisconnect()
  const { address,chainId,isConnecting, isReconnecting } = useAccount()
  const joining = isConnecting || isReconnecting
  const { connect: choose, isPending: opening, error: openError } = useConnect()
  // ConnectKit's Safe tile starts mobile pairing. Inside Safe the user
  // explicitly connects the host account through the origin-checked SDK.
  const { switchChain, isPending, error } = useSwitchChain()
  function connect() {
    if (restoring || isPending || opening || joining || status === 'checking') return
    if (status === 'switch') {
      const pending = session.snapshot()
      switchChain({ chainId: baseSepolia.id }, {
        onSuccess() {
          // A silent network change can leave the connector already reporting
          // the target. Recheck the provider even if no account event fired.
          if (session.snapshot() === pending && pending.status === 'switch') selectWallet()
        },
      })
    } else if (status === 'failed') selectWallet()
    else if (host && !account) choose({ connector: host })
    else setOpen(true)
  }
  // A closed picker can leave an uncancellable provider request running.
  // Discard this tab's pending request rather than race two connectors.
  const cancelPairing = !framed && !restoring && !account && isConnecting && !open && status === 'idle' ? () => {
    if (getAccount(config).status !== 'connecting') return
    rememberWallet()
    window.location.reload()
  } : undefined
  return { chainId, open, cancelPairing, account, viewing:account??(status==='switch'?address:undefined),status, safe, connect, disconnect, restoring, isPending: isPending || opening || joining, error, openError }
}
