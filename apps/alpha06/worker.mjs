import { scan } from './feed.mjs'

// Only completed data can cross Worker request contexts. Sharing in-flight
// fetch promises across requests can leave another request waiting forever.
export function marketWorker(request = fetch) {
  let saved
  return {
    async fetch(req) {
      if (new URL(req.url).pathname !== '/api/market') return new Response(null, { status: 404 })
      if (req.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } })
      try {
        const now = Date.now()
        if (!saved || now - saved.time >= 30000) {
          const [offers, loans] = await Promise.all([
            scan('offers/active', 'offers', request),
            scan('loans/recent', 'loans', request),
          ])
          if (!saved || saved.time < now) saved = { time: now, body: JSON.stringify({ offers, loans, time: now }) }
        }
        return new Response(saved.body, {
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=5' },
        })
      } catch {
        return Response.json({}, { status: 503, headers: { 'Cache-Control': 'no-store' } })
      }
    },
  }
}

export default marketWorker()
