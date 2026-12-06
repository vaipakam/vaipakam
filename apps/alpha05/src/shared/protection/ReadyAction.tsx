import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import { sendWrite } from '../tx/send';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { shortAddress } from '../ui/format';
import { tokenAmount, useTokenMeta } from '../reads/tokens';
import { askThrough } from '../tx/simulate';
import { holdsFlow, useStoredValue, useTxEntry, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { measureReady, readReadyReview, readyBlockers, readyCall, readyChanged, reviewedRelease, type ReadyAction, type ReadyChoice, type ReadyReview } from './ready';
import { readyReceipt } from './readyReceipt';

type Hex = `0x${string}`;

/** The store key the Protection page keeps its Ready change under (one
 *  change at a time). */
export const READY_KEY = 'protection.ready';

export function useReadyHeld(key: string): { choice: ReadyChoice | null; inFlight: boolean; open: (c: ReadyChoice | null) => void } {
  const entry = useTxEntry(key);
  const [choice, setChoice] = useStoredValue<ReadyChoice>(`${key}:choice`);
  return { choice, inFlight: holdsFlow(entry.phase), open: setChoice };
}

const STEP = {
  setIdle: 'ready.stepSetIdle',
  release: 'ready.stepRelease',
  cancelTopUp: 'ready.stepCancelTopUp',
} as const satisfies Record<ReadyAction, string>;

const sameChoice = (a: ReadyChoice, b: ReadyChoice) =>
  a.action === b.action && (a.action === 'setIdle' ? a.idle === (b as typeof a).idle : a.asset.toLowerCase() === (b as typeof a).asset.toLowerCase());

interface Props {
  chain: SupportedChain;
  own: OwnStateClient;
  storeKey: string;
  choice: ReadyChoice;
  onClose: () => void;
}

/**
 * #3345 part 2 — one change to the account's Ready balance: set its idle
 * period, move it back to Protected, or cancel a waiting top-up. The review
 * states the amount or the period in full and when it applies; the call is
 * sent only after the protocol's dry run passes, asked again just before
 * the wallet opens, and the finish card states what the protocol recorded,
 * from the transaction's own logs. Nothing leaves the vault and no approval
 * is asked.
 */
export function ReadyActionFlow({ chain, own, storeKey, choice, onClose }: Props) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const identity = reviewIdentity(own);
  const asset = choice.action === 'setIdle' ? null : choice.asset;
  const meta = useTokenMeta(asset === null ? [] : [asset]).data;
  const amountText = (a: Hex, amount: bigint) => tokenAmount(amount, a, meta ?? null, format);
  const [review, setReview] = useStoredValue<ReadyReview>(`${storeKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(storeKey);
  const isThis = (r: ReadyReview | null) => r !== null && sameChoice(r.choice, choice) && r.facts.account.toLowerCase() === own.account.toLowerCase();

  const tx = useTrackedTx({
    key: storeKey,
    chainId: chain.chainId,
    account: own.account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no Ready change under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'ReadyStopped', reason, reopensAt: null, remedy: null });
      };
      const amount = reviewedRelease(review);
      if (choice.action === 'release' && (amount === null || amount === 0n)) return stop(text('ready.balanceUnread'));
      const call = readyCall(choice, own.account, diamond, amount ?? 0n);
      const dry = await askThrough(own, (c) => c.simulateContract({ ...call, account: own.account }));
      if (dry.kind === 'reverted') return stop(format('safety.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setStep(format('accept.stepOf', { n: '1', total: '1', what: text(STEP[choice.action]) }));
      return sendWrite(config, { ...call, chainId: chain.chainId, account: own.account } as never);
    },
    measure: async (receipt) => (review ? measureReady(review, receipt.logs, diamond, copy, amountText) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const read = (who: string) => readReadyReview(own, diamond, choice, who, copy);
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
  const onReview = tx.phase.kind === 'review' && isThis(review);
  useReviewRefresh<ReadyReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => read(before.identity),
    sameSubject: (a, b) => sameChoice(a.choice, b.choice) && a.facts.account.toLowerCase() === b.facts.account.toLowerCase(),
    changed: (before, next) => readyChanged(before, next, copy) !== null,
    setReview,
    onChanged: () => undefined,
  });

  const reviewOpened = useRef(false);
  const choiceKey = choice.action === 'setIdle' ? `idle:${choice.idle}` : `${choice.action}:${choice.asset}`;
  useEffect(() => {
    const open = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!open) return;
    if (tx.phase.kind === 'idle' && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (!isThis(review) || review!.identity !== identity) {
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
  }, [choiceKey]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: ReadyReview;
    try {
      next = await read(review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = readyChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = readyBlockers(next, copy);
    if (blockers.length > 0)
      return {
        kind: 'refused',
        refusal: {
          code: next.dryRun !== null && next.dryRun !== 'unread' ? next.dryRun.code : 'ReadyBlocked',
          reason: blockers[0]!,
          reopensAt: null,
          remedy: null,
        },
      };
    return { kind: 'ok' };
  };

  const blockers = review ? readyBlockers(review, copy) : [];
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

  const close = () => {
    setReview(null);
    setStep(null);
    reviewOpened.current = false;
    onClose();
  };

  return (
    <div className="repay-loan" data-testid="ready-panel" data-action={choice.action}>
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
        receipt={review && isThis(review) ? readyReceipt(review, copy) : null}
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
