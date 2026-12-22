import { events } from './channels.ts'
import { localTime } from './waitTime.ts'
import type { Network } from './chains.ts'

const roles = ['Owner', 'Signer', 'Recovery nominee', 'Recovery address']
const changes = new Map([
  ['illiquid_pair_consent', 'Asset pair consent recorded'],
  ['asset_access_raised', 'Asset access increase requested'],
  ['nft_protection_off', 'NFT restrictions switched off'],
  ['protected_mode_off', 'Protected mode switched off'],
  ['keeper_access_on', 'Keeper access enabled'],
  ['keeper_actions_added', 'Keeper permissions expanded'],
  ['loan_keeper_on', 'Keeper enabled for a loan'],
  ['offer_keeper_on', 'Keeper enabled for an offer'],
  ['position_approval', 'Position transfer approval granted'],
  ['position_approval_all', 'Transfer approval granted for all positions'],
])

type Bag = Record<string, unknown>
const bag = (value: unknown): value is Bag => !!value && typeof value === 'object' && !Array.isArray(value)
const address = (a: unknown) => typeof a === 'string' && /^0x[0-9a-f]{40}$/i.test(a) && !/^0x0{40}$/i.test(a)
  ? a.slice(0,6) + '…' + a.slice(-4) : undefined
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

function roleChange(data: Bag) {
  const role = data.role
  const before = address(data.oldAddr), after = address(data.newAddr)
  if (data.step !== 'protection_role' || typeof role !== 'number' || !Number.isInteger(role) || !roles[role] ||
      (data.oldAddr !== undefined && !before) || (data.newAddr !== undefined && !after)) return
  // Requests and cancellations emit the same role event before the delay ends.
  if (role === 3 && (before || after))
    return 'Recovery address update · ' + [before, after].filter(Boolean).join(' → ')
  if (before && after) return roles[role] + ' changed from ' + before + ' to ' + after
  if (after) return roles[role] + ' added · ' + after
  if (before) return roles[role] + ' removed · ' + before
}

function accessChange(data: Bag) {
  if (typeof data.step !== 'string') return
  const text = changes.get(data.step)
  if (data.step !== 'asset_access_raised' && data.step !== 'illiquid_pair_consent') return text
  // A later event may supersede the recorded deadline. Never infer current eligibility.
  if (data.usableFrom === 0) return text + ' · No delay recorded'
  return text + (integer(data.usableFrom) && data.usableFrom <= 8640000000000
    ? ' · Recorded start time ' + localTime(BigInt(data.usableFrom))
    : ' · Start time unavailable')
}

export function accountNotices(input: unknown, wallet: string, chain: Network) {
  if (!bag(input) || input.chainId !== chain || typeof input.address !== 'string' ||
      input.address.toLowerCase() !== wallet.toLowerCase() || !Array.isArray(input.notifications))
    throw Error('Invalid notification page')
  const seen = new Set<number>()
  const rows = input.notifications.flatMap((row: unknown) => {
    if (!bag(row) || typeof row.kind !== 'string') throw Error('Invalid notification')
    const control = row.kind === 'protection_changed'
    if (!control && row.kind !== 'protection_lowered') return []
    if (!integer(row.id)) throw Error('Invalid notification id')
    if (seen.has(row.id)) return []
    seen.add(row.id)
    const data = bag(row.data) ? row.data : {}
    const detail = control ? roleChange(data) : accessChange(data)
    const at = integer(row.createdAt) && row.createdAt <= 8640000000000 ? row.createdAt * 1000 : undefined
    return [{ id: row.id, control, recovery: control && data.role === 3, detail: detail ?? 'Change details unavailable', at,
      block: integer(row.blockNumber) ? row.blockNumber : undefined }]
  })
  // Keep role changes visible ahead of routine access events in the collapsed card.
  rows.sort((a, b) => Number(b.control) - Number(a.control))
  return { rows, events: events(input.notifications), more: input.nextBefore != null }
}
