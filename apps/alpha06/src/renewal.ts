import type { RenewalTerms } from '@vaipakam/lib/vaultFundingCommitment'

// Money joins a lending balance under limits its owner signs. Each addition
// replaces the limits signed before it for the whole balance in that token,
// including limits signed in another app. The owner types the amount. Never
// fill it in, even from the previous limit. Zero is a valid answer: no limit
// is signed for putting returned money back.
export type RenewalInput = { ceiling: string; interest: boolean; until: string }
export const blankRenewal: RenewalInput = { ceiling: '', interest: false, until: '' }

export function parseRenewal(input: RenewalInput, now: number, places = 18): RenewalTerms | undefined {
  const text = input.ceiling.trim()
  if (!/^\d{1,36}(\.\d+)?$/.test(text)) return
  const [whole, part = ''] = text.split('.')
  if (part.length > places) return
  const ceiling = BigInt(whole + part.padEnd(places, '0'))
  if (!ceiling) return { ceiling: 0n, interest: false, until: 0n }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.until)) return
  // The whole chosen UTC day counts.
  const end = Date.parse(input.until + 'T23:59:59Z') / 1000
  if (!Number.isFinite(end) || new Date(end * 1000).toISOString().slice(0,10) !== input.until || end <= now) return
  return { ceiling, interest: input.interest, until: BigInt(end) }
}
