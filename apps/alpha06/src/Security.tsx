import './protection.css'
import { protectionView, day, delaySeconds } from './protectionView.ts'
import { vaultFact } from './vaultFacts.ts'
import { useContext } from 'react'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { Help } from './help/Guide.tsx'
import { MarketAccess } from './MarketAccess.tsx'
import { network } from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { useEffect, useState } from 'react'
import { isAddress, isAddressEqual, zeroAddress, type Address } from 'viem'
import { ShieldCheck, LockKeyhole, Clock3, KeyRound } from 'lucide-react'
import { Workflow } from './Advanced.tsx'
import type { Task } from './replaceLoan.ts'
import { names, exact } from './model.ts'
import { stamp } from './rules.ts'
import { security, setting, signProof, createVault, register, recoverTask, type Security } from './protection.ts'
const lockEffect =
  'Locking stops withdrawals immediately. Platform processing cancels queued payouts, scheduled payments and pending changes, and resets the Ready balance. Unlocking takes a separate request and wait. Debts still accrue.'
const switchOffEffect =
  'If switch-off applies, it removes signers and listed destinations, ends claims and the Ready balance, cancels pending changes and keeps the active recovery address.'
type Review = (task: Task) => void
export function ProtectionCenter({
  account,
  refresh,
  start,
}: {
  start?: 'access' | 'account'
  account: Address
  refresh: () => void
}) {
  const t = useDisplayText()
  const language = useContext(DisplayLanguage)
  const [access, manage] = useState(start === 'access')
  const [open, show] = useState(!!start)
  return (
    <>
      {!start && (
        <button onClick={() => show(true)}>
          <ShieldCheck size={16} /> {t('Account controls')}
        </button>
      )}
      {open && (
        <Workflow
          key={account}
          showRefresh={!access}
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
                <button onClick={() => manage(false)}><span aria-hidden>{language === 'ar' ? '→' : '←'}</span> {t('Account controls')}</button>
                <MarketAccess account={account} review={review} />
              </>
            ) : (
              <>
                <button onClick={() => manage(true)}>{t('Market access')}</button>
                <Center key={account} account={account} review={review} />
              </>
            )
          }
        </Workflow>
      )}
    </>
  )
}
function useVaultText() {
  const language = useContext(DisplayLanguage)
  return (key: Parameters<typeof vaultFact>[1]) => vaultFact(language, key).replace('{network}', network.name)
}

function Center({ account, review }: { account: Address; review: Review }) {
  const text = useVaultText()
  const t = useDisplayText()
  const [mode, toggle] = useState(false),
    [other, set] = useState(''),
    [owner, select] = useState<Address>(account)
  return (
    <>
      <div className="vaultControls">
        <small>
          {network.name} · {t('Connected wallet')}
          <br />
          <bdi>{account}</bdi>
        </small>
        <div className="switch">
          <button
            aria-pressed={!mode}
            onClick={() => {
              toggle(false)
              select(account)
            }}
          >
            {text('My account')}
          </button>
          <button aria-pressed={mode} onClick={() => toggle(true)}>
            {text('I’m a backup')}
          </button>
        </div>
        {mode && (
          <>
            <p>{text('Enter the wallet that created the vault. Checking the account does not sign a proof or move funds.')}</p>
            <label>
              {text('Original account address')}
              <input
                className="input"
                dir="ltr"
                autoComplete="off"
                value={other.trim()}
                onChange={(e) => {
                  select(account)
                  set(e.target.value.trim())
                }}
              />
            </label>
            <button
              disabled={!isAddress(other) || other === zeroAddress || other.toLowerCase() === account.toLowerCase()}
              onClick={() => select(other as Address)}
            >
              {text('Check original account')}
            </button>
          </>
        )}
        {(!mode || owner !== account) && <RecordView key={owner} account={account} owner={owner} review={review} />}
      </div>
    </>
  )
}
function RecordView({ account, owner, review }: { account: Address; owner: Address; review: Review }) {
  const text = useVaultText()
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
        {text('Cannot verify this account. Check {network} and the original wallet. Replaced accounts require separate management.')}
      </p>
    )
  if (s === undefined) return <p>{text('Checking vault…')}</p>
  if (!s)
    return owner === account ? (
      <section className="vaultCard">
        <h3>
          {text('Set up your vault')} <Help topic="settings/withdrawals" />
        </h3>
        <p>{text('This wallet has no vault on {network}. Creating one does not add funds or enable protection.')}</p>
        <button onClick={() => review(createVault(account, selectedProvider!))}>{text('Review creating a vault first')}</button>
      </section>
    ) : (
      <p>{text('This account has no vault yet.')}</p>
    )
  return <Settings s={s} review={review} />
}
export function Settings({ s, review }: { s: Security; review: Review }) {
  const language = useContext(DisplayLanguage)
  const fact = (key: Parameters<typeof vaultFact>[1]) => vaultFact(language, key)
  const days = (seconds: number) => new Intl.NumberFormat(language, {
    style: 'unit', unit: 'day', unitDisplay: 'long', maximumFractionDigits: 6,
  }).format(seconds / day)
  const view = protectionView(s)
  const [enabled, locked, delay] = s.core
  const [active, next, at, recovered, recoveredAt] = s.backup
  const [allowed, seconds, pendingWait, pendingAt, claimant, requested, runnable, lapses, pause] = s.claim
  const edit = (label: string, name: string, args: unknown[] = []) => review(setting(s, label, name, args))
  const { owner, has, changing, backup, changes } = view
  const manage = owner && !recovered
  const switchOffPending = changes.some((c) => c.id === 3)
  const application =
    'All requests eligible at execution apply together.' +
    (switchOffPending ? ' Queued payouts can prevent switch-off. ' + switchOffEffect : '')
  return (
    <>
      <section className="vaultCard">
        <div className="vaultLine">
          <h3>
            <ShieldCheck size={20} />
            {fact(owner ? 'My vault' : 'Original account')}
            <Help topic="settings/withdrawals" />
          </h3>
          <span className="vaultState" data-inactive={!enabled || locked ? '' : undefined}>
            {fact(view.state)}
          </span>
        </div>
        <dl className="vaultFacts">
          {!owner && (
            <div>
              <dt>{fact('Original wallet')}</dt>
              <dd>
                <bdi>{s.owner}</bdi>
              </dd>
            </div>
          )}
          <div>
            <dt>{fact('Vault')}</dt>
            <dd>
              <bdi>{s.vault}</bdi>
            </dd>
          </div>
          <div>
            <dt>{fact('Active recovery address')}</dt>
            <dd>{has ? <bdi>{active}</bdi> : fact('None')}</dd>
          </div>
          {enabled && !recovered && (
            <div className="vaultLine">
              <dt>{fact('Withdrawal delay')}</dt>
              <dd>{days(delay)}</dd>
            </div>
          )}
          {!recovered && (
            <div>
              <dt>{fact('Lost-wallet claims')}</dt>
              <dd>{enabled && allowed ? fact('Wait after request') + ' · ' + days(seconds) : fact('Off')}</dd>
            </div>
          )}
        </dl>
        {locked && !recovered && <p>{fact('Locked since')} <bdi>{stamp(s.pending[4])}</bdi>. {fact('Debts continue to accrue.')}</p>}
        {recovered && (
          <p>{fact('Permanently locked since')} <bdi>{stamp(recoveredAt)}</bdi>. {fact('Later releases can move to the recovery address.')}</p>
        )}
        <small>{fact('Network snapshot')} · <bdi>{stamp(s.now)}</bdi></small>
      </section>
      {!!requested && (
        <section className="vaultCard" role="alert">
          <h3>{fact('Recovery requested')}</h3>
          <bdi>{claimant}</bdi>
          <dl className="vaultFacts">
            <div><dt>{fact('Requested')}</dt><dd><bdi>{stamp(requested)}</bdi></dd></div>
            <div><dt>{fact('Execution opens')}</dt><dd><bdi>{stamp(runnable)}</bdi></dd></div>
            <div><dt>{fact('Last eligible timestamp (inclusive)')}</dt><dd><bdi>{stamp(lapses)}</bdi></dd></div>
          </dl>
          <p>{fact('The transaction must be included in time. Network conditions can prevent execution.')}</p>
          {manage && (
            <button onClick={() => edit('Cancel this recovery claim.', 'cancelRecoveryClaim')}>
              {fact('Review canceling claim')}
            </button>
          )}
        </section>
      )}
      {manage && enabled && (
        <section className="vaultCard">
          <h3>
            <LockKeyhole size={18} />
            {fact(locked ? 'Unlock' : 'Emergency lock')}
          </h3>
          {locked ? (
            <p>{fact('Unlocking takes {delay} after the request and needs a separate transaction.').replace('{delay}', days(delay))}</p>
          ) : (
            <p>{fact(lockEffect)}</p>
          )}
          {!locked ? (
            <button onClick={() => edit(lockEffect, 'lock')}>{fact('Review emergency lock')}</button>
          ) : (
            !s.pending[2] && (
              <button
                onClick={() =>
                  edit(
                    'Request unlock after the current delay. A second transaction applies the unlock.',
                    'requestUnlock',
                  )
                }
              >
                {fact('Review unlock')}
              </button>
            )
          )}
        </section>
      )}
      {(changing || !!pendingAt || changes.length > 0) && (
        <section className="vaultCard">
          <h3>
            <Clock3 size={18} />
            {fact('Pending changes')}
            <Help topic="settings/changes" />
          </h3>
          {changing && (
            <div className="vaultRow">
              <strong>{fact('New recovery address')}</strong>
              <bdi>{next}</bdi>
              <p>
                {fact('Scheduled to take effect automatically at {time}. This address cannot receive recovery funds yet.').replace('{time}', stamp(at))}
              </p>
              {manage && (
                <button
                  onClick={() => edit('Cancel the pending recovery address ' + next + '.', 'cancelRecoveryAddress')}
                >
                  {fact('Review canceling backup change')}
                </button>
              )}
            </div>
          )}
          {!!pendingAt && (
            <p>
              {fact('Claim wait of {delay} scheduled to take effect automatically at {time}.').replace('{delay}', days(pendingWait)).replace('{time}', stamp(pendingAt))}
            </p>
          )}
          {changes.map(({ id, label, at, due }) => (
            <div key={id} className="vaultRow">
              <strong>
                {fact(label)}
                {id === 2 ? ' · ' + days(s.pending[0]) : ''}
              </strong>
              <span>
                {fact(due ? 'Time reached' : 'Earliest application')} · <bdi>{stamp(at)}</bdi>
              </span>
              {manage && (
                <button onClick={() => edit('Cancel pending change · ' + label + '.', 'cancelSetting', [id])}>
                  {fact('Review cancellation')} · {fact(label)}
                </button>
              )}
            </div>
          ))}
          {changes.length > 0 && <p>{fact('These requests need another transaction. All requests eligible at execution apply together.')}
            {switchOffPending && ' ' + fact('Queued payouts can prevent switch-off.') + ' ' + fact(switchOffEffect)}</p>}
          {manage && view.canApply && (
            <button
              onClick={() =>
                edit(
                  'Pending requests · ' +
                    changes
                      .map(
                        (c) =>
                          c.label + (c.id === 2 ? ' to ' + days(s.pending[0]) : '') + ' from ' + stamp(c.at),
                      )
                      .join(' · ') +
                    '. ' +
                    application,
                  'finalizeSettings',
                )
              }
            >
              {fact('Review applying ready changes')}
            </button>
          )}
        </section>
      )}
      {view.canProve && <Proof s={s} />}
      {!owner && !backup && !view.canProve && (
        <p>
          {fact(view.pendingBackup
            ? 'This wallet is the pending recovery address.'
            : 'This wallet is not the active recovery address.')}
        </p>
      )}
      {enabled && (
        <details>
          <summary>{fact('Signers and destinations')}</summary>
          <div className="vaultSection">
            <p>
              {fact('Additional payout signature setting')} · {fact(s.cosign ? 'On' : 'Off')}. {fact('Individual destinations can have other requirements.')}
            </p>
            {!!s.cosignOffAt && <p>{fact('Switch-off requested · earliest application')} {stamp(s.cosignOffAt)}</p>}
            {s.roles ? (
              <>
                {locked && s.roles[4] !== zeroAddress && (
                  <p>
                    {fact('Locked by')} <bdi>{s.roles[4]}</bdi>
                  </p>
                )}
                <strong>{fact('Additional signers')} · {s.roles[5].length}</strong>
                <p>{fact('Signers can lock the account and trigger permanent recovery to the active recovery address.')}</p>
                {s.roles[5].map((a) => (
                  <bdi key={a}>{a}</bdi>
                ))}
                <strong>{fact('Listed payout destinations')} · {s.roles[6].length}</strong>
                {s.roles[6].map((a) => (
                  <bdi key={a}>{a}</bdi>
                ))}
              </>
            ) : (
              <p>{fact('Signer and destination lists unavailable.')}</p>
            )}
            <small>{fact('These lists are read-only here.')}</small>
          </div>
        </details>
      )}
      {manage && !locked && !changing && <AddressForm s={s} review={review} />}
      {manage && !locked && (has || changing) && <DelayForm s={s} review={review} />}
      {manage && enabled && <ClaimForm s={s} review={review} />}
      {backup && !recovered && (
        <section className="vaultCard">
          <h3>{fact('Backup permissions')}</h3>
          <p>
            {!enabled
              ? fact('Withdrawal protection is off.')
              : !allowed
                ? fact('Lost-wallet claims are off.')
                : changing
                  ? fact('A pending address change blocks a claim.')
                  : requested
                    ? fact('An open claim prevents another request.')
                    : pause > s.now
                      ? fact('New requests paused until') + ' ' + stamp(pause)
                      : fact('A request starts the wait. The owner can cancel before execution.')}
          </p>
          {view.canStart && (
            <button
              onClick={() =>
                edit(
                  'Start a lost-wallet claim with a ' +
                    seconds / day +
                    ' day wait. The owner can cancel. Run the claim within its original window or it lapses.',
                  'requestRecoveryClaim',
                )
              }
            >
              {fact('Review starting recovery')}
            </button>
          )}
        </section>
      )}
      {view.canRecover && <RecoveryForm s={s} review={review} />}
    </>
  )
}

type FormProps = { s: Security; review: Review }
function AddressForm({ s, review }: FormProps) {
  const text = useVaultText()
  const [backup, address] = useState('')
  const [code, enter] = useState('')
  const [error, fail] = useState(false)
  const [busy, setBusy] = useState(false)
  const valid =
    isAddress(backup) &&
    backup !== zeroAddress &&
    ![s.owner, s.vault, s.backup[0]].some((a) => isAddressEqual(a, backup))
  return (
    <details>
      <summary>{text(s.backup[0] !== zeroAddress ? 'Change recovery address' : 'Set up a recovery address')}</summary>
      <div className="vaultSection">
        <p>
          {text('The recovery address can receive funds during permanent recovery. Adding it does not enable lost-wallet claims.')}
        </p>
        <ol>
          <li>{text('In the separate wallet, open Account controls on {network} and choose “I’m a backup”.')}</li>
          <li>{text('Enter the original wallet address and sign the backup proof.')}</li>
          <li>
            {text('Back in the original wallet, enter the backup address and proof. The proof expires 30 minutes after its network snapshot.')}
          </li>
        </ol>
        <label>
          {text('Backup wallet address')}
          <input
            className="input"
            autoComplete="off"
            dir="ltr"
            disabled={busy}
            value={backup}
            onChange={(e) => {
              address(e.target.value.trim())
              fail(false)
            }}
          />
        </label>
        {backup && !valid && <p role="alert">{text('A different, valid wallet address is required.')}</p>}
        <label>
          {text('Signed proof')}
          <textarea
            className="input"
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            value={code}
            onChange={(e) => {
              enter(e.target.value.trim())
              fail(false)
            }}
          />
        </label>
        <small>{text('Only the signed proof belongs here. Never enter a private key or seed phrase.')}</small>
        {error && <p role="alert">{text('Check the backup address, signature and expiration.')}</p>}
        <button
          disabled={!valid || !code || busy}
          onClick={async () => {
            setBusy(true)
            try {
              review(await register(s, backup as Address, code))
            } catch {
              fail(true)
            } finally {
              setBusy(false)
            }
          }}
        >
          {text('Verify and review')}
        </button>
      </div>
    </details>
  )
}

function Proof({ s }: { s: Security }) {
  const text = useVaultText()
  const [signed, output] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState(false)
  return (
    <section className="vaultCard">
      <h3>
        <KeyRound size={18} />
        {text('Backup proof')}
      </h3>
      <p>
        {text('This signature lets the original wallet above name this wallet as its recovery address on {network}. It moves no funds and does not enable claims.')}
      </p>
      <small>{text('Proof expires')} · <bdi>{stamp(s.now + 1800n)}</bdi></small>
      {!signed ? (
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              output(await signProof(s))
              fail(false)
            } catch {
              fail(true)
            } finally {
              setBusy(false)
            }
          }}
        >
          {text('Sign backup proof')}
        </button>
      ) : (
        <>
          <p>{text('Copy this proof to the original wallet before it expires. Share it only with that wallet.')}</p>
          <textarea
            className="input"
            dir="ltr"
            aria-label={text('Backup proof')}
            readOnly
            value={signed}
            onFocus={(e) => e.target.select()}
          />
        </>
      )}
      {error && <p role="alert">{text('Could not sign. Check the wallet and network.')}</p>}
    </section>
  )
}

function DelayForm({ s, review }: FormProps) {
  const text = useVaultText()
  const language = useContext(DisplayLanguage)
  const [enabled, , current] = s.core
  const [days, setDays] = useState(enabled ? String(current / day) : '')
  const seconds = delaySeconds(days, s.bounds)
  const min = Math.ceil(Number(s.bounds[0]) / day),
    max = Math.floor(Number(s.bounds[1]) / day)
  const effect =
    enabled && seconds && seconds < current
      ? 'A reduction waits the current delay and needs another transaction.'
      : 'This takes effect immediately.'
  return (
    <details>
      <summary>{vaultFact(language, 'Withdrawal delay')} · {enabled ? new Intl.NumberFormat(language, {style:'unit', unit:'day', unitDisplay:'long', maximumFractionDigits:6}).format(current / day) : vaultFact(language, 'Off')}</summary>
      <div className="vaultSection">
        <p>
          {text('Withdrawals to your wallet wait for release. Immediate commitments use the Ready balance. Payments owed to others are still due.')}
        </p>
        <label className="input">
          {text('Delay in days')}
          <input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
        <small>
          {text('Whole days')} · <bdi>{min}–{max}</bdi> · {network.name}
        </small>
        {days && !seconds && <p role="alert">{text('Enter a whole number within the network limits.')}</p>}
        {seconds && seconds !== current && (
          <p>
            {text(effect)}
            {!!s.pending[1] && ' ' + text('This replaces the pending delay change.')}
          </p>
        )}
        <button
          disabled={!seconds || seconds === current}
          onClick={() =>
            review(
              setting(
                s,
                'Set the withdrawal delay to ' +
                  days +
                  ' days. ' +
                  effect +
                  (s.pending[1] ? ' This replaces the pending delay change.' : '') +
                  ' Immediate commitments use the Ready balance. Debts remain due.',
                enabled ? 'setDelay' : 'enable',
                [seconds],
              ),
            )
          }
        >
          {text(enabled ? 'Review delay' : 'Review enabling a withdrawal delay')}
        </button>
        {enabled && !s.pending[3] && (
          <>
            <p>
              {text('Switch-off waits the current delay and needs a separate transaction. Queued payouts can delay it.')}{' '}
              {text(switchOffEffect)}
            </p>
            <button
              onClick={() =>
                review(
                  setting(
                    s,
                    'Request switch-off after ' +
                      current / day +
                      ' days. Queued payouts can delay it. ' +
                      switchOffEffect,
                    'requestDisable',
                  ),
                )
              }
            >
              {text('Review disabling the withdrawal delay')}
            </button>
          </>
        )}
      </div>
    </details>
  )
}

function ClaimForm({ s, review }: FormProps) {
  const text = useVaultText()
  const [wait, setWait] = useState('')
  const seconds = delaySeconds(wait, [30n * 86400n, 365n * 86400n])
  return (
    <details>
      <summary>{text('Lost-wallet recovery')}</summary>
      <div className="vaultSection">
        <p>
          {text('The active backup can request permanent recovery only with this permission. The owner can cancel an open request before execution.')}
        </p>
        <p className="vaultNotice">
          <bdi>{network.name}</bdi> · {text('Recovery claim alerts')} · {text(s.coverage)}{' '}
          {text('Alpha06 browser alerts do not cover claims. An open claim can be canceled before execution.')}
        </p>
        {protectionView(s).canEnableClaims ? (
          <>
            <p>
              {text('Permission starts after the current withdrawal delay. The claim wait starts separately when the backup requests recovery.')}
            </p>
            <label className="input">
              {text('Wait in days')}
              <input inputMode="numeric" value={wait} onChange={(e) => setWait(e.target.value)} />
            </label>
            <small>{text('Whole days')} · <bdi>30–365</bdi></small>
            <button
              disabled={!seconds}
              onClick={() =>
                review(
                  setting(
                    s,
                    'Allow the recovery address to permanently lock this account and move available assets after a ' +
                      wait +
                      ' day claim wait. Permission starts after the withdrawal delay.',
                    'setRecoveryClaim',
                    [true, seconds],
                  ),
                )
              }
            >
              {text('Review enabling claims')}
            </button>
          </>
        ) : s.claim[0] || !!s.claim[3] ? (
          <button
            onClick={() =>
              review(
                setting(
                  s,
                  'Disable recovery claims and cancel any pending permission and open claim.',
                  'setRecoveryClaim',
                  [false, 0],
                ),
              )
            }
          >
            {text('Review switching off claims')}
          </button>
        ) : (
          <p>{text('Enabling claims requires an unlocked account and an active or pending recovery address.')}</p>
        )}
      </div>
    </details>
  )
}

function RecoveryForm({ s, review }: FormProps) {
  const language = useContext(DisplayLanguage)
  const fact = (key: Parameters<typeof vaultFact>[1]) => vaultFact(language, key)
  const [confirm, type] = useState('')
  const [active, , , recovered] = s.backup
  const amounts =
    s.movable &&
    s.movable[2] === recovered &&
    isAddressEqual(s.movable[1], active) &&
    s.movable[0].length === names.length
      ? s.movable[0]
      : undefined
  return (
    <details>
      <summary>{fact(recovered ? 'Move remaining funds' : 'Permanent recovery')}</summary>
      <div className="vaultSection">
        <p>
          {fact("Destination wallet")}
          <br />
          <bdi>{active}</bdi>
        </p>
        {!amounts ? (
          <p role="alert">{fact("Recovery amounts unavailable. Recovery cannot be reviewed.")}</p>
        ) : (
          <>
            <dl className="vaultFacts">
              {names.map((n, i) => (
                <div key={n}>
                  <dt>{n}</dt>
                  <dd>{amounts[i] ? exact(amounts[i]) : fact('Zero or unreadable')}</dd>
                </div>
              ))}
            </dl>
            <p>{fact("Amounts are estimates. Queued payouts may become available. Pledged assets stay committed. Final amounts can change.")}</p>
            <p className="vaultNotice">{fact(recovered ? "Later releases go to the same address." : "Recovery permanently locks this account and cancels queued payouts and pending changes. This cannot be undone, even if nothing moves. Outstanding loans still need attention.")}</p>
            {recovered && !amounts.some(Boolean) ? (
              <p>{fact("No amount confirmed for transfer.")}</p>
            ) : (
              <>
                <label>
                  {fact("Type RECOVER to continue")}
                  <input className="input" autoComplete="off" value={confirm} onChange={(e) => type(e.target.value)} />
                </label>
                <button
                  disabled={confirm !== 'RECOVER'}
                  onClick={() => review(recoverTask(s, !protectionView(s).owner, language))}
                >
                  {fact("Review recovery")}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </details>
  )
}
