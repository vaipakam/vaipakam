import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { tokenAmount, useTokenMeta } from '../reads/tokens';
import { sendWrite } from '../tx/send';
import { askThrough } from '../tx/simulate';
import { useStoredValue, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import type { TxPhase } from '../tx/outcome';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { shortAddress } from '../ui/format';
import { MATCH_INTENT, measureSlotFill, readSlotFillReview, slotFillBlockers, slotFillChanged, slotFillReceipt, type SlotFillReview, type SlotFillWords } from './slotFill';

type Hex = `0x${string}`;

interface SlotFillProps {
  /** The store key this fill keeps its review and tracker under. */
  flowKey: string;
  offerId: bigint;
  collateral: Hex;
  slot: number;
  chain: SupportedChain;
  own: OwnStateClient;
  /** `last`: the transaction's phase before the flow reset (`ActionFlow`). */
  onClose: (last?: TxPhase) => void;
}

/**
 * #4436 — one borrow request funded from the lending balance through the
 * lender's own Auto-lend slot. The receipt is built from the protocol's
 * preview of the fill at one block and read again each block; the fill is
 * sent only after a dry run as the signer passes, and never retried on its
 * own; the outcome is the loan the transaction's logs record.
 */
export function SlotFill({ flowKey, offerId, collateral, slot, chain, own, onClose }: SlotFillProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const [review, setReview] = useStoredValue<SlotFillReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const meta = useTokenMeta(review ? [review.offer.lendingAsset, review.offer.collateralAsset] : []).data;
  const symbol = (a: Hex) => meta?.[a.toLowerCase()]?.symbol ?? shortAddress(a);
  const words: SlotFillWords = { amount: (a, v, exact) => tokenAmount(v, a, meta, format, exact), symbol };

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review || review.slot === null) throw new Error('no fill under review');
      const args = [account, review.offer.lendingAsset, review.collateral, review.slotNo, review.offerId, review.fill] as const;
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'LendNowStopped', reason, reopensAt: null, remedy: null });
      };
      // The fill as the wallet will send it, just before it opens.
      const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, abi: MATCH_INTENT, functionName: 'matchIntent', args, account }));
      if (dry.kind === 'reverted') return stop(format('lendNow.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setStep(format('accept.stepOf', { n: '1', total: '1', what: text('lendNow.stepSend') }));
      return sendWrite(config, { address: diamond, abi: MATCH_INTENT, functionName: 'matchIntent', args, chainId: chain.chainId, account });
    },
    measure: async (receipt) => (review ? measureSlotFill(review, receipt.logs, diamond, words, copy) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const read = (who: string) => readSlotFillReview(own, diamond, offerId, collateral, slot, who);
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

  const same = (a: SlotFillReview, b: SlotFillReview) => a.offerId === b.offerId && a.slotNo === b.slotNo && a.collateral.toLowerCase() === b.collateral.toLowerCase();
  // A stored review counts only for this exact pick: the request, the slot
  // and the wallet it was read for.
  const ours = (r: SlotFillReview) => r.offerId === offerId && r.slotNo === slot && r.collateral.toLowerCase() === collateral.toLowerCase();
  useReviewRefresh<SlotFillReview>({
    chainId: chain.chainId,
    active: tx.phase.kind === 'review' && review !== null && ours(review),
    review,
    read: (before) => read(before.identity),
    sameSubject: same,
    changed: (before, next) => slotFillChanged(before, next, copy) !== null,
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
    if (review === null || !ours(review) || review.identity !== identity) {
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
    // Opened once per pick; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offerId]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: SlotFillReview;
    try {
      next = await read(review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = slotFillChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = slotFillBlockers(next, copy);
    if (blockers.length > 0) return { kind: 'refused', refusal: { code: 'LendNowBlocked', reason: blockers[0]!, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const blockers = review ? slotFillBlockers(review, copy) : [];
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
          </div>
        ),
      }
    : undefined;

  const describeAsset = (a: Hex) => {
    const m = meta?.[a.toLowerCase()];
    return m && m.decimals !== null ? { symbol: m.symbol ?? shortAddress(a), decimals: m.decimals } : null;
  };

  const close = (last?: TxPhase) => {
    setReview(null);
    setStep(null);
    reviewOpened.current = false;
    onClose(last);
  };

  return (
    <div className="repay-loan" data-testid={`lend-now-slot-fill-${offerId.toString()}`}>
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
        publicQueue
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? slotFillReceipt(review, words, copy) : null}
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
