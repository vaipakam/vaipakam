import {lenderText} from './lenderCopy.ts'
import { useContext } from 'react'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { RenewalChecks } from './RenewalChecks.tsx'
import { LoanTasks } from './LoanTasks.tsx'
import { useField } from './managementDraft.ts'
import { ListingEstimate, Providers } from './ExitPreview.tsx'
import { parse } from './model.ts'
import { LoanSummary } from './LoanSummary.tsx'
import { SalePermission } from './SalePermission.tsx'
import { BuyerSearch } from './BuyerSearch.tsx'
import { useState } from 'react'
import { toFunctionSelector, zeroAddress } from 'viem'
import { exact, pct } from './model.ts'
import { localTime } from './waitTime.ts'
import type { Intent, State } from './management.ts'
import { Help } from './help/Guide.tsx'
type Choice = { open: boolean; refusals: { reason: string; reopensAt: bigint }[] }
const labels = new Map<string, string>([
  [toFunctionSelector('AdvancesDisabled()'), 'Advances are off on this network'],
  [toFunctionSelector('SaleLoanPastMaturity()'), 'Maturity reached'],
  [toFunctionSelector('AdvanceLoanPastDue(uint256,uint256)'), 'Maturity reached'],
  [toFunctionSelector('SaleListingWindowInvalid()'), 'Listing window unavailable'],
  [toFunctionSelector('SaleRelistCooldownActive(uint64)'), 'Listing cooldown'],
  [toFunctionSelector('PositionCoolingDown(uint256,uint64,uint64)'), 'Position cooldown'],
  [toFunctionSelector('AdvanceLocksPosition(uint256)'), 'Advance outstanding'],
  [toFunctionSelector('SaleOfferAlreadyExists()'), 'Already listed'],
  [toFunctionSelector('OffsetActiveOnLoan()'), 'Offset active'],
  [toFunctionSelector('EnforcedPause()'), 'Protocol paused'],
])
function verdict(choice: Choice, locale: import('./language.ts').Language) {
  const l = lenderText(locale)
  if (choice.open && !choice.refusals.length) return l('Eligible for a quote')
  return (
    choice.refusals
      .map(
        ({ reason, reopensAt }) =>
          l(labels.get(reason.slice(0, 10)) ?? 'Restricted by protocol') +
          (reopensAt > 0n && reopensAt <= 8640000000000n
            ? ' · ' + l('Earliest change') + ' ' + new Date(Number(reopensAt) * 1000).toLocaleString(locale)
            : ''),
      )
      .join(' · ') || l('Unavailable')
  )
}
type Props = { s: State; review: (i: Intent) => void }
function Exit({ s, review }: Props) {
  const locale = useContext(DisplayLanguage)
  const l = lenderText(locale)
  const [rate, setRate] = useField('saleRate'),
    [hours, setHours] = useField('saleHours'),
    [amount, setAmount] = useField('advance'),
    [repayment, setRepayment] = useField('repayment'),
    [consent, agree] = useState(false)
  const [kind, setKind] = useState(1),
    [ref, setRef] = useState(''),
    [slot, setSlot] = useState('')
  const { options, listing, bounds, debt, p } = s
  const coin = p.pair.coin
  const field = (label: string, value: string, set: (v: string) => void, address = false) => (
    <label>
      {l(label)}
      <input
        placeholder={address ? '0x…' : label === 'Slot index' ? '0–255' : undefined}
        inputMode={address ? 'text' : 'decimal'}
        value={value}
        onChange={(e) => set(e.target.value)}
        autoComplete="off"
      />
    </label>
  )
  const address = (
    <>
      {field('Slot owner', ref, setRef, true)}
      {field('Slot index', slot, setSlot)}
    </>
  )
  return (
    <>
      {listing !== undefined && listing > 0n && (
        <section data-task="listing" tabIndex={-1}>
          <strong>{l('Listing #')}{String(listing)}</strong>
          {bounds?.[0] && (
            <small>
              {l('Minimum net')} {exact(bounds[1])} {coin} · {l('Held up to')} {exact(bounds[2])} {coin} · {l('Expires')}{' '}
              {localTime(bounds[3], locale)}
            </small>
          )}
          <button onClick={() => review({ kind: 'cancel' })}>{l('Review cancellation')}</button>
        </section>
      )}
      {debt?.[0].open && (
        <section data-task="debt" tabIndex={-1}>
          <strong>
            {l('Advance outstanding')} <Help topic="lending/advance" />
          </strong>
          <small>
            {exact(debt[0].principalOwed)} {coin} {l('Principal')} + {exact(debt[1])} {l('Interest')} · {pct(debt[0].rateBps)} APR
          </small>
          <small>
            {l('Interest can accrue before confirmation. The maximum can exceed the current debt. Only the amount owed is taken if lower.')}
          </small>
          {field(l('Maximum from vault') + ' · ' + coin, repayment, setRepayment)}
          <button onClick={() => review({ kind: 'repayAdvance', amount: repayment })}>{l('Review advance repayment')}</button>
        </section>
      )}
      {s.dates && s.at >= s.dates[2] ? (
        <small>{l('New sales, listings and advances closed at maturity.')}</small>
      ) : !options ? (
        <small>{l('Early access checks unavailable')}</small>
      ) : (
        <>
          <strong data-task="sale" tabIndex={-1}>
            {l('Lender options')} <Help topic="lending/exit" />
          </strong>
          {(['sellNow', 'sellAtMyPrice', 'borrowAgainstIt'] as const).map((key, i) => {
            const choice = options[key],
              label = ['Sell now', 'List at a price', 'Take an advance'][i]
            return (
              <details
                key={key}
                name="exit-choice"
                data-task={i === 2 ? 'advance' : undefined}
                onToggle={(e) => {
                  if (!e.currentTarget.open) {
                    setRef('')
                    setSlot('')
                    agree(false)
                  }
                }}
              >
                <summary>
                  {l(label)}
                  <small>
                    {choice.open
                      ? l([
                          'Transfer the whole position to one buyer',
                          'Set a sale rate and an expiry. A buyer may fill the listing.',
                          'Receive funds in your vault and owe a separate debt',
                        ][i])
                      : verdict(choice, locale)}
                  </small>
                </summary>
                {choice.open && (
                  <section>
                    {i === 0 ? (
                      <>
                        <strong>
                          {l('Transfer this position')} <Help topic="lending/buyers" />
                        </strong>
                        <small>{l('One buyer receives the whole position. The borrower’s terms stay unchanged.')}</small>
                        <BuyerSearch s={s} review={review} />
                        <details>
                          <summary>{l('Enter buyer details manually')}</summary>
                          <small>
                            {l('Use a buy offer number, or the funding wallet and the number of its rule for this pair.')}
                          </small>
                          <label>
                            {l('Buyer source')}
                            <select
                              value={kind}
                              onChange={(e) => {
                                setKind(Number(e.target.value))
                                setRef('')
                                setSlot('')
                              }}
                            >
                              <option value={1}>{l('Buy offer')}</option>
                              <option value={2}>{l('Buying slot')}</option>
                              <option value={0}>{l('Takeover slot')}</option>
                            </select>
                          </label>
                          {kind === 1 ? field('Buy offer number', ref, setRef) : address}
                          <button onClick={() => review({ kind: 'sell', sources: [{ kind, ref, slot }] })}>
                            {l('Review sale')}
                          </button>
                        </details>
                      </>
                    ) : i === 1 ? (
                      <>
                        <strong>
                          {l('Listing terms')} <Help topic="lending/listing" />
                        </strong>
                        <small>{l('The sale rate sets the buyer’s price. The loan APR stays unchanged.')}</small>
                        {field('Sale APR (%)', rate, (x) => {
                          setRate(x)
                          agree(false)
                        })}
                        {field('Listing hours · 1–720', hours, (x) => {
                          setHours(x)
                          agree(false)
                        })}
                        <ListingEstimate s={s} rate={rate} hours={hours} />
                        <label>
                          <input type="checkbox" checked={consent} onChange={(e) => agree(e.target.checked)} /> {l('I accept the risks and terms of listing my whole position, including a possible discount and transfer of held funds.')}
                        </label>
                        <button disabled={!consent} onClick={() => review({ kind: 'list', rate, hours, consent })}>
                          {l('Review listing')}
                        </button>
                      </>
                    ) : (
                      <>
                        <small>
                          <Help topic="lending/advance" />
                          {l('Ceiling')} {exact(options.advanceCeiling)} {coin} · {l('Before slot checks. An advance creates debt and restricts sales.')}
                        </small>
                        {field(l('Advance amount') + ' · ' + coin, amount, setAmount)}
                        <Providers key={amount} s={s} n={parse(amount)} review={review} />
                        <details>
                          <summary>{l('Enter provider details manually')}</summary>
                          <small>{l('Use the wallet address and slot number supplied by the provider.')}</small>
                          {address}
                          <button onClick={() => review({ kind: 'advance', amount, source: { kind: 2, ref, slot } })}>
                            {l('Review advance')}
                          </button>
                        </details>
                      </>
                    )}
                  </section>
                )}
              </details>
            )
          })}
        </>
      )}
    </>
  )
}
export function Management({ s, review }: Props) {
  const t = useDisplayText()
  const locale = useContext(DisplayLanguage)
  const l = lenderText(locale)
  const { loan, p, dates, window, stage, extension, defaultable, finish, split } = s
  return (
    <div className="management">
      <div className="between">
        <strong>
          {t(stage)} <Help topic="portfolio/deadlines" />
        </strong>
        <small>{t('Block')} {String(s.block)}</small>
      </div>
      {dates && (
        <>
          <LoanSummary s={s} />
          <LoanTasks s={s} />
          {dates[1] > 0n && <small>{l('Pause credit')} · {String(dates[1])} {l('seconds')}</small>}
          {s.at > dates[3] ? (
            <section>
              <p>
                {l('Ordinary repayment closed.')} <Help topic="portfolio/settlement" />{' '}
                {defaultable === undefined
                  ? l('Default eligibility unavailable.')
                  : defaultable
                    ? l('Eligible for a default check. Settlement has not completed.')
                    : l('Default unavailable.')}{' '}
                {l('A sale or fallback can follow.')}{' '}
              </p>
              {defaultable && <button onClick={() => review({ kind: 'default' })}>{l('Review default settlement')}</button>}
            </section>
          ) : (
            <>
              {s.at > dates[2] && <p>{l('Late charges can accrue until settlement.')}</p>}
              {window ? (
                <details>
                  <summary>
                    {t('Renewal window')}
                    <small>
                      {s.at < window[0]
                        ? t('Opens') + ' ' + localTime(window[0], locale)
                        : s.at > window[1]
                          ? t('Window ended')
                          : extension
                            ? t('Terms available')
                            : t('No verified extension')}
                    </small>
                  </summary>
                  <strong>
                    {t('Extension terms')} <Help topic="portfolio/extension" />
                  </strong>
                  <small>
                    {localTime(window[0], locale)} – {localTime(window[1], locale)}
                  </small>
                  {window[2] !== zeroAddress && <p>{l('An asset is paused.')}</p>}
                  <RenewalChecks s={s} />
                  {extension ? (
                    <>
                      <p>
                        {String(extension.durationDays)} {t('days')} · {pct(Number(extension.rateBps))} APR · {l('Additional fee capped at')} {exact(extension.maxExtensionFee)} {p.pair.coin} · {l('Interest and late charges can also apply.')}
                      </p>
                      <button onClick={() => review({ kind: 'extend' })}>{t('Review extension')}</button>
                    </>
                  ) : s.checks?.reason || s.checks?.aboveLimit ? null : (
                    <p>{l('Extension eligibility could not be verified.')}</p>
                  )}
                </details>
              ) : (
                <small>{t('Renewal window unavailable')}</small>
              )}
            </>
          )}
          {!p.borrower && (
            <>
              <Exit s={s} review={review} />
              <SalePermission s={s} review={review} />
            </>
          )}
        </>
      )}
      {loan.status === 4 && (
        <>
          <small>
            <Help topic="portfolio/settlement" />{' '}
            {finish?.[2] ? l('In-kind completion date') + ' · ' + localTime(finish[2], locale) : l('Completion date unavailable')}
          </small>
          <p>
            {l('The lender can claim before that date. A borrower payment or collateral addition can change settlement only if confirmed in time. Added collateral may stay pledged without restoring the loan.')}
          </p>
          {split?.[5] ? (
            <>
              <strong>{l('Recorded split')} · <bdi>{p.pair.pledge}</bdi></strong>
              <dl className="reviewFigures">
                <div><dt>{l('Lender')}</dt><dd><bdi>{exact(split[0])}</bdi></dd></div>
                <div><dt>{l('Borrower')}</dt><dd><bdi>{exact(split[2])}</bdi></dd></div>
                <div><dt>{l('Protocol')}</dt><dd><bdi>{exact(split[1])}</bdi></dd></div>
              </dl>
              {!p.borrower && <button onClick={() => review({ kind: 'claim' })}>{l('Review fallback claim')}</button>}
              {!p.borrower && !split[6] && (
                <button onClick={() => review({ kind: 'retry' })}>{l('Review claim with swap retry')}</button>
              )}
              {finish?.[3] && <button onClick={() => review({ kind: 'finish' })}>{l('Review in-kind completion')}</button>}
            </>
          ) : (
            <small>{l('Settlement record unavailable')}</small>
          )}
        </>
      )}
      {[2, 5].includes(loan.status) && (
        <button onClick={() => review({ kind: 'claim' })}>{l('Review settlement claim')}</button>
      )}
      {loan.status === 3 && <small>{l('This position is settled.')}</small>}
    </div>
  )
}
