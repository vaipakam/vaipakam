import type { Config } from 'wagmi'
import { watchConnectors } from 'wagmi/actions'

// wagmi v2 treats a connector's unsolicited "connect" as an account selection.
// Remove only that listener. The picker's connect() action sets the connection
// directly and installs the selected wallet's change and disconnect listeners.
export function requireWalletSelection(config: Config) {
  function restrict() {
    for (const connector of config.connectors)
      connector.emitter.off('connect', config._internal.events.connect)
  }
  restrict()
  // EIP-6963 wallets can arrive later, and both forms of disconnect (wallet
  // event or user action) reinstall wagmi's passive connect listener.
  watchConnectors(config, { onChange: restrict })
  config.subscribe((state) => state.connections, restrict)
}

const key = 'alpha06.selectedWallet'

// Only remember a choice. Authorization, account and chain come from a live wallet.
export function rememberWallet(id?: string, address?: string) {
  try {
    if (id && address) sessionStorage.setItem(key, JSON.stringify([id, address.toLowerCase()]))
    else sessionStorage.removeItem(key)
  } catch {
    // A storage quota must not interrupt a manual connection.
  }
}

export function savedChoice() {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (!stored) return
    if (!Array.isArray(stored) || stored.length !== 2 || typeof stored[0] !== 'string' || typeof stored[1] !== 'string' || !/^0x[a-f0-9]{40}$/.test(stored[1])) {
      rememberWallet()
      return
    }
    return { id: stored[0] as string, address: stored[1] as string }
  } catch {
    // Absent, disabled or damaged storage leaves the picker available.
  }
}

export function returningWallet(config: Config) {
  const choice = savedChoice()
  if (!choice) return
  const matches = config.connectors.filter(c => c.type !== 'safe' && c.id === choice.id)
  if (matches.length === 1) return { connector: matches[0], address: choice.address }
}

// Resolve only the previous selection. Some extensions announce themselves after mount.
// Commit the connection once, after every asynchronous check, so a late provider
// response cannot replace a newer manual selection after the deadline.
export async function restoreSelection(config: Config, timeout = 8000) {
  const choice = savedChoice()
  if (!choice) return false
  let stop = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  let active = true
  const deadline = new Promise<undefined>(resolve => {
    timer = setTimeout(() => resolve(undefined), timeout)
  })
  try {
    const found = new Promise<NonNullable<ReturnType<typeof returningWallet>>>(resolve => {
      function discover() {
        const match = returningWallet(config)
        if (match && match.connector.id === choice?.id && match.address === choice.address) resolve(match)
      }
      stop = watchConnectors(config, { onChange: discover })
      discover()
    })
    const match = await Promise.race([found, deadline])
    if (!match) return false
    const { connector, address } = match
    const attempt = async () => {
      if (!(await connector.isAuthorized()) || !active) return
      const accounts = await connector.getAccounts()
      if (!active || accounts[0]?.toLowerCase() !== address) return
      return connector.connect({ isReconnecting: true })
    }
    const data = await Promise.race([attempt(), deadline])
    const saved = returningWallet(config)
    if (!data || data.accounts[0]?.toLowerCase() !== address ||
        saved?.connector.uid !== connector.uid || saved.address !== address ||
        config.state.status !== 'disconnected') return false
    connector.emitter.on('change', config._internal.events.change)
    connector.emitter.on('disconnect', config._internal.events.disconnect)
    config.setState(state => ({
      ...state,
      current: connector.uid,
      connections: new Map([[connector.uid, { ...data, accounts: [data.accounts[0]!, ...data.accounts.slice(1)] as const, connector }]]),
      status: 'connected',
    }))
    return true
  } catch {
    return false
  } finally {
    active = false
    clearTimeout(timer)
    stop()
  }
}
