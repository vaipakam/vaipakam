import { useEffect, useRef, useState } from 'react';
import type { Abi, Log } from 'viem';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, stopped, stoppedSend } from '../eligibility/refusal';
import { moved } from '../offers/acceptOutcome';
import { exactTokenAmount, type TokenMetaMap } from '../reads/tokens';
import type { Receipt } from '../receipt/types';
import { allowanceFigure } from '../repay/approvalCap';
import type { AnchoredReader } from './anchored';
import { allowanceSteps } from './approval';
import { allowanceMoved, approvalFlow } from './approvalFlow';
import { cleanUpLeg } from './cleanUp';
import type { LegOutcome } from './outcome';
import { sendWrite } from './send';
import { askAfter } from './simulate';
import { useStoredValue, useTxNote } from './txStore';
import { useMounted, useReviewRefresh } from './useReviewRefresh';
import { useTrackedTx } from './useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { shortAddress } from '../ui/format';

type Hex = `0x${string}`;

/** What every such review carries: who and what it is about, and when read. */
export interface StepReview {
  identity: string;
  /** Names the step and what it is on; a review of another is not shown. */
  subject: string;
  readAt: number;
}

export interface StepRules<R extends StepReview> {
  /** `before` is the review on screen, so a figure the reader has seen can
   *  be kept while it still holds; null on the first read. */
  read: (identity: string, before: R | null) => Promise<R>;
  /** What the step takes from the wallet, approved to the Diamond for exactly
   *  `most`; null when it takes nothing. */
  approval?: (r: R) => { token: Hex; most: bigint; allowance: bigint; steps: number } | null;
  call: (r: R) => { address: Hex; abi: Abi; functionName: string; args: readonly unknown[] };
  /** The step's own prompt, in words. */
  sending: (r: R) => string;
  /** What a re-read found changed, in words, or null. */
  changed: (before: R, next: R) => string | null;
  /** What stops the step, in words, the first being the one to state. */
  blockers: (r: R) => string[];
  refusalCode: (r: R) => string;
  receipt: (r: R) => Receipt;
  /** The step's outcome, from the transaction's own logs and, where they do
   *  not say it, from the chain at its block. */
  measure: (r: R, logs: readonly Log[], at: AnchoredReader) => LegOutcome[] | Promise<LegOutcome[]>;
  /** The code of a step this page stopped before the wallet opened. */
  stopCode: string;
}

interface ReviewedStepFlowProps<R extends StepReview> {
  flowKey: string;
  testid: string;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  rules: StepRules<R>;
  subject: string;
  /** Another sender can take the same thing first. */
  publicQueue?: boolean;
  onClose: () => void;
}

/**
 * One reviewed step: read, dry run, one send, measured from the transaction's
 * own record. Where the step takes a token from the wallet, exactly the most
 * the review stated is approved just before it, and what the step did not use
 * is put back. What the step is, and every word it says, is its caller's
 * `rules`; what is the same for each of them is here once.
 */
export function ReviewedStepFlow<R extends StepReview>({ flowKey, testid, chain, own, meta, rules, subject, publicQueue = false, onClose }: ReviewedStepFlowProps<R>) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;
  const identity = reviewIdentity(own);
  const [review, setReview] = useStoredValue<R>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const exact = (asset: Hex, v: bigint) => exactTokenAmount(v, asset, meta, format);
  /** The approval made and not yet seen used or put back; refs, because the
   *  tracker cleans up from the closure it froze at submission. */
  const approvalLeft = useRef<{ token: Hex; prior: bigint; amount: bigint; since: bigint | null } | null>(null);
  const leftover = useRef<{ token: Hex; prior: bigint; expect: bigint; since: bigint } | null>(null);
  const { readAllowance, allowanceIo, approveExactly, putBack } = approvalFlow({ own, config, chainId: chain.chainId, diamond, copy, exactAmount: exact, setStep });

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no step under review');
      const r = review;
      const spend = rules.approval?.(r) ?? null;
      const total = (spend?.steps ?? 0) + 1;
      let n = 0;
      const say = (what: string) => setStep(format('flow.stepOf', { n: String(++n), total: String(total), what }));
      approvalLeft.current = null;
      leftover.current = null;
      let since: bigint | null = null;
      if (spend !== null) {
        const asset = spend.token;
        const io = allowanceIo(asset, (v, i, of) => say(of === 2 && i === 0 ? text('approval.stepZero') : format('reviewedStep.stepApprove', { amount: exact(asset, v) })));
        const prior = await readAllowance(asset);
        if (prior !== spend.allowance) throw allowanceMoved(copy);
        const steps = await allowanceSteps(io, prior, spend.most);
        if (steps.length !== spend.steps) throw allowanceMoved(copy);
        if (steps.length > 0) {
          since = await approveExactly(io, asset, spend.most, prior);
          approvalLeft.current = { token: asset, prior, amount: spend.most, since };
        }
      }
      // What was approved is put back by the tracker, on every ending.
      const stop = (reason: string): never => {
        throw stopped(rules.stopCode, reason);
      };
      const call = rules.call(r);
      const dry = await askAfter(own, since, (c, blockNumber) => c.simulateContract({ ...call, account, blockNumber }));
      if (dry.kind === 'reverted') return stop(format('reviewedStep.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      say(rules.sending(r));
      try {
        return await sendWrite(config, { ...call, chainId: chain.chainId, account } as never);
      } catch (e) {
        throw stoppedSend(rules.stopCode, e, (reason) => format('reviewedStep.stoppedAfterApproval', { reason }));
      }
    },
    // A sent step that did not take effect used none of the approval.
    approvalStands: () => approvalLeft.current !== null,
    unwind: async () => {
      const left = approvalLeft.current;
      approvalLeft.current = null;
      if (!left) return null;
      const after = await putBack(left.token, left.prior, left.amount, left.since);
      return cleanUpLeg(after, format('approval.legBack', { amount: allowanceFigure(left.prior, left.token, meta, copy) }));
    },
    measure: async (receipt, at) => (review ? measure(review, receipt.logs, at) : []),
    release: async () => {
      const left = leftover.current;
      leftover.current = null;
      if (!left) return null;
      const after = await putBack(left.token, left.prior, left.expect, left.since);
      return cleanUpLeg(after, format('repay.legPutBack', { amount: allowanceFigure(left.prior, left.token, meta, copy) }));
    },
  });

  const measure = (r: R, logs: readonly Log[], at: AnchoredReader): LegOutcome[] | Promise<LegOutcome[]> => {
    // What the approval should have left: it, less what left the wallet.
    const left = approvalLeft.current;
    approvalLeft.current = null;
    const paid = left === null ? 0n : moved(logs, left.token, account, null);
    if (left && paid <= left.amount) leftover.current = { token: left.token, prior: left.prior, expect: left.amount - paid, since: at.blockNumber };
    return rules.measure(r, logs, at);
  };

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await rules.read(identity, review);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  // RB-RAILS: read again each block while the review is on screen; only a
  // change the review states has to be seen again before it is sent.
  const mine = review !== null && review.subject === subject;
  useReviewRefresh<R>({
    chainId: chain.chainId,
    active: tx.phase.kind === 'review' && mine,
    review,
    read: (before) => rules.read(before.identity, before),
    sameSubject: (a, b) => a.subject === b.subject,
    changed: rules.changed,
    setReview,
    tx,
  });

  const reviewOpened = useRef(false);
  useEffect(() => {
    const opening = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!opening) return;
    if (tx.phase.kind === 'idle' && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (!mine || review.identity !== identity) {
      setReview(null);
      let live = true;
      rules.read(identity, null).then(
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
    // Opened once per subject; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subject]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: R;
    try {
      next = await rules.read(review.identity, review);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = rules.changed(review, next);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = rules.blockers(next);
    if (blockers.length > 0) return { kind: 'refused', refusal: { code: rules.refusalCode(next), reason: blockers[0]!, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const blockers = review && mine ? rules.blockers(review) : [];
  const gate = review && mine
    ? {
        ready: blockers.length === 0,
        node: (
          <div className="repay-gate" data-testid={`${testid}-blockers`}>
            {blockers.map((b) => (
              <Notice key={b} tone="danger" tier="A">
                {b}
              </Notice>
            ))}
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
    setStep(null);
    reviewOpened.current = false;
    onClose();
  };

  return (
    <div className="repay-loan" data-testid={testid}>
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
        publicQueue={publicQueue}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review && mine ? rules.receipt(review) : null}
        recheck={recheck}
        describeAsset={describeAsset}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        onClose={close}
      />
    </div>
  );
}
