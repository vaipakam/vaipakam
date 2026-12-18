import { useEffect, useState } from 'react'
import { decodeReads, reconcileReads } from './alertReads.ts'

// The surrounding Portfolio is keyed by wallet, including when an account changes.
export function useAlertReads(store: string, ids: string[], time: number, hasFeed: boolean) {
  const [reads, set] = useState(() => {
    try {
      return decodeReads(localStorage.getItem(store))
    } catch {
      return decodeReads(null)
    }
  })
  const [temporary, warn] = useState(false)
  const keys = JSON.stringify(ids)
  useEffect(() => {
    function sync() {
      try {
        set(decodeReads(localStorage.getItem(store)))
      } catch {
        warn(true)
      }
    }
    function receive(event: StorageEvent) {
      if (event.key === store || event.key === null) sync()
    }
    window.addEventListener('storage', receive)
    return () => window.removeEventListener('storage', receive)
  }, [store])

  useEffect(() => {
    if (!reads.ids.length) return
    const next = reconcileReads(reads, JSON.parse(keys), time, hasFeed)
    if (next.ids.length === reads.ids.length) return
    set(next)
    try {
      const saved = localStorage.getItem(store)
      if (saved === JSON.stringify(reads)) localStorage.setItem(store, JSON.stringify(next))
    } catch {
      warn(true)
    }
  }, [keys, time, hasFeed, reads, store])

  function mark(idsToRead: string[]) {
    let previous = reads
    try {
      if (!temporary) previous = decodeReads(localStorage.getItem(store))
    } catch {
      warn(true)
    }
    const next = reconcileReads(previous, ids, time, hasFeed, idsToRead)
    set(next)
    try {
      localStorage.setItem(store, JSON.stringify(next))
      warn(false)
    } catch {
      warn(true)
    }
  }
  return { read: new Set(reads.ids), mark, temporary }
}
