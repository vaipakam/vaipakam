// One queue per network selection. Repeated poll and retry requests share a read.
export function readQueue<T>(signal: AbortSignal, task: (key:T)=>Promise<void>) {
  const pending = new Set<T>()
  const running = new Set<T>()
  function drain() {
    while (!signal.aborted && running.size < 3 && pending.size) {
      const [key] = pending
      pending.delete(key)
      running.add(key)
      void task(key).finally(() => {
        running.delete(key)
        drain()
      })
    }
  }
  return (keys: readonly T[]) => {
    if (signal.aborted) return
    for (const key of keys) if (!running.has(key)) pending.add(key)
    drain()
  }
}
