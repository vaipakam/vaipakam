import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }

// No arbitrary queries, wallet identifiers or per-market requests to upstream providers.
export function contracts(id) {
  const { testnetMocks: m, weth } = deployments[id]
  return [m.mWeth, m.liquidToken, m.liquidToken2, weth].map((a) => a.toLowerCase())
}
const flags = {
  is_honeypot: 'Selling may be blocked',
  cannot_sell_all: 'Cannot sell the full balance',
  cannot_buy: 'Buying restricted',
  is_airdrop_scam: 'Reported scam',
  owner_change_balance: 'Owner can change balances',
  personal_slippage_modifiable: 'Fees can be changed for individual wallets',
  selfdestruct: 'Contract can be destroyed',
  hidden_owner: 'Hidden owner',
  can_take_back_ownership: 'Ownership can be reclaimed',
  slippage_modifiable: 'Buy and sell fees can change',
  is_blacklisted: 'Addresses can be blocked',
  is_whitelisted: 'Transfers can be restricted',
  transfer_pausable: 'Transfers can be paused',
  is_mintable: 'More tokens can be issued',
  is_proxy: 'Code may change',
  is_anti_whale: 'Transfer size is limited',
  anti_whale_modifiable: 'Transfer limits can change',
  trading_cooldown: 'A waiting period can delay resale',
  external_call: 'Transfers depend on another contract',
}
const yes = (v) => v === 1 || v === '1' || v === true
const known = (v) => yes(v) || v === 0 || v === '0' || v === false
export function assess(row) {
  const reasons = [],
    warnings = []
  if (!row || typeof row !== 'object') return { status: 'unknown', reasons, warnings }
  if (yes(row.fake_token?.value ?? row.fake_token)) reasons.push('Possible impersonation')
  for (const [field, text] of Object.entries(flags)) {
    if (yes(row[field]))
      ([
        'hidden_owner',
        'can_take_back_ownership',
        'owner_change_balance',
        'is_mintable',
        'is_proxy',
        'is_anti_whale',
        'anti_whale_modifiable',
        'trading_cooldown',
        'external_call',
        'transfer_pausable',
        'is_whitelisted',
        'is_blacklisted',
        'slippage_modifiable',
      ].includes(field)
        ? warnings
        : reasons
      ).push(text)
  }
  if (yes(row.is_blacklisted) && yes(row.transfer_pausable)) reasons.push('Transfers can be frozen selectively')
  let complete =
    yes(row.is_open_source) &&
    Object.keys(flags).every((k) => known(row[k]) || (k === 'is_airdrop_scam' && row[k] == null)) &&
    (row.fake_token == null || known(row.fake_token?.value ?? row.fake_token))
  for (const kind of ['transfer', 'buy', 'sell']) {
    const raw = row[kind + '_tax']
    if (!/^(0|1)(\.\d+)?$/.test(String(raw)) || Number(raw) > 1) {
      complete = false
      continue
    }
    const fee = Number(raw)
    if (fee > 0)
      (kind === 'transfer' || fee >= 0.5 ? reasons : warnings).push(
        kind + ' fee ' + (100 * fee).toLocaleString('en-US', { maximumSignificantDigits: 4 }) + '%',
      )
  }
  return { status: reasons.length ? 'blocked' : complete ? 'checked' : 'unknown', reasons, warnings }
}
async function read(request, url) {
  try {
    const r = await request(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3500) })
    if (r.ok) return await r.json()
  } catch {}
}
async function markets(request, id, addresses) {
  const base = 'https://api.coingecko.com/api/v3'
  const platforms = await read(request, base + '/asset_platforms')
  const slug = Array.isArray(platforms) && platforms.find((p) => p?.chain_identifier === id)?.id
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) return {}
  const result = {}
  await Promise.all(
    addresses.map(async (a) => {
      const coin = await read(request, base + '/coins/' + slug + '/contract/' + a)
      if (
        typeof coin?.platforms?.[slug] === 'string' &&
        coin.platforms[slug].toLowerCase() === a &&
        typeof coin.id === 'string' &&
        /^[a-z0-9-]{1,100}$/.test(coin.id)
      )
        result[a] = coin.id
    }),
  )
  return result
}
export function screening(request = fetch) {
  const cache = new Map()
  return async function screen(url) {
    const params = new URL(url, 'https://localhost').searchParams
    const id = Number(params.get('network'))
    const verify = params.get('verify') === '1'
    if (![84532, 421614, 97].includes(id)) return Response.json({}, { status: 400 })
    const time = Date.now()
    let data = cache.get(id)
    if (verify || !data || time - data.time >= 300000) {
      const addresses = contracts(id)
      const [response, listed] = await Promise.all([
        read(
          request,
          'https://api.gopluslabs.io/api/v1/token_security/' + id + '?contract_addresses=' + addresses.join(','),
        ),
        verify ? {} : markets(request, id, addresses),
      ])
      const rows = Object.fromEntries(
        addresses.map((a) => [
          a,
          { ...assess(response?.code === 1 ? response.result?.[a] : null), listing: listed[a] },
        ]),
      )
      data = { id, time, rows }
      // A signing check must never use an earlier directory snapshot or
      // depend on a market listing. Expire older discovery results as well.
      if (verify) cache.delete(id)
      else if (!cache.has(id) || cache.get(id).time < time) cache.set(id, data)
    }
    return Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
  }
}
export const screen = screening()
export async function middleware(req, res) {
  const r = req.method === 'GET' ? await screen(req.url) : new Response(null, { status: 405 })
  res.writeHead(r.status, Object.fromEntries(r.headers))
  res.end(await r.text())
}
