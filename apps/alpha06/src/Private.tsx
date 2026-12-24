import {DisplayLanguage,useDisplayText} from './displayContext.ts'
import {useContext} from 'react'
import {privateText} from './privateCopy.ts'
import { useAdvancedText, useTransactionText } from './displayContext.ts'
import { Notice } from './Notice.tsx'
import { refusal } from './waveRefusal.ts'
import { useLiquidationText, useTokenNotice } from './displayContext.ts'
import { FundFlow } from './FundFlow.tsx'
import { Help } from './help/Guide.tsx'
import { PublicationChoice, PublicationStatus } from './PublicationControls.tsx'
import { obsolete, prune } from './privateDeployment.ts'
import { unavailable } from './privateSignature.ts'
import { useEffect, useState } from 'react'
import { LockKeyhole, ContactRound, Send } from 'lucide-react'
import type { Address } from 'viem'
import { address, loadBook, saveBook, remember, type EditBook, type Book } from './contacts.ts'
import { ContactBook, type Run } from './ContactBook.tsx'
import { Pages } from './ui.tsx'
import { pairs, pct, parse, exact, fees } from './model.ts'
import { useWalletProvider } from './walletContext.ts'
import {
  cancel,
  check,
  decode,
  depositGap,
  draft,
  fill,
  signPrivate,
  details,
  canCancel,
  currentDeployment,
  tradeFor,
  type Checked,
  type Invite,
} from './privateOffer.ts'

type Link = Awaited<ReturnType<typeof decode>>
const href = (raw: string) => location.origin + location.pathname + '#/portfolio/private/' + encodeURIComponent(raw)
function Summary({ o }: { o: Invite }) {
  const locale=useContext(DisplayLanguage)
  const a = useAdvancedText()
  const txText = useTransactionText()
  const { pair, amount, collateral } = tradeFor(o, true)
  return (
    <div className="privRow">
      <strong>
        {exact(amount)} {pair.coin} · {pct(o.rate)} APR · {o.days} {txText('days')}
      </strong>
      <div>
        {txText('Collateral')} · {exact(collateral)} {pair.pledge}
      </div>
      <div>{a('until')} {new Date(Number(o.expiry) * 1000).toLocaleString(locale)}</div>
      <p>
        {a('lender')} · <bdi>{o.maker}</bdi>
        <br />
        {a('borrower')} · <bdi>{o.taker}</bdi>
      </p>
    </div>
  )
}
function Sent({
  raw,
  a,
  run,
  remove,
  reuse,
}: {
  raw: string
  a: Address
  run: Run
  remove: () => void
  reuse: (o: Invite, replace: boolean) => void
}) {
  const locale=useContext(DisplayLanguage)
  const tr=privateText(locale)
  const p = useWalletProvider()
  const [link, set] = useState<Link>(),
    [result, record] = useState<Awaited<ReturnType<typeof details>>>()
  const [status, show] = useState('Checking…'),
    [confirm, ask] = useState(false),
    [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    record(undefined)
    show('Checking…')
    if (!p) return
    void decode(raw, p)
      .then(async (l) => {
        if (l.offer.maker !== address(a)) throw Error()
        if (live) set(l)
        const info = await details(l.offer, a, p)
        if (live) {
          record(info)
          show(info.status)
        }
      })
      .catch((error) => {
        if (live)
          show(
            error?.message === unavailable
              ? 'Signed · verification unavailable. Retry before sharing.'
              : 'Saved link · unable to verify. Check the network before sharing.',
          )
      })
    return () => {
      live = false
    }
  }, [a, p, raw, attempt])
  const coin = link && tradeFor(link.offer, true).pair.coin
  const active = canCancel(status)
  return (
    <article className="privRow">
      <PublicationStatus fill={status} />
      {link && <Summary o={link.offer} />}
      {result && link && (
        <>
          <div>
            {tr('Remaining')} · {exact(result.remaining)} / {exact(BigInt(link.offer.amount))} {coin}
          </div>
          {active && (
            <>
              <div>{tr('Ready to lend')} · {result.ready === undefined ? tr('Unavailable') : exact(result.ready) + ' ' + coin}</div>
              {result.gap !== undefined && result.gap > 0n && (
                <p>
                  {tr('Funding short by')} · {exact(result.gap)} {coin} ·{' '}
                  <a href="#/portfolio/funds">{tr('Vault funds and controls')}</a>.
                </p>
              )}
              {status === 'Partly filled' && <p>{tr('The remaining amount cannot be taken directly with this link.')}</p>}
            </>
          )}
          <small>{tr('Checked at block')} {String(result.block)} · {tr('Funds can change.')}</small>
        </>
      )}
      <div className="privActions">
        <button onClick={() => retry(attempt + 1)}>{tr('Recheck')}</button>
        {result && link && p && (
          <>
            {status === 'Outstanding' && (
              <button
                onClick={() =>
                  run(async () => {
                    await navigator.clipboard.writeText(href(raw))
                    return 'Link copied. Anyone with the link can see the terms.'
                  })
                }
              >
                {tr('Copy private link')}
              </button>
            )}
            <button onClick={() => reuse(link.offer, active)}>
              {active ? tr('Cancel and recreate') : tr('Create similar offer')}
            </button>
            {active ? (
              <button onClick={() => ask(!confirm)}>{confirm ? tr('Keep offer') : tr('Cancel offer')}</button>
            ) : (
              <button onClick={remove}>{tr('Remove local copy')}</button>
            )}
            {active && confirm && (
              <button
                onClick={() =>
                  run(async () => {
                    try {
                      await cancel(link.offer, a, p, show)
                      return 'Cancellation confirmed. Check Portfolio in case it filled first.'
                    } finally {
                      ask(false)
                      retry(attempt + 1)
                    }
                  })
                }
              >
                {tr('Confirm cancellation on-chain · gas applies')}
              </button>
            )}
          </>
        )}
      </div>
    </article>
  )
}
function Review({
  original,
  cancelled,
  v,
  run,
  save,
  close,
  progress,
}: {
  original?: Invite
  cancelled: () => void
  v: Checked
  run: Run
  save: (raw: string) => Promise<void>
  close: () => void
  progress: (s: string) => void
}) {
  const tr=privateText(useContext(DisplayLanguage))
  const tokenNotice = useTokenNotice()
  const stampText = useLiquidationText()
  const a = useAdvancedText()
  const txText = useTransactionText()
  const { o, r } = v,
    { pair, amount, days, rate, lend } = r.trade
  const [yes, agree] = useState(false)
  const fee = fees(amount, days, r.fee),
    interest = (amount * BigInt(days * rate)) / 3650000n
  const gap = r.stake - r.balance
  return (
    <>
      <h2>{lend ? a('review') + ' · ' + a('private') : txText('Review request')}</h2>
          {r.stamp && <p className="fundFlow">{stampText(r.stamp)}</p>}
      <Summary o={o} />
      <FundFlow amount={lend ? exact(amount)+' '+pair.coin : exact(r.stake)+' '+pair.pledge}
        from={lend?'Your vault':'Your wallet'} to={lend?'Loan funding on acceptance':'Pledged collateral'}
        effect={lend?'Signing does not move funds. A valid offer can be filled until cancelled or expired.':'Acceptance opens a loan. Net borrowed funds go to your vault.'}/>
      <p>
        {lend ? a('free') : txText('Collateral') + ' · ' + txText('Your wallet')} · {exact(r.balance)}{' '}
        {lend ? pair.coin : pair.pledge}
      </p>
      <p>
        {txText('Loan-to-value / opening limit')} ·{' '}
        {r.ltv != null && r.cap != null ? pct(Number(r.ltv)) + ' / ' + pct(Number(r.cap)) : txText(tr('Unavailable'))}
      </p>
      <p>
        {txText('Opening fee')} ≈ {exact(fee)} {pair.coin} · {txText('Borrower receives in vault')} ≈ {exact(amount - fee)} {pair.coin}
        <br/>{a('borrower')} · {a('due')} ≈ {exact(amount + interest)} {pair.coin}
        <br/>{txText('Protocol share of interest')} · {pct(Number(r.share))}
        <br/>{a('lender')} · {txText('Estimated net interest at maturity · {amount} after protocol fees, assuming a full fill at this rate.',{amount:exact(interest - (interest * r.share) / 10000n)+' '+pair.coin})}
      </p>
      <p>
        {a('feeCaps',{fee:pct(o.fee),share:pct(o.share),days})} {txText('Partial repayment allowed.')} {txText('Early repayment reduces interest.')}
      </p>
      <p>
        {a('loss')}{' '}
        {r.tokenWarning && tokenNotice(r.tokenWarning,false)} {r.warning} {r.band.outside && a('outlier')}
      </p>
      {lend ? (
        <p>
          {a('noReserve')}
        </p>
      ) : (
        <p>
          {txText('Collateral')} · {txText('Current approval')} · {exact(r.allowance)} {pair.pledge}.{' '}
          {r.allowance === 0n
            ? a('approveExact')
            : a('signLoan')}
        </p>
      )}
      {original ? (
        <div className="privRow">
          <h3>{tr('Cancel the original first')}</h3>
          <Summary o={original} />
          <p>
            {a('cancelEffect')}
          </p>
          <button
            onClick={() =>
              run(async () => {
                await cancel(original, r.account, r.provider, progress)
                cancelled()
                return 'Cancellation confirmed. Check Portfolio for any loan that opened first. Review the new terms again to sign.'
              })
            }
          >
            {a('cancelPrivate')}
          </button>
        </div>
      ) : gap > 0n && lend ? (
        <>
          <p>
            {a('gap')}
          </p>
          <button
            onClick={() =>
              run(async () => {
                await depositGap(r.trade, r.account, r.provider, gap, progress)
                close()
                return 'Vault funded. Review again before signing.'
              })
            }
          >
            {a('add')} · {exact(gap)} {pair.coin} · {txText('Your vault')}
          </button>
        </>
      ) : !lend && r.allowance !== 0n && r.allowance !== r.stake ? (
        <p>{a('reset')}</p>
      ) : (
        <>
          <label className="privCheck">
            <input type="checkbox" checked={yes} onChange={(e) => agree(e.target.checked)} />{a('accept')} {r.band.outside && a('unusual')}
          </label>
          <button
            disabled={!yes}
            className="primary"
            onClick={() =>
              run(async () => {
                if (lend) {
                  await save(await signPrivate(v))
                  return 'Offer signed and saved. Wait for verification before sharing.'
                }
                await fill(v, progress)
                close()
                return 'Loan opened. View your position in Portfolio.'
              })
            }
          >
            {lend ? a('privateSign') : a('acceptBorrow')}
          </button>
        </>
      )}
      <button onClick={close}>{a('back')}</button>
    </>
  )
}

export default function Private({
  account: a,
  payload,
  fragment,
}: {
  account: Address
  fragment?: string
  payload?: string
}) {
  const txText = useTransactionText()
  const locale=useContext(DisplayLanguage)
  const tr=privateText(locale)
  const p = useWalletProvider()
  const display=useDisplayText()
  const [book, set] = useState<Book | undefined>(() => {
    try {
      return loadBook(a)
    } catch {
      return undefined
    }
  })
  const [tab, open] = useState(fragment ? 'Contacts' : 'New offer'),
    [v, review] = useState<Checked>(),
    [busy, lock] = useState(false),
    [message, tell] = useState('')
  const [recipient, choose] = useState(''),
    [amount, size] = useState(''),
    [pledge, secure] = useState(''),
    [rate, price] = useState(''),
    [term, days] = useState('30'),
    [hours, expire] = useState(24)
  const market = pairs.find((x) => x.id === payload)
  const [pair, select] = useState(market ?? pairs.find((x) => x.id === 'mUSDC-WETH')!)
  const [received, setLink] = useState<Link>(),
    [backup, keep] = useState('')
  const [original, replace] = useState<Invite>()
  const [notice, explain] = useState('')
  const [attempt, retry] = useState(0)
  const incoming = !!payload && !market
  useEffect(() => {
    if (!incoming || !p) return
    let live = true
    tell('')
    setLink(undefined)
    review(undefined)
    void Promise.resolve()
      .then(() => decode(decodeURIComponent(payload!), p))
      .then((l) => {
        if (live) setLink(l)
      })
      .catch((error) => {
        if (live)
          tell(
            [unavailable, obsolete].includes(error?.message)
              ? error.message
              : 'Invalid link or signature. Ask for a new offer.',
          )
      })
    return () => {
      live = false
    }
  }, [payload, incoming, p, attempt])
  const run: Run = async (action) => {
    if (busy) return
    lock(true)
    tell('Checking…')
    try {
      tell(await action())
    } catch (e) {
      const reason = refusal(e)
      tell(
        reason ? reason : e instanceof Error && e.constructor === Error && e.message.length < 145
          ? e.message
          : 'Could not complete this step. Check wallet activity and approvals before retrying.',
      )
    } finally {
      lock(false)
    }
  }
  useEffect(() => {
    const sync = () => {
      try {
        set(loadBook(a))
      } catch {
        set(undefined)
      }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [a])
  useEffect(() => {
    if (!book || prune(book.sent, currentDeployment).length === book.sent.length) return
    let live = true
    void saveBook(a, (latest) => ({ ...latest, sent: prune(latest.sent, currentDeployment) }))
      .then((next) => {
        if (live) {
          set(next)
          explain(
            'Links from an earlier deployment were removed because their signatures are void. Contacts and wallet lists are unchanged.',
          )
        }
      })
      .catch(() => {
        if (live) explain('Earlier offers are void. Unable to remove old links from this browser.')
      })
    return () => {
      live = false
    }
  }, [a, book])
  async function store(edit: EditBook) {
    set(await saveBook(a, edit))
  }
  function change(t: string) {
    review(undefined)
    open(t)
    tell('')
  }
  async function sent(raw: string) {
    keep(href(raw))
    try {
      await store(remember(raw))
    } catch {
      review(undefined)
      throw Error('Signature created but not saved. Copy the link now so you can recover and cancel it later.')
    }
    change('Sent offers')
  }
  function reuse(o: Invite, active: boolean) {
    const t = tradeFor(o, true)
    select(t.pair)
    choose(o.taker)
    size(exact(t.amount))
    secure(exact(t.collateral))
    days(String(t.days))
    price(String(t.rate / 100))
    expire(24)
    replace(active ? o : undefined)
    keep('')
    change('New offer')
    window.scrollTo(0, 0)
  }
  const tabs = ['New offer', 'Contacts', 'Sent offers']
  return (
    <section className="panel priv">
      <a href="#/portfolio">← {display('Portfolio')}</a>
      <h1>
        <LockKeyhole /> {tr('Private offers')}<Help topic="private/offers"/>
      </h1>
      <PublicationChoice />
      <p>{tr('Your wallet provider can see checks and transactions. Accepted loans are public.')}</p>
      {notice && <p role="status">{tr(notice)}</p>}
      {original && (
        <p>
          {tr('Replacement draft · Your original offer stays active until cancellation confirms. Check the new expiry before continuing.')}{' '}
          <button
            disabled={busy}
            onClick={() => {
              replace(undefined)
              review(undefined)
              size('')
              secure('')
              choose('')
              tell('Draft discarded. No cancellation requested.')
            }}
          >
            {tr('Discard replacement')}
          </button>
        </p>
      )}
      {!book && <p>{tr('Browser storage unavailable. Enable site storage to save contacts and offers.')}</p>}
      {backup && (
        <label>
          {tr('Recovery link · keep a copy even if verification fails')}
          <input readOnly value={backup} onFocus={(e) => e.target.select()} />
        </label>
      )}
      {message && (
        <p role="status" className="privStatus">
          <Notice text={tr(txText(message))}/>
        </p>
      )}
      {incoming && !received && message === unavailable && (
        <button onClick={() => retry(attempt + 1)}>{tr('Retry verification')}</button>
      )}
      <fieldset disabled={busy || !p}>
        {!incoming && book && (
          <div className="privActions privateTabs">
            {tabs.map((x, i) => {
              const Icon = [LockKeyhole, ContactRound, Send][i]
              return (
                <button
                  disabled={!!original}
                  key={x}
                  aria-pressed={tab === x}
                  onClick={() => {
                    keep('')
                    change(x)
                  }}
                >
                  <Icon size={16} />
                  {tr(x)}
                </button>
              )
            })}
          </div>
        )}
        {v ? (
          <Review
            original={original}
            cancelled={() => {
              replace(undefined)
              review(undefined)
            }}
            v={v}
            run={run}
            progress={tell}
            close={() => review(undefined)}
            save={sent}
          />
        ) : incoming ? (
          received && (
            <>
              <Summary o={received.offer} />
              {address(a) === received.offer.taker ? (
                <button
                  className="primary"
                  onClick={() =>
                    run(async () => {
                      review(await check(received.offer, a, p!, received.signature))
                      return ''
                    })
                  }
                >
                  {tr('Check offer and review')}
                </button>
              ) : address(a) === received.offer.maker && book ? (
                <button
                  onClick={() =>
                    run(async () => {
                      await sent(decodeURIComponent(payload!))
                      location.hash = '/portfolio/private'
                      return 'Offer recovered.'
                    })
                  }
                >
                  {tr('Save to sent offers')}
                </button>
              ) : (
                <p>{tr('Connect the named borrower wallet to continue.')}</p>
              )}
              <p>
                <a href={'#/markets/' + received.offer.pair}>{tr('Check pair access')}</a>
              </p>
            </>
          )
        ) : (
          book &&
          (tab === 'Contacts' ? (
            <ContactBook
              fragment={fragment}
              a={a}
              p={p!}
              book={book}
              save={store}
              run={run}
              choose={(w) => {
                choose(w)
                change('New offer')
              }}
            />
          ) : tab === 'Sent offers' ? (
            <>
              <p>
                {tr('Saved in this browser. Keep copies of outstanding links so you can reopen and cancel them. Clearing site data does not cancel an offer.')}
              </p>
              {!book.sent.length && <p>{tr('No private offers saved here.')}</p>}
              <Pages
                rows={book.sent}
                size={5}
                render={(rows) =>
                  rows.map((raw) => (
                    <Sent
                      reuse={reuse}
                      key={raw}
                      raw={raw}
                      a={a}
                      run={run}
                      remove={() =>
                        run(async () => {
                          await store((latest) => ({ ...latest, sent: latest.sent.filter((x) => x !== raw) }))
                          keep('')
                          return 'Removed from this browser.'
                        })
                      }
                    />
                  ))
                }
              />
            </>
          ) : (
            <>
              <h2>{tr('Who can take this offer?')}<Help topic="private/offers"/></h2>
              <label>
                {tr('One wallet')}
                <input
                  list="contacts"
                  placeholder={tr('Paste an address or choose a contact')}
                  value={recipient}
                  onChange={(e) => choose(e.target.value.trim())}
                />
              </label>
              <datalist id="contacts">
                {book.contacts.map((c) => (
                  <option key={c.wallet} value={c.wallet}>
                    {c.name}
                  </option>
                ))}
              </datalist>
              <p>{tr('Each signed link can open a separate loan. Forwarding the same link doesn’t change the recipient.')}</p>
              <div className="privGrid">
                <label>
                  {tr('Loan / collateral')}
                  <select
                    value={pair.id}
                    onChange={(e) => {
                      select(pairs.find((x) => x.id === e.target.value)!)
                      size('')
                      secure('')
                    }}
                  >
                    {pairs.map((x) => (
                      <option key={x.id}>{x.id}</option>
                    ))}
                  </select>
                </label>
                <label>
                  {tr('Loan term in days')}
                  <input inputMode="numeric" value={term} onChange={(e) => days(e.target.value)} />
                </label>
                <label>
                  {tr('You lend')} · {pair.coin}
                  <input inputMode="decimal" value={amount} onChange={(e) => size(e.target.value)} />
                </label>
                <label>
                  {txText('Collateral')} · {pair.pledge}
                  <input inputMode="decimal" value={pledge} onChange={(e) => secure(e.target.value)} />
                </label>
                <label>
                  {tr('Annual rate (%)')}
                  <input inputMode="decimal" value={rate} onChange={(e) => price(e.target.value)} />
                </label>
                <label>
                  {tr('Link expires in')}
                  <select value={hours} onChange={(e) => expire(Number(e.target.value))}>
                    {[1, 24, 72, 168].map((h) => (
                      <option value={h} key={h}>
                        {locale==='en'?h+' hours':new Intl.NumberFormat(locale,{style:'unit',unit:'hour',unitDisplay:'long'}).format(h)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="privActions">
                <button
                  className="primary"
                  onClick={() =>
                    run(async () => {
                      const t = {
                        pair,
                        amount: parse(amount),
                        collateral: parse(pledge),
                        rate: Number(parse(rate, 2)),
                        days: Number(term),
                        lend: true,
                      }
                      if (
                        !t.amount ||
                        !t.collateral ||
                        !t.rate ||
                        t.rate > 10000 ||
                        !/^\d{1,3}$/.test(term) ||
                        t.days < 1 ||
                        t.days > 365
                      )
                        throw Error(
                          'Enter positive amounts, APR up to 100% with at most two decimals and a term of 1–365 days.',
                        )
                      review(await draft(t, a, address(recipient), p!, hours))
                      return ''
                    })
                  }
                >
                  {tr('Review private offer')}
                </button>
                <a href={'#/markets/' + pair.id}>{tr('Check pair access')}</a>
              </div>
            </>
          ))
        )}
      </fieldset>
    </section>
  )
}
