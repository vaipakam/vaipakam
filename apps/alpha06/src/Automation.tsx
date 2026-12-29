import { useAdvancedText, useTransactionText } from './transactionContext.ts'
import {automationText} from './automationCopy.ts'
import {useContext} from 'react'
import {DisplayLanguage} from './displayContext.ts'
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
  const locale=useContext(DisplayLanguage)
  const tr=automationText(locale)
  const selectedProvider = useWalletProvider()
  const [id, set] = useState(''),
    [source, open] = useState<Source>()
  return (
    <NumberLookup topic="automation/reserves"
      icon={Vault}
      title={tr('Find unused loan reserves')}
      help={tr('Use the borrowing number from Automate to find funds you can return to your vault after a loan closes.')}
      label={tr('Borrowing number')}
      value={id}
      change={set}
      submit={() => open({ account, provider: selectedProvider!, groupId: parse(id, 0) })}
      action={tr('View reserves')}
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
  const locale=useContext(DisplayLanguage)
  const tr=automationText(locale)
  const a = useAdvancedText()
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
      title={'id' in source ? a('loan')+' #'+source.id+' · '+tr('Automation') : tr('Loan reserves')}
      close={busy ? undefined : close}
    >
      <div className="automation">
        {status && (
          <p role="status">
            <Notice text={tr(txText(status))}/>{' '}
            {hash && (
              <a target="_blank" rel="noreferrer" href={explorer + '/tx/' + hash}>
                {txText('View receipt')} ↗
              </a>
            )}
          </p>
        )}
        {error ? (
          <p role="alert">
            {network.name} · {tr('Position verification failed. Check borrowing number, owner and connection.')}
          </p>
        ) : !s ? (
          <p>{tr('Checking your position…')}</p>
        ) : (
          <>
            <strong>
              {s.pair.coin} / {s.pair.pledge} · {short(source.account)}
            </strong>
            {s.borrower && (
              <p>
                {s.b
                  ? tr('Borrowing number')+' ' +
                    s.b +
                    ' · ' +
                    (s.group?.countedLoans.length
                      ? tr('Applies to loans')+' ' + s.group.countedLoans.map((x) => '#' + x).join(', ')
                      : tr('No active loans')) +
                    '.'
                  : tr('First change opens a borrowing for this loan.')}{' '}
                {a('shared')}
              </p>
            )}
            {s.paused !== false && (
              <p role="alert">
                {s.paused
                  ? tr('Protocol paused. Some changes and automated actions cannot run.')
                  : tr('Protocol pause status unavailable.')}
              </p>
            )}
            {s.loan && <KeeperScans borrower={s.borrower} state={s} />}
            {change ? (
              <section className="panel">
                <h3>{a('change')}</h3>
                <p>{change.label}</p>
                <p>
                  {network.name} · {short(diamond)}. {a('immediate')}
                </p>
                <div className="between">
                  <button disabled={busy} onClick={() => review(undefined)}>
                    {a('back')}
                  </button>
                  <button className="primary" disabled={busy} onClick={confirm}>
                    {txText('Confirm in wallet')}
                  </button>
                </div>
              </section>
            ) : (
              <>
                {s.loan && <p>{tr('Due')} · {stamp(s.loan.due)}</p>}
                {s.loan && s.borrower && (
                  <div className="switch">
                    {['Rules', 'Reserves', 'Renewal'].map((t) => (
                      <button
                        key={t}
                        aria-pressed={(tab === 'Fund' ? 'Reserves' : tab) === t}
                        onClick={() => choose(t)}
                      >
                        {tr(t)}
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
        {!busy && !change && <button onClick={refresh}>{tr('Refresh')}</button>}
      </div>
    </Dialog>
  )
}
const scope = (s: State) => [s.b, s.b ? 0n : s.id]
function Reserves({ s, review, prepare }: Props & { prepare: boolean }) {
  const locale=useContext(DisplayLanguage)
  const tr=automationText(locale)
  const a = useAdvancedText()
  const txText = useTransactionText()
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
      <p>{tr('Check Reserve history in My activity for past movements.')}</p>
      <p>
        {tr('Payment')} · {exact(s.reserve?.paymentReserve ?? 0n)} {s.pair.coin}
        <br />
        {txText('Collateral')} · {exact(s.reserve?.collateralReserve ?? 0n)} {s.pair.pledge}
      </p>
      {s.cushion && (
        <section className="panel pad">
          <strong>{tr('Shared collateral reserve')} · {s.cushion.gap ? tr('Below estimate') : tr('Covers estimate')}</strong>
          <p>
            {tr('Estimated')} {exact(s.cushion.target)} {s.pair.pledge} {tr('One top-up per loan from trigger to target at unchanged debt. A larger price drop or delays can still cause liquidation.')}
          </p>
          {s.cushion.gap > 0n && (
            <>
              <p>
                {tr('Short by')} {exact(s.cushion.gap)} {s.pair.pledge}. {tr('Wallet')} · {exact(s.funds[1].balance)}{' '}
                {s.pair.pledge}
              </p>
              {draft.remaining > 0n && (
                <p>
                  {tr('Remaining gap after full wallet balance')} · {exact(draft.remaining)} {s.pair.pledge}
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
                {draft.remaining ? tr('Use available wallet balance') : tr('Use estimated shortfall')}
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
            {i ? txText('Collateral') : a('payReserve')}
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
              {a(i ? 'releaseAction' : 'add')}
            </button>
          ))}
        </div>
      )}
      <p>
        {release ? tr('Reserved') : tr('In wallet')} · {exact(max)} {unit}
      </p>
      <label className="input">
        {tr('Amount')}
        <input value={value} inputMode="decimal" onChange={(e) => set(e.target.value)} />
        {unit}
      </label>
      <Slider label={tr('Reserve amount')} max={max} value={value} set={set} />
      <p>
        {release
          ? tr('Released funds return to the vault. This can leave automatic actions short.')
          : a('active')}
      </p>
      {reset ? (
        <button
          onClick={() =>
            review({
              name: 'approve',
              args: [diamond, 0n],
              token: s.tokens[kind],
              label:
                a('resetAmount',{amount:exact(allowance)+' '+unit}),
            })
          }
        >
          {a('review')} · {txText('Reset token allowance to zero')}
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
                      a('releaseReserve',{amount:exact(amount)+' '+unit}),
                  }
                : {
                    name: 'fundBorrowingReserve',
                    deposit: { kind, amount },
                    label:
                      [
                        allowance ? txText('The transaction uses an existing permission.') : a('second',{amount:exact(amount)+' '+unit}),
                        txText('Your wallet'), exact(amount)+' '+unit, a(kind ? 'collReserve' : 'payReserve'), a('reserveSignature'), a('active')
                      ].join(' · '),
                  },
            )
          }
        >
          {a(release ? 'reviewRelease' : 'reviewFund')}
        </button>
      )}
    </>
  )
}
function Protection({ s, review, fund }: Props & { fund: () => void }) {
  const locale=useContext(DisplayLanguage)
  const tr=automationText(locale)
  const a = useAdvancedText()
  const txText = useTransactionText()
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
    (top && !r.topUpTriggerHf ? tr('Enter a valid trigger.') : '')
  const v = s.reserve
  return (
    <>
      <h3>{tr('Automatic payments')}<Help topic="automation/reserves"/></h3>
      <p>
        {tr('Reserved')} · {exact(v?.paymentReserve ?? 0n)} {s.pair.coin}. {tr('Payments go to the earliest deadlines first. Full repayment needs enough for principal and interest.')}
      </p>
      {l.l.periodicInterestCadence || interest ? (
        <label className="check">
          <input type="checkbox" checked={interest} onChange={() => pay(!interest)} />
          {tr('Pay periodic interest')}
        </label>
      ) : (
        <p>{tr('No periodic interest on this loan.')}</p>
      )}
      <label className="check">
        <input type="checkbox" checked={due} onChange={() => repay(!due)} />
        {tr('Repay in full at maturity')}
      </label>
      {due && (
        <label className="input">
          {tr('Start early by')}
          <input type="number" min="0" max="86400" value={lead} onChange={(e) => time(e.target.value)} />
          {tr('seconds')}
        </label>
      )}
      {due && <p>{tr('Up to one day early (86,400 seconds). Zero starts at maturity.')}</p>}
      <h3>{tr('Automatic collateral top-up')}<Help topic="automation/top-ups"/></h3>
      {!!old?.topUpTriggerHf &&
        (s.cushion ? (
          <section className="panel pad">
            <strong>
              {tr('Shared target')} ≈ {exact(s.cushion.target)} {s.pair.pledge}
            </strong>
            <p>{tr('One top-up per active loan under saved settings. Liquidation remains possible.')}</p>
            {s.cushion.gap > 0n ? (
              <>
                <p>
                  {tr('Short by')} {exact(s.cushion.gap)} {s.pair.pledge} · {tr('Wallet')} {exact(s.funds[1].balance)}{' '}
                  {s.pair.pledge}
                </p>
                <button onClick={fund}>{tr('Prepare collateral funding')}</button>
              </>
            ) : (
              <p>{tr('Reserve covers the estimate.')}</p>
            )}
          </section>
        ) : (
          <p>{tr('Shared reserve estimate unavailable.')}</p>
        ))}
      <p>
        {tr('Reserved')} · {exact(v?.collateralReserve ?? 0n)} {s.pair.pledge}. {tr('The lowest health gets priority. Funds become collateral only when applied and can be liquidated.')}
      </p>
      {l.l.principalLiquidity || l.l.collateralLiquidity ? (
        <p>{tr('Requires two liquid assets.')}</p>
      ) : (
        <label className="check">
          <input type="checkbox" checked={top} onChange={() => toggle(!top)} />
          {a('top')}
        </label>
      )}
      {top && (
        <>
          <p>
            {tr('Trigger')} · {exact(c.triggerMinHf)}–{exact(c.triggerMaxHf)} · {tr('Minimum gap')} · {exact(c.minMarginHf)} · {tr('Target')} ≤ {exact(c.targetMaxHf)} · {tr('Cooldown')} · {c.topUpIntervalSeconds} {tr('seconds')}
          </p>
          <label className="input">
            {tr('Trigger')}
            <input inputMode="decimal" value={trigger} onChange={(e) => start(e.target.value)} />
          </label>
          <label className="input">
            {tr('Target')}
            <input inputMode="decimal" value={target} onChange={(e) => end(e.target.value)} />
          </label>
        </>
      )}
      {v && (
        <p>
          {tr('Payments')} · {tr('Ready now')} {v.paymentsNow.length} · {tr('Skipped')} {v.paymentSkipsNow.length}
          {!!s.group?.instructions.topUpTriggerHf && <><br/>{tr('Collateral top-ups')} · {v.topUpsNow && v.topUpSkipsNow
            ? tr('Ready now')+' '+v.topUpsNow.length+' · '+tr('Skipped')+' '+v.topUpSkipsNow.length : tr('Unavailable')}</>}
          {!!v.accountSkipNow && <><br/>{tr('Account restricted.')}</>}
        </p>
      )}
      {issue && <p role="alert">{tr(issue)}</p>}
      <button
        className="primary"
        disabled={!!issue || (!old && clear) || (!!old && describe(old) === describe(r))}
        onClick={() =>
          review({
            name: clear ? 'clearStandingInstructions' : 'setStandingInstructions',
            args: clear ? [s.b] : [...scope(s), r],
            label:
              [
                a('rules'),
                a('periodic') + ' · ' + a(r.payInterest ? 'yes' : 'no'),
                a('repay') + ' · ' + (r.repayAtDue ? a('lead',{seconds:r.repayLeadSeconds}) : a('no')),
                a('top') + ' · ' + (r.topUpTriggerHf ? a('topRule',{trigger:exact(r.topUpTriggerHf),target:exact(r.topUpTargetHf)}) : a('no')),
              ].join(' · '),
          })
        }
      >
        {a('automation')}
      </button>
    </>
  )
}
function Renewal({ s, review }: Props) {
  const locale=useContext(DisplayLanguage)
  const tr=automationText(locale)
  const a = useAdvancedText()
  const txText = useTransactionText()
  const labels={end:a('end'),fee:a('feeCap'),off:tr('Off')}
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
        ? [
            a('renew'), pct(caps!.minRateBps)+' – '+pct(caps!.maxRateBps)+' APR',
            a('end')+' '+stamp(caps!.maxNewExpiry),
            s.borrower && a('feeCap')+' '+exact(caps!.maxExtensionFee)+' '+s.pair.coin,
            s.automated === false ? a('off') : s.automated !== true && a('unknownRenewal'),
            a(s.borrower ? 'extra' : 'lent'),
          ].filter(Boolean).join(' · ')
        : a('disableRenew'),
    })
  }
  return (
    <>
      <h3>{tr('Renew with the same lender')}<Help topic="automation/renewal"/></h3>
      <p>
        {tr('Both sides must agree. The protocol picks an APR within both ranges.')} {tr('Maximum term from renewal, limited by the earlier end date')} · {s.term[0]} {txText('days')}
      </p>
      <p>
        {a('borrower')} · {summary(bc, labels, s.pair.coin)}
        <br />
        {a('lender')} · {summary(lc, labels)}
      </p>
      {!!pending && (
        <p>
          {tr('Borrower change scheduled for')} {stamp(pending)} · {summary(s.group!.extendCapsPending, labels, s.pair.coin)}
        </p>
      )}
      {!!bound && <p>{tr('Auto-lend ends')} {stamp(bound)}</p>}
      {s.automated === true ? (
        <p>{tr('The protocol allows automated renewal. A keeper must still qualify and submit it.')}</p>
      ) : (
        <p role="alert">
          {s.automated === false
            ? tr('Automated renewals are switched off by the protocol.')
            : tr('Automated renewal status unavailable.')}
        </p>
      )}
      {!window && <p>{tr('Renewal window unavailable.')}</p>}
      {window && (
        <p>
          {tr('Window')} · {stamp(window[0])} – {stamp(window[1])}
          {window[2] !== zeroAddress && ' · '+tr('Asset paused')}
        </p>
      )}
      <p>
        {s.paused !== false
          ? tr('Renewal availability unconfirmed.')
          : preview?.[2] === '0x' && preview[1] > 0n
            ? (s.borrower ? tr('Direct borrower preview only')+' · ' : tr('Preview for your wallet')+' · ') +
              pct(preview[0]) +
              ' · ' +
              preview[1] +
              ' '+txText('days')
            : preview
              ? <Notice text={extensionReason(preview[2]) ?? tr('Renewal terms unavailable.')}/>
              : tr('Eligibility unavailable.')}
      </p>
      {funding && (
        <p>
          {tr('Usable for this renewal')} · {exact(funding[1])} {s.pair.coin}. {tr('Also available from free vault balance, up to')}{' '}
          {exact(funding[2])} {s.pair.coin}.{' '}
          {bc.enabled && lc.enabled && <>{tr('Maximum charge if renewed now')} · {exact(funding[5])} {s.pair.coin}.{' '}</>}
          {bc.enabled &&
            lc.enabled &&
            !!funding[4] &&
            tr('Interest and fee through window close up to')+' ' + exact(funding[4]) + ' ' + s.pair.coin + '.'}
        </p>
      )}
      {(mine.enabled || (s.borrower && !!pending)) && (
        <button onClick={() => save(false)}>{a('review')} · {a('disableRenew')}</button>
      )}
      {blocked ? (
        <p>{tr('Turn off full repayment under Rules first.')}</p>
      ) : l.periodicInterestCadence ? (
        <p>{a('periodicNo')}</p>
      ) : (
        <>
          <h3>{tr('Your renewal limits')}</h3>
          <label className="input">
            {tr('Minimum APR')}
            <input inputMode="decimal" value={min} onChange={(e) => low(e.target.value)} />%
          </label>
          <label className="input">
            {tr('Maximum APR')}
            <input inputMode="decimal" value={max} onChange={(e) => high(e.target.value)} />%
          </label>
          <label className="input">
            {a('end')} (UTC)
            <input type="date" value={date} onChange={(e) => end(e.target.value)} />
          </label>
          {s.borrower && (
            <label className="input">
              {a('feeCap')}
              <input inputMode="decimal" value={fee} onChange={(e) => set(e.target.value)} />
              {s.pair.coin}
            </label>
          )}
          <p>
            {tr('Use 0–100% with up to two decimals and a future date after maturity.')}{' '}
            {s.borrower && tr('Zero fee allows fee-free renewals only. Protected accounts may have a delay.')}
          </p>
          <button className="primary" disabled={!caps} onClick={() => save(true)}>
            {a('renewal')}
          </button>
          {s.borrower && (
            <p>
              {tr('Term after renewal')} · {s.term[0]} {txText('days')}{' '}
              <button
                onClick={() => {
                  const days = s.term[0] === 7 ? 30 : 7
                  review({
                    name: 'setTermAfterContinuing',
                    args: [...scope(s), days],
                    label: tr('Term after renewal')+' · '+days+' '+txText('days')+' · '+tr('Subject to both end dates.'),
                  })
                }}
              >
                {a('review')} {s.term[0] === 7 ? 30 : 7} {txText('days')}
              </button>
            </p>
          )}
        </>
      )}
    </>
  )
}

function KeeperScans({ borrower, state }: { borrower: boolean; state: State }) {
  const locale=useContext(DisplayLanguage)
  const tr=automationText(locale)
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
      <strong>{tr('Keeper checks')}<Help topic="automation/status"/></strong>
      {steps
        .filter((step) => borrower || step === 'extend')
        .map((step) => {
          const info = observation(result, diamond, step, now)
          return (
            <div className="between" key={step}>
              {tr(actions[step])}
              <span>
                {info
                  ? info.scanned ? tr('Last scan of this network')+' · '+new Intl.RelativeTimeFormat(locale).format(-Math.max(0,now-info.at),'second') : tr('Unavailable')
                  : tr('Unverified')} {info?.reason}
              </span>
            </div>
          )
        })}
      {borrower && state.reserve?.topUpsNow && state.reserve.topUpSkipsNow && !!state.group?.instructions.topUpTriggerHf && (
        <p role="status">{tr(protectionAdvice(
          observation(result, diamond, 'topUp', Math.floor(Date.now() / 1000)),
          state.reserve.topUpsNow.length,
          state.reserve.topUpSkipsNow.length,
        ))}</p>
      )}
      <p>{tr('A network scan does not confirm action on this loan. Deadlines still apply.')}</p>
    </section>
  )
}
