import { Help } from './help/Guide.tsx'
import { useEffect, useState } from 'react'
import { ShieldQuestion } from 'lucide-react'
import { network } from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { checkTokens, legs } from './tokenChecks.ts'
import type { Pair } from './model.ts'

export function TokenChecks({ pair }: { pair: Pair }) {
  const provider = useWalletProvider()
  const [rows, set] = useState<Awaited<ReturnType<typeof checkTokens>>>()
  const [tick, refresh] = useState(0)
  const names = legs(pair).join(',')
  useEffect(() => {
    let active = true
    set(undefined)
    checkTokens(legs(pair), provider).then((result) => {
      if (active) set(result)
    })
    const timer = setTimeout(() => refresh((x) => x + 1), 60000)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [names, provider, tick])
  const blocked = rows?.find((r) => r.row?.status === 'blocked' || (provider && r.blocked))
  const warn = rows?.some((r) => r.row?.warnings.length)
  const incomplete = rows?.some((r) => r.row?.status !== 'checked')
  return (
    <details className="panel pad tokenCheck" data-level={blocked ? 'blocked' : warn ? 'warn' : undefined}>
      <summary>
        <ShieldQuestion size={18} /> Token risks ·{' '}
        {!rows
          ? 'Checking…'
          : blocked
            ? blocked.name + ' blocked'
            : warn
              ? 'Warnings'
              : incomplete
                ? 'Limited coverage'
                : 'View report'}
      </summary>
      <strong>Screening coverage<Help topic="markets/risks"/></strong>
      <p>
        Test network · {network.name}. Your tier and Strict mode control access separately.
        {incomplete && !blocked && ' Supported test tokens can be used without a full report.'}
      </p>
      {rows?.map((r) => (
        <div className="section" key={r.name}>
          <strong>{r.name}</strong>
          <br />
          <a href={network.blockExplorers.default.url + '/token/' + r.address} target="_blank" rel="noreferrer">
            {r.address}
          </a>
          <p>{r.code}</p>
          <p>
            Transfer and resale risks ·{' '}
            {r.row?.status === 'blocked'
              ? 'New orders blocked'
              : r.row?.status === 'checked'
                ? 'No blocking flags reported'
                : 'Incomplete or unavailable'}
            {r.time ? ' · Checked ' + new Date(r.time).toLocaleTimeString() : ''}
          </p>
          {r.row &&
            [...r.row.reasons, ...r.row.warnings].map((m) => (
              <p className="risk" key={m}>
                {m}
              </p>
            ))}
          {r.row?.listing ? (
            <a
              href={'https://www.coingecko.com/en/coins/' + encodeURIComponent(r.row.listing)}
              rel="noreferrer"
              target="_blank"
            >
              Market listing for this contract ↗
            </a>
          ) : (
            <small>No confirmed market listing for this address.</small>
          )}
        </div>
      ))}
      <p>
        Prices and volume can be manipulated. Resale value is unknown.{' '}
        {pair.collectible && 'The NFT itself is not screened.'}
      </p>
      <button type="button" onClick={() => refresh((x) => x + 1)}>
        Recheck contract
      </button>
    </details>
  )
}
