import { useState } from 'react'
import type { State, Change } from './automationData.ts'
import { exact, parse } from './model.ts'
import { preview } from './refill.ts'

const fields = {
  trigger: 'Refill below',
  target: 'Target reserve',
  keep: 'Keep free in vault',
  maximum: 'Maximum per refill',
  daily: 'Shared 24-hour limit',
}
const date = (seconds: bigint) => new Date(Number(seconds) * 1000).toLocaleString()

import { watchKey, watchThreshold } from './reserveWatch.ts'
import { diamond } from './protocol.ts'

export function ReserveReminder({ s }: { s: State }) {
  const key = watchKey(s.source.account, diamond, s.b)
  const [value, edit] = useState(() => exact(watchThreshold(key)))
  const [notice, show] = useState('')
  function save(amount: bigint) {
    try {
      if (amount) localStorage.setItem(key, String(amount))
      else localStorage.removeItem(key)
      show(amount ? 'Saved on this device. Check the bell after the next portfolio refresh.' : 'Reminder removed.')
      edit(exact(amount))
    } catch {
      show('Could not save this reminder on this device.')
    }
  }
  return (
    <details>
      <summary>Low reserve reminder</summary>
      <p>Watch this borrowing while connected here. No spending permission required.</p>
      <label>
        Notify below ({s.pair.pledge})<input inputMode="decimal" value={value} onChange={(e) => edit(e.target.value)} />
      </label>
      <button disabled={!parse(value)} onClick={() => save(parse(value))}>
        Save reminder
      </button>
      <button onClick={() => save(0n)}>Remove reminder</button>
      <p role="status">{notice}</p>
    </details>
  )
}

export function Refill({ s, review }: { s: State; review: (c: Change) => void }) {
  const v = s.refill,
    token = s.pair.pledge
  const [inputs, set] = useState<Record<string, string>>({})
  const [until, end] = useState('')
  if (!s.b) return <p>Set up collateral top-ups before choosing a refill rule.</p>
  if (!v) return <p>Automatic refills unavailable or unverified on this deployment. Check your reserve manually.</p>
  const shared = v.sharedDaily > 0n
  const get = (name: string) =>
    shared && name === 'daily'
      ? exact(v.sharedDaily)
      : shared && name === 'keep'
        ? exact(v.sharedKeep)
        : (inputs[name] ?? '')
  const limits = {
    trigger: parse(get('trigger')),
    target: parse(get('target')),
    keep: parse(get('keep')),
    maximum: parse(get('maximum')),
    daily: parse(get('daily')),
    expires: BigInt(Math.floor((Date.parse(until) || 0) / 1000)),
  }
  const amount = preview(limits, v, s.time, !!s.reserve?.topUpsNow.length)
  const enabled = !!v.limits.expires
  const cooling = v.next > s.time
  const describe = (l: typeof limits) =>
    'Borrowing #' +
    s.b +
    ' · ' +
    token +
    ' · Below ' +
    exact(l.trigger) +
    ', refill toward ' +
    exact(l.target) +
    '. Keep ' +
    exact(l.keep) +
    ' free. Up to ' +
    exact(l.maximum) +
    ' per refill and ' +
    exact(l.daily) +
    ' per rolling day across your borrowings in this asset. Ends ' +
    date(l.expires) +
    '.'
  return (
    <details>
      <summary>Automatic collateral reserve refill · {enabled ? (v.live ? 'Enabled' : 'Inactive') : 'Off'}</summary>
      <p>
        Spendable in vault · {exact(v.spendable)} {token}. Reserved · {exact(v.reserved)}. Refilled in 24 hours ·{' '}
        {exact(v.spent)}.
      </p>
      <p>
        Uses free vault funds only. Pending claims and wallet funds are excluded. Refilling does not add collateral to a
        loan. Price moves or outages can outrun top-ups. Executor availability is unverified.
      </p>
      {enabled ? (
        <>
          <p>{describe(v.limits)}</p>
          <p>
            Possible now · {exact(v.amount)} {token}.{v.next > s.time && ' Next check after ' + date(v.next) + '.'}{' '}
            {!v.live && 'Review expiry, protection, prices and top-up settings. Revoke before replacing this rule.'}
          </p>
          <button
            onClick={() =>
              review({
                name: 'revokeRefill',
                args: [s.b],
                label: 'Stop future automatic refills for borrowing #' + s.b + '. Existing reserves stay in place.',
              })
            }
          >
            Revoke refill
          </button>
        </>
      ) : !s.group?.instructions.topUpTriggerHf ? (
        <p>Enable top-ups first.</p>
      ) : (
        <>
          <p>
            {cooling && <>A previous refill limits spending until {date(v.next)}. </>}
            The minimum free balance and daily cap apply to all your {token} refill rules. At most one refill per
            borrowing per hour, 24 per asset per day. Revoke existing rules before changing shared limits.
          </p>
          {Object.entries(fields).map(([name, label]) => (
            <label key={name}>
              {label} ({token})
              <input
                inputMode="decimal"
                value={get(name)}
                readOnly={shared && ['keep', 'daily'].includes(name)}
                onChange={(e) => set({ ...inputs, [name]: e.target.value })}
              />
            </label>
          ))}
          <label>
            Expires (local time)
            <input type="datetime-local" value={until} onChange={(e) => end(e.target.value)} />
          </label>
          {amount !== null &&
          /^(0(\.0+)?|[0-9]+(\.[0-9]{1,18})?)$/.test(get('keep')) &&
          (limits.keep > 0n || /^0(\.0+)?$/.test(get('keep'))) ? (
            <>
              <p>
                Up to {exact(amount)} {token} under these limits. Short of target by{' '}
                {exact(limits.target > v.reserved + amount ? limits.target - v.reserved - amount : 0n)} after that
                refill.
              </p>
              <button
                disabled={s.paused !== false}
                onClick={() =>
                  review({
                    name: 'setRefill',
                    args: [s.b, limits],
                    label:
                      describe(limits) +
                      ' Up to ' +
                      exact(amount) +
                      ' from your vault if eligible. Pending top-ups use reserves first. Changes to standing instructions can deactivate this permission.',
                  })
                }
              >
                Review automatic refill
              </button>
            </>
          ) : (
            <p>
              Enter a target at least as high as the trigger, a daily limit covering one refill and a future expiry.
            </p>
          )}
        </>
      )}
    </details>
  )
}
