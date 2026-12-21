import { useEffect, useState } from 'react'
import { type Abi, toFunctionSelector } from 'viem'
import cash from '@vaipakam/contracts/abis/LenderCashOutFacet.json'
import { clients, diamond, type Position } from './protocol.ts'
import { exact } from './model.ts'

type Choice = { open: boolean; refusals: { reason: string; reopensAt: bigint }[] }
type Options = {
  loanId: bigint
  holder: string
  sellNow: Choice
  sellAtMyPrice: Choice
  borrowAgainstIt: Choice
  openRoute: number
  maxSellPrincipal: bigint
  advanceCeiling: bigint
}
const labels = new Map<string, string>([
  [toFunctionSelector('SaleLoanPastMaturity()'), 'Maturity reached'],
  [toFunctionSelector('AdvanceLoanPastDue(uint256,uint256)'), 'Maturity reached'],
  [toFunctionSelector('SaleListingWindowInvalid()'), 'Listing window unavailable'],
  [toFunctionSelector('SaleRelistCooldownActive(uint64)'), 'Listing cooldown'],
  [toFunctionSelector('PositionCoolingDown(uint256,uint64,uint64)'), 'Position cooldown'],
  [toFunctionSelector('AdvanceLocksPosition(uint256)'), 'Advance outstanding'],
  [toFunctionSelector('SaleOfferAlreadyExists()'), 'Already listed'],
  [toFunctionSelector('OffsetActiveOnLoan()'), 'Offset active'],
  [toFunctionSelector('EnforcedPause()'), 'Protocol paused'],
])
function verdict(choice: Choice) {
  if (choice.open && !choice.refusals.length) return 'Position checks passed'
  return (
    choice.refusals
      .map(
        ({ reason, reopensAt }) =>
          (labels.get(reason.slice(0, 10)) ?? 'Restricted by protocol') +
          (reopensAt > 0n && reopensAt <= 8640000000000n
            ? ' · Earliest change ' + new Date(Number(reopensAt) * 1000).toLocaleString()
            : ''),
      )
      .join(' · ') || 'Unavailable'
  )
}
export function LenderOptions({ position, block, token }: { position: Position; block: bigint; token: bigint }) {
  const [result, set] = useState<Options | null>()
  useEffect(() => {
    let live = true
    const { account, provider, id } = position
    async function read() {
      const { client, guard } = clients(provider, account)
      await guard()
      const o = (await client.readContract({
        address: diamond,
        abi: cash as Abi,
        functionName: 'cashOptions',
        args: [token, account, 0n],
        blockNumber: block,
      })) as Options
      await guard()
      if (o.loanId !== BigInt(id) || o.holder.toLowerCase() !== account.toLowerCase()) throw Error()
      if (live) set(o)
    }
    void read().catch(() => {
      if (live) set(null)
    })
    return () => {
      live = false
    }
  }, [position, block, token])
  if (!result) return <small>{result === null ? 'Early access checks unavailable' : 'Checking lender options…'}</small>
  const coin = position.pair.coin
  return (
    <details className="channelSettings">
      <summary>Lender options · Read only</summary>
      <small>
        Block {String(block)} ·{' '}
        {['No open route', 'Listed', 'Offset active', 'Advance active'][result.openRoute] ?? 'Route unknown'}
      </small>
      <p>Sell now · {verdict(result.sellNow)}</p>
      <p>List at a price · {verdict(result.sellAtMyPrice)}</p>
      <small>
        Sales transfer the whole position ({exact(result.maxSellPrincipal)} {coin} principal). No buyer or price
        confirmed.
      </small>
      <p>Advance · {verdict(result.borrowAgainstIt)}</p>
      {result.borrowAgainstIt.open && (
        <small>
          Protocol ceiling {exact(result.advanceCeiling)} {coin} before checking a funding source. An advance creates
          debt and restricts sales. No funding confirmed.
        </small>
      )}
    </details>
  )
}
