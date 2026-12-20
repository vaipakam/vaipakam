import { useEffect, useRef, useState } from 'react';
import type { Log } from 'viem';
import { useConfig } from 'wagmi';
import { sendWrite } from '../tx/send';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { moved } from '../offers/acceptOutcome';
import { exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import type { AnchoredReader } from '../tx/anchored';
import { allowanceSteps } from '../tx/approval';
import { allowanceMoved, approvalFlow } from '../tx/approvalFlow';
import { cleanUpLeg } from '../tx/cleanUp';
import type { LegOutcome } from '../tx/outcome';
import { askAfter } from '../tx/simulate';
import { useStoredValue, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { shortAddress } from '../ui/format';
import { allowanceFigure } from './approvalCap';
import { repaidStatus } from './repaidLog';
import { GraceClock } from './GraceClock';
import { earliestGracePart, partsStillHeld, probeRepayAll, readRepayAllReview, refusedParts, repayAllBlockers, repayAllCall, repayAllChanged, repayAllPrompts, type RepayAllReview } from './repayAll';
import { repayAllReceipt } from './repayAllReceipt';

type Hex = `0x${string}`;

/** `LibVaipakam.LoanStatus.Repaid`. */
const STATUS_REPAID = 1;

/** The store key one borrowing's Repay all parts keeps its state under. */
export function repayAllKey(borrowingId: bigint): string {
  return `position.repayAll.${borrowingId.toString()}`;
}

interface RepayAllProps {
  borrowingId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  onClose: () => void;
}

/**
 * #4740 — repay every running part of a borrowing in one transaction. The
 * flow is the single repayment's (RepayLoan): an approval of exactly the
 * reviewed total at the shared moment, a dry run, then the send, and what
 * the repayment did not use of the approval put back afterwards. The batch
 * is all or nothing; the review and the dry run name the part that would
 * stop it. The outcome is measured from the transaction's own logs: each
 * part's repayment, and what left the wallet in total.
 */
export function RepayAll({ borrowingId, chain, own, meta, onClose }: RepayAllProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowKey = repayAllKey(borrowingId);
  const [review, setReview] = useStoredValue<RepayAllReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const approvalLeft = useRef<{ token: Hex; prior: bigint; amount: bigint; since: bigint | null } | null>(null);
  const leftover = useRef<{ token: Hex; prior: bigint; expect: bigint; since: bigint } | null>(null);

  const exact = (asset: Hex, v: bigint) => exactTokenAmount(v, asset, meta, format);
  const { readAllowance, allowanceIo, approveExactly, putBack } = approvalFlow({ own, config, chainId: chain.chainId, diamond, copy, exactAmount: exact, setStep });

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no repayment under review');
      const r = review;
      const asset = r.asset;
      const amount = r.totalBy;
      const ids = r.parts.map((p) => p.loanId);
      const total = repayAllPrompts(r);
      let n = 0;
      const say = (what: string) => setStep(format('accept.stepOf', { n: String(++n), total: String(total), what }));
      approvalLeft.current = null;
      leftover.current = null;

      const io = allowanceIo(asset, (v, i, of) => say(of === 2 && i === 0 ? text('approval.stepZero') : format('repay.stepApprove', { amount: exact(asset, v) })));
      const prior = await readAllowance(asset);
      if (prior !== r.allowance) throw allowanceMoved(copy);
      const steps = await allowanceSteps(io, prior, amount);
      if (steps.length !== r.approvalSteps) throw allowanceMoved(copy);
      const approved = steps.length > 0;
      let since: bigint | null = null;
      if (approved) {
        since = await approveExactly(io, asset, amount, prior);
        approvalLeft.current = { token: asset, prior, amount, since };
      }

      const stop = async (reason: string): Promise<never> => {
        if (!approved) throw new StatedRefusal({ code: 'RepayAllStopped', reason, reopensAt: null, remedy: null });
        approvalLeft.current = null;
        const after = await putBack(asset, prior, amount, since);
        throw new StatedRefusal({ code: 'RepayAllStopped', reason: `${reason} ${after.sentence}`, reopensAt: null, remedy: null });
      };

      // At or after the approval's block: every reviewed part must still be
      // the payer's (repayLoan lets anyone repay, so the protocol would not
      // stop a payment for a part that moved), then the dry run, part by
      // part: the first part it refuses is the one that would stop it.
      const dry = await askAfter(own, since, async (c, blockNumber) =>
        (await partsStillHeld(c, diamond, borrowingId, account, ids, blockNumber)) ? probeRepayAll(c, diamond, account, ids, undefined, blockNumber) : null,
      );
      if (dry.kind !== 'answered') return stop(format('flow.unreadable', { reason: dry.kind === 'unreadable' ? dry.reason : refusalFromError(dry.error).reason }));
      if (dry.value === null) return stop(text('repayAll.partsMoved'));
      const first = refusedParts({ kind: 'asked', results: dry.value })[0];
      if (first) return stop(format('repayAll.dryRunRefused', { id: first.loanId.toString(), reason: first.refusal.reason }));

      say(text('repayAll.stepSend'));
      try {
        return await sendWrite(config, { address: diamond, ...repayAllCall(ids), chainId: chain.chainId, account });
      } catch (e) {
        return stop(format('repay.stoppedAfterApproval', { reason: refusalFromError(e).reason }));
      }
    },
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

  /** Each part's repayment (its own log), and what left the wallet in total. */
  const measure = async (r: RepayAllReview, logs: readonly Log[], at: AnchoredReader): Promise<LegOutcome[]> => {
    const asset = r.asset;
    const legs: LegOutcome[] = r.parts.map((p) => {
      const label = format('repay.legRepaid', { id: p.loanId.toString() });
      return repaidStatus(logs, diamond, p.loanId) === STATUS_REPAID ? { status: 'done', label } : { status: 'not-done', label, reason: text('repay.notRepaid') };
    });
    const paid = moved(logs, asset, account, null);
    const left = approvalLeft.current;
    approvalLeft.current = null;
    if (left && paid <= left.amount) leftover.current = { token: left.token, prior: left.prior, expect: left.amount - paid, since: at.blockNumber };
    const paidLabel = format('repay.legPaid', { amount: tokenAmount(paid, asset, meta, format) });
    if (paid >= r.totalNow && paid <= r.totalBy) legs.push({ status: 'done', label: paidLabel });
    else
      legs.push({
        status: paid === 0n ? 'not-done' : 'unknown',
        label: paidLabel,
        reason: format('repay.paidOther', { amount: exact(asset, paid), now: exact(asset, r.totalNow), by: exact(asset, r.totalBy) }),
      });
    return legs;
  };

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await readRepayAllReview(own, diamond, borrowingId, identity, copy);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  const keepOf = (r: RepayAllReview) => ({ by: r.by, capped: r.capped });

  const onReview = tx.phase.kind === 'review' && review !== null && review.borrowingId === borrowingId;
  useReviewRefresh<RepayAllReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => readRepayAllReview(own, diamond, before.borrowingId, before.identity, copy, keepOf(before)),
    sameSubject: (a, b) => a.borrowingId === b.borrowingId,
    changed: (before, next) => repayAllChanged(before, next, copy) !== null,
    setReview,
    onChanged: () => undefined,
  });

  const reviewOpened = useRef(false);
  useEffect(() => {
    const open = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!open) return;
    if (tx.phase.kind === 'idle' && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (review === null || review.borrowingId !== borrowingId || review.identity !== identity) {
      setReview(null);
      let live = true;
      readRepayAllReview(own, diamond, borrowingId, identity, copy).then(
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [borrowingId]);

  const shortText = (asset: Hex) => (short: bigint) => format('repayAll.short', { amount: tokenAmount(short, asset, meta, format) });
  const blockersOf = (r: RepayAllReview) => repayAllBlockers(r, account, copy, shortText(r.asset));

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: RepayAllReview;
    try {
      next = await readRepayAllReview(own, diamond, borrowingId, review.identity, copy, keepOf(review));
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = repayAllChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = blockersOf(next);
    if (blockers.length > 0) return { kind: 'refused', refusal: { code: 'RepayAllBlocked', reason: blockers[0]!, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const blockers = review ? blockersOf(review) : [];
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
            {(() => {
              // The part whose grace ends first bounds the whole batch.
              const g = earliestGracePart(review);
              return g ? <GraceClock dates={{ maturity: g.maturity, graceEnd: g.graceEnd, chainNow: review.chainNow, chainReadAt: review.chainReadAt }} /> : null;
            })()}
            <WhyLink summaryKey="repayAll.whySummary" detailKey="repayAll.why" />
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
    <div className="repay-loan" data-testid="repay-all-panel">
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => void load()}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      <ActionFlow
        finishOptions={{ collapseReceipt: true }}
        tx={tx}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? repayAllReceipt(review, meta, copy, chain) : null}
        recheck={recheck}
        describeAsset={describeAsset}
        explorer={chain.blockExplorer}
        after={(outcome) => (outcome.verdict === 'done' ? <p className="repay-collect">{text('repay.collectNext')}</p> : null)}
        next={{ to: '/claims', label: text('repay.viewClaims') }}
        gate={gate}
        publicQueue
        onClose={close}
      />
    </div>
  );
}
