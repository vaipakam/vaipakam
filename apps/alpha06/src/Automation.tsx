import { useTransactionText } from './displayContext.ts'
import { Notice } from './Notice.tsx'
import {extensionReason} from './extensionChecks.ts'
import { refusal } from './waveRefusal.ts'
import { indexed } from './indexAgreement.ts'
import { Help } from './help/Guide.tsx'
import {networkId,network} from './chains.ts'
import { indexer } from './network.ts'
import { useWalletProvider } from './walletContext.ts'
import { Vault } from 'lucide-react'
import { NumberLookup } from './PortfolioPanel.tsx'
import { actions, steps, observation, protectionAdvice } from './keeperScans.ts'
import { useEffect, useState } from 'react'
import { zeroAddress, type Address, type Hex } from 'viem'
import { Dialog } from './ui.tsx'
import { Slider } from './Slider.tsx'
import { exact, parse, pct, short } from './model.ts'
import { diamond, explorer } from './protocol.ts'
import { snapshot, submit, type Change, type Source, type State } from './automationData.ts'
import { refill, limits, validate, describe, stamp, summary, type Rules } from './rules.ts'
type Props = { s: State; review: (c: Change) => void }
export function ReserveLookup({ account, refresh }: { account: Address; refresh: () => void }) {
  const selectedProvider = useWalletProvider()
  const [id, set] = useState(''),
    [source, open] = useState<Source>()
  return (
    <NumberLookup topic="automation/reserves"
      icon={Vault}
      title="Find unused loan reserves"
      help="Use the borrowing number from Automate to find funds you can return to your vault after a loan closes."
      label="Borrowing number"
      value={id}
      change={set}
      submit={() => open({ account, provider: selectedProvider!, groupId: parse(id, 0) })}
      action="View reserves"
    >
      {source && (
        <Automation
          source={source}
          close={() => {
            open(undefined)
            refresh()
          }}
        />
      )}
    </NumberLookup>
  )
}
export function Automation({ source, close }: { source: Source; close: () => void }) {
  const txText = useTransactionText()
  const [s, set] = useState<State>(),
    [error, fail] = useState(false),
    [busy, lock] = useState(false),
    [nonce, reload] = useState(0),
    [change, review] = useState<Change>(),
    [status, say] = useState(''),
    [hash, link] = useState<Hex>()
  const [tab, choose] = useState('borrower' in source ? (source.borrower ? 'Rules' : 'Renewal') : 'Reserves')
  useEffect(() => {
    let live = true
    snapshot(source)
      .then((x) => {
        if (live) set(x)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [source, nonce])
  function refresh() {
    if (tab === 'Fund') choose('Reserves')
    review(undefined)
    set(undefined)
    fail(false)
    reload((n) => n + 1)
  }
  async function confirm() {
    if (!s || !change || busy) return
    lock(true)
    link(undefined)
    say('Checking current settings…')
    try {
      await submit(s, change, (msg, h) => {
        say(msg)
        if (h) link(h)
      })
      say('Transaction confirmed. Check the updated settings below.')
    } catch (error) {
      say(
        refusal(error) ?? 'Could not confirm. Check receipts and approvals before retrying. The wallet, loan or permitted action may have changed.',
      )
    } finally {
      lock(false)
      refresh()
    }
  }
  return (
    <Dialog
      title={'id' in source ? 'Loan #' + source.id + ' · Automation' : 'Loan reserves'}
      close={busy ? undefined : close}
    >
      <div className="automation">
        {status && (
          <p role="status">
            <Notice text={txText(status)}/>{' '}
            {hash && (
              <a target="_blank" rel="noreferrer" href={explorer + '/tx/' + hash}>
                {txText('View receipt')} ↗
              </a>
            )}
          </p>
        )}
        {error ? (
          <p role="alert">
            Could not verify this position. Check the borrowing number, owner and {network.name} connection.
          </p>
        ) : !s ? (
          <p>Checking your position…</p>
        ) : (
          <>
            <strong>
              {s.pair.coin} / {s.pair.pledge} · {short(source.account)}
            </strong>
            {s.borrower && (
              <p>
                {s.b
                  ? 'Borrowing #' +
                    s.b +
                    ' · ' +
                    (s.group?.countedLoans.length
                      ? 'Applies to loans ' + s.group.countedLoans.map((x) => '#' + x).join(', ')
                      : 'No active members') +
                    '.'
                  : 'First change opens a borrowing for this loan.'}{' '}
                Reserves and borrower settings are shared by all loans in this borrowing, including future members.
              </p>
            )}
            {s.paused !== false && (
              <p role="alert">
                {s.paused
                  ? 'Protocol paused. Some changes and automated actions cannot run.'
                  : 'Protocol pause status unavailable.'}
              </p>
            )}
            {s.loan && <KeeperScans borrower={s.borrower} state={s} />}
            {change ? (
              <section className="panel">
                <h3>Review change</h3>
                <p>{change.label}</p>
                <p>
                  {network.name} · {short(diamond)}. Settings can take effect immediately. Only confirm if the loans
                  above still match your intent.
                </p>
                <div className="between">
                  <button disabled={busy} onClick={() => review(undefined)}>
                    Back
                  </button>
                  <button className="primary" disabled={busy} onClick={confirm}>
                    {txText('Confirm in wallet')}
                  </button>
                </div>
              </section>
            ) : (
              <>
                {s.loan && <p>Due {stamp(s.loan.due)}. Monitor the loan and act manually if needed.</p>}
                {s.loan && s.borrower && (
                  <div className="switch">
                    {['Rules', 'Reserves', 'Renewal'].map((t) => (
                      <button
                        key={t}
                        aria-pressed={(tab === 'Fund' ? 'Reserves' : tab) === t}
                        onClick={() => choose(t)}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                )}
                {tab === 'Reserves' || tab === 'Fund' ? (
                  <Reserves prepare={tab === 'Fund'} s={s} review={review} />
                ) : tab === 'Rules' ? (
                  <Protection fund={() => choose('Fund')} s={s} review={review} />
                ) : (
                  <Renewal s={s} review={review} />
                )}
              </>
            )}
          </>
        )}
        {!busy && !change && <button onClick={refresh}>Refresh</button>}
      </div>
    </Dialog>
  )
}
const scope = (s: State) => [s.b, s.b ? 0n : s.id]
function Reserves({ s, review, prepare }: Props & { prepare: boolean }) {
  const draft = refill(s.cushion?.gap ?? 0n, s.funds[1].balance)
  const [kind, pick] = useState(prepare ? 1 : 0),
    [release, toggle] = useState(!s.loan),
    [value, set] = useState(prepare && draft.deposit ? exact(draft.deposit) : '')
  const unit = kind ? s.pair.pledge : s.pair.coin,
    { balance, allowance } = s.funds[kind],
    reserved = (kind ? s.reserve?.collateralReserve : s.reserve?.paymentReserve) ?? 0n,
    max = release ? reserved : balance,
    amount = parse(value)
  const reset = !release && allowance !== 0n && allowance !== amount
  return (
    <>
      <p>Check Reserve history in My activity for past movements.</p>
      <p>
        Payment · {exact(s.reserve?.paymentReserve ?? 0n)} {s.pair.coin}
        <br />
        Collateral · {exact(s.reserve?.collateralReserve ?? 0n)} {s.pair.pledge}
      </p>
      {s.cushion && (
        <section className="panel pad">
          <strong>Shared collateral reserve · {s.cushion.gap ? 'Below estimate' : 'Covers estimate'}</strong>
          <p>
            Estimated {exact(s.cushion.target)} {s.pair.pledge} for one top-up per loan from trigger to target at
            unchanged debt. A larger price drop or delays can still cause liquidation.
          </p>
          {s.cushion.gap > 0n && (
            <>
              <p>
                Short by {exact(s.cushion.gap)} {s.pair.pledge}. Wallet · {exact(s.funds[1].balance)}{' '}
                {s.pair.pledge}
              </p>
              {draft.remaining > 0n && (
                <p>
                  Even with your full wallet balance, {exact(draft.remaining)} {s.pair.pledge} would still be
                  missing.
                </p>
              )}
              <button
                disabled={!draft.deposit}
                onClick={() => {
                  pick(1)
                  toggle(false)
                  set(exact(draft.deposit))
                }}
              >
                {draft.remaining ? 'Use available wallet balance' : 'Use estimated shortfall'}
              </button>
            </>
          )}
        </section>
      )}
      <div className="switch">
        {['Payment', 'Collateral'].map((t, i) => (
          <button
            key={t}
            aria-pressed={kind === i}
            onClick={() => {
              pick(i)
              set('')
            }}
          >
            {t}
          </button>
        ))}
      </div>
      {s.loan && (
        <div className="switch">
          {['Fund', 'Release'].map((t, i) => (
            <button
              key={t}
              aria-pressed={release === !!i}
              onClick={() => {
                toggle(!release)
                set('')
              }}
            >
              {t}
            </button>
          ))}
        </div>
      )}
      <p>
        {release ? 'Reserved' : 'In wallet'} · {exact(max)} {unit}
      </p>
      <label className="input">
        Amount
        <input value={value} inputMode="decimal" onChange={(e) => set(e.target.value)} />
        {unit}
      </label>
      <Slider label="Reserve amount" max={max} value={value} set={set} />
      <p>
        {release
          ? 'Released funds return to the vault. This can leave automatic actions short.'
          : 'Funding alone does not turn automation on. Active instructions may spend these funds immediately.'}
      </p>
      {reset ? (
        <button
          onClick={() =>
            review({
              name: 'approve',
              args: [diamond, 0n],
              token: s.tokens[kind],
              label:
                'Reset existing ' +
                exact(allowance) +
                ' ' +
                unit +
                ' approval to zero. This affects other pending actions too.',
            })
          }
        >
          Review approval reset
        </button>
      ) : (
        <button
          className="primary"
          disabled={!amount || amount > max}
          onClick={() =>
            review(
              release
                ? {
                    name: 'withdrawBorrowingReserve',
                    args: [s.source.account, s.b, kind, amount],
                    label:
                      'Release ' + exact(amount) + ' ' + unit + ' to your vault. Automatic actions may run short.',
                  }
                : {
                    name: 'fundBorrowingReserve',
                    deposit: { kind, amount },
                    label:
                      (allowance
                        ? 'Use existing approval'
                        : 'Approve exactly ' +
                          exact(amount) +
                          ' ' +
                          unit +
                          ', then confirm a second transaction') +
                      ' to move ' +
                      exact(amount) +
                      ' ' +
                      unit +
                      ' from your wallet to the ' +
                      (kind ? 'collateral' : 'payment') +
                      ' reserve. A separate vault signature authorizes this amount for this reserve. Active rules can spend it immediately.',
                  },
            )
          }
        >
          Review {release ? 'release' : 'funding'}
        </button>
      )}
    </>
  )
}
function Protection({ s, review, fund }: Props & { fund: () => void }) {
  const old = s.group?.instructions,
    l = s.loan!,
    c = s.config
  const [interest, pay] = useState(old?.payInterest ?? false),
    [due, repay] = useState(old?.repayAtDue ?? false),
    [lead, time] = useState(String(old?.repayAtDue ? old.repayLeadSeconds : 3600)),
    [top, toggle] = useState(!!old?.topUpTriggerHf),
    [trigger, start] = useState(exact(old?.topUpTriggerHf || 1200000000000000000n)),
    [target, end] = useState(exact(old?.topUpTargetHf || 1400000000000000000n))
  const r: Rules = {
    payInterest: interest,
    repayAtDue: due,
    repayLeadSeconds: due ? (/^\d+$/.test(lead) ? Number(lead) : -1) : 0,
    topUpTriggerHf: top ? parse(trigger) : 0n,
    topUpTargetHf: top ? parse(target) : 0n,
  }
  const clear = !interest && !due && !top
  const issue =
    validate(r, c, l.bc.enabled || !!s.group?.extendCapsPending.enabled) ||
    (top && !r.topUpTriggerHf ? 'Enter a valid trigger.' : '')
  const v = s.reserve
  return (
    <>
      <h3>Automatic payments<Help topic="automation/reserves"/></h3>
      <p>
        Reserved · {exact(v?.paymentReserve ?? 0n)} {s.pair.coin}. Payments go to the earliest deadlines first.
        Full repayment needs enough for principal and interest.
      </p>
      {l.l.periodicInterestCadence || interest ? (
        <label className="check">
          <input type="checkbox" checked={interest} onChange={() => pay(!interest)} />
          Pay periodic interest
        </label>
      ) : (
        <p>No periodic interest on this loan.</p>
      )}
      <label className="check">
        <input type="checkbox" checked={due} onChange={() => repay(!due)} />
        Repay in full at maturity
      </label>
      {due && (
        <label className="input">
          Start early by
          <input type="number" min="0" max="86400" value={lead} onChange={(e) => time(e.target.value)} />
          seconds
        </label>
      )}
      {due && <p>Up to one day early (86,400 seconds). Zero starts at maturity.</p>}
      <h3>Automatic collateral top-up<Help topic="automation/top-ups"/></h3>
      {!!old?.topUpTriggerHf &&
        (s.cushion ? (
          <section className="panel pad">
            <strong>
              Shared target ≈ {exact(s.cushion.target)} {s.pair.pledge}
            </strong>
            <p>One top-up per active loan under saved settings. Liquidation remains possible.</p>
            {s.cushion.gap > 0n ? (
              <>
                <p>
                  Short by {exact(s.cushion.gap)} {s.pair.pledge} · Wallet {exact(s.funds[1].balance)}{' '}
                  {s.pair.pledge}
                </p>
                <button onClick={fund}>Prepare collateral funding</button>
              </>
            ) : (
              <p>Reserve covers the estimate.</p>
            )}
          </section>
        ) : (
          <p>Shared reserve estimate unavailable.</p>
        ))}
      <p>
        Reserved · {exact(v?.collateralReserve ?? 0n)} {s.pair.pledge}. The lowest health gets priority. Funds
        become collateral only when applied and can be liquidated.
      </p>
      {l.l.principalLiquidity || l.l.collateralLiquidity ? (
        <p>Requires two liquid assets.</p>
      ) : (
        <label className="check">
          <input type="checkbox" checked={top} onChange={() => toggle(!top)} />
          Add collateral when health falls
        </label>
      )}
      {top && (
        <>
          <p>
            Trigger between {exact(c.triggerMinHf)} and {exact(c.triggerMaxHf)}. Aim at least{' '}
            {exact(c.minMarginHf)} higher, up to {exact(c.targetMaxHf)}. Cooldown · {c.topUpIntervalSeconds}{' '}
            seconds.
          </p>
          <label className="input">
            Trigger
            <input inputMode="decimal" value={trigger} onChange={(e) => start(e.target.value)} />
          </label>
          <label className="input">
            Target
            <input inputMode="decimal" value={target} onChange={(e) => end(e.target.value)} />
          </label>
        </>
      )}
      {v && (
        <p>
          Ready now · {v.paymentsNow.length} payments · {v.topUpsNow.length} top-ups. Skipped ·{' '}
          {v.paymentSkipsNow.length + v.topUpSkipsNow.length}.{!!v.accountSkipNow && ' Account restricted.'}
        </p>
      )}
      {issue && <p role="alert">{issue}</p>}
      <button
        className="primary"
        disabled={!!issue || (!old && clear) || (!!old && describe(old) === describe(r))}
        onClick={() =>
          review({
            name: clear ? 'clearStandingInstructions' : 'setStandingInstructions',
            args: clear ? [s.b] : [...scope(s), r],
            label:
              'Replace payment and collateral instructions. ' +
              describe(r) +
              '. Only reserved funds are available. Insufficient funds or delays can still lead to liquidation.',
          })
        }
      >
        Review automation
      </button>
    </>
  )
}
function Renewal({ s, review }: Props) {
  const { l, bc, lc, due, bound, window, funding, preview } = s.loan!,
    mine = s.borrower ? bc : lc
  const [min, low] = useState(String(mine.enabled ? mine.minRateBps / 100 : Number(l.interestRateBps) / 100)),
    [max, high] = useState(String(mine.enabled ? mine.maxRateBps / 100 : Number(l.interestRateBps) / 100)),
    [date, end] = useState(''),
    [fee, set] = useState(exact(mine.maxExtensionFee))
  const caps = limits(min, max, date, fee, due > s.time ? due : s.time)
  const blocked = s.borrower && s.group?.instructions.repayAtDue
  const pending = s.group?.extendCapsPendingAt
  function save(enable: boolean) {
    if (enable && !caps) return
    const args = enable && caps ? [true, caps.minRateBps, caps.maxRateBps, caps.maxNewExpiry] : [false, 0, 0, 0n]
    review({
      name: s.borrower ? 'setAutoExtendBorrowerCaps' : 'setAutoExtendLenderCaps',
      args: s.borrower ? [...scope(s), ...args, enable ? caps!.maxExtensionFee : 0n] : [s.id, ...args],
      label: enable
        ? 'Allow repeated renewals · ' +
          summary(caps!, s.borrower ? s.pair.coin : undefined) +
          (s.automated === true
            ? ''
            : s.automated === false
              ? '. Automated renewal is switched off. Consent can still allow direct renewal and future automation.'
              : '. Automated renewal status is unknown.') +
          (s.borrower
            ? '. Interest is extra. Your vault can be charged beyond the reserve.'
            : '. Your funds can stay lent until the agreed end.')
        : 'Turn off your renewal consent.',
    })
  }
  return (
    <>
      <h3>Renew with the same lender<Help topic="automation/renewal"/></h3>
      <p>
        Both sides must agree. The protocol picks an APR within both ranges. The new term runs up to {s.term[0]}{' '}
        days from renewal, limited by the earlier end date.
      </p>
      <p>
        Borrower · {summary(bc, s.pair.coin)}
        <br />
        Lender · {summary(lc)}
      </p>
      {!!pending && (
        <p>
          Borrower change scheduled for {stamp(pending)} · {summary(s.group!.extendCapsPending, s.pair.coin)}
        </p>
      )}
      {!!bound && <p>Auto-lend ends {stamp(bound)}</p>}
      {s.automated === true ? (
        <p>The protocol allows automated renewal. A keeper must still qualify and submit it.</p>
      ) : (
        <p role="alert">
          {s.automated === false
            ? 'Automated renewals are switched off by the protocol.'
            : 'Automated renewal status unavailable.'}
        </p>
      )}
      {!window && <p>Renewal window unavailable.</p>}
      {window && (
        <p>
          Window · {stamp(window[0])} – {stamp(window[1])}
          {window[2] !== zeroAddress && ' · Asset paused'}
        </p>
      )}
      <p>
        {s.paused !== false
          ? 'Renewal availability unconfirmed.'
          : preview?.[2] === '0x' && preview[1] > 0n
            ? (s.borrower ? 'Direct borrower preview only · ' : 'Preview for your wallet · ') +
              pct(preview[0]) +
              ' for ' +
              preview[1] +
              ' days'
            : preview
              ? <Notice text={extensionReason(preview[2]) ?? 'Renewal terms unavailable.'}/>
              : 'Eligibility unavailable.'}
      </p>
      {funding && (
        <p>
          Usable for this renewal · {exact(funding[1])} {s.pair.coin}. Renewal can also use up to{' '}
          {exact(funding[2])} from your free vault balance.{' '}
          {bc.enabled &&
            lc.enabled &&
            !!funding[4] &&
            'Interest and fee through window close up to ' + exact(funding[4]) + ' ' + s.pair.coin + '.'}
        </p>
      )}
      {(mine.enabled || (s.borrower && !!pending)) && (
        <button onClick={() => save(false)}>Review turning off renewal</button>
      )}
      {blocked ? (
        <p>Turn off full repayment under Rules first.</p>
      ) : l.periodicInterestCadence ? (
        <p>Periodic loans cannot renew.</p>
      ) : (
        <>
          <h3>Your renewal limits</h3>
          <label className="input">
            Minimum APR
            <input inputMode="decimal" value={min} onChange={(e) => low(e.target.value)} />%
          </label>
          <label className="input">
            Maximum APR
            <input inputMode="decimal" value={max} onChange={(e) => high(e.target.value)} />%
          </label>
          <label className="input">
            Latest end (UTC)
            <input type="date" value={date} onChange={(e) => end(e.target.value)} />
          </label>
          {s.borrower && (
            <label className="input">
              Fee cap per renewal
              <input inputMode="decimal" value={fee} onChange={(e) => set(e.target.value)} />
              {s.pair.coin}
            </label>
          )}
          <p>
            Use 0–100% with up to two decimals and a future date after maturity.{' '}
            {s.borrower && 'Zero fee allows fee-free renewals only. Protected accounts may have a delay.'}
          </p>
          <button className="primary" disabled={!caps} onClick={() => save(true)}>
            Review renewal
          </button>
          {s.borrower && (
            <p>
              Term after renewal · {s.term[0]} days{' '}
              <button
                onClick={() => {
                  const days = s.term[0] === 7 ? 30 : 7
                  review({
                    name: 'setTermAfterContinuing',
                    args: [...scope(s), days],
                    label: 'Change future renewal terms to ' + days + ' days, subject to both end dates.',
                  })
                }}
              >
                Review {s.term[0] === 7 ? 30 : 7} days
              </button>
            </p>
          )}
        </>
      )}
    </>
  )
}

function KeeperScans({ borrower, state }: { borrower: boolean; state: State }) {
  const [now, tick] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    const clock = window.setInterval(() => tick(Math.floor(Date.now() / 1000)), 10000)
    return () => window.clearInterval(clock)
  }, [])
  const [result, set] = useState<unknown>()
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    async function read() {
      let data: unknown
      try {
        const response = await indexed(networkId, indexer + '/keeper/steps?chainId=' + networkId, {
          cache: 'no-store',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        })
        if (response.ok) data = await response.json()
      } catch {
        /* Missing coverage is shown explicitly. */
      }
      if (!controller.signal.aborted) {
        tick(Math.floor(Date.now() / 1000))
        set(data)
        timer = window.setTimeout(read, 60000)
      }
    }
    void read()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [])
  return (
    <section className="panel keeperChecks">
      <strong>Keeper checks<Help topic="automation/status"/></strong>
      {steps
        .filter((step) => borrower || step === 'extend')
        .map((step) => {
          const info = observation(result, diamond, step, now)
          return (
            <div className="between" key={step}>
              {actions[step]}
              <span>
                {info
                  ? info.scanned ? 'Last scan of this network · ' + Math.max(0, now - info.at) + 's ago' : 'Unavailable'
                  : 'Unverified'} {info?.reason}
              </span>
            </div>
          )
        })}
      {borrower && state.reserve && !!state.group?.instructions.topUpTriggerHf && (
        <p role="status">{protectionAdvice(
          observation(result, diamond, 'topUp', Math.floor(Date.now() / 1000)),
          state.reserve.topUpsNow.length,
          state.reserve.topUpSkipsNow.length,
        )}</p>
      )}
      <p>A network scan does not confirm action on this loan. Deadlines still apply.</p>
    </section>
  )
}
