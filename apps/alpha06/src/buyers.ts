import type { Address } from 'viem'
import { manage, advanceQuote, type State, type Source } from './management.ts'
import { buyer } from './positionRules.ts'
import type { Holding } from './protocol.ts'

type Balance = { owner: Address; lendingAsset: Address; balance: bigint }
type Slot = { collateralAsset: Address; slot: number; minFillAmount: bigint }
type Offer = { collateralKind: number; id: bigint; offerType: number; creator: Address }
type Outcome = { filled: boolean; received: bigint }
export type Quote = { source: Source; received: bigint }
export async function discover(p: Holding, page = 0) {
  const { read, loan, options, block, token, id } = await manage(p)
  if (!options?.sellNow.open) throw Error('Sale unavailable')
  const { principalAsset: asset, collateralAsset: other } = loan
  const offset = BigInt(page) * 16n
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const [, held] = await read<[Address, bigint]>('getHeldForLender', id)
  const [orders, balances] = await Promise.all([
    read<[bigint[], bigint]>('getActiveOffersByAssetPair', asset, other, offset, 16n).catch(() => undefined),
    read<[Balance[], bigint]>('getFundedBalances', offset, 16n).catch(() => undefined),
  ])
  let partial = !orders || !balances
  const sources: Source[] = []
  if (orders?.[0].length) {
    const offers = await read<Offer[]>('getOffersWithState', orders[0]).catch(() => undefined)
    if (!offers) partial = true
    for (const o of offers ?? [])
      if (o.collateralKind === 0 && o.offerType === 0 && !same(o.creator, p.account))
        sources.push({ kind: 1, ref: String(o.id), slot: '' })
  }
  for (const b of balances?.[0] ?? []) {
    if (!same(b.lendingAsset, asset) || !b.balance || same(b.owner, p.account)) continue
    const slots = await read<Slot[]>('getOwnerAssetSlots', b.owner, asset).catch(() => undefined)
    if (!slots) partial = true
    for (const item of slots ?? [])
      if (same(item.collateralAsset, other)) {
        for (const kind of [2, 0]) sources.push({ kind, ref: b.owner, slot: String(item.slot) })
      }
  }
  const quotes: Quote[] = []
  for (let i = 0; i < sources.length; i += 2) {
    const chunk = sources.slice(i, i + 2)
    const outcomes = await read<Outcome[]>(
      'previewSellNow',
      token,
      p.account,
      chunk.map((s) => buyer(s.kind, s.ref, s.slot)),
      held,
    ).catch(() => undefined)
    if (outcomes?.length !== chunk.length) {
      partial = true
      continue
    }
    outcomes.forEach((o, j) => {
      if (o.filled && o.received > 0n) quotes.push({ source: chunk[j], received: o.received })
    })
  }
  return {
    quotes,
    block,
    partial,
    more: !!((orders && orders[1] > offset + 16n) || (balances && balances[1] > offset + 16n)),
  }
}

export async function advancePage(s: State, n: bigint, page: number) {
  if (!s.options?.borrowAgainstIt.open || n <= 0n) throw Error('Unavailable')
  const { principalAsset: asset, collateralAsset: pledge } = s.loan
  const offset = BigInt(page) * 8n
  const [balances, total] = await s.read<[Balance[], bigint]>('getFundedBalances', offset, 8n)
  const rows = []
  let partial = false
  for (const b of balances) {
    if (
      b.balance < n ||
      b.lendingAsset.toLowerCase() !== asset.toLowerCase() ||
      b.owner.toLowerCase() === s.p.account.toLowerCase()
    )
      continue
    const slots = await s.read<Slot[]>('getOwnerAssetSlots', b.owner, asset).catch(() => undefined)
    if (!slots) partial = true
    for (const item of slots ?? []) {
      if (item.collateralAsset.toLowerCase() !== pledge.toLowerCase() || n < item.minFillAmount) continue
      const source = { kind: 2, ref: b.owner, slot: String(item.slot) }
      try {
        const slot = await s.read<{ consent: boolean }>('getAdvanceSlot', b.owner, asset, pledge, item.slot)
        if (!slot.consent) continue
        const q = await advanceQuote(s, source, n)
        if (q) rows.push({ source, q })
      } catch {
        partial = true
      }
    }
  }
  return { rows, partial, more: total > offset + 8n }
}
