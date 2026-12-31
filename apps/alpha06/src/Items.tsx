import { orderDeadline } from './boundOrder.ts'
import { useAdvancedText, useTokenNotice, useTransactionText } from './transactionContext.ts'
import { fixedNftLoan, loanDraft } from './nftLoan.ts'
import { LoanSummary } from './NftLoan.tsx'
import { nftLoanCopy, useNftLoanText } from './nftLoanCopy.ts'
import { fixedRental } from './rental.ts'
import { ItemMarket, RentSummary, ItemAlternative } from './Rentals.tsx'
import { useRentalText } from './rentalCopy.ts'
import { FundFlow } from './FundFlow.tsx'
import { Help } from './help/Guide.tsx'
import { TokenChecks } from './TokenChecks.tsx'
import { knownItem } from './discovery.ts'
import { useEffect, useMemo, useState } from 'react'
import { type Address, type Hex } from 'viem'
import { type Network, network, networkId, tokens } from './chains.ts'
import { Badge, type Books } from './Networks.tsx'
import { exact, parse, pct, type AssetOrder } from './model.ts'
import {
  cancelItem,
  validNumber,
  checkItem,
  collections,
  collectible,
  submitItem,
  OrderDeclined,
  type ItemReview,
} from './collectibles.ts'
import { clients, diamond, explorer } from './protocol.ts'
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
  const l = useNftLoanText()
  const path = 'markets/' + (rent ? 'rent' : 'nft')
  const active = books.flatMap(({ id, feed }) =>
    (feed.raw?.offers ?? []).flatMap((o) => {
      const c = knownItem(id, o, rent)
      return c && (rent ? fixedRental(o) : fixedNftLoan(o)) ? [{ id, c, o }] : []
    }),
  )
  const reverse = selected === (rent ? 'request' : 'lend')
  const current = active.find(({ id, o }) => id === networkId && String(o.offerId) === selected)?.o
  return (
    <>
      <a href={selected ? '#/' + path : '#/markets'}>← {t(selected ? 'Browse orders' : 'Token markets')}</a>
      <h1>
        {t(rent ? 'NFT rentals' : 'NFT collateral')}
        <Help topic={rent ? 'nfts/renting' : 'nfts/collateral'} />
      </h1>
      <p>{rent ? r('how') : l('how')}</p>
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
          <p className="panel pad" role="status">
            {r('waiting')} · {network.name}
          </p>
        )
      ) : (
        <ItemMarket rent={rent} rows={active} ids={ids} missing={books.length < ids.length} account={user.account} />
      )}
    </>
  )
}

const refusals = ['owner', 'quantity', 'balance', 'changed', 'access', 'unavailable', 'invalid'] as const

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
  const l = useNftLoanText()
  const a = useAdvancedText()
  const notice = useTokenNotice()
  const txText = useTransactionText()
  const [address, choose] = useState(offer ? (rent ? offer.lendingAsset : offer.collateralAsset) : collections[0])
  const contract = collections.find((a) => a.toLowerCase() === address.toLowerCase())
  const [id, setId] = useState(offer ? (rent ? offer.tokenId : offer.collateralTokenId) : '')
  const [units, quantity] = useState(offer ? (rent ? offer.quantity : offer.collateralQuantity) : '1')
  const [amount, setAmount] = useState(offer ? exact(BigInt(offer.amount)) : '')
  const [days, setDays] = useState(String(offer?.durationDays ?? 3))
  const [apr, setRate] = useState(String((offer?.interestRateBps ?? 500) / 100))
  const [review, show] = useState<ItemReview>()
  const [retry, retain] = useState<OrderDeclined>()
  const deadline = review?.boundSend ? orderDeadline(review.time, review.offer?.expiresAt ?? review.params.expiresAt) : undefined
  const [busy, wait] = useState(false)
  const [message, say] = useState('')
  const [hash, track] = useState<Hex>()
  const [warning, ack] = useState(false)
  const [agreed, agree] = useState(false)
  const [done, finish] = useState(false)
  const provider = useWalletProvider()
  useEffect(() => {
    if (!retry || busy || !review || deadline === undefined) return
    const clear = () => {
      retain(undefined)
      show(undefined)
      agree(false)
      say('Review the next step')
    }
    if (review.provider !== provider) return clear()
    // A wallet prompt can outlive the page clock's estimate. Only the
    // connected chain can invalidate this retained order on expiry.
    const { guard, latest } = clients(review.provider, review.account)
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const check = async () => {
      try {
        await guard()
        const head = await latest(review.block)
        await guard()
        if (active && head.timestamp > deadline) return clear()
      } catch {
        // A failed read is inconclusive. Confirmation still checks the chain.
      }
      if (active) timer = setTimeout(check, 30_000)
    }
    void check()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [retry, provider, review, deadline, busy])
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
    say(l('block'))
    track(undefined)
    try {
      if (review) {
        if (!agreed || review.provider !== provider) throw Error()
        const progress = (s: string, h?: Hex) => {
          say(s)
          if (h) track(h)
        }
        if (retry) await retry.confirm(progress)
        else await submitItem(review, progress, warning)
        retain(undefined)
        show(undefined)
        agree(false)
        finish(review.approved || review.boundSend)
        refresh()
        say(review.boundSend ? l('posted') : !review.approved && !review.paysCash ? txText('Review the next step') : l(review.approved ? 'posted' : 'permitted'))
      } else {
        const rate = rent ? 0 : loanDraft(amount, days, apr)?.rate
        if (rate === undefined || !/^\d{1,3}$/.test(days) || !validNumber(units))
          throw Error('Check the NFT, amount, rate and term.')
        const data = await checkItem(
          {
            pair,
            cashMaker,
            amount: parse(amount),
            quantity: contract === collections[2] ? BigInt(units) : 1n,
            stored721: !rent && offer?.collateralAssetType === 1 ? BigInt(offer.collateralQuantity) : undefined,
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
      if (e instanceof OrderDeclined) {
        retain(e)
        track(e.receipt)
        say('')
        agree(false)
        return
      }
      retain(undefined)
      const error = e instanceof Error ? e.message : ''
      const reason = refusals.find((key) => nftLoanCopy[key].en === error)
      if (error === 'Rental unavailable.') say(r('previewFailed'))
      else if (error === 'Protected NFT in vault') say(txText('Protected NFTs must come from your wallet with the order. Withdraw the NFT first and wait for release.'))
      else if (/^Wallet units required · [0-9]+ · Available in vault · [0-9]+$/.test(error)) say(error)
      else say(error.startsWith('Token check') ? notice(error, false) : l(reason ?? 'incomplete'))
      show(undefined)
      agree(false)
    } finally {
      wait(false)
    }
  }
  const cash = cashMaker !== !!offer
  const own = !!(offer && account && offer.creator.toLowerCase() === account.toLowerCase())
  const role = own
    ? r('mine')
    : rent
      ? cash
        ? r(offer ? 'renter' : 'request')
        : t('Rent out my NFT')
      : t(cash ? 'Lend against an NFT' : 'Borrow against an NFT')
  const alternatives =
    !offer && contract && validNumber(id)
      ? candidates.filter(
          (o) =>
            o.offerType === (cashMaker === rent ? 0 : 1) &&
            o.creator.toLowerCase() !== account?.toLowerCase() &&
            (rent ? o.lendingAsset : o.collateralAsset).toLowerCase() === contract.toLowerCase() &&
            String(rent ? o.tokenId : o.collateralTokenId) === String(BigInt(id)),
        )
      : []
  const disabled = busy || !!review || done || !!offer
  // Disabled text inputs clip long token IDs and cannot scroll by keyboard.
  const fixedTerms = !!review || done || !!offer
  return (
    <section className="panel pad overview rentEditor">
      <div className="rentHeading">
        <h2>
          {role}
          {offer && ' #' + offer.offerId}
        </h2>
        <Badge id={networkId} />
      </div>
      <div className="rentFields">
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
              {fixedTerms ? (
                <output dir="ltr">{apr}</output>
              ) : (
                <input disabled={disabled} value={apr} inputMode="decimal" onChange={(e) => setRate(e.target.value)} />
              )}
            </label>
          )}
        </div>
        {rent ? (
          <RentSummary {...{ amount, days, account, review, contract }} multi={contract === collections[2]} />
        ) : (
          <LoanSummary {...{ amount, days, apr, review }} />
        )}
      </div>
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
      {pair && <TokenChecks pair={pair} />}
      {cash && rent && !offer && <small>{r('open')}</small>}
      {!rent && !own && !offer && cash && <small>{l('open')}</small>}
      {!rent && <small>{l('scope')}</small>}
      {!review && !done && alternatives.length > 0 && (
        <div className="panel pad">
          <strong>{r('opposite')}</strong>
          {alternatives.slice(0, 4).map((o) => (
            <ItemAlternative key={o.offerId} o={o} rent={rent} />
          ))}
        </div>
      )}
      {(own || done) && <a href={own || !offer ? '#/portfolio/networks' : '#/portfolio'}>{t('Portfolio')} →</a>}
      {pair && !own && <ItemGate key={pair.id} pair={pair} account={account} connect={connect} />}
      {review && (
        <>
          {review.order.stored721 !== undefined && review.order.stored721 !== 1n && (
            <p className="nftStored">
              {l('stored')} <bdi dir="ltr">collateralQuantity = {String(review.order.stored721)}</bdi>
            </p>
          )}
          {review.tokenWarning && <p role="alert">{notice(review.tokenWarning)}</p>}
          {deadline !== undefined && <p>{txText('Order authorization ends')} · <time dateTime={new Date(Number(deadline)*1000).toISOString()}>{new Date(Number(deadline)*1000).toLocaleString()}</time></p>}
          {!retry && !review.paysCash && !review.approved && !review.vault ? <p>{txText('Create your vault')}</p> : <FundFlow
            announce={!!retry}
            amount={
              review.paysCash
                ? exact(review.total) + ' mUSDC'
                : txText('Selected NFT') +
                  ' #' +
                  review.params[rent ? 'tokenId' : 'collateralTokenId'] +
                  ' × ' +
                  review.order.quantity
            }
            from={!review.paysCash && (retry || review.approved) ? 'Your vault' : 'Your wallet'}
            to={
              !retry && !review.paysCash && !review.approved ? 'Your vault' : !offer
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
              retry ? 'The NFT transfer was confirmed. Only the same order will be requested again.' :
              review.boundSend ? 'The transfer authorizes this order. Confirm the order separately. If it fails, the NFT stays in your vault.' : !review.paysCash ? (review.approved ? 'Sign to use the NFT in your vault.' : 'Only this NFT moves. Review the order separately.') : review.approved
                ? 'The transaction uses an existing permission. A separate vault signature authorizes these terms.'
                : 'Approval grants permission. Completing the order requires a separate confirmation.'
            }
          />}
          {review.vault && <p>{txText('Your vault')} · <bdi>{review.vault}</bdi></p>}
          <p>
            {a('block')} {String(review.block)} ·{' '}
            {offer
              ? a('maker') + ' · ' + review.offer?.creator
              : a('until') + ' · ' + new Date(Number(review.params.expiresAt) * 1000).toLocaleString()}
          </p>
          {rent ? (
            <p>{a('buffer', { amount: exact(review.total) + ' mUSDC', rate: pct(Number(review.buffer)) })}</p>
          ) : (
            <p>{a('fees')}</p>
          )}
          <p>{a('share', { rate: pct(Number(review.share)) })}</p>
          {!retry && !review.paysCash && review.vault && !review.approved && (
            <p>{txText('Send NFT to your vault')} · <bdi>{String(review.transfer)}</bdi> → <bdi>{review.vault}</bdi></p>
          )}
          <p>
            {retry || review.approved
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
              : review.boundSend ? txText('Send NFT and authorize this order') : review.paysCash
                ? a('cashApprove', { amount: exact(review.total) + ' mUSDC' })
                : txText(review.vault ? 'Send NFT to your vault' : 'Create your vault')}
          </p>
          {review.band?.outside && (
            <label className="check risk">
              <input type="checkbox" checked={warning} disabled={busy || !!retry} onChange={(e) => ack(e.target.checked)} />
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
              retain(undefined)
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
            : retry ? txText('Confirm order again') : !review.approved
              ? review.boundSend ? txText('Send NFT and authorize this order') : review.paysCash ? a('permission') : txText(review.vault ? 'Send NFT to your vault' : 'Create your vault')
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
