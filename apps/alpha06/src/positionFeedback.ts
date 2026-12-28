import { extractRevertName, extractRevertSelector } from '@vaipakam/lib/revertData'
import { toFunctionSelector } from 'viem'

// Only the contract can decide whether expiry, a partial fill or a dead route bypasses this wait.
export function cancelWait(error: unknown, createdAt: bigint, blockTime: bigint) {
  if (
    extractRevertName(error) !== 'CancelCooldownActive' &&
    extractRevertSelector(error) !== toFunctionSelector('CancelCooldownActive()')
  )
    return
  const end = createdAt + 300n
  if (createdAt > 0n && createdAt <= blockTime && end > blockTime) return end
}

export function holderWait(blocker: readonly [number, bigint] | undefined, now: bigint) {
  if (!blocker) return 'Vault repayment timing unavailable.'
  if (blocker[0] === 0) return
  if (blocker[0] === 1) return 'Account locked. Vault repayment is unavailable.'
  if (blocker[0] === 2 && blocker[1] > now) return 'New holder. Vault repayment wait ends'
  return 'Vault repayment unavailable. Refresh to recheck.'
}

export function secondsLeft(end: bigint, now: bigint, elapsedMs: number) {
  return Math.max(0, Number(end - now) - Math.floor(Math.max(0, elapsedMs) / 1000))
}
