import { useEffect, useRef, useState } from 'react';
import type { Log } from 'viem';
import { useConfig } from 'wagmi';
import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import { collateralAdded, collateralWithdrawn, type Added } from '../collateral/collateralLog';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { readValidUntil } from '../tx/deadline';
import type { LegOutcome } from '../tx/outcome';
import { sendWrite } from '../tx/send';
import { askThrough } from '../tx/simulate';
import { useStoredValue, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { formatBps, formatScaled, shortAddress } from '../ui/format';
import { soldAndRepaid } from './moveLog';
import { moveReceipt } from './moveReceipt';
import { moveBlockers, moveCall, moveChanged, readMoveReview, type MoveDraft, type MoveReview } from './moveReview';

type Hex = `0x${string}`;

interface MoveFlowProps {
  flowKey: string;
  own: OwnStateClient;
  chain: SupportedChain;
  meta: TokenMetaMap | null;
  /** null once the form was left behind and only a transaction remains. */
  draft: MoveDraft | null;
  onChange: () => void;
  onClose: () => void;
}

const sameDraft = (a: MoveDraft, b: MoveDraft) => a.from === b.from && a.to === b.to && a.amount === b.amount && a.belowBps === b.belowBps;

/** The review of one move and its transaction. The outcome is measured from
 *  the transaction's own logs: what each loan recorded. */
export function MoveFlow({ flowKey, own, chain, meta, draft, onChange, onClose }: MoveFlowProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const [review, setReview] = useStoredValue<MoveReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The figures on screen were replaced by newer ones since they opened. */
  const [updated, setUpdated] = useState(false);
  const setStep = useTxNote(flowKey);
  const exact = (asset: Hex, v: bigint) => exactTokenAmount(v, asset, meta, format);
  const shown = (asset: Hex, v: bigint) => tokenAmount(v, asset, meta, format);

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no move under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'MoveStopped', reason, reopensAt: null, remedy: null });
      };
      const call = moveCall(review, review.sale ? await readValidUntil(own, 'swapToRepay') : 0n);
      // The dry run again, at send: both loans' limits and the sale's price
      // move with the market.
      const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
      if (dry.kind === 'reverted') return stop(format('move.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setStep(format('flow.stepOf', { n: '1', total: '1', what: text('move.stepSend') }));
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    measure: async (receipt) => (review ? measure(review, receipt.logs) : []),
    release: async () => null,
  });

  const collateralLeg = (id: bigint, asset: Hex, got: Added | null, expected: bigint): LegOutcome[] => {
    const name = (v: string) => format('move.legCollateral', { id: id.toString(), amount: v });
    if (got === null) return [{ status: 'not-done', label: name(shown(asset, expected)), reason: text('move.legMissing') }];
    return [
      got.newCollateralAmount === expected
        ? { status: 'done', label: name(shown(asset, expected)) }
        : { status: 'not-done', label: name(shown(asset, got.newCollateralAmount)), reason: format('takeBack.leftOther', { amount: exact(asset, got.newCollateralAmount), expected: exact(asset, expected) }) },
      got.newHf === 0n
        ? { status: 'unknown', label: text('addColl.rowHfNow'), reason: text('takeBack.hfAfterNone') }
        : { status: 'done', label: format('move.legHf', { id: id.toString(), hf: formatScaled(got.newHf), ltv: formatBps(got.newLtv) }) },
    ];
  };

  const measure = (r: MoveReview, logs: readonly Log[]): LegOutcome[] => {
    const token = r.from.loan.collateralAsset;
    const owed = r.to.loan.principalAsset;
    const { from, to, amount } = r.draft;
    const first = collateralLeg(from, token, collateralWithdrawn(logs, diamond, from), r.from.loan.collateralAmount - amount);
    if (!r.sale) return [...first, ...collateralLeg(to, token, collateralAdded(logs, diamond, to), r.to.loan.collateralAmount + amount)];
    const sold = soldAndRepaid(logs, diamond, to);
    if (sold === null) return [...first, { status: 'not-done', label: format('move.legRepaidLoan', { id: to.toString() }), reason: text('move.legNoSale') }];
    return [
      ...first,
      { status: 'done', label: format('move.legSold', { sold: shown(token, sold.sold), received: shown(owed, sold.received) }) },
      { status: 'done', label: format(sold.full ? 'move.legRepaidFull' : 'move.legRepaidPart', { id: to.toString(), amount: shown(owed, sold.repaid) }) },
      ...(sold.leftover > 0n ? [{ status: 'done' as const, label: format('move.legLeftover', { amount: shown(owed, sold.leftover) }) }] : []),
    ];
  };

  const mounted = useMounted();
  const load = async (d: MoveDraft) => {
    try {
      const next = await readMoveReview(own, diamond, d, identity, copy);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      if (mounted.current) setLoadError(refusalFromError(e).reason);
    }
  };

  const onReview = tx.phase.kind === 'review' && review !== null && draft !== null && sameDraft(review.draft, draft);
  useReviewRefresh<MoveReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => readMoveReview(own, diamond, before.draft, before.identity, copy, before),
    sameSubject: (a, b) => sameDraft(a.draft, b.draft),
    changed: (before, next) => moveChanged(before, next, copy) !== null,
    setReview,
    onChanged: () => setUpdated(true),
  });

  const opened = useRef(false);
  useEffect(() => {
    if (draft === null || (tx.phase.kind !== 'idle' && tx.phase.kind !== 'review')) return;
    if (tx.phase.kind === 'idle' && !opened.current) {
      opened.current = true;
      tx.review();
    }
    if (review !== null && sameDraft(review.draft, draft) && review.identity === identity) return;
    setReview(null);
    let live = true;
    readMoveReview(own, diamond, draft, identity, copy).then(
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
    // Opened once per move; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.from, draft?.to, draft?.amount, draft?.belowBps]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: MoveReview;
    try {
      next = await readMoveReview(own, diamond, review.draft, review.identity, copy, review);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = moveChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const stops = moveBlockers(next, copy, (v) => shown(next.from.loan.collateralAsset, v));
    if (stops.length === 0) return { kind: 'ok' };
    const code = next.from.verdict.refusals[0]?.code ?? (next.dryRun !== null && next.dryRun !== 'unread' ? next.dryRun.code : 'MoveBlocked');
    return { kind: 'refused', refusal: { code, reason: stops.join(' '), reopensAt: null, remedy: null } };
  };

  const reset = (then: () => void) => {
    setReview(null);
    setUpdated(false);
    setStep(null);
    opened.current = false;
    then();
  };

  const blockers = review ? moveBlockers(review, copy, (v) => shown(review.from.loan.collateralAsset, v)) : [];
  const gate = review
    ? {
        ready: blockers.length === 0,
        node: (
          <div className="repay-gate">
            {updated && (
              <Notice tone="warn" tier="A">
                <span data-testid="move-updated">{text('move.updated')}</span>
              </Notice>
            )}
            {blockers.map((b) => (
              <Notice key={b} tone="danger" tier="A">
                {b}
              </Notice>
            ))}
            <button type="button" className="btn btn-link" onClick={() => (tx.reset(), reset(onChange))} data-testid="move-change">
              {text('move.change')}
            </button>
          </div>
        ),
      }
    : undefined;

  return (
    <div className="repay-loan" data-testid="move-panel">
      {loadError !== null && draft !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => void load(draft)}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      <ActionFlow
        tx={tx}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? moveReceipt(review, copy) : null}
        recheck={recheck}
        describeAsset={(a) => {
          const m = meta?.[a.toLowerCase()];
          return m && m.decimals !== null ? { symbol: m.symbol ?? shortAddress(a), decimals: m.decimals } : null;
        }}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        publicQueue
        onClose={() => reset(onClose)}
      />
    </div>
  );
}
