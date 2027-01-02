import { useSyncExternalStore } from 'react'
import type { Address } from 'viem'
import { observeInstant, submission } from './instantPending.ts'
import { diamond } from './protocol.ts'

export function usePendingInstant(account?: Address) {
  return useSyncExternalStore(
    observeInstant,
    () => account && submission(account, diamond).read()?.hash,
    () => undefined,
  )
}
