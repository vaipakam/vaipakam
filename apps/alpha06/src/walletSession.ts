import { network } from './chains.ts'
import { safeReceipt } from './safeReceipt.ts'
import type { Address, EIP1193Provider, Hex } from 'viem'

type Connection = {
  address: Address
  chainId: number
  connector: { uid: string; type?: string; getProvider(): Promise<unknown> }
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
    if (connection.chainId !== network.id) return publish({ generation, status: 'switch' })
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
      if (Number(chain) !== network.id || accounts[0]?.toLowerCase() !== connection.address.toLowerCase())
        throw Error('Wallet changed')
      const safe = connection.connector.type === 'safe'
      const provider: EIP1193Provider = {
        request: async (args) => {
          if (current.provider !== provider) throw Error('Wallet changed. Reconnect on ' + network.name + '.')
          if (args.method === 'personal_sign' || args.method === 'eth_sendTransaction' || args.method === 'eth_signTypedData_v4') {
            const [id, accounts] = await Promise.all([
              raw.request({ method: 'eth_chainId' }),
              raw.request({ method: 'eth_accounts' }),
            ])
            if (current.provider !== provider) throw Error('Wallet changed')
            const owner = connection.address.toLowerCase()
            if (accounts[0]?.toLowerCase() !== owner || Number(id) !== network.id) {
              publish({
                generation: generation + 1,
                status: accounts[0]?.toLowerCase() === owner ? 'switch' : 'failed',
              })
              throw Error('Wallet or network changed')
            }
            let from: string, chainId: unknown
            if (args.method === 'eth_sendTransaction') {
              const [tx] = args.params as [{ from: string; chainId?: string }]
              from = tx.from
              chainId = tx.chainId
            } else if(args.method === 'personal_sign') {
              from = (args.params as [string,string])[1]
            } else {
              const [address, data] = args.params as [string, string]
              from = address
              chainId = JSON.parse(data).domain.chainId
            }
            if (from?.toLowerCase() !== owner || (chainId != null && Number(chainId) !== network.id))
              throw Error('Unexpected account or network')
          }
          if (safe && args.method === 'eth_getTransactionReceipt') {
            const [hash] = args.params as [Hex]
            const receipt = await raw.request({ method: 'eth_getTransactionReceipt', params: [hash] })
            if (current.provider !== provider) throw Error('Wallet changed. Reconnect on ' + network.name + '.')
            if (!receipt) return null
            return safeReceipt(raw, connection.address, hash, receipt)
          }
          return Reflect.apply(raw.request, raw, [args])
        },
        on: raw.on?.bind(raw),
        removeListener: raw.removeListener?.bind(raw),
      }
      publish({ generation, status: 'ready', safe, account: connection.address, provider })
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

// An unsigned order may resume only in its originating view and wallet flow.
export function pendingReview(
  order: { path: string; until: number },
  view: {
    path: string
    now: number
    open: boolean
    pending: boolean
    status: Session['status']
    terms: boolean
    account?: string
  },
) {
  if (order.path !== view.path || view.now >= order.until || (!view.open && !view.pending && view.status === 'idle'))
    return 'discard'
  if (view.account && !view.open && view.terms && view.status === 'ready') return 'review'
  return 'wait'
}
