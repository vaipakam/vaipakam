import { fixedRental } from './rental.ts'
import { RentalMarket, RentSummary, RentalAlternative } from './Rentals.tsx'
import { useRentalText } from './rentalCopy.ts'
import { useAdvancedText, useTransactionText } from './displayContext.ts'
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
import {
  cancelItem,
  validNumber,
  checkItem,
  collections,
  collectible,
  submitItem,
  type ItemReview,
} from './collectibles.ts'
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
  const r = useRentalText()
  const path = 'markets/' + (rent ? 'rent' : 'nft')
  const [target, choose] = useState(networkId)
  const available = ids.includes(target) ? target : ids[0]
  const groups = books.flatMap(({ id, feed }) =>
    supportedCollections(id).map((c) => ({
      id,
      c,
      rows: (feed.raw?.offers ?? [])
        .filter((o) => knownItem(id, o, rent)?.address === c.address && (!rent || fixedRental(o)))
        .map((o) => ({ id, c, o })),
    })),
  )
  const active = groups.flatMap((g) => g.rows)
  const reverse = selected === (rent ? 'request' : 'lend')
  const current = active.find(({ id, o }) => id === networkId && String(o.offerId) === selected)?.o
  return (
    <>
      <a href={rent && selected ? '#/' + path : '#/markets'}>
        ← {t(rent && selected ? 'Browse orders' : 'Token markets')}
      </a>
      <h1>
        {t(rent ? 'NFT rentals' : 'Borrow against an NFT')}
        <Help topic={rent ? 'nfts/renting' : 'nfts/collateral'} />
      </h1>
      <p>
        {rent
          ? r('how')
          : 'Choose the exact NFT and negotiate a fixed amount. The protocol gives NFTs no lending value in its risk calculations. Default can cost the borrower the entire NFT.'}
      </p>
      {!rent && (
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
                {t('Request a loan')}
              </a>
              <a href={marketLink(available, path + '/lend')}>{t('Lend against an NFT')}</a>
            </>
          )}
          <a href={'#/' + path}>{t('Browse orders')}</a>
        </div>
      )}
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
        ) : rent ? (
          <p className="panel pad" role="status">
            {r('waiting')} · {network.name}
          </p>
        ) : (
          <p role="status">
            Waiting for an active order on {network.name}. Check the network and refresh if the listing is unavailable.
          </p>
        )
      ) : rent ? (
        <RentalMarket rows={active} ids={ids} missing={books.length < ids.length} account={user.account} />
      ) : (
        <section className="overview panel pad">
          {books.length < ids.length && <p>Some network data is missing. Check the network filter for details.</p>}
          {books.length > 0 && active.length === 0 && <p>{t('No matching public orders in the loaded markets.')}</p>}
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
                        const asset = o.lendingAsset
                        const known = asset?.toLowerCase() === tokens(id).mUSDC.toLowerCase()
                        return (
                          <div className="netRow" key={id + '-' + o.offerId}>
                            <Badge id={id} />
                            <h3>
                              {o.offerType === 0 ? 'Offered' : 'Requested'} · Order #{o.offerId}
                            </h3>
                            <p>
                              {o.collateralAsset} #{o.collateralTokenId} · {o.collateralQuantity} units
                            </p>
                            <p>
                              {known ? exact(BigInt(o.amount)) + ' mUSDC' : o.amount + ' base units of ' + asset}{' '}
                              {pct(o.interestRateBps) + ' APR'} · {o.durationDays} days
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
      {!rent && (
        <p className="note">
          Only registered test collections and mUSDC are supported here. Each listing fills once. No partial repayments.
          Network gas and approvals are separate.
        </p>
      )}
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
  const r = useRentalText()
  const a = useAdvancedText()
  const txText = useTransactionText()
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
  const own = !!(rent && offer && account && offer.creator.toLowerCase() === account.toLowerCase())
  const role = rent
    ? own
      ? r('mine')
      : cash
        ? r(offer ? 'renter' : 'request')
        : t('Rent out my NFT')
    : cash
      ? 'Lend against an NFT'
      : 'Borrow against an NFT'
  const alternatives =
    !offer && contract && validNumber(id)
      ? candidates.filter(
          (o) =>
            o.offerType === (cashMaker === rent ? 0 : 1) &&
            (!rent || o.creator.toLowerCase() !== account?.toLowerCase()) &&
            (rent ? o.lendingAsset : o.collateralAsset).toLowerCase() === contract.toLowerCase() &&
            String(rent ? o.tokenId : o.collateralTokenId) === String(BigInt(id)),
        )
      : []
  const disabled = busy || !!review || done || !!offer
  // Disabled text inputs clip long token IDs and cannot scroll by keyboard.
  const fixedTerms = rent && (!!review || done || !!offer)
  return (
    <section className={'panel pad overview' + (rent ? ' rentEditor' : '')}>
      {rent ? (
        <div className="rentHeading">
          <h2>
            {role}
            {offer && ' #' + offer.offerId}
          </h2>
          <Badge id={networkId} />
        </div>
      ) : (
        <h2>
          {role} · {offer ? 'Review order #' + offer.offerId : 'New order'} · {network.name}
          <Help topic="nfts/collateral" />
        </h2>
      )}
      <div className={rent ? 'rentFields' : undefined}>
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
            {fixedTerms ? (
              <output dir="ltr">{id}</output>
            ) : (
              <input inputMode="numeric" disabled={disabled} value={id} onChange={(e) => setId(e.target.value)} />
            )}
          </label>
          {contract === collections[2] && (
            <label>
              {t('Quantity')}
              {fixedTerms ? (
                <output dir="ltr">{units}</output>
              ) : (
                <input
                  inputMode="numeric"
                  disabled={disabled}
                  value={units}
                  onChange={(e) => quantity(e.target.value)}
                />
              )}
            </label>
          )}
          <label>
            {t(rent ? 'Daily rent' : 'Loan amount')} · mUSDC
            {fixedTerms ? (
              <output dir="ltr">{amount}</output>
            ) : (
              <input
                inputMode="decimal"
                disabled={disabled}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            )}
          </label>
          <label>
            {t('Term in days')} · 1–365
            {fixedTerms ? (
              <output dir="ltr">{days}</output>
            ) : (
              <input disabled={disabled} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
            )}
          </label>
          {!rent && (
            <label>
              {t('Annual rate')} (%)
              <input disabled={disabled} value={apr} inputMode="decimal" onChange={(e) => setRate(e.target.value)} />
            </label>
          )}
        </div>
        {rent && <RentSummary {...{ amount, days, account, review, contract }} multi={contract === collections[2]} />}
      </div>
      {rent ? (
        <details className="rentAddresses" open={!!review || undefined}>
          <summary>{r('addresses')}</summary>
          <p>
            NFT · <bdi>{contract}</bdi>
          </p>
          <p>
            mUSDC · <bdi>{tokens(networkId).mUSDC}</bdi>
          </p>
          {offer && (
            <p>
              {a('maker')} · <bdi>{offer.creator}</bdi>
            </p>
          )}
        </details>
      ) : (
        <>
          <p>Collection · {contract}</p>
          <p>mUSDC · {tokens(networkId).mUSDC}</p>
        </>
      )}
      {pair && <TokenChecks pair={pair} />}
      {cash && rent && !offer && <small>{r('open')}</small>}
      {cash && !rent && (
        <p>
          Check the exact NFT and its utility independently. Anyone who can supply this token may fill an open order. A
          listed asset may have little or no resale value.
        </p>
      )}
      {alternatives.length > 0 && (
        <div className="panel pad">
          <strong>{r('opposite')}</strong>
          {alternatives.slice(0, 4).map((o) =>
            rent ? (
              <RentalAlternative key={o.offerId} o={o} />
            ) : (
              <p key={o.offerId}>
                <a href={'#/markets/nft/' + o.offerId}>
                  Review #{o.offerId} · {exact(BigInt(o.amount))} mUSDC {pct(o.interestRateBps) + ' APR'} ·{' '}
                  {o.durationDays} days
                </a>
              </p>
            ),
          )}
          {!rent && <small>Check quantity and terms before accepting.</small>}
        </div>
      )}
      {(own || (rent && done)) && (
        <a href={own || !offer ? '#/portfolio/networks' : '#/portfolio'}>{t('Portfolio')} →</a>
      )}
      {pair && !own && <ItemGate key={pair.id} pair={pair} account={account} connect={connect} />}
      {review && (
        <>
          {review.tokenWarning && <p role="alert">Token risks · {review.tokenWarning}</p>}
          <FundFlow
            amount={review.paysCash ? exact(review.total) + ' mUSDC' : 'Selected NFT'}
            from="Your wallet"
            to={
              !offer
                ? 'Reserved in your vault'
                : rent
                  ? review.paysCash
                    ? 'Rental prepayment'
                    : 'Rental listing'
                  : review.paysCash
                    ? 'Loan funding'
                    : 'Pledged collateral'
            }
            effect={
              review.approved
                ? 'The transaction uses an existing permission. A separate vault signature authorizes these terms.'
                : 'Approval grants permission. Completing the order requires a separate confirmation.'
            }
          />
          <p>
            {a('block')} {String(review.block)} ·{' '}
            {offer
              ? a('maker') + ' · ' + review.offer?.creator
              : a('until') + ' · ' + new Date(Number(review.params.expiresAt) * 1000).toLocaleString()}
          </p>
          {rent ? (
            <p>{a('buffer', { amount: exact(review.total) + ' mUSDC', rate: pct(Number(review.buffer)) })}</p>
          ) : (
            <p>
              {txText('Opening fee')} ≈ {exact(fees(review.order.amount, review.order.days, review.fee))} mUSDC ·{' '}
              {a('fees')}
              {txText('Interest at maturity')} ≈{' '}
              {exact((review.order.amount * BigInt(review.order.rate * review.order.days)) / 3650000n)} mUSDC.{' '}
              {txText('Early repayment reduces interest.')}
            </p>
          )}
          <p>{a('share', { rate: pct(Number(review.share)) })}</p>
          <p>
            {review.approved
              ? offer
                ? review.paysCash
                  ? rent
                    ? a('prepay')
                    : a('unpriced')
                  : rent
                    ? a('rentOut')
                    : a('lockNFT')
                : a('postReserve', {
                    amount: review.paysCash ? exact(review.total) + ' mUSDC' : txText('Selected NFT'),
                  })
              : review.paysCash
                ? a('cashApprove', { amount: exact(review.total) + ' mUSDC' })
                : contract === collections[2]
                  ? a('allNFT')
                  : a('oneNFT')}
          </p>
          {review.band?.outside && (
            <label className="check risk">
              <input type="checkbox" checked={warning} disabled={busy} onChange={(e) => ack(e.target.checked)} />
              {a('unusual')} · {a(review.band.above ? 'above' : 'below')}
            </label>
          )}
          <p>Protocol · {diamond}</p>
          <label className="check">
            <input type="checkbox" checked={agreed} disabled={busy} onChange={(e) => agree(e.target.checked)} />
            {a('step')}
          </label>
          <button
            disabled={busy}
            onClick={() => {
              show(undefined)
              agree(false)
            }}
          >
            {a('back')}
          </button>
        </>
      )}
      {account && !own && (
        <button
          className="primary"
          disabled={!pair || busy || done || (!!review && (!agreed || (!!review.band?.outside && !warning)))}
          onClick={submit}
        >
          {!review
            ? t('Review terms')
            : !review.approved
              ? a('permission')
              : offer
                ? cash
                  ? rent
                    ? a('start')
                    : a('fund')
                  : rent
                    ? t('Rent out my NFT')
                    : a('borrowNow')
                : a('post')}
        </button>
      )}
      <p role="status">{txText(message)}</p>
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          {txText('View receipt')}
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

export { ManageItem } from './ItemPosition.tsx'
export function CancelItem({ account, id }: { account: Address; id: number }) {
  const provider = useWalletProvider()
  const [state, set] = useState('idle')
  if (!provider) return null
  return (
    <details>
      <summary>Cancel order #{id}</summary>
      <p>
        Cancelling returns remaining reserved assets to the position holder’s vault. It does not remove wallet
        approvals. Network fees apply.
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
  const txText = useTransactionText()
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
        withdrawal.
        <Help topic="settings/withdrawals" />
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
      <p role="status">{txText(message)}</p>
      {hash && (
        <a href={explorer + '/tx/' + hash} rel="noreferrer" target="_blank">
          {txText('View receipt')}
        </a>
      )}
    </details>
  )
}
