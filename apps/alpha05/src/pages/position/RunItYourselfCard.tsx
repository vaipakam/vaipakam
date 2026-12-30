import { type FlowScope, flowKey, useFlowScope } from '../../shared/tx/flowKey';
import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import { refusalFromError, StatedRefusal } from '../../shared/eligibility/refusal';
import { WhyLink } from '../../shared/help/WhyLink';
import { assetName, tokenAmount, type TokenMetaMap } from '../../shared/reads/tokens';
import type { DueRun } from '../../shared/runYourself/due';
import { measureRun, readRunLoanAfter, readRunReview, runBlockers, runCall, runChanged, runReceipt, type RunLoan, type RunReview } from '../../shared/runYourself/review';
import type { FrozenState } from '../../shared/sanctions/posture';
import { senderBar, senderBarText } from '../../shared/runYourself/sender';
import { OVERDUE_MARGIN_SEC } from '../../shared/runYourself/steps';
import { sendWrite } from '../../shared/tx/send';
import { askThrough } from '../../shared/tx/simulate';
import { useStoredValue, useTxNote } from '../../shared/tx/txStore';
import { useMounted, useReviewRefresh } from '../../shared/tx/useReviewRefresh';
import { useTrackedTx } from '../../shared/tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../../shared/ui/ActionFlow';
import { Notice } from '../../shared/ui/Notice';
import { formatSpan, shortAddress } from '../../shared/ui/format';

type Hex = `0x${string}`;

/** The store key a run on one loan keeps its state under. */
export function runKey(scope: FlowScope, loanId: bigint): string {
  return flowKey('position.runYourself', scope, loanId);
}

/** The step a run under way on the loan was opened for, while it is open
 *  or in flight: the page keeps the card through its outcome, though the
 *  step is no longer due by then. */
export function useRunHeld(loanId: bigint): DueRun | null {
  const flowScope = useFlowScope();
  const [open] = useStoredValue<DueRun>(`${runKey(flowScope, loanId)}:open`);
  return open;
}

interface RunItYourselfCardProps {
  loan: RunLoan;
  due: DueRun;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  /** The reader's own standing with the sanctions screen, when read. */
  frozen: FrozenState | undefined;
}

/**
 * #4428 — a step anyone may take on the loan, due for longer than the
 * platform's automatic runner should take to send it. Shown to the parties
 * only. The review reads the protocol's own dry run, says how the step
 * ends and what it pays its caller, and offers no send while any of that is
 * unread.
 */
export function RunItYourselfCard({ loan, due, chain, own, meta, frozen }: RunItYourselfCardProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const bar = senderBar(frozen);
  const overdue = due.step === 'default' ? (bar === null ? 'runYourself.overdueDefault' : 'runYourself.overdueDefaultBarred') : bar === null ? 'runYourself.overdueSettle' : 'runYourself.overdueSettleBarred';
  const flowScope = useFlowScope();
  const [open, setOpen] = useStoredValue<DueRun>(`${runKey(flowScope, loan.id)}:open`);
  return (
    <section className="home-section position-facts" aria-labelledby="position-run-yourself" data-testid="position-run-yourself" data-step={due.step}>
      <h2 id="position-run-yourself">{text('runYourself.sectionTitle')}</h2>
      <p className="tier-a" data-testid="run-yourself-overdue">
        {text(overdue)}
      </p>
      {bar !== null && (
        <div data-testid="run-yourself-barred" data-bar={bar}>
          <Notice tone="warn" tier="A">
            {senderBarText(bar, copy)}
          </Notice>
        </div>
      )}
      <p className="tier-a">{format('runYourself.runnerNote', { margin: formatSpan(Number(OVERDUE_MARGIN_SEC)) })}</p>
      {open === null && bar === null && (
        <button type="button" className="btn" data-testid="run-yourself-open" onClick={() => setOpen(due)}>
          {text('runYourself.reviewButton')}
        </button>
      )}
      <WhyLink summaryKey="runYourself.whySummary" detailKey="runYourself.why" />
      {open !== null && <RunFlow loan={loan} due={open} chain={chain} own={own} meta={meta} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** The run: reviewed, sent only after the protocol's dry run passes, and
 *  measured from the transaction's own record. Nothing leaves the wallet
 *  but gas. */
function RunFlow({ loan, due, chain, own, meta, onClose }: Omit<RunItYourselfCardProps, 'frozen'> & { onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowScope = useFlowScope();
  const flowKey = runKey(flowScope, loan.id);
  const [review, setReview] = useStoredValue<RunReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const amount = (v: bigint, exact?: boolean) => tokenAmount(v, loan.principalAsset, meta, format, exact);
  const nameOf = (asset: Hex) => assetName(asset, meta);

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no step under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'RunYourselfStopped', reason, reopensAt: null, remedy: null });
      };
      const call = runCall(review.quote);
      const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
      if (dry.kind === 'reverted') return stop(format('runYourself.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setStep(format('flow.stepOf', { n: '1', total: '1', what: text('runYourself.stepSend') }));
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    measure: async (receipt) =>
      review ? measureRun(review, receipt.logs, diamond, account, amount, copy, await readRunLoanAfter(own, diamond, loan.id, receipt.blockNumber)) : [],
    release: async () => null,
  });

  const mounted = useMounted();
  // The quote is taken once per review; every later read asks only the gate.
  const read = (who: string, before?: RunReview) => readRunReview(own, diamond, loan, due.step, Number(due.dueAt), who, before?.quote);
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
  const sameSubject = (a: RunReview, b: RunReview) => a.loan.id === b.loan.id && a.step === b.step;
  const onReview = tx.phase.kind === 'review' && review !== null && review.loan.id === loan.id && review.step === due.step;
  useReviewRefresh<RunReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => read(before.identity, before),
    sameSubject,
    changed: (before, next) => runChanged(before, next, copy),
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
    if (review === null || review.loan.id !== loan.id || review.step !== due.step || review.identity !== identity) {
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
    // Opened once per loan and step; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loan.id, due.step]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: RunReview;
    try {
      next = await read(review.identity, review);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = runChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = runBlockers(next, copy, nameOf);
    if (blockers.length > 0)
      return {
        kind: 'refused',
        refusal: {
          code: next.gate.dryRun !== null && next.gate.dryRun !== 'unread' ? next.gate.dryRun.code : 'RunYourselfNotReady',
          reason: blockers[0]!,
          reopensAt: null,
          remedy: null,
        },
      };
    return { kind: 'ok' };
  };

  const blockers = review ? runBlockers(review, copy, nameOf) : [];
  const gate = review
    ? {
        ready: blockers.length === 0,
        node: (
          <div className="repay-gate" data-testid="run-yourself-blockers">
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
    <div className="repay-loan" data-testid={`run-yourself-panel-${loan.id.toString()}`}>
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
        receipt={review ? runReceipt(review, amount, copy) : null}
        recheck={recheck}
        describeAsset={describeAsset}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        publicQueue
        onClose={close}
      />
    </div>
  );
}
