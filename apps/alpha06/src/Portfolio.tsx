import { Slider } from './Slider.tsx'
import { Auto } from './Auto.tsx'
import { Alerts, Insights, Health } from './Insights.tsx'
import { Balances } from './Balances.tsx'
import { useEffect, useState } from 'react'
import type { Address, Hex } from 'viem'
import { assets, type Feed, exact, parse, pct, short } from './model.ts'
import { Dialog, History, Identity, Pages } from './ui.tsx'
import {
  allowances,
  inventory,
  type HeldOffer,
  inspect,
  pay,
  resetAllowance,
  explorer,
  cancelOrder,
  type Payment,
  type Holding,
  type Progress,
} from './protocol.ts'
export function Portfolio({ feed, account, compact = false }: { compact?: boolean; feed?: Feed; account: Address }) {
  const own = (a: string) => !!a && a.toLowerCase() === account.toLowerCase()
  const loans = (feed?.loans ?? []).filter((l) =>
    [l.lender, l.borrower, l.lenderCurrentOwner, l.borrowerCurrentOwner].some(own),
  )
  const [items, update] = useState<Awaited<ReturnType<typeof inventory>>>()
  const [error, fail] = useState(false),
    [nonce, reload] = useState(0)
  useEffect(() => {
    let live = true
    let timer: number | undefined
    async function read() {
      try {
        if (!window.ethereum) throw Error()
        const next = await inventory(account, window.ethereum)
        if (live) {
          update(next)
          fail(false)
        }
      } catch {
        if (live) fail(true)
      } finally {
        if (live) timer = window.setTimeout(tick, 45000 + Math.random() * 5000)
      }
    }
    function tick() {
      if (document.hidden) timer = window.setTimeout(tick, 10000)
      else void read()
    }
    void read()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [account, nonce])
  const [target, select] = useState<Holding | HeldOffer>()
  const alerts = error ? (
    <p role="status">
      Wallet alerts unavailable. <button onClick={() => reload((x) => x + 1)}>Retry</button>
    </p>
  ) : items ? (
    <Alerts account={account} items={items} feed={feed} compact={compact} />
  ) : null
  if (compact) return alerts
  return (
    <>
      <div className="between">
        <p>{short(account)} · Base Sepolia</p>
        <button onClick={() => reload((x) => x + 1)}>Refresh portfolio</button>
      </div>
      {alerts}
      {!error && items && <Insights items={items} />}
      <Balances account={account} refresh={nonce} changed={() => reload((x) => x + 1)} />
      <Auto account={account} refresh={nonce} changed={() => reload((x) => x + 1)} />
      <Approvals account={account} />
      <div className="between section">
        <h2>Current positions</h2>
      </div>
      {error ? (
        <p role="alert">Could not verify your positions. Refresh your portfolio.</p>
      ) : !items ? (
        <p>Reading position tokens…</p>
      ) : (
        <>
          <section className="panel">
            {!items.loans.length ? (
              <p className="empty">No supported loan positions found.</p>
            ) : (
              <Pages
                rows={items.loans}
                render={(rows) =>
                  rows.map((l) => (
                    <div className="between pad" key={l.id + String(l.borrower)}>
                      <Identity pair={l.pair} /> Loan #{l.id} ·{' '}
                      {l.status === 0
                        ? 'Active'
                        : l.status === 1
                          ? 'Repaid'
                          : l.status === 4
                            ? 'Fallback pending'
                            : 'Other settlement'}
                      <Health l={l} />
                      <button onClick={() => select(l)}>Manage {l.borrower ? 'borrowing' : 'lending'}</button>
                    </div>
                  ))
                }
              />
            )}
          </section>
          <h2 className="section">Orders you hold</h2>
          <section className="panel">
            {!items.orders.length ? (
              <p className="empty">No supported open orders found.</p>
            ) : (
              <Pages
                rows={items.orders}
                render={(rows) =>
                  rows.map((o) => (
                    <div key={o.id} className="between pad">
                      <Identity pair={o.pair} />
                      <span>
                        #{o.id} · {o.lender ? 'Lend' : 'Borrow'} {exact(o.open)} {o.pair.coin}
                      </span>
                      {o.expired ? 'Expired · Cancel to release funds' : 'Unfilled balance'}
                      <button onClick={() => select(o)}>Cancel order</button>
                    </div>
                  ))
                }
              />
            )}
          </section>
        </>
      )}
      <h2 className="section">Loan history</h2>
      <section className="panel">{feed ? <History loans={loans} /> : <p>History is unavailable.</p>}</section>
      {target && (
        <Manage
          account={account}
          target={target}
          close={() => {
            select(undefined)
            reload((x) => x + 1)
          }}
        />
      )}
    </>
  )
}

function Manage({ target, account, close }: { target: Holding | HeldOffer; account: Address; close: () => void }) {
  const [part, input] = useState(''),
    [r, quote] = useState<Payment>(),
    [busy, pending] = useState(false),
    [msg, status] = useState(''),
    [hash, tx] = useState<Hex>(),
    [done, finish] = useState(false)
  const position = 'borrower' in target ? target : null
  const progress: Progress = (s, h) => {
    status(s)
    if (h) tx(h)
  }
  async function run(action: 'inspect' | 'confirm' | 'reset') {
    if (busy) return
    pending(true)
    status('Checking the chain…')
    tx(undefined)
    try {
      if (action === 'inspect' && position) {
        if (part && !parse(part)) throw Error('Invalid amount.')
        quote(await inspect(position, parse(part)))
        status('')
        return
      }
      const receipt =
        'open' in target
          ? await cancelOrder(target, account, window.ethereum!, progress)
          : action === 'reset'
            ? await resetAllowance(account, target.provider, r!.token, progress)
            : await pay(r!, progress)
      tx(receipt)
      finish(true)
      status(
        action === 'reset'
          ? 'Allowance reset. Close and reopen to continue.'
          : 'Confirmed. Close to refresh your positions and vault balances.',
      )
      if (action === 'reset') quote(undefined)
    } catch (e) {
      status(
        e instanceof Error && e.constructor === Error
          ? e.message
          : 'Unable to finish. Check receipts and allowances before retrying. The position may have changed.',
      )
    } finally {
      pending(false)
    }
  }
  return (
    <Dialog title={(position ? 'Loan #' : 'Cancel order #') + target.id} close={busy ? undefined : close}>
      {!position && 'open' in target && !done && (
        <>
          <p>
            Cancel the unfilled part of your {target.pair.id} order for {exact(target.open)} {target.pair.coin}? Any
            existing loans continue. Check your vault for released funds after cancellation.
          </p>
          <button disabled={busy} onClick={() => run('confirm')}>
            Confirm cancellation
          </button>
        </>
      )}
      {position && !done && (
        <>
          <Identity pair={position.pair} />
          {!r ? (
            <>
              {position.borrower && position.status === 0 && position.allowsPartialRepay && (
                <>
                  <label>
                    Optional principal to repay ({position.pair.coin})
                    <span className="input">
                      <input
                        inputMode="decimal"
                        disabled={busy}
                        value={part}
                        placeholder="Leave blank for full repayment"
                        onChange={(e) => input(e.target.value)}
                      />
                    </span>
                  </label>
                  <Slider
                    label="Outstanding principal"
                    value={part}
                    set={input}
                    max={position.principal}
                    disabled={busy}
                    partial
                  />
                  {part && (
                    <button disabled={busy} onClick={() => input('')}>
                      Use full repayment
                    </button>
                  )}
                </>
              )}
              <button disabled={busy} onClick={() => run('inspect')}>
                Check current position
              </button>
            </>
          ) : r.l.status === 1 ? (
            <>
              <p>
                Repaid. Claim your {position.borrower ? 'collateral' : 'payout'} into your vault. This closes your
                position and burns its token. Withdrawal is separate.
              </p>
              <button disabled={busy} onClick={() => run('confirm')}>
                Claim to vault
              </button>
            </>
          ) : (
            <>
              <p>
                Principal {exact(r.l.principal)} {position.pair.coin}
                {r.l.status === 4
                  ? ' · Fallback pending. Full repayment may stop settlement only if it confirms before the lender claim.'
                  : ' · Due ' + new Date(Number(r.maturity) * 1000).toLocaleString()}
              </p>
              <p>
                Collateral {exact(r.l.collateralAmount)} {position.pair.pledge} · {pct(Number(r.l.interestRateBps))} APR
              </p>
              <p>
                {part ? 'Partial' : 'Full'} repayment now · {exact(r.due)} {position.pair.coin}
              </p>
              {r.held && (
                <>
                  <p>
                    Payments held for you · {exact(r.held[1])} {position.pair.coin}
                  </p>
                  {r.held[1] > 0n &&
                    (r.held[3] ? (
                      <>
                        <p>Claim to your vault. The remaining loan stays open.</p>
                        <button disabled={busy} onClick={() => run('confirm')}>
                          Collect held payment
                        </button>
                      </>
                    ) : (
                      <p>This payment is currently frozen.</p>
                    ))}
                </>
              )}
              {position.borrower && (
                <>
                  <p>
                    Approve up to {exact(r.cap)} {position.pair.coin} to allow for interest during confirmation. This
                    caps the amount, not the time. Reset any unused approval afterward.
                  </p>
                  {!r.allowance ? (
                    <button className="primary" disabled={busy} onClick={() => run('confirm')}>
                      Approve and repay {part ? 'part' : 'in full'}
                    </button>
                  ) : (
                    <p>Reset the current allowance before paying.</p>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      {msg && <p role="status">{msg}</p>}
      {hash && (
        <a target="_blank" rel="noreferrer" href={explorer + '/tx/' + hash}>
          View transaction
        </a>
      )}
      {r?.p.borrower && (r.l.status === 0 || r.l.status === 4) && !busy && (
        <button onClick={() => run('reset')}>Reset {r.p.pair.coin} allowance to zero</button>
      )}
    </Dialog>
  )
}

function Approvals({ account }: { account: Address }) {
  const [rows, set] = useState<Awaited<ReturnType<typeof allowances>>>()
  const [busy, pending] = useState(false),
    [message, status] = useState(''),
    [hash, tx] = useState<Hex>()
  async function check(coin?: keyof typeof assets) {
    const provider = window.ethereum
    if (!provider || busy) return
    pending(true)
    status('Reading wallet…')
    tx(undefined)
    try {
      if (coin)
        await resetAllowance(account, provider, assets[coin], (s, h) => {
          status(s)
          if (h) tx(h)
        })
      const result = await allowances(account, provider)
      set(result)
      status(result.length ? '' : 'No remaining approvals for these three tokens.')
    } catch {
      set(undefined)
      status('Could not verify approvals. Check the network and your wallet.')
    } finally {
      pending(false)
    }
  }
  return (
    <details className="panel pad">
      <summary>Check token approvals</summary>
      <p>
        After a failed trade or a repayment, your wallet may still allow the protocol to spend tokens. Reset unused
        approvals here.
      </p>
      <button disabled={busy} onClick={() => check()}>
        Check wallet
      </button>
      {rows?.map(({ coin, amount }) => (
        <p key={coin}>
          {exact(amount)} {coin}{' '}
          <button disabled={busy} onClick={() => check(coin)}>
            Reset {coin} allowance to zero
          </button>
        </p>
      ))}
      <span role="status">{message}</span>{' '}
      {hash && (
        <a target="_blank" rel="noreferrer" href={explorer + '/tx/' + hash}>
          View receipt
        </a>
      )}
    </details>
  )
}
