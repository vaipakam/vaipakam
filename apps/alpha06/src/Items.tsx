import { FundFlow } from './FundFlow.tsx'
import { Help } from './help/Guide.tsx'
import { TokenChecks } from './TokenChecks.tsx'
import { knownItem, supportedCollections } from './discovery.ts'
import { Pages } from './ui.tsx'
import { useMemo, useState } from 'react'
import { type Address, type Hex } from 'viem'
import { type Network, chains, network, networkId, tokens } from './chains.ts'
import { Badge, marketLink, type Books } from './Networks.tsx'
import { exact, parse, pct, fees, type AssetOrder } from './model.ts'
import { validNumber, checkItem, collections, collectible, submitItem, type ItemReview } from './collectibles.ts'
import { diamond, explorer } from './protocol.ts'
import { useAccess, PairAccess } from './PairAccess.tsx'
import { useWalletProvider } from './walletContext.ts'

type User = { t: (key: string) => string; account?: Address; connect: () => void; refresh: () => void }
export function Items({
  books,
  ids,
  rent,
  selected,
  ...user
}: User & { ids: Network[]; books: Books; rent: boolean; selected?: string }) {
  const t = user.t
  const path = 'markets/' + (rent ? 'rent' : 'nft')
  const [target, choose] = useState(networkId)
  const available = ids.includes(target) ? target : ids[0]
  const groups = books.flatMap(({ id, feed }) =>
    supportedCollections(id).map((c) => ({
      id,
      c,
      rows: (feed.raw?.offers ?? [])
        .filter((o) => knownItem(id, o, rent)?.address === c.address)
        .map((o) => ({ id, o })),
    })),
  )
  const active = groups.flatMap((g) => g.rows)
  const reverse = selected === (rent ? 'request' : 'lend')
  const current = active.find(({ id, o }) => id === networkId && String(o.offerId) === selected)?.o
  return (
    <>
      <a href="#/markets">← Token markets</a>
      <h1>{t(rent ? 'NFT rentals' : 'Borrow against an NFT')}<Help topic={rent ? 'nfts/renting' : 'nfts/collateral'}/></h1>
      <p>
        {rent
          ? 'The NFT stays in its vault. The renter receives temporary usage rights. Check that your game or app recognises these rights.'
          : 'Choose the exact NFT and negotiate a fixed amount. The protocol gives NFTs no lending value in its risk calculations. Default can cost the borrower the entire NFT.'}
      </p>
      <div className="networks">
        {!selected && (
          <>
            <select
              aria-label="Order network"
              value={available}
              onChange={(e) => choose(Number(e.target.value) as typeof target)}
            >
              {chains
                .filter((c) => ids.includes(c.id))
                .map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
            <a className="primary" href={marketLink(available, path + '/new')}>
              {t(rent ? 'Rent out my NFT' : 'Request a loan')}
            </a>
            <a href={marketLink(available, path + (rent ? '/request' : '/lend'))}>
              {rent ? 'Request a rental' : 'Lend against an NFT'}
            </a>
          </>
        )}
        <a href={'#/' + path}>{t('Browse orders')}</a>
      </div>
      {selected ? (
        selected === 'new' || reverse || current ? (
          <Editor
            candidates={active.filter((x) => x.id === networkId).map((x) => x.o)}
            key={networkId + ':' + selected + user.account + rent}
            rent={rent}
            cashMaker={current ? current.offerType === (rent ? 1 : 0) : reverse}
            offer={current}
            {...user}
          />
        ) : (
          <p role="status">
            Waiting for an active order on {network.name}. Check the network and refresh if the listing is unavailable.
          </p>
        )
      ) : (
        <section className="overview panel pad">
          {books.length < ids.length && <p>Some network data is missing. Check the network filter for details.</p>}
          {books.length > 0 && active.length === 0 && <p>No matching public orders in the loaded markets.</p>}
          <p>
            Orders apply to a specific token number. Only supported fixed orders are shown. Verify the collection
            address and assess its value independently.
          </p>
          {groups
            .filter((g) => g.rows.length)
            .map(({ id, c, rows }) => (
              <details key={id + c.address}>
                <summary>
                  <Badge id={id} /> {c.name} / mUSDC · {rows.length} orders
                </summary>
                <p>{c.address}</p>
                <Pages
                  rows={rows}
                  render={(page) => (
                    <>
                      {page.map(({ id, o }) => {
                        const asset = rent ? o.prepayAsset : o.lendingAsset
                        const known = asset?.toLowerCase() === tokens(id).mUSDC.toLowerCase()
                        return (
                          <div className="netRow" key={id + '-' + o.offerId}>
                            <Badge id={id} />
                            <h3>
                              {o.offerType === 0 ? 'Offered' : 'Requested'} · Order #{o.offerId}
                            </h3>
                            <p>
                              {rent ? o.lendingAsset : o.collateralAsset} #{rent ? o.tokenId : o.collateralTokenId} ·{' '}
                              {rent ? o.quantity : o.collateralQuantity} units
                            </p>
                            <p>
                              {known ? exact(BigInt(o.amount)) + ' mUSDC' : o.amount + ' base units of ' + asset}{' '}
                              {rent ? 'per day' : pct(o.interestRateBps) + ' APR'} · {o.durationDays} days
                            </p>
                            <a href={marketLink(id, path + '/' + o.offerId)}>{t('Check terms')} →</a>
                          </div>
                        )
                      })}
                    </>
                  )}
                />
              </details>
            ))}
        </section>
      )}
      <p className="note">
        Only registered test collections and mUSDC are supported here. Each listing fills once. No partial repayments.
        Network gas and approvals are separate.
      </p>
    </>
  )
}

function Editor({
  candidates,
  t,
  rent,
  cashMaker,
  offer,
  account,
  connect,
  refresh,
}: User & { candidates: AssetOrder[]; rent: boolean; cashMaker: boolean; offer?: AssetOrder }) {
  const [address, choose] = useState(offer ? (rent ? offer.lendingAsset : offer.collateralAsset) : collections[0])
  const contract = collections.find((a) => a.toLowerCase() === address.toLowerCase())
  const [id, setId] = useState(offer ? (rent ? offer.tokenId : offer.collateralTokenId) : '')
  const [units, quantity] = useState(offer ? (rent ? offer.quantity : offer.collateralQuantity) : '1')
  const [amount, setAmount] = useState(offer ? exact(BigInt(offer.amount)) : '')
  const [days, setDays] = useState(String(offer?.durationDays ?? 3))
  const [apr, setRate] = useState(String((offer?.interestRateBps ?? 500) / 100))
  const [review, show] = useState<ItemReview>()
  const [busy, wait] = useState(false)
  const [message, say] = useState('')
  const [hash, track] = useState<Hex>()
  const [warning, ack] = useState(false)
  const [agreed, agree] = useState(false)
  const [done, finish] = useState(false)
  const provider = useWalletProvider()
  const pair = useMemo(
    () => (contract && validNumber(id) ? collectible(contract, BigInt(id), rent) : undefined),
    [contract, id, rent],
  )
  if (
    !contract ||
    (offer &&
      ((rent ? offer.prepayAsset : offer.lendingAsset)?.toLowerCase() !== tokens(networkId).mUSDC.toLowerCase() ||
        ![0, 1].includes(offer.offerType)))
  )
    return <p>Only fixed mUSDC orders for the supported collections can be reviewed here.</p>
  async function submit() {
    if (!pair || !provider || !account || busy || done) return
    wait(true)
    say('Checking the latest block…')
    track(undefined)
    try {
      if (review) {
        if (!agreed || review.provider !== provider) throw Error()
        await submitItem(
          review,
          (s, h) => {
            say(s)
            if (h) track(h)
          },
          warning,
        )
        show(undefined)
        agree(false)
        finish(review.approved)
        refresh()
        say(
          review.approved
            ? 'Confirmed. Check Portfolio after indexing.'
            : 'Approval confirmed. Review the terms again before continuing.',
        )
      } else {
        const rate = rent ? 0 : Number(parse(apr, 2))
        if ((!rent && !rate && apr !== '0') || !/^\d{1,3}$/.test(days) || !validNumber(units)) throw Error()
        const data = await checkItem(
          {
            pair,
            cashMaker,
            amount: parse(amount),
            quantity: contract === collections[2] ? BigInt(units) : 1n,
            days: Number(days),
            rate,
          },
          account,
          provider,
          offer ? BigInt(offer.offerId) : undefined,
        )
        ack(false)
        show(data)
        say('')
      }
    } catch (e) {
      say(
        e instanceof Error &&
          /^(Token check|Invalid collection|This wallet does|Not enough units|Insufficient mUSDC|This order uses|Review market access|Order unavailable|Check the NFT)/.test(
            e.message,
          )
          ? e.message
          : 'Could not verify or complete this step. Check the NFT, balance, approvals and network. Check any receipt before retrying.',
      )
      show(undefined)
      agree(false)
    } finally {
      wait(false)
    }
  }
  const cash = cashMaker !== !!offer
  const role = rent
    ? cash
      ? 'Rent an NFT'
      : 'Rent out my NFT'
    : cash
      ? 'Lend against an NFT'
      : 'Borrow against an NFT'
  const alternatives =
    !offer && contract && validNumber(id)
      ? candidates.filter(
          (o) =>
            o.offerType === (cashMaker === rent ? 0 : 1) &&
            (rent ? o.lendingAsset : o.collateralAsset).toLowerCase() === contract.toLowerCase() &&
            String(rent ? o.tokenId : o.collateralTokenId) === String(BigInt(id)),
        )
      : []
  const disabled = busy || !!review || done || !!offer
  return (
    <section className="panel pad overview">
      <h2>
        {role} · {offer ? 'Review order #' + offer.offerId : 'New order'} · {network.name}<Help topic={rent ? 'nfts/renting' : 'nfts/collateral'}/>
      </h2>
      <div className="assetForm">
        <label>
          {t('Test collection')}
          <select disabled={disabled} value={contract} onChange={(e) => choose(e.target.value)}>
            {collections.map((c, i) => (
              <option key={c} value={c}>
                {['Rental NFT · ERC-721', 'Art NFT · ERC-721', 'Multi-token · ERC-1155'][i]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Token ID')}
          <input inputMode="numeric" disabled={disabled} value={id} onChange={(e) => setId(e.target.value)} />
        </label>
        {contract === collections[2] && (
          <label>
            {t('Quantity')}
            <input inputMode="numeric" disabled={disabled} value={units} onChange={(e) => quantity(e.target.value)} />
          </label>
        )}
        <label>
          {t(rent ? 'Daily rent' : 'Loan amount')} · mUSDC
          <input inputMode="decimal" disabled={disabled} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label>
          {t('Term in days')} · 1–365
          <input disabled={disabled} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
        {!rent && (
          <label>
            {t('Annual rate')} (%)
            <input disabled={disabled} value={apr} inputMode="decimal" onChange={(e) => setRate(e.target.value)} />
          </label>
        )}
      </div>
      <p>Collection · {contract}</p>
      <p>mUSDC · {tokens(networkId).mUSDC}</p>
      {pair && <TokenChecks pair={pair} />}
      {cash && (
        <p>
          Check the exact NFT and its utility independently. Anyone who can supply this token may fill an open order. A
          listed asset may have little or no resale value.
        </p>
      )}
      {alternatives.length > 0 && (
        <div className="panel pad">
          <strong>Other side · same token</strong>
          {alternatives.slice(0, 4).map((o) => (
            <p key={o.offerId}>
              <a href={'#/markets/' + (rent ? 'rent' : 'nft') + '/' + o.offerId}>
                Review #{o.offerId} · {exact(BigInt(o.amount))} mUSDC{' '}
                {rent ? 'per day' : pct(o.interestRateBps) + ' APR'} · {o.durationDays} days
              </a>
            </p>
          ))}
          <small>Check quantity and terms before accepting.</small>
        </div>
      )}
      {pair && <ItemGate key={pair.id} pair={pair} account={account} connect={connect} />}
      {review && (
        <>
          {review.tokenWarning && <p role="alert">Token risks · {review.tokenWarning}</p>}
          <FundFlow amount={review.paysCash ? exact(review.total)+' mUSDC' : 'Selected NFT'}
            from="Your wallet" to={!offer ? 'Reserved in your vault' : rent ? (review.paysCash?'Rental prepayment':'Rental listing') : review.paysCash?'Loan funding':'Pledged collateral'}
            effect={review.approved ? 'The transaction uses an existing permission.' : 'Approval grants permission. Completing the order requires a separate confirmation.'}/>
          <p>
            Verified at block {String(review.block)} ·{' '}
            {offer
              ? 'Maker ' + review.offer?.creator
              : 'Order expires ' + new Date(Number(review.params.expiresAt) * 1000).toLocaleString()}
          </p>
          {rent ? (
            <p>
              Prepayment {exact(review.total)} mUSDC including a {pct(Number(review.buffer))} buffer. Late charges can
              consume the buffer. Early returns settle accrued fees in whole days.
            </p>
          ) : (
            <p>
              Opening fee ≈ {exact(fees(review.order.amount, review.order.days, review.fee))} mUSDC before discounts.
              Interest at maturity ≈{' '}
              {exact((review.order.amount * BigInt(review.order.rate * review.order.days)) / 3650000n)} mUSDC. Early
              repayment reduces interest.
            </p>
          )}
          <p>
            Protocol share of earnings · {pct(Number(review.share))}. Fees may change. Returns depend on settlement. You may
            lose all funds.
          </p>
          <p>
            {review.approved
              ? offer
                ? review.paysCash
                  ? rent
                    ? 'Prepay rent to start usage.'
                    : 'Fund the loan against an unpriced NFT.'
                  : rent
                    ? 'Lock your NFT and grant usage for the agreed term.'
                    : 'Lock this NFT as collateral. You can lose it if you default.'
                : 'Posting reserves ' +
                  (review.paysCash ? exact(review.total) + ' mUSDC' : 'your NFT') +
                  ' in your vault. The order may remain open. Cancel an unfilled order to release the reserve, even after expiry.'
              : review.paysCash
                ? 'Approve ' + exact(review.total) + ' mUSDC. Approval remains if the next step fails.'
                : contract === collections[2]
                  ? 'Grant access to ALL current and future units of this collection until revoked in your wallet.'
                  : 'Approve transfer of this NFT. Approval can remain if posting fails.'}
          </p>
          {review.band?.outside && (
            <label className="check risk">
              <input type="checkbox" checked={warning} disabled={busy} onChange={(e) => ack(e.target.checked)} />I
              understand this APR is unusually {review.band.above ? 'high' : 'low'} compared with the term average.
            </label>
          )}
          <p>Protocol · {diamond}</p>
          <label className="check">
            <input type="checkbox" checked={agreed} disabled={busy} onChange={(e) => agree(e.target.checked)} />I accept
            the terms and risks of this step.
          </label>
          <button
            disabled={busy}
            onClick={() => {
              show(undefined)
              agree(false)
            }}
          >
            Back
          </button>
        </>
      )}
      {account && (
        <button
          className="primary"
          disabled={!pair || busy || done || (!!review && (!agreed || (!!review.band?.outside && !warning)))}
          onClick={submit}
        >
          {!review
            ? t('Review terms')
            : !review.approved
              ? 'Confirm approval'
              : offer
                ? cash
                  ? rent
                    ? 'Start rental'
                    : 'Fund loan'
                  : rent
                    ? 'Rent out NFT'
                    : 'Borrow now'
                : 'Post order'}
        </button>
      )}
      <p role="status">{message}</p>
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          View receipt
        </a>
      )}
    </section>
  )
}
function ItemGate({
  pair,
  account,
  connect,
}: {
  pair: ReturnType<typeof collectible>
  account?: Address
  connect: () => void
}) {
  const state = useAccess(pair, account)
  return <PairAccess state={state} account={account} connect={connect} />
}

import { settle, settlement } from './collectibles.ts'
export function ManageItem({ account, id, borrower }: { account: Address; id: number; borrower: boolean }) {
  const provider = useWalletProvider()
  const [data, set] = useState<Awaited<ReturnType<typeof settlement>>>()
  const [busy, wait] = useState(false)
  const [message, say] = useState('')
  const [hash, track] = useState<Hex>()
  const [done, finish] = useState(false)
  async function act() {
    if (busy || !provider || done) return
    wait(true)
    say('Checking…')
    track(undefined)
    try {
      if (!data) {
        set(await settlement(account, provider, BigInt(id), borrower))
        say('')
        return
      }
      if (
        data.provider !== provider ||
        data.account !== account ||
        data.borrower !== borrower ||
        data.id !== BigInt(id)
      )
        throw Error()
      await settle(data, (text, h) => {
        say(text)
        if (h) track(h)
      })
      say(
        data.approved
          ? 'Confirmed. Refresh Portfolio for the updated position.'
          : 'Approved. Review the payment again.',
      )
      finish(data.approved)
    } catch {
      say('Could not verify this position or action. Check your wallet, balance and any receipt before retrying.')
    } finally {
      if (data) set(undefined)
      wait(false)
    }
  }
  return (
    <div>
      {data && (
        <>
          <p>
            {network.name} · Loan #{id} · {String(data.quantity)} × {data.contract} #{String(data.token)}
          </p>
          {data.status !== 0 &&
            (data.claim ? (
              <p>
                Recorded payout · {exact(data.claim.amount)} mUSDC · held payments {exact(data.claim.held)} mUSDC ·
                surplus {exact(data.claim.surplus)} mUSDC. {data.claim.nft}{' '}
                {!data.claim.available && 'Held payments cannot be released yet.'}
              </p>
            ) : (
              <p role="alert">Claim details unavailable. Go back and recheck before claiming.</p>
            ))}
          <p>
            {data.status
              ? 'Claim the remaining proceeds to your vault and retire the position NFT. '
              : data.rent
                ? data.rental
                  ? 'End usage now. Rent still due from prepayment ≈ ' +
                    exact(data.rental.rent) +
                    ' mUSDC. Expected refund to claim ≈ ' +
                    exact(data.rental.refund) +
                    ' mUSDC including unused buffer. Whole days apply, minimum one. Charges may change before confirmation. Late charge ≈ ' +
                    exact(data.due) +
                    ' mUSDC.'
                  : 'Rent and refund unavailable. Go back and recheck.'
                : 'Repay ≈ ' +
                  exact(data.due) +
                  ' mUSDC from wallet. Approval budget ' +
                  exact(data.cap) +
                  ' mUSDC includes interest headroom. A small allowance may remain.'}{' '}
            Gas is extra.
          </p>
          <button disabled={busy} onClick={() => set(undefined)}>
            Back
          </button>
        </>
      )}
      {!done && (
        <button
          disabled={
            !provider ||
            busy ||
            (!!data?.status && !data.claim?.available) ||
            (!!data?.rent && !data.status && !data.rental)
          }
          onClick={act}
        >
          {!data
            ? 'Review #' + id
            : data.status
              ? 'Claim to vault'
              : data.rent
                ? 'Return NFT'
                : !data.approved
                  ? 'Approve payment'
                  : 'Repay in full'}
        </button>
      )}
      <span role="status">{message}</span>
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          View receipt
        </a>
      )}
    </div>
  )
}

import { cancelItem } from './collectibles.ts'
export function CancelItem({ account, id }: { account: Address; id: number }) {
  const provider = useWalletProvider()
  const [state, set] = useState('idle')
  if (!provider) return null
  return (
    <details>
      <summary>Cancel order #{id}</summary>
      <p>
        Cancelling returns remaining reserved assets to the position holder’s vault. It does not remove wallet approvals. Network
        fees apply.
      </p>
      <button
        disabled={state === 'waiting' || state === 'confirmed'}
        onClick={async () => {
          set('waiting')
          try {
            await cancelItem(account, provider, BigInt(id), () => {})
            set('confirmed')
          } catch {
            set('Check your position and transaction history before retrying.')
          }
        }}
      >
        Confirm cancellation
      </button>{' '}
      {state !== 'idle' && state}
    </details>
  )
}

import { itemBalance, withdrawItem, type ItemBalance } from './itemVault.ts'
export function ItemVault({ account }: { account: Address }) {
  const provider = useWalletProvider()
  const [asset, choose] = useState(collections[0])
  const [token, type] = useState('')
  const [balance, show] = useState<ItemBalance>()
  const [busy, lock] = useState(false)
  const [message, say] = useState('')
  const [hash, track] = useState<Hex>()
  async function check(review?: ItemBalance, id?: bigint) {
    if (!provider || busy) return
    lock(true)
    show(undefined)
    say('Checking vault…')
    track(undefined)
    try {
      if (review) {
        if (review.provider !== provider || review.account !== account) throw Error()
        await withdrawItem(
          review,
          (s, h) => {
            say(s)
            if (h) track(h)
          },
          id,
        )
        say('Confirmed. Check the receipt and refresh the vault to see any queued payout.')
      } else {
        show(await itemBalance(account, provider, asset, BigInt(token)))
        say('')
      }
    } catch {
      say('Could not complete this step. Check the token number, network and any receipt before retrying.')
    } finally {
      lock(false)
    }
  }
  return (
    <details className="panel pad overview">
      <summary>Withdraw an NFT from your vault</summary>
      <p>
        After claiming or cancelling, enter the token number from your order. Check here again to release a delayed
        withdrawal.<Help topic="settings/withdrawals"/>
      </p>
      <label>
        Collection
        <select
          disabled={busy}
          value={asset}
          onChange={(e) => {
            choose(e.target.value as Address)
            show(undefined)
          }}
        >
          {collections.map((c, i) => (
            <option key={c} value={c}>
              {['Rental NFT', 'Art NFT', 'Multi-token'][i]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Token number
        <input
          disabled={busy}
          inputMode="numeric"
          value={token}
          onChange={(e) => {
            type(e.target.value)
            show(undefined)
          }}
        />
      </label>
      <button disabled={busy || !/^\d{1,78}$/.test(token)} onClick={() => check()}>
        Check vault
      </button>
      {balance && balance.provider === provider && (
        <>
          <p>
            {asset} #{token} · {String(balance.free)} available · {network.name}
          </p>
          <p>
            Destination · {account}. Protected withdrawals may be delayed. Recovery rules can change the destination.
          </p>
          {balance.free > 0n && (
            <button disabled={busy} onClick={() => check(balance)}>
              Withdraw {String(balance.free)} to wallet
            </button>
          )}
          {balance.pending.map((r) => (
            <button
              key={String(r.id)}
              disabled={busy || balance.timestamp < r.releaseAt}
              onClick={() => check(balance, r.id)}
            >
              Release {String(r.amount)} · available from {new Date(Number(r.releaseAt) * 1000).toLocaleString()}
            </button>
          ))}
        </>
      )}
      <p role="status">{message}</p>
      {hash && (
        <a href={explorer + '/tx/' + hash} rel="noreferrer" target="_blank">
          View receipt
        </a>
      )}
    </details>
  )
}
