import { useLayoutEffect, useRef, useState } from 'react'
import { exact } from './model.ts'
import type { Trade } from './protocol.ts'

export function useLoanBudget(account: string | undefined, pair: string, enabled: boolean,
  amount: bigint, setAmount: (value: string) => void, review: (trade: Trade) => void) {
  const scope = JSON.stringify([account, pair, enabled])
  const current = useRef('')
  const [spent, record] = useState<{scope:string; remaining:bigint}>()
  const key = scope + amount
  useLayoutEffect(() => {
    current.current = key
    return () => { current.current = '' }
  }, [key])
  const updated = spent?.scope === scope && amount === spent.remaining
  function open(trade: Trade) {
    if (!account || !enabled || !trade.lend || !trade.take || !amount) return review(trade)
    if (trade.amount > amount || trade.pair.id !== pair || trade.amount <= 0n) return
    const remaining = amount - trade.amount
    review({...trade, onFunded: owner => {
      if (owner !== account || current.current !== key) return
      current.current = ''
      record({scope, remaining})
      setAmount(remaining ? exact(remaining) : '0')
    }})
  }
  return { open, updated, clear: () => record(undefined) }
}
