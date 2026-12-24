import { LoanTerms } from './NftLoan.tsx'
import { useNftLoanText } from './nftLoanCopy.ts'
import { ArrowRight, HandCoins, Box, Layers, Search, KeyRound, Image as Art } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Address } from 'viem'
import { parseAbi } from 'viem'
import { chains, networkId, type Network } from './chains.ts'
import { type ItemReview } from './collectibles.ts'
import { supportedCollections } from './discovery.ts'
import { useDisplayText } from './displayContext.ts'
import { Help } from './help/Guide.tsx'
import { exact, parse, pct, type AssetOrder } from './model.ts'
import { Badge, marketLink } from './Networks.tsx'
import { clients } from './protocol.ts'
import { termRent, rentalInterface } from './rental.ts'
import { useRentalText } from './rentalCopy.ts'
import { Pages } from './ui.tsx'
import { useWalletProvider } from './walletContext.ts'
import './rentals.css'

type Collection = ReturnType<typeof supportedCollections>[number]
type Entry = { id: Network; c: Collection; o: AssetOrder }
const itemPath = (rent: boolean) => (rent ? 'markets/rent' : 'markets/nft')

// Use the same quantity, daily price and term subtotal in the book and in the editor.
function RentalTerms({ o, mine = false }: { o: AssetOrder; mine?: boolean }) {
  const t = useDisplayText(),
    r = useRentalText()
  return (
    <>
      <div>
        <small>
          {mine ? r('mine') : r('order')} #{o.offerId}
        </small>
        <strong>
          {o.offerType === 0 ? r('listing') : r('bid')} · {t('Quantity')} {o.quantity}
        </strong>
      </div>
      <div>
        <small>{t('Daily rent')}</small>
        <bdi dir="ltr">{exact(BigInt(o.amount))} mUSDC</bdi>
      </div>
      <div>
        <small>{t('Term in days')}</small>
        <bdi>{o.durationDays}</bdi>
      </div>
      <div>
        <small>{r('summary')}</small>
        <strong>
          <bdi dir="ltr">{exact(BigInt(o.amount) * BigInt(o.durationDays))} mUSDC</bdi>
        </strong>
      </div>
      <span>
        {t('Check terms')} <ArrowRight size={17} />
      </span>
    </>
  )
}

export function ItemAlternative({ o, rent }: { o: AssetOrder; rent: boolean }) {
  const Terms = rent ? RentalTerms : LoanTerms
  return (
    <a className="rentRow rentAlternative" href={marketLink(networkId, itemPath(rent) + '/' + o.offerId)}>
      <Terms o={o} />
    </a>
  )
}

export function ItemMarket({
  rent,
  rows,
  ids,
  missing,
  account,
}: {
  rent: boolean
  rows: Entry[]
  ids: Network[]
  missing: boolean
  account?: Address
}) {
  const t = useDisplayText(),
    r = useRentalText()
  const l = useNftLoanText()
  const Terms = rent ? RentalTerms : LoanTerms
  const [target, choose] = useState(networkId)
  const available = ids.includes(target) ? target : ids[0]
  const [side, filter] = useState<'all' | 'list' | 'wanted'>('all')
  const [search, query] = useState('')
  const key = search.trim().toLowerCase()
  const matches = rows.filter(
    ({ o, c }) =>
      !key ||
      c.name.toLowerCase().includes(key) ||
      c.address.toLowerCase().includes(key) ||
      String(rent ? o.tokenId : o.collateralTokenId) === key.replace(/^#/, ''),
  )
  const result = (value: typeof side) =>
    value === 'all' ? matches : matches.filter(({ o }) => o.offerType === (value === 'list' ? 0 : 1))
  const shown = result(side)
  return (
    <div className="rentalMarket">
      <div className="rentCreate">
        <label>
          {r('network')}
          <select value={available} onChange={(e) => choose(Number(e.target.value) as Network)}>
            {chains
              .filter((c) => ids.includes(c.id))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </select>
        </label>
        {available && (
          <>
            <a className="rentAction" href={marketLink(available, itemPath(rent) + '/new')}>
              <Box size={18} />
              {t(rent ? 'Rent out my NFT' : 'Request a loan')}
            </a>
            <a className="rentAction" href={marketLink(available, itemPath(rent) + (rent ? '/request' : '/lend'))}>
              {rent ? <KeyRound size={18} /> : <HandCoins size={18} />}
              {rent ? r('request') : t('Lend against an NFT')}
            </a>
          </>
        )}
      </div>
      <section className="panel rentBook">
        <div className="rentFilters">
          <div>
            {(['all', 'list', 'wanted'] as const).map((k) => (
              <button key={k} aria-pressed={side === k} onClick={() => filter(k)}>
                {rent || k === 'all' ? r(k) : t(k === 'list' ? 'Lend offers' : 'Borrow requests')}{' '}
                <span>{result(k).length}</span>
              </button>
            ))}
          </div>
          <label>
            <Search size={18} />
            <input
              type="search"
              aria-label={r('search')}
              placeholder={r('search')}
              value={search}
              onChange={(e) => query(e.target.value)}
            />
          </label>
        </div>
        {missing && <p role="status">{r('missing')}</p>}
        {!shown.length && (
          <p role="status">{rent ? r('empty') : t('No matching public orders in the loaded markets.')}</p>
        )}
        <Pages
          key={side + ':' + key}
          rows={shown}
          render={(items) =>
            items.map(({ id, c, o }) => {
              const Icon = c.standard === 2 ? Layers : c.name === 'Art NFT' ? Art : Box
              const mine = o.creator?.toLowerCase() === account?.toLowerCase() && !!account
              return (
                <a
                  key={id + '-' + o.offerId}
                  className="rentRow"
                  href={marketLink(id, itemPath(rent) + '/' + o.offerId)}
                >
                  <div className="rentToken">
                    <i>
                      <Icon size={23} />
                    </i>
                    <div>
                      <strong>
                        {c.name} <bdi>#{rent ? o.tokenId : o.collateralTokenId}</bdi>
                      </strong>
                      <Badge id={id} />
                    </div>
                  </div>
                  <Terms o={o} mine={mine} />
                </a>
              )
            })
          }
        />
        <p className="rentFoot">{rent ? r('scope') : l('scope')}</p>
      </section>
    </div>
  )
}

export function RentSummary({
  amount,
  days,
  multi,
  contract,
  review,
  account,
}: {
  amount: string
  days: string
  multi: boolean
  contract: Address
  review?: ItemReview
  account?: Address
}) {
  const r = useRentalText()
  const subtotal = termRent(parse(amount), days)
  const provider = useWalletProvider()
  const [record, setRecord] = useState<{ contract: Address; block: bigint; supported: boolean }>()
  const block = review?.block
  useEffect(() => {
    setRecord(undefined)
    if (multi || !provider || !account || block === undefined) return
    let active = true
    // This optional read never delays, authorizes or prevents a transaction.
    const { client, guard } = clients(provider, account)
    void guard()
      .then(() =>
        client.readContract({
          address: contract,
          abi: parseAbi(['function supportsInterface(bytes4) view returns (bool)']),
          functionName: 'supportsInterface',
          args: [rentalInterface],
          blockNumber: block,
        }),
      )
      .then(async (result) => {
        await guard()
        return result
      })
      .then(
        (supported) => {
          if (active) setRecord({ contract, block, supported })
        },
        () => {},
      )
    return () => {
      active = false
    }
  }, [account, provider, block, contract, multi])
  const result = multi
    ? 'no'
    : record?.contract === contract && record.block === block
      ? record.supported
        ? 'yes'
        : 'no'
      : block !== undefined
        ? 'unknown'
        : 'atReview'
  const price = (value?: bigint) => (value === undefined ? r('atReview') : <bdi dir="ltr">{exact(value)} mUSDC</bdi>)
  return (
    <aside className="rentSummary">
      <h3>
        {r('total')} <Help topic="nfts/renting" />
      </h3>
      <dl className="rentFigures" aria-live="polite">
        <div>
          <dt>{r('summary')}</dt>
          <dd>{subtotal === undefined ? '—' : price(subtotal)}</dd>
        </div>
        <div>
          <dt>
            {r('buffer')}
            {review && ' · ' + pct(Number(review.buffer))}
          </dt>
          <dd>{price(review && subtotal !== undefined ? review.total - subtotal : undefined)}</dd>
        </div>
        <div>
          <dt>{r('total')}</dt>
          <dd>{price(review?.total)}</dd>
        </div>
      </dl>
      {!review && <small>{r('extraFees')}</small>}
      {multi && <small>{r('units')}</small>}
      <div className="rentRecord">
        <strong>
          {r('record')}
          {!multi && ' · ERC-4907'}
        </strong>
        <span>{r(result)}</span>
        <small>{r('apps')}</small>
      </div>
    </aside>
  )
}
