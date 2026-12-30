import { useState, useEffect, useContext } from 'react'
import type { Address } from 'viem'
import { homeBalance, type Action } from './automatic.ts'
import { Confirm } from './Auto.tsx'
import { useWalletProvider } from './walletContext.ts'
import { assets, exact, parse, pct, type Pair } from './model.ts'
import { useAdvancedText } from './transactionContext.ts'
import { ruleText } from './ruleCopy.ts'
import { DisplayLanguage } from './displayContext.ts'
import { marketText } from './help/marketText.ts'
import { Help } from './help/Guide.tsx'
import { LtvChoices } from './LtvChoices.tsx'
import { suggestedFill } from './orderBook.ts'
import { ruleCapacity } from './planning.ts'
import { homeRule } from './homeRule.ts'
import { utcStamp } from './datedOrder.ts'

type Draft = { account: Address; pair: Pair; date: string; time: number; cap: bigint; rate: number }
export default function HomeAuto({ account, pair, date, time, cap, rate }: Draft) {
  const provider = useWalletProvider()
  const locale = useContext(DisplayLanguage)
  const l = ruleText(locale),
    a = useAdvancedText(),
    m = marketText(locale)
  const [data, set] = useState<Awaited<ReturnType<typeof homeBalance>>>(),
    [attempt, retry] = useState(0),
    [failed, fail] = useState(false)
  const [target, select] = useState<number>(),
    [minimum, edit] = useState<string>()
  const [action, choose] = useState<Action>()
  const refresh = () => {
    set(undefined)
    fail(false)
    retry((v) => v + 1)
  }
  const coin = pair.coin
  useEffect(() => {
    let active = true
    set(undefined)
    fail(!provider)
    if (provider)
      homeBalance({ account, provider, coin }).then(
        (d) => {
          if (active) set(d)
        },
        () => {
          if (active) fail(true)
        },
      )
    return () => {
      active = false
    }
  }, [account, provider, coin, attempt])
  if (failed)
    return (
      <p role="alert">
        {l('Rules unavailable. Check your network.')} <button onClick={refresh}>{l('Recheck rules')}</button>
      </p>
    )
  if (!data || data.account !== account || data.provider !== provider || data.coin !== coin)
    return <small role="status">{l('Reading your lending balance…')}</small>
  const stamp = (
    <small>
      {l('As of')} {new Date(Number(data.timestamp) * 1000).toLocaleString(locale)}
    </small>
  )
  // Expire the displayed quote without interrupting an open wallet review.
  const expired = () => Math.abs(Date.now() - data.observed) >= 120_000
  if (!action && expired())
    return (
      <div className="quickHead" role="status">
        {stamp}
        <button onClick={refresh}>{l('Recheck rules')}</button>
      </div>
    )
  const other = assets[pair.pledge].toLowerCase()
  const limit = data.limits[other]
  const min =
    minimum !== undefined ? parse(minimum) : data.minimum === undefined ? 0n : suggestedFill(cap, data.minimum)
  const plan = homeRule(
    pair,
    date,
    Math.max(time, Number(data.timestamp) * 1000),
    cap,
    min,
    rate,
    target ?? 0,
    limit,
    data.minimum,
    data.wait,
  )
  const room = ruleCapacity(data.rules, data.timestamp, data.slotLimits, plan?.until)
  const rules = data.rules.filter((r) => r.collateralAsset.toLowerCase() === other)
  const duplicate =
    plan &&
    rules.some(
      (r) =>
        r.lendUntil === plan.until &&
        r.minRateBps === BigInt(rate) &&
        r.maxExposure === cap &&
        r.minFillAmount === min &&
        r.maxInitLtvBps === target &&
        r.maxDurationDays === plan.days,
    )
  const gap = cap - data.available
  const stop = !data.enabled
    ? l('Automatic matching unavailable.')
    : data.stops[other] ||
      (!limit
        ? l('Opening limit unavailable for this collateral.')
        : data.minimum === undefined
          ? l('Minimum loan size unavailable. Refresh before creating a rule.')
          : rules.length >= 8
            ? l('All eight rules are in use for this pair. Manage your existing rules below.')
            : room.full
              ? l('Rule limit reached')
              : room.blocked
                ? l('End date limit across pairs')
                : !min || min > cap || min < data.minimum
                  ? m('invalidMin')
                  : target && !plan
                    ? l('Use whole days within the selected window.')
                    : undefined)
  return (
    <>
      <div className="quickHead">
        <span>
          {l('Unlent balance')} ·{' '}
          <b>
            {exact(data.available)} {coin}
          </b>
          <br />
          {stamp}
        </span>
        <button disabled={!!action} onClick={refresh}>
          {l('Recheck rules')}
        </button>
      </div>
      {data.rules.length > 0 && (
        <small>
          {l('Rules using your lending balance')} · {data.rules.length}.{' '}
          <a href="#/portfolio/auto">{l('See all shared rules')}</a>
        </small>
      )}
      {!!limit && <LtvChoices upper={limit} value={target} change={select} />}
      <label>
        {l('Minimum per loan')}
        <span className="input">
          <input
            inputMode="decimal"
            value={minimum ?? (min ? exact(min) : '')}
            onChange={(e) => edit(e.target.value)}
          />
          {coin}
        </span>
      </label>
      <small>
        {l(
          'Set a minimum below your cap to allow smaller loans. Borrowers can repay in parts. Interest can cover the full term or only the time borrowed.',
        )}
      </small>
      {stop && <p role="alert">{stop}</p>}
      {plan && (
        <small>
          {a('autoLimits', { rate: pct(rate), ltv: pct(plan.ltv), days: plan.days })}
          <br />
          {m('lastStart')} · {utcStamp(Number(plan.until) - 86400)}
        </small>
      )}
      {gap > 0n && (
        <small>
          <span>{a('addRule')}</span> <Help topic="lending/auto-lend" />
        </small>
      )}
      {duplicate ? (
        <a href="#/portfolio/auto">{l('See all shared rules')} →</a>
      ) : (
        <button
          className="primary"
          disabled={!!stop || !plan || !!action}
          onClick={() => {
            if (expired()) return refresh()
            if (plan) choose(gap > 0n ? { kind: 'Add funds', amount: gap } : { kind: 'Create rule', plan })
          }}
        >
          {gap > 0n ? a('add') + ' · ' + exact(gap) + ' ' + coin : l('Review rule')}
        </button>
      )}
      {action && (
        <Confirm
          data={data}
          action={action}
          close={() => {
            choose(undefined)
            refresh()
          }}
        />
      )}
    </>
  )
}
