import { useAdvancedText, useTransactionText } from './transactionContext.ts'
import { knownZero } from './accountFilters.ts'
import { FundFlow } from './FundFlow.tsx'
import { Help } from './help/Guide.tsx'
import {network} from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { totals } from './claimPlan.ts'
import type { Holding } from './protocol.ts'
import { localTime } from './waitTime.ts'
import { Slider } from './Slider.tsx'
import { useEffect, useState } from 'react'
import { Wallet, ArrowUpRight } from 'lucide-react'
import type { Address, Hex } from 'viem'
import { balances, estimate, move, type Funds } from './funds.ts'
import { exact, parse, compactBalance } from './model.ts'
import { explorer } from './protocol.ts'
import { Dialog, Token } from './ui.tsx'

export function Balances({
  account,
  refresh,
  changed,
  loans,
}: {
  loans?: Holding[]
  account: Address
  refresh: string
  changed: () => void
}) {
  const [hideEmpty, hide] = useState(false)
  const selectedProvider = useWalletProvider()
  const positions = loans?.filter((l) => l.status === 1 && l.pending !== false)
  const unclaimed = positions?.every((l) => l.credits !== undefined)
    ? totals(positions.flatMap((l) => l.credits!))
    : undefined
  const [precise, toggle] = useState(false)
  const format = precise ? exact : compactBalance
  const [data, set] = useState<Awaited<ReturnType<typeof balances>>>(),
    [error, fail] = useState(false),
    [choice, choose] = useState<Funds>()
  useEffect(() => {
    let live = true
    set(undefined)
    fail(false)
    balances(account, selectedProvider!)
      .then((v) => {
        if (live) set(v)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [account, refresh, selectedProvider])
  return (
    <>
      <div className="between section">
        <h2 id="vault-funds" tabIndex={-1}>
          <Wallet /> Your funds<Help topic="portfolio/vault"/>
        </h2>
        <button aria-pressed={precise} onClick={() => toggle(!precise)}>
          {precise ? 'Short amounts' : 'Exact amounts'}
        </button>
      </div>
      <p>
        Your vault and wallet are separate. A withdrawal request can be delayed. Claim estimates can overlap
        funds already in your vault.
      </p>
      {error ? (
        <p role="alert">Could not read balances. Check {network.name} and refresh.</p>
      ) : !data ? (
        <p role="status">Refreshing balances and pending payouts…</p>
      ) : (
        <>
          <small role="status">
            As of {new Date(Number(data.timestamp) * 1000).toLocaleString()} · Refresh portfolio for current balances
            and release times.
          </small>
          <label className="assetToggle"><input type="checkbox" checked={hideEmpty} onChange={e=>hide(e.target.checked)}/> Hide zero balances</label>
          <section className="funds">
            {data.tokens.filter(t => !hideEmpty || !knownZero(t, unclaimed)).map(({ coin, wallet, free, reserved }) => (
              <article className="panel pad" key={coin}>
                <div className="between">
                  <strong>
                    <Token coin={coin} /> {coin}
                  </strong>
                  <button
                    className={free ? 'primary' : ''}
                    disabled={!free}
                    onClick={() => choose({ account, provider: data.provider, coin, amount: free })}
                  >
                    Withdraw <ArrowUpRight />
                  </button>
                </div>
                <dl>
                  <div>
                    <dt>Vault total<Help topic="portfolio/balances"/></dt>
                    <dd>{reserved === undefined ? 'Unavailable' : format(free + reserved)}</dd>
                  </div>
                  <div>
                    <dt>Available for withdrawal</dt>
                    <dd>{format(free)}</dd>
                  </div>
                  <div>
                    <dt>Unavailable for withdrawal</dt>
                    <dd>{reserved === undefined ? 'Unavailable' : format(reserved)}</dd>
                  </div>
                  <div>
                    <dt>In wallet</dt>
                    <dd>{format(wallet)}</dd>
                  </div>
                </dl>
                <div className="claimEstimate">
                  <span>Unclaimed · repaid loans<Help topic="portfolio/claims"/></span>
                  <b>{unclaimed ? format(unclaimed.find(t => t.coin === coin)?.amount ?? 0n) : 'Unavailable'}</b>
                  <small>Estimate only. May include vault funds shown above. Do not add to the vault total.</small>
                </div>
              </article>
            ))}
            {hideEmpty && <p className="empty noAssets">No nonzero balances.</p>}
          </section>
          {!!(data.queue.length + data.other) && (
            <>
              <h2 className="section">Pending payouts<Help topic="settings/withdrawals"/></h2>
              <section className="panel">
                {data.queue.map((row) => (
                  <div key={String(row.id)} className="between pad">
                    <strong>
                      #{String(row.id)} · {exact(row.amount)} {row.coin}
                    </strong>
                    <span>Earliest release · {localTime(row.releaseAt)}</span>
                    <button
                      disabled={row.releaseAt > data.timestamp}
                      onClick={() => choose({ ...row, account, provider: data.provider })}
                    >
                      Review release
                    </button>
                  </div>
                ))}
                {!!data.other && (
                  <p className="pad">{data.other} other payouts use unsupported assets or destinations.</p>
                )}
              </section>
            </>
          )}
        </>
      )}
      {choice && (
        <Transfer
          funds={choice}
          close={() => {
            choose(undefined)
            changed()
          }}
        />
      )}
    </>
  )
}
export function Transfer({ funds, close, preview }: { funds: Funds; close: () => void; preview?: bigint }) {
  const a = useAdvancedText()
  const txText = useTransactionText()
  const { account, coin, id, amount: max } = funds,
    release = id !== undefined
  const [input, set] = useState(release || preview !== undefined ? exact(max) : ''),
    [acceptShort,confirmShort] = useState(false),
    [expected, review] = useState<bigint | undefined>(preview),
    [busy, wait] = useState(false),
    [msg, status] = useState(''),
    [hash, track] = useState<Hex>()
  const amount = parse(input),
    invalid = !amount || amount > max
  const short = !release && expected !== undefined && expected > 0n && expected < amount
  async function run() {
    if (invalid || busy || hash || (short && !acceptShort)) return
    wait(true)
    status('Checking availability…')
    let submitted = false
    try {
      if (expected === undefined) {
        confirmShort(false)
        review(await estimate({ ...funds, amount }))
        status('')
      } else {
        status(
          await move({ ...funds, amount }, expected, (message, h) => {
            status(message)
            if (h) {
              submitted = true
              track(h)
            }
          }),
        )
      }
    } catch {
      review(undefined)
      status(
        submitted
          ? 'Confirmation unavailable. Check the receipt before trying again.'
          : 'Unable to continue. Check your wallet, balance, network and any payout restrictions or required signatures.',
      )
    } finally {
      wait(false)
    }
  }
  return (
    <Dialog topic="settings/withdrawals" title={a(release ? 'releaseAction' : 'withdraw') + ' ' + coin} close={busy ? undefined : close}>
      {!hash && (
        <>
          {expected === undefined && !release ? (
            <>
              <p>
                {preview === undefined ? 'Available' : 'From this claim'} · {exact(max)} {coin}
              </p>
              <label htmlFor="withdraw">Amount to withdraw</label>
              <div className="input">
                <input
                  id="withdraw"
                  inputMode="decimal"
                  value={input}
                  disabled={busy}
                  placeholder="0.00"
                  onChange={(e) => {
                    set(e.target.value)
                    status('')
                  }}
                />
                <button disabled={busy} onClick={() => set(exact(max))}>
                  Max
                </button>
              </div>
              <Slider
                label={coin + ' available'}
                value={input}
                set={(v) => {
                  set(v)
                  status('')
                }}
                max={max}
                disabled={busy}
              />
              {input && invalid && (
                <p role="alert">Enter a positive amount within your available balance, up to 18 decimals.</p>
              )}
            </>
          ) : (
            <p>
              {release ? txText('Queued payout') : a('withdraw')} · {exact(amount)} {coin}
            </p>
          )}
          <p className="destination">
            {txText('Requested wallet')} · {network.name}
            <br />
            {account}
          </p>
          {!release && expected === 0n && <p className="destination">{txText('Release requires the full amount to arrive. A token that deducts a transfer fee can block release.')}</p>}
          {expected !== undefined && (
            <>
              <FundFlow amount={exact(amount)+' '+coin} from={release?'Queued payout':'Your vault'} to="Requested wallet"
                effect="Limits can delay a payout. Recovery settings can redirect it."/>
              <p>
                {expected
                  ? a('expected') + ' · ' + exact(expected) + ' ' + coin
                  : a('queue')}
              </p>
              {release && <p>{a('increase')}</p>}
              <p>
                {a('limitsNotice')}
              </p>
              <button disabled={busy} onClick={() => review(undefined)}>
                {a('back')}
              </button>{' '}
            </>
          )}
          {short && <label className="check risk">
            <input type="checkbox" checked={acceptShort} disabled={busy} onChange={e=>confirmShort(e.target.checked)}/>
            {txText('This token deducts a transfer fee. I accept this minimum')} · {exact(expected)} {coin}
          </label>}
          <button className="primary" disabled={busy || invalid || (short && !acceptShort)} onClick={run}>
            {expected === undefined ? txText('Check and review') : txText(release ? 'Confirm release' : 'Confirm withdrawal')}
          </button>
        </>
      )}
      <p className="destination" role="status">
        {txText(msg)}
      </p>
      {hash && (
        <div className="between">
          <a target="_blank" rel="noreferrer" href={explorer + '/tx/' + hash}>
            {txText('View transaction')}
          </a>
          <button disabled={busy} onClick={close}>
            Done
          </button>
        </div>
      )}
    </Dialog>
  )
}
