import { useEffect, useRef, useState } from 'react';
import type { Abi, Log } from 'viem';
import { useConfig } from 'wagmi';
import { signTypedDataFor } from '../tx/walletGuard';
import { sendWrite } from '../tx/send';
import { OfferAcceptFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useMode } from '../../app/ModeContext';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, stopped, stoppedSend } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { GUIDE_ORIGIN, guideUrl } from '../help/guide';
import { nftRoute } from '../nft/nftStake';
import { acceptHash, acceptSigningRequest, buildAcceptTerms, freshNonce } from '../offers/acceptTerms';
import { openedLoan } from '../offers/acceptOutcome';
import { offerAmount } from '../offers/offerLine';
import { readVault } from '../offers/reads';
import type { TokenMetaMap } from '../reads/tokens';
import { needFromAcceptCode, type RiskNeed } from '../risk/riskAccess';
import { RiskGate, RiskStepFlow } from '../risk/RiskAccessStep';
import { readTerms, termsUrl, type TermsState } from '../terms/terms';
import type { AnchoredReader } from '../tx/anchored';
import { nftAsideLegs, nftRestingLegs, nftSend, nftStopReason } from '../tx/nftSend';
import { missing, recordedOther, type LegOutcome } from '../tx/outcome';
import { askAfter } from '../tx/simulate';
import { useStoredValue, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { shownSettingsVersion } from '../tx/settingsVersion';
import { stepWindow } from '../tx/deadline';
import { ApprovalWindowChoice, useApprovalWindow } from '../tx/ApprovalWindow';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { formatUtc, shortAddress } from '../ui/format';
import { Notice } from '../ui/Notice';
import { rentalUpdate } from './rentalLog';
import { takeReceipt } from './takeReceipt';
import { readTakeReview, takeBlockers, takeChangedBetween, takePromptCount, type TakeReview } from './takeReview';

type Hex = `0x${string}`;

const ACCEPT_ABI = OfferAcceptFacetABI as Abi;

/** The store key taking a renter's request from the offer page keeps its
 *  state under; its own, so a rental or a loan in flight never shares a
 *  review with it. */
export const TAKE_REQUEST_KEY = 'offers.takeRequest';

interface TakeRequestProps {
  offerId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  terms: TermsState | null;
  onClose: () => void;
}

/**
 * NFT-01 / NFT-02 — an owner takes a renter's request for an NFT the owner
 * holds. The review is built from the request as stored, the protocol's
 * preview for this wallet and who holds the NFT now; the single Risk and
 * Terms consent is bound to the figures shown (a re-read that moves any of
 * them clears it). The wallet sends the NFT to its own vault, naming the
 * exact terms (#4988), and that send stands in place of a signature; one
 * that rests in the vault already is set aside by signing the same terms.
 * Nothing is approved. The acceptance is sent only after a dry run with that
 * proof passes; anything that stops it once the NFT has arrived says that it
 * rests in the vault. The outcome is measured
 * from the transaction's own logs and the owner's vault at its block: the
 * rental it started, the NFT set aside in the owner's own vault, and that the
 * vault names the renter as the NFT's user.
 */
export function TakeRequest({ offerId, chain, own, meta, terms, onClose }: TakeRequestProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const { mode } = useMode();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowKey = TAKE_REQUEST_KEY;
  const [review, setReview] = useStoredValue<TakeReview>(`${flowKey}:review`);
  const [consentFor, setConsentFor] = useStoredValue<number>(`${flowKey}:consent`);
  const [loanId, setLoanId] = useStoredValue<bigint>(`${flowKey}:loan`);
  const [riskOpen, setRiskOpen] = useStoredValue<RiskNeed>(`${flowKey}:risk`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  /** The NFT this flow sent to the vault, by name, until the acceptance that
   *  sets it aside confirms. */
  const resting = useRef<string | null>(null);
  const counter = useRef<{ n: number; total: number }>({ n: 0, total: 0 });

  const nftName = (r: TakeReview) => offerAmount(r.offer, r.offer.amount, meta, format);
  // #3770: a contract wallet chooses how long its owners have to approve.
  const approvalWindow = useApprovalWindow('takeRentalRequest', chain);
  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no request under review');
      const r = review;
      const o = r.offer;
      counter.current = { n: 0, total: takePromptCount(r) };
      const say = (what: string) => setStep(format('flow.stepOf', { n: String(++counter.current.n), total: String(counter.current.total), what }));
      resting.current = null;
      const nft = nftName(r);
      const io = nftSend({ own, config, chainId: chain.chainId, diamond, copy, tokenName: nft, say });

      // Where the NFT is, read again so a change since the review stops
      // before any prompt; the vault it goes to exists before it is sent.
      const ready = await io.ready(r.stake);
      let since = ready.since;

      // 1. The terms, from the request as stored.
      //    The NFT is unpriced, so the signature names it as the illiquid
      //    leg the review showed; a rental has no collateral leg.
      const block = await own.read((c) => c.getBlock({ blockTag: 'latest' }));
      const settingsVersion = await shownSettingsVersion(own, diamond);
      const message = buildAcceptTerms(o, {
        acceptor: account,
        linkedLoanId: r.linkedLoanId,
        riskTermsHash: r.riskTermsHash,
        settingsVersion,
        nonce: freshNonce(),
        deadline: block.value.timestamp + BigInt(stepWindow('takeRentalRequest', approvalWindow.choice)),
        illiquidLending: r.nftClass === 'illiquid',
        illiquidCollateral: false,
      });
      // 2. The acceptance is proven to the owner's own vault (#3379): by the
      //    send that brings the NFT, which names these terms, or by signing
      //    them when the NFT rests there already.
      let signature: Hex = '0x';
      if (nftRoute(r.stake).kind === 'send') {
        since = await io.sendAndWait(r.stake, ready.vault, acceptHash(message));
        resting.current = nft;
      } else {
        say(text('accept.stepSign'));
        signature = await signTypedDataFor(config, chain.chainId, { account, ...acceptSigningRequest(message, chain.chainId, ready.vault) });
      }

      const stop = (reason: string): never => {
        throw stopped('TakeStopped', nftStopReason(reason, resting.current, copy));
      };

      // 3. The dry run with the NFT in the vault and the proof in place: the
      //    protocol's own verdict.
      const dry = await askAfter(own, since, (c, blockNumber) => c.simulateContract({ address: diamond, abi: ACCEPT_ABI, functionName: 'acceptOffer', args: [offerId, message, signature], account, blockNumber }));
      if (dry.kind === 'reverted') return stop(format('accept.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));

      // 4. The rental.
      say(text('rent.stepSend'));
      try {
        return await sendWrite(config, { address: diamond, abi: ACCEPT_ABI, functionName: 'acceptOffer', args: [offerId, message, signature], chainId: chain.chainId, account });
      } catch (e) {
        throw stoppedSend('TakeStopped', e, (reason) => nftStopReason(format('accept.stoppedAfterApproval', { reason }), resting.current, copy));
      }
    },
    unwind: async () => null,
    landedBefore: async () => nftRestingLegs(resting.current, copy),
    measure: async (receipt, at) => (review ? measureOwner(review, receipt.logs, at) : []),
  });

  /** The rental, the NFT moved into the owner's vault, and the vault naming
   *  the renter as the NFT's user at the receipt's block. */
  const measureOwner = async (r: TakeReview, logs: readonly Log[], at: AnchoredReader): Promise<LegOutcome[]> => {
    const o = r.offer;
    const legs: LegOutcome[] = [];
    const opened = openedLoan(logs, diamond, offerId, o.creator);
    if (opened) {
      setLoanId(opened.loanId);
      legs.push({ status: 'done', label: format('rentTake.legRental', { id: opened.loanId.toString() }) });
    } else {
      legs.push(missing(format('rentTake.legNoRental', { id: offerId.toString() }), text('rentTake.noRental')));
    }
    const nft = nftName(r);
    const label = format('rentList.legLocked', { nft });
    let vault: Hex | null = null;
    try {
      vault = await at.read((c, b) => readVault(c, diamond, account, b));
    } catch {
      vault = null;
    }
    legs.push(...nftAsideLegs(r.stake, logs, vault, label, nft, copy));
    // The user right, from this transaction's own rental update for the
    // rental it opened: the renter it names, until when, and (an ERC-1155)
    // the units it rents. This vault's totals are no measure of it, since
    // another rental of the same token can move them in the same block.
    const update = opened ? rentalUpdate(logs, diamond, opened.loanId) : null;
    const multi = r.stake.standard === 'erc1155';
    const theirs = update !== null && update.user.toLowerCase() === opened?.borrowerHolder?.toLowerCase() && update.quantity === (multi ? o.quantity : 1n);
    const until = update !== null && update.expires > 0n ? formatUtc(Number(update.expires)) : text('receipt.unknown');
    const useLabel = multi && update !== null ? format('rentTake.useMulti', { nft, quantity: update.activeTotal.toString() }) : format('rentTake.legUse', { nft, until });
    legs.push(theirs ? { status: 'done', label: useLabel } : recordedOther(update, useLabel, text('rentTake.useOther')));
    return legs;
  };

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await readTakeReview(own, diamond, offerId, identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  const reviewOpened = useRef<bigint | null>(null);
  const onReview = tx.phase.kind === 'review' && review !== null && review.offerId === offerId;
  useReviewRefresh<TakeReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => readTakeReview(own, diamond, before.offerId, before.identity),
    sameSubject: (a, b) => a.offerId === b.offerId,
    changed: (before, next) => takeChangedBetween(before, next, copy) !== null,
    setReview,
    onChanged: () => setConsentFor(null),
  });

  useEffect(() => {
    const open = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!open) return;
    if (tx.phase.kind === 'idle' && reviewOpened.current !== offerId) {
      reviewOpened.current = offerId;
      tx.review();
    }
    if (review === null || review.offerId !== offerId) {
      setReview(null);
      setConsentFor(null);
      setLoanId(null);
      setRiskOpen(null);
      let live = true;
      readTakeReview(own, diamond, offerId, identity).then(
        (next) => {
          if (!live) return;
          setLoadError(null);
          setReview(next);
        },
        (e: unknown) => {
          if (live) setLoadError(refusalFromError(e).reason);
        },
      );
      return () => {
        live = false;
      };
    }
    // Opened once per request; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offerId]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: TakeReview;
    let nowTerms: TermsState;
    try {
      [next, nowTerms] = await Promise.all([readTakeReview(own, diamond, offerId, review.identity), own.read((c) => readTerms(c, diamond, account)).then((x) => x.value)]);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    if (nowTerms.kind === 'needed') return { kind: 'refused', refusal: { code: 'TermsNotAccepted', reason: text('accept.termsNewer'), reopensAt: null, remedy: null } };
    const what = takeChangedBetween(review, next, copy);
    if (what !== null) {
      if (current()) {
        setReview(next);
        setConsentFor(null);
      }
      return { kind: 'changed', what };
    }
    const blockers = takeBlockers(next, meta, copy);
    if (blockers.length > 0) return { kind: 'refused', refusal: { code: 'TakeBlocked', reason: blockers[0]!, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const blockers = review ? takeBlockers(review, meta, copy) : [];
  const consented = review !== null && consentFor === review.readAt;
  const termsLink = terms && terms.kind !== 'none' ? termsUrl(terms.version) : `${GUIDE_ORIGIN}/terms`;
  const riskLink = guideUrl(mode, 'rent-take-risks');
  const riskNeed = review !== null && review.creatorGate === 0 ? needFromAcceptCode(review.gate) : null;
  const symbol = (a: Hex) => meta?.[a.toLowerCase()]?.symbol ?? shortAddress(a);
  const pairLabel = review ? format('rent.pairName', { nft: symbol(review.offer.lendingAsset), pay: symbol(review.offer.prepayAsset) }) : '';

  const gate = review
    ? {
        ready: consented && blockers.length === 0,
        node: (
          <div className="accept-gate">
            {blockers.map((b) => (
              <Notice key={b} tone="danger" tier="A">
                {b}
              </Notice>
            ))}
            {riskNeed !== null && (
              <RiskGate chain={chain} own={own} need={riskNeed} source={{ kind: 'offer', offerId }} pairLabel={pairLabel} onOpen={() => setRiskOpen(riskNeed)} />
            )}
            <WhyLink summaryKey="accept.signSummary" detailKey="rentTake.signWhy" />
            <ApprovalWindowChoice step="takeRentalRequest" chain={chain} state={approvalWindow} />
            {blockers.length === 0 && (
              <p className="consent tier-a">
                <label>
                  <input type="checkbox" checked={consented} onChange={(e) => setConsentFor(e.target.checked ? review.readAt : null)} data-testid="rent-take-consent" />
                  <span>
                    {text('accept.consentLead')}
                    <a href={riskLink} target="_blank" rel="noreferrer">
                      {text('accept.consentRisk')}
                    </a>
                    {text('accept.consentAnd')}
                    <a href={termsLink} target="_blank" rel="noreferrer">
                      {text('accept.consentTerms')}
                    </a>
                    {text('accept.consentEnd')}
                  </span>
                </label>
              </p>
            )}
            {blockers.length === 0 && !consented && <p className="tier-b">{text('accept.consentNeeded')}</p>}
          </div>
        ),
      }
    : undefined;

  const describeAsset = (a: Hex) => {
    const m = meta?.[a.toLowerCase()];
    return m && m.decimals !== null ? { symbol: m.symbol ?? shortAddress(a), decimals: m.decimals } : null;
  };

  const close = () => {
    setReview(null);
    setConsentFor(null);
    setLoanId(null);
    setStep(null);
    setRiskOpen(null);
    onClose();
  };

  return (
    <div className="accept-offer rent-take" data-offer-id={offerId.toString()} data-testid="rent-take">
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => void load()}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      {riskOpen !== null && review !== null ? (
        <RiskStepFlow
          chain={chain}
          own={own}
          need={riskOpen}
          source={{ kind: 'offer', offerId }}
          pairLabel={pairLabel}
          flowKey={flowKey}
          onBack={() => {
            setRiskOpen(null);
            void load();
          }}
        />
      ) : (
        <ActionFlow
          finishOptions={{ collapseReceipt: true }}
          tx={tx}
          publicQueue
          identity={identity}
          reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
          receipt={review ? takeReceipt(review, meta, copy) : null}
          recheck={recheck}
          describeAsset={describeAsset}
          explorer={chain.blockExplorer}
          next={loanId !== null ? { label: format('rent.openRental', { id: loanId.toString() }), to: `/positions/${loanId.toString()}` } : null}
          gate={gate}
          onClose={close}
        />
      )}
    </div>
  );
}
