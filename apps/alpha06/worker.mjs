import { screening } from './screening.mjs'
import { scan, chainOf, directory } from './feed.mjs'

// Only completed data can cross Worker request contexts. Sharing in-flight
// fetch promises across requests can leave another request waiting forever.
export function marketWorker(request = fetch) {
  const cache = new Map()
  const screen = screening(request)
  return {
    async fetch(req) {
      if (new URL(req.url).pathname === '/api/token-check' && req.method === 'GET') return screen(req.url)
      if (new URL(req.url).pathname !== '/api/market') return new Response(null, { status: 404 })
      if (req.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } })
      try {
        const network = chainOf(req.url)
        if (!network) return Response.json({}, { status: 400 })
        let saved = cache.get(network)
        const now = Date.now()
        if (!saved || now - saved.time >= 5000) {
          const [offers, loans] = await Promise.all([
            scan('offers/active', 'offers', request, network),
            scan('loans/recent', 'loans', request, network),
          ])
          saved = cache.get(network)
          if (!saved || saved.time < now) {
            saved = { time: now, body: JSON.stringify({ offers, loans, time: now }) }
            cache.set(network, saved)
          }
        }
        const compact = new URL(req.url).searchParams.get('view') === 'directory'
        if (compact) saved.compact ??= JSON.stringify(directory(JSON.parse(saved.body)))
        return new Response(compact ? saved.compact : saved.body, {
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        })
      } catch {
        return Response.json({}, { status: 503, headers: { 'Cache-Control': 'no-store' } })
      }
    },
  }
}

export default marketWorker()
