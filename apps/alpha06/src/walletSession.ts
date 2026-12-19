import type { Address, EIP1193Provider } from 'viem'
import { baseSepolia } from 'viem/chains'

type Connection = {
  address: Address
  chainId: number
  connector: { uid: string; id?: string; getProvider(): Promise<unknown> }
}
type Session = {
  generation: number
  status: 'idle' | 'switch' | 'checking' | 'failed' | 'ready'
  safe?: boolean
  account?: Address
  provider?: EIP1193Provider
}

// A connector can return the same provider after reconnect. Give each session
// a distinct request handle so a previous review can never use the new session.
export function createWalletSession() {
  const listeners = new Set<() => void>()
  let current: Session = { generation: 0, status: 'idle' }
  function publish(next: Session) {
    current = next
    listeners.forEach((listener) => listener())
  }
  async function select(connection?: Connection) {
    const generation = current.generation + (current.provider ? 1 : 0)
    if (!connection) return publish({ generation, status: 'idle' })
    if (connection.chainId !== baseSepolia.id) return publish({ generation, status: 'switch' })
    const pending: Session = { generation, status: 'checking' }
    publish(pending)
    try {
      const raw = (await connection.connector.getProvider()) as EIP1193Provider
      if (current !== pending) return
      const [chain, accounts] = await Promise.all([
        raw.request({ method: 'eth_chainId' }),
        raw.request({ method: 'eth_accounts' }),
      ])
      if (current !== pending) return
      if (Number(chain) !== baseSepolia.id || accounts[0]?.toLowerCase() !== connection.address.toLowerCase())
        throw Error('Wallet changed')
      const provider: EIP1193Provider = {
        request: async (args) => {
          if (current.provider !== provider) throw Error('Wallet changed. Reconnect on Base Sepolia.')
          return Reflect.apply(raw.request, raw, [args])
        },
        on: raw.on?.bind(raw),
        removeListener: raw.removeListener?.bind(raw),
      }
      publish({ generation, status: 'ready', safe: connection.connector.id === 'safe', account: connection.address, provider })
    } catch {
      if (current === pending) publish({ generation, status: 'failed' })
    }
  }
  return {
    select,
    snapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
