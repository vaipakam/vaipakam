import { proxyFor, transportFailure } from './readRecovery.ts'
import { useEffect, useState } from 'react'
import { createPublicClient, http, erc20Abi, type Address } from 'viem'
import { network, selected } from './chains.ts'
import { clients, diamond, portfolioAbi } from './protocol.ts'
import { useWalletProvider } from './walletContext.ts'
import { assets, type Pair } from './model.ts'
import { openingRange, priced, type Price } from './ltv.ts'

// Fetch one coherent price snapshot independent of typing and dragging.
const browse = createPublicClient({
  chain: network,
  transport: http(network.rpcUrls.default.http[0], { retryCount: 0, timeout: 6000 }),
})
type Client = Pick<typeof browse, 'getBlock' | 'getChainId' | 'readContract'>
async function snapshot(client: Client, pair: Pair, retryTransport = false) {
  function optional(error: unknown) {
    if (retryTransport && transportFailure(error)) throw error
    return undefined
  }
  if (!selected || pair.collectible || (await client.getChainId()) !== network.id) throw Error()
  const { number: blockNumber, timestamp } = await client.getBlock({ blockTag: 'latest' })
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ abi: portfolioAbi, address: diamond, blockNumber, functionName, args }) as Promise<T>
  const coin = assets[pair.coin],
    pledge = assets[pair.pledge]
  async function price(address: Address) {
    const [p, d] = await Promise.all([
      read<Price>('getAssetPrice', address),
      client.readContract({ address, abi: erc20Abi, functionName: 'decimals', blockNumber }),
    ])
    if (d !== 18 || !priced(p)) throw Error()
    return p
  }
  const [[cap, tier], [line], [, tiered, max], minimum, prices] = await Promise.all([
    read<[bigint, number]>('newLoanInitLtvCapBps', pledge),
    read<[number, number]>('getOpeningStamp', pledge),
    read<[bigint, boolean, bigint]>('initRiskBounds', coin, pledge, 0n, 0n),
    read<[boolean, bigint]>('getMinOfferAmount', coin).catch(optional),
    Promise.all([price(coin), price(pledge)]).catch(optional),
  ])
  if (max === (1n << 256n) - 1n) throw Error()
  const range = openingRange(
    tiered && !tier ? 0n : cap,
    line,
    tiered,
    tiered ? 0n : await read<bigint>('getMinHealthFactor'),
  )
  if (!range) throw Error()
  return {
    verify: (a: bigint, c: bigint) => read<[bigint, boolean, bigint]>('initRiskBounds', coin, pledge, a, c),
    ...range,
    blockNumber,
    timestamp,
    line,
    minimum: minimum && (minimum[0] ? minimum[1] : 0n),
    prices: prices && { debt: prices[0], pledge: prices[1] },
  }
}

export function usePairRisk(pair: Pair, account?: Address) {
  const provider = useWalletProvider()
  const [result, set] = useState<Awaited<ReturnType<typeof snapshot>> | null>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    set(undefined)
    async function publicSnapshot() {
      try {
        return await snapshot(browse, pair, true)
      } catch (error) {
        const url = proxyFor(network.id)
        if (!live || !url || !transportFailure(error)) throw error
        // Start from the chain check again. Never splice two snapshots or switch the signing client.
        return snapshot(createPublicClient({
          chain: network,
          transport: http(url, { retryCount: 0, timeout: 6000, fetchOptions: { credentials: 'omit', redirect: 'error' } }),
        }), pair)
      }
    }
    async function run() {
      if (account && provider) {
        if (
          await provider.request({ method: 'eth_chainId' }).then(
            (id) => Number(id) !== network.id,
            () => true,
          )
        )
          return publicSnapshot()
        const s = clients(provider, account)
        await s.guard()
        const result = await snapshot(s.client, pair)
        await s.guard()
        return result
      }
      return publicSnapshot()
    }
    void run().then(
      (x) => {
        if (live) set(x)
      },
      () => {
        if (live) set(null)
      },
    )
    return () => {
      live = false
    }
  }, [pair.id, pair.coin, pair.pledge, account, provider, attempt])
  return { result, refresh: () => retry((n) => n + 1) }
}
