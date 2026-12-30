import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getSupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../../shared/copy/useCopy';
import { ContactPicker } from '../../shared/contacts/ContactPicker';
import { marketKey } from '../../shared/desk/markets';
import {
  balanceText,
  checkTicket,
  DEFAULT_TICKET,
  OPEN_TO_ALL_CHOICES,
  openToAllAt,
  openToAllAtForExpiry,
  listOpenAt,
  listOpenAtForExpiry,
  sentOpenToAll,
  sentPublish,
  sentFillMode,
  signsOrder,
  stakeField,
  TICKET_EXPIRIES,
  ticketDraft,
  ticketMode,
  ticketTakers,
  type OpenToAllChoice,
  type TakerError,
  type TicketBlocker,
  type TicketExpiry,
  type TicketInput,
  type TicketMarket,
  type TicketMode,
} from '../../shared/desk/ticket';
import { readSignTerms, signDraftFrom, signedFormatOf, type SignDraft, type SignTerms } from '../../shared/desk/signNew';
import { useCapabilities } from '../../shared/capability/CapabilityContext';
import { refusalFromError } from '../../shared/eligibility/refusal';
import { readTreasuryFeeBps } from '../../shared/offers/reads';
import { lifRateText } from '../../shared/offers/initiationFee';
import { PairReadinessHint } from '../../shared/risk/PairReadinessHint';
import { PostOffer } from '../../shared/post/PostOffer';
import { FILL_MODES, lenderPostFigures, postFigures, type FillMode, type ParseError, type PostSide } from '../../shared/post/postModel';
import { shownSettingsVersion } from '../../shared/tx/settingsVersion';
import { readPostFormInputs, type PostDraft } from '../../shared/post/postReview';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { assetName, tokenAmount, useTokenMeta, type TokenMetaMap } from '../../shared/reads/tokens';
import { TermsPrompt } from '../../shared/terms/TermsPrompt';
import { useTerms } from '../../shared/terms/useTerms';
import { useTermsGate } from '../../shared/terms/useTermsGate';
import { useStoredValue } from '../../shared/tx/txStore';
import { useMounted } from '../../shared/tx/useReviewRefresh';
import { FormField } from '../../shared/ui/FormField';
import { formatBps } from '../../shared/ui/format';
import { SeveralTakers } from './SeveralTakers';
import { SignOrder } from './SignOrder';
import type { TakerListProblem } from '../../shared/desk/takerList';

type Hex = `0x${string}`;

const FILL_LABEL: Readonly<Record<FillMode, CopyKey>> = { partial: 'ticket.fillPartial', aon: 'ticket.fillAon', ioc: 'ticket.fillIoc' };
const EXPIRY_LABEL: Readonly<Record<TicketExpiry, CopyKey>> = {
  '1d': 'request.expiry1d',
  '7d': 'request.expiry7d',
  '30d': 'request.expiry30d',
  never: 'request.expiryNeverOption',
};
const MODE_LABEL: Readonly<Record<TicketMode, Record<PostSide, CopyKey>>> = {
  post: { lender: 'ticket.modePostLend', borrower: 'ticket.modePostBorrow' },
  sign: { lender: 'ticket.modeSignLend', borrower: 'ticket.modeSignBorrow' },
  private: { lender: 'ticket.modePrivate', borrower: 'ticket.modePrivate' },
};
const OPEN_TO_ALL_LABEL: Readonly<Record<OpenToAllChoice, CopyKey>> = {
  off: 'ticket.openToAllOff',
  '1h': 'ticket.openToAll1h',
  '1d': 'ticket.openToAll1d',
  '3d': 'ticket.openToAll3d',
  '7d': 'ticket.openToAll7d',
};
const TAKER_TEXT: Readonly<Record<TakerError, CopyKey>> = {
  empty: 'ticket.takerEmpty',
  invalid: 'ticket.takerInvalid',
  zero: 'ticket.takerZero',
  self: 'ticket.takerSelf',
};
const LIST_TEXT: Readonly<Record<Exclude<TakerListProblem['kind'], 'tooMany'>, CopyKey>> = {
  empty: 'ticket.listFew',
  notAddress: 'ticket.listNotAddress',
  zero: 'ticket.listNotAddress',
  maker: 'ticket.listSelf',
  duplicate: 'ticket.listTwice',
};
const PARSE_TEXT: Readonly<Record<Exclude<ParseError, 'decimals'>, CopyKey>> = {
  empty: 'ticket.errEmpty',
  invalid: 'ticket.errInvalid',
  zero: 'ticket.errZero',
};

/** The store key one market's ticket, its review and its tracker live
 *  under: a review belongs to the market it was typed for, so changing
 *  market never carries a consent across (RB-REVIEW). */
export function ticketKey(m: TicketMarket): string {
  return `desk.ticket:${marketKey(m)}`;
}

/**
 * OFF-74 — the desk's order ticket: an exact-rate offer (lender) or request
 * (borrower) on the market the desk shows, posted through the guided flows'
 * own review (`PostOffer`), so the Risk and Terms consent, the dry run, the
 * risk warning and the measured outcome are theirs. The ticket states the
 * terms it does not let the reader change, the fee at today's list rates,
 * and only the first thing in the way, beneath the action. "Fill to
 * balance" types the wallet's whole balance of what posting locks, exactly.
 * OFF-59: in sign mode the same ticket is signed without gas and listed on
 * the offer book instead (`SignOrder`): one size, all or none, lapsing at
 * its expiry, its stake drawn from the signer's own vault at a fill.
 */
export function OrderTicket({
  market,
  marketLabel,
  inline,
  own,
  worldChainId,
  copy,
}: {
  market: TicketMarket;
  marketLabel: string;
  inline?: { side: PostSide; flowKey: string };
  own: OwnStateClient | null;
  /** The network the desk shows; the ticket posts only on that one. */
  worldChainId: number;
  copy: CopyAccess;
}) {
  const { text, format } = copy;
  const marketSide = inline?.side;
  const key = inline?.flowKey ?? ticketKey(market);
  const [stored, setStored] = useStoredValue<TicketInput>(`${key}:input`);
  const [draft, setDraft] = useStoredValue<PostDraft>(`${key}:draft`);
  const [pendingDraft, setPendingDraft] = useStoredValue<PostDraft>(`${key}:pending`);
  const [signDraft, setSignDraft] = useStoredValue<SignDraft>(`${key}:sign`);
  const [opening, setOpening] = useState<string | null>(null);
  const input: TicketInput = stored ?? (marketSide
    ? { ...DEFAULT_TICKET, side: marketSide, expiry: '1d', fillMode: 'partial' }
    : DEFAULT_TICKET);
  const set = (patch: Partial<TicketInput>) => setStored({ ...input, ...patch });
  const mode = ticketMode(input);
  const signing = signsOrder(mode);
  /** #4204 — signed for one named wallet and shared by link; #4811 — or for
   *  several contacts, each with its own link. */
  const privately = mode === 'private';
  const several = privately && input.takers === 'several';

  const walletChain = getSupportedChain(own?.chainId);
  const sameNetwork = walletChain !== null && own !== null && own.chainId === worldChainId;
  const diamond = (walletChain?.diamondAddress ?? '0x') as Hex;
  const lender = input.side === 'lender';
  const stakeAsset = lender ? market.lending : market.collateral;
  const inputs = useOwnRead(['deskTicket', 'inputs', stakeAsset.toLowerCase()], (c) => readPostFormInputs(c, diamond, own!.account, stakeAsset), {
    enabled: sameNetwork,
  });
  const share = useOwnRead(['deskTicket', 'share', diamond], (c) => readTreasuryFeeBps(c, diamond), { enabled: sameNetwork && lender });
  const metaRead = useTokenMeta([market.lending, market.collateral]);
  const meta: TokenMetaMap | null = metaRead.data;
  const terms = useTerms();
  const termsGate = useTermsGate(`${key}.terms`, walletChain, own);
  // #4810 — which signed-order format this network's protocol takes, from
  // its own loupe (the snapshot is the wallet's network, the one a signed
  // ticket needs).
  const capabilities = useCapabilities();
  const signedFormat = capabilities.chainId === worldChainId ? signedFormatOf(capabilities.caps?.routedSelectors, capabilities.error) : 'reading';

  const lendingDecimals = meta?.[market.lending.toLowerCase()]?.decimals ?? null;
  const collateralDecimals = meta?.[market.collateral.toLowerCase()]?.decimals ?? null;
  const decimals =
    metaRead.state === 'failed'
      ? { failed: metaRead.error ?? 'no answer' }
      : metaRead.state === 'reading'
        ? null
        : lendingDecimals === null || collateralDecimals === null
          ? { failed: text('ticket.decimalsUnread') }
          : { lending: lendingDecimals, collateral: collateralDecimals };
  const config = inputs.state === 'failed' ? { failed: inputs.error ?? 'no answer' } : inputs.data ? { maxDurationDays: inputs.data.maxDurationDays } : null;
  const check = checkTicket(input, {
    connected: own !== null,
    sameNetwork,
    market,
    config,
    decimals,
    terms: terms.state === 'failed' ? { failed: terms.error ?? 'no answer' } : terms.state === 'ready' ? 'ready' : 'loading',
    viewer: own?.account ?? null,
    signedFormat,
  });

  const lendingSymbol = assetName(market.lending, meta);
  const collateralSymbol = assetName(market.collateral, meta);
  const amountOf = (v: bigint, asset: Hex) => tokenAmount(v, asset, meta, format);
  const balance = inputs.data?.balance ?? null;
  const stakeDecimals = lender ? lendingDecimals : collateralDecimals;

  // Only the latest submission, from a ticket still on screen for the same
  // wallet and network, opens a review.
  const mounted = useMounted();
  const attempt = useRef(0);
  const identity = own ? `${own.chainId}:${own.account.toLowerCase()}` : null;
  const identityNow = useRef(identity);
  useEffect(() => {
    identityNow.current = identity;
  }, [identity]);
  /** What an order signs beside its terms, the settings version last: the
   *  reader is told of a new one before a review opens on it. */
  const readTerms = async (rail: OwnStateClient, d: PostDraft): Promise<SignTerms> => {
    const { value } = await rail.read((c) => readSignTerms(c, diamond, rail.account, d.side, { lending: d.pair.lending, collateral: d.pair.collateral }));
    return { ...value, settingsVersion: await shownSettingsVersion(rail, diamond) };
  };

  const review = async (e: FormEvent) => {
    e.preventDefault();
    if (!check.ok || own === null) return;
    setOpening(null);
    const mine = ++attempt.current;
    const askedFor = identity;
    const current = () => mounted.current && attempt.current === mine && identityNow.current === askedFor;
    try {
      // The expiry is fixed from the chain's own clock now, so a re-read of
      // the review never moves the deadline under a consent.
      const block = await own.read((c) => c.getBlock({ blockTag: 'latest' }));
      if (!current()) return;
      const next = ticketDraft(input, check, market, block.value.timestamp, !!marketSide);
      // The order a signed review shows is built now, so what is reviewed
      // is what the wallet signs.
      // #3327: the fee caps and the cancel floor are read now, so the order
      // signs the fees the review shows and a nonce the floor has not burned.
      const signTerms = signing ? await readTerms(own, next) : null;
      if (!current()) return;
      const signed =
        signTerms !== null
          ? signDraftFrom(next, own.chainId, own.account, signTerms, {
              taker: check.taker,
              listed: check.listed,
              listOpenAt: listOpenAt(input, block.value.timestamp),
              openToAllAt: openToAllAt(input, block.value.timestamp),
              publish: sentPublish(input),
            })
          : null;
      // OFF-35: an offer is new exposure, so Terms not yet accepted are
      // accepted before its review opens.
      if (terms.data?.kind === 'needed') {
        setPendingDraft(next);
        termsGate.start(terms.data);
        return;
      }
      if (signed !== null) setSignDraft(signed);
      else setDraft(next);
    } catch (err) {
      if (current()) setOpening(refusalFromError(err).reason);
    }
  };

  const termsOpen = termsGate.session !== null;
  const blockerText = check.ok
    ? null
    : blockerSentence(check.blocker, { lendingSymbol, collateralSymbol, lendingDecimals, collateralDecimals, term: market.durationDays }, copy);
  const blockedField = !check.ok && check.blocker.code === 'field' ? check.blocker.field : null;
  // A partial or immediate-or-cancel ticket takes a smallest single fill.
  const parted = sentFillMode(input) !== 'aon';
  const figures =
    check.ok && inputs.data
      ? lender
        ? share.data !== null
          ? { kind: 'lender' as const, f: lenderPostFigures(check.amount, check.rateBps, market.durationDays, inputs.data.lif, share.data) }
          : null
        : // Taken directly, a request lends its smallest amount.
          { kind: 'borrower' as const, f: postFigures(check.minFill, check.rateBps, market.durationDays, inputs.data.lif) }
      : null;

  return (
    <section className="home-section" aria-labelledby="desk-ticket-title" data-testid="desk-ticket" data-market={marketKey(market)} data-reviewing={draft !== null || termsOpen}>
      <h2 id="desk-ticket-title">{text(marketSide ? (lender ? 'markets.newOffer' : 'markets.newRequest') : 'ticket.title')}</h2>
      {!marketSide && <p className="tier-b">{format('ticket.lead', { market: marketLabel })}</p>}
      {marketSide && sameNetwork && walletChain && own && draft === null && !termsOpen && (
        <PairReadinessHint chain={walletChain} own={own} lending={market.lending} collateral={market.collateral} meta={meta} />
      )}
      {termsOpen && termsGate.session && walletChain && own && (
        <TermsPrompt
          asker={text('ticket.asker')}
          gate={termsGate}
          session={termsGate.session}
          chain={walletChain}
          own={own}
          onAccepted={() => {
            termsGate.end();
            const waiting = pendingDraft;
            setPendingDraft(null);
            if (waiting === null) return;
            if (!signing) {
              setDraft(waiting);
              return;
            }
            // The fee caps and the cancel floor are read when the review
            // opens, never carried across the Terms step.
            readTerms(own, waiting)
              .then((t) => {
                // Who may take it is read from the ticket as it stands: the form
                // is not shown while the Terms are asked.
                const takers = ticketTakers(input, own.account);
                if (!takers.ok) return;
                if (mounted.current) {
                  setSignDraft(
                    signDraftFrom(waiting, own.chainId, own.account, t, {
                      taker: takers.taker,
                      listed: takers.listed,
                      // #4810 — counted from the clock the draft's expiry was.
                      listOpenAt: listOpenAtForExpiry(input, waiting.expiresAt),
                      openToAllAt: openToAllAtForExpiry(input, waiting.expiresAt),
                      publish: sentPublish(input),
                    }),
                  );
                }
              })
              .catch((err) => {
                if (mounted.current) setOpening(refusalFromError(err).reason);
              });
          }}
          onClose={() => {
            setPendingDraft(null);
            termsGate.end();
          }}
        />
      )}
      {draft !== null && walletChain && own && (
        <PostOffer
          flowKey={key}
          draft={draft}
          chain={walletChain}
          own={own}
          meta={meta}
          terms={terms.data}
          onEdit={() => setDraft(null)}
          onClose={(posted) => {
            setDraft(null);
            if (posted) setStored({ ...DEFAULT_TICKET, side: input.side, expiry: input.expiry, fillMode: input.fillMode, mode });
          }}
        />
      )}
      {signDraft !== null && walletChain && own && (
        <SignOrder
          flowKey={key}
          sign={signDraft}
          chain={walletChain}
          own={own}
          meta={meta}
          terms={terms.data}
          copy={copy}
          onEdit={() => setSignDraft(null)}
          onClose={(listed) => {
            setSignDraft(null);
            if (listed) setStored({ ...DEFAULT_TICKET, side: input.side, expiry: input.expiry, fillMode: input.fillMode, mode });
          }}
        />
      )}
      {draft === null && signDraft === null && !termsOpen && (
        <form className="request-form" onSubmit={review} noValidate data-testid="desk-ticket-form">
          {!marketSide && <fieldset className="choice-group" data-testid="desk-ticket-side">
            <legend>{text('ticket.sideLabel')}</legend>
            {(['lender', 'borrower'] as const satisfies readonly PostSide[]).map((s) => (
              <label key={s} className="choice">
                <input type="radio" name="desk-ticket-side" value={s} checked={input.side === s} onChange={() => set({ side: s })} />
                <span>{text(s === 'lender' ? 'ticket.sideLend' : 'ticket.sideBorrow')}</span>
              </label>
            ))}
          </fieldset>}
          <div className="request-grid">
            <FormField label={format(lender ? 'ticket.amountLend' : 'ticket.amountBorrow', { symbol: lendingSymbol })} error={null}>
              {({ id, describedBy }) => (
                <div className="input-with-action">
                  <input
                    id={id}
                    inputMode="decimal"
                    autoComplete="off"
                    aria-describedby={describedBy}
                    aria-invalid={blockedField === 'amount'}
                    value={input.amount}
                    onChange={(e) => set({ amount: e.target.value })}
                    data-testid="desk-ticket-amount"
                  />
                  {!signing && stakeField(input.side) === 'amount' && (
                    <FillToBalance balance={balance} decimals={stakeDecimals} onFill={(v) => set({ amount: v })} copy={copy} />
                  )}
                </div>
              )}
            </FormField>
            <FormField
              label={format(lender ? 'ticket.collateralLend' : 'ticket.collateralBorrow', { symbol: collateralSymbol })}
              hint={parted ? text(lender ? 'ticket.collateralHintPartLend' : 'ticket.collateralHintPartBorrow') : undefined}
              error={null}
            >
              {({ id, describedBy }) => (
                <div className="input-with-action">
                  <input
                    id={id}
                    inputMode="decimal"
                    autoComplete="off"
                    aria-describedby={describedBy}
                    aria-invalid={blockedField === 'collateral'}
                    value={input.collateral}
                    onChange={(e) => set({ collateral: e.target.value })}
                    data-testid="desk-ticket-collateral"
                  />
                  {!signing && stakeField(input.side) === 'collateral' && (
                    <FillToBalance balance={balance} decimals={stakeDecimals} onFill={(v) => set({ collateral: v })} copy={copy} />
                  )}
                </div>
              )}
            </FormField>
            <FormField label={text(marketSide ? 'markets.rate' : lender ? 'ticket.rateLend' : 'ticket.rateBorrow')} hint={marketSide ? undefined : text('ticket.rateHint')} error={null}>
              {({ id, describedBy }) => (
                <input
                  id={id}
                  inputMode="decimal"
                  autoComplete="off"
                  aria-describedby={describedBy}
                  aria-invalid={!check.ok && check.blocker.code === 'rate'}
                  value={input.rate}
                  onChange={(e) => set({ rate: e.target.value })}
                  data-testid="desk-ticket-rate"
                />
              )}
            </FormField>
          </div>
          {signing && (
            <p className="tier-b" data-testid="desk-ticket-sign-vault">
              {text(lender ? 'ticket.signVaultLend' : 'ticket.signVaultBorrow')}
            </p>
          )}
          {!signing && balance !== null && (
            <p className="tier-b" data-testid="desk-ticket-balance">
              {format(lender ? 'ticket.balanceLend' : 'ticket.balanceBorrow', { have: amountOf(balance, stakeAsset) })}
            </p>
          )}
          {marketSide ? <>
            <label className="market-expiry">
              {text(lender ? 'ticket.expiryLend' : 'ticket.expiryBorrow')}
              <select value={input.expiry} onChange={e => set({ expiry: e.target.value as TicketExpiry })}>
                {TICKET_EXPIRIES.map(x => <option key={x} value={x}>{text(EXPIRY_LABEL[x])}</option>)}
              </select>
            </label>
            <label className="choice">
              <input type="checkbox" checked={parted} onChange={e => set({ fillMode: e.target.checked ? 'partial' : 'aon' })} />
              {text('markets.allowPartial')}
            </label>
          </> : <>
            <fieldset className="choice-group" data-testid="desk-ticket-expiry">
              <legend>{text(lender ? 'ticket.expiryLend' : 'ticket.expiryBorrow')}</legend>
              {TICKET_EXPIRIES.map((x) => (
                <label key={x} className="choice">
                  <input type="radio" name="desk-ticket-expiry" value={x} checked={input.expiry === x} onChange={() => set({ expiry: x })} />
                  <span>{text(EXPIRY_LABEL[x])}</span>
                </label>
              ))}
            </fieldset>
            {signing ? (
              <p className="tier-b" data-testid="desk-ticket-sign-shape">
                {text('ticket.signShape')}
              </p>
            ) : (
              <fieldset className="choice-group" data-testid="desk-ticket-fill">
                <legend>{text('request.fillLabel')}</legend>
                {FILL_MODES.map((m) => (
                  <label key={m} className="choice">
                    <input type="radio" name="desk-ticket-fill" value={m} checked={input.fillMode === m} onChange={() => set({ fillMode: m })} />
                    <span>{text(FILL_LABEL[m])}</span>
                  </label>
                ))}
              </fieldset>
            )}
          </>}
          {parted && (
            <FormField
              label={format('ticket.minFillLabel', { symbol: lendingSymbol })}
              hint={text(lender ? 'ticket.minFillHintLend' : 'ticket.minFillHintBorrow')}
              error={null}
            >
              {({ id, describedBy }) => (
                <input
                  id={id}
                  inputMode="decimal"
                  autoComplete="off"
                  aria-describedby={describedBy}
                  aria-invalid={blockedField === 'minFill' || (!check.ok && check.blocker.code === 'min-fill')}
                  value={input.minFill}
                  onChange={(e) => set({ minFill: e.target.value })}
                  data-testid="desk-ticket-min-fill"
                />
              )}
            </FormField>
          )}
          {!marketSide && <fieldset className="choice-group" data-testid="desk-ticket-mode">
            <legend>{text('ticket.modeLabel')}</legend>
            {(['post', 'sign', 'private'] as const satisfies readonly TicketMode[]).map((m) => (
              <label key={m} className="choice">
                <input type="radio" name="desk-ticket-mode" value={m} checked={mode === m} onChange={() => set({ mode: m })} />
                <span>{text(MODE_LABEL[m][lender ? 'lender' : 'borrower'])}</span>
              </label>
            ))}
          </fieldset>}
          {privately && (
            <fieldset className="choice-group" data-testid="desk-ticket-takers">
              <legend>{text('ticket.takersLabel')}</legend>
              {(['one', 'several'] as const).map((t) => (
                <label key={t} className="choice">
                  <input type="radio" name="desk-ticket-takers" value={t} checked={(input.takers ?? 'one') === t} onChange={() => set({ takers: t })} />
                  <span>{text(t === 'one' ? 'ticket.takersOne' : 'ticket.takersSeveral')}</span>
                </label>
              ))}
            </fieldset>
          )}
          {several && <SeveralTakers input={input} set={set} viewer={own?.account ?? null} copy={copy} />}
          {privately && !several && (
            <FormField label={text(lender ? 'ticket.takerLend' : 'ticket.takerBorrow')} hint={text('ticket.takerHint')} error={null}>
              {({ id, describedBy }) => (
                <input
                  id={id}
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby={describedBy}
                  aria-invalid={!check.ok && check.blocker.code === 'taker'}
                  value={input.taker ?? ''}
                  onChange={(e) => set({ taker: e.target.value })}
                  data-testid="desk-ticket-taker"
                />
              )}
            </FormField>
          )}
          {privately && !several && <ContactPicker value={input.taker ?? ''} onPick={(taker) => set({ taker })} copy={copy} />}
          {privately && (
            <fieldset className="choice-group" data-testid="desk-ticket-open-to-all">
              <legend>{text('ticket.openToAllLabel')}</legend>
              {OPEN_TO_ALL_CHOICES.map((x) => (
                <label key={x} className="choice">
                  <input type="radio" name="desk-ticket-open-to-all" value={x} checked={sentOpenToAll(input) === x} onChange={() => set({ openToAll: x })} />
                  <span>{text(several && x === 'off' ? 'ticket.openToAllOffSeveral' : OPEN_TO_ALL_LABEL[x])}</span>
                </label>
              ))}
            </fieldset>
          )}
          {privately && sentOpenToAll(input) !== 'off' && (
            <p className="consent tier-b">
              <label>
                <input type="checkbox" checked={sentPublish(input)} onChange={(e) => set({ publish: e.target.checked })} data-testid="desk-ticket-publish" />
                <span>{text('ticket.publishLabel')}</span>
              </label>
            </p>
          )}
          <p className="tier-b" data-testid="desk-ticket-fixed">
            {marketSide ? text('markets.flexible') : format('ticket.fixed', { days: String(market.durationDays) })}
          </p>
          {figures !== null && (
            <p className="tier-b" data-testid="desk-ticket-fees" aria-live="polite">
              {figures.kind === 'lender'
                ? format('ticket.feesLend', {
                    lif: lifRateText(inputs.data!.lif, market.durationDays),
                    share: formatBps(share.data!),
                    back: amountOf(figures.f.backAtDue, market.lending),
                  })
                : format('ticket.feesBorrow', {
                    lif: lifRateText(inputs.data!.lif, market.durationDays),
                    receive: amountOf(figures.f.received, market.lending),
                    owe: amountOf(figures.f.owedAtDue, market.lending),
                  })}
            </p>
          )}
          {check.ok && lender && share.state === 'failed' && (
            <p className="tier-a" data-testid="desk-ticket-share-unread">
              {format('ticket.shareUnread', { reason: share.error ?? 'no answer' })}
            </p>
          )}
          {opening !== null && (
            <p className="tier-a" role="alert">
              {format('flow.unreadable', { reason: opening })}
            </p>
          )}
          <div className="thumb-action">
            <div className="thumb-buttons">
              <button type="submit" className="btn btn-primary" disabled={!check.ok} data-testid="desk-ticket-review">
                {text(privately ? 'ticket.reviewPrivate' : signing ? 'ticket.reviewSign' : lender ? 'ticket.reviewLend' : 'ticket.reviewBorrow')}
              </button>
            </div>
            {blockerText !== null && (
              <p className="tier-a" data-testid="desk-ticket-blocker" data-code={check.ok ? '' : check.blocker.code} aria-live="polite">
                {blockerText}
              </p>
            )}
          </div>
        </form>
      )}
    </section>
  );
}

function FillToBalance({
  balance,
  decimals,
  onFill,
  copy,
}: {
  balance: bigint | null;
  decimals: number | null;
  onFill: (v: string) => void;
  copy: CopyAccess;
}) {
  if (balance === null || decimals === null || balance === 0n) return null;
  return (
    <button type="button" className="btn" onClick={() => onFill(balanceText(balance, decimals))} data-testid="desk-ticket-fill-balance">
      {copy.text('ticket.fillBalance')}
    </button>
  );
}

/** The first blocker as one sentence the reader can act on. */
function blockerSentence(
  b: TicketBlocker,
  t: { lendingSymbol: string; collateralSymbol: string; lendingDecimals: number | null; collateralDecimals: number | null; term: number },
  { text, format }: CopyAccess,
): string {
  switch (b.code) {
    case 'connect':
      return text('ticket.blockConnect');
    case 'network':
      return text('ticket.blockNetwork');
    case 'no-market':
      return text('ticket.blockMarket');
    case 'loading':
      return text('ticket.blockLoading');
    case 'unread':
      return format('ticket.blockUnread', { reason: b.reason });
    case 'term-closed':
      return format('ticket.blockTerm', { days: String(t.term), max: b.maxDays.toString() });
    case 'field': {
      const onLending = b.field !== 'collateral';
      const symbol = onLending ? t.lendingSymbol : t.collateralSymbol;
      const what = text(b.field === 'amount' ? 'ticket.fieldAmount' : b.field === 'minFill' ? 'ticket.fieldMinFill' : 'ticket.fieldCollateral');
      if (b.error === 'decimals') {
        return format('request.errDecimals', { symbol, decimals: String((onLending ? t.lendingDecimals : t.collateralDecimals) ?? 0) });
      }
      return format(PARSE_TEXT[b.error], { what });
    }
    case 'rate':
      return text(
        b.error === 'empty'
          ? 'request.errRateEmpty'
          : b.error === 'zero'
            ? 'request.errRateZero'
            : b.error === 'decimals'
              ? 'request.errRateDecimals'
              : b.error === 'high'
                ? 'ticket.errRateHigh'
                : 'request.errInvalid',
      );
    case 'min-fill':
      return text('ticket.errMinFill');
    case 'fill':
      return text('ticket.fillIocOpen');
    case 'sign-never':
      return text('ticket.signNever');
    case 'taker':
      return text(TAKER_TEXT[b.error]);
    case 'list-few':
      return text('ticket.listFew');
    case 'list':
      return b.problem.kind === 'tooMany' ? format('ticket.listTooMany', { count: String(b.problem.count), max: String(b.problem.max) }) : text(LIST_TEXT[b.problem.kind]);
    case 'list-after-lapse':
      return text('ticket.listAfterLapse');
    case 'open-not-after-list':
      return text('ticket.openNotAfterList');
    case 'open-after-lapse':
      return text('ticket.openAfterLapse');
    case 'sign-format':
      return text('ticket.signFormat');
    case 'terms-unread':
      return format('ticket.blockTerms', { reason: b.reason });
  }
}
