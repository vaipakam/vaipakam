import { Help } from './help/Guide.tsx'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { vaultFact } from './vaultFacts.ts'
import { useContext, useEffect, useState } from 'react'
import type { Address } from 'viem'
import { network } from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { localTime } from './waitTime.ts'
import type { Task } from './replaceLoan.ts'
import { pairs } from './model.ts'
import { collections, collectible, validNumber } from './collectibles.ts'
import { levels, tierAction, strictState, waitLabel } from './riskPolicy.ts'
import {
  settings,
  permission,
  changeSettings,
  describe,
  type Settings,
  type Change,
  type Permission,
} from './marketSettings.ts'

export function MarketAccess({ account, review }: { account: Address; review: (task: Task) => void }) {
  const provider = useWalletProvider()
  const language = useContext(DisplayLanguage)
  const t = useDisplayText()
  const [revision, reload] = useState(0)
  const [result, save] = useState<Settings | null>()
  useEffect(() => {
    let active = true
    if (provider)
      settings(account, provider)
        .then((s) => {
          if (active) save(s)
        })
        .catch(() => {
          if (active) save(null)
        })
    return () => {
      active = false
    }
  }, [account, provider, revision])
  const s = result?.provider === provider && result?.account === account ? result : undefined
  const refresh = () => {
    save(undefined)
    reload((n) => n + 1)
  }
  function choose(change: Change) {
    if (!s || s.pending) return
    review({
      ...describe(s, change),
      warning: 'I understand how this changes access on ' + network.name + '. Funds can be lost.',
      run: (report) => changeSettings(s, change, report),
    })
  }
  return (
    <section className="automation accessPanel">
      <div className="between">
        <h3>{t('Market access')} · <bdi>{network.name}</bdi><Help topic="settings/risk-tiers"/></h3>
        <button disabled={!provider} onClick={refresh}>{vaultFact(language, 'Refresh access')}</button>
      </div>
      {!s ? (
        <p role="status">
          {!provider
            ? vaultFact(language, 'Reconnect your wallet on {network} to check market access.').replace('{network}', network.name)
            : result === null
              ? vaultFact(language, 'Could not verify your tier, waiting period or Strict mode. Refresh before changing access.')
              : vaultFact(language, 'Checking access…')}
        </p>
      ) : (
        <>
          <p>
            {s.gate ? 'Enforced on this network.' : 'Checks are off. Preferences are saved for future enforcement.'}{' '}
            <small>Block {String(s.blockNumber)}</small>
          </p>
          <div className="panel pad automation">
            <strong>
              {s.gate ? 'Active tier' : 'Effective preference'} · {levels[s.effective][0]}
            </strong>
            {s.chosen !== s.effective && (
              <p className="risk">
                {levels[s.chosen][0]}{' '}
                {s.accepted < s.version
                  ? 'needs confirmation because risk terms changed.'
                  : 'pending until ' + localTime(s.unlock) + '. Refresh then to confirm.'}
              </p>
            )}
            <p>
              Higher access starts {waitLabel(s.delay)}. Reducing active access takes effect immediately. These settings
              apply to your entire vault on this network.
            </p>
            {s.pending ? (
              <p role="status">{s.pending.stop}</p>
            ) : (
              levels.map(([title, description], level) => {
                const action = tierAction(s, level)
                return (
                  <div key={level} className="accessRow">
                    <div className="between">
                      <strong>{title}</strong>
                      {action === 'Current' || action === 'Pending' ? (
                        <small>{action}</small>
                      ) : (
                        <button aria-label={action + ' · ' + title} onClick={() => choose({ level })}>
                          {action}
                        </button>
                      )}
                    </div>
                    <p>{description}</p>
                  </div>
                )
              })
            )}
          </div>
          <div className="panel pad automation">
            <strong>Strict mode · {strictState(s)}</strong>
            <p>
              Require a separate acknowledgement for each broad liquid pair. High-risk pairs always need consent when
              checks are enforced.
            </p>
            {strictState(s) === 'Turning off' && (
              <p>Still applies until {localTime(s.until)}. Refresh then to confirm.</p>
            )}
            <p>Turning on takes effect immediately. Turning off expands access {waitLabel(s.delay)}.</p>
            <button disabled={!!s.pending} onClick={() => choose({ strict: !s.strict })}>
              Turn {s.strict ? 'off' : 'on'} Strict mode
            </button>
          </div>
          {!s.pending && <Consents s={s} choose={choose} />}
        </>
      )}
    </section>
  )
}

function Consents({ s, choose }: { s: Settings; choose: (c: Change) => void }) {
  const [rows, set] = useState<Permission[] | null>()
  const [token, enter] = useState('')
  const [contract, select] = useState(collections[0])
  const [rent, toggle] = useState(false)
  const [item, show] = useState<Permission | null>()
  const [busy, lock] = useState(false)
  async function scan(nft: boolean) {
    lock(true)
    try {
      if (nft) show(await permission(s, collectible(contract, BigInt(token), rent)))
      else {
        const found: Permission[] = []
        for (const pair of pairs) {
          const row = await permission(s, pair)
          if (row.active || row.pending) found.push(row)
        }
        set(found)
      }
    } catch {
      if (nft) show(null)
      else set(null)
    } finally {
      lock(false)
    }
  }
  function row(r: Permission) {
    const { pair } = r
    if (!r.active && !r.pending) return <p>No current or pending consent for this NFT pair.</p>
    return (
      <div key={pair.id} className="accessRow">
        <strong>
          {pair.collectible
            ? (pair.collectible.rent ? 'Rent · ' : 'Collateral · ') +
              pair.coin +
              ' · ' +
              pair.collectible.contract +
              ' #' +
              pair.collectible.token
            : pair.coin + ' / ' + pair.pledge}
        </strong>
        <div className="between">
          <small>{r.active ? 'Consent active' : 'Pending until ' + localTime(r.unlock)}</small>
          <button disabled={busy} onClick={() => choose({ revoke: r })}>
            Revoke consent
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className="panel pad automation">
      <strong>High-risk pair permissions</strong>
      <p>
        Check active and pending consent at block {String(s.blockNumber)}. Grant access when reviewing a market. Consent
        alone does not unlock a tier.
      </p>
      <button disabled={busy} onClick={() => scan(false)}>
        Check supported token pairs
      </button>
      {rows === null ? (
        <p>Pair permissions unavailable. Refresh access to retry.</p>
      ) : (
        rows && (rows.length ? rows.map(row) : <p>No current or pending consent for these token pairs.</p>)
      )}
      <details>
        <summary>Check an NFT pair</summary>
        <div className="automation">
          <label>
            mUSDC market
            <select
              disabled={busy}
              value={Number(rent)}
              onChange={(e) => {
                show(undefined)
                toggle(e.target.value === '1')
              }}
            >
              <option value="0">NFT collateral</option>
              <option value="1">NFT rental</option>
            </select>
          </label>
          <label>
            Collection
            <select
              value={contract}
              disabled={busy}
              onChange={(e) => {
                show(undefined)
                select(e.target.value as Address)
              }}
            >
              {collections.map((a, i) => (
                <option key={a} value={a}>
                  {['Rental NFT', 'Art NFT', 'Multi-token'][i]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Token number
            <input
              className="input"
              inputMode="numeric"
              value={token}
              disabled={busy}
              onChange={(e) => {
                show(undefined)
                enter(e.target.value)
              }}
            />
          </label>
          <button disabled={busy || !validNumber(token)} onClick={() => scan(true)}>
            Check NFT permission
          </button>
          {item === null ? <p>Could not check this NFT.</p> : item && row(item)}
        </div>
      </details>
      {busy && <p role="status">Checking permissions…</p>}
    </div>
  )
}
