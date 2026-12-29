/**
 * #4973 — the sender's side of a signed payout step: opened from the link the
 * signer made, by any wallet on that network. It shows the payout as the
 * protocol holds it now beside what was signed, and sends it to this app's own
 * contract, never to an address the link names.
 */
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { OwnStateClient } from '../../chain/ownRail';
import { getSupportedChain, type SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { useTokenMeta } from '../reads/tokens';
import { flowKey, useFlowScope } from '../tx/flowKey';
import { ReviewedStepFlow, type StepRules } from '../tx/ReviewedStepFlow';
import { useStoredValue } from '../tx/txStore';
import { Notice } from '../ui/Notice';
import {
  carriesPayoutStep,
  measurePayoutStep,
  parsePayoutStep,
  payoutStepBlockers,
  payoutStepCall,
  payoutStepChanged,
  payoutStepReceipt,
  payoutStepSubject,
  readPayoutStepReview,
  stepFits,
  type PayoutStepReview,
} from './payoutStep';
import { payoutWords } from './QueueAction';

export function SendPayoutStep({ own, chain }: { own: OwnStateClient; chain: SupportedChain }) {
  const copy = useCopy();
  const { text, format } = copy;
  const [params] = useSearchParams();
  const [closed, setClosed] = useState(false);
  const step = parsePayoutStep(params);
  const fits = step !== null && stepFits(step, chain.chainId, chain.diamondAddress);
  const key = flowKey('queue.signedStep', useFlowScope(), step?.message.nonce ?? 0n);
  const [review] = useStoredValue<PayoutStepReview>(`${key}:review`);
  const p = review?.row.payout ?? null;
  const meta = useTokenMeta(p === null ? [] : [p.asset]).data;
  if (!carriesPayoutStep(params) || closed) return null;
  const other = step === null ? null : getSupportedChain(step.chainId);
  const words = p === null ? null : payoutWords(p, meta ?? null, format);
  const rules: StepRules<PayoutStepReview> = {
    read: (who) => readPayoutStepReview(own, chain.diamondAddress, step!, who),
    call: (r) => payoutStepCall(r.step, chain.diamondAddress),
    sending: (r) => text(r.step.kind === 'cosignPayout' ? 'queue.stepCosign' : 'queue.stepCancel'),
    changed: (a, b) => payoutStepChanged(a, b, copy),
    blockers: (r) => payoutStepBlockers(r, copy),
    refusalCode: (r) => (r.dryRun !== null && r.dryRun !== 'unread' ? r.dryRun.code : 'PayoutStepBlocked'),
    receipt: (r) => payoutStepReceipt(r, words, copy),
    measure: (r, logs) => measurePayoutStep(r, logs, chain.diamondAddress, copy),
    stopCode: 'PayoutStepStopped',
  };
  return (
    <section className="home-section" aria-labelledby="payout-step-title" data-testid="payout-step-send">
      <h2 id="payout-step-title">{text('payoutStep.sendTitle')}</h2>
      {step === null || !fits ? (
        <Notice tone="warn" tier="A">
          {step !== null && step.chainId !== chain.chainId && other !== null ? format('prove.wrongChain', { chain: other.name }) : text('payoutStep.badLink')}
        </Notice>
      ) : (
        <>
          <p className="tier-b">{text('payoutStep.sendLead')}</p>
          <ReviewedStepFlow
            flowKey={key}
            testid="payout-step-panel"
            chain={chain}
            own={own}
            meta={meta ?? null}
            rules={rules}
            subject={payoutStepSubject(step)}
            onClose={() => setClosed(true)}
          />
        </>
      )}
    </section>
  );
}
