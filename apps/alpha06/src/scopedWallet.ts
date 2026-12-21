import { createPublicClient, http, type Address, type EIP1193Provider } from 'viem'
import { chains, type Network } from './chains.ts'

type Request = { method: string; params?: unknown }
export type Read = (request: Request) => Promise<unknown>
type Namespace = { accounts: string[]; methods: string[]; chains?: string[]; references?: string[] }
type Client = {
  session: { get(topic: string): { expiry: number; namespaces: Record<string, Namespace> } }
  request(args: { topic: string; chainId: string; request: Request }): Promise<unknown>
}

// Only public reads can leave the wallet session. Never send signing payloads to an RPC.
const reads = new Set([
  'eth_chainId',
  'eth_call',
  'eth_estimateGas',
  'eth_getCode',
  'eth_getBalance',
  'eth_blockNumber',
  'eth_getBlockByNumber',
  'eth_getBlockByHash',
  'eth_getTransactionCount',
  'eth_getTransactionByHash',
  'eth_getTransactionReceipt',
  'eth_gasPrice',
  'eth_maxPriorityFeePerGas',
  'eth_feeHistory',
  'eth_getLogs',
])
function transportFailed(error: unknown) {
  return (
    error instanceof TypeError ||
    (error instanceof Error && ['HttpRequestError', 'TimeoutError', 'AbortError', 'NetworkError'].includes(error.name))
  )
}

// A public endpoint may accept discovery, then throttle a burst of market reads.
// Never repeat a contract refusal, a pending receipt or a signing request.
export async function verifiedReads(id: Network, primary: Read, backup?: Read): Promise<Read> {
  const check = async (read: Read) => {
    if (Number(await read({ method: 'eth_chainId' })) !== id) throw Error('Unexpected network')
    return read
  }
  let checking: Promise<Read> | undefined
  function fallback() {
    if (!backup) throw Error('Network reads unavailable')
    return (checking ??= check(backup).catch((error) => {
      checking = undefined
      throw error
    }))
  }
  const first = await check(primary).catch(fallback)
  return async (args) => {
    if (!reads.has(args.method)) throw Error('Unsupported read method')
    try {
      return await first(args)
    } catch (error) {
      const { code, details } = (error ?? {}) as { code?: number; details?: string }
      const limited = code === 429 || (code === -32007 && /request limit reached/i.test(details ?? ''))
      // A public replica can lag the block pinned by a market snapshot. Keep
      // the exact block on retry, and never match a contract revert message.
      const lagging =
        args.method === 'eth_call' && code === -32000 && /^unsupported block number [0-9]+$/.test(details ?? '')
      if (!backup || first === backup || !(transportFailed(error) || limited || lagging)) throw error
      return (await fallback())(args)
    }
  }
}

export async function targetReader(id: Network): Promise<Read> {
  const chain = chains.find((c) => c.id === id)!
  const proxy = import.meta.env?.VITE_RPC_PROXY_ORIGIN?.replace(/\/$/, '')
  function endpoint(url: string): Read {
    // Coalesce parallel inventory reads and pace bursts on shared public endpoints.
    // These requests are read-only. Signatures never enter this transport.
    const batchSize = 8
    let slots = batchSize
    let release = Promise.resolve()
    const client = createPublicClient({
      chain,
      transport: http(url, {
        retryCount: 0,
        timeout: 3000,
        batch: { wait: 40, batchSize },
      }),
    })
    return async (args) => {
      // Admit eight reads per window before starting the HTTP timeout. Chain
      // windows so a suspended tab cannot release the entire queue at once.
      if (slots === 0) {
        slots = batchSize
        release = release.then(() => new Promise<void>((resolve) => setTimeout(resolve, 410)))
      }
      slots--
      await release
      return client.request(args as Parameters<typeof client.request>[0])
    }
  }
  return verifiedReads(
    id,
    endpoint(chain.rpcUrls.default.http[0]),
    proxy === 'https://rpc.vaipakam.com' ? endpoint(proxy + '/rpc/' + id) : undefined,
  )
}

// A multichain connection alone does not mean that a default EIP-1193 request
// can target another chain. Only use the session client's explicit CAIP-2 route.
export async function scopedWallet(
  raw: EIP1193Provider,
  kind: string | undefined,
  account: Address,
  source: number,
  target: Network,
  active: () => boolean,
  unavailable: () => void,
  reader = targetReader,
): Promise<EIP1193Provider> {
  const wc = raw as EIP1193Provider & { session?: { topic: string }; signer?: { client: Client } }
  const topic = wc.session?.topic
  const client = wc.signer?.client
  const chainId = 'eip155:' + target
  const owner = account.toLowerCase()
  const injected = kind === 'injected'
  const rpc = raw.request.bind(raw) as unknown as (request: { method: string; params?: object }) => Promise<unknown>
  const check = () => {
    if (!active()) throw Error('Wallet changed')
  }
  function permits(ns?: Namespace) {
    return (
      ns &&
      (!ns.chains || ns.chains.includes(chainId)) &&
      ns.accounts.some((a) => a.toLowerCase() === chainId + ':' + owner) &&
      ['eth_sendTransaction', 'eth_signTypedData_v4'].every((m) => ns.methods.includes(m))
    )
  }
  async function authorize() {
    check()
    try {
      if (injected) {
        // Read existing CAIP-25 permission only. Never create or widen a session here.
        const session = (await rpc({ method: 'wallet_getSession' })) as { sessionScopes: Record<string, Namespace> }
        const specific = session.sessionScopes[chainId]
        const shared = session.sessionScopes.eip155
        if (specific ? permits(specific) : shared?.references?.includes(String(target)) && permits(shared)) return
      } else if (topic && client?.request && wc.session?.topic === topic && wc.signer?.client === client) {
        const session = client.session.get(topic)
        if (session.expiry > Date.now() / 1000 && permits(session.namespaces[chainId] ?? session.namespaces.eip155))
          return
      }
    } catch {
      /* Session removed, unsupported or malformed. */
    }
    unavailable()
    throw Error('Network authorization changed')
  }
  await authorize()
  check()
  const read = await reader(target)
  async function verify() {
    const [id, addresses] = await Promise.all([
      raw.request({ method: 'eth_chainId' }),
      raw.request({ method: 'eth_accounts' }),
    ])
    await authorize()
    check()
    if (Number(id) !== source || addresses[0]?.toLowerCase() !== owner) {
      unavailable()
      throw Error('Wallet changed')
    }
  }
  const request: Read = async (args) => {
    check()
    if (args.method === 'eth_accounts') {
      await verify()
      return [account]
    }
    if (reads.has(args.method)) {
      let result
      try {
        result = await read(args)
      } catch (error) {
        // A simulation revert or a missing receipt does not indicate loss of transport.
        if (transportFailed(error) || args.method === 'eth_chainId') unavailable()
        throw error
      }
      check()
      if (args.method === 'eth_chainId' && Number(result) !== target) {
        unavailable()
        throw Error('Unexpected network')
      }
      return result
    }
    const params = args.params as unknown[]
    if (args.method === 'eth_sendTransaction') {
      const tx = params[0] as { from: string; chainId?: string }
      if (tx.from.toLowerCase() !== owner || (tx.chainId != null && Number(tx.chainId) !== target))
        throw Error('Unexpected transaction account or network')
    } else if (args.method === 'eth_signTypedData_v4') {
      const data = typeof params[1] === 'string' ? JSON.parse(params[1]) : params[1]
      const id = data.domain.chainId
      if (String(params[0]).toLowerCase() !== owner || (id != null && Number(id) !== target))
        throw Error('Unexpected signature account or network')
    } else throw Error('Unsupported wallet method')
    await verify()
    // Never retry a signature, including after rejection or an ambiguous relay failure.
    try {
      check()
      if (injected) {
        const response = (await rpc({ method: 'wallet_invokeMethod', params: { scope: chainId, request: args } })) as {
          scope: string
          result: { method: string; result?: string; error?: { code: number; message: string } }
        }
        const invalid = Error('Unexpected wallet response. Check wallet activity before retrying.')
        if (response?.scope !== chainId || response.result?.method !== args.method) throw invalid
        const { result, error } = response.result
        if (error) throw Object.assign(Error(error.message), { code: error.code })
        if (
          typeof result !== 'string' ||
          !/^0x(?:[a-fA-F0-9]{2})+$/.test(result) ||
          (args.method === 'eth_sendTransaction' && result.length !== 66)
        )
          throw invalid
        return result
      }
      return await client!.request({ topic: topic!, chainId, request: args })
    } catch (error) {
      if ([-32601, 4200, 4901, 5100, 5101, 5103].includes(Number((error as { code?: number })?.code))) unavailable()
      throw error
    }
  }
  return {
    request: request as EIP1193Provider['request'],
    on: raw.on?.bind(raw),
    removeListener: raw.removeListener?.bind(raw),
  }
}
