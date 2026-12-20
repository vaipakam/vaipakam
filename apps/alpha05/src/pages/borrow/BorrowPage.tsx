import { useFormPair } from '../../shared/markets/useFormPair';
import { useMarketSelection } from '../../shared/markets/useMarketSelection';
import { PlaceIcon } from '../../shared/ui/Icon';
import { useState } from 'react';
import { useAccount } from 'wagmi';
import { useOwnStateClient } from '../../chain/ownRail';
import { getSupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import { WhyLink } from '../../shared/help/WhyLink';
import { loadLastPair, saveLastPair, suggestedAssets } from '../../shared/offers/assets';
import { useScreenChain } from '../../shared/reads/chainRead';
import { useTokenMeta } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { TermsPrompt } from '../../shared/terms/TermsPrompt';
import { useTerms } from '../../shared/terms/useTerms';
import { useTermsGate } from '../../shared/terms/useTermsGate';
import { useStoredValue, useTxEntry } from '../../shared/tx/txStore';
import { Notice } from '../../shared/ui/Notice';
import { PairReadinessHint } from '../../shared/risk/PairReadinessHint';
import { StepNav } from '../../shared/ui/StepNav';
import { AcceptOffer, ACCEPT_KEY } from '../../shared/accept/AcceptOffer';
import { storedSource } from '../../shared/accept/acceptSource';
import { MatchingOffers, type MatchesView } from '../../shared/offers/MatchingOffers';
import { PairBrowser } from '../../shared/markets/PairBrowser';
import { PairPicker } from '../../shared/offers/PairPicker';
import { StandingLenders } from '../../shared/offers/StandingLenders';
import { readMatches } from '../../shared/offers/matches';
import { ArmTariff, TARIFF_CONTEXT_KEY, type ArmContext } from '../../shared/post/ArmTariff';
import { PostOffer } from '../../shared/post/PostOffer';
import { TakeNowChoice } from '../../shared/post/TakeNowChoice';
import { takeNowPicks } from '../../shared/post/takeNow';
import { OfferForm, REQUEST_KEY, REQUEST_PAIR_STORE } from '../../shared/post/OfferForm';
import type { PostDraft } from '../../shared/post/postReview';
import { lifecycleTerms, type PostAssets } from '../../shared/post/postModel';
import { useAssetStandard } from '../../shared/nft/useStandard';
import { indexerPositionFlowReader } from '../../shared/offers/positionFlow';
import { useWorldRail } from '../../shared/reads/world/WorldRailContext';
import { BorrowNowForm, BORROW_NOW_KEY } from '../../shared/instant/BorrowNowForm';
import { BorrowNowFlow, type BorrowNowRest } from '../../shared/instant/BorrowNowFlow';
import { DEFAULT_BORROW_NOW, dateTerm, type BorrowNowInput, restRequestInput, type BorrowNowTerms } from '../../shared/instant/borrowNow';
import { ReceiptAddendum } from '../../shared/receipt/addendum';
import { KitNotice, useIntegratorLines, useKitUse } from '../../shared/kit/KitNotice';
import { kitSeed } from '../../shared/kit/kit';
import { BorrowFor } from './BorrowFor';

type Hex = `0x${string}`;

const PAIR_STORE = REQUEST_PAIR_STORE;

/** The pair the page opens on: the one last used on this network, else the
 *  first two suggested tokens (RB-CLICKS: prefilled from the last pair). */
function initialPair(chainId: number, suggested: readonly { address: Hex }[]): { lending: Hex | null; collateral: Hex | null } {
  const last = loadLastPair(PAIR_STORE, chainId);
  if (last) return last;
  return {
    lending: suggested[0]?.address ?? null,
    collateral: suggested[1]?.address ?? null,
  };
}

/**
 * Borrow (rulebook §4: guided flows, review, finish). The guided path for a
 * borrower: choose what to borrow and what to lock, see the lender offers
 * open for that pair (read from the protocol through the wallet), and take
 * one whole through the shared signing flow, behind the Terms gate. When
 * no offer fits, the borrower posts their own request for the pair instead,
 * through the same review and signing flow. A request may lock an NFT as
 * collateral (NFT-13): one ERC-721 token, or a quantity of one ERC-1155
 * token, named by its id. A lender offer that asks for an NFT is named and
 * handed to the current app until its step is built. The Advanced options follow in a later
 * update; the page says so instead of hiding them.
 */
export function BorrowPage() {
  const { text, format } = useCopy();
  const { status, chainId, address } = useAccount();
  const connected = status === 'connected';
  const walletChain = getSupportedChain(chainId);
  const screenChain = useScreenChain();
  const chain = connected ? walletChain : screenChain;
  const own = useOwnStateClient();
  const terms = useTerms();
  const termsGate = useTermsGate(`${ACCEPT_KEY}.terms`, walletChain, own);
  /** The offer under review, kept in the app's store with the review and
   *  its tracker, so a navigation away and back reopens the same flow. */
  const [taking, setTaking] = useStoredValue<bigint>(`${ACCEPT_KEY}:offer`);
  /** The offer a Terms acceptance was asked for, taken once it is recorded. */
  const [pendingTake, setPendingTake] = useStoredValue<bigint>(`${ACCEPT_KEY}:pending`);
  /** The borrower's own request: the form is open (`composing`), and the
   *  confirmed draft under review, each kept like the offer above. */
  const [composing, setComposing] = useStoredValue<boolean>(`${REQUEST_KEY}:composing`);
  const [draft, setDraft] = useStoredValue<PostDraft>(`${REQUEST_KEY}:draft`);
  const [pendingDraft, setPendingDraft] = useStoredValue<PostDraft>(`${REQUEST_KEY}:pending`);
  /** #3622 B1: a confirmed draft that an open lender offer already fits,
   *  waiting on the reader's choice between taking that offer and posting. */
  const [choice, setChoice] = useStoredValue<PostDraft>(`${REQUEST_KEY}:choice`);
  const [, setTyped] = useStoredValue<unknown>(`${REQUEST_KEY}:input`);
  /** #3761 — "Borrow now": the terms under review, and those a Terms
   *  acceptance was asked for. */
  const [nowTerms, setNowTerms] = useStoredValue<BorrowNowTerms>(`${BORROW_NOW_KEY}:terms`);
  const [pendingNow, setPendingNow] = useStoredValue<BorrowNowTerms>(`${BORROW_NOW_KEY}:pending`);
  const [, setNowTyped] = useStoredValue<BorrowNowInput>(`${BORROW_NOW_KEY}:input`);
  /** OFF-22: the Full tariff step for a request just posted, kept apart from
   *  the request's review so it outlives that card. */
  const [armContext, setArmContext] = useStoredValue<ArmContext>(TARIFF_CONTEXT_KEY);
  /** #3769: the person a borrow is made for, the app's own note only. */
  const [forWhom, setForWhom] = useStoredValue<Hex>('borrow.forSomeone');

  const suggested = chain ? suggestedAssets(chain) : [];
  const [pairByChain, setPairByChain] = useState<Record<number, { lending: Hex | null; collateral: Hex | null }>>({});
  // #3773 — a kit link's "borrow against this" opens on its collateral (and
  // its suggested lending asset), on the link's own network only.
  const kit = useKitUse('borrow', walletChain, address ?? null);
  // A posting review states the integrator its own draft signs in, not the
  // current hand-off's, which another link may have replaced since.
  const draftKitLines = useIntegratorLines('borrow', walletChain, draft?.integrator ?? null, address ?? null);
  const kitSeeded = kit.handoff ? kitSeed(kit.handoff.request, null) : null;
  const kitPair = (base: { lending: Hex | null; collateral: Hex | null }) => (kitSeeded?.action === 'borrow' ? kitSeeded.pair(base) : base);
  const selection = useMarketSelection(chain?.chainId, true);
  const fromMarket = kit.handoff ? undefined : selection;
  const requesting = composing === true || draft !== null || choice !== null;
  const flowOpen = taking !== null || requesting || nowTerms !== null;
  const selected = chain ? (pairByChain[chain.chainId] ?? fromMarket?.pair ?? kitPair(initialPair(chain.chainId, suggested))) : { lending: null, collateral: null };
  const pair = useFormPair(PAIR_STORE, chain?.chainId, flowOpen, selected, fromMarket?.pair);
  const setPair = (next: { lending: Hex | null; collateral: Hex | null }) => {
    if (!chain) return;
    setPairByChain((p) => ({ ...p, [chain.chainId]: next }));
    if (next.lending && next.collateral && next.lending.toLowerCase() !== next.collateral.toLowerCase())
      saveLastPair(PAIR_STORE, chain.chainId, {
        lending: next.lending,
        collateral: next.collateral,
      });
  };
  const ready = pair.lending !== null && pair.collateral !== null && pair.lending.toLowerCase() !== pair.collateral.toLowerCase();

  const diamond = (chain?.diamondAddress ?? '0x') as Hex;
  const world = useWorldRail();
  // #3205 — the indexer's moved verdict for offers bound to a loan position.
  const flows = indexerPositionFlowReader(world.indexerFor(chain?.chainId ?? world.chainId), chain?.chainId ?? world.chainId);
  const lending = pair.lending ?? ('0x' as Hex);
  const collateral = pair.collateral ?? ('0x' as Hex);
  const ownMatches = useOwnRead(
    ['borrow', 'matches', lending.toLowerCase(), collateral.toLowerCase()],
    (c) => readMatches(c, diamond, lending, collateral, own!.account, 'borrower', flows),
    {
      enabled: ready && walletChain !== null,
    },
  );
  // Offers are read only once a wallet is connected on a served network
  // (owner decision 2026-11-09: no offer-book read before a wallet).
  const view: MatchesView = ownMatches;

  const assets: Hex[] = [...suggested.map((s) => s.address), ...(pair.lending ? [pair.lending] : []), ...(pair.collateral ? [pair.collateral] : [])];
  const meta = useTokenMeta(assets).data;

  const termsOpen = termsGate.session !== null;

  // OFF-35: taking an offer is new exposure, so an unaccepted Terms version
  // is accepted first; the offer is taken once the acceptance is recorded.
  const take = (id: bigint) => {
    if (terms.data?.kind === 'needed') {
      setPendingTake(id);
      termsGate.start(terms.data);
      return;
    }
    setTaking(id);
  };

  // OFF-35 holds for a request too: it is new exposure, so an unaccepted
  // Terms version is accepted before its review opens.
  const reviewRequest = (typed: PostDraft) => {
    // #3773 — the integrator a kit link named and the reader kept rides on
    // the request it is reviewed with.
    const next: PostDraft = kit.integrator !== null ? { ...typed, integrator: kit.integrator } : typed;
    if (terms.data?.kind === 'needed') {
      setPendingDraft(next);
      termsGate.start(terms.data);
      return;
    }
    openReview(next);
  };
  // OFF-35 holds for "Borrow now": each fill is new exposure.
  const reviewNow = (next: BorrowNowTerms) => {
    if (terms.data?.kind === 'needed') {
      setPendingNow(next);
      termsGate.start(terms.data);
      return;
    }
    setNowTerms(next);
  };
  // #3761: a request for all of it, or for exactly what was not borrowed,
  // opens the request form filled in with that amount and the same limits.
  const requestRest = (rest: BorrowNowRest) => {
    const ld = meta?.[rest.terms.lending.toLowerCase()]?.decimals;
    const cd = meta?.[rest.terms.collateral.toLowerCase()]?.decimals;
    setNowTerms(null);
    if (ld !== null && ld !== undefined && cd !== null && cd !== undefined) setTyped(restRequestInput(rest.terms, rest, { lending: ld, collateral: cd }));
    setComposing(true);
  };
  // #3622 B1: an open offer that already fits the request is offered first.
  const openReview = (next: PostDraft) => (takeNowPicks(next, view.data).length > 0 ? setChoice(next) : setDraft(next));

  const termsUnknown = connected && walletChain !== null && terms.state === 'failed';
  const takeDisabled = !connected || walletChain === null || terms.state !== 'ready' || termsOpen;

  // #4520: four stages, the same in both modes: the pair, the amount and
  // terms, the review, then the signature once a wallet step has begun.
  const entries = [useTxEntry(REQUEST_KEY), useTxEntry(ACCEPT_KEY), useTxEntry(BORROW_NOW_KEY)];
  const signing = entries.some((e) => e.phase.kind !== 'idle' && e.phase.kind !== 'review');
  const reviewing = taking !== null || draft !== null || choice !== null || nowTerms !== null;
  const step = reviewing ? (signing ? 3 : 2) : ready ? 1 : 0;
  // NFT-13: what each leg's contract claims decides the request's shape. A
  // request borrows an ERC-20 (borrowing an NFT is a rental), and locks an
  // ERC-20, one ERC-721 token or a quantity of one ERC-1155 token; an
  // unread standard offers no request rather than a guessed one.
  const lendingStandard = useAssetStandard(ready ? pair.lending : null).data;
  const collateralStandard = useAssetStandard(ready ? pair.collateral : null).data;
  const requestPair: PostAssets | null =
    ready && lendingStandard === 'erc20' && collateralStandard !== null && collateralStandard !== undefined
      ? { lending: pair.lending!, collateral: pair.collateral!, standard: collateralStandard }
      : null;

  // #3769: what a review made for someone else states, on every way to
  // borrow an ERC-20 from this page (a rental is the renter's own).
  const forLines =
    forWhom !== null && lendingStandard === 'erc20' ? [format('borrowFor.reviewSecures', { address: forWhom }), format('borrowFor.reviewFunds', { address: forWhom })] : [];

  return (
    <main className="page borrow" aria-labelledby="borrow-title">
      <header className="workspace-heading">
        <h1 id="borrow-title"><PlaceIcon place="/borrow" size={27} />{text('borrow.title')}</h1>
        <p className="tier-a">{text('borrow.intro')}</p>
        <WhyLink summaryKey="borrow.howSummary" detailKey="borrow.howWhy" />
      </header>
      {chain && !flowOpen && (
        <PairBrowser pair={pair} initialDate={pair === fromMarket?.pair ? fromMarket.date : undefined} key={'markets-' + chain.chainId} chain={chain} borrow={true} viewer={connected ? address : undefined} onPick={setPair}
          applyDate={walletChain && requestPair?.standard === 'erc20' && own ? (date) => {
            const term = dateTerm(date, Date.now());
            if (term) setNowTyped((prev) => ({ ...(prev ?? DEFAULT_BORROW_NOW), ...term, date }));
          } : undefined} />
      )}
      {connected && <StepNav label={text('borrow.stepsLabel')} steps={[text('borrow.stepPair'), text('borrow.stepOffer'), text('borrow.stepReview'), text('borrow.stepSign')]} current={step} />}
      {!connected && <p className="tier-b">{text('borrow.connect')}</p>}
      {connected && walletChain === null && <p className="tier-b">{text('borrow.unsupported')}</p>}
      {termsUnknown && (
        <Notice tone="warn" tier="A">
          {format('consent.termsUnknown', {
            chain: walletChain!.name,
            reason: terms.error ?? 'no answer',
          })}{' '}
          <button type="button" className="btn" onClick={terms.refetch}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      {!flowOpen && <KitNotice action="borrow" chain={walletChain} />}
      {chain && connected && walletChain !== null && !flowOpen && (
        <PairPicker key={chain.chainId} role="borrower" chain={chain} meta={meta} lending={pair.lending} collateral={pair.collateral} onChange={setPair} />
      )}
      {requestPair?.standard === 'erc20' && !flowOpen && walletChain && own && forWhom === null && (
        <PairReadinessHint chain={walletChain} own={own} lending={requestPair.lending} collateral={requestPair.collateral} meta={meta} />
      )}
      {chain && ready && !flowOpen && connected && walletChain !== null && lendingStandard === 'erc20' && (
        <BorrowFor account={address ?? null} value={forWhom} onChange={setForWhom} />
      )}
      {forLines.length > 0 && (taking !== null || nowTerms !== null || draft !== null) && (
        <div data-testid="borrow-for-notice">
          <Notice tone="warn" tier="A">
            {forLines[0]}
          </Notice>
        </div>
      )}
      {ready && !flowOpen && connected && walletChain && own && requestPair?.standard === 'erc20' && (
        <section className="borrow-section" aria-labelledby="borrownow-form-title">
          <a className="borrow-market-link" href="#borrow-matches">{text('borrow.browseOffers')}</a>
          <BorrowNowForm chain={walletChain} lending={requestPair.lending} collateral={requestPair.collateral} meta={meta} disabled={takeDisabled} onReview={reviewNow} />
        </section>
      )}
      {chain && ready && !flowOpen && connected && walletChain !== null && <MatchingOffers role="borrower" view={view} meta={meta} onTake={take} takeDisabled={takeDisabled} />}
      {chain && ready && !flowOpen && connected && walletChain !== null && (
        <section className="borrow-section request-open" aria-labelledby="borrow-custom-request">
          <h2 id="borrow-custom-request">{text('borrow.wayOwn')}</h2>
          <p className="tier-b">{text(requestPair === null || requestPair.standard === 'erc20' ? 'request.openLead' : 'request.openLeadNft')}</p>
          <StandingLenders diamond={diamond} lending={pair.lending!} collateral={pair.collateral!} meta={meta} account={address ?? null} />
          {armContext !== null && (
            <p className="tier-b" data-testid="request-held-for-tariff">
              {format('request.heldForTariff', { id: armContext.offerId.toString() })}
            </p>
          )}
          <button
            type="button"
            className="btn"
            disabled={takeDisabled || requestPair === null || armContext !== null}
            onClick={() => setComposing(true)}
            data-testid="request-open"
          >
            {text('request.open')}
          </button>
        </section>
      )}
      {composing === true && draft === null && choice === null && armContext === null && !termsOpen && walletChain && own && requestPair && (
        <section className="borrow-section" aria-labelledby="borrow-request-form">
          <OfferForm
            side="borrower"
            flowKey={REQUEST_KEY}
            chain={walletChain}
            own={own}
            pair={requestPair}
            meta={meta}
            onReview={reviewRequest}
            onCancel={() => setComposing(null)}
            lead={(input) => (
              <StandingLenders
                diamond={diamond}
                lending={requestPair.lending}
                collateral={requestPair.collateral}
                meta={meta}
                account={address ?? null}
                request={lifecycleTerms(input)}
              />
            )}
          />
        </section>
      )}
      {termsOpen && termsGate.session && walletChain && own && (
        <TermsPrompt
          asker={text('borrow.asker')}
          gate={termsGate}
          session={termsGate.session}
          chain={walletChain}
          own={own}
          onAccepted={() => {
            termsGate.end();
            if (pendingTake !== null) setTaking(pendingTake);
            if (pendingDraft !== null) openReview(pendingDraft);
            if (pendingNow !== null) setNowTerms(pendingNow);
            setPendingTake(null);
            setPendingDraft(null);
            setPendingNow(null);
          }}
          onClose={() => {
            setPendingTake(null);
            setPendingDraft(null);
            setPendingNow(null);
            termsGate.end();
          }}
        />
      )}
      {choice !== null && draft === null && taking === null && (
        <section className="borrow-section">
          <TakeNowChoice
            side="borrower"
            picks={takeNowPicks(choice, view.data)}
            stale={view.error !== null}
            meta={meta}
            takeDisabled={takeDisabled}
            onTake={(id) => {
              setChoice(null);
              setComposing(null);
              take(id);
            }}
            onPost={() => {
              setDraft(choice);
              setChoice(null);
            }}
            onBack={() => setChoice(null)}
          />
        </section>
      )}
      {taking !== null && walletChain && own && (
        <section className="borrow-section" aria-labelledby="borrow-review">
          <h2 id="borrow-review" className="sr-only">
            {text('borrow.stepReview')}
          </h2>
          <ReceiptAddendum lines={[...forLines, ...kit.lines]}>
            <AcceptOffer
              flowKey={ACCEPT_KEY}
              source={storedSource(taking)}
              chain={walletChain}
              own={own}
              meta={meta}
              terms={terms.data}
              integrator={kit.integrator}
              onClose={() => setTaking(null)}
            />
          </ReceiptAddendum>
        </section>
      )}
      {nowTerms !== null && walletChain && own && (
        <section className="borrow-section" aria-labelledby="borrow-now-review">
          <h2 id="borrow-now-review" className="sr-only">
            {text('borrow.stepReview')}
          </h2>
          <ReceiptAddendum lines={forLines}>
            <BorrowNowFlow
              terms={nowTerms}
              chain={walletChain}
              own={own}
              meta={meta}
              termsState={terms.data}
              onEdit={() => setNowTerms(null)}
              onRequest={requestRest}
              onClose={(done) => {
                setNowTerms(null);
                if (done) setNowTyped(null);
              }}
            />
          </ReceiptAddendum>
        </section>
      )}
      {draft !== null && walletChain && own && (
        <section className="borrow-section" aria-labelledby="borrow-request-review">
          <h2 id="borrow-request-review" className="sr-only">
            {text('borrow.stepReview')}
          </h2>
          <ReceiptAddendum lines={[...forLines, ...draftKitLines]}>
            <PostOffer
              flowKey={REQUEST_KEY}
              draft={draft}
              chain={walletChain}
              own={own}
              meta={meta}
              terms={terms.data}
              onEdit={() => setDraft(null)}
              onClose={(posted) => {
                setDraft(null);
                setComposing(null);
                if (posted) setTyped(null);
              }}
            />
          </ReceiptAddendum>
        </section>
      )}
      {armContext !== null && own && (
        <section className="borrow-section" aria-labelledby="arm-tariff-title">
          <ArmTariff side="borrower" flowKey={REQUEST_KEY} ctx={armContext} own={own} onDone={() => setArmContext(null)} />
        </section>
      )}
    </main>
  );
}
