import { useState, type ReactNode } from 'react';
import { useConfig } from 'wagmi';
import { sendWrite } from '../tx/send';
import { useOwnStateClient } from '../../chain/ownRail';
import { getSupportedChain } from '../../chain/chains';
import { requireSelector } from '../capability/types';
import { selectorOf, useCapabilities } from '../capability/CapabilityContext';
import { useCopy } from '../copy/useCopy';
import { SWITCH_EFFECTS } from '../eligibility/switchClasses';
import { WhyLink } from '../help/WhyLink';
import { useChainRead } from '../reads/chainRead';
import { readPosture, usePosture } from '../reads/posture';
import { useOwnRead } from '../reads/useOwnRead';
import { TermsPrompt } from '../terms/TermsPrompt';
import { readTerms } from '../terms/terms';
import { useTermsGate } from '../terms/useTermsGate';
import { useTerms } from '../terms/useTerms';
import { simulateCall } from '../tx/simulate';
import { holdsFlow } from '../tx/txStore';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { useHoldDiscount } from './holdDiscount';
import { SET_CONSENT_SIGNATURE, VPFI_DISCOUNT_ABI, consentReceipt, readDeliveryMode, readFeeDiscountConsent, type Reviewed } from './feeDiscount';

type Hex = `0x${string}`;

/**
 * RW-07 — the operable fee-discount toggle (a status-only chip would breach
 * the canonical text: the setting must be manageable away from the VPFI
 * vault page). Turning it on is new enablement, so the Terms gate applies
 * (ACC-15); turning it off never is. The protocol's global pause closes the
 * call in BOTH directions, so a pause is named as the refusal, with what
 * stays open, rather than a button that would fail. Where the network has no
 * platform token installed, no holding discount exists, so the section says
 * fees are charged in full and offers no setting.
 */
export function FeeDiscountConsent({ headingId }: { headingId?: string } = {}) {
  const { text, format } = useCopy();
  const config = useConfig();
  const own = useOwnStateClient();
  const chain = getSupportedChain(own?.chainId);
  const diamond = (chain?.diamondAddress ?? '0x') as Hex;
  const account = (own?.account ?? '0x') as Hex;
  const hold = useHoldDiscount(chain);
  // No platform token on this network: no wallet has a discount tier, so the
  // setting changes nothing and every fee is charged in full (launch rule).
  const enabled = chain !== null && hold !== 'none';
  const consent = useOwnRead(['feeDiscountConsent', diamond], (c) => readFeeDiscountConsent(c, diamond, account), { enabled });
  const mode = useChainRead(['feeDiscountMode', diamond], (c) => readDeliveryMode(c, diamond), { enabled });
  const posture = usePosture(diamond);
  const terms = useTerms();
  const { caps } = useCapabilities();
  const routed = requireSelector(caps, selectorOf(SET_CONSENT_SIGNATURE), text('consent.capabilityName'));
  /** The review's inputs, with the wallet and network they were read
   *  under, so a switch while the section is unmounted cannot carry the
   *  review to another identity (RB-REVIEW). */
  const [reviewed, setReviewed] = useState<(Reviewed & { identity: string }) | null>(null);
  /** The Terms acceptance this action asks for; held in the app's
   *  transaction store, so no unmount drops it. */
  const termsGate = useTermsGate('home.consent.terms', chain, own);

  const target = reviewed?.target ?? false;
  const tx = useTrackedTx({
    key: 'home.consent',
    chainId: chain?.chainId ?? 0,
    account,
    sources: own?.sources ?? [],
    send: () =>
      sendWrite(config, { address: diamond, abi: VPFI_DISCOUNT_ABI, functionName: 'setVPFIDiscountConsent', args: [target], chainId: chain!.chainId, account }),
    measure: async (_receipt, at) => {
      const now = await at.read((c, b) => readFeeDiscountConsent(c, diamond, account, b));
      const label = format('consent.leg', { state: text(target ? 'consent.stateOn' : 'consent.stateOff') });
      if (now === target) return [{ status: 'done', label }];
      return [{ status: 'not-done', label, reason: text('consent.legMissing') }];
    },
  });

  if (!own || !chain) return null;
  const embedded = headingId !== undefined;
  const heading = !embedded && <h2 id="consent-title">{text('consent.title')}</h2>;
  const panelProps = { className: embedded ? undefined : 'home-section consent', 'aria-labelledby': headingId ?? 'consent-title' };
  if (hold === 'none') {
    return (
      <section {...panelProps} data-consent="no-hold-discount">
        {heading}
        <p className="tier-b" data-testid="consent-no-hold-discount">
          {text('consent.noHoldDiscount')}
        </p>
      </section>
    );
  }
  const chainName = chain.name;
  const identity = reviewIdentity(own);

  const startReview = (next: boolean) => {
    setReviewed({ target: next, mode: mode.state === 'ready' && mode.error === null ? mode.data : null, readAt: Date.now(), identity });
    // A review left open when this page last unmounted has lost its inputs.
    if (tx.phase.kind !== 'idle') tx.reset();
    tx.review();
  };

  const toggle = (next: boolean) => {
    if (next && terms.data?.kind === 'needed') {
      termsGate.start(terms.data);
      return;
    }
    startReview(next);
  };

  // RB-REVIEW: everything the receipt and the gate stand on, read again
  // through the own rail, then the call simulated as the sender.
  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!reviewed) return { kind: 'unreadable', reason: text('flow.reading') };
    const [now, p, m, t] = await Promise.all([
      own.read((c) => readFeeDiscountConsent(c, diamond, account)),
      own.read((c) => readPosture(c, diamond)),
      own.read((c) => readDeliveryMode(c, diamond)).then(
        (r) => r.value,
        () => null,
      ),
      reviewed.target ? own.read((c) => readTerms(c, diamond, account)).then((r) => r.value) : Promise.resolve(null),
    ]);
    if (p.value.paused) return { kind: 'refused', refusal: { code: 'EnforcedPause', reason: format('consent.paused', { staysOpen: SWITCH_EFFECTS['2'].staysOpen }), reopensAt: null, remedy: null } };
    if (t !== null && t.kind === 'needed') {
      return { kind: 'refused', refusal: { code: 'TermsNotAccepted', reason: text('consent.termsNewer'), reopensAt: null, remedy: null } };
    }
    if (now.value === reviewed.target) {
      return { kind: 'refused', refusal: { code: 'AlreadySet', reason: format('consent.already', { state: text(reviewed.target ? 'consent.stateOn' : 'consent.stateOff') }), reopensAt: null, remedy: null } };
    }
    // Turning it on can let vault VPFI be spent on fees: how the discount is
    // delivered is a funds fact, so it must be READ before signing.
    if (reviewed.target && m === null) return { kind: 'unreadable', reason: text('consent.modeUnknown') };
    if (m !== reviewed.mode) {
      if (current()) setReviewed({ ...reviewed, mode: m, readAt: Date.now() });
      return { kind: 'changed', what: text('consent.changedMode') };
    }
    return simulateCall(own, { address: diamond, abi: VPFI_DISCOUNT_ABI, functionName: 'setVPFIDiscountConsent', args: [reviewed.target] });
  };

  // What is open, read from the review and the store, so a page that mounts
  // again shows a flow still out (or a Terms prompt still open) instead of
  // offering the action a second time.
  const termsOpen = termsGate.session !== null;
  const flowOpen = !termsOpen && (reviewed !== null || holdsFlow(tx.phase));

  const close = () => {
    setReviewed(null);
    termsGate.end();
  };

  // The action, by one verdict: withheld until its inputs are read, closed by
  // the pause (both directions), and, for turning on, by an unreadable Terms
  // state, which is "cannot confirm", never "not accepted".
  let action: ReactNode;
  const current = consent.data;
  const postureKnown = posture.state === 'ready' && posture.error === null && posture.data !== null;
  if (current === null) action = null;
  else if (!routed.ok) action = <p className="tier-b">{routed.reason}</p>;
  else if (!postureKnown) {
    action =
      posture.state === 'reading' ? (
        <p className="tier-b">{text('action.withheld')}</p>
      ) : (
        <Notice tone="warn" tier="A">
          {format('consent.postureUnknown', { reason: posture.error ?? 'no answer' })}
        </Notice>
      );
  } else if (posture.data!.paused) {
    action = (
      <Notice tone="danger" tier="A">
        {format('consent.paused', { staysOpen: SWITCH_EFFECTS['2'].staysOpen })}
      </Notice>
    );
  } else if (!current && terms.state !== 'ready') {
    action =
      terms.state === 'failed' ? (
        <Notice tone="warn" tier="A">
          {format('consent.termsUnknown', { chain: chainName, reason: terms.error ?? 'no answer' })}{' '}
          <button type="button" className="btn" onClick={terms.refetch}>
            {text('consent.retry')}
          </button>
        </Notice>
      ) : (
        <p className="tier-b">{text('action.withheld')}</p>
      );
  } else {
    action = (
      <p className="actions">
        <button type="button" className="btn btn-primary" disabled={termsOpen || flowOpen} onClick={() => toggle(!current)} data-testid="consent-toggle">
          {text(current ? 'consent.turnOff' : 'consent.turnOn')}
        </button>
      </p>
    );
  }

  return (
    <section {...panelProps} data-consent={current === null ? 'unknown' : current ? 'on' : 'off'}>
      {heading}
      {consent.state === 'reading' && <p className="tier-b">{text('consent.reading')}</p>}
      {consent.state === 'failed' && (
        <Notice tone="warn" tier="A">
          {format('consent.failed', { reason: consent.error ?? 'no answer' })}{' '}
          <button type="button" className="btn" onClick={consent.refetch}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      {current !== null && (
        embedded
          ? <p className="tier-b">{format(current ? 'consent.on' : 'consent.off', { chain: chainName })}</p>
          : <WhyLink summaryKey={current ? 'consent.on' : 'consent.off'} detailKey="consent.why" vars={{ chain: chainName }} />
      )}
      {consent.error !== null && current !== null && <p className="tier-b">{text('consent.stale')}</p>}
      {!termsOpen && !flowOpen && action}
      {termsOpen && termsGate.session && (
        <TermsPrompt
          asker={text('consent.asker')}
          gate={termsGate}
          session={termsGate.session}
          chain={chain}
          own={own}
          onAccepted={() => {
            termsGate.end();
            startReview(true);
          }}
          onClose={close}
        />
      )}
      {flowOpen && (
        <ActionFlow
          tx={tx}
          identity={identity}
          reviewedFor={reviewed?.identity ?? tx.frozen?.identity ?? ''}
          receipt={reviewed ? consentReceipt(reviewed, chainName, { text, format }) : null}
          recheck={recheck}
          describeAsset={() => null}
          explorer={chain.blockExplorer}
          next={null}
          onClose={close}
        />
      )}
    </section>
  );
}
