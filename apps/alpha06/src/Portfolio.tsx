import { useState } from 'react'
import type { Address, Hex } from 'viem'
import { type Feed, type Quote, pairs, exact, parse, pct, short } from './model.ts'
import { Dialog, History, Identity, Pages } from './ui.tsx'
import {
  inspect,
  pay,
  resetAllowance,
  explorer,
  cancelOrder,
  type Payment,
  type Position,
  type Progress,
} from './protocol.ts'
export function Portfolio({ feed, account }: { feed: Feed; account: Address }) {
  const own = (a: string) => !!a && a.toLowerCase() === account.toLowerCase()
  const loans = feed.loans.filter((l) => [l.lender, l.borrower, l.lenderCurrentOwner, l.borrowerCurrentOwner].some(own))
  const active = loans.filter((l) => own(l.borrowerCurrentOwner) || own(l.lenderCurrentOwner))
  const [target, select] = useState<Position | Quote>()
  return (
    <>
      <p>Indexed activity for {short(account)} · Positions are verified in your wallet before acting.</p>
      <h2 className="section">Current positions</h2>
      <section className="panel">
        {!active.length ? (
          <p className="empty">No current positions found in the index.</p>
        ) : (
          <Pages
            rows={active}
            render={(list) =>
              list.map((l) => {
                const pair = pairs.find((p) => p.id === l.pair)!
                return (
                  <div className="between pad" key={l.loanId}>
                    <Identity pair={pair} /> Loan #{l.loanId} · {l.status}
                    {[true, false].map(
                      (borrower) =>
                        own(borrower ? l.borrowerCurrentOwner : l.lenderCurrentOwner) && (
                          <button
                            key={String(borrower)}
                            onClick={() =>
                              select({ account, pair, id: l.loanId, borrower, provider: window.ethereum! })
                            }
                          >
                            Manage {borrower ? 'borrowing' : 'lending'}
                          </button>
                        ),
                    )}
                  </div>
                )
              })
            }
          />
        )}
      </section>
      <h2 className="section">Orders you posted</h2>
      <section className="panel">
        {!feed.orders.some((o) => own(o.owner)) ? (
          <p className="empty">No open orders found.</p>
        ) : (
          <Pages
            rows={feed.orders.filter((o) => own(o.owner))}
            render={(rows) =>
              rows.map((o) => (
                <div key={o.id} className="between pad">
                  <Identity pair={pairs.find((p) => p.id === o.pair)!} />
                  <span>
                    #{o.id} · {o.lender ? 'Lend' : 'Borrow'} {exact(o.open)} {o.pair.split('-')[0]}
                  </span>
                  {pct(o.rate)} · {o.days} days
                  <button onClick={() => select(o)}>Cancel order</button>
                </div>
              ))
            }
          />
        )}
      </section>
      <h2 className="section">Loan history</h2>
      <section className="panel">
        <History loans={loans} />
      </section>
      {target && <Manage account={account} target={target} close={() => select(undefined)} />}
    </>
  )
}

function Manage({ target, account, close }: { target: Position | Quote; account: Address; close: () => void }) {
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
        'owner' in target
          ? await cancelOrder(target, account, window.ethereum!, progress)
          : action === 'reset'
            ? await resetAllowance(account, target.provider, r!.token, progress)
            : await pay(r!, progress)
      tx(receipt)
      finish(true)
      status(
        action === 'reset'
          ? 'Allowance reset. Close and reopen to continue.'
          : 'Confirmed. The index may take a few minutes to catch up.',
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
      {!position && 'owner' in target && !done && (
        <>
          <p>
            Cancel the unfilled part of your {target.pair} order for {exact(target.open)} {target.pair.split('-')[0]}?
            Any existing loans continue. Refunds may be held by the protocol.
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
              {position.borrower && (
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
                Principal {exact(r.l.principal)} {position.pair.coin} · Due{' '}
                {new Date(Number(r.maturity) * 1000).toLocaleString()}
              </p>
              <p>
                Collateral {exact(r.l.collateralAmount)} {position.pair.pledge} · {pct(Number(r.l.interestRateBps))} APR
              </p>
              <p>
                {part ? 'Partial' : 'Full'} repayment now · {exact(r.due)} {position.pair.coin}
              </p>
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
      {r?.p.borrower && r.l.status === 0 && !busy && (
        <button onClick={() => run('reset')}>Reset {r.p.pair.coin} allowance to zero</button>
      )}
    </Dialog>
  )
}
