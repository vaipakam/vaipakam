import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useMode } from '../../app/ModeContext';
import { useCopy } from '../copy/useCopy';
import { guideUrl } from '../help/guide';
import type { Receipt } from '../receipt/types';
import { DelegationReview, useDelegation } from '../tx/DelegationNotice';
import { blocksSigning } from '../tx/delegation';
import { simulateCall } from '../tx/simulate';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { KeyRiskList } from '../risk/KeyRiskList';
import { formatUtc, formatUtcDate, shortAddress } from '../ui/format';
import { PRIVACY_URL, acceptTermsCall, fingerprint, readTerms, termsUrl } from './terms';
import { inFlight } from '../tx/txStore';
import type { TermsGate, TermsSession } from './useTermsGate';

/**
 * ACC-15 — the Terms prompt after connecting or at a gated action. It names the action that asked, the version in force on
 * the action's network, its fingerprint, the version's permanent address and
 * the privacy notice; accepting records that one version and fingerprint
 * against the wallet, once. Before the wallet opens the Terms are read
 * again: a newer version replaces the one shown, and an acceptance recorded
 * meanwhile (another tab) lets the action continue without a second one.
 * Declining costs nothing: no approval or other step runs before it.
 *
 * A view of the asking section's `TermsGate`: the session and its tracker
 * live there, so unmounting this prompt (a wallet or network switch) loses
 * nothing, and a review opened under one identity is never signed, or
 * continued, under another.
 */
export function TermsPrompt(props: Parameters<typeof WalletTerms>[0]) {
  return <WalletTerms key={reviewIdentity(props.own)} {...props} />;
}

function WalletTerms({
  asker,
  connecting = false,
  gate,
  session,
  chain,
  own,
  onAccepted,
  onClose,
  notice,
}: {
  /** The action that asked, as a phrase ("Turning on the fee discount"). */
  asker: string;
  connecting?: boolean;
  gate: TermsGate;
  session: TermsSession;
  chain: SupportedChain;
  own: OwnStateClient;
  onAccepted: () => void;
  onClose: () => void;
  /** A statement the asker adds above the review (the Connect step's
   *  missing-gas notice). */
  notice?: ReactNode;
}) {
  const { text, format } = useCopy();
  const { mode } = useMode();
  const dialog = useRef<HTMLDialogElement>(null);
  const { tx } = gate;
  const reviewed = session.terms;
  const announced = reviewed.alsoAnnounced ?? reviewed.posture.announced;
  const diamond = chain.diamondAddress;
  const identity = reviewIdentity(own);
  const moved = identity !== session.identity;

  const delegation = useDelegation(own.account, chain);
  const [acknowledged, setAcknowledged] = useState(false);
  // A changed delegate can also be discovered by the final signing check.
  // Never replace a pending transaction or its receipt with a wallet check.
  const checking = !moved && !session.settled && (tx.phase.kind === 'idle' || tx.phase.kind === 'review' || tx.phase.kind === 'failed');
  const blocked = checking && delegation && blocksSigning(delegation) ? delegation : null;
  const stage = blocked ? 'wallet' : checking && !delegation ? 'checking' : 'terms';
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (!el.open) el.showModal();
    el.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [stage]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    const fresh = (await own.read((c) => readTerms(c, diamond, own.account))).value;
    if (fresh.kind !== 'needed') {
      if (current()) gate.update({ settled: true, readAt: Date.now() });
      return { kind: 'changed', what: text('terms.changedSettled') };
    }
    if (
      fresh.version !== reviewed.version || fresh.hash !== reviewed.hash ||
      fresh.alsoAnnounced?.hash !== reviewed.alsoAnnounced?.hash ||
      fresh.alsoAnnounced?.version !== reviewed.alsoAnnounced?.version ||
      fresh.posture.announced?.effectiveAt !== reviewed.posture.announced?.effectiveAt ||
      fresh.posture.announced?.minVersion !== reviewed.posture.announced?.minVersion
    ) {
      if (current()) gate.update({ terms: fresh, readAt: Date.now() });
      return { kind: 'changed', what: text('terms.changedVersion') };
    }
    if (current()) gate.update({ readAt: Date.now() });
    return simulateCall(own, { address: diamond, ...acceptTermsCall(reviewed) });
  };

  const receipt: Receipt = {
    title: text('terms.receiptTitle'),
    rows: [
      { label: text('terms.rowVersion'), value: { kind: 'text', text: String(reviewed.version) }, binding: true },
      { label: text('terms.rowFingerprint'), value: { kind: 'text', text: fingerprint(reviewed.hash) }, binding: true },
      { label: text('terms.rowNetwork'), value: { kind: 'text', text: chain.name }, binding: true },
      { label: text('terms.rowFunds'), value: { kind: 'text', text: text('terms.funds') }, binding: false },
    ],
    consequences: [],
    prompts: 1,
    readAt: session.readAt,
  };

  const close = () => {
    dialog.current?.close();
    onClose();
  };

  const proceed = moved ? (
    <Notice tone="warn" tier="A">
      {text('flow.identityChanged')}
    </Notice>
  ) : (
    <button type="button" className="btn btn-primary" onClick={onAccepted}>
      {format('terms.continue', { asker })}
    </button>
  );

  return (
    <dialog
      ref={dialog}
      className="terms-prompt terms-prompt--review"
      data-stage={stage}
      aria-labelledby="terms-title"
      onCancel={(e) => {
        // Escape never closes while the wallet or the chain is still working.
        if (inFlight(tx.phase)) e.preventDefault();
        else onClose();
      }}
    >
      <div className="terms-context">
        {(blocked || acknowledged) && <span className="badge">{text(blocked ? 'terms.firstStep' : 'terms.secondStep')}</span>}
        <span>{chain.name}</span>
        <bdi>{shortAddress(own.account)}</bdi>
      </div>
      {stage === 'terms' && checking && (
        <button className="btn terms-top-close" type="button" onClick={close}>{text('flow.close')}</button>
      )}
      <h2 id="terms-title" ref={heading} tabIndex={-1}>
        {text(stage === 'terms' ? 'terms.title' : 'terms.walletCheck')}
      </h2>
      {stage !== 'terms' ? (
        <>
          {blocked ? (
            <>
              <p>{text('terms.beforeTerms')}</p>
              <DelegationReview key={blocked.delegate} account={own.account} chain={chain} state={blocked} onConfirm={() => setAcknowledged(true)} />
            </>
          ) : <p role="status">{text('terms.checkWallet')}</p>}
          <button className="btn terms-cancel" type="button" onClick={close}>{text('flow.cancel')}</button>
        </>
      ) : (
        <>
          {delegation?.kind === 'unread' && <DelegationReview account={own.account} chain={chain} state={delegation} />}
          <p className="tier-a">{format(connecting ? 'terms.connectIntro' : 'terms.asks', { asker, chain: chain.name, version: String(reviewed.version) })}</p>
          {reviewed.previous && (
            <p className="tier-b">{format('terms.newer', { previous: String(reviewed.previous.version), when: formatUtc(reviewed.previous.acceptedAt) })}</p>
          )}
          {announced && (reviewed.alsoAnnounced || !announced.newVersion) && (
            <div data-testid="connect-terms-announced">
              <Notice tone="warn" tier="A">
                {format(announced.newVersion ? 'connectTerms.announcedVersion' : 'connectTerms.announcedMinimum', {
                  version: String(announced.newVersion ? announced.version : announced.minVersion),
                  date: formatUtcDate(announced.effectiveAt),
                })}
              </Notice>
            </div>
          )}
          <ul className="terms-links">
            <li>
              <a href={termsUrl(reviewed.version)} target="_blank" rel="noreferrer">
                {format('terms.read', { version: String(reviewed.version) })}
              </a>
            </li>
            {reviewed.alsoAnnounced && (
              <li>
                <a href={termsUrl(reviewed.alsoAnnounced.version)} target="_blank" rel="noreferrer">
                  {format('terms.read', { version: String(reviewed.alsoAnnounced.version) })}
                </a>
              </li>
            )}
            <li>
              <a href={guideUrl(mode, 'terms-gate')} target="_blank" rel="noreferrer">
                {text('terms.guide')}
              </a>
            </li>
            <li>
              <a href={PRIVACY_URL} target="_blank" rel="noreferrer">
                {text('terms.privacy')}
              </a>
            </li>
          </ul>
          <p className="tier-b">{text('terms.english')}</p>
          <div className="terms-review-layout">
            <div className="terms-review-risks">
              <h3>{text('keyRisks.title')}</h3>
              <p className="tier-b">{text('keyRisks.lead')}</p>
              <KeyRiskList testId="terms-key-risks" />
            </div>
            <div className="terms-review-action">
              {notice}
              {session.settled ? (
                <>
                  <p className="actions">{proceed}</p>
                  <p className="actions">
                    <button type="button" className="btn" onClick={close}>
                      {text('flow.close')}
                    </button>
                  </p>
                </>
              ) : (
                <ActionFlow
                  tx={tx}
                  identity={identity}
                  reviewedFor={session.identity}
                  receipt={receipt}
                  recheck={recheck}
                  describeAsset={() => null}
                  explorer={chain.blockExplorer}
                  next={null}
                  after={(outcome) => (outcome.verdict === 'done' ? <p className="actions">{proceed}</p> : null)}
                  onClose={close}
                />
              )}
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
