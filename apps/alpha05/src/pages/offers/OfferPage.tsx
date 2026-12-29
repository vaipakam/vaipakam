import { useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { getSupportedChain, type SupportedChain } from '../../chain/chains';
import { useOwnStateClient, type OwnStateClient } from '../../chain/ownRail';
import { PAGES, currentAppHref } from '../../routes/pageMap';
import { AcceptOffer } from '../../shared/accept/AcceptOffer';
import { storedSource } from '../../shared/accept/acceptSource';
import { readSaleFacts, saleCollateralAssets, saleTopUp } from '../../shared/accept/saleFacts';
import { AddressActions } from '../../shared/address/AddressActions';
import { RentAccept } from '../../shared/rent/RentAccept';
import { TakeRequest } from '../../shared/rent/TakeRequest';
import { useCopy, type CopyKey } from '../../shared/copy/useCopy';
import { WhyLink } from '../../shared/help/WhyLink';
import { CancelOffer, useCancelOfferHeld } from '../../shared/offers/CancelOffer';
import { EditOffer, useEditOfferHeld } from '../../shared/offers/EditOffer';
import { HeldGuardFlow, PriceGuardSection, useGuardHeld } from '../../shared/offers/PriceGuard';
import { readPriceGuard } from '../../shared/offers/priceGuard';
import { roleTerms } from '../../shared/offers/acceptTerms';
import { detailAction, detailRouteVerdict, readOfferDetail, type OfferDetail } from '../../shared/offers/offerDetail';
import { collateralWords } from '../../shared/offers/collateralWords';
import { collateralAssets, isSingle } from '../../shared/offers/offerCollateral';
import { offerAmount, offerLine } from '../../shared/offers/offerLine';
import { WhyNotMatching } from '../../shared/offers/WhyNotMatching';
import { RepostRest } from '../../shared/post/RepostRest';
import { AllInFact } from '../../shared/offers/AllInFact';
import { viewerWouldBorrow } from '../../shared/offers/allInRow';
import type { OfferState } from '../../shared/offers/reads';
import { ASSET_ERC20, OFFER_TYPE_LENDER } from '../../shared/positions/model';
import { useScreenChain } from '../../shared/reads/chainRead';
import { equivalentText } from '../../shared/reads/numeraireValue';
import { tokenAmount, useTokenMeta, type TokenMetaMap } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { TermsPrompt } from '../../shared/terms/TermsPrompt';
import { useTerms } from '../../shared/terms/useTerms';
import { useTermsGate } from '../../shared/terms/useTermsGate';
import { useStoredValue } from '../../shared/tx/txStore';
import { formatBps, formatScaled, formatUtc } from '../../shared/ui/format';
import { Notice } from '../../shared/ui/Notice';
import { OwnStamp } from '../../shared/ui/OwnStamp';
import { Fact, Facts } from '../position/Facts';
import { offerTermNow } from '@vaipakam/lib/dueBy';

type Hex = `0x${string}`;

/** The store key an acceptance from this page keeps its state under: its
 *  own, so an acceptance in flight on Borrow or Lend never shows here. */
export const OFFERS_ACCEPT_KEY = 'offers.accept';

const STATE_KEY: Record<OfferState, CopyKey> = {
  open: 'offers.stateOpen',
  accepted: 'offers.stateAccepted',
  'sale-consumed': 'offers.stateSaleConsumed',
  expired: 'offers.stateExpired',
  cancelled: 'offers.stateCancelled',
};

const ELSEWHERE_KEY = {
  nft: 'offerPage.elsewhereNft',
  offset: 'offerPage.elsewhereOffset',
  basket: 'offerPage.elsewhereBasket',
  collection: 'offerPage.elsewhereCollection',
} as const satisfies Record<string, CopyKey>;

/** Which take a held flow is: an owner's listing rented, a renter's
 *  request taken by an owner, or a loan (null). */
type RentalTake = 'listing' | 'request';

/**
 * The flows open or in flight for an offer on this page: its cancel (or
 * clean-up) and its take, including a take waiting on the Terms prompt. A
 * held flow keeps its panel whatever the offer's latest read says: its own
 * transaction changes the offer (a take fills it, a cancel ends it and may
 * clear its terms), and the creator may cancel under a reader's open review
 * or a change still in flight,
 * so the panel stays, with its Close, until the reader closes it.
 */
function useHeldFlows(id: bigint | null): { cancel: boolean; edit: boolean; take: boolean; rental: RentalTake | null; closeCancel: () => void; closeEdit: () => void } {
  const cancel = useCancelOfferHeld(id ?? 0n);
  const edit = useEditOfferHeld(id ?? 0n);
  const [taking] = useStoredValue<string>(`${OFFERS_ACCEPT_KEY}:offer`);
  const [pending] = useStoredValue<string>(`${OFFERS_ACCEPT_KEY}:pending`);
  const [rental] = useStoredValue<RentalTake>(`${OFFERS_ACCEPT_KEY}:rental`);
  const key = id?.toString() ?? null;
  return {
    cancel: id !== null && cancel.held,
    edit: id !== null && edit.held,
    take: key !== null && (taking === key || pending === key),
    rental,
    closeCancel: () => cancel.setOpen(null),
    closeEdit: edit.close,
  };
}

/** An offer number from the address bar, or null when it is not one. */
export function parseOfferId(raw: string | undefined): bigint | null {
  if (raw === undefined || !/^\d{1,30}$/.test(raw)) return null;
  const id = BigInt(raw);
  return id > 0n ? id : null;
}

/**
 * One offer (OFF-41, OFF-45, OFF-49, OFF-50): read from the chain at one
 * block, whoever is looking, with or without a wallet, so its state and
 * terms are the protocol's and never the index's. What the reader may do
 * follows from that read: take an open offer whole (the shared acceptance
 * flow, behind the Terms gate), cancel their own, clean up an expired one
 * whoever created it, or be told where a kind of offer this app does not
 * take yet is taken. An ended offer says how it ended.
 */
export function OfferPage() {
  const { text, format } = useCopy();
  const params = useParams();
  const id = parseOfferId(params.id);
  const { status, chainId } = useAccount();
  const connected = status === 'connected';
  const walletChain = getSupportedChain(chainId);
  const screenChain = useScreenChain();
  const own = useOwnStateClient();
  const chain = connected && walletChain ? walletChain : screenChain;
  const diamond = chain.diamondAddress as Hex;
  const parts = ['offerDetail', diamond, id?.toString() ?? ''];
  // The offer is read only once a wallet is connected on a served network
  // (owner decision 2026-11-09: no offer-book read before a wallet).
  const read = useOwnRead(parts, (c) => readOfferDetail(c, diamond, id!), { enabled: id !== null && connected && walletChain !== null });
  const d = read.data;
  const meta = useTokenMeta(d?.kind === 'offer' ? [d.offer.lendingAsset, ...collateralAssets(d.offer), d.offer.prepayAsset] : []).data;
  // A held flow renders here when the read finds no terms (a cancel cleared
  // them), and inside the offer's body otherwise.
  const held = useHeldFlows(id);
  const heldOwn = connected && walletChain ? own : null;

  return (
    <main className="page offer" aria-labelledby="offer-title">
      <p className="tier-b">
        <Link to="/offers">{text('offerPage.back')}</Link>
      </p>
      <h1 id="offer-title">{format('offerPage.title', { id: params.id ?? '' })}</h1>
      {id === null ? (
        <p className="tier-a">{text('offerPage.badId')}</p>
      ) : (
        <>
          {!connected && (
            <p className="tier-b" data-testid="offer-connect">
              {text('offerPage.connectView')}
            </p>
          )}
          {connected && walletChain === null && <p className="tier-b">{format('offerPage.unsupported', { chain: chain.name })}</p>}
          {connected && walletChain !== null && <OwnStamp reads={[read]} />}
          {read.state === 'failed' && <p className="tier-a notice-warn">{format('offerPage.failed', { reason: read.error ?? '' })}</p>}
          {connected && walletChain !== null && d === null && read.state !== 'failed' && <p className="tier-b">{text('offerPage.reading')}</p>}
          {d?.kind === 'no-terms' && (
            <p className="tier-a" data-testid="offer-no-terms">
              {format('offerPage.noTerms', { id: id.toString(), chain: chain.name })}
            </p>
          )}
          {d?.kind !== 'offer' && (held.cancel || held.edit || held.take) && walletChain && heldOwn && (
            <section className="home-section" data-testid="offer-action">
              {held.edit && <EditOffer id={id} chain={walletChain} own={heldOwn} meta={meta} onClose={held.closeEdit} />}
              {held.cancel && <CancelOffer id={id} chain={walletChain} own={heldOwn} onClose={held.closeCancel} />}
              {held.take && <TakeAction id={id} chain={walletChain} own={heldOwn} meta={meta} lend={held.rental !== 'request'} rental={held.rental} />}
            </section>
          )}
          {d?.kind !== 'offer' && walletChain && heldOwn && <HeldGuardFlow id={id} chain={walletChain} own={heldOwn} />}
          {d?.kind === 'offer' && <OfferBody detail={d} chain={chain} walletChain={connected ? walletChain : null} own={connected && walletChain ? own : null} meta={meta} />}
        </>
      )}
    </main>
  );
}

function OfferBody({
  detail: d,
  chain,
  walletChain,
  own,
  meta,
}: {
  detail: Extract<OfferDetail, { kind: 'offer' }>;
  chain: SupportedChain;
  walletChain: SupportedChain | null;
  own: OwnStateClient | null;
  meta: TokenMetaMap | null;
}) {
  const copy = useCopy();
  const { text, format } = copy;
  const o = d.offer;
  const viewer = own?.account ?? null;
  const mine = viewer !== null && o.creator.toLowerCase() === viewer.toLowerCase();
  const action = detailAction(d, viewer);
  const held = useHeldFlows(d.id);
  const lend = o.offerType === OFFER_TYPE_LENDER;
  const erc20 = o.assetType === ASSET_ERC20;
  // #3659: the creator may change an open loan offer or request in place
  // (a refinance request's rate only); a sale or offset listing is fixed.
  const routeVerdict = detailRouteVerdict(d);
  const owns = action.kind === 'cancel';
  const editable = mine && owns && d.state === 'open' && d.routeDead !== true && (d.purpose === 'plain' || d.purpose === 'refinance') && erc20 && isSingle(o);
  const edit = useEditOfferHeld(d.id);
  const single = isSingle(o) ? o : null;
  const erc20Collateral = single !== null && single.collateralAssetType === ASSET_ERC20;
  const unknown = text('receipt.unknown');
  const amt = (v: bigint) => offerAmount(o, v, meta, format);
  const collateral = collateralWords(o, meta, format);
  const terms = roleTerms(o);
  // #3358: the guard is read for an offer of a token against token
  // collateral, the only kind that can carry one.
  const guardable = erc20 && erc20Collateral;
  const guardDiamond = (walletChain?.diamondAddress ?? '0x') as Hex;
  const guardHeld = useGuardHeld(d.id);
  // Read at the detail's own block, so the guard and the terms are one snapshot.
  const guard = useOwnRead(['offerGuard', guardDiamond, d.id.toString(), d.block.toString()], (c) => readPriceGuard(c, guardDiamond, d.id, d.block), {
    enabled: guardable && walletChain !== null && own !== null,
  });
  // Settled: read (a null answer is a guard the contract would not report,
  // shown as unread) or failed (shown as unread). Nothing is shown while the
  // first read is in flight.
  const guardShown = guard.state === 'failed' || guard.state === 'ready' || guardHeld.bps !== null;
  // #4444 — the cost in all, where this wallet would be the borrower of a
  // plain loan: a lender's offer it could take, or its own open request.
  const wouldBorrow = viewerWouldBorrow({ viewer: viewer !== null, mine, lend, erc20, open: d.state === 'open', purpose: d.purpose });
  const offersPage = PAGES.find((p) => p.path === '/offers/:id');
  const currentHref = offersPage ? currentAppHref(offersPage, { id: d.id.toString() }) : null;

  return (
    <>
      <p className="row-head">
        {offerLine(o, meta, copy)}{' '}
        <span className="badge" data-testid="offer-state">
          {text(STATE_KEY[d.state])}
        </span>
      </p>
      <Facts title={text('offerPage.factsTitle')} id="offer-facts" testId="offer-facts">
        <Fact
          label={text('offerPage.factSide')}
          value={text(erc20 ? (lend ? 'offerPage.sideLender' : 'offerPage.sideBorrower') : lend ? 'offerPage.sideOwner' : 'offerPage.sideRenter')}
          unknown={unknown}
        />
        <Fact label={text('offerPage.factCreator')} value={mine ? text('offerBook.byYou') : <AddressActions address={o.creator} explorer={chain.blockExplorer} />} unknown={unknown} />
        {erc20 && (
          <Fact
            label={text('offerPage.factAmount')}
            value={o.amountMax > o.amount ? format('home.rateRange', { min: amt(o.amount), max: amt(o.amountMax) }) : amt(terms.amount)}
            unknown={unknown}
          />
        )}
        {o.collateralKind === 'collection' && (
          <Fact label={text('offerPage.factPerLoan')} value={format('offerPage.collectionLoans', { amount: amt(o.perLoan), left: String(o.loans - o.filled), loans: String(o.loans) })} unknown={unknown} />
        )}
        {erc20 && o.amountFilled > 0n && <Fact label={text('offerPage.factFilled')} value={amt(o.amountFilled)} unknown={unknown} />}
        {!erc20 && <Fact label={text('offerPage.factRented')} value={amt(o.amount)} unknown={unknown} />}
        {!erc20 && <Fact label={text('offerPage.factDailyFee')} value={tokenAmount(o.amount, o.prepayAsset, meta, format)} unknown={unknown} />}
        <Fact
          label={text(lend ? 'offerPage.factCollateralAsked' : 'offerPage.factCollateralPledged')}
          value={erc20 ? collateral : text('offerBook.noCollateral')}
          unknown={unknown}
        />
        {!lend && single !== null && erc20Collateral && single.collateralAmountFilled > 0n && (
          <Fact label={text('offerPage.factCollateralFilled')} value={tokenAmount(single.collateralAmountFilled, single.collateralAsset, meta, format)} unknown={unknown} />
        )}
        <Fact label={text('offerPage.factDuration')} value={format('offerPage.days', { days: BigInt(offerTermNow(o)).toString() })} unknown={unknown} />
        <Fact label={text('offerPage.factExpires')} value={o.expiresAt > 0n ? formatUtc(Number(o.expiresAt)) : text('offerPage.never')} unknown={unknown} />
        {wouldBorrow && walletChain && <AllInFact offer={o} diamond={walletChain.diamondAddress as Hex} meta={meta} />}
      </Facts>
      {mine && d.state === 'open' && d.purpose === 'plain' && erc20 && single !== null && erc20Collateral && walletChain && own && <WhyNotMatching offer={single} chain={walletChain} own={own} />}
      {d.purpose === 'refinance' && <p className="tier-a">{format('offerPage.refinanceNote', { loan: o.refinanceTargetLoanId.toString() })}</p>}
      {d.purpose === 'loan-sale' && <p className="tier-a">{format('offerPage.loanSaleNote', { loan: d.linkedLoanId.toString() })}</p>}
      {d.purpose === 'loan-sale' && d.state === 'open' && walletChain && own && <SaleListingFacts detail={d} chain={walletChain} meta={meta} />}
      {d.purpose === 'offset' && <p className="tier-a">{format('offerPage.offsetNote', { loan: d.linkedLoanId.toString() })}</p>}
      {routeVerdict === 'dead' && (
        <p className="tier-a notice-warn" data-testid="offer-route-dead">
          {text(mine ? 'offerPage.routeDeadMine' : 'offerPage.routeDeadOther')}
        </p>
      )}
      {routeVerdict === 'unread' && (
        <p className="tier-a notice-warn" data-testid="offer-route-unread">
          {text('offerPage.routeUnread')}
        </p>
      )}
      {d.state === 'accepted' && <p className="tier-b">{text(mine ? 'offers.filledNote' : 'offerPage.filledOther')}</p>}
      {d.state === 'sale-consumed' && <p className="tier-a">{text('offers.soldNote')}</p>}
      {d.state === 'cancelled' && <p className="tier-b">{text('offerPage.cancelledNote')}</p>}
      {d.state === 'expired' && <p className="tier-a">{text('offers.expiredHolds')}</p>}
      {d.state === 'expired' && mine && walletChain !== null && walletChain.chainId === chain.chainId && viewer !== null && single !== null && (
        <RepostRest offer={single} viewer={viewer} chainId={walletChain.chainId} meta={meta} />
      )}
      {guardable && walletChain && own && guardShown && (
        <PriceGuardSection
          id={d.id}
          guard={guard.state === 'failed' ? null : guard.data}
          canChange={mine && d.state === 'open'}
          mine={mine}
          chain={walletChain}
          own={own}
          onDone={guard.refetch}
        />
      )}
      <section className="home-section" aria-labelledby="offer-action" data-testid="offer-action">
        <h2 id="offer-action" className="sr-only">
          {text('offerPage.actionTitle')}
        </h2>
        {action.kind === 'connect' && <p className="tier-b">{text(d.state === 'expired' || d.routeDead === true ? 'offerPage.connectCleanUp' : 'offerPage.connectTake')}</p>}
        {action.kind === 'elsewhere' && (
          <p className="tier-b" data-testid="offer-elsewhere">
            {text(ELSEWHERE_KEY[action.why])}{' '}
            {currentHref !== null && (
              <a href={currentHref} target="_blank" rel="noreferrer">
                {text('vault.openCurrent')}
              </a>
            )}
          </p>
        )}
        {action.kind === 'collateral-unread' && (
          <p className="tier-a notice-warn" data-testid="offer-collateral-unread">
            {text('offerPage.collateralUnread')}
          </p>
        )}
        {action.kind === 'moved' && (
          <p className="tier-a" data-testid="offer-moved">
            {text('offers.createdNotHeld')}
          </p>
        )}
        {(editable || edit.held) && walletChain && own && <EditAction id={d.id} chain={walletChain} own={own} meta={meta} />}
        {(action.kind === 'cancel' || action.kind === 'clean-up' || action.kind === 'clear-dead' || held.cancel) && walletChain && own && (
          <CancelAction id={d.id} label={action.kind === 'clean-up' ? 'offers.cleanUp' : action.kind === 'clear-dead' ? 'offerPage.clearDead' : 'offers.cancel'} chain={walletChain} own={own} />
        )}
        {(action.kind === 'accept' || action.kind === 'rent' || action.kind === 'take-request' || held.take) && walletChain && own && (
          <TakeAction id={d.id} chain={walletChain} own={own} meta={meta} lend={lend} sale={d.purpose === 'loan-sale'} rental={erc20 ? null : lend ? 'listing' : 'request'} />
        )}
      </section>
      <WhyLink summaryKey="offerPage.whySummary" detailKey="offerPage.why" />
    </>
  );
}

/**
 * The secondary market, buyer side: the running loan a sale listing sells,
 * as the protocol reads it now (`positionWorth` of its lender position and
 * the listing's recorded bounds), so a buyer sees who is paid ahead, what is
 * held and how the loan stands before opening a review. Facts only; a figure
 * the protocol could not read is shown as unknown.
 */
function SaleListingFacts({ detail: d, chain, meta }: { detail: Extract<OfferDetail, { kind: 'offer' }>; chain: SupportedChain; meta: TokenMetaMap | null }) {
  const { text, format } = useCopy();
  const diamond = chain.diamondAddress;
  const read = useOwnRead(['saleFacts', diamond, d.linkedLoanId.toString(), d.block.toString()], (c) => readSaleFacts(c, diamond, d.linkedLoanId, d.block).then((f) => ({ f, now: Math.floor(Date.now() / 1000) })));
  const legMeta = useTokenMeta(read.data === null ? [] : saleCollateralAssets(read.data.f.collateral)).data;
  const unknown = text('receipt.unknown');
  const lending = d.offer.lendingAsset;
  if (read.state === 'failed') return <Notice tone="warn" tier="A">{format('saleTake.factsUnread', { reason: read.error ?? 'no answer' })}</Notice>;
  if (read.state !== 'ready' || read.data === null) return <p className="tier-b">{text('saleTake.factsReading')}</p>;
  const { f, now } = read.data;
  const amt = (v: bigint) => tokenAmount(v, lending, meta, format);
  const top = saleTopUp(f, d.offer.interestRateBps, now);
  return (
    <Facts title={text('saleTake.factsTitle')} id="offer-sale-facts" testId="offer-sale-facts">
      <Fact label={text('saleTake.rowBorrower')} value={<AddressActions address={f.borrowerHolder} explorer={chain.blockExplorer} />} unknown={unknown} />
      {f.borrower.toLowerCase() !== f.borrowerHolder.toLowerCase() && <Fact label={text('saleTake.rowBorrowerRecorded')} value={<AddressActions address={f.borrower} explorer={chain.blockExplorer} />} unknown={unknown} />}
      <Fact label={text('saleTake.rowPrincipal')} value={amt(f.principal)} unknown={unknown} />
      <Fact label={text('saleTake.rowOwed')} value={f.owedNow === null ? null : amt(f.owedNow)} unknown={unknown} />
      <Fact label={text('saleTake.rowLoanRate')} value={format('accept.rate', { rate: formatBps(f.loanRateBps) })} unknown={unknown} />
      <Fact label={text('saleTake.rowSaleRate')} value={format('accept.rate', { rate: formatBps(d.offer.interestRateBps) })} unknown={unknown} />
      <Fact
        label={text('saleTake.rowTopUp')}
        value={top.kind === 'none' ? text('saleTake.topUpNone') : top.kind === 'atMost' ? format('saleTake.topUpAtMost', { amount: amt(top.amount) }) : text('saleTake.topUpUnbounded')}
        unknown={unknown}
      />
      <Fact label={text('saleTake.rowAhead')} value={f.sellerClaimsAhead > 0n ? amt(f.sellerClaimsAhead) : text('saleTake.aheadNone')} unknown={unknown} />
      <Fact label={text('saleTake.rowSellerEarned')} value={format('saleTake.sellerEarnedValue', { amount: amt(f.sellerEarnedNow) })} unknown={unknown} />
      {f.sellerPaidAtSale > 0n && <Fact label={text('saleTake.rowSellerPaid')} value={amt(f.sellerPaidAtSale)} unknown={unknown} />}
      <Fact label={text('saleTake.rowHeld')} value={format('saleTake.heldValue', { amount: amt(f.heldNow) })} unknown={unknown} />
      {f.advance !== null && <Fact label={text('saleTake.rowAdvance')} value={amt(f.advance.owed)} unknown={unknown} />}
      {f.collateral.kind === 'single' ? (
        <Fact label={text('saleTake.rowCollateral')} value={tokenAmount(f.collateral.amount, f.collateral.asset, meta, format)} unknown={unknown} />
      ) : (
        f.collateral.legs.map((l, i, all) => {
          const amount = tokenAmount(l.amount, l.asset, legMeta, format);
          return (
            <Fact
              key={l.asset}
              label={format('saleTake.rowCollateralOf', { n: String(i + 1), total: String(all.length) })}
              value={
                l.value === null
                  ? format('saleTake.collateralLegUnpriced', { amount })
                  : format('saleTake.collateralLegValue', { amount, value: equivalentText({ kind: 'value', value: l.value }, null, l.asset, { text, format }) })
              }
              unknown={unknown}
            />
          );
        })
      )}
      <Fact
        label={text('saleTake.rowRisk')}
        value={f.risk === null ? null : format('saleTake.riskValue', { hf: formatScaled(f.risk.healthFactor), ltv: formatBps(f.risk.ltvBps) })}
        unknown={unknown}
      />
      <Fact label={text('saleTake.rowDue')} value={format(f.pastDue ? 'saleTake.duePast' : 'saleTake.dueValue', { due: formatUtc(f.dueAt), grace: formatUtc(f.graceEnd) })} unknown={unknown} />
    </Facts>
  );
}

function EditAction({ id, chain, own, meta }: { id: bigint; chain: SupportedChain; own: OwnStateClient; meta: TokenMetaMap | null }) {
  const { text } = useCopy();
  const edit = useEditOfferHeld(id);
  return (
    <div id="offer-edit" data-testid="offer-edit">
      {edit.held ? (
        <EditOffer id={id} chain={chain} own={own} meta={meta} onClose={edit.close} />
      ) : (
        <button type="button" className="btn" onClick={() => edit.open()} data-testid="offer-page-edit">
          {text('offerEdit.action')}
        </button>
      )}
    </div>
  );
}

function CancelAction({ id, label, chain, own }: { id: bigint; label: 'offers.cleanUp' | 'offers.cancel' | 'offerPage.clearDead'; chain: SupportedChain; own: OwnStateClient }) {
  const { text } = useCopy();
  const cancel = useCancelOfferHeld(id);
  if (cancel.held) return <CancelOffer id={id} chain={chain} own={own} onClose={() => cancel.setOpen(null)} />;
  return (
    <button type="button" className="btn" onClick={() => cancel.setOpen(true)} data-testid="offer-page-cancel">
      {text(label)}
    </button>
  );
}

/** OFF-50 from the book: the shared acceptance flow, behind the Terms gate
 *  (OFF-35), kept in this page's own store so a navigation away and back
 *  reopens the same review. */
function TakeAction({
  id,
  chain,
  own,
  meta,
  lend,
  sale = false,
  rental,
}: {
  id: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  lend: boolean;
  /** A sale of a running loan's lender position: bought, not funded. */
  sale?: boolean;
  rental: RentalTake | null;
}) {
  const { text, format } = useCopy();
  const terms = useTerms();
  const termsGate = useTermsGate(`${OFFERS_ACCEPT_KEY}.terms`, chain, own);
  const [taking, setTaking] = useStoredValue<string>(`${OFFERS_ACCEPT_KEY}:offer`);
  const [pending, setPending] = useStoredValue<string>(`${OFFERS_ACCEPT_KEY}:pending`);
  const reviewStart = useRef<HTMLDivElement>(null);
  // Which flow the held take is: a listing rented, a request taken, or a
  // loan. Kept with the take so a page whose read found no terms (a cancel
  // cleared them) reopens the same.
  const [, setRental] = useStoredValue<RentalTake>(`${OFFERS_ACCEPT_KEY}:rental`);
  const key = id.toString();
  const open = taking === key;
  const termsOpen = termsGate.session !== null;
  const openReview = (offer: string) => {
    setTaking(offer);
    requestAnimationFrame(() => {
      reviewStart.current?.focus({ preventScroll: true });
      reviewStart.current?.scrollIntoView({ block: 'start' });
    });
  };
  const take = () => {
    setRental(rental);
    if (terms.data?.kind === 'needed') {
      setPending(key);
      termsGate.start(terms.data);
      return;
    }
    openReview(key);
  };
  if (taking !== null && !open) {
    return (
      <p className="tier-b" data-testid="offer-page-taking-other">
        {format('offerPage.takingOther', { id: taking })} <Link to={`/offers/${taking}`}>{text('offerPage.openTaking')}</Link>
      </p>
    );
  }
  return (
    <>
      {terms.state === 'failed' && (
        <Notice tone="warn" tier="A">
          {format('consent.termsUnknown', { chain: chain.name, reason: terms.error ?? 'no answer' })}{' '}
          <button type="button" className="btn" onClick={terms.refetch}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      {!open && !termsOpen && (
        <button type="button" className="btn btn-primary" disabled={terms.state !== 'ready'} onClick={take} data-testid="offer-page-take">
          {text(rental === 'listing' ? 'rent.rent' : rental === 'request' ? 'rentTake.take' : sale ? 'saleTake.take' : lend ? 'offerPage.takeLoan' : 'offerPage.fundRequest')}
        </button>
      )}
      {termsOpen && termsGate.session && (
        <TermsPrompt
          asker={text(rental === 'listing' ? 'rent.asker' : rental === 'request' ? 'rentTake.asker' : 'offerPage.asker')}
          gate={termsGate}
          session={termsGate.session}
          chain={chain}
          own={own}
          onAccepted={() => {
            termsGate.end();
            if (pending !== null) openReview(pending);
            setPending(null);
          }}
          onClose={() => {
            setPending(null);
            termsGate.end();
          }}
        />
      )}
      {open && rental === 'request' && (
        <TakeRequest
          offerId={id}
          chain={chain}
          own={own}
          meta={meta}
          terms={terms.data}
          onClose={() => {
            setTaking(null);
            setRental(null);
          }}
        />
      )}
      {open && rental === 'listing' && (
        <RentAccept
          offerId={id}
          chain={chain}
          own={own}
          meta={meta}
          terms={terms.data}
          onClose={() => {
            setTaking(null);
            setRental(null);
          }}
        />
      )}
      {open && rental === null && (
        <div ref={reviewStart} tabIndex={-1} className="offer-review-start" role="group" aria-label={text('offerPage.reviewTitle')}>
          <AcceptOffer flowKey={OFFERS_ACCEPT_KEY} source={storedSource(id)} chain={chain} own={own} meta={meta} terms={terms.data} compactOutcome onClose={() => setTaking(null)} />
        </div>
      )}
    </>
  );
}
