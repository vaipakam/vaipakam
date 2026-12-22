import { useState } from 'react'
import type { Address, Hex } from 'viem'
import { settlement, settle } from './collectibles.ts'
import { network } from './chains.ts'
import { exact, pct } from './model.ts'
import { explorer } from './protocol.ts'
import { localTime } from './waitTime.ts'
import { useWalletProvider } from './walletContext.ts'
import { Dialog } from './ui.tsx'

export function ManageItem({ account, id, borrower }: { account: Address; id: number; borrower: boolean }) {
  const provider = useWalletProvider()
  const [data, set] = useState<Awaited<ReturnType<typeof settlement>>>()
  const [busy, wait] = useState(false),
    [message, say] = useState(''),
    [hash, track] = useState<Hex>()
  async function act(action?: 'settle' | 'default' | 'day') {
    if (!provider || busy) return
    wait(true)
    say('Checking position…')
    track(undefined)
    try {
      if (!action) {
        set(await settlement(account, provider, BigInt(id), borrower))
        say('')
        return
      }
      if (
        !data ||
        data.provider !== provider ||
        data.account !== account ||
        data.borrower !== borrower ||
        data.id !== BigInt(id)
      )
        throw Error()
      await settle(
        data,
        (text, h) => {
          say(text)
          if (h) track(h)
        },
        action,
      )
      say(
        action === 'settle' && !data.approved
          ? 'Approval confirmed. Review the payment again.'
          : 'Confirmed. Review the updated position in Portfolio.',
      )
      set(undefined)
    } catch {
      say('Position or action unavailable. Check the network, holder and any receipt before retrying.')
      set(undefined)
    } finally {
      wait(false)
    }
  }
  const loan = data
  return (
    <>
      <button disabled={busy || !provider} onClick={() => act()}>
        Manage #{id}
      </button>
      {message && <small role="status">{message}</small>}
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          View receipt
        </a>
      )}
      {loan && (
        <Dialog
          title={(loan.rent ? 'NFT rental' : 'NFT collateral') + ' #' + id}
          topic={loan.rent ? 'nfts/renting' : 'nfts/collateral'}
          close={busy ? undefined : () => set(undefined)}
        >
          <section className="management">
            <div className="between">
              <strong>{loan.stage}</strong>
              <small>
                {network.name} · Block {String(loan.block)}
              </small>
            </div>
            <small>
              {loan.rent ? (borrower ? 'Renting' : 'Rented out') : borrower ? 'Borrowing' : 'Lending'} ·{' '}
              {String(loan.quantity)} × {loan.contract} #{String(loan.token)}
            </small>
            {loan.deadlines && (
              <>
                <div className="loanClock">
                  <span>
                    Due<strong>{localTime(loan.deadlines[2])}</strong>
                  </span>
                  <span>
                    Grace ends<strong>{localTime(loan.deadlines[3])}</strong>
                  </span>
                </div>
                {loan.rent ? (
                  <>
                    <strong>{exact(loan.principal)} mUSDC per day</strong>
                    <span>Rent prepaid · {exact(loan.prepay)} mUSDC</span>
                    <span>Buffer · {exact(loan.buffer)} mUSDC</span>
                    <small>Usage and ownership are separate. Whole days apply. Returning ends usage.</small>
                    {loan.daily && (
                      <section>
                        <p>
                          One day · {exact(loan.principal)} mUSDC from prepayment for the lender position and protocol.
                          The last charge ends the rental and leaves separate claims. Another payment may be due if
                          several days have elapsed.
                        </p>
                        <button disabled={busy} onClick={() => act('day')}>
                          Charge one day of prepaid rent
                        </button>
                      </section>
                    )}
                  </>
                ) : (
                  <strong>
                    {exact(loan.principal)} mUSDC principal · {pct(Number(loan.rate))} APR
                  </strong>
                )}
                {loan.overdue ? (
                  <>
                    <p>
                      Grace ended. Ordinary payment is closed.{' '}
                      {loan.rent
                        ? 'Default ends usage. The remaining prepayment goes to the lender position and protocol. The buffer goes to the protocol. No renter refund.'
                        : 'Default can assign the entire NFT to the lender position. A separate claim releases it to the vault.'}
                    </p>
                    {loan.canDefault ? (
                      <button className="primary" disabled={busy} onClick={() => act('default')}>
                        Start default settlement
                      </button>
                    ) : (
                      <small>Default settlement could not be verified.</small>
                    )}
                  </>
                ) : (
                  <>
                    {loan.rent ? (
                      loan.rental ? (
                        <p>
                          Return now · rent still due from prepayment ≈ {exact(loan.rental.rent)} mUSDC. Late charge ≈{' '}
                          {exact(loan.due)} mUSDC. Estimated renter refund including unused buffer ·{' '}
                          {exact(loan.rental.refund)} mUSDC. Separate claims to vault.
                        </p>
                      ) : (
                        <p>Return estimate unavailable.</p>
                      )
                    ) : (
                      <p>
                        Borrower payoff ≈ {exact(loan.due)} mUSDC. Payment from wallet closes the loan. The NFT and
                        lender proceeds are claimed separately to each holder’s vault.
                      </p>
                    )}
                    {borrower ? (
                      <>
                        {!loan.rent && (
                          <small>
                            Approval budget · {exact(loan.cap)} mUSDC including interest headroom. An unused allowance
                            may remain.
                          </small>
                        )}
                        <button
                          className="primary"
                          disabled={busy || (loan.rent ? !loan.rental : !loan.due)}
                          onClick={() => act('settle')}
                        >
                          {loan.rent ? 'Return NFT' : loan.approved ? 'Repay in full' : 'Approve payment'}
                        </button>
                      </>
                    ) : (
                      <small>
                        The borrower controls {loan.rent ? 'early return' : 'repayment'}. The payoff can differ from
                        lender proceeds.
                      </small>
                    )}
                  </>
                )}
              </>
            )}
            {!!loan.status &&
              (loan.claim ? (
                <>
                  <span>Recorded payout · {exact(loan.claim.amount)} mUSDC</span>
                  <span>
                    Held · {exact(loan.claim.held)} mUSDC · Surplus · {exact(loan.claim.surplus)} mUSDC
                  </span>
                  <strong>{loan.claim.nft}</strong>
                  <p>Claim to your vault and retire the position NFT. Withdrawal is separate.</p>
                  {!loan.claim.available && <small>Held payments cannot be released yet.</small>}
                  <button disabled={busy || !loan.claim.available} className="primary" onClick={() => act('settle')}>
                    Claim to vault
                  </button>
                </>
              ) : (
                <p>Claim unavailable or already collected.</p>
              ))}
            <small>Estimates can change before confirmation. Network fees are extra.</small>
            {busy && <p role="status">{message}</p>}
          </section>
        </Dialog>
      )}
    </>
  )
}
