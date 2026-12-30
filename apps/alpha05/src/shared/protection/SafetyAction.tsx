import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { LegOutcome } from '../tx/outcome';
import { waitForSentReceipt } from '../tx/accountWallet';
import { VaultFactoryFacetABI } from '@vaipakam/contracts/abis';
import type { Abi } from 'viem';
import { sendWrite } from '../tx/send';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { askThrough } from '../tx/simulate';
import { holdsFlow, useStoredValue, useTxEntry, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { landedBeforeOutcome, measureSafety, readSafetyReview, safetyBlockers, safetyChanged, safetyLogs, reviewSteps, sendSafetySteps, stepCall, type PendingChange, type SafetyAction, type SafetyDraft, type SafetyReview, type SafetySend } from './safety';
import type { RecoveryProof } from './recovery';
import { safetyReceipt } from './safetyReceipt';
import { passkeyRecoveryRefusalNow, usePasskeyRecoveryRefusal } from '../passkey/usePasskeyRecoveryRefusal';
import type { RecoveryRefusal } from '../passkey/setup';

/** The store key the card's safety action keeps its state under: one at a
 *  time, shared by every page that shows the card. */
export const SAFETY_KEY = 'vault.safety';

/** The action the card holds open (its review, or a send in flight), and
 *  the draft `enable` was chosen with. */
export interface SafetyChoice {
  action: SafetyAction;
  draft: SafetyDraft | null;
  /** `recovery` only: the recovery wallet's signed answer. */
  proof?: RecoveryProof | null;
  /** `apply` only: the one change to put in force. */
  change?: PendingChange | null;
}

export function useSafetyHeld(): { choice: SafetyChoice | null; inFlight: boolean; open: (c: SafetyChoice | null) => void } {
  const entry = useTxEntry(SAFETY_KEY);
  const [choice, setChoice] = useStoredValue<SafetyChoice>(`${SAFETY_KEY}:choice`);
  return { choice, inFlight: holdsFlow(entry.phase), open: setChoice };
}

interface SafetyActionProps {
  chain: SupportedChain;
  own: OwnStateClient;
  choice: SafetyChoice;
  onClose: () => void;
}

const STEP = { enable: 'safety.stepEnable', lock: 'safety.stepLock', unlock: 'safety.stepUnlock', apply: 'safety.stepApply', recovery: 'recovery.step', recoveryCancel: 'recovery.cancelStep', lockNfts: 'safety.stepLockNfts', unlockNfts: 'safety.stepUnlockNfts', platform: 'safety.stepPlatform' } as const;

/**
 * ACC-37 / ACC-43 — one safety action on the wallet's own account: turn
 * protected mode on, lock the account, ask to unlock it, or apply one
 * change that has waited. The review states what the mode becomes and every
 * consequence; the call is sent only after the protocol's dry run passes,
 * asked again just before the wallet opens, and the finish card states what
 * the protocol recorded, from the transaction's own logs. Nothing leaves
 * the wallet and no approval is asked.
 */
/** The step that could not be sent, unless the outcome already names it: a
 *  switch-on whose token lock was declined says "not locked" once (#3721). */
function stoppedLeg(r: SafetyReview, legs: readonly LegOutcome[], stopped: LegOutcome, nftsLabel: string): LegOutcome[] {
  const lockStopped = r.action === 'enable' && r.draft?.protectNfts === true && legs.some((l) => l.status !== 'done' && l.label === nftsLabel);
  return lockStopped ? [] : [stopped];
}

export function SafetyActionFlow({ chain, own, choice, onClose }: SafetyActionProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const { action, draft } = choice;
  const proof = choice.proof ?? null;
  const change = choice.change ?? null;
  const proofKey = proof === null ? null : `${proof.recovery}:${proof.nonce}:${proof.sig}`;
  const [review, setReview] = useStoredValue<SafetyReview>(`${SAFETY_KEY}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(SAFETY_KEY);
  const sameProof = (p: RecoveryProof | null) => (p === null ? null : `${p.recovery}:${p.nonce}:${p.sig}`) === proofKey;
  const sameChoice = (r: SafetyReview | null) => r !== null && r.action === action && r.change === change && JSON.stringify(r.draft) === JSON.stringify(draft) && sameProof(r.proof);

  // What the last send landed, for its measurement (Codex #3489 r1).
  const sentRef = useRef<SafetySend | null>(null);
  const tx = useTrackedTx({
    key: SAFETY_KEY,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no safety action under review');
      sentRef.current = null;
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'SafetyStopped', reason, reopensAt: null, remedy: null });
      };
      // #3379 B2: the action's transactions, in order. Every step that lands
      // is kept with its logs, so the outcome is measured over all of them;
      // a step that cannot be sent after an earlier one landed is reported
      // as a leg of the outcome rather than as a failure of the whole action.
      const steps = reviewSteps(review);
      if (steps.length === 0) return stop(text('safety.notWaiting'));
      let vault = review.facts.vault;
      const what = (i: number) => format('flow.stepOf', { n: String(i + 1), total: String(steps.length), what: text(STEP[action]) });
      const sent = await sendSafetySteps(
        steps.length,
        async (i) => {
          const step = steps[i];
          if (step.to === 'vault' && vault === null) {
            const read = await own.read((c) =>
              c.readContract({ address: diamond, abi: VaultFactoryFacetABI as Abi, functionName: 'getUserVaultAddress', args: [account] }) as Promise<`0x${string}`>,
            );
            vault = /^0x0{40}$/i.test(read.value) ? null : read.value;
            if (vault === null) return stop(text('safety.notEnabled'));
          }
          const call = stepCall(step, diamond, vault ?? diamond);
          const dry = await askThrough(own, (c) => c.simulateContract({ ...call, account }));
          if (dry.kind === 'reverted') return stop(format('safety.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
          if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
          setStep(what(i));
          return sendWrite(config, { ...call, chainId: chain.chainId, account } as never);
        },
        async (hash) => {
          const landed = await waitForSentReceipt(config, hash, chain.chainId);
          return { ok: landed.status === 'success', logs: landed.logs };
        },
        what,
        text('flow.reverted'),
        text('safety.receiptUnread'),
      );
      sentRef.current = sent;
      return sent.hash;
    },
    measure: async (receipt) => {
      if (!review) return [];
      const sent = sentRef.current;
      const legs = measureSafety(review, safetyLogs(sent?.landed ?? [], receipt), diamond, copy);
      return sent?.stopped ? [...legs, ...stoppedLeg(review, legs, sent.stopped, text('safety.legNftsLocked'))] : legs;
    },
    // A followed step that reverted changed nothing, but the steps before it
    // did (Codex #3489 r19): the tracker reads them on that ending too.
    landedBefore: async () => (review ? landedBeforeOutcome(review, sentRef.current, diamond, copy) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const read = (who: string) => readSafetyReview(own, diamond, action, draft, proof, change, who, copy);
  const load = async () => {
    try {
      const next = await read(identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  // RB-RAILS: read again each block while the review is on screen.
  const onReview = tx.phase.kind === 'review' && sameChoice(review);
  useReviewRefresh<SafetyReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => read(before.identity),
    sameSubject: (a, b) => a.action === b.action && a.change === b.change && JSON.stringify(a.draft) === JSON.stringify(b.draft) && a.proof?.sig === b.proof?.sig,
    changed: (before, next) => safetyChanged(before, next, copy),
    setReview,
    tx,
  });

  const reviewOpened = useRef(false);
  useEffect(() => {
    const open = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!open) return;
    if (tx.phase.kind === 'idle' && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (!sameChoice(review) || review!.identity !== identity) {
      setReview(null);
      let live = true;
      read(identity).then(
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
    // Opened once per choice; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, change, draft?.delaySeconds, draft?.protectNfts, proofKey]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: SafetyReview;
    try {
      next = await read(review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = safetyChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = safetyBlockers(next, copy);
    if (blockers.length > 0)
      return {
        kind: 'refused',
        refusal: { code: next.dryRun !== null && next.dryRun !== 'unread' ? next.dryRun.code : 'SafetyBlocked', reason: blockers[0]!, reopensAt: null, remedy: null },
      };
    // #4203 (C11), #4223: read again right before the send, because the
    // vault does not check the account's owners and the review may have
    // been kept while an owner was added.
    if (action === 'recovery' && proof !== null) {
      const refusal = await passkeyRecoveryRefusalNow(config, proof.recovery);
      if (refusal !== null) return { kind: 'refused', refusal: { code: 'RecoveryAddressRefused', reason: recoveryRefusalText(refusal), reopensAt: null, remedy: null } };
    }
    return { kind: 'ok' };
  };

  // The same refusal on the review's own gate, so it shows before any send.
  const recoveryRefusal = usePasskeyRecoveryRefusal(action === 'recovery' ? (proof?.recovery ?? null) : null);
  const recoveryRefusalText = (r: RecoveryRefusal) => text(r === 'is-owner' ? 'recovery.proofIsOwner' : 'recovery.proofControlled');
  const blockers = review
    ? [...safetyBlockers(review, copy), ...(recoveryRefusal.refusal !== null ? [recoveryRefusalText(recoveryRefusal.refusal)] : []), ...(recoveryRefusal.checking ? [text('flow.reading')] : [])]
    : [];
  const gate = review
    ? {
        ready: blockers.length === 0,
        node: (
          <div className="repay-gate">
            {blockers.map((b) => (
              <Notice key={b} tone="danger" tier="A">
                {b}
              </Notice>
            ))}
            <WhyLink summaryKey="safety.whySummary" detailKey="safety.why" />
          </div>
        ),
      }
    : undefined;

  const close = () => {
    setReview(null);
    setStep(null);
    reviewOpened.current = false;
    onClose();
  };

  return (
    <div className="repay-loan" data-testid="vault-safety-panel" data-action={action} data-change={change ?? undefined}>
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => void load()}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      <ActionFlow
        tx={tx}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review && sameChoice(review) ? safetyReceipt(review, copy) : null}
        recheck={recheck}
        describeAsset={() => null}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        onClose={close}
      />
    </div>
  );
}
