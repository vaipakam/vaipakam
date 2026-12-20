import { useWalletProvider } from './walletContext.ts'
import { useSyncExternalStore, useState, useEffect } from 'react'
import type { Address } from 'viem'
import { confirmations, subscribe } from './confirmations.ts'
import { changedRows, mergeMarket, type Snapshot } from './marketChanges.ts'
import type { Feed } from './model.ts'

function affected(recent: ReturnType<typeof confirmations> | undefined, feed?: Feed) {
  const now = Date.now()
  // Bound extra wallet reads even on a very active market.
  return changedRows([...(recent ?? []), {at:now, changes:feed?.preview?.changes.slice(0, 8)}], now)
}

export function useWalletMarket(account: Address | undefined, feed: Feed | undefined) {
  const selectedProvider = useWalletProvider()
  const recent = useSyncExternalStore(subscribe, () => (account ? confirmations(account) : undefined))
  const [result, set] = useState<{ owner: typeof account; provider: typeof selectedProvider; recent: typeof recent; feed: typeof feed; data?: Snapshot; failed?: boolean }>()
  useEffect(() => {
    if (!account) return
    let live = true,
      busy = false,
      timer: number
    async function read() {
      if (!live || busy || document.hidden || !account) return
      window.clearTimeout(timer)
      const changes = affected(recent, feed)
      if (!changes.length) {
        set(undefined)
        return
      }
      busy = true
      try {
        const { marketSnapshot } = await import('./protocol.ts')
        if (!selectedProvider || !live) throw Error()
        const data = await marketSnapshot(account, selectedProvider, changes)
        if (data.block < (feed?.preview?.minimum ?? 0n)) throw Error('Wallet is behind recent changes')
        if (live) set({ owner: account, provider: selectedProvider, recent, feed, data })
      } catch {
        if (live) set({ owner: account, provider: selectedProvider, recent, feed, failed: true })
      } finally {
        busy = false
        if (live) timer = window.setTimeout(read, 30000)
      }
    }
    void read()
    document.addEventListener('visibilitychange', read)
    return () => {
      live = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [recent, account, feed, selectedProvider])
  const changes = account ? affected(recent, feed) : []
  if (!feed || !changes.length) return { market: feed }
  const sameWindow = feed.preview?.complete && feed.preview.items.length > 0 &&
    result?.feed?.preview?.revision === feed.preview.revision
  const current = result && result.owner === account && result.provider === selectedProvider &&
    result.recent === recent && (result.feed === feed || sameWindow) ? result : undefined
  return {
    market: mergeMarket(feed, changes, current?.data, current?.failed),
    note: current?.failed
      ? 'Wallet refresh unavailable. Recent orders are hidden until verified.'
      : current?.data
        ? 'Confirmed on-chain · Wallet block ' + current.data.block + '. Market history updates separately.'
        : 'Checking recent changes with your wallet…',
  }
}
