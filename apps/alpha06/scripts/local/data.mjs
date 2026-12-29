import { createPublicClient, http, formatEther } from 'viem'
import { autoLendRanges, slotLongestAt } from '@vaipakam/lib/lendBookAnswer'
import LenderIntentView from '@vaipakam/contracts/abis/LenderIntentViewFacet.json' with { type: 'json' }
import LendingBalance from '@vaipakam/contracts/abis/LendingBalanceFacet.json' with { type: 'json' }
import Metrics from '@vaipakam/contracts/abis/MetricsFacet.json' with { type: 'json' }
import OfferCancel from '@vaipakam/contracts/abis/OfferCancelFacet.json' with { type: 'json' }

const abi = [...LenderIntentView, ...LendingBalance, ...Metrics, ...OfferCancel]
export function market(url, accounts, { diamond, testnetMocks: m }) {
  const address = accounts[7]
  const targets = [diamond, m.liquidToken2, m.mWeth].map((x) => x.toLowerCase())
  const client = createPublicClient({ transport: http(url, { retryCount: 0, batch: { batchSize: 40, wait: 3 } }) })

  async function readBook() {
    const b = await client.getBlock(),
      at = Number(b.timestamp)
    const get = (functionName, ...args) =>
      client.readContract({ address: diamond, abi, functionName, args, blockNumber: b.number })
    const orders = [],
      slots = [],
      balances = new Map()
    const owners = accounts.slice(2, 8)
    const pair = targets.slice(1)
    await Promise.all(
      owners.map(async (account) => {
        const owner = account.toLowerCase()
        const [balance, list] = await Promise.all([
          get('getLendingBalance', owner, pair[0]),
          get('getOwnerAssetSlots', owner, pair[0]),
        ])
        balances.set(owner, balance)
        for (const s of list)
          if (
            s.collateralAsset.toLowerCase() === pair[1] &&
            s.maxExposure > 0n &&
            (!s.lendUntil || Number(s.lendUntil) > at)
          ) {
            slots.push({
              owner,
              slot: s.slot,
              minRateBps: Number(s.minRateBps),
              linked: false,
              maxExposure: s.maxExposure,
              live: s.livePrincipal,
              minFill: s.minFillAmount,
              maxDurationDays: s.maxDurationDays,
              lendUntil: Number(s.lendUntil),
              instant: false,
            })
          }
      }),
    )
    for (let i = 0; i < 160; i += 8) {
      const [ids, count] = await get('getActiveOffersByAssetPair', ...pair, BigInt(i), 8n)
      const rows = await Promise.all(ids.map((id) => get('getOfferDetails', id)))
      for (const o of rows)
        if (!o.accepted && (!o.expiresAt || o.expiresAt > at))
          orders.push({
            ...o,
            refinanceTargetLoanId: Number(o.refinanceTargetLoanId),
            offerId: Number(o.id),
            chainId: 84532,
            status: 'active',
            makerTerms: { state: 'current' },
            durationDays: Number(o.durationDays),
            interestRateBps: Number(o.interestRateBps),
            interestRateBpsMax: Number(o.interestRateBpsMax),
            expiresAt: Number(o.expiresAt),
            dueBy: Number(o.dueBy || 0),
          })
      if (i + 8 >= Number(count)) break
    }
    function capacity(days) {
      const { levels, total, lenders } = autoLendRanges(
        slots.filter((s) => slotLongestAt(s, at) >= days),
        balances,
        at,
      )[0]
      return {
        chainId: 84532,
        lendingAsset: pair[0],
        collateralAsset: pair[1],
        termDays: days,
        judgedAt: at,
        indexBehind: false,
        allocation: 'balance-counted-once-lowest-floor-first',
        levels,
        total,
        lenders,
      }
    }
    return {
      diamond,
      at,
      orders,
      slots,
      balances,
      capacity,
      stats: {
        lending: orders.filter((o) => o.offerType === 0).length,
        borrowing: orders.filter((o) => o.offerType === 1).length,
        rules: slots.length,
        funded: formatEther([...balances.values()].reduce((x, y) => x + y, 0n)),
      },
    }
  }

  return { address, targets, readBook, client, url }
}
