import { requireWalletSelection, rememberWallet, savedChoice, restoreSelection } from './explicitWallet.ts'
import { WalletContext } from './walletContext.ts'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { framed, options } from './walletOptions.ts'
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createConfig, useAccount, useConnect, useDisconnect, useSwitchChain, WagmiProvider } from 'wagmi'
import { getAccount, reconnect, watchAccount } from 'wagmi/actions'
import { network } from './chains.ts'
import { createWalletSession } from './walletSession.ts'

// Discover extensions immediately. Only the visual picker is deferred.
// All connectors and transports are explicit, including in the no-relay build.
const { chains, transports, ssr, connectors } = options
const config = createConfig({ chains, transports, ssr, connectors })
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
export function WalletSession({ children }: { children: ReactNode }) {
  // Only the official Safe parent can answer the SDK handshake. Reconnect
  // checks Safe's disconnect shim and never probes an extension here.
  useEffect(() => {
    if (started) return
    started = true
    if (host) void reconnect(config, { connectors: [host] })
    else void restore()
  }, [])
  const { generation, provider } = useSyncExternalStore(session.subscribe, session.snapshot)
  // Changing a verified session must still discard its reviews and picker.
  return <WalletContext.Provider key={generation} value={provider}>{children}</WalletContext.Provider>
}

type Picker = typeof import('./WalletDialog.tsx').default

function usePicker(light: boolean) {
  const [Dialog, setDialog] = useState<Picker>()
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const loading = open && !Dialog
  useEffect(() => {
    if (!loading) return
    const path = location.href
    let active = true
    function cancel() {
      active = false
      setOpen(false)
    }
    function unavailable() {
      if (!active) return
      cancel()
      setFailed(true)
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') cancel()
    }
    const timer = window.setTimeout(unavailable, 15000)
    window.addEventListener('keydown', escape)
    window.addEventListener('hashchange', cancel)
    void import('./WalletDialog.tsx').then(module => {
      if (!active) return
      if (location.href !== path) return cancel()
      setDialog(() => module.default)
    }, unavailable)
    return () => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('keydown', escape)
      window.removeEventListener('hashchange', cancel)
    }
  }, [loading])
  return {
    open, loading, failed,
    // Only the deferred menu can be dismissed here. Once it opens, ConnectKit
    // owns the interaction and the wallet may already have a request.
    cancelLoading: loading ? () => setOpen(false) : undefined,
    show() {
      setFailed(false)
      setOpen(true)
    },
    picker: Dialog && <Dialog light={light} requested={open} closed={() => setOpen(false)} />,
  }
}

export function useWallet(light: boolean) {
  const { account, status, safe } = useSyncExternalStore(session.subscribe, session.snapshot)
  const { open, show, cancelLoading, loading: loadingPicker, failed: pickerFailed, picker } = usePicker(light)
  const { disconnect } = useDisconnect()
  const { address,chainId,isConnecting, isReconnecting } = useAccount()
  const joining = isConnecting || isReconnecting
  const { connect: choose, isPending: opening, error: openError } = useConnect()
  // ConnectKit's Safe tile starts mobile pairing. Inside Safe the user
  // explicitly connects the host account through the origin-checked SDK.
  const { switchChain, isPending, error } = useSwitchChain()
  function connect() {
    if (restoring || loadingPicker || isPending || opening || joining || status === 'checking') return
    if (status === 'switch') {
      const pending = session.snapshot()
      switchChain({ chainId: network.id }, {
        onSuccess() {
          // A silent network change can leave the connector already reporting
          // the target. Recheck the provider even if no account event fired.
          if (session.snapshot() === pending && pending.status === 'switch') selectWallet()
        },
      })
    } else if (status === 'failed') selectWallet()
    else if (host && !account) choose({ connector: host })
    else show()
  }
  // A closed picker can leave an uncancellable provider request running.
  // Discard this tab's pending request rather than race two connectors.
  const cancelPairing = !framed && !restoring && !account && isConnecting && !open && status === 'idle' ? () => {
    if (getAccount(config).status !== 'connecting') return
    rememberWallet()
    window.location.reload()
  } : undefined
  return {
    chainId, open, picker, pickerFailed, loadingPicker, cancelLoading, cancelPairing, account,
    viewing: account ?? (status === 'switch' ? address : undefined),
    status, safe, connect, disconnect, restoring,
    isPending: loadingPicker || isPending || opening || joining, error, openError,
  }
}
