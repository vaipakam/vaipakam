import { useDisplayText } from './displayContext.ts'
import { Help } from './help/Guide.tsx'
import { MarketAccess } from './MarketAccess.tsx'
import { network } from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { useEffect, useState } from 'react'
import { isAddress, isAddressEqual, zeroAddress, type Address } from 'viem'
import { ShieldCheck } from 'lucide-react'
import { Workflow } from './Advanced.tsx'
import type { Task } from './replaceLoan.ts'
import { names, exact, parse } from './model.ts'
import { stamp } from './rules.ts'
import { security, setting, signProof, createVault, register, recoverTask, type Security } from './protection.ts'
type Review = (task: Task) => void
export function ProtectionCenter({ account, refresh,start }: { start?:'access'|'account';account: Address; refresh: () => void }) {
  const t = useDisplayText()
  const [access, manage] = useState(start==='access')
  const [open, show] = useState(!!start)
  return (
    <>
      {!start&&<button onClick={() => show(true)}>
        <ShieldCheck size={16} /> {t('Account controls')}
      </button>}
      {open && (
        <Workflow
          title={t('Account controls')}
          close={() => {
            manage(false)
            show(false)
            refresh()
          }}
        >
          {(review) =>
            access ? (
              <>
                <button onClick={() => manage(false)}>← Account controls</button>
                <MarketAccess account={account} review={review} />
              </>
            ) : (
              <>
                <button onClick={() => manage(true)}>Market access</button>
                <Center account={account} review={review} />
              </>
            )
          }
        </Workflow>
      )}
    </>
  )
}
function Center({ account, review }: { account: Address; review: Review }) {
  const [mode, toggle] = useState(false),
    [other, set] = useState(''),
    [owner, select] = useState<Address>(account)
  return (
    <>
      <p>Connected · {account}</p>
      <div className="switch">
        <button
          aria-pressed={!mode}
          onClick={() => {
            toggle(false)
            select(account)
          }}
        >
          My account
        </button>
        <button aria-pressed={mode} onClick={() => toggle(true)}>
          I’m a backup
        </button>
      </div>
      {mode && (
        <>
          <label>
            Original account address
            <input
              className="input"
              value={other.trim()}
              onChange={(e) => {
                select(account)
                set(e.target.value.trim())
              }}
            />
          </label>
          <button
            disabled={!isAddress(other) || other.toLowerCase() === account.toLowerCase()}
            onClick={() => select(other as Address)}
          >
            Check original account
          </button>
        </>
      )}
      {(!mode || owner !== account) && <RecordView key={owner} account={account} owner={owner} review={review} />}
    </>
  )
}
function RecordView({ account, owner, review }: { account: Address; owner: Address; review: Review }) {
  const selectedProvider = useWalletProvider()
  const [s, set] = useState<Security | null>(),
    [error, fail] = useState(false)
  useEffect(() => {
    let live = true
    security(owner, account, selectedProvider!)
      .then((x) => {
        if (live) set(x)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [owner, account, selectedProvider])
  if (error)
    return (
      <p role="alert">
        Cannot verify this account. Check {network.name} and the original wallet. Replaced accounts require separate
        management.
      </p>
    )
  if (s === undefined) return <p>Checking vault…</p>
  if (!s)
    return owner === account ? (
      <button onClick={() => review(createVault(account, selectedProvider!))}>Review creating a vault first</button>
    ) : (
      <p>This account has no vault yet.</p>
    )
  return <Settings s={s} review={review} />
}
function Settings({ s, review }: { s: Security; review: Review }) {
  const [days, delay] = useState(String((s.core[2] || Number(s.bounds[0])) / 86400)),
    [backup, address] = useState(''),
    [code, enter] = useState(''),
    [signed, output] = useState(''),
    [error, fail] = useState(''),
    [wait, period] = useState('30'),
    [confirm, type] = useState('')
  const [enabled, locked] = s.core,
    [active, next, at, recovered] = s.backup,
    [allowed, seconds, pendingWait, pendingAt, , requested, runnable, lapses, pause] = s.claim
  const owner = isAddressEqual(s.owner, s.account),
    asBackup = isAddressEqual(active, s.account),
    has = active !== zeroAddress,
    changing = next !== zeroAddress
  const edit = (label: string, name: string, args: unknown[] = []) => review(setting(s, label, name, args))
  const duration = parse(days, 0) * 86400n
  return (
    <>
      <h3>
        {owner ? 'My vault' : 'Original account'} ·{' '}
        {recovered ? 'Recovered' : locked ? 'Locked' : enabled ? 'Withdrawal delay on' : 'Standard'}<Help topic="settings/changes"/>
      </h3>
      {!owner && <p>{s.owner}</p>}
      {enabled && <p>Withdrawal delay · {s.core[2] / 86400} days</p>}
      <p>Recovery address · {has ? active : 'None'}</p>
      {changing && (
        <p>
          Pending · {next} from {stamp(at)}
        </p>
      )}
      {!!requested && (
        <p role="alert">
          Recovery requested. Eligible from {stamp(runnable)} until {stamp(lapses)}.
        </p>
      )}
      {!owner && !asBackup && !recovered && (
        <>
          <p>
            Sign only if you control this backup wallet and recognize the original account. This proof allows that
            account to choose you as its recovery address.
          </p>
          <button
            onClick={async () => {
              try {
                output(await signProof(s))
                fail('')
              } catch {
                fail('Could not sign. Check the wallet and network.')
              }
            }}
          >
            Sign backup proof
          </button>
          {signed && (
            <>
              <p>Copy this proof to the original account within 30 minutes. Share it only with that account.</p>
              <textarea aria-label="Backup proof" readOnly value={signed} onFocus={(e) => e.target.select()} />
            </>
          )}
        </>
      )}
      {owner && !recovered && (
        <>
          {!!requested && (
            <button onClick={() => edit('Cancel this recovery claim.', 'cancelRecoveryClaim')}>
              Review canceling claim
            </button>
          )}
          {changing ? (
            <button onClick={() => edit('Cancel the pending recovery address ' + next + '.', 'cancelRecoveryAddress')}>
              Review canceling backup change
            </button>
          ) : (
            !locked && (
              <details>
                <summary>{has ? 'Change recovery address' : 'Set up a recovery address'}</summary>
                <p>
                  Connect a separate wallet you control. Under Account controls choose “I’m a backup”, enter your
                  original address and sign the proof. Then reconnect this wallet. Never paste a private key.
                </p>
                <label>
                  Backup wallet address
                  <input className="input" value={backup} onChange={(e) => address(e.target.value.trim())} />
                </label>
                <label>
                  Signed proof
                  <textarea value={code} onChange={(e) => enter(e.target.value.trim())} />
                </label>
                <button
                  disabled={!isAddress(backup) || !code}
                  onClick={() =>
                    register(s, backup as Address, code)
                      .then(review)
                      .catch(() => fail('Check the backup address, signature and expiration.'))
                  }
                >
                  Verify and review
                </button>
              </details>
            )
          )}
          {(has || changing) && !locked && (
            <>
              <p>
                A withdrawal delay can also limit vault payments. A backup alone does not enable
                lost-wallet claims.
              </p>
              <label className="input">
                Delay in days
                <input inputMode="numeric" value={days} onChange={(e) => delay(e.target.value)} />
              </label>
              <button
                disabled={duration < s.bounds[0] || duration > s.bounds[1] || duration === BigInt(s.core[2])}
                onClick={() =>
                  edit(
                    'Set the withdrawal delay to ' + days + ' days. Increases apply now. Reductions wait the old delay.',
                    enabled ? 'setDelay' : 'enable',
                    [Number(duration)],
                  )
                }
              >
                Review {enabled ? 'delay' : 'enabling a withdrawal delay'} (2–5 days)
              </button>
            </>
          )}
          {enabled && (
            <>
              {locked ? (
                s.pending[2] ? (
                  <p>Unlock requested. Earliest unlock · {stamp(s.pending[2])}.</p>
                ) : (
                  <button onClick={() => edit('Request unlock after the current delay.', 'requestUnlock')}>
                    Review unlock
                  </button>
                )
              ) : (
                <button
                  onClick={() =>
                    edit(
                      'Lock immediately. Pending changes and queued payouts can be canceled. Unlocking requires a delay. Debts still accrue.',
                      'lock',
                    )
                  }
                >
                  Review emergency lock
                </button>
              )}
              <details>
                <summary>Manage automation</summary>
                {!locked && !s.pending[3] && (
                  <button
                    onClick={() =>
                      edit(
                        'Request disabling the withdrawal delay after the current delay. Recovery settings may remain.',
                        'requestDisable',
                      )
                    }
                  >
                    Review disabling the withdrawal delay
                  </button>
                )}
                {(
                  [
                    ['delay', s.pending[1], 2],
                    ['unlock', s.pending[2], 4],
                    ['disable', s.pending[3], 3],
                  ] as const
                ).map(([label, t, id]) =>
                  t ? (
                    <p key={id}>
                      Pending {label} {id === 2 ? s.pending[0] / 86400 + ' days' : ''} · {stamp(t)}{' '}
                      <button onClick={() => edit('Cancel pending ' + label + '.', 'cancelSetting', [id])}>
                        Review cancellation
                      </button>
                    </p>
                  ) : null,
                )}
                {s.pending.slice(1, 4).some((t) => !!t && t <= s.now) && (
                  <button
                    onClick={() => edit('Apply all matured delay, unlock and disable requests.', 'finalizeSettings')}
                  >
                    Review applying ready changes
                  </button>
                )}
              </details>
              <h3>Lost-wallet recovery<Help topic="settings/withdrawals"/></h3>
              <p>{s.alerts}</p>
              <p>
                {allowed ? 'Your backup can claim after ' + seconds / 86400 + ' days.' : 'Claims are off.'}{' '}
                {pendingAt ? 'Pending wait of ' + pendingWait / 86400 + ' days from ' + stamp(pendingAt) : ''}
              </p>
              {!allowed && !pendingAt ? (
                <>
                  <label className="input">
                    Wait in days
                    <input inputMode="numeric" value={wait} onChange={(e) => period(e.target.value)} />
                  </label>
                  <button
                    disabled={parse(wait, 0) < 30n || parse(wait, 0) > 365n}
                    onClick={() =>
                      edit(
                        'Allow the recovery address to permanently lock this account and move available assets after a ' +
                          wait +
                          ' day claim wait. This permission starts after a delay.',
                        'setRecoveryClaim',
                        [true, Number(wait) * 86400],
                      )
                    }
                  >
                    Review enabling claims (30–365 days)
                  </button>
                </>
              ) : (
                <button
                  onClick={() =>
                    edit('Disable recovery claims and cancel any open claim.', 'setRecoveryClaim', [false, 0])
                  }
                >
                  Review switching off claims
                </button>
              )}
            </>
          )}
        </>
      )}
      {asBackup && enabled && !recovered && !requested && (
        <>
          {pause > s.now && <p>Wait until {stamp(pause)}</p>}
          <button
            disabled={!allowed || changing || pause > s.now}
            onClick={() =>
              edit(
                'Start a lost-wallet claim with a ' +
                  seconds / 86400 +
                  ' day wait. The owner can cancel. Run the claim within its original window or it lapses.',
                'requestRecoveryClaim',
              )
            }
          >
            Review starting recovery
          </button>
        </>
      )}
      {enabled &&
        has &&
        !changing &&
        (owner || (asBackup && (recovered || (!!requested && s.now >= runnable && s.now < lapses)))) &&
        s.movable &&
        isAddressEqual(s.movable[1], active) && (
          <details>
            <summary>{recovered ? 'Move remaining funds' : 'Permanent recovery'}</summary>
            <p>Destination · {active}</p>
            <p>
              {names.map((n, i) => exact(s.movable![0][i]) + ' ' + n).join(' · ')} available now. Queued payouts may
              also become available. Pledged assets stay committed.
            </p>
            <p>
              {recovered
                ? 'Move later releases to the same address.'
                : 'This permanently locks the account. There is no undo.'}
            </p>
            <label>
              Type RECOVER to continue
              <input className="input" value={confirm} onChange={(e) => type(e.target.value)} />
            </label>
            <button disabled={confirm !== 'RECOVER'} onClick={() => review(recoverTask(s, !owner))}>
              Review recovery
            </button>
          </details>
        )}
      {error && <p role="alert">{error}</p>}
    </>
  )
}
