import {networkId} from './chains.ts'
import { symbol, type SymbolName } from './model.ts'

type Row = {
  rule?: string
  side: string
  direction: string
  kind: string
  asset: string | null
  loanId: number | null
  amount: string | null
  chainId: number
  txHash: string
  at: number
  note?: string
  feeReason?: string
  markCodes?: string[]
}
export type Statement = {
  address: string
  chainId: number
  from: number
  to: number
  rows: Row[]
  nextAfter: string | null
  readThroughBlock: number
  marks: { text: string }[]
}
type Roll = {
  chainId: number
  kind: string
  loanId: number
  args: { owner: string; amount?: string; rolledAmount?: string; lendingAsset?: string }
  txHash: string
  blockAt: number
}
export type Activity = { chainId: number; wallet: string; events: Roll[]; walletComplete: boolean }
export type Entry = {
  basis?: 'gross' | 'sellerNet'
  uncertain?: boolean
  coin?: SymbolName
  amount: bigint
  loan: number
  at: number
  hash: string
  kind: string
  note?: string
}
function entry(
  coin: SymbolName | undefined,
  value: string | undefined | null,
  loan: number | null,
  at: number,
  hash: string,
  kind: string,
  note?: string,
): Entry {
  if (
    !value ||
    !/^\d{1,78}$/.test(value) ||
    !Number.isSafeInteger(loan) ||
    !loan ||
    !Number.isSafeInteger(at) ||
    !/^0x[0-9a-f]{64}$/i.test(hash)
  )
    throw Error('Invalid history')
  return { coin, amount: BigInt(value), loan, at, hash, kind, note }
}
export function earnings(pages: Statement[], wallet: string, from: number, to: number) {
  const rows: Entry[] = []
  const loans = new Map<number, SymbolName>()
  for (const page of pages) {
    if (
      page.address.toLowerCase() !== wallet.toLowerCase() ||
      page.chainId !== networkId ||
      page.from !== from ||
      page.to !== to ||
      page.readThroughBlock !== pages[0].readThroughBlock ||
      !Number.isSafeInteger(page.readThroughBlock)
    )
      throw Error('Statement changed')
    for (const row of page.rows) {
      if (row.chainId !== networkId || row.at < from || row.at >= to) throw Error('Wrong period')
      if (row.side !== 'lender' || !row.loanId) continue
      const coin = row.asset && symbol(row.asset)
      if (!coin) continue
      if (['Principal lent', 'Principal returned', 'Interest received'].includes(row.kind)) loans.set(row.loanId, coin)
      const seller = row.kind === 'Seller interest received'
      const reversal = row.kind === 'Interest reversed (arrived short)' && row.direction === 'out'
      if (!reversal && ((!seller && row.kind !== 'Interest received') || row.direction !== 'in')) continue
      const net = seller && row.rule === 'SellerInterestClaimClosed.paid'
      if (seller && !net && row.rule !== 'SellerInterestPaid.gross') throw Error('Unknown seller claim basis')
      const uncertain = row.markCodes?.some((code) => code !== 'holder-derived') ?? false
      const event = entry(
        coin,
        row.amount,
        row.loanId,
        row.at,
        row.txHash,
        reversal
          ? 'Interest reversal'
          : net
            ? 'Former holder · net'
            : seller
              ? 'Former holder · gross'
              : 'Gross interest',
        [row.note, row.feeReason, ...(row.markCodes ?? [])].filter(Boolean).join(' · '),
      )
      rows.push({
        ...event,
        basis: net ? 'sellerNet' : 'gross',
        uncertain,
        amount: reversal ? -event.amount : event.amount,
      })
    }
  }
  if (!pages.length || pages.at(-1)?.nextAfter !== null) throw Error('Incomplete statement')
  return { rows, loans }
}
export function reinvestments(activity: Activity, wallet: string, loans: Map<number, SymbolName>) {
  if (activity.chainId !== networkId || activity.wallet.toLowerCase() !== wallet.toLowerCase()) throw Error('Wrong wallet')
  return activity.events.flatMap((e) => {
    const full = e.kind === 'IntentLoanRolled'
    if (!full && e.kind !== 'HeldRecommittedToIntent') return []
    if (e.chainId !== networkId || e.args.owner.toLowerCase() !== wallet.toLowerCase()) return []
    return [
      entry(
        full ? symbol(e.args.lendingAsset ?? '') : loans.get(e.loanId),
        full ? e.args.rolledAmount : e.args.amount,
        e.loanId,
        e.blockAt,
        e.txHash,
        full ? 'Payoff reinvested' : 'Held payment reinvested',
      ),
    ]
  })
}

export function interestTotal(rows: Entry[], coin: SymbolName, basis: 'gross' | 'sellerNet') {
  const included = rows.filter((r) => r.coin === coin && r.basis === basis)
  if (included.some((r) => r.uncertain)) return
  return included.reduce((n, r) => n + r.amount, 0n)
}
