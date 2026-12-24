import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useConfig } from 'wagmi';
import { signTypedDataFor } from '../../shared/tx/walletGuard';
import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../../shared/copy/useCopy';
import {
  freshSignCheck,
  identityOf,
  listSignedOrder,
  openToAllTime,
  type ListAnswer,
  readSignReview,
  refusalSentence,
  signBlockers,
  signNewReceipt,
  type SignBlocker,
  type SignDraft,
  type SignedRecord,
} from '../../shared/desk/signNew';
import { SIGNED_OFFER_TYPES, signedOfferDomain, typedMessage } from '../../shared/desk/signedOrder';
import { refusalFromError } from '../../shared/eligibility/refusal';
import { GUIDE_ORIGIN, guideUrl } from '../../shared/help/guide';
import { RISK_GUIDE } from '../../shared/post/postCopy';
import { worldKey } from '../../shared/reads/identityKey';
import { tokenAmount, type TokenMetaMap } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { useWorldRail } from '../../shared/reads/world/WorldRailContext';
import { termsUrl, type TermsState } from '../../shared/terms/terms';
import { useStoredValue } from '../../shared/tx/txStore';
import { Notice } from '../../shared/ui/Notice';
import { Receipt } from '../../shared/ui/Receipt';
import { ServiceReference } from '../../shared/ui/ServiceReference';
import { shortAddress } from '../../shared/ui/format';
import { useNow } from '../../shared/ui/useNow';
import { useMode } from '../../app/ModeContext';
import { isPrivateOrder, namesList } from '../../shared/desk/privateLink';
import { keepPrivateOffer } from '../../shared/desk/privateOffers';
import { PrivateLinks } from '../../shared/desk/PrivateLinks';
import { takerSentence } from '../../shared/desk/takerText';
import { useContacts } from '../../shared/contacts/contacts';
import { withNickname } from '../../shared/contacts/contactText';
import { scheduleOnBook, type ScheduleAnswer } from '../../shared/desk/publication';
import { formatUtc } from '../../shared/ui/format';

type Hex = `0x${string}`;

/** Where the flow stands past the review, for one order: the wallet asked,
 *  the wallet's refusal, the book asked, or the book's answer. It is kept
 *  above the router with the signed order (RB-REVIEW): a page left while the
 *  wallet or the book is asked finds that step again on return, with no
 *  second signature or edit offered while the first may still complete, and
 *  the answer once it comes back. No step stored is the review. */
type Step =
  /** The chain read again before the wallet is asked; it stopped the
   *  signature, for a rule or because it gave no answer. */
  | { orderHash: Hex; step: 'checking' }
  | { orderHash: Hex; step: 'stopped'; blockers: SignBlocker[]; unread: string | null }
  | { orderHash: Hex; step: 'signing' }
  | { orderHash: Hex; step: 'not-signed'; reason: string }
  | { orderHash: Hex; step: 'listing' }
  | { orderHash: Hex; step: 'answered'; answer: ListAnswer }
  /** #4810 — a private order signed and kept; the wallet asked for the
   *  maker's consent to the book listing it from its open time, or the book
   *  asked with it. */
  | { orderHash: Hex; step: 'scheduling'; signature: Hex; kept: boolean }
  /** #4204 — a private order signed: its link. Sent to the book only with the
   *  maker's consent (#4810), and `schedule` is how that ended. */
  | { orderHash: Hex; step: 'linked'; signature: Hex; kept: boolean; schedule?: ScheduleAnswer };

const BLOCKER_TEXT: Readonly<Record<SignBlocker, Parameters<CopyAccess['text']>[0]>> = {
  'no-book': 'signNew.noBook',
  identity: 'signNew.identityMoved',
  lapsed: 'signNew.lapsed',
  opened: 'signNew.opened',
  'list-opened': 'signNew.listOpened',
};

/**
 * OFF-59 — the review and the signature for a new signed order from the
 * desk's ticket. The receipt states the order the wallet signs, that
 * nothing is set aside, what a fill draws from the signer's own vault and
 * what the vault holds free of it now, and that only an on-chain cancel
 * stops the order before it lapses. One consent to the Risk Disclosures and
 * Terms (the signature is the maker's consent at fill), one wallet prompt,
 * then one POST to the offer book, whose answer is stated as it came:
 * listed, refused with its reason, or unknown with a way to send it again.
 */
export function SignOrder({
  flowKey,
  sign,
  chain,
  own,
  meta,
  terms,
  copy,
  onEdit,
  onClose,
}: {
  flowKey: string;
  sign: SignDraft;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  terms: TermsState | null;
  copy: CopyAccess;
  onEdit: () => void;
  /** `listed`: the book listed the order, so the ticket starts afresh. */
  onClose: (listed: boolean) => void;
}) {
  const { text, format } = copy;
  const config = useConfig();
  const world = useWorldRail();
  const queryClient = useQueryClient();
  const { mode } = useMode();
  const nowMs = useNow();
  const diamond = chain.diamondAddress as Hex;
  const identity = identityOf(own.chainId, own.account);
  const [record, setRecord] = useStoredValue<SignedRecord>(`${flowKey}:signed`);
  const [consentFor, setConsentFor] = useStoredValue<string>(`${flowKey}:signConsent`);
  const [stored, setStep] = useStoredValue<Step>(`${flowKey}:signStep`);
  const step = stored !== null && stored.orderHash === sign.orderHash ? stored : null;
  const busy = step?.step === 'checking' || step?.step === 'signing' || step?.step === 'listing' || step?.step === 'scheduling';

  const read = useOwnRead(['deskSign', sign.orderHash], (c) => readSignReview(c, diamond, sign.order), { enabled: identity === sign.identity });
  const review = read.data;
  const ctx = { identity, bookConfigured: world.indexer.origin !== null };
  // What the last check before signing found stands until the ticket is
  // edited: an order past its time never comes back within it.
  const found = signBlockers(sign, review, ctx);
  const blockers = step?.step === 'stopped' ? [...new Set([...found, ...step.blockers])] : found;
  const consented = consentFor === sign.orderHash;
  /** #4204/#4811 — an order reserved for one wallet or a list travels by
   *  link, not the book. */
  const privately = isPrivateOrder(sign.order);
  const contacts = useContacts();

  const amount = (asset: Hex, v: bigint, exact = false) => tokenAmount(v, asset, meta, format, exact);
  const describeAsset = (a: Hex) => {
    const m = meta?.[a.toLowerCase()];
    return m && m.decimals !== null ? { symbol: m.symbol ?? shortAddress(a), decimals: m.decimals } : null;
  };

  // The book's answer is the end of the flow for that order: a listing or a
  // refusal drops the kept signature; an unknown answer keeps it to resend.
  // Every write goes to the store, so it lands whether or not this page is
  // still shown.
  const list = async (rec: SignedRecord) => {
    setStep({ orderHash: rec.orderHash, step: 'listing' });
    const answer = await listSignedOrder(world.indexer, rec);
    if (answer.kind !== 'unknown') setRecord(null);
    if (answer.kind === 'listed') void queryClient.invalidateQueries({ queryKey: worldKey(sign.chainId, 'mySignedOrders') });
    setStep({ orderHash: rec.orderHash, step: 'answered', answer });
  };

  const signAndList = async () => {
    if (!consented || blockers.length > 0 || review == null || busy) return;
    setStep({ orderHash: sign.orderHash, step: 'checking' });
    const fresh = await freshSignCheck(async () => (await own.read((c) => readSignReview(c, diamond, sign.order))).value, sign, ctx);
    if (!fresh.ok) {
      setStep({ orderHash: sign.orderHash, step: 'stopped', blockers: 'blockers' in fresh ? fresh.blockers : [], unread: 'unread' in fresh ? fresh.unread : null });
      return;
    }
    setStep({ orderHash: sign.orderHash, step: 'signing' });
    let signature: Hex;
    try {
      signature = await signTypedDataFor(config, sign.chainId, {
        account: own.account,
        domain: signedOfferDomain(sign.chainId, diamond),
        types: SIGNED_OFFER_TYPES,
        primaryType: 'SignedOffer',
        message: typedMessage(sign.order),
      });
    } catch (e) {
      setStep({ orderHash: sign.orderHash, step: 'not-signed', reason: refusalFromError(e).reason });
      return;
    }
    if (privately) {
      const offer = { chainId: sign.chainId, order: sign.order, orderHash: sign.orderHash, signature };
      const kept = keepPrivateOffer(sign.listed.length === 0 ? offer : { ...offer, listed: sign.listed });
      if (!sign.publish) {
        setStep({ orderHash: sign.orderHash, step: 'linked', signature, kept });
        return;
      }
      // #4810 — the second signature: the maker's consent to the book
      // keeping this order and listing it from its open time.
      setStep({ orderHash: sign.orderHash, step: 'scheduling', signature, kept });
      const schedule = await scheduleOnBook(
        world.indexer,
        offer,
        diamond,
        (typed) => signTypedDataFor(config, sign.chainId, { account: own.account, ...typed }),
        (e) => refusalFromError(e).reason,
      );
      setStep({ orderHash: sign.orderHash, step: 'linked', signature, kept, schedule });
      return;
    }
    const rec: SignedRecord = { identity: sign.identity, chainId: sign.chainId, order: sign.order, orderHash: sign.orderHash, signature };
    setRecord(rec);
    await list(rec);
  };

  // Leaving the flow while the book's answer is unknown keeps nothing here:
  // whether the order was listed is then read under Your signed orders.
  const close = (listed: boolean) => {
    setRecord(null);
    setConsentFor(null);
    setStep(null);
    onClose(listed);
  };

  const firstFocus = useRef<HTMLHeadingElement>(null);
  const answered = step?.step === 'answered' || step?.step === 'linked';
  useEffect(() => {
    if (answered) firstFocus.current?.focus();
  }, [answered]);

  const termsLink = terms && terms.kind !== 'none' ? termsUrl(terms.version) : `${GUIDE_ORIGIN}/terms`;
  const riskLink = guideUrl(mode, RISK_GUIDE[sign.draft.side]);

  if (step?.step === 'linked') {
    return (
      <div className="repay-loan" data-testid="desk-private-made" data-kept={String(step.kept)}>
        <h3 ref={firstFocus} tabIndex={-1}>
          {text(namesList(sign.order) ? 'privateLink.madeTitleList' : 'privateLink.madeTitle')}
        </h3>
        <Notice tone="ok" tier="A">
          {namesList(sign.order) ? text('privateLink.madeList') : `${text('privateLink.made')} ${takerSentence(sign.order, copy)}`}
        </Notice>
        <PrivateLinks offer={{ chainId: sign.chainId, order: sign.order, orderHash: sign.orderHash, signature: step.signature }} listed={sign.listed} copy={copy} />
        <Notice tone={step.kept ? 'info' : 'warn'} tier={step.kept ? 'B' : 'A'}>
          {text(step.kept ? 'privateLink.keptHere' : 'privateLink.notKeptHere')}
        </Notice>
        {step.schedule !== undefined ? (
          <ScheduleResult answer={step.schedule} opensAt={openToAllTime(sign.order)} copy={copy} />
        ) : (
          <p className="tier-b" data-testid="desk-private-unlisted">
            {text('privateLink.bookNotHeld')}
          </p>
        )}
        <p className="actions">
          <button type="button" className="btn" onClick={() => close(true)} data-testid="desk-sign-done">
            {text('signNew.done')}
          </button>
        </p>
      </div>
    );
  }

  if (step?.step === 'answered') {
    const a = step.answer;
    return (
      <div className="repay-loan" data-testid="desk-sign-result" data-kind={a.kind}>
        <h3 ref={firstFocus} tabIndex={-1}>
          {text(a.kind === 'listed' ? 'signNew.listedTitle' : a.kind === 'refused' ? 'signNew.refusedTitle' : 'signNew.unknownTitle')}
        </h3>
        {a.kind === 'listed' && (
          <Notice tone="ok" tier="A">
            {text(a.fresh ? 'signNew.listed' : 'signNew.alreadyListed')} {format('signNew.orderHash', { hash: shortAddress(a.orderHash) })}
          </Notice>
        )}
        {a.kind === 'refused' && (
          <Notice tone="danger" tier="A">
            {refusalSentence(a.code, copy)} {text('signNew.refusedForgotten')}
            <ServiceReference reference={a.reference} />
          </Notice>
        )}
        {a.kind === 'unknown' && (
          <Notice tone="warn" tier="A">
            {format('signNew.unknown', { reason: a.reason })}
            <ServiceReference reference={a.reference} />
          </Notice>
        )}
        <p className="actions">
          {a.kind === 'unknown' && record !== null && (
            <button type="button" className="btn btn-primary" onClick={() => void list(record)} data-testid="desk-sign-resend">
              {text('signNew.resend')}
            </button>
          )}
          {a.kind === 'refused' ? (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setStep(null);
                onEdit();
              }}
              data-testid="desk-sign-edit"
            >
              {text('signNew.edit')}
            </button>
          ) : (
            <button type="button" className="btn" onClick={() => close(a.kind === 'listed')} data-testid="desk-sign-done">
              {text('signNew.done')}
            </button>
          )}
        </p>
      </div>
    );
  }

  return (
    <div className="repay-loan" data-testid="desk-sign-review">
      {read.state === 'reading' && review == null && <p className="tier-b">{text('signNew.reading')}</p>}
      {read.state === 'failed' && review == null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: read.error ?? 'no answer' })}
        </Notice>
      )}
      {review != null && <Receipt receipt={signNewReceipt(sign, review, amount, copy, (w) => withNickname(w, contacts, copy))} describeAsset={describeAsset} nowMs={nowMs} />}
      {blockers.map((b) => (
        <Notice key={b} tone="danger" tier="A">
          {text(BLOCKER_TEXT[b])}
        </Notice>
      ))}
      {step?.step === 'stopped' && step.unread !== null && (
        <div data-testid="desk-sign-unread">
          <Notice tone="danger" tier="A">
            {format('signNew.clockUnread', { reason: step.unread })}
          </Notice>
        </div>
      )}
      {step?.step === 'not-signed' && (
        <Notice tone="danger" tier="A">
          {format('signNew.notSigned', { reason: step.reason })}
        </Notice>
      )}
      {review != null && blockers.length === 0 && (
        <p className="consent tier-a">
          <label>
            <input
              type="checkbox"
              checked={consented}
              disabled={busy}
              onChange={(e) => setConsentFor(e.target.checked ? sign.orderHash : null)}
              data-testid="desk-sign-consent"
            />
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
      {busy && (
        <p className="tier-b" aria-live="polite" data-testid="desk-sign-step">
          {text(step?.step === 'checking' ? 'signNew.stepCheck' : step?.step === 'signing' ? 'signNew.stepSign' : step?.step === 'scheduling' ? 'signNew.stepConsent' : 'signNew.stepList')}
        </p>
      )}
      <div className="thumb-action">
        <div className="thumb-buttons">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!consented || blockers.length > 0 || review == null || busy}
            onClick={() => void signAndList()}
            data-testid="desk-sign-submit"
          >
            {text(privately ? (namesList(sign.order) ? 'privateLink.submitList' : 'privateLink.submit') : 'signNew.submit')}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              setStep(null);
              onEdit();
            }}
            data-testid="desk-sign-edit"
          >
            {text('signNew.edit')}
          </button>
        </div>
        {review != null && blockers.length === 0 && !consented && <p className="tier-b">{text('accept.consentNeeded')}</p>}
      </div>
    </div>
  );
}

/** #4810 — how the schedule on the offer book ended, as it came: kept and
 *  listed from its open time, refused with the book's reason, not known, or
 *  not signed. The order and its link stand in every case. */
export function ScheduleResult({ answer, opensAt, copy }: { answer: ScheduleAnswer; opensAt: bigint; copy: CopyAccess }) {
  const { text, format } = copy;
  return (
    <div data-testid="desk-private-schedule" data-kind={answer.kind}>
      {answer.kind === 'listed' && (
        <Notice tone="ok" tier="A">
          {format('signNew.scheduled', { at: formatUtc(opensAt) })}
        </Notice>
      )}
      {answer.kind === 'refused' && (
        <Notice tone="warn" tier="A">
          {refusalSentence(answer.code, copy)} {text('signNew.scheduleStillPrivate')}
          <ServiceReference reference={answer.reference} />
        </Notice>
      )}
      {answer.kind === 'unknown' && (
        <Notice tone="warn" tier="A">
          {format('signNew.scheduleUnknown', { reason: answer.reason })}
          <ServiceReference reference={answer.reference} />
        </Notice>
      )}
      {answer.kind === 'not-signed' && (
        <Notice tone="warn" tier="A">
          {format('signNew.scheduleNotSigned', { reason: answer.reason })}
        </Notice>
      )}
    </div>
  );
}
