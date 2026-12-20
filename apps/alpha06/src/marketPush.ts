import {networkId} from './chains.ts'
// A socket is a hint to reload public data. It never supplies a quote.
export function relevant(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 65536) return false
  try {
    const frame = JSON.parse(raw)
    return frame?.chainId === networkId && frame.t === 'invalidate' && Array.isArray(frame.keys) &&
      frame.keys.some((k: unknown) => typeof k === 'string' && /^(offer\.|loan\.|activity\.appended$)/.test(k))
  } catch { return false }
}

export function listen(refresh: () => void, origin: string) {
  let socket: WebSocket | undefined, retry: number | undefined, queued: number | undefined
  let failures = 0, disposed = false, fast = false
  const signal = (pendingOnly = false) => {
    if (document.hidden || disposed) return
    if (queued !== undefined) {
      if (!fast || pendingOnly) return
      window.clearTimeout(queued)
    }
    fast = pendingOnly
    // Pending activity bypasses the snapshot cache. Final signals wait for its TTL.
    queued = window.setTimeout(() => {
      queued = undefined
      if (!document.hidden && !disposed) {
        refresh()
        window.dispatchEvent(new Event('market-change'))
      }
    }, pendingOnly ? 300 + Math.random() * 800 : 5100 + Math.random() * 1200)
  }
  const reconnect = () => {
    if (disposed || document.hidden) return
    retry = window.setTimeout(connect, Math.min(60000, 2000 * 2 ** Math.min(failures++, 5)) + Math.random() * 2000)
  }
  function connect() {
    if (disposed || document.hidden || socket) return
    try {
      const ws = new WebSocket(origin.replace(/^https:/, 'wss:') + '/ws/chain/' + networkId)
      socket = ws
      const started = Date.now()
      ws.onopen = () => { if (failures) signal() }
      ws.onmessage = e => {
        if (!relevant(e.data)) return
        const keys: string[] = JSON.parse(e.data).keys
        signal(keys.every(k => k === 'activity.appended'))
      }
      ws.onclose = () => {
        if (ws !== socket) return
        socket = undefined
        if (Date.now() - started > 60000) failures = 0
        reconnect()
      }
    } catch { reconnect() }
  }
  const stop = () => {
    window.clearTimeout(retry)
    window.clearTimeout(queued)
    queued = undefined
    const previous = socket
    socket = undefined
    previous?.close()
  }
  const visible = () => document.hidden ? stop() : connect()
  document.addEventListener('visibilitychange', visible)
  connect()
  return () => {
    disposed = true
    document.removeEventListener('visibilitychange', visible)
    stop()
  }
}
