import { keccak256, type EIP1193Provider } from 'viem'
import { networkId } from './chains.ts'
import { assets, type Pair, type SymbolName } from './model.ts'

// Observations of the deployed test contracts, not a contract audit. Key by address so
// a fresh deployment can never inherit a previous contract's identity.
const mock = '0xc2d8a6896160af8828216260bc7ed4234ee8e569290d929768ae3d88f0fb8c5c'
const pins: Record<string, string> = {
  '84532:0x5fdb0ffa8c5e3af967e3219ad95c8ba7c929dc10': mock,
  '84532:0x6d5ee82873af0365067033447f1ccf75f34a38d5': mock,
  '84532:0x757e1bc32f82fbd172a7acc800dc0f6a2a4f7b14': mock,
  '84532:0x4200000000000000000000000000000000000006':
    '0x83f731a17e6c0cdd04bc6f60b15d3e789e215b71403087b84b48650a1e5cbb21',
}
type Row = { status: 'checked' | 'blocked' | 'unknown'; reasons: string[]; warnings: string[]; listing?: string }
type Feed = { id: number; time: number; rows: Record<string, Row> }
// A missing refresh must not silently remove a refusal observed in this tab.
const refusals = new Map<string, Row>()
export function applyReport(address: string, row?: Row) {
  if (row?.status === 'blocked') refusals.set(address, row)
  if (row?.status === 'checked') refusals.delete(address)
  const prior = refusals.get(address)
  if (prior && row?.status !== 'blocked')
    return {
      ...prior,
      listing: undefined,
      warnings: [...prior.warnings, 'Earlier warning retained because the latest check is incomplete'],
    }
  return row
}
let saved: Feed | undefined
let pending: Promise<Feed | undefined> | undefined
async function reports() {
  if (typeof window === 'undefined') return
  if (saved && Date.now() - saved.time >= 0 && Date.now() - saved.time < 300000) return saved
  if (!pending)
    pending = fetch('/api/token-check?network=' + networkId, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(8500),
      cache: 'no-store',
    })
      .then(async (r) => {
        if (!r.ok) return
        const data: Feed = await r.json()
        if (data.id === networkId && Number.isFinite(data.time) && data.rows && typeof data.rows === 'object') {
          if (Math.abs(Date.now() - data.time) < 300000) return (saved = data)
          for (const [address, row] of Object.entries(data.rows))
            if (row?.status === 'blocked') applyReport(address, row)
        }
      })
      .catch(() => undefined)
      .finally(() => {
        pending = undefined
      })
  return pending
}
const refusal = (label: string) => ({ ok: false, label })
export async function inspectToken(name: SymbolName, provider?: EIP1193Provider) {
  const address = assets[name]
  if (!provider) return refusal('Connect on this network to check contract code')
  try {
    if (Number(await provider.request({ method: 'eth_chainId' })) !== networkId)
      return refusal('Select this network in your wallet')
    const [code, decimals] = await Promise.all([
      provider.request({ method: 'eth_getCode', params: [address, 'latest'] }),
      provider.request({ method: 'eth_call', params: [{ to: address, data: '0x313ce567' }, 'latest'] }),
    ])
    if (!code || code === '0x') return refusal('Contract code missing')
    if (!decimals || BigInt(decimals) !== 18n) return refusal('Unexpected token decimals')
    const pin = pins[networkId + ':' + address.toLowerCase()]
    if (pin && pin !== keccak256(code)) return refusal('Contract code changed')
    return {
      ok: true,
      label: pin
        ? 'Code matches the recorded deployment · 18 decimals'
        : 'Code present · 18 decimals · no recorded fingerprint',
    }
  } catch {
    return refusal('Wallet could not check the contract')
  }
}
export function legs(pair: Pair): SymbolName[] {
  return pair.collectible ? ['mUSDC'] : [pair.coin, pair.pledge]
}
export async function checkTokens(names: SymbolName[], provider?: EIP1193Provider) {
  const [feed, code] = await Promise.all([reports(), Promise.all(names.map((n) => inspectToken(n, provider)))])
  return names.map((name, i) => {
    const address = assets[name]
    const row = applyReport(address.toLowerCase(), feed?.rows[address.toLowerCase()])
    return {
      name,
      address,
      row,
      time: feed?.time,
      code: code[i].label,
      blocked: row?.status === 'blocked' || !code[i].ok,
    }
  })
}
// Bind displayed findings, not request times or unrelated market listings, to consent.
export function tokenNotice(rows: { name: SymbolName; row?: Row }[]) {
  const messages = rows.flatMap(({ name, row }) =>
    row?.warnings.length ? [name + ' · ' + row.warnings.join(' · ')] : [],
  )
  const incomplete = rows.filter(({ row }) => row?.status !== 'checked').map(({ name }) => name)
  if (incomplete.length)
    messages.push(
      'Incomplete testnet report for ' + incomplete.join(', ') + '. Transfer and resale risks may be missing.',
    )
  return messages.join(' / ')
}

export async function requireTokens(names: SymbolName[], provider: EIP1193Provider) {
  const rows = await checkTokens([...new Set(names)], provider)
  for (const r of rows) {
    if (r.blocked)
      throw Error('Token check · ' + r.name + ' · ' + (r.row?.reasons[0] || r.code) + '. New orders paused.')
    if (r.row?.status !== 'checked' && ![84532, 421614, 97].includes(networkId))
      throw Error('Token report unavailable.')
  }
  return tokenNotice(rows)
}
