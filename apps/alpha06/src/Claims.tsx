import { FundFlow } from './FundFlow.tsx'
import {network} from './chains.ts'
import { useState } from 'react'
import type { Hex } from 'viem'
import { Dialog, Pages } from './ui.tsx'
import { Slider } from './Slider.tsx'
import { exact, parse } from './model.ts'
import { localTime } from './waitTime.ts'
import { explorer, type Holding } from './protocol.ts'
import { preference, eligible, keyOf, maxBatch, totals, type Credit } from './claimPlan.ts'
import { previewClaims, submitClaims, type Review } from './claimBatch.ts'

function amounts(rows: Credit[]) {
  return rows.map((c) => exact(c.amount) + ' ' + c.coin).join(' + ')
}
export function Claims({ loans, first, close }: { loans: Holding[]; first?: Holding; close: () => void }) {
  // Freeze the selection while the portfolio polls. Simulate again before signing.
  const [all] = useState(loans)
  const options = all.filter(eligible)
  const [selected, set] = useState(first ? [first] : options.slice(0, maxBatch))
  const account = (first ?? loans[0]).account
  const [saved] = useState(() => preference(account, first ? 'wallet' : 'vault'))
  const [remember, persist] = useState(saved.remember)
  const [mode, change] = useState<'vault' | 'wallet' | 'add'>(saved.mode)
  const [id, target] = useState('')
  const [input, edit] = useState('')
  const [review, show] = useState<Review>()
  const [busy, wait] = useState(false),
    [hash, track] = useState<Hex>(),
    [msg, status] = useState('')
  const credits = totals(selected.flatMap((l) => l.credits!))
  const candidates = all.filter((l) => l.borrower && l.status === 0 && credits.some((c) => c.coin === l.pair.pledge))
  const loan = candidates.find((l) => String(l.id) === id)
  const max = credits.find((c) => c.coin === loan?.pair.pledge)?.amount ?? 0n
  const amount = parse(input)
  const invalid = !selected.length || (mode === 'add' && (!loan || !amount || amount > max))
  function select(rows: Holding[]) {
    set(rows)
    const current = preference(account, 'vault')
    change(current.mode)
    persist(current.remember)
    target('')
    edit('')
    status('')
  }
  async function run() {
    if (busy || hash || invalid) return
    wait(true)
    let sent = false
    try {
      if (review) {
        const result = await submitClaims(review, (s, h) => {
          status(s)
          if (h) {
            sent = true
            track(h)
          }
        })
        status(result)
      } else {
        status('Checking all steps on ' + network.name + '…')
        show(await previewClaims(selected, mode === 'add' ? { loan: loan!, amount } : mode))
        status('')
      }
    } catch {
      show(undefined)
      status(
        sent
          ? 'Check the transaction receipt and your balances before trying again.'
          : 'Unable to verify this combination. Check your wallet and positions, or claim to your vault individually.',
      )
    } finally {
      wait(false)
    }
  }
  return (
    <Dialog topic="portfolio/claims" title={first ? 'Claim · Loan #' + first.id : 'Claim positions'} close={busy ? undefined : close}>
      {!hash && (
        <>
          {!review && (
            <>
              {!first && (
                <>
                  <p>Choose up to {maxBatch} positions for one transaction. Each claim retires its position NFT.</p>
                  <div className="between">
                    <strong role="status">
                      {selected.length} selected{credits.length ? ' · ' + amounts(credits) : ''}
                    </strong>
                    <button disabled={busy || !selected.length} onClick={() => select([])}>
                      Clear all
                    </button>
                  </div>
                  <Pages
                    rows={options}
                    size={maxBatch}
                    render={(page) =>
                      page.map((l) => {
                        const checked = selected.includes(l)
                        return (
                          <label className="check claimRow" key={keyOf(l)}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy || (!checked && selected.length >= maxBatch)}
                              onChange={() => {
                                select(checked ? selected.filter((x) => x !== l) : [...selected, l])
                              }}
                            />
                            <span>
                              Loan #{l.id} · {l.borrower ? 'Borrowing' : 'Lending'}
                              <small>{amounts(l.credits!)}</small>
                            </span>
                          </label>
                        )
                      })
                    }
                  />
                </>
              )}
              {candidates.some((l) => l.hf !== undefined && l.hf < 12n * 10n ** 17n) && (
                <p className="risk">
                  A borrowing below 1.2 health uses one of these tokens. The collateral option pledges part of this
                  claim.
                </p>
              )}
              <p>After claiming</p>
              <div className="switch claimModes">
                {(['vault', 'wallet', 'add'] as const).map((x) =>
                  x === 'add' && !candidates.length ? null : (
                    <button
                      key={x}
                      disabled={busy}
                      aria-pressed={mode === x}
                      onClick={() => {
                        change(x)
                        if (remember && x !== 'add') persist(preference(account, 'vault', x).remember)
                        status('')
                      }}
                    >
                      {{ vault: 'Keep in vault', wallet: 'Withdraw', add: 'Add collateral' }[x]}
                    </button>
                  ),
                )}
              </div>
              {mode !== 'add' && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={remember}
                    disabled={busy}
                    onChange={(e) => persist(preference(account, 'vault', e.target.checked ? mode : 'forget').remember)}
                  />
                  Remember this destination for this account on this device
                </label>
              )}
              {mode === 'add' && (
                <>
                  <label className="claimTarget">
                    Add to borrowing
                    <select
                      value={id}
                      disabled={busy}
                      onChange={(e) => {
                        target(e.target.value)
                        edit('')
                        status('')
                      }}
                    >
                      <option value="">Choose a loan</option>
                      {candidates.map((l) => (
                        <option key={l.id} value={l.id}>
                          #{l.id} · {l.pair.coin} / {l.pair.pledge}{' '}
                          {l.hf !== undefined && l.hf < 12n * 10n ** 17n ? '· Low health' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  {loan && (
                    <>
                      <label>
                        Amount to pledge
                        <span className="input">
                          <input
                            disabled={busy}
                            value={input}
                            inputMode="decimal"
                            onChange={(e) => edit(e.target.value)}
                          />
                          {loan.pair.pledge}
                        </span>
                      </label>
                      <Slider label="Collateral amount" max={max} value={input} set={edit} disabled={busy} />
                      <button disabled={busy} onClick={() => edit(exact(max))}>
                        Use {exact(max)} {loan.pair.pledge}
                      </button>
                    </>
                  )}
                </>
              )}
            </>
          )}
          {!!selected.length && (
            <dl>
              <div>
                <dt>Estimated claim</dt>
                <dd>{amounts(credits)}</dd>
              </div>
              {(review || !first) && (
                <div>
                  <dt>Positions</dt>
                  <dd>{selected.map((l) => '#' + l.id + (l.borrower ? ' borrower' : ' lender')).join(', ')}</dd>
                </div>
              )}
              {mode === 'wallet' && (
                <div>
                  <dt>Requested wallet</dt>
                  <dd title={selected[0].account}>{selected[0].account}</dd>
                </div>
              )}
              {selected.map(
                (l) =>
                  !l.borrower &&
                  !!l.held && (
                    <div key={keyOf(l)}>
                      <dt>Included from earlier payments · #{l.id}</dt>
                      <dd>
                        {exact(l.held)} {l.pair.coin}
                      </dd>
                    </div>
                  ),
              )}
              {review?.transfers.map((t) => (
                <div key={t.coin}>
                  <dt>{!t.amount ? 'Withdrawal unavailable · stays in vault' : t.id ? 'Queue withdrawal' : 'Withdraw now'}</dt>
                  <dd>
                    {t.amount ? amounts([t]) : t.coin}
                    {!!t.id && (
                      <small className="claimEta">Estimated release · {localTime(review.timestamp + t.wait)}</small>
                    )}
                  </dd>
                </div>
              ))}
              {mode === 'add' && loan && (
                <div>
                  <dt>Pledge to #{loan.id}</dt>
                  <dd>
                    {exact(amount)} {loan.pair.pledge}
                  </dd>
                </div>
              )}
            </dl>
          )}
          <p>
            {mode === 'wallet'
              ? 'Only newly released funds can be withdrawn. Any remainder stays in your vault. Limits or withdrawal settings may queue a payout. Return to Pending payouts to release it when eligible. Emergency recovery can redirect it.'
              : mode === 'add'
                ? 'This locks a fixed amount from your available vault funds as collateral. It can use existing funds if your claim delivers less. Collateral can be liquidated.'
                : 'Funds stay in your vault. Withdraw later from Your funds.'}
          </p>
          {review && (
              <FundFlow from="Selected positions" amount={selected.length+' selected'} to={mode==='add'?'Your vault and pledged collateral':mode==='wallet' && review.transfers.some(t=>t.amount)?'Your vault, then optional withdrawal':'Your vault'}
                effect="The claim settles the selected positions. Withdrawal limits apply separately."/>
          )}
          {review && (
            <p>{network.name} · One transaction retires the selected position NFTs. {mode === 'wallet' ? 'All claims must succeed. Each withdrawal is optional. A refused withdrawal leaves the claimed funds in your vault.' : 'If a step reverts, all steps revert.'}</p>
          )}
          {review && (
            <button
              disabled={busy}
              onClick={() => {
                show(undefined)
                status('')
              }}
            >
              Back
            </button>
          )}
          <button className="primary" disabled={invalid || busy} onClick={run}>
            {!review
              ? 'Review transaction'
              : mode === 'vault'
                ? 'Claim to vault'
                : mode === 'add'
                  ? 'Claim and add collateral'
                  : review.transfers.every(t=>!t.amount)
                    ? 'Claim to vault'
                  : review.transfers.some((t) => t.id)
                    ? 'Claim and queue withdrawal'
                    : 'Claim and withdraw'}
          </button>
        </>
      )}
      {msg && <p role="status">{msg}</p>}
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          View transaction
        </a>
      )}
      {hash && !busy && (
        <button
          onClick={() => {
            close()
            location.hash = '#/portfolio/funds'
          }}
        >
          View vault funds
        </button>
      )}
    </Dialog>
  )
}
