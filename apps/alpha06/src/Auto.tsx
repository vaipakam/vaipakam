import { refusal } from './waveRefusal.ts'
import { indexed } from './indexAgreement.ts'
import { blankRenewal, parseRenewal } from './renewal.ts'
import { Help } from './help/Guide.tsx'
import {network} from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { InstantRule } from './Instant.tsx'
import { Slider } from './Slider.tsx'
import { useEffect, useState } from 'react'
import { Repeat2 } from 'lucide-react'
import type { Address, Hex } from 'viem'
import { displayedRules, previewAuto, sendAuto, type Data, type Action, type Rule } from './automatic.ts'
import { exact, names, pairs, parse, pct, symbol, type SymbolName } from './model.ts'
import { GateNotice, Dialog, Token } from './ui.tsx'
import { EndDate, type DateChoice } from './EndDate.tsx'
import { PairAccess, useAccess } from './PairAccess.tsx'
import { lendingWindow, termDays, ruleCapacity } from './planning.ts'
import { assets, type Pair } from './model.ts'
import { observation } from './keeperScans.ts'
import { indexer } from './network.ts'
import { diamond, explorer } from './protocol.ts'
function ReturnsScan() {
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
      {network.name} · {!scan ? 'Automatic reinvestment status unavailable.'
        : scan.scanned ? 'Last scan of this network for reinvestment · ' + new Date(scan.at * 1000).toLocaleString() + '. A scan does not confirm reinvestment.'
        : 'Automatic reinvestment off at last report · ' + new Date(scan.at * 1000).toLocaleString()} {scan?.reason}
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
function terms(r: Rule) {
  return (
    <>
      <b>
        {symbol(r.collateralAsset) ?? r.collateralAsset} collateral · Rule {r.slot + 1}
      </b>
      <p>
        {pct(Number(r.minRateBps))} minimum gross APR {r.detail.linkKind ? '· Linked rate may be higher' : ''} · Up to{' '}
        {r.maxDurationDays} days · {pct(r.maxInitLtvBps)} max loan to value
      </p>
      <p>
        Minimum {exact(r.minFillAmount)} · Lent {exact(r.livePrincipal)} of {exact(r.maxExposure)} ·{' '}
        {r.acceptsProRata ? 'Pro rata allowed' : 'Full term interest'} ·{' '}
        {r.requiresKeeperAuth ? 'Authorized solvers only' : 'Open matching'}
      </p>
      <p>
        {r.lendUntil ? 'Agreed maturity by ' + new Date(Number(r.lendUntil) * 1000).toLocaleString() : 'No end date'} ·
        Reinvest {r.again ? 'on' : 'off'}
      </p>
    </>
  )
}
export function Auto({ account, refresh, changed }: { account: Address; refresh: number; changed: () => void }) {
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
            Set your limits once. Matching services can open eligible loans without another signature. Matches and
            reinvestment depend on available requests and a runner submitting transactions.
          </p>
          <div role="group" aria-label="Asset to lend" className="assetOptions">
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
  const [refresh, bump] = useState(0)
  return (
    <div className="marketAuto">
      <p>
        Let matching services lend across shorter terms without a new signature. Grace, pauses and defaults can delay
        returns.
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
  const selectedProvider = useWalletProvider()
  const [data, set] = useState<Awaited<ReturnType<typeof displayedRules>>>(),
    [attempt, retry] = useState(0),
    [failed, fail] = useState(false),
    [input, value] = useState(''),
    [limits, changeLimits] = useState(blankRenewal),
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
  if (failed) return <p role="alert">Rules unavailable. Check your network. <button onClick={() => retry(n => n + 1)}>Recheck rules</button></p>
  if (!data) return <p>Reading your lending balance…</p>
  const amount = parse(input)
  const renewal = parseRenewal(limits, Number(data.timestamp))
  return (
    <>
      <div className="section between">
        <h2>
          <Token coin={coin} /> {exact(data.available)} {coin} available to lend
          <Help topic="lending/auto-lend"/>
        </h2>
        <small>As of {new Date(Number(data.timestamp) * 1000).toLocaleString()}</small>
        <button disabled={!!action} onClick={() => retry(n => n + 1)}>
          Recheck rules
        </button>
      </div>
      <p>
        {data.rules.length} listed rules use your {coin} lending balance. Stopping one rule leaves funds available to your other rules.
      </p>
      <Stops data={data} />
      <section className="fundFlow">
        <strong>Reinvestment <Help topic="lending/reinvestment"/></strong>
        <span>Outstanding across listed rules · {exact(data.rules.reduce((n,r)=>n+r.livePrincipal,0n))} {coin}</span>
        <ReturnsScan />
        <a href="#/activity/mine">My activity · Reinvestment history →</a>
      </section>
      {!data.enabled && <p role="alert">Automatic matching unavailable. {data.master ? '' : 'Auto-lend is off.'} {data.matching ? '' : 'Partial fills are off.'}</p>}
      <fieldset className="fundFlow renewalLimits">
        <legend>Renewal when adding funds</legend>
        <p>Adding funds replaces the renewal limits for your entire {coin} lending balance. The ceiling covers funds set aside and outstanding principal. A ceiling of 0 switches off renewal. Taking funds back does not change the limits.</p>
        <label>Renewal ceiling ({coin})<input inputMode="decimal" value={limits.ceiling} onChange={e=>changeLimits({...limits,ceiling:e.target.value})}/></label>
        {limits.ceiling && !renewal && <small>Renewal requires a valid amount and a future end date for a positive ceiling.</small>}
        {parse(limits.ceiling)>0n && <>
          <label>Renew through (UTC)<input type="date" value={limits.until} onChange={e=>changeLimits({...limits,until:e.target.value})}/></label>
          <label><input type="checkbox" checked={limits.interest} onChange={e=>changeLimits({...limits,interest:e.target.checked})}/> Include returned interest</label>
        </>}
      </fieldset>
      <div className="between">
        <label>
          Amount ({coin})
          <span className="input">
            <input placeholder="0.00" inputMode="decimal" value={input} onChange={(e) => value(e.target.value)} />
            <button onClick={() => value(exact(data.available))}>All unlent</button>
          </span>
        </label>
        <button disabled={!amount || !data.enabled || !renewal} onClick={() => renewal && choose({ kind: 'Add funds', amount, renewal })}>
          Add funds
        </button>
        <button disabled={!amount || amount > data.available} onClick={() => choose({ kind: 'Take back', amount })}>
          Take back
        </button>
      </div>
      <Slider label={coin + ' unlent'} max={data.available} value={input} set={value} />
      <NewRule data={data} choose={choose} market={market} />
      {market && (
        <p>
          Rules below apply to this pair. <a href="#/portfolio/auto">See all shared rules</a>
        </p>
      )}
      {data.rules
        .filter((r) => !market || symbol(r.collateralAsset) === market.pair.pledge)
        .map((rule) => (
          <details className="match" key={rule.collateralAsset + rule.slot}>
            <summary>
              {symbol(rule.collateralAsset) ?? rule.collateralAsset} · Rule {rule.slot + 1} ·{' '}
              {pct(Number(rule.minRateBps))} floor · Reinvest {rule.again ? 'on' : 'off'}
              {data.stops[rule.collateralAsset.toLowerCase()]
                ? ' · Check exposure'
                : rule.calm === 4
                  ? ' · Waiting for prices'
                  : ''}
              {rule.lendUntil && rule.lendUntil < data.timestamp + 86400n ? ' · Closing window reached' : ''}
            </summary>
            {terms(rule)}
            <InstantRule data={data} rule={rule} changed={changed} />
            {data.stops[rule.collateralAsset.toLowerCase()] && (
              <p role="alert">{data.stops[rule.collateralAsset.toLowerCase()]}</p>
            )}
            <p>
              {rule.calm === 2
                ? 'Price check passed.'
                : rule.calm === 4
                  ? data.waits[rule.collateralAsset]
                  : rule.calm === 0
                    ? 'Price check off.'
                    : 'Price check unavailable or blocking new loans.'}
            </p>
            {(data.limits[rule.collateralAsset.toLowerCase()] ?? 0) < rule.maxInitLtvBps && (
              <p>Opening limit unavailable or below this rule. New matches may fail.</p>
            )}
            <div className="between">
              <button onClick={() => choose({ kind: rule.again ? 'Stop reinvesting' : 'Reinvest', rule })}>
                {rule.again ? 'Stop reinvesting' : 'Reinvest returns'}
              </button>
              <button onClick={() => choose({ kind: 'Stop rule', rule })}>Stop rule</button>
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
      <summary>New Auto-lend rule</summary>
      <p>
        Use a priced collateral asset. The loan to value limit caps how much someone can borrow against their
        collateral. A lower percentage requires more collateral.
      </p>
      {!market && (
        <label>
          Collateral{' '}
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
      {full && <p role="alert">All eight rules are in use for this pair. Manage your existing rules below.</p>}
      <div className="switch section">
        {[false, true].map((on) => (
          <button
            key={String(on)}
            aria-pressed={continuous === on}
            onClick={() => {
              if (on === continuous) return
              repeat(on)
              shorten('')
              if (on) (market?.setDate ?? change)('')
            }}
          >
            {on ? 'No end date' : 'End by date'}
          </button>
        ))}
      </div>
      {continuous ? (
        <p>
          Keep matching until you stop the rule. Eligible returns can be lent again automatically. You can take back
          only unlent funds.
        </p>
      ) : (
        <EndDate label="Latest agreed maturity" date={until} setDate={market?.setDate ?? change} />
      )}
      {room.full ? (
        <p role="alert">The rule limit for {data.coin} is reached. Manage your existing rules first.</p>
      ) : room.datesFull && !continuous ? (
        <div className="section">
          <p role="status">
            {data.coin} has reached its limit of {String(data.slotLimits?.[1])} end dates across all pairs.
            Choose an existing UTC date or use No end date if you want ongoing lending.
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
      <label>
        {continuous ? 'Longest loan (days)' : 'Optional shorter limit (days)'}
        <span className="input">
          <input
            inputMode="numeric"
            placeholder={continuous ? '1–365' : 'Use full window'}
            value={shorter}
            onChange={(e) => shorten(e.target.value)}
          />
        </span>
      </label>
      <Slider
        label="Loan length"
        unit="days"
        max={BigInt(continuous ? 365 : termDays(until, Number(data.timestamp) * 1000) || 0)}
        value={shorter}
        set={shorten}
      />
      {shorter && !term && (
        <p role="alert">{continuous ? 'Choose 1–365 whole days.' : 'Use whole days within the selected window.'}</p>
      )}
      <p>
        {data.stops[assets[pair.pledge].toLowerCase()] ??
          (limit
            ? 'Current opening limit · ' + pct(limit) + '. Choose this or lower.'
            : 'Opening limit unavailable for this collateral.')}
      </p>
      <div className="funds">
        {['Maximum lent at once', 'Minimum per loan', 'Minimum APR (%)', 'Maximum loan to value (%)'].map(
          (title, i) => (
            <div key={title}>
              <label>
                {title}
                <span className="input">
                  <input
                    type="text"
                    inputMode="decimal"
                    value={fields[i]}
                    onChange={(e) => update(fields.map((v, k) => (k === i ? e.target.value : v)))}
                  />
                </span>
              </label>
              {(i >= 2 || data.minimum !== undefined) && (
                <Slider
                  label={['Unlent balance', 'Loan cap', 'APR', 'Loan to value'][i]}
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
          <span role="alert">Minimum loan size unavailable. Refresh before creating a rule. </span>
        ) : data.minimum === 0n ? (
          'No protocol minimum. '
        ) : (
          <>
            Current minimum per loan · {exact(data.minimum)} {data.coin}.{' '}
          </>
        )}{' '}
        Set a minimum below your cap to allow smaller loans. Borrowers can repay in parts. Interest can cover the full
        term or only the time borrowed.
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
        Review rule
      </button>
    </details>
  )
}
function Confirm({ data, action, close }: { data: Data; action: Action; close: () => void }) {
  const [preview, set] = useState<Awaited<ReturnType<typeof previewAuto>>>(),
    [message, status] = useState(''),
    [busy, wait] = useState(false),
    [hash, track] = useState<Hex>(),
    [agree, accept] = useState(false),
    [ack, check] = useState(false),
    [recycle, consent] = useState(false)
  const p = 'plan' in action ? action.plan : undefined
  async function run() {
    if (busy || hash) return
    wait(true)
    status('Checking on ' + network.name + '…')
    let sent = false
    try {
      if (!preview) {
        set(await previewAuto(data, action))
        status('')
      } else
        status(
          await sendAuto(data, action, preview, (s, h) => {
            status(s)
            if (h) {
              sent = true
              track(h)
            }
          }),
        )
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
  return (
    <Dialog topic="lending/auto-lend" title={action.kind + ' · ' + data.coin} close={busy ? undefined : close}>
      {!hash && (
        <>
          <Stops data={data} />
          {'amount' in action && (
            <p>
              {exact(action.amount)} {data.coin} ·{' '}
              {action.kind === 'Take back'
                ? 'Take out unlent funds. Check wallet, vault and pending payouts after confirmation. Recovery rules can redirect payments.'
                : 'Use eligible vault funds first and wallet funds for the rest. Every active rule on this asset can use these funds.'}
            </p>
          )}
          {'rule' in action && (
            <>
              {terms(action.rule)}
              <p>
                {action.kind === 'Stop rule'
                  ? 'Ends matching for this rule and removes its settings. Existing loans continue.'
                  : action.kind === 'Reinvest'
                    ? 'Anyone can return eligible repayments to your lending balance for new loans.'
                    : 'Only you may recommit returns. The rule can still lend available funds.'}
              </p>
            </>
          )}
          {p && (
            <>
              <p>
                Lend up to {exact(p.cap)} {data.coin} · At least {exact(p.min)} per loan · {p.pair.pledge} collateral
              </p>
              <p>
                {pct(p.rate)} minimum gross APR · {pct(p.ltv)} max loan to value · Up to {p.days} days per loan ·{' '}
                {p.continuous ? 'No end date' : 'Agreed maturity by ' + new Date(Number(p.until) * 1000).toUTCString()}
              </p>
              <p>
                Anyone can match this rule against your lending balance after the waiting period. Allows full-term and
                pro-rata interest and partial repayment.{' '}
                {p.continuous
                  ? 'Reinvestment starts on. You can turn it off separately. Stopping the rule leaves existing loans in place.'
                  : 'Reinvestment starts off. Turn it on separately.'}
              </p>
            </>
          )}
          {preview?.tokenWarning && <p role="alert">Token risks · {preview.tokenWarning}</p>}
          {preview?.gate === false && <GateNotice />}
          {preview?.fee !== undefined && (
            <p>
              Current protocol share · {pct(Number(preview.fee))} of interest. Each loan uses the fee in effect when it
              opens. Your net return can be lower than the gross APR.
            </p>
          )}
          {preview?.route && <p className="destination">Expected route · {preview.route}</p>}
          {action.kind === 'Add funds' && <p>Vault signature for the entire {data.coin} lending balance · {action.renewal.ceiling ? 'Renew up to '+exact(action.renewal.ceiling)+' '+data.coin+' through '+new Date(Number(action.renewal.until)*1000).toUTCString()+(action.renewal.interest?' including interest':' excluding interest') : 'Renewal off'}. Replaces previous limits.</p>}
          {preview && action.kind === 'Add funds' && (
            <p>
              Wallet contribution up to {exact(preview.debit)} {data.coin}.{' '}
              {preview.token
                ? 'This step only approves the wallet amount. Adding funds needs a second review. Reset unused approvals after any change.'
                : ''}
            </p>
          )}
          {preview && (
            <>
              {p?.continuous && (
                <label className="check">
                  <input type="checkbox" checked={recycle} onChange={(e) => consent(e.target.checked)} />I allow ongoing
                  matching and reinvestment of eligible returns into my lending balance.
                </label>
              )}
              {preview.warning && (
                <label className="check">
                  <input type="checkbox" checked={ack} onChange={(e) => check(e.target.checked)} />
                  {preview.warning} I accept this rate.
                </label>
              )}
              <label className="check">
                <input type="checkbox" checked={agree} onChange={(e) => accept(e.target.checked)} />I accept these terms
                and risks. Loans can run late, collateral can lose value and I can lose funds.
              </label>
            </>
          )}
          <button
            className="primary"
            disabled={busy || (!!preview && (!agree || (!!preview.warning && !ack) || (!!p?.continuous && !recycle)))}
            onClick={run}
          >
            {!preview
              ? 'Check availability'
              : preview.token
                ? 'Approve wallet amount'
                : 'Confirm ' + action.kind.toLowerCase()}
          </button>
        </>
      )}
      <p className="destination" role="status">
        {message}
      </p>
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          View receipt
        </a>
      )}
    </Dialog>
  )
}
