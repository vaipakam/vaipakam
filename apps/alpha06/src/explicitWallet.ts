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

export function returningWallet(config: Config) {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (!stored) return
    if (!Array.isArray(stored) || stored.length !== 2 || !/^0x[a-f0-9]{40}$/.test(stored[1])) {
      rememberWallet()
      return
    }
    const matches = config.connectors.filter(c => c.type !== 'safe' && c.id === stored[0])
    if (matches.length === 1) return { connector: matches[0], address: String(stored[1]) }
  } catch {
    // Absent, disabled or damaged storage leaves the picker available.
  }
}
