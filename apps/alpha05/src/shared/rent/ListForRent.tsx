import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import { sendWrite } from '../tx/send';
import { signTypedDataFor } from '../tx/walletGuard';
import { freshNonce, offerPostHash, offerSetAside, proveOfferPost, sendProof, type VaultProof } from '../post/vaultCommit';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useMode } from '../../app/ModeContext';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, stopped, stoppedSend } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { GUIDE_ORIGIN, guideUrl } from '../help/guide';
import { nftRoute } from '../nft/nftStake';
import { readVault } from '../offers/reads';
import { createdOffer } from '../post/postOutcome';
import { CREATE_ABI } from '../post/postReview';
import { OFFER_TYPE_LENDER } from '../post/postModel';
import { RiskGate, RiskStepFlow } from '../risk/RiskAccessStep';
import type { RiskNeed } from '../risk/riskAccess';
import type { TokenMetaMap } from '../reads/tokens';
import { readTerms, termsUrl, type TermsState } from '../terms/terms';
import { nftAsideLegs, nftRestingLegs, nftSend, nftStopReason } from '../tx/nftSend';
import { missing, type LegOutcome } from '../tx/outcome';
import { askAfter } from '../tx/simulate';
import { readValidUntil } from '../tx/deadline';
import { ApprovalWindowChoice, useApprovalWindow } from '../tx/ApprovalWindow';
import { useStoredValue, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { shortAddress } from '../ui/format';
import type { ListDraft } from './listModel';
import { listedNftName, listReceipt } from './listReceipt';
import { listBlockers, listChangedBetween, listPromptCount, listRefusal, listRiskNeed, readListReview, rentalListPair, type ListReview } from './listReview';

type Hex = `0x${string}`;

/** The store key the owner's listing flow lives under. */
export const RENT_LIST_KEY = 'rent.list';

interface ListForRentProps {
  draft: ListDraft;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  terms: TermsState | null;
  /** Back to the form to change a figure (the typed listing is kept). */
  onEdit: () => void;
  /** The flow is finished or abandoned; `posted` when the listing was
   *  recorded, so the typed form is cleared. */
  onClose: (posted: boolean) => void;
}

/**
 * NFT-01 — an owner lists an NFT for rent. The review is the protocol's own
 * verdict on the listing as a dry run from this wallet, with every term it
 * binds; the single Risk and Terms consent is bound to that read. The wallet
 * sends the NFT to its own vault, naming this exact listing (#4988), and
 * that send stands in place of a signature; one that rests in the vault
 * already is set aside by a signature. Nothing is approved. The listing is
 * dry-run again after it, and only then sent. If anything stops it once the
 * NFT has arrived, the stop says that it rests in the vault. The outcome is
 * measured from the
 * transaction's own logs: the listing recorded, and the NFT set aside in the
 * owner's own vault.
 */
export function ListForRent({ draft, chain, own, meta, terms, onEdit, onClose }: ListForRentProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const { mode } = useMode();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowKey = RENT_LIST_KEY;
  const [review, setReview] = useStoredValue<ListReview>(`${flowKey}:review`);
  const [consentFor, setConsentFor] = useStoredValue<number>(`${flowKey}:consent`);
  const [offerId, setOfferId] = useStoredValue<bigint>(`${flowKey}:offer`);
  const [riskOpen, setRiskOpen] = useStoredValue<RiskNeed>(`${flowKey}:risk`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  /** The NFT this flow sent to the vault, by name, until the listing that
   *  sets it aside confirms. */
  const resting = useRef<string | null>(null);
  const counter = useRef<{ n: number; total: number }>({ n: 0, total: 0 });

  const approvalWindow = useApprovalWindow('postRentalListing', chain);
  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no listing under review');
      const r = review;
      counter.current = { n: 0, total: listPromptCount(r) };
      const say = (what: string) => setStep(format('flow.stepOf', { n: String(++counter.current.n), total: String(counter.current.total), what }));
      resting.current = null;
      const nft = listedNftName(r, meta, format);
      const io = nftSend({ own, config, chainId: chain.chainId, diamond, copy, tokenName: nft, say });

      // 1. Where the NFT is, read again so a change since the review stops
      //    before any prompt; the vault it goes to exists before it is sent.
      const ready = await io.ready(r.stake);
      let since = ready.since;

      const stop = (reason: string): never => {
        throw stopped('ListingStopped', nftStopReason(reason, resting.current, copy));
      };

      // The deadline (#3412) is read from the chain's clock now, so the
      // signature, the dry run and the write carry the same one.
      const validUntil = await readValidUntil(own, 'postRentalListing', approvalWindow.choice);

      // 2. What sets the token aside (#3379): the owner's send, which names
      //    exactly this listing, or the signature of the same commitment in
      //    the vault's own domain when the token rests there already.
      let proof: VaultProof;
      if (nftRoute(r.stake).kind === 'send') {
        const nonce = freshNonce();
        since = await io.sendAndWait(r.stake, ready.vault, offerPostHash(r.params, offerSetAside(r.params, 0n), nonce, validUntil));
        resting.current = nft;
        proof = sendProof(nonce, validUntil);
      } else {
        const proved = await proveOfferPost(
          {
            chainId: chain.chainId,
            readVault: async () => ready.vault,
            say: () => say(text('vaultCommit.stepSign')),
            sign: (typed) => signTypedDataFor(config, chain.chainId, { account, ...typed }),
          },
          r.params,
          0n,
          validUntil,
        );
        if (proved.kind !== 'proved') return stop(format('rentList.stoppedAfterApproval', { reason: listRefusal(proved.error, copy) }));
        proof = proved.proof;
      }
      const args = [r.params, validUntil, proof] as const;

      // 3. The dry run with the NFT in the vault and the proof in place: the
      //    protocol's verdict on the whole listing.
      const dry = await askAfter(own, since, (c, blockNumber) => c.simulateContract({ address: diamond, abi: CREATE_ABI, functionName: 'createOffer', args, account, blockNumber }));
      if (dry.kind === 'reverted') return stop(format('rentList.dryRunRefused', { reason: listRefusal(dry.error, copy) }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));

      // 4. The listing.
      say(text('rentList.stepSend'));
      try {
        return await sendWrite(config, { address: diamond, abi: CREATE_ABI, functionName: 'createOffer', args, chainId: chain.chainId, account });
      } catch (e) {
        throw stoppedSend('ListingStopped', e, () => nftStopReason(format('rentList.stoppedAfterApproval', { reason: listRefusal(e, copy) }), resting.current, copy));
      }
    },
    unwind: async () => null,
    landedBefore: async () => nftRestingLegs(resting.current, copy),
    measure: async (receipt, at) => {
      if (!review) return [];
      const r = review;
      const legs: LegOutcome[] = [];
      const id = createdOffer(receipt.logs, diamond, account, OFFER_TYPE_LENDER);
      if (id !== null) {
        setOfferId(id);
        legs.push({ status: 'done', label: format('rentList.legListing', { id: id.toString() }) });
      } else {
        legs.push(missing(text('rentList.legNoListing'), text('rentList.noListing')));
      }
      const nft = listedNftName(r, meta, format);
      const label = format('rentList.legLocked', { nft });
      let vault: Hex | null = null;
      try {
        vault = await at.read((c, b) => readVault(c, diamond, account, b));
      } catch {
        vault = null;
      }
      legs.push(...nftAsideLegs(r.stake, receipt.logs, vault, label, nft, copy));
      return legs;
    },
  });

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await readListReview(own, diamond, draft, identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  // RB-RAILS: read again each block while the review is on screen.
  const onReview = tx.phase.kind === 'review' && review !== null && review.draft === draft;
  useReviewRefresh<ListReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => readListReview(own, diamond, before.draft, before.identity),
    sameSubject: (a, b) => a.draft === b.draft,
    changed: (before, next) => listChangedBetween(before, next, copy) !== null,
    setReview,
    onChanged: () => setConsentFor(null),
  });

  // Open the review for this draft when the panel opens on it.
  const opened = useRef<ListDraft | null>(null);
  useEffect(() => {
    const open = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!open) return;
    if (tx.phase.kind === 'idle' && opened.current !== draft) {
      opened.current = draft;
      tx.review();
    }
    if (review === null || review.draft !== draft) {
      setReview(null);
      setConsentFor(null);
      setOfferId(null);
      setRiskOpen(null);
      let live = true;
      readListReview(own, diamond, draft, identity).then(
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
    // Opened once per draft; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: ListReview;
    let nowTerms: TermsState;
    try {
      [next, nowTerms] = await Promise.all([readListReview(own, diamond, review.draft, review.identity), own.read((c) => readTerms(c, diamond, account)).then((x) => x.value)]);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    if (nowTerms.kind === 'needed') return { kind: 'refused', refusal: { code: 'TermsNotAccepted', reason: text('rentList.termsNewer'), reopensAt: null, remedy: null } };
    const what = listChangedBetween(review, next, copy);
    if (what !== null) {
      if (current()) {
        setReview(next);
        setConsentFor(null);
      }
      return { kind: 'changed', what };
    }
    const blockers = listBlockers(next, meta, copy);
    if (blockers.length > 0) return { kind: 'refused', refusal: { code: 'ListingBlocked', reason: blockers[0]!, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const clear = () => {
    setReview(null);
    setConsentFor(null);
    setOfferId(null);
    setStep(null);
    setRiskOpen(null);
  };
  const close = () => {
    const posted = offerId !== null;
    clear();
    onClose(posted);
  };
  const edit = () => {
    tx.reset();
    clear();
    onEdit();
  };

  const blockers = review ? listBlockers(review, meta, copy) : [];
  const consented = review !== null && consentFor === review.readAt;
  const termsLink = terms && terms.kind !== 'none' ? termsUrl(terms.version) : `${GUIDE_ORIGIN}/terms`;
  const riskLink = guideUrl(mode, 'rent-list-risks');
  const riskNeed = review ? listRiskNeed(review) : null;
  const riskPair = review ? rentalListPair(review.draft) : null;
  const symbol = (a: Hex) => meta?.[a.toLowerCase()]?.symbol ?? shortAddress(a);
  const pairLabel = review ? format('rent.pairName', { nft: listedNftName(review, meta, format), pay: symbol(review.draft.payment) }) : '';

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
            {riskNeed !== null && riskPair !== null && (
              <RiskGate chain={chain} own={own} need={riskNeed} source={{ kind: 'pair', pair: riskPair }} pairLabel={pairLabel} onOpen={() => setRiskOpen(riskNeed)} />
            )}
            <WhyLink summaryKey="rentList.whySummary" detailKey="rentList.why" />
            <ApprovalWindowChoice step="postRentalListing" chain={chain} state={approvalWindow} />
            {blockers.length === 0 && (
              <p className="consent tier-a">
                <label>
                  <input type="checkbox" checked={consented} onChange={(e) => setConsentFor(e.target.checked ? review.readAt : null)} data-testid="rent-list-consent" />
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
            {tx.phase.kind === 'review' && (
              <p>
                <button type="button" className="btn btn-link" onClick={edit} data-testid="rent-list-edit">
                  {text('rentList.edit')}
                </button>
              </p>
            )}
          </div>
        ),
      }
    : undefined;

  const describeAsset = (a: Hex) => {
    const m = meta?.[a.toLowerCase()];
    return m && m.decimals !== null ? { symbol: m.symbol ?? shortAddress(a), decimals: m.decimals } : null;
  };

  return (
    <div className="rent-list-flow" data-testid="rent-list-flow">
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => void load()}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      {riskOpen !== null && riskPair !== null ? (
        <RiskStepFlow
          chain={chain}
          own={own}
          need={riskOpen}
          source={{ kind: 'pair', pair: riskPair }}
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
          receipt={review ? listReceipt(review, meta, copy) : null}
          recheck={recheck}
          describeAsset={describeAsset}
          explorer={chain.blockExplorer}
          next={offerId === null ? null : { label: format('rentList.openListing', { id: offerId.toString() }), to: `/offers/${offerId.toString()}` }}
          gate={gate}
          onClose={close}
        />
      )}
    </div>
  );
}
