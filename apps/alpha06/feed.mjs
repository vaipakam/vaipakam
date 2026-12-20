// Shared by dev and preview. A busy market costs one index scan per TTL per process.
export async function scan(path, key, request = fetch) {
  const rows = new Map()
  let before = ''
  for (let page = 0; page < 20; page++) {
    const r = await request('https://indexer.vaipakam.com/' + path + '?chainId=84532&limit=200' + before, {
      signal: AbortSignal.timeout(12000),
    })
    if (!r.ok) throw Error('Index unavailable')
    const body = await r.json()
    if (body.chainId !== 84532 || !Array.isArray(body[key])) throw Error('Invalid feed')
    for (const item of body[key]) {
      const id = item[key === 'offers' ? 'offerId' : 'loanId']
      if (!Number.isSafeInteger(id)) throw Error('Invalid ID')
      if (!rows.has(id)) rows.set(id, item)
    }
    if (key === 'loans' || !body.nextBefore) return [...rows.values()]
    if (!Number.isSafeInteger(Number(body.nextBefore))) throw Error('Invalid cursor')
    before = '&before=' + body.nextBefore
  }
  throw Error('Scan too large')
}
export function cache(get) {
  let snapshot, pending
  return async () => {
    if (snapshot && Date.now() - snapshot.time < 30000) return snapshot
    pending ??= get()
      .then((data) => (snapshot = { ...data, time: Date.now() }))
      .finally(() => {
        pending = undefined
      })
    return pending
  }
}
const get = cache(async () => {
  const [offers, loans] = await Promise.all([scan('offers/active', 'offers'), scan('loans/recent', 'loans')])
  return { offers, loans }
})
const encoded = new WeakMap()
export function register(server) {
  server.middlewares.use('/api/market', async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    try {
      const snapshot = await get()
      res.setHeader('Cache-Control', 'public,max-age=5')
      if (!encoded.has(snapshot)) encoded.set(snapshot, Buffer.from(JSON.stringify(snapshot)))
      res.end(encoded.get(snapshot))
    } catch {
      res.statusCode = 503
      res.end('{}')
    }
  })
}
