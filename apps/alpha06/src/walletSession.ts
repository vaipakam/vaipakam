import { submitted, received } from './awaitingReceipt.ts'
import { network } from './chains.ts'
import { safeReceipt } from './safeReceipt.ts'
import type { Address, EIP1193Provider, Hex } from 'viem'
import { scopedWallet, targetReader } from './scopedWallet.ts'

type Connection = {
  address: Address
  chainId: number
  connector: { uid: string; type?: string; getProvider(): Promise<unknown> }
}
type Session = {
  generation: number
  status: 'idle' | 'switch' | 'checking' | 'failed' | 'ready'
  scoped?: boolean
  safe?: boolean
  account?: Address
  provider?: EIP1193Provider
}

// A connector can return the same provider after reconnect. Give each session
// a distinct request handle so a previous review can never use the new session.
export function createWalletSession(reader = targetReader) {
  const listeners = new Set<() => void>()
  let current: Session = { generation: 0, status: 'idle' }
  function publish(next: Session) {
    current = next
    listeners.forEach((listener) => listener())
  }
  async function select(connection?: Connection) {
    const generation = current.generation + (current.provider ? 1 : 0)
    if (!connection) return publish({ generation, status: 'idle' })
    const scoped = connection.chainId !== network.id
    if (scoped && connection.connector.type !== 'walletConnect' && connection.connector.type !== 'injected')
      return publish({ generation, status: 'switch' })
    const pending: Session = { generation, status: 'checking' }
    let provider: EIP1193Provider | undefined
    const active = () => current === pending || (!!provider && current.provider === provider)
    function unavailable() {
      if (active()) publish({ generation: generation + (current.provider ? 1 : 0), status: 'switch' })
    }
    // A legacy wallet may ignore unknown discovery requests.
    const timeout = scoped ? setTimeout(unavailable, 7000) : undefined
    publish(pending)
    try {
      const source = (await connection.connector.getProvider()) as EIP1193Provider
      if (current !== pending) return
      const raw = scoped
        ? await scopedWallet(
            source,
            connection.connector.type,
            connection.address,
            connection.chainId,
            network.id,
            active,
            unavailable,
            reader,
          )
        : source
      if (current !== pending) return
      const [chain, accounts] = await Promise.all([
        raw.request({ method: 'eth_chainId' }),
        raw.request({ method: 'eth_accounts' }),
      ])
      if (current !== pending) return
      if (Number(chain) !== network.id || accounts[0]?.toLowerCase() !== connection.address.toLowerCase())
        throw Error('Wallet changed')
      const safe = connection.connector.type === 'safe'
      provider = {
        request: async (args) => {
          if (current.provider !== provider) throw Error('Wallet changed. Reconnect on ' + network.name + '.')
          if (safe && args.method === 'eth_getTransactionReceipt') {
            const [hash] = args.params as [Hex]
            const receipt = await raw.request({ method: 'eth_getTransactionReceipt', params: [hash] })
            if (current.provider !== provider) throw Error('Wallet changed. Reconnect on ' + network.name + '.')
            if (!receipt) return null
            return safeReceipt(raw, connection.address, hash, receipt)
          }
          const result = await Reflect.apply(raw.request, raw, [args])
          if (scoped && args.method === 'eth_sendTransaction') submitted(connection.address, result)
          if (args.method === 'eth_getTransactionReceipt') {
            const [hash] = args.params as [Hex]
            received(connection.address, hash, result)
          }
          return result
        },
        on: raw.on?.bind(raw),
        removeListener: raw.removeListener?.bind(raw),
      }
      publish({ generation, status: 'ready', scoped, safe, account: connection.address, provider })
    } catch {
      if (current === pending) publish({ generation, status: scoped ? 'switch' : 'failed' })
    } finally {
      clearTimeout(timeout)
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
