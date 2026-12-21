import { useEffect, useState } from 'react'
import type { Address } from 'viem'
import { useWalletProvider } from './walletContext.ts'
import { clients, diamond, portfolioAbi } from './protocol.ts'
import { assets, exact, pct, type Pair } from './model.ts'
import { draftAmount } from './ltv.ts'
import { Help } from './help/Guide.tsx'

type Risk = { ltv: bigint; cap: bigint; floor: bigint; tiered: boolean; maximum: bigint; block: bigint }
export function DraftRisk({
  account,
  pair,
  lend,
  a,
  c,
  set,
}: {
  account: Address
  pair: Pair
  lend: boolean
  a: bigint
  c: bigint
  set: (value: string) => void
}) {
  const provider = useWalletProvider()
  const [risk, show] = useState<Risk | null>()
  const [target, choose] = useState<number>()
  useEffect(() => {
    if (!provider) return
    let live = true
    async function read() {
      if (!provider) return
      const { client, guard } = clients(provider, account)
      await guard()
      const block = await client.getBlock({ blockTag: 'latest' })
      const readAt = <T,>(functionName: string, ...args: unknown[]) =>
        client.readContract({
          address: diamond,
          abi: portfolioAbi,
          functionName,
          args,
          blockNumber: block.number,
        }) as Promise<T>
      const coin = assets[pair.coin],
        pledge = assets[pair.pledge]
      const [ltv, [cap], [floor, tiered, maximum]] = await Promise.all([
        readAt<bigint>('calculateLTV', coin, a, pledge, c),
        readAt<[bigint]>('newLoanInitLtvCapBps', pledge),
        readAt<[bigint, boolean, bigint]>('initRiskBounds', coin, pledge, a, c),
      ])
      await guard()
      if (live) show({ ltv, cap, floor, tiered, maximum, block: block.number })
    }
    const timer = setTimeout(
      () =>
        read().catch(() => {
          if (live) show(null)
        }),
      450,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [account, pair, provider, a, c])
  if (!risk) return <small>{risk === null || !provider ? 'Draft LTV unavailable' : 'Checking draft LTV…'}</small>
  const { ltv, cap, floor, tiered, maximum } = risk
  if (maximum === (1n << 256n) - 1n) return <small>Opening LTV bounds unavailable</small>
  const value = target ?? Math.max(1, Math.min(Number(ltv), Number(cap)))
  const amount = draftAmount(lend, BigInt(value), cap, floor, maximum)
  return (
    <section className="draftRisk">
      <strong>
        Draft LTV <Help topic="markets/ltv" /> {ltv > 1000000n ? '> 10,000%' : pct(Number(ltv))}
      </strong>
      <small>
        Opening cap {pct(Number(cap))} · Block {String(risk.block)}
      </small>
      {(ltv > cap || a > maximum || c < floor) && <span role="status">Outside opening limits</span>}
      <small>
        {cap === 0n
          ? 'Opening disabled'
          : lend
            ? 'Minimum collateral ' + exact(floor) + ' ' + pair.pledge
            : 'Maximum loan ' + exact(maximum) + ' ' + pair.coin}
      </small>
      {tiered && draftAmount(lend, cap, cap, floor, maximum) && (
        <>
          <label>
            Target LTV · {pct(value)}
            <input
              type="range"
              min="1"
              max={Number(cap)}
              step="1"
              value={value}
              aria-valuetext={pct(value)}
              onChange={(e) => choose(Number(e.target.value))}
            />
          </label>
          {target !== undefined && amount && (
            <button type="button" onClick={() => set(exact(amount))}>
              Set {lend ? 'collateral' : 'loan'} to {exact(amount)} {lend ? pair.pledge : pair.coin}
            </button>
          )}
          <small>
            Estimated from opening limits. {lend ? 'Loan amount' : 'Collateral'} stays fixed. Review checks current
            prices again.
          </small>
        </>
      )}
    </section>
  )
}
