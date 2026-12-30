import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { assetName, type TokenMetaMap } from '../reads/tokens';
import { sendWrite } from '../tx/send';
import { askThrough } from '../tx/simulate';
import { useStoredValue } from '../tx/txStore';
import { useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { readStopPair, stopPairBlocker, stopPairCall, stopPairKey, stopPairLegs, stopPairReceipt, type PairRef, type StopPairReview } from './stopPair';

const KEY = 'autolend.stopPair';

/** The pair whose stop is open, with the wallet and network it was opened
 *  under. Kept apart from the list: a pair stopped with nothing lent leaves
 *  the list, and its finish card must stay on screen. */
export function useStopPair() {
  return useStoredValue<PairRef & { who: string }>(`${KEY}:open`);
}

interface StopPairFlowProps {
  pair: PairRef;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  onClose: () => void;
}

/** #4102 — review, sign and measure one pair's "Stop new fills". */
export function StopPairFlow({ pair, chain, own, meta, onClose }: StopPairFlowProps) {
  const copy = useCopy();
  const { format, text } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const { account } = own;
  const identity = reviewIdentity(own);
  const [review, setReview] = useStoredValue<StopPairReview>(`${KEY}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const tx = useTrackedTx({
    key: KEY,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no stop under review');
      const call = stopPairCall(review.pair, review.slots);
      const refuse = (code: string, reason: string) => new StatedRefusal({ code, reason, reopensAt: null, remedy: null });
      const asked = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
      if (asked.kind === 'reverted') {
        const r = refusalFromError(asked.error);
        throw refuse(r.code, format('autoLend.mDryRunRefused', { reason: r.reason }));
      }
      if (asked.kind === 'unreadable') throw refuse('Unreadable', format('flow.unreadable', { reason: asked.reason }));
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    unwind: async () => null,
    measure: async (receipt) => (review ? stopPairLegs(review, receipt.logs, diamond, account, copy) : []),
  });

  const { lending, collateral } = pair;
  // Opened once: the effect can run again before the phase it set is seen.
  const opened = useRef(false);
  useEffect(() => {
    if (tx.phase.kind !== 'idle' && tx.phase.kind !== 'review') return;
    if (tx.phase.kind === 'idle' && !opened.current) {
      opened.current = true;
      tx.review();
    }
    let live = true;
    readStopPair(own, diamond, { lending, collateral }, identity).then(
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lending, collateral, attempt]);

  useReviewRefresh<StopPairReview>({
    chainId: chain.chainId,
    active: tx.phase.kind === 'review' && review !== null,
    review,
    read: (before) => readStopPair(own, diamond, before.pair, before.identity),
    sameSubject: (a, b) => a.pair.lending === b.pair.lending && a.pair.collateral === b.pair.collateral,
    changed: (before, next) => (stopPairKey(before) !== stopPairKey(next) ? text('autoLend.changed') : null),
    setReview,
    tx,
  });

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: StopPairReview;
    try {
      next = await readStopPair(own, diamond, review.pair, review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    if (stopPairKey(review) !== stopPairKey(next)) {
      if (current()) setReview(next);
      return { kind: 'changed', what: text('autoLend.changed') };
    }
    const why = stopPairBlocker(next, copy);
    return why === null ? { kind: 'ok' } : { kind: 'refused', refusal: { code: 'StopBlocked', reason: why, reopensAt: null, remedy: null } };
  };

  const blocker = review ? stopPairBlocker(review, copy) : null;
  const gate = review
    ? {
        ready: blocker === null,
        node:
          blocker === null ? null : (
            <Notice tone="danger" tier="A">
              {blocker}
            </Notice>
          ),
      }
    : undefined;

  return (
    <div className="card autolend-card" data-testid="lend-card-stop">
      <h3>{format('autoLend.cardTitle', { lend: assetName(lending, meta), coll: assetName(collateral, meta) })}</h3>
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      <ActionFlow
        tx={tx}
        publicQueue
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? stopPairReceipt(review, meta, copy) : null}
        recheck={recheck}
        describeAsset={() => null}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        onClose={() => {
          tx.reset();
          setReview(null);
          onClose();
        }}
      />
    </div>
  );
}
