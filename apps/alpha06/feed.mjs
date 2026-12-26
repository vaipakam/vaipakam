// Shared by dev and preview. A busy market costs one index scan per TTL per process.
export async function scan(path, key, request = fetch, network = 84532) {
  const rows = new Map()
  let before = ''
  for (let page = 0; page < 20; page++) {
    const r = await request('https://indexer.vaipakam.com/' + path + '?chainId=' + network + '&limit=200' + before, {
      signal: AbortSignal.timeout(12000),
    })
    if (!r.ok) throw Error('Index unavailable')
    const body = await r.json()
    if (body.chainId !== network || !Array.isArray(body[key])) throw Error('Invalid feed')
    // A replay can start after the browser health check or between pages.
    if (body.ingest?.chainId !== network || body.ingest.replaying !== false) throw Error('Index catching up')
    for (const item of body[key]) {
      const id = item[key === 'offers' ? 'offerId' : 'loanId']
      if (!Number.isSafeInteger(id)) throw Error('Invalid ID')
      if(item.collateralLegs != null || (key==='offers' && (item.dueBy === null || (item.dueBy && item.offerType !== 1)))) continue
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
    if (snapshot && Date.now() - snapshot.time < 5000) return snapshot
    pending ??= get()
      .then((data) => (snapshot = { ...data, time: Date.now() }))
      .finally(() => {
        pending = undefined
      })
    return pending
  }
}
export const served = [84532, 421614, 97]
export function chainOf(url) {
  const id = new URL(url, 'https://localhost').searchParams.get('network') ?? '84532'
  return served.find((n) => String(n) === id)
}
const get = new Map(
  served.map((network) => [
    network,
    cache(async () => {
      const [offers, loans] = await Promise.all([
        scan('offers/active', 'offers', fetch, network),
        scan('loans/recent', 'loans', fetch, network),
      ])
      return { offers, loans }
    }),
  ]),
)
const encoded = new WeakMap()
export function register(server) {
  server.middlewares.use('/api/market', async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    try {
      const snapshot = await get.get(chainOf(req.url))()
      if (new URL(req.url, 'https://localhost').searchParams.get('view') === 'directory') {
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify(directory(snapshot)))
        return
      }
      res.setHeader('Cache-Control', 'public,max-age=5')
      if (!encoded.has(snapshot)) encoded.set(snapshot, Buffer.from(JSON.stringify(snapshot)))
      res.end(encoded.get(snapshot))
    } catch {
      res.statusCode = 503
      res.end('{}')
    }
  })
}

// Remote discovery needs only the public fields used by the market list.
// Keep identity and exclusion fields so the client can validate every row.
export function directory({ offers, loans, time }) {
  const fields = ['chainId', 'lendingAsset', 'collateralAsset', 'assetType', 'collateralAssetType', 'isSaleVehicle','collateralLegs','dueBy']
  const pick = (row, keys) => Object.fromEntries([...fields, ...keys].map((k) => [k, row[k]]))
  return {
    time,
    loans: loans.map((l) => pick(l, ['loanId', 'status', 'principal', 'startTime', 'initPrincipal', 'initRateBps', 'initDurationDays'])),
    offers: offers
      .filter((o) => o.assetType === 0 && o.collateralAssetType === 0)
      .map((o) =>
        pick(o, [
          'offerId',
          'creator',
          'status',
          'offerType',
          'durationDays',
          'amount',
          'amountMax',
          'amountFilled',
          'collateralAmount',
          'interestRateBps',
          'interestRateBpsMax',
          'allowsPartialRepay',
          'useFullTermInterest',
          'expiresAt',
          'isOffsetVehicle',
          'takeoverLoanId',
          'refinanceTargetLoanId',
          'makerTerms',
        ]),
      ),
  }
}
