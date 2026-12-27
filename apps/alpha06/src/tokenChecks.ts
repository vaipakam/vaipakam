import { keccak256, type EIP1193Provider } from 'viem'
import { networkId } from './chains.ts'
import { assets, type Pair, type SymbolName } from './model.ts'

// Observations of the deployed test contracts, not a contract audit. Key by address so
// a fresh deployment can never inherit a previous contract's identity.
const mock = '0xbd38dd626035511e0c73901cb48ca54db6e2b2dbcc8307375c8f8e93a3b27551'
const pins: Record<string, string> = {
  '421614:0x86194f77d55b5a4942d55aea88c10a3c3ffd92b7': mock,
  '421614:0x1818d96d411ca5a5ea67bc1c77832340e607dc22': mock,
  '421614:0x8e3e9c9bcee369da756aee47533eabdac6567e06': mock,
  '421614:0x980b62da83eff3d4576c647993b0c1d7faf17c73':
    '0x8a1593d032307ff2286c334c968d0828ef480e1aac8457db3aa1b56d571e4336',
  '97:0x534dc2e9f5a71c5796d1a7e3ad81042836a452da': mock,
  '97:0xe6c50189162b529395eb7e6c71109d7ca7105a3e': mock,
  '97:0x54ae3f3557af9f727a146af58d2620295ea572c1': mock,
  '97:0x6d874ff9a55517c61cece2936b8f457a3ad9102d':
    '0xc5e0077b9401b1ee8e54c108c34798fa20d58bc9a951225a7d35376becf2a3d3',
  '84532:0xa96e043c6a9ec71a5ca1e478fbc17107b57c6a93': mock,
  '84532:0x2faa896b2a5bc2bce04080207159c07431cc727e': mock,
  '84532:0xd3a9a21ea0a7e53e5462426ca7ca2ae2b20113fb': mock,
  '84532:0x4200000000000000000000000000000000000006':
    '0x83f731a17e6c0cdd04bc6f60b15d3e789e215b71403087b84b48650a1e5cbb21',
}
type Row = { status: 'checked' | 'blocked' | 'unknown'; reasons: string[]; warnings: string[]; listing?: string }
type Feed = { id: number; time: number; rows: Record<string, Row> }
// A missing refresh must not silently remove a refusal observed in this tab.
const refusals = new Map<string, Row>()
export function fingerprint(chain: number, address: string) {
  return pins[chain + ':' + address.toLowerCase()]
}
export function applyReport(address: string, row?: Row, verified = true) {
  if (row?.status === 'blocked') refusals.set(address, row)
  if (verified && row?.status === 'checked') refusals.delete(address)
  const prior = refusals.get(address)
  if (prior && row?.status !== 'blocked')
    return {
      ...prior,
      listing: undefined,
      warnings: [...prior.warnings, 'Earlier warning retained because the latest check is incomplete'],
    }
  return row
}
async function reports(verify: boolean) {
  if (typeof window === 'undefined') return
  try {
    const r = await fetch('/api/token-check?network=' + networkId + (verify ? '&verify=1' : ''), {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(8500),
      cache: 'no-store',
    })
    if (!r.ok) return
    const data: Feed = await r.json()
    if (data.id !== networkId || !Number.isFinite(data.time) || !data.rows || typeof data.rows !== 'object') return
    if (Math.abs(Date.now() - data.time) < 300000) return data
    for (const [address, row] of Object.entries(data.rows)) if (row?.status === 'blocked') applyReport(address, row)
  } catch {}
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
    const pin = fingerprint(networkId, address)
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
export async function checkTokens(names: SymbolName[], provider?: EIP1193Provider, verify = false) {
  const [feed, code] = await Promise.all([reports(verify), Promise.all(names.map((n) => inspectToken(n, provider)))])
  return names.map((name, i) => {
    const address = assets[name]
    const row = applyReport(address.toLowerCase(), feed?.rows[address.toLowerCase()], verify)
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
  const rows = await checkTokens([...new Set(names)], provider, true)
  for (const r of rows) {
    if (r.blocked)
      throw Error('Token check · ' + r.name + ' · ' + (r.row?.reasons[0] || r.code) + '. New orders paused.')
    if (r.row?.status !== 'checked' && ![84532, 421614, 97].includes(networkId))
      throw Error('Token report unavailable.')
  }
  return tokenNotice(rows)
}
