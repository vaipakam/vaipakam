import { ruleReuse, vaultCoverage } from './ruleCopy.ts'
import { automationText } from './automationCopy.ts'
import { individualLimit } from './sharedFunding.ts'
import { useAdvancedText, useTransactionText } from './transactionContext.ts'
import {useContext} from 'react'
import {ruleText} from './ruleCopy.ts'
import {DisplayLanguage} from './displayContext.ts'
import { Notice } from './Notice.tsx'
import { LtvChoices } from './LtvChoices.tsx'
import {RiskRange} from "./RiskRange.tsx"
import { refusal } from './waveRefusal.ts'
import { indexed } from './indexAgreement.ts'
import { Help } from './help/Guide.tsx'
import {network} from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { InstantRule } from './Instant.tsx'
import { Slider } from './Slider.tsx'
import { useEffect, useState } from 'react'
import { ChevronDown, Repeat2 } from 'lucide-react'
import type { Address, Hex } from 'viem'
import { fundingWords } from './fundingWords.ts'
import { createdRule, approved, resetConfirmed, autoConfirmed, displayedRules, previewAuto, sendAuto, type Data, type Action, type Rule } from './automatic.ts'
import { exact, names, pairs, parse, pct, symbol, type SymbolName } from './model.ts'
import { GateNotice, Dialog, Token } from './ui.tsx'
import { marketText } from './help/marketText.ts'
import { utcStamp } from './datedOrder.ts'
import { durationLabel } from './calendar.ts'
import { EndDate, type DateChoice } from './EndDate.tsx'
import { PairAccess, useAccess } from './PairAccess.tsx'
import { lendingWindow, termDays, ruleCapacity } from './planning.ts'
import { assets, type Pair } from './model.ts'
import { observation } from './keeperScans.ts'
import { indexer } from './network.ts'
import { diamond, explorer } from './protocol.ts'
function ReturnsScan() {
  const locale=useContext(DisplayLanguage)
  const l=ruleText(locale)
  const [status, update] = useState<unknown>()
  const [now, tick] = useState(() => Math.floor(Date.now() / 1000))
  useEffect(() => {
    const controller = new AbortController()
    async function read() {
      tick(Math.floor(Date.now() / 1000))
      if (document.hidden) return
      try {
        const reply = await indexed(network.id, indexer + '/keeper/steps?chainId=' + network.id, {
          credentials: 'omit', cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        })
        const data = reply.ok ? await reply.json() : undefined
        if (!controller.signal.aborted) {
          tick(Math.floor(Date.now() / 1000))
          update(data)
        }
      } catch {
        if (!controller.signal.aborted) update(undefined)
      }
    }
    void read()
    const timer = setInterval(read, 60000)
    document.addEventListener('visibilitychange', read)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [])
  const scan = observation(status, diamond, 'roll', now)
  return (
    <p role="status">
      {network.name} · {!scan ? l('Automatic reinvestment status unavailable.')
        : scan.scanned ? l('Last scan of this network for reinvestment')+' · ' + new Date(scan.at * 1000).toLocaleString(locale) + ' · '+l('A scan does not confirm reinvestment.')
        : l('Automatic reinvestment off at last report')+' · ' + new Date(scan.at * 1000).toLocaleString(locale)} {scan?.reason}
    </p>
  )
}

function Stops({ data }: { data: Data }) {
  const notices = [...new Set(data.rules.map((r) => data.stops[r.collateralAsset.toLowerCase()]).filter(Boolean))]
  return (
    <>
      {notices.map((text) => (
        <p role="alert" key={text}>
          {text}
        </p>
      ))}
    </>
  )
}
function RuleTerms({r}: {r: Rule}) {
  const locale=useContext(DisplayLanguage)
  const l=ruleText(locale)
  const a=useAdvancedText()
  const tx=useTransactionText()
  return (
    <>
      <b>
        {symbol(r.collateralAsset) ?? r.collateralAsset} {tx('Collateral')} · {a('rule')} {r.slot + 1}
      </b>
      <p>
        {pct(Number(r.minRateBps))} {l('minimum gross APR')} {r.detail.linkKind ? '· '+l('Linked rate may be higher') : ''} · {l('Up to')}{' '}
        {r.maxDurationDays} {tx('days')} · {pct(r.maxInitLtvBps)} {l('max loan to value')}
      </p>
      <p>
        {l('Minimum')} {exact(r.minFillAmount)} · {l('Lent')} {exact(r.livePrincipal)} / {exact(r.maxExposure)} ·{' '}
        {r.acceptsProRata ? l('Pro rata allowed') : l('Full term interest')} ·{' '}
        {r.requiresKeeperAuth ? l('Authorized solvers only') : l('Open matching')}
      </p>
      <p>
        {r.lendUntil ? l('Agreed maturity by')+' ' + new Date(Number(r.lendUntil) * 1000).toLocaleString(locale) : a('noEnd')} ·
        {a('again')} {r.again ? l('on') : l('off')}
      </p>
    </>
  )
}
export function Auto({ account, refresh, changed }: { account: Address; refresh: number; changed: () => void }) {
  const locale=useContext(DisplayLanguage)
  const l=ruleText(locale)
  const [open, show] = useState(location.hash.endsWith('/auto')),
    [coin, pick] = useState<SymbolName>(names[0])
  return (
    <details className="panel pad section" id="auto" open={open} onToggle={(e) => show(e.currentTarget.open)}>
      <summary>
        <Repeat2 /> Auto-lend
      </summary>
      {open && (
        <>
          <p>
            {l('Set your limits once. Matching services can open eligible loans without another signature. Matches and reinvestment depend on available requests and a runner submitting transactions.')}
          </p>
          <div role="group" aria-label={l('Asset to lend')} className="assetOptions">
            {names.map(n => <button key={n} aria-pressed={coin===n} onClick={()=>pick(n)}><Token coin={n}/>{n}</button>)}
          </div>
          <Asset key={coin} account={account} coin={coin} refresh={refresh} changed={changed} />
        </>
      )}
    </details>
  )
}
type MarketChoice = DateChoice & { pair: Pair; ready: boolean }
export function MarketAuto({ account, ...market }: MarketChoice & { account: Address }) {
  const locale=useContext(DisplayLanguage)
  const l=ruleText(locale)
  const [refresh, bump] = useState(0)
  return (
    <div className="marketAuto">
      <p>
        {l('Let matching services lend across shorter terms without a new signature. Grace, pauses and defaults can delay returns.')}
      </p>
      <Asset
        account={account}
        coin={market.pair.coin}
        refresh={refresh}
        changed={() => bump(refresh + 1)}
        market={market}
      />
    </div>
  )
}

function Asset({
  market,
  account,
  coin,
  refresh,
  changed,
}: {
  market?: MarketChoice
  account: Address
  coin: SymbolName
  refresh: number
  changed: () => void
}) {
  const locale=useContext(DisplayLanguage)
  const l=ruleText(locale)
  const a=useAdvancedText()
  const tx=useTransactionText()
  const m = marketText(locale)
  const selectedProvider = useWalletProvider()
  const [data, set] = useState<Awaited<ReturnType<typeof displayedRules>>>(),
    [attempt, retry] = useState(0),
    [failed, fail] = useState(false),
    [input, value] = useState(''),
    [action, choose] = useState<Action>()
  useEffect(() => {
    let live = true
    set(undefined)
    fail(false)
    displayedRules({ account, coin, provider: selectedProvider! })
      .then((d) => {
        if (live) set(d)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [account, coin, refresh, selectedProvider, attempt])
  if (failed) return <p role="alert">{l('Rules unavailable. Check your network.')} <button onClick={() => retry(n => n + 1)}>{l('Recheck rules')}</button></p>
  if (!data || data.account !== account || data.coin !== coin || data.provider !== selectedProvider) return <p>{l('Reading your lending balance…')}</p>
  const amount = parse(input)
  return (
    <>
      <section className="sharedFunding">
        <div className="fundingTitle">
          <h2>{m('sharedUnlent')} <Help topic="lending/auto-lend"/></h2>
          <small>{network.name}</small>
        </div>
        <strong className="fundingAmount">
          <Token coin={coin} /> <bdi dir="ltr">{exact(data.available)} {coin}</bdi>
        </strong>
        <details>
          <summary>
            <span>{automationText(locale)('Rules')}</span>
            <bdi>{data.rules.length}</bdi>
            <ChevronDown aria-hidden="true" size={18}/>
          </summary>
          <p>{m('sharedNote')}</p>
          {data.enabled && data.rules.length > 0 && (
            <>
              <strong>{m('aloneLimit')}</strong>
              <dl>
                {data.rules.map(rule => {
                  const limit = individualLimit(data.available, rule)
                  return (
                    <div key={rule.collateralAsset + rule.slot}>
                      <dt><bdi>{symbol(rule.collateralAsset) ?? rule.collateralAsset}</bdi> · {a('rule')} {rule.slot + 1}</dt>
                      <dd><bdi dir="ltr">{limit === undefined ? '—' : exact(limit) + ' ' + coin}</bdi></dd>
                    </div>
                  )
                })}
              </dl>
              <small>{m('fundingLimits')}</small>
            </>
          )}
          {data.rules.length > 1 && <small>{l('Stopping one rule leaves funds available to your other rules.')}</small>}
        </details>
        <div className="fundingTitle">
          <small>{l('As of')} {new Date(Number(data.timestamp) * 1000).toLocaleString(locale)}</small>
          <button disabled={!!action} onClick={() => retry(n => n + 1)}>{l('Recheck rules')}</button>
        </div>
      </section>
      <Stops data={data} />
      <section className="fundFlow">
        <strong>{l('Reinvestment')} <Help topic="lending/reinvestment"/></strong>
        <span>{l('Outstanding across listed rules')} · {exact(data.rules.reduce((n,r)=>n+r.livePrincipal,0n))} {coin}</span>
        <span>{l('Each rule’s Reinvest setting controls whether returned funds can be lent again. Adding funds does not change that setting.')}</span>
        <ReturnsScan />
        <a href="#/activity/mine">{l('My activity · Reinvestment history →')}</a>
      </section>
      {!data.enabled && <p role="alert">{l('Automatic matching unavailable.')} {data.master ? '' : l('Auto-lend is off.')} {data.matching ? '' : l('Partial fills are off.')}</p>}
      <div className="between">
        <label>
          {l('Amount')} ({coin})
          <span className="input">
            <input placeholder="0.00" inputMode="decimal" value={input} onChange={(e) => value(e.target.value)} />
            <button onClick={() => value(exact(data.available))}>{l('All unlent')}</button>
          </span>
        </label>
        <button disabled={!amount || !data.enabled} onClick={() => choose({ kind: 'Add funds', amount })}>
          {a('add')}
        </button>
        <button disabled={!amount || amount > data.available} onClick={() => choose({ kind: 'Take back', amount })}>
          {a('take')}
        </button>
      </div>
      <Slider label={coin + ' · '+l('Unlent balance')} max={data.available} value={input} set={value} />
      <NewRule data={data} choose={choose} market={market} />
      {market && (
        <p>
          {l('Rules below apply to this pair.')} <a href="#/portfolio/auto">{l('See all shared rules')}</a>
        </p>
      )}
      {data.rules
        .filter((r) => !market || symbol(r.collateralAsset) === market.pair.pledge)
        .map((rule) => (
          <details className="match" key={rule.collateralAsset + rule.slot}>
            <summary>
              {symbol(rule.collateralAsset) ?? rule.collateralAsset} · {a('rule')} {rule.slot + 1} ·{' '}
              {pct(Number(rule.minRateBps))} {l('floor')} · {a('again')} {rule.again ? l('on') : l('off')}
              {data.stops[rule.collateralAsset.toLowerCase()]
                ? ' · '+l('Check exposure')
                : rule.calm === 4
                  ? ' · '+l('Waiting for prices')
                  : ''}
              {rule.lendUntil && rule.lendUntil < data.timestamp + 86400n ? ' · '+l('Closing window reached') : ''}
            </summary>
            <RuleTerms r={rule}/>
            <InstantRule data={data} rule={rule} changed={changed} />
            {data.stops[rule.collateralAsset.toLowerCase()] && (
              <p role="alert">{data.stops[rule.collateralAsset.toLowerCase()]}</p>
            )}
            <p>
              {rule.calm === 2
                ? l('Price check passed.')
                : rule.calm === 4
                  ? data.waits[rule.collateralAsset]
                  : rule.calm === 0
                    ? l('Price check off.')
                    : l('Price check unavailable or blocking new loans.')}
            </p>
            {(data.limits[rule.collateralAsset.toLowerCase()] ?? 0) < rule.maxInitLtvBps && (
              <p>{l('Opening limit unavailable or below this rule. New matches may fail.')}</p>
            )}
            <div className="between">
              <button onClick={() => choose({ kind: rule.again ? 'Stop reinvesting' : 'Reinvest', rule })}>
                {rule.again ? a('stopAgain') : l('Reinvest returns')}
              </button>
              <button onClick={() => choose({ kind: 'Stop rule', rule })}>{a('stop')}</button>
            </div>
          </details>
        ))}
      {action && (
        <Confirm
          data={data}
          action={action}
          close={() => {
            choose(undefined)
            changed()
          }}
        />
      )}
    </>
  )
}
function NewRule({ data, choose, market }: { market?: MarketChoice; data: Data; choose: (a: Action) => void }) {
  const locale=useContext(DisplayLanguage)
  const l=ruleText(locale)
  const a=useAdvancedText()
  const tx=useTransactionText()
  const m=marketText(locale)
  const options = pairs.filter((p) => p.coin === data.coin)
  const [pair, set] = useState(market?.pair ?? options[0]),
    [fields, update] = useState(['', '', '', '45']),
    [custom, change] = useState(''),
    [shorter, shorten] = useState(''),
    [continuous, repeat] = useState(false)
  const [cap, min, rate, ltv] = fields
  const [expanded, expand] = useState(false)
  const local = useAccess(pair, !market && expanded ? data.account : undefined)
  const until = market?.date ?? custom
  const term = lendingWindow(continuous, until, shorter, Number(data.timestamp) * 1000)
  const room = ruleCapacity(data.rules, data.timestamp, data.slotLimits, term?.until)
  const full = data.rules.filter((r) => symbol(r.collateralAsset) === pair.pledge).length >= 8
  const limit = data.limits[assets[pair.pledge].toLowerCase()]
  const line = data.lines[assets[pair.pledge].toLowerCase()]
  const plan = term && {
    ...term,
    pair,
    cap: parse(cap),
    min: parse(min),
    rate: Number(parse(rate, 2)),
    ltv: Number(parse(ltv, 2)),
  }
  return (
    <details className="match" onToggle={(e) => expand(e.currentTarget.open)} open={market && !full}>
      <summary>{l('New Auto-lend rule')}</summary>
      <p>
        {l('Use a priced collateral asset. The loan to value limit caps how much someone can borrow against their collateral. A lower percentage requires more collateral.')}
      </p>
      {!market && (
        <label>
          {tx('Collateral')}{' '}
          <select value={pair.id} onChange={(e) => set(options.find((p) => p.id === e.target.value)!)}>
            {options.map((p) => (
              <option key={p.id} value={p.id}>
                {p.pledge}
              </option>
            ))}
          </select>
        </label>
      )}
      {!market && expanded && <PairAccess key={pair.id} state={local} account={data.account} />}
      {full && <p role="alert">{l('All eight rules are in use for this pair. Manage your existing rules below.')}</p>}
      {!continuous && (
        <>
          <EndDate label={tx('Due date')} date={until} setDate={market?.setDate ?? change} />
          {term && (
            <div className="fundingWindow ruleWindow">
              <dl>
                <dt>{m('loan')}</dt>
                <dd>{durationLabel(locale, term.days)}</dd>
                <dt>{m('lastStart')}</dt>
                <dd><bdi dir="ltr">{utcStamp(Number(term.until) - 86400)}</bdi></dd>
              </dl>
              <small>{m('ruleWindow')}</small>
            </div>
          )}
        </>
      )}
      {room.full ? (
        <p role="alert">{l('Rule limit reached')} · {data.coin}</p>
      ) : room.dates.length > 0 && !continuous ? (
        <div className="section">
          <p role="status">
            {data.coin} · {m('sharedDates')}
            {room.datesFull && <> · {l('End date limit across pairs')} · {String(data.slotLimits?.[1])}.{' '}
              {l('Choose an existing UTC date or use No end date if you want ongoing lending.')}</>}
          </p>
          <div className="networks">
            {room.dates.map((date) => (
              <button key={date} aria-pressed={date === until} onClick={() => (market?.setDate ?? change)(date)}>
                {date}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <details className="ruleOptions">
        <summary>{m('options')} · {continuous ? a('noEnd') : l('End by date')}</summary>
        <label className="check">
          <input type="checkbox" checked={continuous} onChange={event => {
            repeat(event.target.checked)
            shorten('')
          }} />
          <span>{a('noEnd')}</span>
        </label>
        <label>
          {continuous ? l('Longest loan (days)') : l('Optional shorter limit (days)')}
          <span className="input">
            <input
              inputMode="numeric"
              placeholder={continuous ? '1–365' : l('Use full window')}
              value={shorter}
              onChange={(e) => shorten(e.target.value)}
            />
          </span>
        </label>
        <Slider
          label={l('Loan length')}
          unit="days"
          max={BigInt(continuous ? 365 : termDays(until, Number(data.timestamp) * 1000) || 0)}
          value={shorter}
          set={shorten}
        />
        {shorter && !term && (
          <p role="alert">{continuous ? l('Choose 1–365 whole days.') : l('Use whole days within the selected window.')}</p>
        )}
      </details>
      {continuous && <p className="notice">
        {l('Keep matching until you stop the rule. Eligible returns can be lent again automatically. You can take back only unlent funds.')}
      </p>}
      <p>
        {data.stops[assets[pair.pledge].toLowerCase()] ??
          (limit
            ? l('Current opening limit')+' · '+pct(limit)
            : l('Opening limit unavailable for this collateral.'))}
      </p>
      <div className="funds">
        {['Maximum lent at once', 'Minimum per loan', 'Minimum APR (%)', 'Maximum loan to value (%)'].map(
          (title, i) => (
            <div key={l(title)}>
              <label>
                {l(title)}
                <span className="input">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={fields[i]}
                    onChange={(e) => update(fields.map((v, k) => (k === i ? e.target.value : v)))}
                  />
                </span>
              </label>
              {i === 3 && line && limit ? (<>
                <LtvChoices upper={limit} value={Number(parse(ltv, 2))} change={v => update([cap, min, rate, (v / 100).toFixed(2)])} />
                <RiskRange line={line} upper={limit} value={Number(parse(ltv,2)) || undefined} change={v=>update([cap,min,rate,(v/100).toFixed(2)])} />
                <small>{l('Changes only the maximum LTV. Health uses the current liquidation threshold. Each fill can differ.')}</small>
              </>) : (i >= 2 || data.minimum !== undefined) && (
                <Slider
                  label={l(['Unlent balance', 'Loan cap', 'APR', 'Loan to value'][i])}
                  max={[data.available, parse(cap), 10000n, BigInt(limit || 0)][i]}
                  min={i < 2 ? data.minimum || 1n : 1n}
                  unit={i >= 2 ? '%' : 'tokens'}
                  value={fields[i]}
                  set={(s) => update(fields.map((v, k) => (k === i ? s : v)))}
                />
              )}
            </div>
          ),
        )}
      </div>
      <p>
        {data.minimum === undefined ? (
          <span role="alert">{l('Minimum loan size unavailable. Refresh before creating a rule.')} </span>
        ) : data.minimum === 0n ? (
          l('No protocol minimum.')
        ) : (
          <>
            {l('Current minimum per loan')} · {exact(data.minimum)} {data.coin}.{' '}
          </>
        )}{' '}
        {l('Set a minimum below your cap to allow smaller loans. Borrowers can repay in parts. Interest can cover the full term or only the time borrowed.')}
      </p>
      <button
        disabled={
          !(market?.ready ?? local.ready) ||
          full ||
          room.blocked ||
          !limit ||
          !data.enabled ||
          !plan ||
          !plan.min ||
          data.minimum === undefined ||
          plan.min < data.minimum ||
          plan.min > plan.cap ||
          !plan.rate ||
          plan.rate > 10000 ||
          plan.ltv > limit ||
          !plan.days ||
          !plan.ltv
        }
        onClick={() => plan && choose({ kind: 'Create rule', plan })}
      >
        {l('Review rule')}
      </button>
    </details>
  )
}
export function Confirm({ data, action, close, homeMinimum, offerReinvest }: { offerReinvest?: boolean; homeMinimum?: bigint; data: Data; action: Action; close: () => void }) {
  const locale=useContext(DisplayLanguage)
  const l=ruleText(locale)
  const a = useAdvancedText()
  const actionName = {
    'Add funds': a('add'), 'Take back': a('take'), 'Create rule': a('create'),
    'Stop rule': a('stop'), Reinvest: a('again'), 'Stop reinvesting': a('stopAgain'),
  }[action.kind]
  const txText = useTransactionText()
  const [acceptShort,confirmShort] = useState(false)
  const [preview, set] = useState<Awaited<ReturnType<typeof previewAuto>>>(),
    [message, status] = useState(''),
    [busy, wait] = useState(false),
    [hash, track] = useState<Hex>(),
    [agree, accept] = useState(false),
    [ack, check] = useState(false),
    [recycle, consent] = useState(false)
  const [receipts, record] = useState<{hash: Hex; reset: boolean}[]>([])
  const [nextRule, reviewRule] = useState<Awaited<ReturnType<typeof createdRule>>>()
  const [lookupFailed, failed] = useState(false)
  const reset = preview?.approval === 0n
  const p = 'plan' in action ? action.plan : undefined
  async function run() {
    if (busy || hash) return
    wait(true)
    status('Checking on ' + network.name + '…')
    let sent = false
    try {
      if (!preview) {
        confirmShort(false)
        set(await previewAuto(data, action))
        status('')
      } else {
        let submitted: Hex | undefined
        const outcome = await sendAuto(data, action, preview, (s, h) => {
          status(s)
          if (h) {
            submitted = h
            sent = true
            track(h)
          }
        })
        status(outcome)
        if (submitted && action.kind === 'Add funds' && (outcome === resetConfirmed || outcome === approved)) {
          const receipt = { hash: submitted, reset }
          record(list => [...list, receipt])
          set(undefined)
          accept(false)
          check(false)
          confirmShort(false)
          const next = await previewAuto(data, action)
          if (next.existing !== preview.approval) throw Error('Approval changed. Review again.')
          set(next)
          track(undefined)
          status('')
        }
      }
    } catch (e) {
      const reason = refusal(e)
      set(undefined)
      accept(false)
      check(false)
      consent(false)
      status(
        sent
          ? 'Check the receipt before trying again.'
          : reason ? reason : e instanceof Error && e.constructor === Error
            ? e.message
            : 'Could not verify this action. Check terms, token balance, approvals, slot limits and minimum fill.',
      )
    } finally {
      wait(false)
    }
  }
  if (nextRule) return <Confirm data={nextRule.data} action={{kind:'Reinvest', rule:nextRule.rule}} close={close} />
  return (
    <Dialog topic="lending/auto-lend" title={actionName + ' · ' + data.coin} close={busy ? undefined : close}>
      {!hash && (
        <>
          <Stops data={data} />
          {'amount' in action && (
            <p>
              {exact(action.amount)} {data.coin} ·{' '}
              {action.kind === 'Take back'
                ? a('unlent')
                : a('addRule')}
            </p>
          )}
          {'rule' in action && (
            <>
              <RuleTerms r={action.rule}/>
              <p>
                {action.kind === 'Stop rule'
                  ? a('stopRule')
                  : action.kind === 'Reinvest'
                    ? a('recommit') + ' ' + fundingWords[locale][8]
                    : a('manual')}
              </p>
            </>
          )}
          {homeMinimum !== undefined && action.kind === 'Add funds' && (
            <p>{l('Minimum per loan')} · {exact(homeMinimum)} {data.coin}. {marketText(locale)('ruleWindow')}</p>
          )}
          {p && (
            <>
              <p>
                {l('Maximum lent at once')} · {exact(p.cap)} {data.coin} · {l('Minimum per loan')} · {exact(p.min)} {data.coin} · {txText('Collateral')} · {p.pair.pledge}
              </p>
              {homeMinimum !== undefined && <p>{ruleReuse(locale)}</p>}
              <p>
                {a('autoLimits',{rate:pct(p.rate),ltv:pct(p.ltv),days:p.days})} ·{' '}
                {p.continuous ? a('noEnd') : a('end')+' '+new Date(Number(p.until) * 1000).toUTCString()}
              </p>
              <p>
                {homeMinimum !== undefined && marketText(locale)('ruleWindow') + ' '}
                {a('autoRule')} {a(p.continuous ? 'continuous' : 'noReinvest')}
                {offerReinvest && ' ' + fundingWords[locale][7]}
              </p>
            </>
          )}
          {preview?.tokenWarning && <p role="alert">{l('Token risks')} · {preview.tokenWarning}</p>}
          {preview?.gate === false && <GateNotice />}
          {preview?.fee !== undefined && (
            <p>
              {a('shareNow',{rate:pct(Number(preview.fee))})}
            </p>
          )}
          {preview?.payable !== undefined && <p>{txText('Payable now')} · {exact(preview.payable)} {data.coin}</p>}
          {preview?.minimum !== undefined && <label className="check risk">
            <input type="checkbox" checked={acceptShort} disabled={busy} onChange={e=>confirmShort(e.target.checked)}/>
            {txText('This token deducts a transfer fee. I accept this minimum')} · {exact(preview.minimum)} {data.coin}
          </label>}
          {preview?.queued && <p className="destination">{txText('Release requires the full amount to arrive. A token that deducts a transfer fee can block release.')}</p>}
          {preview?.route && <p className="destination">{l('Expected route')} · {preview.route}</p>}
          {action.kind === 'Add funds' && <p>{l('Adding funds requires a vault signature. Token approval alone does not add funds.')} {l('Each rule’s Reinvest setting controls whether returned funds can be lent again. Adding funds does not change that setting.')}</p>}
          {reset && preview ? (
            <section className="approvalReset">
              <strong>Vaipakam · {network.name}</strong>
              <bdi>{diamond}</bdi>
              <div>{a('resetAmount', {amount: exact(preview.existing) + ' ' + data.coin})}</div>
              <div>{a('walletCap')} · <bdi>{exact(preview.debit)} {data.coin}</bdi></div>
            </section>
          ) : preview && action.kind === 'Add funds' && preview.debit === 0n && preview.existing > 0n ? (
            <section className="approvalReset retainedApproval">
              <strong>Vaipakam · {network.name}</strong>
              <bdi>{diamond}</bdi>
              <div>{vaultCoverage(locale)}</div>
              <div>{a('walletCap')} · <bdi>{exact(preview.existing < action.amount ? preview.existing : action.amount)} {data.coin}</bdi></div>
            </section>
          ) : preview && action.kind === 'Add funds' && (
            <p>
              {a('walletCap')} · {exact(preview.debit)} {data.coin}.{' '}
              {preview.token
                ? a('approveOnly')
                : ''}
            </p>
          )}
          {preview && (
            <>
              {p?.continuous && (
                <label className="check">
                  <input type="checkbox" checked={recycle} onChange={(e) => consent(e.target.checked)} />{a('reinvest')}
                </label>
              )}
              {preview.warning && (
                <label className="check">
                  <input type="checkbox" checked={ack} onChange={(e) => check(e.target.checked)} />
                  {preview.warning} {a('rate')}
                </label>
              )}
              <label className="check">
                <input type="checkbox" checked={agree} onChange={(e) => accept(e.target.checked)} />{a('lateRisk')}
              </label>
            </>
          )}
          <button
            className="primary"
            disabled={busy || (!!preview && ((preview.minimum !== undefined && !acceptShort) || !agree || (!!preview.warning && !ack) || (!!p?.continuous && !recycle)))}
            onClick={run}
          >
            {!preview
              ? a('check')
              : reset
                ? txText('Reset token allowance to zero')
                : preview.token
                ? a('approveAmount')
                : txText('Confirm') + ' ' + (actionName === action.kind ? actionName.toLowerCase() : actionName)}
          </button>
        </>
      )}
      {receipts.map(r => r.hash !== hash && (
        <p key={r.hash} className="approvalReceipt">
          {r.reset ? l('Approval reset confirmed.') : l('Wallet approval confirmed.')}{' '}
          <a href={explorer + '/tx/' + r.hash} target="_blank" rel="noreferrer">{txText('View receipt')}</a>
        </p>
      ))}
      <p className="destination" role="status">
        <Notice text={txText(message)}/>
      </p>
      {offerReinvest && p && hash && message === autoConfirmed && (
        <>
          <p>{a('noReinvest')}</p>
          {lookupFailed ? <p role="alert">{l('Rules unavailable. Check your network.')}</p> :
            <button className="primary" disabled={busy} onClick={async () => {
              if (busy || preview?.createdSlot === undefined) return
              wait(true)
              try { reviewRule(await createdRule(data, p, preview.createdSlot, hash)) }
              catch { failed(true) }
              finally { wait(false) }
            }}>{l('Reinvest returns')} →</button>}
        </>
      )}
      {homeMinimum !== undefined && p && hash && !busy && message === autoConfirmed && (
        <a className="ruleManagement" href="#/portfolio/auto" onClick={close}>{l('See all shared rules')} →</a>
      )}
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          {txText('View receipt')}
        </a>
      )}
    </Dialog>
  )
}
