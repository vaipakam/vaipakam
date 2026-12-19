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
